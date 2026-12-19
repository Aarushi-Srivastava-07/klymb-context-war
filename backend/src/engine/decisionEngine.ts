import type { Decision, RequirementEvaluation } from "../../../shared/types.js";
import { findMinimalEvidenceSet } from "./evidenceOptimizer.js";
import type {
  AuthorityResolutionResult,
  PrimitiveValue,
  ResolvedRuleGroup,
  RuleCondition,
} from "./types.js";

function toNumber(val: unknown): number | null {
  if (typeof val === "number" && !Number.isNaN(val)) return val;
  if (typeof val === "boolean") return val ? 1 : 0;
  if (typeof val === "string") {
    const cleaned = val.trim().toLowerCase();
    if (cleaned === "none" || cleaned === "zero" || cleaned === "nil") return 0;
    const n = Number(cleaned.replace(/%$/, ""));
    return Number.isNaN(n) ? null : n;
  }
  return null;
}

function toBoolean(val: unknown): boolean | null {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    if (["true", "yes", "y", "active", "present"].includes(s)) return true;
    if (["false", "no", "n", "none", "zero", "nil", "inactive"].includes(s)) {
      return false;
    }
  }
  return null;
}

function evaluateComparison(
  operator: ResolvedRuleGroup["operator"],
  target: PrimitiveValue,
  studentVal: unknown
): boolean | null {
  if (operator === ">=" || operator === "<=" || operator === ">" || operator === "<") {
    const sNum = toNumber(studentVal);
    const tNum = toNumber(target);
    if (sNum === null || tNum === null) return null;
    if (operator === ">=") return sNum >= tNum;
    if (operator === "<=") return sNum <= tNum;
    if (operator === ">") return sNum > tNum;
    return sNum < tNum;
  }

  if (operator === "boolean_true") {
    const b = toBoolean(studentVal);
    return b === null ? null : b === true;
  }

  if (operator === "boolean_false") {
    const b = toBoolean(studentVal);
    return b === null ? null : b === false;
  }

  if (operator === "in" || operator === "not_in") {
    const list = Array.isArray(target)
      ? target.map((x) => String(x).trim().toLowerCase())
      : [String(target).trim().toLowerCase()];
    const sStr = String(studentVal).trim().toLowerCase();
    const matched = list.includes(sStr);
    return operator === "in" ? matched : !matched;
  }

  const sNum = toNumber(studentVal);
  const tNum = toNumber(target);
  if (sNum !== null && tNum !== null) {
    return operator === "==" ? sNum === tNum : sNum !== tNum;
  }
  const sStr = String(studentVal).trim().toLowerCase();
  const tStr = String(target).trim().toLowerCase();
  return operator === "==" ? sStr === tStr : sStr !== tStr;
}

interface SingleRuleEvalResult {
  applicable: boolean;
  outcome: "satisfied" | "violated" | "missing" | "conflicting";
  obligations: string[][];
  evaluation: RequirementEvaluation;
}

function checkCondition(
  condition: RuleCondition,
  resolved: AuthorityResolutionResult
): {
  state: "matched" | "not_matched" | "missing" | "conflicting";
  docIds: string[];
  conflictObligations?: string[][];
} {
  const fact = resolved.studentFacts.get(condition.attribute);
  if (!fact || fact.status === "explicitly_unknown") {
    return { state: "missing", docIds: fact?.unknownDocIds ?? [] };
  }
  if (fact.status === "conflicting") {
    const checks = fact.variants.map((v) =>
      evaluateComparison(condition.operator, condition.value, v.value)
    );
    if (checks.every((c) => c === false)) {
      return { state: "not_matched", docIds: fact.variants[0].docIds };
    }
    if (checks.every((c) => c === true)) {
      return { state: "matched", docIds: fact.variants[0].docIds };
    }
    return {
      state: "conflicting",
      docIds: Array.from(new Set(fact.variants.flatMap((v) => v.docIds))),
      conflictObligations: fact.variants.slice(0, 2).map((v) => v.docIds),
    };
  }

  const passed = evaluateComparison(
    condition.operator,
    condition.value,
    fact.variants[0].value
  );
  if (passed === true) return { state: "matched", docIds: fact.variants[0].docIds };
  if (passed === false) return { state: "not_matched", docIds: fact.variants[0].docIds };
  return { state: "missing", docIds: fact.variants[0].docIds };
}

