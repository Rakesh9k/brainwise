# BRAINWISE — PHASE 4B.2C.2 REMEDIATION & FIRESTORE EMULATOR VERIFICATION REPORT

**Reference:** `REM-P0-02` / Phase 4B.2C.1 Findings `4B2C1-01`, `4B2C1-02`, `4B2C1-03`  
**Date:** 2026-12-07  
**Mode:** Targeted Code Remediation, Local Quality Gates & Firestore Emulator Concurrency Verification  
**Deployment:** NOT EXECUTED (Prohibited)  
**Production Data / Migrations:** UNTOUCHED

---

## 1. Executive Summary

All three findings from the independent Phase 4B.2C.1 verification audit have been remediated and verified:

| Finding ID | Scope | Status | Verification Basis |
| :--- | :--- | :--- | :--- |
| **4B2C1-01** | Competitor deletion fails to decrement `counts.competitors` | **PASS** | `entitlementEngine.deleteQuotaResourceAtomic` + `DELETE /api/v1/workspaces/:workspaceId/competitors/:competitorId` verified in `phase4b2c2QuotaRemediation.test.ts` and multi-process Firestore Emulator |
| **4B2C1-02** | Concurrent reactivation of the same paused automation is not transactionally protected | **PASS** | `entitlementEngine.applyQuotaTransitionInTx` + single-transaction `automationEngine.updateAutomation` & `deleteAutomation` verified in `phase4b2c2QuotaRemediation.test.ts` and multi-process Firestore Emulator |
| **4B2C1-03** | Independent multi-client concurrency verification on real Firestore Emulator | **PASS** | Executed against `CloudFirestoreDatabase` on `firebase emulators:exec --only firestore --project demo-brainwise` (`127.0.0.1:8080`) with spawned independent Node worker processes |

---

## 2. Task 1 (`4B2C1-01`): Competitor Delete Accounting Remediation

### Root Cause
`DELETE /api/v1/workspaces/:workspaceId/competitors/:competitorId` in `src/server/routes/v1/competitorRoutes.ts` previously deleted the competitor document via `competitorRepository.delete(...)` without updating `workspaces/{workspaceId}/entitlementQuota/state`, leaving `counts.competitors` and `consumedKeys` permanently stale after deletion.

### Remediation Implemented
- **`src/server/billing/entitlementEngine.ts`**: Added `deleteQuotaResourceAtomic({ workspaceId, featureKey, resourceKey, resourcePath, verifyOwnership?, reason? })`:
  - Reads the target resource document and `workspaces/{workspaceId}/entitlementQuota/state` inside a single `db.runTransaction(...)`.
  - Runs optional ownership verification before any mutation; throws and aborts the transaction if verification fails.
  - If the resource exists, deletes it (`tx.delete(resourceRef)`), decrements `counts[counterField]` (clamped to `>= 0`) when the resource or its `consumedKeys` entry was counted, and removes `consumedKeys[dedupeKey]`.
  - Records a `RECONCILE` audit event upon deletion.
- **`src/server/routes/v1/competitorRoutes.ts` (`DELETE /:competitorId`)**: Replaced `competitorRepository.delete(...)` with `entitlementEngine.deleteQuotaResourceAtomic(...)` targeting `workspaces/${workspaceId}/competitors/${competitorId}` and `featureKey: 'competitorsMax'`.

