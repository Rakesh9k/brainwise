# BRAINWISE — PHASE 4D: CREDIT LEDGER & PAYMENT FULFILLMENT CONCURRENCY AUDIT

**Audit Date:** 2026-12-07  
**Mode:** Read-Only Code Audit & Multi-Process Firestore Emulator Verification (zero code modifications, zero deployments)

---

## 1. Executive Summary

- **Two-Phase Credit Reservation (`creditEngine.holdCredits` → `commitCredits` / `releaseCredits`) Under Multi-Process Firestore Emulator:** **PASS** — 3 independent OS processes racing to hold and commit the full `availableBalance` serialized cleanly (`1 COMMITTED`, `2 INSUFFICIENT_CREDITS`, final `availableBalance = 0`, `reservedCredits = 0`).
- **Defects Identified:** **2 High findings** (`4D-01`, `4D-02`) in payment fulfillment idempotency and `holdCredits` retry ordering.

---

## 2. Detailed Findings

### `4D-01` (High) — Non-Transactional Payment Fulfillment Allows Concurrent Double-Grant
- **Locations:**
  - `src/server/billing/creditPackService.ts:138-208` (`completePackPurchase`)
  - `src/server/routes/v1/billingRoutes.ts:208-295` (`POST /verify`)
- **Evidence:** Both paths read `payment.status` outside a Firestore transaction, call `provider.verifyPayment(orderId)`, and then write `payment.status = 'successful'` via `.set(payment)` before calling `creditEngine.grantCredits(...)` / `subscriptionEngine.activateSubscription(...)`.
- **Risk:** If a Cashfree webhook and the client `/verify` callback arrive concurrently for the same `orderId` while `payment.status === 'created'`, both pass the `payment.status === 'successful'` check and both grant credits / activate the subscription.
- **Recommendation:** Claim payment fulfillment inside an atomic `db.runTransaction(...)` (transitioning `payment.status` from `created`/`pending` → `fulfilling` or `successful` once) before granting credits, or enforce a `paymentId`/`orderId` deduplication lock inside `creditEngine.grantCredits`.

### `4D-02` (High) — `creditEngine.holdCredits` Checks `availableBalance` Before `idempotencyKey`
- **Location:** `src/server/billing/creditEngine.ts:112-129`
- **Evidence:** `holdCredits` checks `if (account.availableBalance < amount)` on line 113 **before** reading `reservations/${idempotencyKey}` on lines 120–128.
- **Risk:** If a caller holds the remaining balance (`10 -> 0`) with `idempotencyKey: 'k1'` and retries with the same `idempotencyKey: 'k1'` after a network timeout, the retry throws `INSUFFICIENT_CREDITS` instead of returning the existing reservation.
- **Recommendation:** Check `reservations/${idempotencyKey}` before checking `account.availableBalance < amount`.

---

## 3. Firestore Emulator Verification

- **Command:** `firebase emulators:exec --only firestore --project demo-brainwise "...verify-phase4d-credits-emulator.ts"`
- **Database Adapter:** `CloudFirestoreDatabase` (`127.0.0.1:8080`)
- **Result:** Exit code `0` — `[PASS] Phase 4D multi-process credit hold+commit race (1 COMMITTED, 2 INSUFFICIENT_CREDITS, balance=0)`.
