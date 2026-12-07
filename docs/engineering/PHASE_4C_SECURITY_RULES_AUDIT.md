# BRAINWISE — PHASE 4C: FIRESTORE RULES, STORAGE RULES & MULTI-TENANT ISOLATION AUDIT

**Audit Date:** 2026-12-07  
**Mode:** Read-Only Audit & Emulator Rules Verification (zero rule/code modifications, zero deployments)

---

## 1. Executive Summary

- **Existing Emulator Rules Suite (`tests/firestore-rules-emulator.ts`):** **PASS** on `firebase emulators:exec --only firestore --project brainwise-ai-marketing-engine`.
- **Server-Only Collections & Billing Ledger:** **PASS** — `creditWallet`, `subscriptions`, `paymentOrders`, `aiUsageLogs`, `auditLogs`, `adminActions`, `socialAccounts`, plus unmatched collections (`entitlementQuota`, `entitlementEvents`, `subscription/current`, `automations`) are strictly client-denied via explicit `allow write: if false` or the global catch-all `match /{document=**} { allow read, write: if false; }`.
- **New Findings Identified:** **4 findings** (`4C-01`, `4C-02`, `4C-03`, `4C-04`) requiring targeted remediation in Phase 4C.1.

---

## 2. Detailed Findings

### `4C-01` (High) — Client `update` on `workspaces/{workspaceId}` does not freeze `planId` or `workspaceStatus`
- **Location:** `firestore.rules:240-261`, `firestore.rules:608-610`
- **Evidence:** `allow update` checks `areImmutableFieldsUnchanged(['workspaceId', 'ownerId', 'ownerUserId', 'createdAt'])`, while `isValidWorkspace` permits `planId` and `workspaceStatus`.
- **Risk:** An authenticated owner/admin using the Firebase Client SDK directly can mutate `workspaces/{workspaceId}.planId` or `workspaceStatus`, causing plan-state drift from server-authoritative `subscription/current`.
- **Recommendation:** Add `'planId'` and `'workspaceStatus'` to `areImmutableFieldsUnchanged(...)` on `workspaces/{workspaceId}` updates (and require default `'starter'`/`'free'` on client create, or restrict workspace creation/plan mutation to the backend API).

### `4C-02` (High) — Direct Client Writes to `workspaces/{workspaceId}/competitors/{competitorId}` Bypass `entitlementEngine`
- **Location:** `firestore.rules:885-892`
- **Evidence:** `match /competitors/{competitorId}` grants `allow create: if isNotViewer(workspaceId) && isValidCompetitor(request.resource.data);` and `allow delete: if isOwnerOrAdmin(workspaceId);`.
- **Risk:** Any non-viewer member calling Firestore directly from the browser can create or delete competitors without passing through `competitorRoutes.ts` and `entitlementEngine`, bypassing `competitorsMax` enforcement and desynchronizing `entitlementQuota/state`.
- **Recommendation:** Set `allow write: if false;` on `competitors/{competitorId}` (and other quota-controlled subcollections) so all mutations flow exclusively through the authenticated Express API + `entitlementEngine`, keeping `allow read: if isWorkspaceMember(workspaceId);`.

### `4C-03` (Medium) — `storage.rules` Checks Membership Existence Without Active Status
- **Location:** `storage.rules:10-16`
- **Evidence:**
  ```
  allow read: if request.auth != null &&
    firestore.exists(/databases/(default)/documents/workspaces/$(workspaceId)/members/$(request.auth.uid));
  ```
- **Risk:** `storage.rules` only checks document existence in `workspaces/{workspaceId}/members/{uid}`, not whether `membershipStatus`/`status` is `'active'` (or whether `workspaceMembers/{uid}_{workspaceId}` is active). An `'invited'` or `'revoked'` member doc in `/members/` would still grant Storage read access.
- **Recommendation:** Use `firestore.get(...)` to verify `data.membershipStatus in ['active', 'Active']` (or `data.status in ['active', 'Active']`), or check `workspaceMembers/$(request.auth.uid + '_' + workspaceId)` with active status validation.

### `4C-04` (Low / Hygiene) — Legacy Plan Names in `firestore.rules`
- **Location:** `firestore.rules:31`, `firestore.rules:257`
- **Evidence:** `isValidWorkspace` still allows `'Growth Pro'` and `'Venture Team'`, which were retired in Phase 4B.2A in favor of canonical `pricingConfig.ts` plan IDs (`free`, `starter`, `growth`, `scale`).
- **Recommendation:** Align `isValidWorkspace` allowed `planId` values with `pricingConfig.ts`.

---

## 3. Emulator Verification Run

- **Command:** `firebase emulators:exec --only firestore --project brainwise-ai-marketing-engine "npx tsx tests/firestore-rules-emulator.ts"`
- **Result:** Exit code `0` — All existing assertions passed (unauthenticated `403`, outsider `403`, member read `200`/write `403`, owner-only `consentRecords`/`dataAccessAudits`, server-only `knowledgeIndex` `403`).
- **Gap in Current Emulator Suite:** `tests/firestore-rules-emulator.ts` does not yet test `workspaces/{workspaceId}.planId` immutability, `competitors/{competitorId}` direct-write denial, `entitlementQuota/state` client denial, or `users/{userId}.isSuperAdmin` immutability.

---

## 4. Recommended Next Step (Phase 4C.1)
Implement targeted fixes for `4C-01`, `4C-02`, `4C-03`, and `4C-04`, expand `tests/firestore-rules-emulator.ts` to assert all four controls against the Firestore Emulator, and verify no frontend code relies on direct client-SDK writes to `competitors` or `workspaces.planId`.
