# BRAINWISE — PHASE 3 AI RELIABILITY REPORT

**Date:** December 8, 2026

## 1. Credit Integrity on Deterministic Fallback (AI-01 — VERIFIED FIXED)
- **Root Cause:** `AiOrchestrator.executeWorkflow()` previously called `creditService.settleCredits()` even when `GeminiProviderAdapter.generateStructured()` fell back to `generateDeterministicStructuredFallback`.
- **Implementation:** Added `AiOrchestrator.isFallbackUsage(usage)`. When `true`, `executeWorkflow()` calls `creditService.refundCredits()`, records `creditsDeducted: 0`, sets `executionOutcome: 'DETERMINISTIC_FALLBACK'` and `fallbackUsed: true`, and labels the summary `[Deterministic Fallback — 0 credits charged]`.

## 2. Evidence-Grounded Confidence (AI-02 — VERIFIED FIXED)
- **Root Cause:** `orchestrator.ts` hardcoded `confidence.score` to `0.92` (`HIGH`) or `0.85` (`MEDIUM`).
- **Implementation:** Replaced with `computeEvidenceConfidence()`:
  - **Fallback:** `level: 'LOW'`, `qualitativeLabel: 'UNCERTAIN'`, `score: null`.
  - **Verified (`HIGH` / `VERIFIED`):** Requires `>= 2` supported HTTP sources, `>= 2` confirmed Business Brain facts, and `validationStatus === 'PASSED'`.
  - **Partial (`MEDIUM` / `LIKELY`):** `>= 1` external source or `>= 1` confirmed fact.
  - **Ungrounded (`LOW` / `UNCERTAIN`):** Zero external sources and zero confirmed facts.

## 3. Structured Output Reliability (AI-03 — VERIFIED FIXED)
- `src/server/ai/modelRouter.ts`: Strips markdown code fences before `JSON.parse()` in `generateStructured()`.
- `src/server/ai/structuredOutput.ts`: Added `parseAndValidateAiJson()`, `stripMarkdownCodeFences()`, `IdeaCoreScorecardSchema`, and `IdeaSectionsEnrichmentSchema` using Zod to reject empty, truncated, malformed, or schema-invalid LLM JSON payloads without throwing.
- `src/server/services/ideaIntelligenceService.ts`: Validates both `understandIdea()` (`IdeaUnderstandingSchema`) and `synthesizeNarrativeWithGemini()` (`IdeaCoreScorecardSchema` + `IdeaSectionsEnrichmentSchema`) via `parseAndValidateAiJson()`.
- `src/server/phase3AiStructuredOutput.test.ts`: 3/3 automated tests verifying valid JSON, markdown-wrapped JSON, empty/truncated/malformed JSON, invalid field types, and out-of-bounds numeric estimates.
