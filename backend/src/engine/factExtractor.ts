import type { ContextWarRequest, DocCategory, InputDocument } from "../../../shared/types.js";
import { callGroqJson } from "./groqClient.js";
import {
  ExtractionOutputSchema,
  type ExtractedDoc,
  type ExtractionOutput,
  type PrimitiveValue,
} from "./types.js";

const ATTRIBUTE_ALIASES: Record<string, string> = {
  min_cgpa: "cgpa",
  minimum_cgpa: "cgpa",
  gpa: "cgpa",
  cumulative_gpa: "cgpa",
  backlogs: "active_backlogs",
  current_backlogs: "active_backlogs",
  standing_backlogs: "active_backlogs",
  live_backlogs: "active_backlogs",
  backlog_count: "active_backlogs",
  arrear: "active_backlogs",
  arrears: "active_backlogs",
  active_arrears: "active_backlogs",
  backlog_history: "history_of_backlogs",
  total_backlogs: "history_of_backlogs",
  dept: "branch",
  department: "branch",
  stream: "branch",
  major: "branch",
  degree_branch: "branch",
  grad_year: "graduation_year",
  passing_year: "graduation_year",
  batch: "graduation_year",
  class_10: "tenth_percentage",
  tenth_percent: "tenth_percentage",
  class_12: "twelfth_percentage",
  twelfth_percent: "twelfth_percentage",
  placed: "has_existing_offer",
  existing_offer: "has_existing_offer",
  prior_offer: "has_existing_offer",
  active_offer: "has_existing_offer",
  disciplinary_action: "disciplinary_hold",
  disciplinary_flag: "disciplinary_hold",
  active_disciplinary_hold: "disciplinary_hold",
  attendance_pct: "attendance_percentage",
  attendance: "attendance_percentage",
};

const BRANCH_ALIASES: Record<string, string> = {
  cs: "CSE",
  cse: "CSE",
  "computer science": "CSE",
  "computer science and engineering": "CSE",
  "computer science & engineering": "CSE",
  it: "IT",
  "information technology": "IT",
  ece: "ECE",
  "electronics and communication": "ECE",
  "electronics and communication engineering": "ECE",
  eee: "EEE",
  "electrical and electronics": "EEE",
  mech: "MECH",
  mechanical: "MECH",
  "mechanical engineering": "MECH",
  civil: "CIVIL",
  "civil engineering": "CIVIL",
  aids: "AIDS",
  aiml: "AIML",
};

const EXPLICIT_UNKNOWN_REGEX =
  /\b(pending|missing|unavailable|not\s+yet|awaiting|unverified|withheld|not\s+published|not\s+available|no\s+record|tbd|n\/a)\b/i;

const ROLL_ID_REGEX = /\b\d{2}[A-Z]{2,4}\d{2,6}\b/g;

export function normalizeAttribute(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (ATTRIBUTE_ALIASES[cleaned]) return ATTRIBUTE_ALIASES[cleaned];

  if (cleaned.includes("cgpa") || cleaned === "gpa") return "cgpa";
  if (
    cleaned.includes("branch") ||
    cleaned.includes("department") ||
    cleaned.includes("dept") ||
    cleaned.includes("stream") ||
    cleaned.includes("major")
  ) {
    return "branch";
  }
  if (cleaned.includes("disciplin")) return "disciplinary_hold";
  if (cleaned.includes("attendance")) return "attendance_percentage";
  if (cleaned.includes("10th") || cleaned.includes("tenth") || cleaned.includes("class_10")) {
    return "tenth_percentage";
  }
  if (cleaned.includes("12th") || cleaned.includes("twelfth") || cleaned.includes("class_12")) {
    return "twelfth_percentage";
  }
  if (
    cleaned.includes("grad_year") ||
    cleaned.includes("graduation") ||
    cleaned.includes("passing_year") ||
    cleaned.includes("batch")
  ) {
    return "graduation_year";
  }
  if (cleaned.includes("intern")) return "internship_completed";
  if (
    cleaned.includes("offer") &&
    !cleaned.includes("ctc") &&
    !cleaned.includes("salary") &&
    !cleaned.includes("package")
  ) {
    return "has_existing_offer";
  }
  if ((cleaned.includes("backlog") || cleaned.includes("arrear")) && !cleaned.startsWith("no_")) {
    return cleaned.includes("history") || cleaned.includes("past") || cleaned.includes("total")
      ? "history_of_backlogs"
      : "active_backlogs";
  }

  return cleaned;
}

