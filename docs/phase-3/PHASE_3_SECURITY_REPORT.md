# BRAINWISE — PHASE 3 SECURITY REPORT

**Date:** December 8, 2026

## 1. CORS Allowlist Hardening (SEC-01 — VERIFIED FIXED)
- **Before:** `src/server/middleware/cors.ts` matched `/^https?:\/\/(?:[a-zA-Z0-9-]+\.)*(?:brain-wise\.com|hosted\.app|web\.app|firebaseapp\.com|run\.app)(?::\d+)?$/` with `credentials: true`.
- **After:** Replaced wildcard regex with exact allowlists (`PRODUCTION_EXACT_ORIGINS` and non-production `STAGING_EXACT_ORIGINS`). Arbitrary `*.web.app` and `*.run.app` origins receive no `Access-Control-Allow-Origin` header.

## 2. Token Verification Hardening (SEC-03 — VERIFIED FIXED)
- **Issue Discovered During Testing:** In `src/server/middleware/auth.ts`, expired or invalid `bw-token-*` tokens fell through to the non-production synthetic token check when `NODE_ENV !== 'production'`.
- **Fix:** Invalid/expired `bw-token-*` tokens now immediately return `401 INVALID_OR_EXPIRED_TOKEN`.

## 3. Production Dependency Vulnerabilities (SEC-02 — VERIFIED FIXED)
- `firebase` was upgraded to `13.5.0` and `npm audit --omit=dev` now reports **0 vulnerabilities** (down from 4 High advisories in `@grpc/grpc-js` under `firebase@13.4.0`).
- Server-side `firebase-admin@14.5.1` uses patched `@grpc/grpc-js`.

## 4. Security Boundaries Verified
- **Cross-Workspace Isolation:** User A receives `403` when accessing Workspace B's Business Brain (`phase3SecurityBoundaries.test.ts`).
- **SSRF Protection:** `validateSafeExternalUrl()` blocks `localhost`, `127.0.0.1`, `169.254.169.254`, `10.0.0.0/8`, `192.168.0.0/16`, and `file://`.
- **Webhook Integrity:** `POST /api/v1/billing/webhook` rejects invalid signatures with `401` and deduplicates via `system_billing_webhooks/{eventId}`.
- **Firestore & Storage Rules:** `firestore.rules` (1,120 lines) and `storage.rules` (32 lines) enforce active workspace membership and deny direct client writes to server-authoritative billing/ledger collections.
