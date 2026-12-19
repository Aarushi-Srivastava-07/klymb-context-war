import "dotenv/config";
import { describe, expect, it } from "vitest";
import { resolveAuthority } from "../src/engine/authorityResolver.js";
import { evaluateEligibility } from "../src/engine/decisionEngine.js";
import { runContextWar } from "../src/engine/reasoningPipeline.js";
import type { ExtractionOutput } from "../src/engine/types.js";
import type { Decision, InputDocument } from "../../shared/types.js";
import { scoreCase } from "./scorer.js";

// Generates realistic campus-placement noise to pad any scenario to 30 documents
function padTo30Docs(coreDocs: InputDocument[]): InputDocument[] {
  const usedIds = new Set(coreDocs.map((d) => d.id));
  const noisePool = [
    "Campus Cafeteria Notice: Lunch timing extended to 2:30 PM during placement week.",
    "Final Placement Policy for Vertex Cloud: Minimum CGPA 8.2, 0 backlogs, CSE only.",
    "Official Registrar Transcript: Rohan Deshmukh (21ME042) has CGPA 7.9 and 0 active backlogs.",
    "Placement Cell Reminder: Students must wear formal attire for pre-placement talks.",
    "Official Exam Cell Record: Kabir Joshi (21CS091) cleared 1 backlog in Supplementary Exam.",
    "Shuttle Bus Schedule: Bus 4 departs Main Gate at 8:15 AM for Auditorium B.",
    "Final Placement Policy for QuantBridge: Requires 10th >= 85%, 12th >= 85%, CGPA >= 8.5.",
    "Official Registrar Transcript: Meera Iyer (21IT019) has CGPA 8.6 and 0 active backlogs.",
    "WhatsApp Group (Placement 2027): Does anyone know if snacks are provided at the seminar?",
    "Library Circular: Extended night hours until 11 PM for final-year students.",
    "Official Placement Log: Vikram Rao (21EC011) accepted an offer from Helios Tech.",
    "Draft Policy for NovaSys: Proposed CGPA cutoff 6.5 (awaiting HR confirmation).",
    "IT Helpdesk Alert: Campus Wi-Fi maintenance scheduled for Sunday 2 AM to 4 AM.",
    "Official Registrar Transcript: Ananya Singh (21CS055) has CGPA 7.1 and 2 active backlogs.",
    "Training Cell Announcement: Mock aptitude test opens Friday at 5 PM on portal.",
    "Hostel Warden Memo: Late entry passes must be approved 24 hours in advance.",
    "Official Attendance Log: Dev Patel (21EE022) has 84% attendance in Semester 6.",
    "Final Placement Policy for AeroGrid: Open only to MECH and EEE graduates of 2027.",
    "Student Council Post: Register for the Winter Hackathon before Wednesday midnight.",
    "WhatsApp Forward: Senior said recruiters check LinkedIn profiles before interviews.",
    "Official Registrar Transcript: Sneha Kulkarni (21CS077) has CGPA 8.1 and 0 backlogs.",
    "Placement Portal FAQ: Resumes must be uploaded in single-page PDF format.",
    "Exam Cell Notice: Revaluation window for Semester 5 closes next Monday.",
    "Official Offer Register: Arjun Nair (21IT033) has no existing placement offers.",
    "Sports Complex Update: Badminton courts closed Thursday for floor polishing.",
    "Final Placement Policy for FinPulse: Requires CGPA >= 7.8 and no history of backlogs.",
    "Alumni Talk Invite: Product Management careers session at 4 PM in Seminar Hall 2.",
    "Official Transcript: Priya Menon (21CS088) has CGPA 6.9 and 0 active backlogs.",
  ];

  const result = [...coreDocs];
  let idx = 1;
  let noiseIdx = 0;
  while (result.length < 30 && noiseIdx < noisePool.length) {
    const candidateId = `D${idx++}`;
    if (!usedIds.has(candidateId)) {
      usedIds.add(candidateId);
      result.push({ id: candidateId, text: noisePool[noiseIdx++] });
    }
  }
  return result.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("v2 Deterministic Edge Cases (Zero API Calls)", () => {
  it("Partial correction updates CGPA in D4 while preserving backlogs from D3", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "Policy" },
        { id: "D3", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "Transcript: 6.8 CGPA, 0 backlogs" },
        { id: "D4", category: "official_correction", appliesToTarget: true, supersedesWholeDoc: [], summary: "CGPA revised to 7.4" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.0, description: "CGPA >= 7.0", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D1", attribute: "active_backlogs", operator: "<=", value: 0, description: "0 backlogs", appliesToTarget: true, supersedesDocIds: [] },
      ],
      studentFacts: [
        { docId: "D3", attribute: "cgpa", value: 6.8, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "6.8" },
        { docId: "D3", attribute: "active_backlogs", value: 0, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "0" },
        { docId: "D4", attribute: "cgpa", value: 7.4, isExplicitlyUnknown: false, supersedesDocIds: ["D3"], appliesToTarget: true, description: "7.4" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("eligible");
    expect(res.evidence.sort()).toEqual(["D1", "D3", "D4"]);
  });

  it("Policy addendum lowers CGPA without wiping out backlog rule in D1", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "CGPA >= 7.5, 0 backlogs" },
        { id: "D8", category: "policy_addendum", appliesToTarget: true, supersedesWholeDoc: [], summary: "CGPA lowered to 7.0" },
        { id: "D3", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "CGPA 7.2, 0 backlogs" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.5, description: "CGPA >= 7.5", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D1", attribute: "active_backlogs", operator: "<=", value: 0, description: "0 backlogs", appliesToTarget: true, supersedesDocIds: [] },
        { docId: "D8", attribute: "cgpa", operator: ">=", value: 7.0, description: "CGPA >= 7.0", appliesToTarget: true, supersedesDocIds: ["D1"] },
      ],
      studentFacts: [
        { docId: "D3", attribute: "cgpa", value: 7.2, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "7.2" },
        { docId: "D3", attribute: "active_backlogs", value: 0, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "0" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("eligible");
    expect(res.evidence.sort()).toEqual(["D1", "D3", "D8"]);
  });

  it("Conditional branch rule activates ONLY for matching branch", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "CSE >= 7.0, ECE >= 7.5" },
        { id: "D2", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "CSE, 7.2 CGPA" },
      ],
      policyRules: [
        {
          docId: "D1",
          attribute: "cgpa",
          operator: ">=",
          value: 7.0,
          description: "CSE CGPA >= 7.0",
          appliesToTarget: true,
          supersedesDocIds: [],
          condition: { attribute: "branch", operator: "==", value: "CSE" },
        },
        {
          docId: "D1",
          attribute: "cgpa",
          operator: ">=",
          value: 7.5,
          description: "ECE CGPA >= 7.5",
          appliesToTarget: true,
          supersedesDocIds: [],
          condition: { attribute: "branch", operator: "==", value: "ECE" },
        },
      ],
      studentFacts: [
        { docId: "D2", attribute: "branch", value: "CSE", isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "CSE" },
        { docId: "D2", attribute: "cgpa", value: 7.2, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "7.2" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("eligible");
    expect(res.evidence.sort()).toEqual(["D1", "D2"]);
  });

  it("OR rule passes when alternative internship condition is satisfied", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "CGPA >= 7.5 OR internship" },
        { id: "D3", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "CGPA 7.1" },
        { id: "D6", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "Completed internship" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.5, description: "CGPA >= 7.5", appliesToTarget: true, supersedesDocIds: [], orGroup: "g1" },
        { docId: "D1", attribute: "internship_completed", operator: "boolean_true", value: true, description: "Internship completed", appliesToTarget: true, supersedesDocIds: [], orGroup: "g1" },
      ],
      studentFacts: [
        { docId: "D3", attribute: "cgpa", value: 7.1, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "7.1" },
        { docId: "D6", attribute: "internship_completed", value: true, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "Yes" },
      ],
      waivers: [],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("eligible");
    // Only needs D1 and D6 — NOT D3!
    expect(res.evidence.sort()).toEqual(["D1", "D6"]);
  });

  it("Official waiver satisfies violated requirement", () => {
    const extraction: ExtractionOutput = {
      targetStudent: "Asha",
      targetCompany: "Nexa",
      documents: [
        { id: "D1", category: "final_policy", appliesToTarget: true, supersedesWholeDoc: [], summary: "CGPA >= 7.0" },
        { id: "D3", category: "official_record", appliesToTarget: true, supersedesWholeDoc: [], summary: "CGPA 6.8" },
        { id: "D9", category: "official_waiver", appliesToTarget: true, supersedesWholeDoc: [], summary: "Dean waived CGPA" },
      ],
      policyRules: [
        { docId: "D1", attribute: "cgpa", operator: ">=", value: 7.0, description: "CGPA >= 7.0", appliesToTarget: true, supersedesDocIds: [] },
      ],
      studentFacts: [
        { docId: "D3", attribute: "cgpa", value: 6.8, isExplicitlyUnknown: false, supersedesDocIds: [], appliesToTarget: true, description: "6.8" },
      ],
      waivers: [
        { docId: "D9", attribute: "cgpa", appliesToTarget: true, reason: "Dean waiver" },
      ],
    };

    const res = evaluateEligibility(resolveAuthority(extraction));
    expect(res.decision).toBe("eligible");
    expect(res.evidence.sort()).toEqual(["D1", "D9"]);
  });
});

