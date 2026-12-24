# 💧 Kahungu Water Supplies — Operations & Financial Console

A deployment-ready utility billing, water telemetry, and financial management platform for **Kahungu Water Supplies**, featuring a modern responsive dashboard, interactive Chart.js analytics, Excel/CSV spreadsheet import, strict Role-Based Access Control (RBAC), and immutable system audit logging.

---

## ✨ Key Capabilities

- **Modern Responsive UI**: Sidebar-driven SaaS console built with Tailwind CSS, Inter & JetBrains Mono typography, toast notifications, and interactive Chart.js visualizations.
- **Financial Management & Analytics**:
  - Track income and expense transactions in KES with filtering, search, and reconciliation locks.
  - **Spreadsheet Import Wizard (`.xlsx`, `.xls`, `.csv`)**: Drag-and-drop upload, downloadable sample templates, smart automatic column mapping, row-level validation preview, atomic batch import, and Excel/CSV export.
  - **Collection monitor**: a Jan–Dec calendar for 2023–2026. For each year it shows three columns per month: **meter payment** (flagged when below the threshold × average, default 90%), **new connections** (booked as expenses everywhere: monitor, ledger, analytics, and the expense totals), and **direct sales**. Completed quarters below their quota are flagged too.
  - **Quarterly quota**: each quarter's quota is the average of that quarter's totals in the current year and the year before (Q1 24/25 = avg of Q1 2024 and Q1 2025), matching the Average Quota block in the Analysis sheet. A quarter with no amounts shows **No data**, not 0.
  - **Analysis workbook import**: the monthly tables are read as 12-month blocks. The first block is January 2023, and each later block is the next year (2024, 2025, 2026). Re-import the workbook after each update.
  - **Customer import (Excel or CSV)**: Customers → *Import Excel / CSV*. Columns: Account number (optional), Full name and Phone (required), Location and Status (optional). Re-importing updates customers that have the same account number. Rows without an account number match on name and phone. Download the template from the same window.
  - **Interactive Graphs**: Monthly Revenue vs. Expenses & Net Cash Flow, Expense Category Breakdown, Water Consumption & Billing Trends, and Income Sources.
- **Water Utility Operations & Leak Radar**:
  - Manage customer accounts, water hardware meters, tiered KES tariff billing (`200` standing + `45/65/85` per unit), historical leak anomaly detection, and automatic syncing of paid invoices into the financial ledger.
- **Strict Role-Based Access Control (RBAC)**:
  - **`super_admin` (Super Admin)**: Full system control — the **only** role allowed to manipulate/override data (delete records, void/override invoice statuses, calibrate meter baselines, edit reconciled entries, rollback import batches, manage users/roles) and **view System Logs**.
  - **`admin` (Admin)**: Can **add** and **edit** operational and financial data (customers, meters, meter readings, invoice payments, transactions, spreadsheet imports). Cannot delete, override/manipulate locked data, manage users, or view system logs.
  - **`user` (User)**: **Read-only** access to view dashboards, graphs, financial ledger, customers, meters, and invoices.
  - **Invoice PDFs**: `GET /api/invoices/:id/pdf` (and the **PDF** button in Invoices & Billing) produces a one-page invoice with the customer, meter readings, tariff tiers, and amount due. Available to `super_admin` and `admin` only. Each download is recorded in the audit log.
  - **Where to find things**: invoices are generated from Customers & Meters (*Record Meter Reading*) or the **+ Generate invoice** button on Invoices & Billing. Gauge photos are taken with **Photo** on a meter in Customers & Meters, or **Capture** in Meter Reconciliation.
  - **Database upgrades**: on startup the server adds any column that `schema.sql` defines but an older database is missing (the sync is logged when a statement is skipped).
- **Sessions & Users**:
  - Every signed-in user has a **Sign out** option; signing out ends the session on the server, so the token stops working on every device.
- **Monthly & quarterly figures (Overview)**: year filter, Monthly / Quarterly toggle, four KPI cards and a table. Revenue = direct sales + meter payments; new connections are an expense and shown separately.
  - `GET /api/finance/overview?year=2026|all` (all signed-in roles) returns `kpis`, `quarterly` and `monthly`.
  - `POST /api/finance/monthly-import` (super admin, admin) takes `{ rows: [{ year, month_num, month_name, direct_sales, new_connections, meter_payment }] }`. Blank amounts count as 0, rows with no numbers are skipped, and months are overwritten on re-import. It uses its own path because `POST /api/finance/import` is the file upload.
  - The Excel import button parses the workbook in the browser (SheetJS) and shows a 5-row preview before the POST.
  - Closing the browser tab ends the sign-in (the token is kept in `sessionStorage`). Signing in always opens the Overview.
  - Super Admins can add, edit and remove users, and sign any other user out from the Users page.
