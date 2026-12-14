# BRAINWISE — PHASE 3 BASELINE REPORT

**Date:** December 8, 2026  
**Workspace:** `d:\brainwise pro\brainwise (1)`  
**Branch:** `main` (HEAD: `1a9c340`)  
**Package Manager:** `npm` (`package-lock.json` is active; `bun.lock` also exists in root)

---

## 1. Git & Working Tree Baseline
- **Active Branch:** `main`
- **Recent Commits:**
  - `1a9c340` — `fix(prod): fix test assertions, sanitize auth responses, wire Resend verification, remove prototype UI`
  - `8c44a74` — `fix(billing): enforce transactional payment fulfillment claims and credit idempotency`
  - `a964de6` — `security(rules): harden workspace plan immutability, server-only competitors, and storage membership`
- **Uncommitted Changes:** Extensive uncommitted changes exist across `firebase.json`, `apphosting.yaml`, `.github/workflows/deploy-*.yml`, `server.ts`, `src/App.tsx`, `src/context/BrainWiseContext.tsx`, `src/server/**`, and `src/pages/**`. All existing work is preserved.

---

## 2. Verified Deployment & Infrastructure Topology
| Layer | Production (`the-brainwise-app`) | Staging (`brainwise-ai-marketing-engine`) |
|---|---|---|
| **Frontend Hosting** | Firebase Hosting (`firebase.json`, `public: "dist"`, `https://brain-wise.com`, `https://the-brainwise-app.web.app`) | Firebase Hosting (`https://brainwise-ai-marketing-engine.web.app`) |
| **Backend Service** | Cloud Run `brainwise-backend` (`asia-south1`), 2 vCPU / 1 GiB, `min-instances=1` | Cloud Run `brainwise-backend` (`asia-south1`), 1 vCPU / 512 MiB, `min-instances=0` |
| **API Routing** | Firebase Hosting rewrite `/api/**` → Cloud Run `brainwise-backend` (`asia-south1`) | Firebase Hosting rewrite `/api/**` → Cloud Run `brainwise-backend` (`asia-south1`) |
| **CI/CD Workflow** | `.github/workflows/deploy-production.yml` (release/dispatch) | `.github/workflows/deploy-staging.yml` (push to `develop`/dispatch) |
| **Config Drift Found** | `apphosting.yaml` still targets `brainwise-ai-marketing-engine` with `NODE_ENV=staging`, `USE_FIRESTORE_DEV=true`, `CASHFREE_ENV=sandbox`; `firebase.json` contains legacy `apphosting.backendId: "mitra-web"`. | — |

---

## 3. Baseline Automated Checks
| Check | Result | Details |
|---|---|---|
| `npm run typecheck` (`tsc --noEmit`) | **PASS** | 0 TypeScript errors |
| `npm run lint` (`eslint src/ server.ts`) | **PASS (with warnings)** | 0 errors, **1,936 warnings** |
| `npm test` (`tsx --test src/**/*.test.ts`) | **PASS** | **959 / 959** tests across **95** suites (runs against `InMemoryDatabase` & offline AI) |
| `npm audit --omit=dev` | **4 HIGH** | Vulnerable packages: `@grpc/grpc-js`, `@firebase/firestore`, `@firebase/firestore-compat`, `firebase` |
| Initial Client Bundle (`dist/assets/`) | **~1.98 MB** (uncompressed) | `index-BHm49F7B.js` (881.4 KB), `DesignSystem-tmDiMstr.js` (763.2 KB), `shield-check-BugzKMFu.js` (333.94 KB) |
| Live `https://brain-wise.com` Probe | **PARTIAL FAIL** | `/api/health` → 200 JSON; `/api/v1/auth/me` → 401 JSON; `/api/v1/billing/plans`, `/credit-packs`, `/research/trending-ideas` → **200 `text/html` (`index.html`)** |

---

## 4. Verified Findings Summary
All key findings from the December 8, 2026 audit are **CONFIRMED** in the current codebase:
- **P0-01 / TECH-01:** `server.ts` `app.get('*')` falls through missing/unmatched `/api/*` GET requests to `index.html` (`200 OK` HTML).
- **P0-02 / SEC-01:** `src/server/middleware/cors.ts` `ALLOWED_ORIGIN_REGEX` trusts any `*.web.app`, `*.firebaseapp.com`, `*.hosted.app`, or `*.run.app` with `credentials: true`.
- **P0-03 / AI-01:** `src/server/ai/orchestrator.ts` settles credits even when `modelRouter.ts` returns `deterministic-fallback`.
- **P0-04 / DATA-01:** `src/server/services/growthDirectorService.ts:204` reads `workspaces/${workspaceId}/businessBrain/profile` instead of `businessBrain/rootDoc` (`businessProfileRepository.ts`).
- **P0-05 / OPS-01:** `apphosting.yaml` staging/sandbox config & `firebase.json` `mitra-web` backendId drift vs `.github/workflows/deploy-production.yml`.
- **AI-02 / AI-03:** Hardcoded `0.92`/`0.85` confidence in `orchestrator.ts`; `JSON.parse` without strict fence-stripping/Zod validation in `ideaIntelligenceService.ts`.
- **SEC-02:** 4 High vulnerabilities in `@grpc/grpc-js` / `firebase` production dependencies.
- **PERF-01 / PERF-02:** Per-request Firestore transaction in `rateLimit.ts`; ~1.98 MB initial JS bundle.
- **UX-01 / UX-02 / UX-03:** Duplicate `STAGE_1/2/3_ITEMS` in `Sidebar.tsx`, hard-blocking `StageLockCurtain`, and dense `DashboardPage`.
- **ARCH-01 / ARCH-02:** 4,067-line `BrainWiseContext.tsx` and 1,936 ESLint warnings.
