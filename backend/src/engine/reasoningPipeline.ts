import type {
  ContextWarDebugResponse,
  ContextWarRequest,
  ContextWarResponse,
  DocumentAudit,
} from "../../../shared/types.js";
import { resolveAuthority } from "./authorityResolver.js";
import { evaluateEligibility } from "./decisionEngine.js";
import { extractStructuredFacts } from "./factExtractor.js";

function sanitizeEvidence(
  rawEvidence: string[],
  validDocIds: string[]
): string[] {
  const validSet = new Set(validDocIds);
  const seen = new Set<string>();
  const clean: string[] = [];

  for (const id of rawEvidence) {
    if (validSet.has(id) && !seen.has(id)) {
      seen.add(id);
      clean.push(id);
      if (clean.length === 5) break;
    }
  }

  // Never return empty evidence (spec invalidates 0 IDs)
  if (clean.length === 0 && validDocIds.length > 0) {
    clean.push(validDocIds[0]);
  }
  return clean;
}

export async function runContextWar(
  req: ContextWarRequest
): Promise<ContextWarDebugResponse> {
  const start = Date.now();
  const validDocIds = req.documents.map((d) => d.id);

  const { extraction, modelUsed } = await extractStructuredFacts(req);
  const resolved = resolveAuthority(extraction);
  const outcome = evaluateEligibility(resolved);

  const safeEvidence = sanitizeEvidence(outcome.evidence, validDocIds);
  const evidenceSet = new Set(safeEvidence);

  // Build audit trail for Member 3's UI
  const documentAudit: DocumentAudit[] = req.documents.map((inputDoc) => {
    const ext = resolved.docMap.get(inputDoc.id);
    const rank = resolved.authorityRankMap.get(inputDoc.id) ?? 0;
    const supersededBy = Array.from(
      resolved.supersededByMap.get(inputDoc.id) ?? []
    );

    let status: DocumentAudit["status"] = "active_unused";
    if (evidenceSet.has(inputDoc.id)) {
      status = "selected_evidence";
    } else if (supersededBy.length > 0) {
      status = "superseded";
    } else if (!ext || ext.category === "irrelevant" || !ext.appliesToTarget) {
      status = "irrelevant";
    } else if (rank === 0) {
      status = "ignored_low_authority";
    }

    return {
      id: inputDoc.id,
      category: ext?.category ?? "irrelevant",
      authorityRank: rank,
      status,
      supersededBy,
      summary: ext?.summary ?? inputDoc.text.slice(0, 120),
    };
  });

  return {
    case_id: req.case_id,
    decision: outcome.decision,
    evidence: safeEvidence,
    targetStudent: extraction.targetStudent,
    targetCompany: extraction.targetCompany,
    reasoningSummary: outcome.reasoningSummary,
    evaluations: outcome.evaluations,
    documentAudit,
    latencyMs: Date.now() - start,
    modelUsed,
  };
}

// Strict payload for POST /api/context-war
export function toStrictResponse(
  debug: ContextWarDebugResponse
): ContextWarResponse {
  return {
    decision: debug.decision,
    evidence: debug.evidence,
  };
}