- **Deployment Ready**:
  - Production runs on **Vercel** (`vercel.json` + `api/index.js`) with **Neon PostgreSQL** as the only database. The app refuses to start in production without `DATABASE_URL`.
  - Local development works without any setup: when `DATABASE_URL` is unset, an embedded PostgreSQL (`@electric-sql/pglite`) is used. The schema is created automatically (`src/config/schema.sql`).
  - No Redis and no default passwords: a fresh database has no accounts until the first Super Admin is created (see below).

---

## 📂 Project Structure

```text
Kahungu-Waters/
├── api/
│   └── index.js                 # Vercel Serverless Function entrypoint
├── public/
│   ├── index.html               # Modern SPA Dashboard UI
│   ├── app.js                   # Frontend state, Chart.js graphs, Import wizard & RBAC UI
│   └── style.css                # Custom styles & animations
├── src/
│   ├── config/
│   │   ├── db.js                # Neon / pg.Pool (production) or PGlite (local only) + auto schema
│   │   └── schema.sql           # Full PostgreSQL schema
│   ├── middleware/
│   │   ├── auth.js              # JWT verification & RBAC role guards
│   │   └── auditLogger.js       # Persistent audit trail writer
│   ├── routes/
│   │   ├── auth.js              # Login, view-only self-registration, session info
│   │   ├── users.js             # User & RBAC management (Super Admin only)
│   │   ├── customers.js         # Customer accounts CRUD
│   │   ├── meters.js            # Water meters CRUD & Super Admin calibration
│   │   ├── billing.js           # Meter readings, leak radar, invoices & settlements, invoice PDF
│   │   ├── finance.js           # Financial ledger, analytics, spreadsheet import/export
│   │   └── logs.js              # System audit logs (Super Admin only)
│   └── app.js                   # Express application factory
├── tests/
│   └── api.test.js              # Automated integration & RBAC test suite
├── scripts/
│   ├── create-super-admin.js    # Creates the first Super Admin (password typed privately)
│   └── purge-demo-data.js       # Removes rows from the old demo seed (dry run by default)
├── BillingApi.js                # Standalone Node server entrypoint
├── vercel.json                  # Vercel routing & security headers
├── .env.example                 # Environment variables template
└── package.json
```

---

## 🚀 Local Quickstart

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Configure environment** (optional for local dev — uses embedded PGlite if `DATABASE_URL` is omitted):
   ```bash
   cp .env.example .env
   ```

3. **Create the first Super Admin** (once per database):
   ```bash
   npm run user:create-super-admin
   ```
   You are asked for a username, full name, and a password of at least 8 characters, typed at a hidden prompt.

4. **Run the server**:
   ```bash
   npm start
   ```
   Open `http://localhost:3000`.

5. **Run automated tests**:
   ```bash
   npm test
   ```

### First sign-in (no default accounts)
A fresh database has **no users and no default passwords**. Create the first Super Admin with `npm run user:create-super-admin`, using `DATABASE_URL` for the database you want (Neon in production, or nothing for local PGlite). Every other account is then created by a Super Admin from the **Users** page, which can also sign users out and remove them.

### Customer import
Customers → **Import Excel / CSV** accepts `.xlsx`, `.xls` or `.csv` (up to 4 MB, 5,000 rows). The header row can sit below a title, and columns can be in any order. The import is all-or-nothing: rows that are missing a name or phone are listed and not saved, and if the database rejects any row, nothing is saved.

### Removing old demo data
Earlier versions seeded a demo ledger and five demo customers. To remove those rows from an existing database, run a dry run first, then apply it:

```bash
npm run db:purge-demo              # shows what would be removed
npm run db:purge-demo -- --yes     # removes it in one transaction
```

Only rows that match the old seed (reference codes `MTR-/CON-/DIR-YYYY-MM`, the quarterly expense codes, created by `admin`, and the `KHG-1001`–`1005` demo customers) are removed. Spreadsheet imports, billing payments, users and quarterly reports are kept. Run it against the database in `DATABASE_URL` (for Vercel, use the production connection string).

---

## ☁️ Deploying to Vercel + Neon PostgreSQL

1. Create a Neon project and copy its connection string (with `?sslmode=require`).
2. Import this repository into **Vercel**.
3. Set these **Environment Variables** in Vercel Project Settings:
   - `DATABASE_URL` — the Neon connection string
   - `JWT_SECRET` — a strong random 64-character secret
   - `NODE_ENV=production`
4. Deploy. Vercel serves `public/` from the CDN and routes `/api/*` through `api/index.js`. On the first request the schema is created automatically. The database starts empty.
5. Create the first Super Admin against Neon, from a terminal on your own machine:
   ```bash
   DATABASE_URL="postgresql://…neon.tech/neondb?sslmode=require" npm run user:create-super-admin
   ```
6. Verify deployment health at `https://<your-domain>/api/health` (`dbMode` should be `postgres`).
