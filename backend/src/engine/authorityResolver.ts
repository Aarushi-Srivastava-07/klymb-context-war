import type { DocCategory } from "../../../shared/types.js";
import type {
  AuthorityResolutionResult,
  ExtractedDoc,
  ExtractionOutput,
  PolicyRule,
  ResolvedRuleGroup,
  ResolvedStudentFact,
  StudentFact,
} from "./types.js";

const AUTHORITY_RANK: Record<DocCategory, number> = {
  official_correction: 4,
  official_waiver: 4,
  policy_addendum: 4,
  final_policy: 3,
  official_record: 3,
  draft_policy: 1,
  informal_message: 0,
  irrelevant: 0,
};

function canonicalValueKey(val: unknown): string {
  if (val === null || val === undefined) return "null";
  if (typeof val === "number") return `num:${Number(val.toFixed(4))}`;
  if (typeof val === "boolean") return `bool:${val}`;
  if (typeof val === "string") return `str:${val.trim().toLowerCase()}`;
  if (Array.isArray(val)) {
    return `arr:${val
      .map((v) => String(v).trim().toLowerCase())
      .sort()
      .join(",")}`;
  }
  return JSON.stringify(val);
}

function conditionKey(cond: PolicyRule["condition"]): string {
  if (!cond) return "unconditional";
  return `${cond.attribute}|${cond.operator}|${canonicalValueKey(cond.value)}`;
}

function ruleSignature(r: PolicyRule): string {
  return `${r.operator}|${canonicalValueKey(r.value)}|${r.orGroup ?? ""}`;
}

