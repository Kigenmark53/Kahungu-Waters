# 💧 Kahungu Water Supplies — Operations Console v2

Modern water-utility billing & finance platform: **MySQL on Aiven** + **Redis cache**, deployed as a single web service on **Render**.

## ✨ What's new in v2
- **MySQL (Aiven)** replaces Postgres — `mysql2` pool, SSL-ready connection string
- **Redis stays** as the meter-reading cache layer (Aiven Redis / Render Key Value / local)
- **Modern dashboard** — sidebar layout, KPI cards, Chart.js usage/revenue charts, leak radar
- **Water-usage monitoring** — 30-day & 12-month trends, top consumers, leak alerts, per-meter history
- **Financial management** — billed vs collected vs expenses, net profit, payments by method
- **Smart sales import (v2.1)** — drop the *Analysis* workbook or the *Sales & Quarterly Summary* PDF as-is. The system finds the Month tables (Direct sales / New connections / Meter payment), quarter blocks (`Q1 2024`…) and PDF rows by their headers, not fixed cell positions. Re-importing overwrites updated months.
- **Meter-payment collection monitor (v2.1)** — average monthly meter payment, months below a threshold (default 90%) flagged, and completed quarters below their average quota flagged
- **Meter gauge reconciliation (v2.1)** — capture a gauge photo with the device camera (or pick one), optionally note the dial reading; each meter is marked *Confirmed*, *Mismatch*, *Stale photo* or *Missing photo*
- **Excel import** — drag-and-drop `.xlsx` for customers, invoices/readings, payments & expenses (with downloadable templates + audit trail)
- **Render-ready** — `render.yaml` Blueprint, `Dockerfile`, `/health` check, `0.0.0.0` bind

## 🛠️ Stack
| Layer | Tech |
|---|---|
| Runtime | Node.js 20 (Express 5) |
| Database | MySQL 8 on **Aiven** (`mysql2`) |
| Cache | Redis (`redis`) |
| UI | Tailwind + Chart.js + SheetJS (CDN) |
| Hosting | **Render** (Web Service) |

## 🚀 Quickstart (local)
```bash
cp .env.example .env        # fill in DATABASE_URL + REDIS_URL
npm install
npm run db:setup            # creates schema + seeds admin & sample data
npm run dev                 # http://localhost:3000
```
Default login: `kigen_admin` / `AdminSecure2026` (change via `ADMIN_*` env + re-seed).

## ☁️ Deploy on Render (new project)
1. Push this repo to GitHub.
2. **Render → New → Web Service** → connect the repo (or **New → Blueprint** and point at `render.yaml`).
3. Set env vars: `DATABASE_URL` (Aiven MySQL string), `REDIS_URL`, `JWT_SECRET`.
4. Deploy → open your `*.onrender.com` URL → run schema once:
   - Aiven Console → SQL editor → paste `db/schema.sql`, **or** `npm run db:setup` locally against the Aiven URL.

## 🗄️ Aiven MySQL setup
1. [Aiven Console](https://console.aiven.io) → create **MySQL** service (plan: free tier).
2. Copy the connection string → set as `DATABASE_URL` on Render.
3. Run `db/schema.sql` (Aiven SQL editor or `mysql` CLI).
4. Optionally create **Redis** on Aiven too → set `REDIS_URL` (uses `rediss://`).

## 📊 Sales analysis import (recommended)
Go to **Data Import** → *Sales Analysis (auto-detect)* → drop the workbook or PDF.
- Workbook: any sheet; a `Month` header followed by *Direct sales*, *New connections*, *Meter payment* starts a table; `Q1 2024`-style headers start quarter blocks.
- Undated months use the **Start year** field (or the earliest quarter label). Set it if the detected year is wrong.
- PDF: the dated monthly rows and quarterly table are read directly.

## 📈 Meter-payment monitor
Finance tab → *Collection monitor*. Average = mean of recorded monthly meter payments. A month is flagged when it is below `UNDER_COLLECTION_THRESHOLD` × average (default `0.9`; adjustable on screen). Quarter quota = average of that quarter's totals across years, matching the report's *Average Quota* block; in-progress quarters are not flagged.

## 📸 Meter reconciliation
Reconciliation tab → **Capture** on a meter → use the live camera or *Choose / take photo* (opens the camera on phones) → optional gauge reading → save. Photos are downscaled to 1600px JPEG and stored in MySQL (max 5 MB upload). Status uses the latest photo: *Confirmed* (≤30 days old and gauge within ±1 unit of the recorded reading), *Mismatch*, *Stale photo*, or *Missing photo*.

## 📥 Legacy Excel import
Customers / Invoices / Payments / Expenses tables still work: first sheet, first row = headers.

| Type | Columns |
|---|---|
| Invoices | `full_name, phone, meter_number, previous_reading, current_reading, amount_due, status, due_date` |
| Customers | `full_name, phone, email, address, account_number` |
| Payments | `invoice_id, transaction_reference, amount_paid, payment_method, payment_date` |
| Expenses | `category, description, amount, expense_date` |

Customers/meters are auto-created if missing; `amount_due` is auto-calculated with the tiered tariff if blank. Every import is logged in `import_batches`.

## 🔌 Key API routes
```
POST /api/auth/login | /api/auth/register
GET/POST/PUT/DELETE /api/customers, /api/meters
POST /api/meter-reading          (Redis-cached, leak radar, tiered KES tariff)
POST /api/pay-invoice
GET  /api/admin/invoices
GET  /api/stats/overview | /usage-trend | /top-consumers | /leak-alerts | /meter/:id/history
GET  /api/finance/summary | /payments | /expenses (+ POST/DELETE expenses)
POST /api/finance/import?type=analysis|invoices|customers|payments|expenses   (multipart file; analysis accepts .xlsx/.pdf, optional startYear)
GET  /api/revenue/monthly | /quarterly
GET  /api/revenue/monitor?threshold=0.9       (under-collection flags)
GET  /api/reconciliation                       (meter gauge status per meter)
POST /api/meters/:id/photos                    (multipart photo, optional gauge_reading, note)
GET  /api/meters/:id/photos   ·   GET /api/photos/:id   ·   DELETE /api/photos/:id
GET  /health | /api/health
```

## 🧪 Tests
```bash
npm test     # parser, workbook/PDF, monitor and reconciliation rules
```

## 🗄️ Upgrading an existing v2.0 database
Run `db/schema.sql` again (safe): it adds `monthly_revenue`, `quarterly_reports`, `meter_photos` and the `analysis` import type.

## 💰 Tariff (KES)
Standing charge 200 + 10 units @45 + 20 units @65 + rest @85.
