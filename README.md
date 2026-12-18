# Lumière Cinema — Full-Stack Booking Portfolio Demo

A polished, scale-to-zero **cinema ticket booking web app** built as a portfolio engineering showcase. Customers browse curated films, lock exact seats for 10 minutes without double-booking, complete test-mode checkout, and receive **HMAC-signed single-use QR tickets** plus downloadable **PDF receipts**. Admins manage movies, halls, showtimes, refunds, entry scanning, notifications, CSV exports, and audit logs.

> **Live Demo:** _Add your deployed Cloud Run URL here_  
> **Safety Note:** This is a portfolio demo. No real payments are processed (`card 4242 4242 4242 4242`), no real emails/SMS are sent, and users should not enter real personal data.

---

## Preview Placeholders

- **Booking Flow GIF:** `![Booking Flow](./docs/booking-flow.gif)` _(replace with recorded 15s demo)_
- **Admin Dashboard Screenshot:** `![Admin Dashboard](./docs/admin-dashboard.png)`
- **Digital Ticket PDF Screenshot:** `![Ticket PDF](./docs/ticket-pdf.png)`

---

## Architecture

```text
React 19 + Vite SPA (Shared Zod Schemas, EN/FR i18n)
   │  Bearer Token (Firebase ID Token OR gated DEMO HMAC token)
   │  CORS locked to APP_URL
   ▼
Express API (Node.js + Helmet CSP + Rate Limiters + Raw Stripe Webhook)
   ├── Seat Lock TX (SELECT ... FOR UPDATE + Lazy Expiry + UNIQUE constraint)
   ├── Server-Side Pricing & Tax Calculation
   ├── HMAC-SHA256 Single-Use QR Codes & PDFKit Receipts
   ├── Admin RBAC, Overlap Prevention, CSV Export, Audit Log
   └── Scale-to-Zero Cron Endpoints (/api/cron/maintenance, /api/cron/reset-demo)
   ▼
PostgreSQL (Drizzle ORM — 13 normalized tables + processed_webhook_events)
```

---

## Recruiter Quick Start

1. Click **Sign In** in the top bar.
2. Choose **Try as Customer** to test the 4-step booking flow, 10-minute seat hold timer, demo checkout, QR ticket, PDF download, and notifications.
3. Choose **Try as Admin** to explore revenue/occupancy charts, movie/hall/showtime CRUD, CSV exports, refund controls, audit logs, and the **single-use QR scanner** (paste a token copied from *My Tickets* twice to verify rejection on reuse).

---

## Key Design Decisions & Trade-Offs

- **Lazy hold expiry instead of an in-process sweeper:** Cloud Run instances scale to zero when idle and run multiple replicas under load. Checking `hold_expires_at < NOW()` at query/transaction time keeps holds accurate without background timers duplicating work across containers.
- **Database-enforced concurrency:** Double-booking prevention relies on a PostgreSQL transaction combining `SELECT ... FOR UPDATE`, stale-hold cleanup, and a **UNIQUE `(showtime_id, seat_id)`** constraint—tested with 50 parallel requests racing for the exact same seat.
- **Test-mode Stripe guard & fallback:** `getStripeTestClient()` explicitly throws if a `sk_live_` key is ever supplied. When Stripe test keys are absent, checkout runs through the exact same transactional server pipeline via the demo card flow.
- **Shared Zod validation:** A single `src/shared/schemas.ts` module validates API payloads, safe YouTube embed URLs, pricing math, and showtime overlap logic across client and server.
- **In-memory demo Bearer tokens:** Portfolio demo tokens live strictly in JS memory (never `localStorage`) and can be disabled cleanly by setting `DEMO_MODE="false"`.

---

## What I'd Do in Production

- **Durable job queues** (e.g., BullMQ / Cloud Tasks) for PDF pre-rendering, webhooks retries, and async notifications.
- **Observability & tracing** (OpenTelemetry, structured JSON logs, error tracking, p95 latency alerts on seat lock transactions).
- **Read replicas & connection pooling** (PgBouncer / Cloud SQL read pool) to offload catalog and analytics reads from transactional booking writes.
- **Append-only immutable audit log storage** (WORM bucket export or PostgreSQL role with INSERT-only grant on `audit_logs`).
- **Managed object storage & CDN** (GCS / S3 signed uploads instead of local `/uploads`) and **Secret Manager** with automated key rotation.

---

## Low-Cost / Nearly-Free Hosting Guide

- **Database:** AI Studio Cloud SQL Developer edition (scale-to-zero free tier) **or** free-tier **Neon / Supabase PostgreSQL**.
- **Compute:** **Google Cloud Run** (`min-instances: 0`, `max-instances: 2`, 512 MiB RAM) for near-$0 idle cost.
- **Scheduled jobs:** Call `POST /api/cron/maintenance` and nightly `POST /api/cron/reset-demo` with header `X-Cron-Secret: $CRON_SECRET` from **GitHub Actions cron** or **Cloud Scheduler**.

---

## Local Setup, Tests & Commands

```bash
cp .env.example .env      # Fill in PostgreSQL & optional Stripe test keys
npm install
npm run db:push           # Push Drizzle schema to PostgreSQL
npm run db:seed           # Seed 10 movies, 3 halls, 7 days of showtimes & bookings
npm run dev               # Express + Vite on http://localhost:3000
npm run lint              # TypeScript typecheck
npm test                  # Unit tests + PostgreSQL concurrency/idempotency tests
npm run build             # Production Vite build
```

---

## Security & Key Rotation Checklist

- No secrets are committed to the repository; `.env` is ignored and `.env.example` holds placeholders only.
- If any key is ever accidentally committed, rotate immediately:
  - `STRIPE_SECRET_KEY` & `STRIPE_WEBHOOK_SECRET` (Stripe Dashboard → Developers)
  - `QR_SIGNING_SECRET` (invalidates old un-scanned QR codes)
  - `DEMO_TOKEN_SECRET` (invalidates active demo sessions)
  - `CRON_SECRET` (update GitHub Actions / Cloud Scheduler)
  - `SQL_PASSWORD` / `SQL_ADMIN_PASSWORD` (rotate DB credentials)
- **CORS** is locked to `APP_URL`. **Pricing** is calculated exclusively on the server. **Uploads** enforce MIME/magic-byte checks, 2 MB cap, random UUID names, and path confinement. **Posters** use original generated artwork and festival-style vector plates (no copied copyrighted posters).
