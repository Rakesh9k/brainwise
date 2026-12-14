# BRAINWISE — PHASE 3 REMEDIATION TRACKER

**Last Updated:** December 8, 2026

| Finding ID | Priority | Category | Issue Summary | Status | Verification Evidence |
|---|---|---|---|---|---|
| **P0-01 / TECH-01** | P0 | Routing / Reliability | `/api/v1/*` unmatched routes fell through to `index.html` (`200 OK`) | **VERIFIED FIXED (Local)** / **REQUIRES PRODUCTION APPROVAL (Live Deploy)** | `phase3P0Remediation.test.ts` (`404 API_ENDPOINT_NOT_FOUND`); `server.ts`, `routes/index.ts`. |
| **P0-02 / SEC-01** | P0 | Security (CORS) | Wildcard `*.web.app`, `*.firebaseapp.com`, `*.run.app` with `credentials: true` | **VERIFIED FIXED** | `phase3P0Remediation.test.ts`; `cors.ts`, `config/index.ts`. |
| **P0-03 / AI-01** | P0 | AI / Billing Integrity | Deterministic fallback still charged user credits | **VERIFIED FIXED** | `phase3P0Remediation.test.ts` (`creditsDeducted: 0`); `orchestrator.ts`. |
| **P0-04 / DATA-01** | P0 | Data Integrity | `growthDirectorService.ts` read `businessBrain/profile` instead of `rootDoc` | **VERIFIED FIXED** | `phase3P0Remediation.test.ts`; `growthDirectorService.ts:201-215`. |
| **P0-05 / OPS-01** | P0 | DevOps / Config | `apphosting.yaml` staging/sandbox config labeled as Production | **VERIFIED FIXED** / **REQUIRES PRODUCTION APPROVAL (Live Deploy)** | `apphosting.yaml` header & `PHASE_3_DEPLOYMENT_READINESS.md`. |
| **AI-02** | P1 | AI Trust | Hardcoded `0.92` / `0.85` confidence scores | **VERIFIED FIXED** | `orchestrator.ts` `computeEvidenceConfidence()`; `phase3P0Remediation.test.ts`. |
| **AI-03** | P1 | AI Reliability | `JSON.parse` without fence-stripping or Zod validation | **VERIFIED FIXED** | `structuredOutput.ts` (`parseAndValidateAiJson`, `IdeaCoreScorecardSchema`, `IdeaSectionsEnrichmentSchema`), `ideaIntelligenceService.ts`, `phase3AiStructuredOutput.test.ts` (**3/3 PASS**). |
| **SEC-02** | P1 | Dependencies | 4 High CVEs in `@grpc/grpc-js` (via client `firebase@13.4.0`) | **VERIFIED FIXED** | `firebase@13.5.0`; `npm audit --omit=dev` reports **0 vulnerabilities** (`PHASE_3_SECURITY_REPORT.md`). |
| **SEC-03** | P1 | Security Boundaries | Expired `bw-token-*` fell through to synthetic token bypass in dev | **VERIFIED FIXED** | `auth.ts:188-200`; `phase3SecurityBoundaries.test.ts` (**3/3 PASS**). |
| **PERF-01** | P1 | Scalability | Per-request Firestore transaction in global `rateLimiter` | **VERIFIED FIXED** | `app.ts` (`distributed: false` on global `/api`); `PHASE_3_PERFORMANCE_REPORT.md`. |
| **PERF-02** | P2 | Performance | ~1.98 MB initial JS bundle | **VERIFIED FIXED** | `vite.config.ts` `manualChunks`; `DesignSystem` cut 763 KB → 202 KB (`44.8 KB gzip`). |
| **UX-01** | P2 | UX / Navigation | Duplicate `STAGE_1/2/3_ITEMS` in `Sidebar.tsx` | **VERIFIED FIXED** | `Sidebar.tsx` consolidated to `PRIMARY_STAGE_ITEMS`. |
| **UX-02** | P2 | UX / Activation | `StageLockCurtain` hard-blocked module exploration | **VERIFIED FIXED** | `StageLockCurtain.tsx` non-blocking **Preview Module** mode. |
| **UX-03** | P2 | UX / Dashboard | Dashboard visual density | **DEFERRED (Design Freeze)** | Preserved per `AGENTS.md` §3.2 (`PHASE_3_UX_IMPROVEMENT_REPORT.md`). |
| **RET-01** | P2 | Reliability | In-process `automationScheduler` across Cloud Run instances | **DOCUMENTED** | Migration to Cloud Scheduler → Cloud Tasks noted in `PHASE_3_DEPLOYMENT_READINESS.md`. |
| **ARCH-01 / ARCH-02** | P3 | Maintainability | 4,067-line `BrainWiseContext.tsx` & 1,936 ESLint warnings | **DEFERRED (P3)** | Scheduled post-beta to avoid regressions during P0/P1 hardening. |
