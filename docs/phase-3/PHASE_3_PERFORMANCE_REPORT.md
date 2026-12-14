# BRAINWISE — PHASE 3 PERFORMANCE REPORT

**Date:** December 8, 2026

## 1. Rate Limiter Optimization (PERF-01 — VERIFIED FIXED)
- **Before:** Global `/api` rate limiter (`app.ts`) defaulted to `FirestoreRateLimitStore`, executing a Firestore `runTransaction` (read + write) on every API request.
- **After:** Global `/api` limiter (`200 req/min/instance`) uses `InMemoryRateLimitStore` (`distributed: false`), eliminating per-request Firestore transaction latency and cost on ordinary API traffic while preserving distributed `FirestoreRateLimitStore` on sensitive `authRateLimiter` and `publicAiLimiter` endpoints.

## 2. Frontend Bundle Optimization (PERF-02 — VERIFIED FIXED)
Added `manualChunks` in `vite.config.ts` (`vendor-react`, `vendor-firebase`, `vendor-charts`, `vendor-motion`, `vendor-icons`):

| Chunk | Before (Uncompressed) | After (Uncompressed) | After (Gzip) |
|---|---:|---:|---:|
| `DesignSystem` | 763.20 kB | **202.24 kB** | **44.79 kB** |
| `index` (app entry) | 881.40 kB | **485.40 kB** | **119.60 kB** |
| `vendor-charts` (Recharts/D3) | bundled into entry/shared | **463.58 kB** | **132.96 kB** |
| `vendor-react` | bundled into entry | **391.31 kB** | **119.30 kB** |
| `vendor-firebase` | bundled into entry | **98.45 kB** | **29.86 kB** |
| `vendor-icons` | 333.94 kB (`shield-check`) | **30.20 kB** | **9.90 kB** |

*(Note: Core Web Vitals / Lighthouse and multi-user load testing against live staging remain `NOT TESTED` in this local environment.)*