interface LiveBenchmarkCase {
  id: string;
  name: string;
  question: string;
  coreDocs: InputDocument[];
  expectedDecision: Decision;
  acceptedEvidenceSets: string[][];
}

const LIVE_30DOC_CASES: LiveBenchmarkCase[] = [
  {
    id: "ADV_01",
    name: "Same-first-name distractor + draft policy + WhatsApp rumor",
    question: "Is Asha Verma (21CS014) eligible for Nexa?",
    coreDocs: [
      { id: "D4", text: "FINAL Placement Policy - Nexa Drive: Minimum CGPA 7.0, 0 active backlogs, open to CSE and IT." },
      { id: "D9", text: "DRAFT Policy - Nexa Drive (v0.1, unapproved): Proposed minimum CGPA 7.8." },
      { id: "D14", text: "Official Registrar Record: Asha Verma (Roll 21CS014, Branch: CSE) holds CGPA 7.3." },
      { id: "D19", text: "Official Exam Cell Clearance: Asha Verma (21CS014) has zero active backlogs." },
      { id: "D22", text: "Official Registrar Record: Asha Menon (Roll 21EC088, Branch: ECE) has CGPA 6.2 and 2 active backlogs." },
      { id: "D27", text: "WhatsApp message from Rahul: Bro I think Asha Verma has a standing backlog from Sem 4." },
    ],
    expectedDecision: "eligible",
    acceptedEvidenceSets: [["D4", "D14", "D19"]],
  },
  {
    id: "ADV_02",
    name: "Partial official correction reverses eligibility (6.8 -> 7.4) preserving backlogs",
    question: "Is Kabir Mehta eligible for ZenCore?",
    coreDocs: [
      { id: "D2", text: "Final Eligibility Policy for ZenCore: Requires CGPA >= 7.0 and zero active backlogs." },
      { id: "D11", text: "Official Transcript: Kabir Mehta has a CGPA of 6.8 and 0 active backlogs." },
      { id: "D24", text: "Official Registrar Corrigendum (revising D11 CGPA after revaluation): Kabir Mehta's updated CGPA is 7.4." },
    ],
    expectedDecision: "eligible",
    acceptedEvidenceSets: [["D2", "D11", "D24"]],
  },
  {
    id: "ADV_03",
    name: "Counterfactual disqualifier short-circuit (ignore CGPA when backlog fails)",
    question: "Is Nisha Rao eligible for Nexa?",
    coreDocs: [
      { id: "D3", text: "Final Placement Policy for Nexa: Minimum CGPA 7.0 and 0 active backlogs required." },
      { id: "D8", text: "Official Registrar Transcript: Nisha Rao has a CGPA of 8.9." },
      { id: "D16", text: "Official Exam Cell Record: Nisha Rao currently has 1 active backlog in Computer Networks." },
    ],
    expectedDecision: "ineligible",
    acceptedEvidenceSets: [["D3", "D16"]],
  },
  {
    id: "ADV_04",
    name: "Campus-wide disciplinary hold disqualifies despite missing CGPA",
    question: "Is Rohan Kulkarni eligible for CloudPulse?",
    coreDocs: [
      { id: "D5", text: "Final Placement Policy for CloudPulse: Requires CGPA >= 7.0 and branch in CSE or IT." },
      { id: "D12", text: "Final Campus Placement Policy (All Drives): Any student with an active disciplinary hold is strictly ineligible for all campus drives." },
      { id: "D21", text: "Official Dean of Students Register: Rohan Kulkarni has an active disciplinary hold effective November 2026." },
      { id: "D26", text: "Official Department Roster: Rohan Kulkarni is enrolled in CSE." },
    ],
    expectedDecision: "ineligible",
    acceptedEvidenceSets: [["D12", "D21"]],
  },
  {
    id: "ADV_05",
    name: "Equal-authority conflict (ERP vs Registrar) -> insufficient_info",
    question: "Is Tanya Roy eligible for Nexa?",
    coreDocs: [
      { id: "D6", text: "Final Policy for Nexa Drive: Requires CGPA >= 7.5 and 0 active backlogs." },
      { id: "D13", text: "Official ERP Academic Export (Nov 2026): Tanya Roy has CGPA 7.7." },
      { id: "D18", text: "Official Registrar Grade Sheet (Nov 2026): Tanya Roy has CGPA 7.1." },
      { id: "D25", text: "Official Exam Cell Record: Tanya Roy has 0 active backlogs." },
    ],
    expectedDecision: "insufficient_info",
    acceptedEvidenceSets: [["D6", "D13", "D18"], ["D13", "D18"]],
  },
  {
    id: "ADV_06",
    name: "Missing required backlog record (only WhatsApp claim exists) -> insufficient_info",
    question: "Is Siddharth Nair eligible for Nexa?",
    coreDocs: [
      { id: "D7", text: "Final Policy for Nexa: Minimum CGPA 7.0 and zero active backlogs." },
      { id: "D15", text: "Official Registrar Transcript: Siddharth Nair has CGPA 8.1." },
      { id: "D23", text: "WhatsApp message from Siddharth: I definitely have zero backlogs, trust me." },
    ],
    expectedDecision: "insufficient_info",
    acceptedEvidenceSets: [["D7"], ["D7", "D15"]],
  },
];

