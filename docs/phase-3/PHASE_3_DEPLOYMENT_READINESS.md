# BRAINWISE — PHASE 3 DEPLOYMENT READINESS

**Date:** December 8, 2026  
**Status:** **REQUIRES EXPLICIT PRODUCTION APPROVAL BEFORE DEPLOYING**

---

## 1. Authoritative Deployment Architecture
- **Production GCP Project:** `the-brainwise-app`
- **Production Frontend:** Firebase Hosting (`firebase.json`, `public: "dist"`) → `https://brain-wise.com` & `https://the-brainwise-app.web.app`
- **Production Backend:** Cloud Run `brainwise-backend` in `asia-south1` (`.github/workflows/deploy-production.yml`)
- **Staging GCP Project:** `brainwise-ai-marketing-engine` (`apphosting.yaml` & `.github/workflows/deploy-staging.yml`)
- **Legacy Note:** `firebase.json` retains `apphosting.backendId: "mitra-web"` — do not deploy production via App Hosting; use `.github/workflows/deploy-production.yml`.

---

## 2. Pre-Deployment Checklist (Before Approving Live Deploy)
1. Confirm `the-brainwise-app` Secret Manager contains valid production values for:
   - `GEMINI_API_KEY`, `TAVILY_API_KEY`, `RESEND_API_KEY`
   - `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`, `CASHFREE_WEBHOOK_SECRET` (keep `CASHFREE_ENV=sandbox` until Cashfree merchant KYC & domain whitelisting are verified, then switch to `production` with explicit approval)
   - `SESSION_SIGNING_SECRET`, `CREDENTIAL_MASTER_KEY`, `INTERNAL_WORKER_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
2. Verify `the-brainwise-app` Cloud Run `brainwise-backend` has `NODE_ENV=production` and `VITE_APP_URL=https://brain-wise.com`.

---

## 3. Production Deployment Commands (Requires Explicit Approval)
Trigger `.github/workflows/deploy-production.yml` via GitHub Release / `workflow_dispatch`, or run:
```bash
# 1. Build & push container
gcloud builds submit --tag asia-south1-docker.pkg.dev/the-brainwise-app/brainwise/brainwise-backend:prod-candidate --project=the-brainwise-app

# 2. Deploy Cloud Run with --no-traffic for canary verification
gcloud run deploy brainwise-backend \
  --image=asia-south1-docker.pkg.dev/the-brainwise-app/brainwise/brainwise-backend:prod-candidate \
  --region=asia-south1 --platform=managed --allow-unauthenticated --port=8080 \
  --project=the-brainwise-app --tag=prod-candidate --no-traffic

# 3. Promote & deploy Firebase Hosting + Rules
gcloud run services update-traffic brainwise-backend --to-latest --region=asia-south1 --project=the-brainwise-app
npx firebase-tools deploy --only hosting,firestore:rules,firestore:indexes,storage --project the-brainwise-app --non-interactive
```

---

## 4. Post-Deployment Live Verification (Mandatory)
```bash
curl -f -s https://brain-wise.com/api/health
curl -f -s https://brain-wise.com/api/v1/billing/plans
curl -f -s https://brain-wise.com/api/v1/billing/credit-packs
curl -f -s https://brain-wise.com/api/v1/research/trending-ideas
curl -s -o /dev/null -w "%{http_code}\n" https://brain-wise.com/api/v1/nonexistent-check # Must be 404 JSON
```

---

## 5. Rollback Plan
1. Route 100% Cloud Run traffic back to the previous healthy revision:
   ```bash
   gcloud run services update-traffic brainwise-backend --to-revisions=<PREVIOUS_REVISION>=100 --region=asia-south1 --project=the-brainwise-app
   ```
2. Roll back Firebase Hosting via Firebase Console → Hosting → Release History → Rollback.
