# 💧 Kahungu Water Supplies - Operations Console

A robust, lightweight utility billing engine and management dashboard designed for **Kahungu Water Supplies**. This system operates without high-overhead ORM caches, executing raw SQL scripts directly against a cloud database instance to handle real-time water telemetry metrics, multi-role staff operations, billing reconciliations, and water leak detection anomalies.

---

## 🛠️ Technical Stack Registry

*   **Runtime Environment:** Node.js (v20.x+)
*   **Database Engine:** Neon Cloud PostgreSQL (Direct Connection via `pg` Native Driver Pool)
*   **In-Memory Cache Layer:** Redis Cache (Fallback-resilient lookup strategy)
*   **User Interface:** Single Page Application (SPA) styled with HTML5 and Tailwind CSS (CDN)
*   **Production Deployment Vector:** Vercel (Serverless Functions Wrapper)

---

## 📂 Core Directory Structure

```text
Kahungu-Waters/
├── public/                 # Static Frontend UI Assets
│   ├── index.html          # Core SPA Dashboard Layout
│   └── app.js              # State Management, Auth Handshakes & DOM Actions
├── BillingApi.js           # Native PG Express Application Engine & CRUD Routes
├── vercel.json             # Vercel Deployment Orchestration Mapping Router
├── package.json            # Application Dependency Manifest
└── .env                    # Local Infrastructure Environment Credentials
🚀 Local Quickstart Guide
1. Provision Infrastructure
Ensure you have a running local Redis Server (redis-server) and access to your Neon Cloud PostgreSQL instance.

2. Configure Environment Secrets
Create a .env file in the root project directory:

Code snippet
DATABASE_URL=postgresql://user:password@ep-your-project-id.us-east-2.aws.neon.tech/neondb
JWT_SECRET=your_custom_secure_jwt_signing_key_2026
REDIS_URL=redis://127.0.0.1:6379
PORT=3000
3. Install Dependencies
Bash
npm install
4. Seed Baseline Infrastructure (SQL Setup)
Connect to your database via Beekeeper Studio or your platform's built-in editor and execute your structural tables setup query schema (users, customers, meters, invoices, payments).

To register your first administrator account profile, dispatch a registration request block via terminal:

Bash
curl -X POST http://localhost:3000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username": "kigen_admin", "password": "AdminSecure2026", "role": "admin"}'
5. Fire Up the Development Server
Bash
node BillingApi.js
Open your browser to http://localhost:3000 to access the operations console.

📑 Core API Routing Tables
🔐 Authentication Registry
POST /api/auth/register — Provision user profile records (admin or reader role).

POST /api/auth/login — Verifies encrypted credentials blocks and issues a 24-hour access JWT token.

👥 Customer Accounts Management (CRUD)
GET /api/customers — Fetches current client accounts list (All authenticated staff).

POST /api/customers — Provisions a fresh customer record (Admin only).

PUT /api/customers/:id — Overwrites customer information properties (Admin only).

DELETE /api/customers/:id — Removes customer profile records completely (Admin only).

🎛️ Water Hardware Meters Registry (CRUD)
GET /api/meters — Fetches active meter inventory hardware map (All authenticated staff).

POST /api/meters — Registers a fresh hardware unit linked to an owner account (Admin only).

PUT /api/meters/:id — Calibrates meter serial labels and baseline balances (Admin only).

DELETE /api/meters/:id — Removes a hardware asset link and purges local Redis caches (Admin only).

📊 Telemetry, Billing & Financial Ledger
POST /api/meter-reading — Submits a current metric entry. Features tiered tariff KES billing calculations, automatic Redis history snapshot updates, an historical leak warning system radar, and a simulated notification outbox dispatch. (Admin/Reader only).

POST /api/pay-invoice — Registers a manual transaction cash ledger settlement via reference key and updates invoice states to Paid. (Public/All access).

GET /api/admin/invoices — Returns fully audited financial metrics summaries alongside historical data arrays (Admin only).

DELETE /api/invoices/:id — Permanently extracts an invoice line item from the cloud log archives (Admin only).

☁️ Production Deployment (Vercel Integration)
This project is fully engineered to load on Vercel seamlessly using the provided serverless function layout (vercel.json).

Commit your codebase to GitHub.

Import the project repository into your Vercel Dashboard.

Add your environment configurations (DATABASE_URL, JWT_SECRET) directly under Settings -> Environment Variables.

Click Deploy. Vercel will bundle your static frontend folder and route internal server operations instantly!
