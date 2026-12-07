# BRAINWISE — PHASE 4C.1: FIRESTORE & STORAGE RULES REMEDIATION REPORT

**Reference:** Phase 4C Audit (`4C-01`, `4C-02`, `4C-03`, `4C-04`)  
**Date:** 2026-12-07  
**Mode:** Targeted Rules Hardening & Firestore Emulator Verification (zero deployments, zero production changes)

---

## 1. Remediation Summary

| Finding | File Modified | Change Implemented | Verification Status |
| :--- | :--- | :--- | :--- |
| **4C-01** | `firestore.rules` (`L608-611`) | Restricted client `allow create` `planId` to `['free', 'starter']`; added `'planId'` and `'workspaceStatus'` to `areImmutableFieldsUnchanged` on `allow update` | **PASS** (Firestore Emulator `tests/firestore-rules-emulator.ts`) |
| **4C-02** | `firestore.rules` (`L885-894`) | Changed `competitors/{competitorId}` and `snapshots/{snapshotId}` to `allow write: if false;` (preserving `allow read: if isWorkspaceMember(workspaceId)`); confirmed zero frontend direct SDK writes to `competitors` or `planId` | **PASS** (Firestore Emulator `tests/firestore-rules-emulator.ts`) |
| **4C-03** | `storage.rules` (`L10-29`) | Verified both `workspaces/{workspaceId}/members/{uid}` and `workspaceMembers/{uid}_{workspaceId}` require active `membershipStatus`/`status` (`in ['active', 'Active']`) for Storage reads; `allow write: if false` preserved | **VERIFIED BY INSPECTION** (Storage Emulator not run) |
| **4C-04** | `firestore.rules` (`L31`, `L257`) | Updated `isValidWorkspace` allowed `planId` list to `['free', 'starter', 'professional', 'business', 'growth', 'scale']`, removing retired `'Starter'`, `'Growth Pro'`, `'Venture Team'` | **PASS** (Firestore Emulator `tests/firestore-rules-emulator.ts`) |

---

## 2. Expanded Emulator Test Verification

- **Command:** `firebase emulators:exec --only firestore --project brainwise-ai-marketing-engine "npx tsx tests/firestore-rules-emulator.ts"`
- **Result:** Exit code `0` — `✓ All Firebase Emulator firestore.rules assertions PASSED (Phase 4C.1: planId immutability, server-only competitors, entitlementQuota, superAdmin, isolation).`
- **New Assertions Verified:**
  - Client `PATCH` updating `workspaces/{wsId}.planId` or `workspaceStatus` -> `403`
  - Client `PATCH`/create of `workspaces/{wsId}` with `planId: 'professional'` -> `403`
  - Member `GET` on `competitors/comp_1` -> `200`; outsider `GET` -> `403`; owner/member direct `PATCH` on `competitors` and `snapshots` -> `403`
  - Owner `GET` and `PATCH` on `entitlementQuota/state` -> `403`
  - Owner `PATCH` on `creditWallet/rootWallet` and `subscriptions/rootSubscription` -> `403`
  - Self-elevation of `users/{uid}.isSuperAdmin` -> `403`
