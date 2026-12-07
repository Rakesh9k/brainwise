# BRAINWISE — FINAL PRE-DEPLOYMENT RELEASE CHECKLIST

**Date:** 2026-12-07  
**Mode:** Local Pre-Deployment Verification (zero deployments, zero production data changes)

---

## 1. Engineering & Emulator Gates (All Local Checks Passed)

| Gate | Command / Scope | Status |
| :--- | :--- | :--- |
| **Phase 4A (Privacy & Demo Isolation)** | `REM-P0-01` remediation & regression suite | **PASS** |
| **Phase 4B (Billing, Pricing & Atomic Entitlements)** | `REM-P0-02` closed (`BRAINWISE_PHASE_4B_SIGNOFF.md`) + multi-process Firestore Emulator verification | **PASS** |
| **Phase 4C.1 (Firestore & Storage Security Rules)** | `firebase emulators:exec --only firestore --project brainwise-ai-marketing-engine "npx tsx tests/firestore-rules-emulator.ts"` | **PASS** (Exit 0) |
| **Phase 4D.1 (Credit Ledger & Payment Fulfillment)** | `phase4d1CreditFulfillmentHardening.test.ts` + multi-process Firestore Emulator verification | **PASS** (Exit 0) |
| **TypeScript Type Check** | `npx tsc --noEmit` | **PASS** (0 errors) |
| **Production Build** | `npm run build` (`vite build` + `esbuild server.ts`) | **PASS** (Exit 0) |
| **Full Automated Test Suite** | `npm test` | **PASS** (947 / 947 across 94 suites, 0 failed, 0 skipped) |

---

## 2. Remaining External Owner-Gated Actions Before Public Launch

1. **Cashfree Paid Order & Signed Callback Verification:** Complete one authorized low-value paid order (live or valid sandbox credentials) and verify webhook fulfillment + GST invoice persistence.
2. **Resend Email Provisioning:** Add `RESEND_API_KEY` to Secret Manager and verify delivery to an authorized test recipient.
3. **Authorized Deployment:** Deploy updated `firestore.rules`, `storage.rules`, and Cloud Run backend revision via approved release pipeline.