function evaluateSingleRule(
  rule: ResolvedRuleGroup,
  resolved: AuthorityResolutionResult
): SingleRuleEvalResult {
  const extraConditionObs: string[][] = [];

  if (rule.condition) {
    const condCheck = checkCondition(rule.condition, resolved);
    if (condCheck.state === "not_matched") {
      return {
        applicable: false,
        outcome: "satisfied",
        obligations: [],
        evaluation: {
          attribute: rule.attribute,
          ruleDescription: rule.description,
          policyDocIds: rule.policyDocIds,
          outcome: "satisfied",
          studentDocIds: condCheck.docIds,
          detail: `Conditional rule skipped because '${rule.condition.attribute}' does not trigger it.`,
        },
      };
    }
    if (condCheck.state === "missing") {
      const obs: string[][] = [rule.policyDocIds];
      if (condCheck.docIds.length > 0) obs.push(condCheck.docIds);
      return {
        applicable: true,
        outcome: "missing",
        obligations: obs,
        evaluation: {
          attribute: rule.condition.attribute,
          ruleDescription: rule.description,
          policyDocIds: rule.policyDocIds,
          outcome: "missing",
          studentDocIds: condCheck.docIds,
          detail: `Cannot determine if conditional rule '${rule.description}' applies: missing '${rule.condition.attribute}'.`,
        },
      };
    }
    if (condCheck.state === "conflicting") {
      const obs: string[][] = [
        rule.policyDocIds,
        ...(condCheck.conflictObligations ?? []),
      ];
      return {
        applicable: true,
        outcome: "conflicting",
        obligations: obs,
        evaluation: {
          attribute: rule.condition.attribute,
          ruleDescription: rule.description,
          policyDocIds: rule.policyDocIds,
          outcome: "conflicting",
          studentDocIds: condCheck.docIds,
          detail: `Conflicting records for condition attribute '${rule.condition.attribute}'.`,
        },
      };
    }
    // Condition matched -> include student's condition proof doc!
    extraConditionObs.push(condCheck.docIds);
  }

  // Case A: Conflicting equal-authority policies
  if (rule.policyConflictDocIds && rule.policyConflictDocIds.length > 1) {
    const detail = `Conflicting equal-authority policies for '${rule.attribute}' (${rule.policyConflictDocIds.join(", ")}).`;
    return {
      applicable: true,
      outcome: "conflicting",
      obligations: rule.policyConflictDocIds.map((id) => [id]),
      evaluation: {
        attribute: rule.attribute,
        ruleDescription: rule.description,
        policyDocIds: rule.policyConflictDocIds,
        outcome: "conflicting",
        studentDocIds: [],
        detail,
      },
    };
  }

  // Case B: Official waiver
  const waiverDocs = resolved.waiversByAttr.get(rule.attribute) ?? [];
  if (waiverDocs.length > 0) {
    return {
      applicable: true,
      outcome: "satisfied",
      obligations: [rule.policyDocIds, waiverDocs, ...extraConditionObs],
      evaluation: {
        attribute: rule.attribute,
        ruleDescription: rule.description,
        policyDocIds: rule.policyDocIds,
        outcome: "satisfied",
        studentDocIds: waiverDocs,
        detail: `Requirement '${rule.attribute}' officially waived by ${waiverDocs.join(", ")}.`,
      },
    };
  }

  const fact = resolved.studentFacts.get(rule.attribute);

  // Case C: Missing / explicitly unknown
  if (!fact || fact.status === "explicitly_unknown") {
    const unknownDocs = fact?.unknownDocIds ?? [];
    const obs: string[][] = [rule.policyDocIds, ...extraConditionObs];
    if (unknownDocs.length > 0) obs.push(unknownDocs);

    return {
      applicable: true,
      outcome: "missing",
      obligations: obs,
      evaluation: {
        attribute: rule.attribute,
        ruleDescription: rule.description,
        policyDocIds: rule.policyDocIds,
        outcome: "missing",
        studentDocIds: unknownDocs,
        detail:
          unknownDocs.length > 0
            ? `Required attribute '${rule.attribute}' is pending/unavailable (${unknownDocs.join(", ")}).`
            : `No official student record found for required attribute '${rule.attribute}'.`,
      },
    };
  }

  // Case D: Equal-authority conflicting student records
  if (fact.status === "conflicting") {
    const verdicts = fact.variants.map((v) => ({
      variant: v,
      pass: evaluateComparison(rule.operator, rule.value, v.value),
    }));

    if (verdicts.every((v) => v.pass === false)) {
      const allStudentDocs = fact.variants.flatMap((v) => v.docIds);
      return {
        applicable: true,
        outcome: "violated",
        obligations: [rule.policyDocIds, fact.variants[0].docIds, ...extraConditionObs],
        evaluation: {
          attribute: rule.attribute,
          ruleDescription: rule.description,
          policyDocIds: rule.policyDocIds,
          outcome: "violated",
          studentDocIds: allStudentDocs,
          detail: `All official records for '${rule.attribute}' violate '${rule.description}'.`,
        },
      };
    }

    const conflictDocs = fact.variants.map((v) => v.docIds);
    const flatDocs = Array.from(new Set(conflictDocs.flat()));
    return {
      applicable: true,
      outcome: "conflicting",
      obligations: [rule.policyDocIds, ...conflictDocs.slice(0, 2), ...extraConditionObs],
      evaluation: {
        attribute: rule.attribute,
        ruleDescription: rule.description,
        policyDocIds: rule.policyDocIds,
        outcome: "conflicting",
        studentDocIds: flatDocs,
        detail: `Conflicting equal-authority student records for '${rule.attribute}': ${fact.variants
          .map((v) => `${v.value} (${v.docIds.join("/")})`)
          .join(" vs ")}.`,
      },
    };
  }

  // Case E: Single authoritative student fact
  const variant = fact.variants[0];
  const passed = evaluateComparison(rule.operator, rule.value, variant.value);

  if (passed === true) {
    return {
      applicable: true,
      outcome: "satisfied",
      obligations: [rule.policyDocIds, variant.docIds, ...extraConditionObs],
      evaluation: {
        attribute: rule.attribute,
        ruleDescription: rule.description,
        policyDocIds: rule.policyDocIds,
        outcome: "satisfied",
        studentDocIds: variant.docIds,
        detail: `Satisfied: ${rule.attribute} = ${JSON.stringify(variant.value)} meets '${rule.description}'.`,
      },
    };
  }

  if (passed === false) {
    return {
      applicable: true,
      outcome: "violated",
      obligations: [rule.policyDocIds, variant.docIds, ...extraConditionObs],
      evaluation: {
        attribute: rule.attribute,
        ruleDescription: rule.description,
        policyDocIds: rule.policyDocIds,
        outcome: "violated",
        studentDocIds: variant.docIds,
        detail: `Disqualified: ${rule.attribute} = ${JSON.stringify(variant.value)} violates '${rule.description}'.`,
      },
    };
  }

  return {
    applicable: true,
    outcome: "missing",
    obligations: [rule.policyDocIds, variant.docIds, ...extraConditionObs],
    evaluation: {
      attribute: rule.attribute,
      ruleDescription: rule.description,
      policyDocIds: rule.policyDocIds,
      outcome: "missing",
      studentDocIds: variant.docIds,
      detail: `Could not definitively compare ${rule.attribute} = ${JSON.stringify(variant.value)} against '${rule.description}'.`,
    },
  };
}