function normalizeBranchValue(val: PrimitiveValue): PrimitiveValue {
  if (typeof val === "string") {
    const key = val.trim().toLowerCase();
    return BRANCH_ALIASES[key] ?? val.trim().toUpperCase();
  }
  if (Array.isArray(val)) {
    return val.map((item) => {
      const key = String(item).trim().toLowerCase();
      return BRANCH_ALIASES[key] ?? String(item).trim().toUpperCase();
    });
  }
  return val;
}

function inferCategoryFromRawText(
  rawDoc: InputDocument,
  role: "policy" | "fact" | "waiver"
): DocCategory {
  const txt = `${rawDoc.type ?? ""} ${rawDoc.title ?? ""} ${rawDoc.text}`.toLowerCase();

  if (/\b(whatsapp|slack|rumor|heard|trust me|friend|gossip|unofficial|chat)\b/.test(txt)) {
    return "informal_message";
  }
  if (role === "waiver") return "official_waiver";

  if (role === "policy") {
    if (/\b(draft|proposed|tentative|unapproved|preliminary)\b/.test(txt)) {
      return "draft_policy";
    }
    if (/\b(addendum|amendment|corrigendum)\b/.test(txt)) {
      return "policy_addendum";
    }
    return "final_policy";
  }

  if (/\b(corrigendum|correction|revis(ed|ing)|revaluation|updated)\b/.test(txt)) {
    return "official_correction";
  }
  return "official_record";
}

/**
 * Deterministic identity guard: catches same-first-name or different-roll-number distractors
 * (e.g., "Asha Menon (21EC088)" when question asks about "Asha Verma (21CS014)").
 */
function isDifferentStudentDoc(
  question: string,
  targetStudent: string,
  rawText: string
): boolean {
  const targetContext = `${question} ${targetStudent}`;
  const targetRolls = Array.from(
    new Set((targetContext.toUpperCase().match(ROLL_ID_REGEX) ?? []))
  );
  const docRolls = Array.from(
    new Set((rawText.toUpperCase().match(ROLL_ID_REGEX) ?? []))
  );

  // If question specifies a roll number and doc has a different roll number (without the target's)
  if (
    targetRolls.length > 0 &&
    docRolls.length > 0 &&
    !targetRolls.some((r) => docRolls.includes(r))
  ) {
    return true;
  }

  // If targetStudent has first + last name (e.g. "Asha Verma"), reject docs mentioning "Asha <OtherSurname>" without "Verma"
  const cleanName = targetStudent.replace(/\(.*?\)/g, "").trim();
  const parts = cleanName.split(/\s+/).filter((p) => /^[A-Za-z]+$/.test(p));
  if (parts.length >= 2) {
    const first = parts[0];
    const last = parts[parts.length - 1];
    const hasLast = new RegExp(`\\b${last}\\b`, "i").test(rawText);
    if (!hasLast) {
      const sameFirstPattern = new RegExp(`\\b${first}\\s+([A-Z][a-z]{2,})\\b`, "g");
      const nonSurnames = new Set([
        "Has",
        "Had",
        "Holds",
        "Currently",
        "Completed",
        "Cleared",
        "Submitted",
        "Received",
        "Roll",
        "Branch",
        "Department",
        "Student",
        "Candidate",
      ]);
      for (const m of rawText.matchAll(sameFirstPattern)) {
        const nextWord = m[1];
        if (nextWord.toLowerCase() !== last.toLowerCase() && !nonSurnames.has(nextWord)) {
          return true;
        }
      }
    }
  }

  return false;
}

