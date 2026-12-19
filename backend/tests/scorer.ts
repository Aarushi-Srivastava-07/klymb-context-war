import type { Decision } from "../../shared/types.js";

// Exact hackathon scoring formula
export function scoreCase(
  submitted: { decision: Decision; evidence: string[] },
  expectedDecision: Decision,
  acceptedEvidenceSets: string[][],
  validDocIds: string[]
): number {
  const validSet = new Set(validDocIds);
  const unique = new Set(submitted.evidence);
  if (
    submitted.evidence.length < 1 ||
    submitted.evidence.length > 5 ||
    unique.size !== submitted.evidence.length ||
    submitted.evidence.some((id) => !validSet.has(id))
  ) {
    return 0; // Invalid response earns zero
  }

  const decisionPts = submitted.decision === expectedDecision ? 40 : 0;
  let bestEvidencePts = 0;

  for (const expSet of acceptedEvidenceSets) {
    const expLookup = new Set(expSet);
    const matching = submitted.evidence.filter((id) => expLookup.has(id)).length;
    const pts = (120 * matching) / (submitted.evidence.length + expSet.length);
    if (pts > bestEvidencePts) bestEvidencePts = pts;
  }

  return Math.round((decisionPts + bestEvidencePts) * 100) / 100;
}
