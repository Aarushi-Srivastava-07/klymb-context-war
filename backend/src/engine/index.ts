import type { ContextWarRequest, InputDocument } from "../../../shared/types.js";
export { runContextWar, toStrictResponse } from "./reasoningPipeline.js";
export { resolveAuthority } from "./authorityResolver.js";
export { evaluateEligibility } from "./decisionEngine.js";
export { findMinimalEvidenceSet } from "./evidenceOptimizer.js";

export interface NormalizedInputResult {
  ok: true;
  data: ContextWarRequest;
}

export interface NormalizedInputError {
  ok: false;
  error: string;
}

/**
 * Defensive request normalizer for POST /api/context-war.
 * Accepts minor key casing differences (case_id/caseId, text/content/body)
 * while strictly rejecting missing fields or duplicate document IDs.
 */
export function normalizeContextWarRequest(
  rawBody: unknown
): NormalizedInputResult | NormalizedInputError {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const body = rawBody as Record<string, unknown>;
  const caseIdRaw = body.case_id ?? body.caseId ?? body.id;
  const questionRaw = body.question ?? body.query;
  const docsRaw = body.documents ?? body.records;

  if (typeof caseIdRaw !== "string" || !caseIdRaw.trim()) {
    return { ok: false, error: "Missing or invalid 'case_id'." };
  }
  if (typeof questionRaw !== "string" || !questionRaw.trim()) {
    return { ok: false, error: "Missing or invalid 'question'." };
  }
  if (!Array.isArray(docsRaw) || docsRaw.length === 0) {
    return { ok: false, error: "'documents' must be a non-empty array." };
  }

  const seenIds = new Set<string>();
  const documents: InputDocument[] = [];

  for (let i = 0; i < docsRaw.length; i++) {
    const item = docsRaw[i];
    if (!item || typeof item !== "object") {
      return { ok: false, error: `Document at index ${i} must be an object.` };
    }
    const d = item as Record<string, unknown>;
    const id = d.id ?? d.doc_id ?? d.docId;
    const text = d.text ?? d.content ?? d.body;

    if (typeof id !== "string" || !id.trim()) {
      return { ok: false, error: `Document at index ${i} is missing a valid 'id'.` };
    }
    if (seenIds.has(id)) {
      return { ok: false, error: `Duplicate document ID detected: '${id}'.` };
    }
    if (typeof text !== "string" || !text.trim()) {
      return { ok: false, error: `Document '${id}' is missing valid 'text'.` };
    }

    seenIds.add(id);
    documents.push({
      id,
      text,
      type: typeof d.type === "string" ? d.type : undefined,
      title: typeof d.title === "string" ? d.title : undefined,
      date: typeof d.date === "string" ? d.date : undefined,
      source: typeof d.source === "string" ? d.source : undefined,
    });
  }

  return {
    ok: true,
    data: {
      case_id: caseIdRaw.trim(),
      question: questionRaw.trim(),
      documents,
    },
  };
}

// Ready-made demo presets for Member 3's dashboard & counterfactual live demo
export const DEMO_CASES: Array<{
  label: string;
  description: string;
  request: ContextWarRequest;
}> = [
  {
    label: "Demo 1 — Official Spec (Draft vs Final)",
    description: "Final policy (7.0) supersedes draft (7.5); Asha qualifies with [D1, D3, D5].",
    request: {
      case_id: "CW001",
      question: "Is Asha eligible for Nexa?",
      documents: [
        { id: "D1", text: "Final Placement Policy for Nexa: Requires CGPA of at least 7.0 and zero active backlogs." },
        { id: "D2", text: "DRAFT Policy for Nexa (unapproved): Proposed CGPA of 7.5." },
        { id: "D3", text: "Official Registrar Transcript: Asha has a 7.2 CGPA." },
        { id: "D4", text: "WhatsApp message from Rohan: I heard Nexa raised the cutoff to 8.0." },
        { id: "D5", text: "Official Exam Cell Record: Asha has no active backlogs." },
      ],
    },
  },
  {
    label: "Demo 2 — Official Correction Flip",
    description: "Registrar corrigendum revises Kabir's CGPA from 6.8 to 7.4 while preserving backlogs.",
    request: {
      case_id: "CW002",
      question: "Is Kabir Mehta eligible for ZenCore?",
      documents: [
        { id: "D1", text: "Final Eligibility Policy for ZenCore: Requires CGPA >= 7.0 and zero active backlogs." },
        { id: "D2", text: "Official Transcript: Kabir Mehta has a CGPA of 6.8 and 0 active backlogs." },
        { id: "D3", text: "Official Registrar Corrigendum (revising D2 CGPA after revaluation): Kabir Mehta's updated CGPA is 7.4." },
        { id: "D4", text: "Campus Cafeteria Notice: Lunch timing extended to 2:30 PM." },
      ],
    },
  },
  {
    label: "Demo 3 — Equal-Authority Conflict",
    description: "ERP says 7.7 while Registrar says 7.1 — triggers insufficient_info instead of guessing.",
    request: {
      case_id: "CW003",
      question: "Is Tanya Roy eligible for Nexa?",
      documents: [
        { id: "D1", text: "Final Policy for Nexa Drive: Requires CGPA >= 7.5 and 0 active backlogs." },
        { id: "D2", text: "Official ERP Academic Export (Nov 2026): Tanya Roy has CGPA 7.7." },
        { id: "D3", text: "Official Registrar Grade Sheet (Nov 2026): Tanya Roy has CGPA 7.1." },
        { id: "D4", text: "Official Exam Cell Record: Tanya Roy has 0 active backlogs." },
      ],
    },
  },
  {
    label: "Demo 4 — Disqualifier Short-Circuit",
    description: "Campus-wide disciplinary hold disqualifies immediately with just 2 citations.",
    request: {
      case_id: "CW004",
      question: "Is Rohan Kulkarni eligible for CloudPulse?",
      documents: [
        { id: "D1", text: "Final Placement Policy for CloudPulse: Requires CGPA >= 7.0 and branch in CSE or IT." },
        { id: "D2", text: "Final Campus Placement Policy (All Drives): Any student with an active disciplinary hold is strictly ineligible for all campus drives." },
        { id: "D3", text: "Official Dean of Students Register: Rohan Kulkarni has an active disciplinary hold effective November 2026." },
        { id: "D4", text: "Official Department Roster: Rohan Kulkarni is enrolled in CSE." },
      ],
    },
  },
];