const SYSTEM_PROMPT = `You are a precision information-extraction engine for a campus placement office.
Read the question and up to 30 short documents. Return strict JSON with ONLY relevant documents, policy rules, student facts, and official waivers.
Do NOT decide final eligibility. Extract EVERY requirement clause and EVERY student fact completely.

COMPLETENESS CHECKLIST (DO NOT SKIP):
1. MULTI-CLAUSE POLICIES: If one policy sentence mentions 3 criteria ("Minimum CGPA 7.0, 0 active backlogs, open to CSE and IT"), emit 3 SEPARATE objects in "policyRules" (cgpa, active_backlogs, branch). NEVER drop a clause!
2. MULTI-FACT STUDENT RECORDS: If one student record mentions multiple attributes — EVEN INSIDE PARENTHESES — such as "Asha Verma (Roll 21CS014, Branch: CSE) holds CGPA 7.3", emit SEPARATE "studentFacts" for EACH attribute (branch="CSE", cgpa=7.3).
3. CAMPUS-WIDE POLICIES: General university/campus placement policies applying to "all drives" (e.g., disciplinary hold ban, one-offer policy, attendance rule) ALWAYS apply to the target drive! Classify them as "final_policy" with "appliesToTarget": true and extract their rule (e.g., attribute: "disciplinary_hold", operator: "boolean_false", value: false). Also extract ANY official dean/registrar/disciplinary record for the target student!
4. EVERY docId referenced in policyRules, studentFacts, or waivers MUST also appear in "documents".
5. OMIT NOISE: Omit completely unrelated documents (cafeteria, buses, unrelated students, unrelated companies) from "documents".

CATEGORIES:
- "final_policy": Official/final policy for target company OR campus-wide placement policy applying to all drives.
- "policy_addendum": Official amendment/corrigendum updating a final policy.
- "draft_policy": Draft, proposed, tentative, or unapproved policy.
- "official_record": Official registrar/exam-cell/ERP/placement-office/dean record for the target student.
- "official_correction": Official revised/corrected/revaluated student record replacing an earlier record/value.
- "official_waiver": Official exemption/waiver by dean or placement officer for the target student.
- "informal_message": WhatsApp, Slack, rumor, peer message, or unverified student self-claim.

CRITICAL RULES:
- Identity disambiguation: If the question gives only a first name (e.g. "Asha") and only one student in the packet has that first name ("Asha Verma"), they ARE the target student (appliesToTarget: true). Exclude another student ONLY if their surname or roll number actively conflicts.
- Partial vs whole supersession:
  * Put IDs in document "supersedesWholeDoc" ONLY if the ENTIRE earlier doc is replaced (e.g., final replaces draft).
  * If a correction updates ONLY ONE field (e.g., revises CGPA in D11 while D11 also holds backlogs), leave "supersedesWholeDoc": [] and put ["D11"] in "supersedesDocIds" on that specific studentFact or policyRule.
  * If two parallel official records disagree on the current value (e.g., ERP vs Registrar, neither marked as a correction), do NOT link supersedes — keep both as "official_record".
- Exact canonical attribute names:
  * "cgpa" (number)
  * "active_backlogs" (number; policy "zero/no active backlogs" => operator "<=", value 0; student "no/zero active backlogs" => value 0; student "1 active backlog" => value 1)
  * "history_of_backlogs" (number)
  * "branch" (uppercase short code e.g. "CSE", "IT", "ECE"; policy "CSE and IT" => operator "in", value ["CSE", "IT"])
  * "disciplinary_hold" (boolean; policy "active disciplinary hold is ineligible" => operator "boolean_false", value false; student "has an active disciplinary hold" => value true)
  * "has_existing_offer" (boolean; policy "must not hold an existing offer" => operator "boolean_false", value false)
  * "graduation_year" (number), "tenth_percentage" (number), "twelfth_percentage" (number), "attendance_percentage" (number), "internship_completed" (boolean).
- Conditional rules: set "condition": {"attribute":"branch","operator":"==","value":"ECE"}.
- OR rules: set same non-null "orGroup" string on alternatives; null otherwise.
- "Revised from 6.8 to 7.4" => extract ONLY new value 7.4. Pending/unavailable official fact => value: null, isExplicitlyUnknown: true.

Output ONLY valid JSON:
{
  "targetStudent": "string",
  "targetCompany": "string",
  "documents": [{"id":"D1","category":"final_policy","appliesToTarget":true,"date":null,"supersedesWholeDoc":[],"summary":"short summary"}],
  "policyRules": [{"docId":"D1","attribute":"cgpa","operator":">=","value":7.0,"description":"CGPA >= 7.0","appliesToTarget":true,"supersedesDocIds":[],"condition":null,"orGroup":null}],
  "studentFacts": [{"docId":"D3","attribute":"cgpa","value":7.2,"isExplicitlyUnknown":false,"supersedesDocIds":[],"appliesToTarget":true,"description":"7.2 CGPA"}],
  "waivers": [{"docId":"D9","attribute":"cgpa","appliesToTarget":true,"reason":"waiver"}]
}`;

