import "dotenv/config";
import { describe, expect, it } from "vitest";
import { runContextWar } from "../src/engine/index.js";
import type { InputDocument } from "../../shared/types.js";
import { scoreCase } from "./scorer.js";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Counterfactual Reversals & Rare Policy Cases (Live Groq)", () => {
  it("Passes counterfactual single-fact flips, waivers, addendums, and draft-only packets", async () => {
    if (!process.env.GROQ_API_KEY && !process.env.GROQ_API_KEYS) {
      console.warn("Skipping live counterfactual suite: GROQ_API_KEY not set");
      return;
    }

    // Pair 1: Single CGPA change flips eligible (7.2) -> ineligible (6.9) AND shrinks evidence from 3 docs to 2!
    const baseDocs = (cgpa: string): InputDocument[] => [
      { id: "D1", text: "Final Placement Policy for Nexa: Minimum CGPA 7.0 and zero active backlogs." },
      { id: "D2", text: "DRAFT Policy for Nexa: Proposed CGPA 7.5." },
      { id: "D3", text: `Official Registrar Transcript: Asha Verma has a CGPA of ${cgpa}.` },
      { id: "D4", text: "Official Exam Cell Record: Asha Verma has 0 active backlogs." },
      { id: "D5", text: "Shuttle Bus Schedule: Bus 2 leaves at 8:00 AM." },
    ];

    const cfEligible = await runContextWar({
      case_id: "CF_1A",
      question: "Is Asha Verma eligible for Nexa?",
      documents: baseDocs("7.2"),
    });
    const s1 = scoreCase(cfEligible, "eligible", [["D1", "D3", "D4"]], ["D1", "D2", "D3", "D4", "D5"]);
    console.log(`[CF_1A] ${cfEligible.decision} | ev: [${cfEligible.evidence.join(", ")}] | score: ${s1}/100`);
    await pause(500);

    const cfIneligible = await runContextWar({
      case_id: "CF_1B",
      question: "Is Asha Verma eligible for Nexa?",
      documents: baseDocs("6.9"),
    });
    const s2 = scoreCase(cfIneligible, "ineligible", [["D1", "D3"]], ["D1", "D2", "D3", "D4", "D5"]);
    console.log(`[CF_1B] ${cfIneligible.decision} | ev: [${cfIneligible.evidence.join(", ")}] | score: ${s2}/100`);
    await pause(500);

    // Case 2: Policy addendum lowers CGPA from 7.5 to 7.0 without dropping backlog rule
    const addendumDocs: InputDocument[] = [
      { id: "D1", text: "Final Placement Policy for ApexTech: Minimum CGPA 7.5 and 0 active backlogs." },
      { id: "D2", text: "Official Policy Addendum (ApexTech): Minimum CGPA requirement in D1 is lowered to 7.0; all other criteria remain unchanged." },
      { id: "D3", text: "Official Registrar Transcript: Vikram Das has CGPA 7.2 and 0 active backlogs." },
    ];
    const addendumRes = await runContextWar({
      case_id: "CF_ADDENDUM",
      question: "Is Vikram Das eligible for ApexTech?",
      documents: addendumDocs,
    });
    const s3 = scoreCase(addendumRes, "eligible", [["D1", "D2", "D3"]], ["D1", "D2", "D3"]);
    console.log(`[CF_ADDENDUM] ${addendumRes.decision} | ev: [${addendumRes.evidence.join(", ")}] | score: ${s3}/100`);
    await pause(500);

    // Case 3: Draft-only policy (no final policy published) -> insufficient_info
    const draftOnlyDocs: InputDocument[] = [
      { id: "D1", text: "DRAFT Placement Policy for Lumina (tentative, not yet finalized): Proposed CGPA >= 7.0." },
      { id: "D2", text: "Official Registrar Transcript: Neha Sen has CGPA 8.4 and 0 active backlogs." },
    ];
    const draftRes = await runContextWar({
      case_id: "CF_DRAFT_ONLY",
      question: "Is Neha Sen eligible for Lumina?",
      documents: draftOnlyDocs,
    });
    const s4 = scoreCase(draftRes, "insufficient_info", [["D1"], ["D1", "D2"]], ["D1", "D2"]);
    console.log(`[CF_DRAFT_ONLY] ${draftRes.decision} | ev: [${draftRes.evidence.join(", ")}] | score: ${s4}/100`);

    const avg = (s1 + s2 + s3 + s4) / 4;
    console.log(`\n>>> COUNTERFACTUAL & RARE CASES AVERAGE: ${avg.toFixed(2)} / 100 <<<\n`);
    expect(avg).toBeGreaterThanOrEqual(95);
  }, 60000);
});
