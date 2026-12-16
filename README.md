# 💧 Kahungu Water Supplies — Operations & Financial Console

A deployment-ready utility billing, water telemetry, and financial management platform for **Kahungu Water Supplies**, featuring a modern responsive dashboard, interactive Chart.js analytics, Excel/CSV spreadsheet import, strict Role-Based Access Control (RBAC), and immutable system audit logging.

---

## ✨ Key Capabilities

- **Modern Responsive UI**: Sidebar-driven SaaS console built with Tailwind CSS, Inter & JetBrains Mono typography, toast notifications, and interactive Chart.js visualizations.
- **Financial Management & Analytics**:
  - Track income and expense transactions in KES with filtering, search, and reconciliation locks.
  - **Spreadsheet Import Wizard (`.xlsx`, `.xls`, `.csv`)**: Drag-and-drop upload, downloadable sample templates, smart automatic column mapping, row-level validation preview, atomic batch import, and Excel/CSV export.
  - **Collection monitor**: a Jan–Dec calendar for 2023–2026 shows meter payments per month, flags months below the threshold × average (default 90%), and flags completed quarters below their quota.
  - **Interactive Graphs**: Monthly Revenue vs. Expenses & Net Cash Flow, Expense Category Breakdown, Water Consumption & Billing Trends, and Income Sources.
- **Water Utility Operations & Leak Radar**:
  - Manage customer accounts, water hardware meters, tiered KES tariff billing (`200` standing + `45/65/85` per unit), historical leak anomaly detection, and automatic syncing of paid invoices into the financial ledger.
- **Strict Role-Based Access Control (RBAC)**:
  - **`super_admin` (Super Admin)**: Full system control — the **only** role allowed to manipulate/override data (delete records, void/override invoice statuses, calibrate meter baselines, edit reconciled entries, rollback import batches, manage users/roles) and **view System Logs**.
  - **`admin` (Admin)**: Can **add** and **edit** operational and financial data (customers, meters, meter readings, invoice payments, transactions, spreadsheet imports). Cannot delete, override/manipulate locked data, manage users, or view system logs.
  - **`user` (User)**: **Read-only** access to view dashboards, graphs, financial ledger, customers, meters, and invoices.
- **Sessions & Users**:
  - Every signed-in user has a **Sign out** option; signing out ends the session on the server, so the token stops working on every device.
  - Super Admins can add, edit and remove users, and sign any other user out from the Users page.
- **Deployment Ready**:
  - Works out of the box locally with embedded PostgreSQL (`@electric-sql/pglite`) and in-memory cache fallback when `DATABASE_URL` / `REDIS_URL` are not configured.
  - Production-ready for **Vercel** (`vercel.json` + `api/index.js`) with **Neon / Supabase / Standard PostgreSQL** and optional **Redis**, plus automatic idempotent schema initialization (`src/config/schema.sql`).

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
│   │   ├── db.js                # pg.Pool (prod) / PGlite (local fallback) + auto schema & seed
│   │   ├── cache.js             # Redis client with automatic in-memory TTL fallback
│   │   └── schema.sql           # Full PostgreSQL schema
│   ├── middleware/
│   │   ├── auth.js              # JWT verification & RBAC role guards
│   │   └── auditLogger.js       # Persistent audit trail writer
│   ├── routes/
│   │   ├── auth.js              # Login, view-only self-registration, session info
│   │   ├── users.js             # User & RBAC management (Super Admin only)
│   │   ├── customers.js         # Customer accounts CRUD
│   │   ├── meters.js            # Water meters CRUD & Super Admin calibration
│   │   ├── billing.js           # Meter readings, leak radar, invoices & settlements
│   │   ├── finance.js           # Financial ledger, analytics, spreadsheet import/export
│   │   └── logs.js              # System audit logs (Super Admin only)
│   └── app.js                   # Express application factory
├── tests/
│   └── api.test.js              # Automated integration & RBAC test suite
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

3. **Run the server**:
   ```bash
   npm start
   ```
   Open `http://localhost:3000`.

4. **Run automated tests**:
   ```bash
   npm test
   ```

### Default Accounts (on fresh empty database)
A fresh database contains only these three sign-in accounts; no sales, customer or meter data is seeded. Set custom bootstrap passwords via `SEED_SUPER_ADMIN_PASSWORD`, `SEED_ADMIN_PASSWORD`, and `SEED_USER_PASSWORD` in `.env` before first run. Defaults (change them before going live):
- **Super Admin**: `superadmin` / `SuperAdmin@2026!`
- **Admin**: `admin` / `Admin@2026!`
- **User (View Only)**: `viewer` / `Viewer@2026!`

### Removing old demo data
Earlier versions seeded a demo ledger and five demo customers. To remove those rows from an existing database, run a dry run first, then apply it:

```bash
npm run db:purge-demo              # shows what would be removed
npm run db:purge-demo -- --yes     # removes it in one transaction
```

Only rows that match the old seed (reference codes `MTR-/CON-/DIR-YYYY-MM`, the quarterly expense codes, created by `admin`, and the `KHG-1001`–`1005` demo customers) are removed. Spreadsheet imports, billing payments, users and quarterly reports are kept. Run it against the database in `DATABASE_URL` (for Vercel, use the production connection string).

---

## ☁️ Deploying to Vercel + Neon PostgreSQL

1. Provision a PostgreSQL database (e.g., **Neon**, **Supabase**, or **Vercel Postgres**).
2. Import this repository into **Vercel**.
3. Set the following **Environment Variables** in Vercel Project Settings:
   - `DATABASE_URL` — your PostgreSQL connection string (`?sslmode=require`)
   - `JWT_SECRET` — a strong random 64-character secret
   - `NODE_ENV=production`
   - `DEMO_MODE=false` *(recommended for production so demo quick-fill buttons are hidden)*
   - *(Optional)* `REDIS_URL` — Upstash/managed Redis URL
   - *(Optional)* `SEED_SUPER_ADMIN_PASSWORD`, `SEED_ADMIN_PASSWORD`, `SEED_USER_PASSWORD`
4. Deploy! Vercel serves `public/` directly via CDN, routes `/api/*` through `api/index.js`, and automatically runs the idempotent schema migration & initial bootstrap on first cold start.
5. Verify deployment health at `https://<your-domain>/api/health`.