export function resolveAuthority(
  extraction: ExtractionOutput
): AuthorityResolutionResult {
  const docMap = new Map<string, ExtractedDoc>();
  const authorityRankMap = new Map<string, number>();
  const wholeDocSupersededBy = new Map<string, Set<string>>();
  // Tracks doc-level audit trail (includes partial attribute overrides for UI display)
  const supersededByMap = new Map<string, Set<string>>();

  for (const doc of extraction.documents) {
    docMap.set(doc.id, doc);
    authorityRankMap.set(doc.id, AUTHORITY_RANK[doc.category] ?? 0);
  }

  const markWholeDocSuperseded = (targetId: string, byId: string) => {
    if (targetId === byId) return;
    if (!wholeDocSupersededBy.has(targetId)) {
      wholeDocSupersededBy.set(targetId, new Set());
    }
    wholeDocSupersededBy.get(targetId)!.add(byId);

    if (!supersededByMap.has(targetId)) {
      supersededByMap.set(targetId, new Set());
    }
    supersededByMap.get(targetId)!.add(byId);
  };

  // 1. Apply explicit WHOLE-DOCUMENT supersedes links
  for (const doc of extraction.documents) {
    if (!doc.appliesToTarget) continue;
    const myRank = authorityRankMap.get(doc.id) ?? 0;
    if (myRank === 0) continue;

    for (const oldId of doc.supersedesWholeDoc) {
      const oldRank = authorityRankMap.get(oldId) ?? 0;
      if (myRank >= oldRank) {
        markWholeDocSuperseded(oldId, doc.id);
      }
    }
  }

  // 2. Policy resolution: final_policy / policy_addendum replace draft_policy
  const targetFinalPolicies = extraction.documents.filter(
    (d) =>
      d.appliesToTarget &&
      (d.category === "final_policy" || d.category === "policy_addendum") &&
      !wholeDocSupersededBy.has(d.id)
  );
  const targetDraftPolicies = extraction.documents.filter(
    (d) => d.appliesToTarget && d.category === "draft_policy"
  );

  const hasFinalPolicy = targetFinalPolicies.length > 0;
  if (hasFinalPolicy) {
    for (const draft of targetDraftPolicies) {
      for (const finalDoc of targetFinalPolicies) {
        markWholeDocSuperseded(draft.id, finalDoc.id);
      }
    }
  }

  // Group policy rules by (attribute + condition + orGroup) so conditional branches don't collide
  const rulesByBucket = new Map<string, PolicyRule[]>();
  const attrRuleSupersededDocs = new Map<string, Set<string>>();

  for (const rule of extraction.policyRules) {
    if (!rule.appliesToTarget) continue;
    const doc = docMap.get(rule.docId);
    if (!doc || !doc.appliesToTarget) continue;
    if (doc.category !== "final_policy" && doc.category !== "policy_addendum") {
      continue;
    }
    if (wholeDocSupersededBy.has(doc.id)) continue;

    const bucketKey = `${rule.attribute}::${conditionKey(rule.condition)}::${rule.orGroup ?? ""}`;
    for (const oldId of rule.supersedesDocIds) {
      if (!attrRuleSupersededDocs.has(bucketKey)) {
        attrRuleSupersededDocs.set(bucketKey, new Set());
      }
      attrRuleSupersededDocs.get(bucketKey)!.add(oldId);
    }

    const list = rulesByBucket.get(bucketKey) ?? [];
    list.push(rule);
    rulesByBucket.set(bucketKey, list);
  }

  const activeRules: ResolvedRuleGroup[] = [];
  const policyConflicts: Array<{ attribute: string; docIds: string[]; detail: string }> = [];

  for (const [bucketKey, rawRules] of rulesByBucket.entries()) {
    const supersededInBucket = attrRuleSupersededDocs.get(bucketKey) ?? new Set<string>();
    const surviving = rawRules.filter((r) => !supersededInBucket.has(r.docId));
    if (surviving.length === 0) continue;

    // Higher tier (policy_addendum = 4) overrides final_policy = 3 for the same attribute bucket
    const maxRank = Math.max(...surviving.map((r) => authorityRankMap.get(r.docId) ?? 0));
    const topRules = surviving.filter((r) => (authorityRankMap.get(r.docId) ?? 0) === maxRank);

    const bySig = new Map<string, PolicyRule[]>();
    for (const r of topRules) {
      const sig = ruleSignature(r);
      const arr = bySig.get(sig) ?? [];
      arr.push(r);
      bySig.set(sig, arr);
    }

    if (bySig.size === 1) {
      const group = Array.from(bySig.values())[0];
      activeRules.push({
        attribute: group[0].attribute,
        description: group[0].description,
        operator: group[0].operator,
        value: group[0].value,
        policyDocIds: Array.from(new Set(group.map((g) => g.docId))),
        condition: group[0].condition ?? null,
        orGroup: group[0].orGroup ?? null,
      });
    } else {
      const conflictDocs = Array.from(new Set(topRules.map((r) => r.docId)));
      policyConflicts.push({
        attribute: topRules[0].attribute,
        docIds: conflictDocs,
        detail: `Conflicting equal-authority policies on '${topRules[0].attribute}': ${topRules
          .map((r) => `${r.docId} (${r.description})`)
          .join(" vs ")}`,
      });
      activeRules.push({
        attribute: topRules[0].attribute,
        description: topRules[0].description,
        operator: topRules[0].operator,
        value: topRules[0].value,
        policyDocIds: conflictDocs,
        policyConflictDocIds: conflictDocs,
        condition: topRules[0].condition ?? null,
        orGroup: topRules[0].orGroup ?? null,
      });
    }
  }

  // 3. Attribute-scoped student fact resolution
  const factsByAttr = new Map<string, StudentFact[]>();
  const attrFactSupersededDocs = new Map<string, Set<string>>();

  for (const fact of extraction.studentFacts) {
    if (!fact.appliesToTarget) continue;
    const doc = docMap.get(fact.docId);
    if (!doc || !doc.appliesToTarget) continue;
    if (doc.category !== "official_record" && doc.category !== "official_correction") {
      continue; // Ignore informal messages & irrelevant docs
    }
    if (wholeDocSupersededBy.has(doc.id)) continue;

    // Attribute-scoped supersedes: only suppresses oldId for THIS attribute
    for (const oldId of fact.supersedesDocIds) {
      if (!attrFactSupersededDocs.has(fact.attribute)) {
        attrFactSupersededDocs.set(fact.attribute, new Set());
      }
      attrFactSupersededDocs.get(fact.attribute)!.add(oldId);
    }

    const list = factsByAttr.get(fact.attribute) ?? [];
    list.push(fact);
    factsByAttr.set(fact.attribute, list);
  }

  // Track which docs still contribute at least one active fact (for accurate UI audit status)
  const docActiveFactCount = new Map<string, number>();
  const docOverriddenBy = new Map<string, Set<string>>();

  const studentFacts = new Map<string, ResolvedStudentFact>();

  for (const [attribute, rawFacts] of factsByAttr.entries()) {
    const attrSuperseded = attrFactSupersededDocs.get(attribute) ?? new Set<string>();
    const nonSuperseded = rawFacts.filter((f) => !attrSuperseded.has(f.docId));
    if (nonSuperseded.length === 0) continue;

    const maxRank = Math.max(
      ...nonSuperseded.map((f) => authorityRankMap.get(f.docId) ?? 0)
    );
    const topFacts = nonSuperseded.filter(
      (f) => (authorityRankMap.get(f.docId) ?? 0) === maxRank
    );
    const overriddenFacts = rawFacts.filter((f) => !topFacts.includes(f));

    for (const f of topFacts) {
      docActiveFactCount.set(f.docId, (docActiveFactCount.get(f.docId) ?? 0) + 1);
    }
    for (const oldF of overriddenFacts) {
      if (!docOverriddenBy.has(oldF.docId)) docOverriddenBy.set(oldF.docId, new Set());
      for (const topF of topFacts) {
        if (topF.docId !== oldF.docId) docOverriddenBy.get(oldF.docId)!.add(topF.docId);
      }
    }

    const knownFacts = topFacts.filter(
      (f) => !f.isExplicitlyUnknown && f.value !== null && f.value !== undefined
    );
    const unknownDocs = Array.from(
      new Set(
        topFacts
          .filter((f) => f.isExplicitlyUnknown || f.value === null)
          .map((f) => f.docId)
      )
    );

    if (knownFacts.length === 0) {
      studentFacts.set(attribute, {
        attribute,
        status: "explicitly_unknown",
        variants: [],
        unknownDocIds: unknownDocs,
      });
      continue;
    }

    const variantMap = new Map<
      string,
      { value: StudentFact["value"]; docIds: Set<string> }
    >();
    for (const f of knownFacts) {
      const key = canonicalValueKey(f.value);
      if (!variantMap.has(key)) {
        variantMap.set(key, { value: f.value, docIds: new Set() });
      }
      variantMap.get(key)!.docIds.add(f.docId);
    }

    const variants = Array.from(variantMap.values()).map((v) => ({
      value: v.value,
      docIds: Array.from(v.docIds),
    }));

    studentFacts.set(attribute, {
      attribute,
      status: variants.length === 1 ? "known" : "conflicting",
      variants,
      unknownDocIds: unknownDocs,
    });
  }

  // Only mark a student doc as superseded in UI audit if NONE of its facts survived
  for (const [docId, bySet] of docOverriddenBy.entries()) {
    if ((docActiveFactCount.get(docId) ?? 0) === 0) {
      if (!supersededByMap.has(docId)) supersededByMap.set(docId, new Set());
      for (const byId of bySet) supersededByMap.get(docId)!.add(byId);
    }
  }

  // 4. Official waivers
  const waiversByAttr = new Map<string, string[]>();
  for (const w of extraction.waivers) {
    if (!w.appliesToTarget) continue;
    const doc = docMap.get(w.docId);
    if (!doc || doc.category !== "official_waiver" || wholeDocSupersededBy.has(w.docId)) {
      continue;
    }
    const existing = waiversByAttr.get(w.attribute) ?? [];
    if (!existing.includes(w.docId)) existing.push(w.docId);
    waiversByAttr.set(w.attribute, existing);
  }

  return {
    activeRules,
    hasFinalPolicy,
    draftPolicyDocIds: targetDraftPolicies.map((d) => d.id),
    policyConflicts,
    studentFacts,
    waiversByAttr,
    supersededByMap,
    authorityRankMap,
    docMap,
  };
}
