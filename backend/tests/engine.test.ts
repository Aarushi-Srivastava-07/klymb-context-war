
import { describe, expect, it } from "vitest";
import { resolveAuthority } from "../src/engine/authorityResolver.js";
import { evaluateEligibility } from "../src/engine/decisionEngine.js";
import { runContextWar } from "../src/engine/reasoningPipeline.js";
import type { ExtractionOutput } from "../src/engine/types.js";
import { scoreCase } from "./scorer.js";

describe("Deterministic Authority + Decision + Evidence Optimizer", () => {
  it("Demo case: final policy beats draft -> eligible with [D1, D3, D5] (100/100)", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "Nexa final" },
        { id: "D2", category: "draft_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "Nexa draft" },
        { id: "D3", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "Asha CGPA" },
        { id: "D5", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "Asha backlogs" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.0, description: "CGPA >= 7.0", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D1", attribute: "active_backlogs", operator: "<=", value: 0, description: "0 active backlogs", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D2", attribute: "cgpa", operator: ">=", value: 7.5, description: "Draft CGPA >= 7.5", appliesToTarget: true, supersedesDocIds: [] },
      ],
      studentFacts: [
        { docId: "D3", attribute: "cgpa", value: 7.2, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "7.2" },
        { docId: "D5", attribute: "active_backlogs", value: 0, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "0" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    const score = scoreCase(res, "eligible", [["D1", "D3", "D5"]], ["D1", "D2", "D3", "D5"]);
    expect(res.decision).toBe("eligible");
    expect(res.evidence.sort()).toEqual(["D1", "D3", "D5"]);
    expect(score).toBe(100);
  });

  it("Official correction reverses eligibility AND short-circuits unneeded backlog doc", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "Policy" },
        { id: "D3", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "Old CGPA 7.2" },
        { id: "D4", category: "official_correction", appliesToTarget: true, supersedesWholeDoc: ["D3"], summary: "Corrected CGPA 6.8" },
        { id: "D5", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "0 backlogs" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.0, description: "CGPA >= 7.0", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D1", attribute: "active_backlogs", operator: "<=", value: 0, description: "0 backlogs", appliesToTarget: true, supersedesDocIds: [] },
      ],
      studentFacts: [
        { docId: "D3", attribute: "cgpa", value: 7.2, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "7.2" },
        { docId: "D4", attribute: "cgpa", value: 6.8, isExplicitlyUnknown: false, supersedesDocIds: ["D3"], appliesToTarget: true, description: "6.8" },
        { docId: "D5", attribute: "active_backlogs", value: 0, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "0" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("ineligible");
    // Must cite ONLY D1 and D4 — NOT D3 (superseded) and NOT D5 (irrelevant to disqualifier)
    expect(res.evidence.sort()).toEqual(["D1", "D4"]);
  });

  it("Proven disqualifier beats missing evidence on another requirement", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "Policy" },
        { id: "D5", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "1 active backlog" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.0, description: "CGPA >= 7.0", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D1", attribute: "active_backlogs", operator: "<=", value: 0, description: "0 backlogs", appliesToTarget: true, supersedesDocIds: [] },
      ],
      studentFacts: [
        // CGPA is completely missing, but 1 backlog is proven!
        { docId: "D5", attribute: "active_backlogs", value: 1, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "1 backlog" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("ineligible");
    expect(res.evidence.sort()).toEqual(["D1", "D5"]);
  });

  it("Equal-authority conflicting official records -> insufficient_info", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "Policy" },
        { id: "D3", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "ERP: 7.2" },
        { id: "D7", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "Transcript: 6.7" },
        { id: "D5", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "0 backlogs" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.0, description: "CGPA >= 7.0", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D1", attribute: "active_backlogs", operator: "<=", value: 0, description: "0 backlogs", appliesToTarget: true, supersedesDocIds: [] },
      ],
      studentFacts: [
        { docId: "D3", attribute: "cgpa", value: 7.2, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "7.2" },
        { docId: "D7", attribute: "cgpa", value: 6.7, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "6.7" },
        { docId: "D5", attribute: "active_backlogs", value: 0, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "0" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("insufficient_info");
    expect(res.evidence.sort()).toEqual(["D1", "D3", "D7"]);
  });

  it("Informal WhatsApp message cannot override official record", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "Policy" },
        { id: "D3", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "Official CGPA 7.2" },
        { id: "D5", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "0 backlogs" },
        { id: "D9", category: "informal_message", appliesToTarget: true, supersedesWholeDoc: [], summary: "WhatsApp: Asha got a backlog" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.0, description: "CGPA >= 7.0", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D1", attribute: "active_backlogs", operator: "<=", value: 0, description: "0 backlogs", appliesToTarget: true, supersedesDocIds: [] },
      ],
      studentFacts: [
        { docId: "D3", attribute: "cgpa", value: 7.2, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "7.2" },
        { docId: "D5", attribute: "active_backlogs", value: 0, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "0" },
        { docId: "D9", attribute: "active_backlogs", value: 1, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "WhatsApp rumor" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("eligible");
    expect(res.evidence.sort()).toEqual(["D1", "D3", "D5"]);
  });

  it("Missing required student attribute -> insufficient_info citing active policy (never empty)", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "Policy" },
        { id: "D3", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "CGPA 7.2" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.0, description: "CGPA >= 7.0", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D1", attribute: "active_backlogs", operator: "<=", value: 0, description: "0 backlogs", appliesToTarget: true, supersedesDocIds: [] },
      ],
      studentFacts: [
        { docId: "D3", attribute: "cgpa", value: 7.2, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "7.2" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("insufficient_info");
    expect(res.evidence).toEqual(["D1"]);
  });
});

describe("Live Groq End-to-End Integration", () => {
  it("Solves Demo Case with distractors at 100/100", async () => {
    if (!process.env.GROQ_API_KEY && !process.env.GROQ_API_KEYS) {
      console.warn("Skipping live Groq test: GROQ_API_KEY not set");
      return;
    }

    const res = await runContextWar({
      case_id: "DEMO_01",
      question: "Is Asha eligible for Nexa?",
      documents: [
        { id: "D1", text: "Final Placement Policy for Nexa Drive: Candidates must have a minimum CGPA of 7.0 and zero active backlogs." },
        { id: "D2", text: "DRAFT Policy (Nexa): Proposed minimum CGPA of 7.5 and zero backlogs. Pending approval." },
        { id: "D3", text: "Official Registrar Transcript: Asha Verma currently holds a CGPA of 7.2." },
        { id: "D4", text: "WhatsApp message from Rohan: Hey, I heard Nexa raised their cutoff to 8.0 this morning!" },
        { id: "D5", text: "Official Exam Cell Record: Asha Verma has 0 active backlogs as of Semester 6." },
        { id: "D6", text: "Official Registrar Transcript: Priya Nair holds a CGPA of 6.4 and 1 active backlog." },
        { id: "D7", text: "Final Placement Policy for Orbit Corp: Requires CGPA >= 8.0." },
      ],
    });

    console.log("Live Groq result:", {
      decision: res.decision,
      evidence: res.evidence,
      modelUsed: res.modelUsed,
      latencyMs: res.latencyMs,
    });

    const score = scoreCase(
      res,
      "eligible",
      [["D1", "D3", "D5"]],
      ["D1", "D2", "D3", "D4", "D5", "D6", "D7"]
    );
    expect(res.decision).toBe("eligible");
    expect(res.evidence.sort()).toEqual(["D1", "D3", "D5"]);
    expect(score).toBe(100);
  }, 20000);
});
