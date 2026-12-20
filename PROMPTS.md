# PROMPTS.md — PROOF (Context War) AI Steering & Iteration Log

This log documents how we steered AI coding tools across architecture, adversarial testing, and integration debugging for **PROOF (Policy & Record Oriented Outcome Framework)**.

---

## 1. Core Architectural Pivot: Neuro-Symbolic Separation
- **Initial baseline idea:** Prompt an LLM with all 30 documents and ask directly for `{ decision, evidence }`.
- **Why we rejected it:** Direct LLM citation selection routinely over-cited superseded drafts or unnecessary passing documents (hurting `120 × matching / (submitted + expected)`) and missed disqualifier short-circuits.
- **Deliberate architecture:** Restrict the LLM strictly to structured JSON extraction (`factExtractor.ts` + Zod validation), while executing all authority precedence (`authorityResolver.ts`), eligibility evaluation (`decisionEngine.ts`), and exact Minimum Hitting Set proof optimization (`evidenceOptimizer.ts`) deterministically in TypeScript.

---

## 2. Benchmark-Driven Iteration History (Member 1 — Reasoning Engine)

| Version | Live Benchmark Result | Failure Diagnosed | Deliberate Fix Applied |
| :--- | :--- | :--- | :--- |
| **v1.0** | 7/7 on small demo (`100/100`); **120s timeout** on 6 × 30-doc burst | Emitting all 30 docs in JSON blew past Groq free-tier 8K TPM limits; SDK default `maxRetries` slept silently on 429s instead of failing over. | Instructed extractor to omit unrelated campus noise (~80% fewer output tokens), set `maxRetries: 0`, and added multi-model cooldown failover (`openai/gpt-oss-120b` → `openai/gpt-oss-20b` → `qwen/qwen3.8-27b`) + multi-key pool (`GROQ_API_KEYS`). |
| **v2.0** | **65.00 / 100** (6 × 30-doc suite, 11.9s) | Whole-document supersession erased untouched fields during partial record corrections; attribute naming drifted (`eligible_branches` vs `branch`); fallback model dropped multi-clause criteria at `low` reasoning. | Split `supersedesWholeDoc` from attribute-scoped `supersedesDocIds`; added conditional & OR-group rules; built semantic attribute & branch normalizers; raised fallback reasoning effort. |
| **v2.1** | **81.33 / 100** (18.6s) | Fallback model emitted valid `policyRules`/`studentFacts` (e.g., campus-wide disciplinary hold) while omitting those IDs from `documents`, causing `authorityResolver` to drop them. | Added deterministic auto-hydration and category repair in `factExtractor.ts` for any doc ID referenced in extracted rules/facts. |
| **v2.2** | **100.00 / 100** adversarial + **100.00 / 100** counterfactuals | Minor: fallback model attached `isExplicitlyUnknown` to an unrelated CGPA doc in a missing-backlog packet. | Added regex guard restricting `isExplicitlyUnknown` strictly to documents explicitly stating pending/missing/unavailable/TBD status. |
| **v2.3** *(Integration Bugfix)* | **14/14 tests passing** (`98.00/100` 30-doc adversarial, `100/100` demo & counterfactuals, 29.5s) | Member 2's integration run surfaced 4 issues: (1) Vitest running both `tests/` and compiled `dist/backend/tests/` in parallel, doubling 429 bursts; (2) `400 json_validate_failed` under strict `response_format`; (3) fixed 2-pass retry aborting before Groq OTPM refilled; (4) `ADV_01` dropping parenthetical `Branch: CSE` or leaking same-first-name distractor. | Added `vitest.config.ts` (`exclude: ["dist/**"]`, `fileParallelism: false`) + `tsconfig.build.json`; added `400 json_validate_failed` raw-JSON recovery and a 45s `retry-after` deadline loop; added deterministic roll/surname identity guard and parenthetical `Branch:` backfill. |

---

## 3. Adversarial & Counterfactual Scenarios Verified
- **Draft vs. Final Policy:** Final Nexa policy (`7.0`) overrides unapproved draft (`7.5`).
- **Identity Collision in 30 Docs:** `Asha Verma (21CS014, CSE)` isolated from `Asha Menon (21EC088, ECE)` + WhatsApp rumor.
- **Partial Official Correction:** Corrigendum revises CGPA (`6.8 → 7.4`) while retaining backlog clearance from the original transcript.
- **Disqualifier Short-Circuit:** Active backlog or campus-wide disciplinary hold returns `ineligible` with strictly 2 citations (omitting passing CGPA docs).
- **Equal-Authority Conflict:** Conflicting ERP (`7.7`) vs. Registrar (`7.1`) triggers `insufficient_info` citing the conflicting records.
- **Counterfactual Single-Fact Reversal:** Changing CGPA `7.2 → 6.9` flips `eligible [D1, D3, D4]` to `ineligible [D1, D3]`.
- **Policy Addendum & Draft-Only Packets:** Addendum lowers CGPA without dropping backlog criteria; draft-only policy returns `insufficient_info`.
