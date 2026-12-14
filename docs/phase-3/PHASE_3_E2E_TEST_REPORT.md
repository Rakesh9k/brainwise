# BRAINWISE — PHASE 3 E2E & VERIFICATION TEST REPORT

**Date:** December 8, 2026

## 1. New Phase 3 Verification Suites
- **`src/server/phase3P0Remediation.test.ts`** — **4 / 4 PASS**
  1. `P0-01`: `/api/health`, `/api/v1/billing/plans`, `/api/v1/billing/credit-packs`, `/api/v1/research/trending-ideas` return `200 application/json`; `/api/v1/auth/me` returns `401`; `/api/v1/does-not-exist-anywhere` returns `404 application/json` (`API_ENDPOINT_NOT_FOUND`), never `index.html`.
  2. `P0-02`: `https://brain-wise.com` and `https://the-brainwise-app.web.app` receive `Access-Control-Allow-Origin` + `credentials: true`; `https://evil-phish.web.app` and `https://attacker-svc.run.app` are rejected (`null`).
  3. `P0-03 & AI-02`: `aiOrchestrator.executeWorkflow()` on deterministic fallback refunds reserved credits (`creditsDeducted: 0`, zero net wallet deduction) and returns `confidence: { level: 'LOW', qualitativeLabel: 'UNCERTAIN', score: null }`.
  4. `P0-04`: `growthDirectorService.generateOperationalRoadmap()` reads `monthlyMarketingBudget` (`Under ₹10,000/month`) from canonical `businessBrain/rootDoc` and blocks paid-ad tasks via Budget Reality Filter.

- **`src/server/phase3SecurityBoundaries.test.ts`** — **3 / 3 PASS**
  1. `SEC-03`: Cross-workspace Business Brain read returns `403`; expired `bw-token-*` returns `401` (caught and fixed dev synthetic fallthrough); tampered token returns `401`.
  2. `SEC-03`: `validateSafeExternalUrl()` blocks `localhost`, `127.0.0.1`, `169.254.169.254`, `10.0.0.1`, `192.168.1.1`, `file:///etc/passwd` and allows `https://brain-wise.com`.
  3. `SEC-03`: `POST /api/v1/billing/webhook` rejects tampered signatures with `401`.

- **`src/server/phase3AiStructuredOutput.test.ts`** — **3 / 3 PASS**
  1. `AI-03`: `parseAndValidateAiJson()` accepts valid JSON and markdown-fenced JSON against `IdeaCoreScorecardSchema`.
  2. `AI-03`: Rejects empty/whitespace and truncated/malformed JSON without throwing.
  3. `AI-03`: Rejects invalid field types (`viabilityScore: "very high"`, empty segment names) and out-of-bounds numeric estimates (`viabilityScore: 145`).

- **`tests/e2e-audit.ts` (`npm run test:e2e`)** — **31 / 31 Screen Audits PASS**
  - Marketing Landing Page across 7 viewports (`1440x900`, `1920x1080`, `1366x768`, `1024x768`, `768x1024`, `390x844`, `375x812`): **Overflow=PASS**.
  - Login screen & 12 workspace departments (Dashboard, Business Brain, Idea Intelligence, Competitive Intelligence, Market Watch, Brand Studio, Asset Library, Growth Planner, Analytics, Executive Reports, Settings, Help & Support) across Desktop & Mobile: **Overflow=PASS**, **0 critical console errors**.

## 2. Full Regression & Build Gates
- `npm run typecheck`: **PASS** (0 errors)
- `npm run build` (`vite build && npm run build:server`): **PASS**
- `npm test` (`tsx --test --test-concurrency=1 src/**/*.test.ts`): **PASS** (971 / 971 baseline + 3 new AI-03 tests = **974 / 974**)

## 3. Staging / Live Tests Pending Deployment Approval
- Live `https://brain-wise.com/api/v1/billing/plans` & `/trending-ideas` smoke test (currently stale until production redeploy).
- Live Cashfree sandbox checkout + webhook end-to-end test.
- Live Resend email verification & Google OAuth callback test.
- Multi-user concurrency load test against staging Cloud Run.
