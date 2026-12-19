
export interface InputDocument {
  id: string;
  text: string;
  type?: string;
  title?: string;
  date?: string;
  source?: string;
}

export interface ContextWarRequest {
  case_id: string;
  question: string;
  documents: InputDocument[];
}

export type Decision = "eligible" | "ineligible" | "insufficient_info";

// Strict output required by POST /api/context-war
export interface ContextWarResponse {
  decision: Decision;
  evidence: string[]; // 1 to 5 distinct valid document IDs
}

export type DocCategory =
  | "final_policy"
  | "policy_addendum"
  | "draft_policy"
  | "official_record"
  | "official_correction"
  | "official_waiver"
  | "informal_message"
  | "irrelevant";

export interface DocumentAudit {
  id: string;
  category: DocCategory;
  authorityRank: number;
  status:
    | "selected_evidence"
    | "active_unused"
    | "superseded"
    | "ignored_low_authority"
    | "irrelevant";
  supersededBy: string[];
  summary: string;
}

export interface RequirementEvaluation {
  attribute: string;
  ruleDescription: string;
  policyDocIds: string[];
  outcome: "satisfied" | "violated" | "missing" | "conflicting";
  studentDocIds: string[];
  detail: string;
}

// Rich debug output for Member 3's dashboard (POST /api/context-war/explain)
export interface ContextWarDebugResponse extends ContextWarResponse {
  case_id: string;
  targetStudent: string;
  targetCompany: string;
  reasoningSummary: string;
  evaluations: RequirementEvaluation[];
  documentAudit: DocumentAudit[];
  latencyMs: number;
  modelUsed: string;
}