export interface DecisionOutcome {
  decision: Decision;
  evidence: string[];
  evaluations: RequirementEvaluation[];
  reasoningSummary: string;
}

export function evaluateEligibility(
  resolved: AuthorityResolutionResult
): DecisionOutcome {
  if (!resolved.hasFinalPolicy || resolved.activeRules.length === 0) {
    const fallbackDocs =
      resolved.draftPolicyDocIds.length > 0
        ? resolved.draftPolicyDocIds.slice(0, 5)
        : Array.from(resolved.docMap.values())
            .filter((d) => d.appliesToTarget)
            .slice(0, 2)
            .map((d) => d.id);

    return {
      decision: "insufficient_info",
      evidence: fallbackDocs,
      evaluations: [],
      reasoningSummary:
        resolved.draftPolicyDocIds.length > 0
          ? "Only draft policy documents were found; no final authoritative policy confirms eligibility criteria."
          : "No authoritative eligibility policy was found for the target drive.",
    };
  }

  // Partition into standalone AND rules vs OR groups
  const standaloneRules: ResolvedRuleGroup[] = [];
  const orGroups = new Map<string, ResolvedRuleGroup[]>();

  for (const rule of resolved.activeRules) {
    if (rule.orGroup) {
      const list = orGroups.get(rule.orGroup) ?? [];
      list.push(rule);
      orGroups.set(rule.orGroup, list);
    } else {
      standaloneRules.push(rule);
    }
  }

  const evaluations: RequirementEvaluation[] = [];
  const violatedProofCandidates: Array<{ obligations: string[][]; detail: string }> = [];
  const conflictProofCandidates: Array<{ obligations: string[][]; detail: string }> = [];
  const missingProofCandidates: Array<{ obligations: string[][]; detail: string }> = [];
  const satisfiedObligations: string[][] = [];

  // 1. Evaluate standalone AND rules
  for (const rule of standaloneRules) {
    const res = evaluateSingleRule(rule, resolved);
    if (!res.applicable) continue;
    evaluations.push(res.evaluation);

    if (res.outcome === "violated") {
      violatedProofCandidates.push({ obligations: res.obligations, detail: res.evaluation.detail });
    } else if (res.outcome === "conflicting") {
      conflictProofCandidates.push({ obligations: res.obligations, detail: res.evaluation.detail });
    } else if (res.outcome === "missing") {
      missingProofCandidates.push({ obligations: res.obligations, detail: res.evaluation.detail });
    } else {
      satisfiedObligations.push(...res.obligations);
    }
  }

  // 2. Evaluate OR groups
  for (const [groupName, rules] of orGroups.entries()) {
    const results = rules
      .map((r) => evaluateSingleRule(r, resolved))
      .filter((r) => r.applicable);
    if (results.length === 0) continue;

    const satisfiedBranches = results.filter((r) => r.outcome === "satisfied");
    if (satisfiedBranches.length > 0) {
      // Pick the branch needing the fewest evidence docs!
      let bestBranch = satisfiedBranches[0];
      let bestLen = findMinimalEvidenceSet(bestBranch.obligations, 5).length;
      for (const b of satisfiedBranches.slice(1)) {
        const len = findMinimalEvidenceSet(b.obligations, 5).length;
        if (len < bestLen) {
          bestLen = len;
          bestBranch = b;
        }
      }
      evaluations.push(bestBranch.evaluation);
      satisfiedObligations.push(...bestBranch.obligations);
    } else if (results.every((r) => r.outcome === "violated")) {
      const combinedObs = results.flatMap((r) => r.obligations);
      for (const r of results) evaluations.push(r.evaluation);
      violatedProofCandidates.push({
        obligations: combinedObs,
        detail: `Disqualified: failed all alternative criteria in '${groupName}'.`,
      });
    } else {
      const conflictBranch = results.find((r) => r.outcome === "conflicting");
      const targetBranch = conflictBranch ?? results.find((r) => r.outcome === "missing")!;
      for (const r of results) evaluations.push(r.evaluation);
      if (conflictBranch) {
        conflictProofCandidates.push({
          obligations: conflictBranch.obligations,
          detail: conflictBranch.evaluation.detail,
        });
      } else {
        missingProofCandidates.push({
          obligations: targetBranch.obligations,
          detail: targetBranch.evaluation.detail,
        });
      }
    }
  }

  // PRECEDENCE 1: Proven disqualifier immediately wins with minimal proof
  if (violatedProofCandidates.length > 0) {
    let bestEvidence: string[] = [];
    let bestCandidate = violatedProofCandidates[0];
    for (const candidate of violatedProofCandidates) {
      const ev = findMinimalEvidenceSet(candidate.obligations, 5);
      if (bestEvidence.length === 0 || ev.length < bestEvidence.length) {
        bestEvidence = ev;
        bestCandidate = candidate;
      }
    }
    return {
      decision: "ineligible",
      evidence: bestEvidence,
      evaluations,
      reasoningSummary: bestCandidate.detail,
    };
  }

  // PRECEDENCE 2: Equal-authority conflict -> insufficient_info
  if (conflictProofCandidates.length > 0) {
    let bestEvidence: string[] = [];
    let bestCandidate = conflictProofCandidates[0];
    for (const candidate of conflictProofCandidates) {
      const ev = findMinimalEvidenceSet(candidate.obligations, 5);
      if (bestEvidence.length === 0 || ev.length < bestEvidence.length) {
        bestEvidence = ev;
        bestCandidate = candidate;
      }
    }
    return {
      decision: "insufficient_info",
      evidence: bestEvidence,
      evaluations,
      reasoningSummary: bestCandidate.detail,
    };
  }

  // PRECEDENCE 3: Missing evidence -> insufficient_info
  if (missingProofCandidates.length > 0) {
    let bestEvidence: string[] = [];
    let bestCandidate = missingProofCandidates[0];
    for (const candidate of missingProofCandidates) {
      const ev = findMinimalEvidenceSet(candidate.obligations, 5);
      if (bestEvidence.length === 0 || ev.length < bestEvidence.length) {
        bestEvidence = ev;
        bestCandidate = candidate;
      }
    }
    return {
      decision: "insufficient_info",
      evidence: bestEvidence,
      evaluations,
      reasoningSummary: bestCandidate.detail,
    };
  }

  // PRECEDENCE 4: All applicable requirements satisfied -> eligible
  const minimalEvidence = findMinimalEvidenceSet(satisfiedObligations, 5);
  return {
    decision: "eligible",
    evidence: minimalEvidence,
    evaluations,
    reasoningSummary: `All ${evaluations.length} authoritative eligibility requirements are proven satisfied using ${minimalEvidence.length} minimal record(s).`,
  };
}
