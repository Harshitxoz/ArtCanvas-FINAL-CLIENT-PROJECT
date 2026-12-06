# ArtCanvas Simple Production Operations & Deployment Runbook

## 1. Hosting Architecture & Region Alignment
- **Platform:** Vercel ([vercel.json](file:///c:/Users/harsh/Desktop/PROJECTS/ArtCanvas-FINAL-CLIENT-PROJECT/vercel.json)) with Next.js `16.5.0` and Node.js `22 LTS` ([.nvmrc](file:///c:/Users/harsh/Desktop/PROJECTS/ArtCanvas-FINAL-CLIENT-PROJECT/.nvmrc)).
- **Region Pinning:** Functions execute in `bom1` (Mumbai) alongside MongoDB Atlas `ap-south-1` (Mumbai) for low SSR database latency.
- **Health Endpoint:** `GET /api/health` checks MongoDB connectivity (`ping`) and returns safe runtime metadata (`200 ok` / `503 degraded`) without exposing credentials, database URIs, or PII.
- **CI Pipeline:** GitHub Actions ([.github/workflows/ci.yml](file:///c:/Users/harsh/Desktop/PROJECTS/ArtCanvas-FINAL-CLIENT-PROJECT/.github/workflows/ci.yml)) verifies `typecheck`, `lint`, `npm run test:unit`, `npm audit --omit=dev --audit-level=high`, `npx next build --webpack`, and Playwright E2E/a11y checks.

---

## 2. Monitoring & Application Logging
- **Monitoring:** Use **Vercel Runtime Logs** (no paid Sentry, Datadog, or external APM required).
- **Safe Structured Logging:** [lib/monitoring.ts](file:///c:/Users/harsh/Desktop/PROJECTS/ArtCanvas-FINAL-CLIENT-PROJECT/lib/monitoring.ts) outputs redacted JSON logs (`logEvent`, `captureException`), scrubbing secrets, tokens, passwords, signatures, email addresses, phones, addresses, and `mongodb+srv://...` connection strings before logs reach Vercel.

---

## 3. In-Memory Rate Limiting Behavior
- **Implementation:** [lib/rate-limit.ts](file:///c:/Users/harsh/Desktop/PROJECTS/ArtCanvas-FINAL-CLIENT-PROJECT/lib/rate-limit.ts) provides lightweight fixed-window per-IP protection with `Retry-After` headers across authentication (`/api/auth/login`, `/register`, `/forgot-password`, `/reset-password`, `/profile`), `/api/contact`, `/api/custom-orders`, `/api/reviews`, `/api/coupons/validate`, `/api/upload`, and `/api/payment/create-order`.
- **Instance-Local Caveat:** Rate-limit buckets are stored **in-memory** inside the running Node/serverless instance. Limits are **instance-local** and **reset whenever an instance cold-starts or restarts**. No external Redis/Upstash service is required for a small storefront.

---

## 4. Custom Domain Email Setup (Resend + SPF/DKIM/DMARC)
Never deploy production with `EMAIL_FROM` set to `@resend.dev`. Before production cutover:
1. Add your sending domain in **Resend Dashboard → Domains**.
2. Publish the required DNS records:
   - **DKIM (`TXT`):** Three `resend._domainkey` / CNAME records shown in Resend.
   - **SPF (`TXT`):** Return-path SPF record on `send.yourdomain.com` per Resend instructions.
   - **DMARC (`TXT` on `_dmarc.yourdomain.com`):**
     ```
     v=DMARC1; p=quarantine; rua=mailto:dmarc@yourdomain.com; fo=1
     ```
3. Set `EMAIL_FROM="ArtCanvas Studio <orders@yourdomain.com>"` in hosting environment variables.
4. Optionally configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` as fallback; [lib/email.ts](file:///c:/Users/harsh/Desktop/PROJECTS/ArtCanvas-FINAL-CLIENT-PROJECT/lib/email.ts) never reports unconfigured mock sends as `"sent"`.
5. Validate environment readiness before cutover:
   ```bash
   node scripts/validate-env.mjs --mode=production --no-dotenv
   ```

---

## 5. Razorpay Webhook Setup (`POST /api/payment/webhook`)
1. In **Razorpay Dashboard → Developers → Webhooks**, register `https://<your-domain>/api/payment/webhook` with a dedicated `RAZORPAY_WEBHOOK_SECRET`.
2. Subscribe to `payment.captured`, `payment.failed`, and `order.paid`.
3. Signatures are validated in constant time against raw request bytes; processed events are deduplicated via `webhookEvents` (`uniq_webhook_events_id`).

---

## 6. MongoDB Atlas Backup & Recovery Runbook
### Automated & Manual Backups
- **MongoDB Atlas Automated Backups:** Enable **Atlas Cloud Backups** (supported on dedicated clusters `M10+`, or periodic `M0`/`M2` manual exports if running on free/shared tier). Recommended retention on paid tiers: hourly/daily snapshots (7–14 days), weekly (4 weeks), monthly (12 months).
- **Manual JSON Backup (Any Atlas Tier):** Run before migrations or releases and store the file **outside git**:
  ```bash
  node scripts/db-migrate.mjs --apply --backup-dir=/secure/backups/artcanvas
  ```
- **Backup Integrity Check:**
  ```bash
  node scripts/db-backup-verify.mjs --backup=/secure/backups/artcanvas/artcanvas-db-backup-<timestamp>.json
  ```

### Recovery & Staging Restore Procedure
1. Never test restores directly against the live `artcanvas` production database.
2. Restore into an isolated staging database (e.g. `artcanvas_staging_restore`) first and validate collection counts, unique indexes, category links, orders, and user hashes:
   ```bash
   node scripts/db-backup-verify.mjs --backup=/secure/backups/artcanvas/artcanvas-db-backup-<timestamp>.json --restore-staging-db=artcanvas_staging_restore --uri="<STAGING_OR_OPS_MONGODB_URI>"
   ```
3. Verify post-restore `integrity.clean === true` and `restoreTest.ok === true` before promoting any recovery to production.

---

## 7. Rollback Strategy
- **Code Rollback:** Use Vercel **Instant Rollback** in the Vercel Deployments dashboard (`vercel rollback`) to revert immediately to the previous known-good deployment.
- **Database Rollback:** Restore from the latest pre-release MongoDB Atlas Cloud Snapshot or verified manual JSON export.
