import { z } from "zod";

export const DocCategorySchema = z.enum([
  "final_policy",
  "policy_addendum",
  "draft_policy",
  "official_record",
  "official_correction",
  "official_waiver",
  "informal_message",
  "irrelevant",
]);

export const OperatorSchema = z.enum([
  ">=",
  "<=",
  ">",
  "<",
  "==",
  "!=",
  "in",
  "not_in",
  "boolean_true",
  "boolean_false",
]);

export const PrimitiveValueSchema = z.union([
  z.number(),
  z.string(),
  z.boolean(),
  z.array(z.string()),
  z.null(),
]);

export const ConditionSchema = z.object({
  attribute: z.string(),
  operator: OperatorSchema,
  value: PrimitiveValueSchema,
});

export const ExtractedDocSchema = z.object({
  id: z.string(),
  category: DocCategorySchema,
  appliesToTarget: z.boolean(),
  date: z.string().nullable().optional(),
  // ONLY list IDs here when the ENTIRE document is replaced (e.g., final replaces draft, full new transcript replaces old full transcript)
  supersedesWholeDoc: z.array(z.string()).default([]),
  summary: z.string().default(""),
});

export const PolicyRuleSchema = z.object({
  docId: z.string(),
  attribute: z.string(),
  operator: OperatorSchema,
  value: PrimitiveValueSchema,
  description: z.string(),
  appliesToTarget: z.boolean().default(true),
  // Attribute-level override (e.g., addendum overriding ONLY the cgpa rule in D1)
  supersedesDocIds: z.array(z.string()).default([]),
  // Optional condition: rule only applies if student satisfies this condition (e.g., branch == "ECE")
  condition: ConditionSchema.nullable().optional(),
  // Optional OR group: rules sharing the same non-null orGroup are satisfied if ANY rule in the group passes
  orGroup: z.string().nullable().optional(),
});

export const StudentFactSchema = z.object({
  docId: z.string(),
  attribute: z.string(),
  value: PrimitiveValueSchema,
  isExplicitlyUnknown: z.boolean().default(false),
  // Attribute-level correction (e.g., D4 corrects ONLY Asha's CGPA from D3 without touching D3's backlogs)
  supersedesDocIds: z.array(z.string()).default([]),
  appliesToTarget: z.boolean().default(true),
  description: z.string().default(""),
});

export const OfficialWaiverSchema = z.object({
  docId: z.string(),
  attribute: z.string(),
  appliesToTarget: z.boolean().default(true),
  reason: z.string().default(""),
});

export const ExtractionOutputSchema = z.object({
  targetStudent: z.string(),
  targetCompany: z.string(),
  documents: z.array(ExtractedDocSchema),
  policyRules: z.array(PolicyRuleSchema).default([]),
  studentFacts: z.array(StudentFactSchema).default([]),
  waivers: z.array(OfficialWaiverSchema).default([]),
});

export type ExtractionOutput = z.infer<typeof ExtractionOutputSchema>;
export type ExtractedDoc = z.infer<typeof ExtractedDocSchema>;
export type PolicyRule = z.infer<typeof PolicyRuleSchema>;
export type StudentFact = z.infer<typeof StudentFactSchema>;
export type OfficialWaiver = z.infer<typeof OfficialWaiverSchema>;
export type RuleCondition = z.infer<typeof ConditionSchema>;
export type PrimitiveValue = z.infer<typeof PrimitiveValueSchema>;

export interface ResolvedRuleGroup {
  attribute: string;
  description: string;
  operator: z.infer<typeof OperatorSchema>;
  value: PrimitiveValue;
  policyDocIds: string[];
  policyConflictDocIds?: string[];
  condition?: RuleCondition | null;
  orGroup?: string | null;
}

export interface ResolvedStudentFact {
  attribute: string;
  status: "known" | "explicitly_unknown" | "conflicting";
  variants: Array<{
    value: PrimitiveValue;
    docIds: string[];
  }>;
  unknownDocIds: string[];
}

export interface AuthorityResolutionResult {
  activeRules: ResolvedRuleGroup[];
  hasFinalPolicy: boolean;
  draftPolicyDocIds: string[];
  policyConflicts: Array<{ attribute: string; docIds: string[]; detail: string }>;
  studentFacts: Map<string, ResolvedStudentFact>;
  waiversByAttr: Map<string, string[]>;
  supersededByMap: Map<string, Set<string>>;
  authorityRankMap: Map<string, number>;
  docMap: Map<string, ExtractedDoc>;
}