export async function extractStructuredFacts(
  req: ContextWarRequest
): Promise<{ extraction: ExtractionOutput; modelUsed: string }> {
  const rawDocMap = new Map(req.documents.map((d) => [d.id, d]));

  const formattedDocs = req.documents
    .map((doc) => {
      const metaParts = [doc.type, doc.title, doc.date, doc.source]
        .filter(Boolean)
        .join(" | ");
      const header = metaParts ? `[${doc.id}] (${metaParts})` : `[${doc.id}]`;
      return `${header}: ${doc.text}`;
    })
    .join("\n");

  const baseUserPrompt = `Case ID: ${req.case_id}
Question: ${req.question}

Documents (${req.documents.length} total):
${formattedDocs}`;

  let parsed: ExtractionOutput | null = null;
  let modelUsed = "";
  let lastZodError = "";

  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt =
      attempt === 0
        ? baseUserPrompt
        : `${baseUserPrompt}\n\nPrevious JSON failed schema validation (${lastZodError}). Fix the JSON strictly to match the required schema.`;

    const res = await callGroqJson(SYSTEM_PROMPT, prompt);
    modelUsed = res.modelUsed;
    const result = ExtractionOutputSchema.safeParse(res.data);

    if (result.success) {
      parsed = result.data;
      break;
    }
    lastZodError = result.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
  }

  if (!parsed) {
    throw new Error(`Extraction schema validation failed: ${lastZodError}`);
  }

  const docById = new Map<string, ExtractedDoc>();
  for (const d of parsed.documents) {
    if (!rawDocMap.has(d.id)) continue;
    const rawDoc = rawDocMap.get(d.id)!;
    const wrongStudent =
      (d.category === "official_record" ||
        d.category === "official_correction" ||
        d.category === "official_waiver") &&
      isDifferentStudentDoc(req.question, parsed.targetStudent, rawDoc.text);

    docById.set(d.id, {
      ...d,
      appliesToTarget: wrongStudent ? false : d.appliesToTarget,
      supersedesWholeDoc: d.supersedesWholeDoc.filter(
        (id) => rawDocMap.has(id) && id !== d.id
      ),
    });
  }

  const policyRules = parsed.policyRules
    .filter((r) => rawDocMap.has(r.docId))
    .map((r) => {
      const attribute = normalizeAttribute(r.attribute);
      return {
        ...r,
        attribute,
        value: attribute === "branch" ? normalizeBranchValue(r.value) : r.value,
        supersedesDocIds: r.supersedesDocIds.filter(
          (id) => rawDocMap.has(id) && id !== r.docId
        ),
        condition: r.condition
          ? {
              ...r.condition,
              attribute: normalizeAttribute(r.condition.attribute),
              value:
                normalizeAttribute(r.condition.attribute) === "branch"
                  ? normalizeBranchValue(r.condition.value)
                  : r.condition.value,
            }
          : null,
      };
    });

  const studentFacts = parsed.studentFacts
    .filter((f) => rawDocMap.has(f.docId))
    .filter((f) => {
      const rawText = rawDocMap.get(f.docId)?.text ?? "";
      if (isDifferentStudentDoc(req.question, parsed!.targetStudent, rawText)) {
        return false;
      }
      if (!f.isExplicitlyUnknown && f.value !== null) return true;
      return EXPLICIT_UNKNOWN_REGEX.test(rawText);
    })
    .map((f) => {
      const attribute = normalizeAttribute(f.attribute);
      return {
        ...f,
        attribute,
        value: attribute === "branch" ? normalizeBranchValue(f.value) : f.value,
        supersedesDocIds: f.supersedesDocIds.filter(
          (id) => rawDocMap.has(id) && id !== f.docId
        ),
      };
    });

  const waivers = parsed.waivers
    .filter((w) => rawDocMap.has(w.docId))
    .filter((w) => {
      const rawText = rawDocMap.get(w.docId)?.text ?? "";
      return !isDifferentStudentDoc(req.question, parsed!.targetStudent, rawText);
    })
    .map((w) => ({
      ...w,
      attribute: normalizeAttribute(w.attribute),
    }));

  // Auto-hydrate any doc referenced in policyRules / studentFacts / waivers
  for (const r of policyRules) {
    const rawDoc = rawDocMap.get(r.docId)!;
    const existing = docById.get(r.docId);
    if (!existing) {
      docById.set(r.docId, {
        id: r.docId,
        category: inferCategoryFromRawText(rawDoc, "policy"),
        appliesToTarget: r.appliesToTarget,
        date: rawDoc.date ?? null,
        supersedesWholeDoc: [],
        summary: rawDoc.text.slice(0, 120),
      });
    } else if (existing.category === "official_record" && r.appliesToTarget) {
      existing.category = inferCategoryFromRawText(rawDoc, "policy");
    }
  }

  for (const f of studentFacts) {
    const rawDoc = rawDocMap.get(f.docId)!;
    if (!docById.has(f.docId)) {
      docById.set(f.docId, {
        id: f.docId,
        category: inferCategoryFromRawText(rawDoc, "fact"),
        appliesToTarget: f.appliesToTarget,
        date: rawDoc.date ?? null,
        supersedesWholeDoc: [],
        summary: rawDoc.text.slice(0, 120),
      });
    }
  }

  for (const w of waivers) {
    const rawDoc = rawDocMap.get(w.docId)!;
    if (!docById.has(w.docId)) {
      docById.set(w.docId, {
        id: w.docId,
        category: inferCategoryFromRawText(rawDoc, "waiver"),
        appliesToTarget: w.appliesToTarget,
        date: rawDoc.date ?? null,
        supersedesWholeDoc: [],
        summary: rawDoc.text.slice(0, 120),
      });
    }
  }

  // Deterministic backfill: if a target official record explicitly states "Branch: CSE" or "Department: IT"
  // (often inside parentheses) and the LLM forgot to emit a branch studentFact for that doc, recover it.
  const hasBranchFact = studentFacts.some(
    (f) => f.appliesToTarget && f.attribute === "branch"
  );
  if (!hasBranchFact) {
    for (const doc of docById.values()) {
      if (
        !doc.appliesToTarget ||
        (doc.category !== "official_record" && doc.category !== "official_correction")
      ) {
        continue;
      }
      const rawText = rawDocMap.get(doc.id)?.text ?? "";
      const branchMatch = rawText.match(
        /\b(?:branch|department|dept)\s*[:\-]\s*([A-Za-z& ]{2,35}?)(?:[),.;]|$)/i
      );
      if (branchMatch) {
        const normalized = normalizeBranchValue(branchMatch[1]);
        studentFacts.push({
          docId: doc.id,
          attribute: "branch",
          value: normalized,
          isExplicitlyUnknown: false,
          supersedesDocIds: [],
          appliesToTarget: true,
          description: `Extracted branch ${String(normalized)} from ${doc.id}`,
        });
      }
    }
  }

  return {
    extraction: {
      targetStudent: parsed.targetStudent,
      targetCompany: parsed.targetCompany,
      documents: Array.from(docById.values()),
      policyRules,
      studentFacts,
      waivers,
    },
    modelUsed,
  };
}