### Verified Behaviors
- Deleting 1 of 2 competitors decrements `counts.competitors` from `2` to `1` and permits adding a replacement competitor (`1 -> 2`).
- Concurrent `DELETE` requests for the same `competitorId` decrement `counts.competitors` exactly once (verified in both in-memory HTTP tests and 2-process Firestore Emulator tests).
- Repeat `DELETE` and nonexistent `competitorId` `DELETE` are idempotent (`deleted: false`, no count change, no negative underflow).
- Cross-workspace `DELETE` (`wsB` route targeting `wsA`'s `competitorId`) does not delete `wsA`'s competitor or alter `wsA`'s count.
- Ownership-check failure inside `deleteQuotaResourceAtomic` aborts the transaction and preserves both the competitor document and `counts.competitors`.

---

## 3. Task 2 (`4B2C1-02`): Same-Automation Concurrency Hardening

### Root Cause
`automationEngine.updateAutomation` and `deleteAutomation` previously performed quota checks/updates outside the automation document read/write transaction, allowing concurrent `paused -> active` updates on the same `automationId` to double-consume `counts.activeAutomations` or race on stale status snapshots.

### Remediation Implemented
- **`src/server/billing/entitlementEngine.ts`**: Added `applyQuotaTransitionInTx(tx, { workspaceId, featureKey, delta, resourceKey, subSnap, quotaSnap, initialCounts? })` and `recordAuditEvent(...)` so resource state transitions and quota ledger updates execute within a single Firestore transaction without nested transactions.
- **`src/server/automation/automationEngine.ts`**:
  - `updateAutomation`: Reads `autoRef`, `subRef`, and `quotaRef` inside one `db.runTransaction(...)`. Applies `+1` via `applyQuotaTransitionInTx` only on genuine `non-active -> active` transitions (enforcing `activeAutomationsMax`), `-1` only on genuine `active -> non-active` transitions, and `0` for `active -> active` or `paused -> paused` updates, writing the updated automation and quota state atomically.
  - `deleteAutomation`: Reads `autoRef`, `subRef`, and `quotaRef` inside one `db.runTransaction(...)`, deletes the automation, and applies `-1` only if the deleted automation's transactional status was `'active'`.

### Verified Behaviors
- Concurrent reactivation (`Promise.all` of 3 calls in-memory and 3 independent worker processes on Firestore Emulator) of the same paused automation results in `counts.activeAutomations === 1` (never `2` or `3`).
- `active -> active` updates do not increment `counts.activeAutomations`.
- Concurrent `active -> paused` updates decrement `counts.activeAutomations` exactly once (`1 -> 0`, never negative).
- Repeat pause/resume cycles preserve exact quota counts.
- Reactivation when at plan limit (`2/2` on `starter`) throws `EntitlementError` (HTTP `403`, `ENTITLEMENT_RESTRICTED`) and leaves the automation `paused`.
- Deleting an active automation decrements `counts.activeAutomations` once; deleting a paused automation leaves `counts.activeAutomations` unchanged.

---

## 4. Task 3 (`4B2C1-03`): Firestore Emulator Concurrency Verification

### Environment Setup
- **Database Adapter:** `CloudFirestoreDatabase` (`src/server/db/firestore.ts`, selected when `NODE_ENV=development`, `USE_FIRESTORE_DEV=true`, and `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`).
- **Command:** `firebase emulators:exec --only firestore --project demo-brainwise "<runner>"` (with localhost proxy bypass `NO_PROXY=127.0.0.1,localhost` and cleared `HTTP_PROXY`/`HTTPS_PROXY`/`grpc_proxy` so `@google-cloud/firestore` gRPC connects directly to `127.0.0.1:8080`).
- **Isolation:** Multi-process workers spawned via `node ./node_modules/tsx/dist/cli.mjs` so each worker uses its own independent process and `@google-cloud/firestore` client against the same emulator instance.

### Emulator Results (All Passed — Exit Code 0)
1. **Concurrent final-slot competitor race across 3 independent processes:** `PASS` (`1 OK, 2 QUOTA_403`, `counts.competitors === 2`).
2. **Concurrent competitor delete across 2 independent processes:** `PASS` (decremented once: `2 -> 1`).
3. **Concurrent same-automation reactivation across 3 independent processes:** `PASS` (`counts.activeAutomations === 1`).
4. **Duplicate reserve / consume / release idempotency:** `PASS` (`1 -> 2` once, idempotent release).
5. **Recovery worker overlap (`reconcileQuotaState`) across 2 independent processes:** `PASS`.
6. **Subscription change during active reservation:** `PASS` (clean release, non-negative counts).

---

## 5. Quality Gates & Regression Results

| Check | Command | Outcome | Notes |
| :--- | :--- | :--- | :--- |
| **Targeted Entitlement & Remediation Tests** | `npx tsx --test src/server/phase4b2c2QuotaRemediation.test.ts src/server/phase4b2cEntitlementHardening.test.ts src/server/phase4b2bEntitlementEnforcement.test.ts` | **PASS** (4/4) | 0 failed, 0 skipped |
| **TypeScript Type Check** | `npx tsc --noEmit` | **PASS** (Exit 0) | 0 errors |
| **ESLint (Modified Files)** | `npx eslint src/server/billing/entitlementEngine.ts src/server/routes/v1/competitorRoutes.ts src/server/automation/automationEngine.ts src/server/phase4b2c2QuotaRemediation.test.ts` | **PASS** (Exit 0) | 0 errors; 10 pre-existing `@typescript-eslint/no-explicit-any` warnings in `automationEngine.ts` (1) and `competitorRoutes.ts` (9) |
| **Production Build** | `npm run build` | **PASS** (Exit 0) | `vite build` + `esbuild server.ts` succeeded |
| **Full Test Suite** | `npm test` | **PASS** (945/945) | 94 suites, 945 passed, 0 failed, 0 skipped |
| **Firestore Emulator Multi-Process Verification** | `firebase emulators:exec --only firestore --project demo-brainwise ...` | **PASS** (Exit 0) | `CloudFirestoreDatabase` at `127.0.0.1:8080`, all 6 multi-process checks passed |

---

## 6. Modified & Added Workspace Files

- `src/server/billing/entitlementEngine.ts` — Added `deleteQuotaResourceAtomic`, `applyQuotaTransitionInTx`, and `recordAuditEvent`.
- `src/server/routes/v1/competitorRoutes.ts` — Updated `DELETE /:competitorId` to use `entitlementEngine.deleteQuotaResourceAtomic`.
- `src/server/automation/automationEngine.ts` — Updated `updateAutomation` and `deleteAutomation` to execute state transitions and quota updates in a single Firestore transaction.
- `src/server/phase4b2c2QuotaRemediation.test.ts` — Added regression tests for Task 1 (`4B2C1-01`) and Task 2 (`4B2C1-02`).
- `docs/engineering/BRAINWISE_PHASE_4B2C2_REMEDIATION_REPORT.md` — This verification report.