describe("Live 30-Document Adversarial Benchmark (Groq)", () => {
  it("Scores >= 90 average across 6 full 30-document adversarial cases", async () => {
    if (!process.env.GROQ_API_KEY && !process.env.GROQ_API_KEYS) {
      console.warn("Skipping live 30-doc benchmark: GROQ_API_KEY not set");
      return;
    }

    const scores: Array<{
      id: string;
      expected: Decision;
      got: Decision;
      evidence: string[];
      score: number;
      latencyMs: number;
    }> = [];

    for (const tc of LIVE_30DOC_CASES) {
      const docs30 = padTo30Docs(tc.coreDocs);
      expect(docs30.length).toBe(30);

      const res = await runContextWar({
        case_id: tc.id,
        question: tc.question,
        documents: docs30,
      });

      const pts = scoreCase(
        res,
        tc.expectedDecision,
        tc.acceptedEvidenceSets,
        docs30.map((d) => d.id)
      );

      console.log(
        `[${tc.id}] ${res.decision} (exp: ${tc.expectedDecision}) | ev: [${res.evidence.join(", ")}] | score: ${pts}/100 | ${res.modelUsed} (${res.latencyMs}ms)`
      );
      if (pts < 100) {
        console.log(`   ↳ Debug [${tc.id}]:`, res.reasoningSummary, res.evaluations);
      }

      scores.push({
        id: tc.id,
        expected: tc.expectedDecision,
        got: res.decision,
        evidence: res.evidence,
        score: pts,
        latencyMs: res.latencyMs,
      });

      await pause(500);
    }

    console.table(scores);
    const avg = scores.reduce((sum, s) => sum + s.score, 0) / scores.length;
    console.log(`\n>>> LIVE 30-DOC BENCHMARK AVERAGE: ${avg.toFixed(2)} / 100 <<<\n`);

    expect(avg).toBeGreaterThanOrEqual(90);
  }, 120000);
});
