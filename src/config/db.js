const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

let pgPool = null;
let pgliteInstance = null;
let dbMode = 'uninitialized';
let initPromise = null;
let pgliteMutex = Promise.resolve();

// Exact 44-month revenue ledger from Kahungu Water Project (Jan 2023 - Aug 2026)
// Totals: Direct Sales = 1,034,728 | New Connections = 1,457,960 | Meter Payments = 2,513,115 | Total = 5,005,803
const KAHUNGU_HISTORICAL_MONTHLY = [
    // 2023
    ['2023-01-28', 108949, 18000, 1700],
    ['2023-02-28', 185616, 232000, 4600],
    ['2023-03-28', 81163, 110000, 19800],
    ['2023-04-28', 3490, 60000, 15500],
    ['2023-05-28', 3524, 15000, 26000],
    ['2023-06-28', 22790, 82000, 34200],
    ['2023-07-28', 22109, 44000, 29900],
    ['2023-08-28', 21724, 44000, 33800],
    ['2023-09-28', 28503, 57000, 51300],
    ['2023-10-28', 27550, 20000, 33500],
    ['2023-11-28', 17994, 0, 39200],
    ['2023-12-28', 55799, 59500, 25500],
    // 2024
    ['2024-01-28', 43670, 65200, 35400],
    ['2024-02-28', 97825, 87000, 41700],
    ['2024-03-28', 49717, 78000, 63400],
    ['2024-04-28', 2267, 51000, 62300],
    ['2024-05-28', 3552, 41060, 47800],
    ['2024-06-28', 14318, 6000, 47070],
    ['2024-07-28', 9448, 26000, 63900],
    ['2024-08-28', 4325, 25000, 82000],
    ['2024-09-28', 3012, 43100, 46300],
    ['2024-10-28', 5285, 19700, 72200],
    ['2024-11-28', 8631, 43700, 80000],
    ['2024-12-28', 13228, 5400, 62400],
    // 2025
    ['2025-01-28', 58446, 29700, 67400],
    ['2025-02-28', 48952, 18700, 101400],
    ['2025-03-28', 20970, 20300, 67400],
    ['2025-04-28', 1925, 3600, 62100],
    ['2025-05-28', 1060, 4400, 79600],
    ['2025-06-28', 4738, 3000, 66400],
    ['2025-07-28', 5360, 19800, 52300],
    ['2025-08-28', 7550, 5600, 67700],
    ['2025-09-28', 1630, 0, 45200],
    ['2025-10-28', 1090, 0, 44750],
    ['2025-11-28', 4762, 27300, 107400],
    ['2025-12-28', 8511, 23500, 63900],
    // 2026 (Jan - Aug YTD)
    ['2026-01-28', 19973, 11400, 105400],
    ['2026-02-28', 4069, 37500, 46300],
    ['2026-03-28', 229, 15000, 101000],
    ['2026-04-28', 760, 0, 60800],
    ['2026-05-28', 302, 0, 70200],
    ['2026-06-28', 494, 1000, 80900],
    ['2026-07-28', 9004, 3200, 102350],
    ['2026-08-28', 414, 1300, 101145]
];

function isPgUrlConfigured() {
    const url = process.env.DATABASE_URL;
    if (!url || !url.trim()) return false;
    if (url.includes('ep-your-project') || url.includes('user:password@')) return false;
    return true;
}

function getPgPoolConfig(connectionString) {
    const isLocal = connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
    return {
        connectionString,
        max: process.env.VERCEL ? 3 : 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
        ssl: isLocal ? false : { rejectUnauthorized: false }
    };
}

function acquirePgliteLock() {
    let releaseFn;
    const prev = pgliteMutex;
    pgliteMutex = new Promise((resolve) => {
        releaseFn = resolve;
    });
    return prev.then(() => releaseFn);
}

async function createAdapter() {
    if (isPgUrlConfigured()) {
        pgPool = new Pool(getPgPoolConfig(process.env.DATABASE_URL.trim()));
        pgPool.on('error', (err) => {
            console.error('PostgreSQL pool error:', err.message);
        });
        const client = await pgPool.connect();
        client.release();
        dbMode = 'postgres';
        console.log('☁️ Connected to PostgreSQL Database via pg.Pool.');
        return;
    }

    const { PGlite } = require('@electric-sql/pglite');
    const useMemory = process.env.NODE_ENV === 'test' || process.env.PGLITE_MEMORY === 'true' || Boolean(process.env.VERCEL);
    const dataDir = useMemory ? 'memory://' : path.join(process.cwd(), '.local-pgdata');
    pgliteInstance = new PGlite(dataDir);
    await pgliteInstance.waitReady;
    dbMode = useMemory ? 'pglite-memory' : 'pglite-local';
    console.log(`🗄️ Using embedded PostgreSQL (PGlite: ${dbMode}). Set DATABASE_URL for external Postgres.`);
}

async function query(text, params = []) {
    await initDb();
    if (pgPool) {
        return pgPool.query(text, params);
    }
    const release = await acquirePgliteLock();
    try {
        return await pgliteInstance.query(text, params);
    } finally {
        release();
    }
}

async function connect() {
    await initDb();
    if (pgPool) {
        return pgPool.connect();
    }
    const release = await acquirePgliteLock();
    let released = false;
    return {
        query: (text, params = []) => pgliteInstance.query(text, params),
        release: () => {
            if (!released) {
                released = true;
                release();
            }
        }
    };
}

async function ensureSchema() {
    const schemaPath = path.join(__dirname, 'schema.sql');
    const sql = fs.readFileSync(schemaPath, 'utf8');

    if (pgPool) {
        await pgPool.query(sql);
        await pgPool.query(`
            ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name VARCHAR(150) DEFAULT '';
            ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(150) DEFAULT '';
            ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
            ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMP;
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_number VARCHAR(60);
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS location VARCHAR(150) DEFAULT '';
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS status VARCHAR(30) DEFAULT 'Active';
            ALTER TABLE customers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
            ALTER TABLE meters ADD COLUMN IF NOT EXISTS status VARCHAR(30) DEFAULT 'Active';
            ALTER TABLE invoices ADD COLUMN IF NOT EXISTS leak_detected BOOLEAN DEFAULT FALSE;
            ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_by VARCHAR(100);
        `);
    } else {
        await pgliteInstance.exec(sql);
    }
}

function buildHistoricalSeedRows() {
    const rows = [];
    for (const [dateStr, directSales, newConn, meterPay] of KAHUNGU_HISTORICAL_MONTHLY) {
        const ym = dateStr.slice(0, 7);
        if (meterPay > 0) {
            rows.push([dateStr, 'income', 'Meter Payments', `Monthly recurring meter billing collections (${ym})`, meterPay, `MTR-${ym}`, 'M-Pesa', 'Reconciled', 'manual', 'superadmin']);
        }
        if (newConn > 0) {
            rows.push([dateStr, 'income', 'New Connections', `New water connection & installation fees (${ym})`, newConn, `CON-${ym}`, 'M-Pesa', 'Reconciled', 'manual', 'admin']);
        }
        if (directSales > 0) {
            rows.push([dateStr, 'income', 'Direct Sales', `Direct water kiosk & bulk tanker sales (${ym})`, directSales, `DIR-${ym}`, 'Cash', 'Reconciled', 'manual', 'admin']);
        }
    }

    // Representative quarterly operational expenses (Pumping, Maintenance, Salaries, Treatment, Admin)
    const expenseSchedule = [
        ['2023-03-15', 'Electricity & Pumping', 'Q1 2023 borehole & booster pumping electricity', 112000, 'KPLC-23Q1', 'Bank Transfer'],
        ['2023-06-15', 'Equipment & Pipes', 'Q2 2023 HDPE mainline & meter rollout inventory', 285000, 'EQP-23Q2', 'Bank Transfer'],
        ['2023-09-15', 'Staff Salaries', 'Q3 2023 field technicians & billing team payroll', 165000, 'PAY-23Q3', 'Bank Transfer'],
        ['2023-12-15', 'Maintenance & Repairs', 'Q4 2023 valve repairs & pipeline servicing', 74000, 'MNT-23Q4', 'Cash'],
        ['2024-03-15', 'Electricity & Pumping', 'Q1 2024 high-demand dry-season pumping tariff', 128000, 'KPLC-24Q1', 'Bank Transfer'],
        ['2024-06-15', 'Staff Salaries', 'Q2 2024 staff payroll & field allowances', 174000, 'PAY-24Q2', 'Bank Transfer'],
        ['2024-09-15', 'Chemicals & Treatment', 'Q3 2024 chlorine & water quality testing supplies', 54500, 'CHM-24Q3', 'Bank Transfer'],
        ['2024-12-15', 'Maintenance & Repairs', 'Q4 2024 Hillside & Riverbank mainline repairs', 82300, 'MNT-24Q4', 'M-Pesa'],
        ['2025-03-15', 'Electricity & Pumping', 'Q1 2025 pumping station power bill', 132400, 'KPLC-25Q1', 'Bank Transfer'],
        ['2025-06-15', 'Staff Salaries', 'Q2 2025 operations & customer service payroll', 180000, 'PAY-25Q2', 'Bank Transfer'],
        ['2025-09-15', 'Equipment & Pipes', 'Q3 2025 smart brass meter replacements', 69000, 'EQP-25Q3', 'Bank Transfer'],
        ['2025-12-15', 'Maintenance & Repairs', 'Q4 2025 distribution network leak sealing', 62500, 'MNT-25Q4', 'Cash'],
        ['2026-02-20', 'Electricity & Pumping', 'Q1 2026 main borehole pumping power', 118500, 'KPLC-26Q1', 'Bank Transfer'],
        ['2026-04-20', 'Staff Salaries', 'Q2 2026 utility team payroll', 156000, 'PAY-26Q2', 'Bank Transfer'],
        ['2026-06-20', 'Chemicals & Treatment', 'Mid-year water treatment & lab testing', 42000, 'CHM-26Q2', 'Bank Transfer'],
        ['2026-08-18', 'Maintenance & Repairs', 'August Riverbank leak inspection & valve clamp', 29800, 'MNT-2608', 'M-Pesa']
    ];

    for (const [dt, cat, desc, amt, ref, method] of expenseSchedule) {
        rows.push([dt, 'expense', cat, desc, amt, ref, method, 'Completed', 'manual', 'admin']);
    }

    return rows;
}

async function seedInitialData() {
    const runQuery = (text, params = []) => (pgPool ? pgPool.query(text, params) : pgliteInstance.query(text, params));
    const userCountRes = await runQuery('SELECT COUNT(*)::int AS cnt FROM users');

    if (userCountRes.rows[0].cnt === 0) {
        const superPass = process.env.SEED_SUPER_ADMIN_PASSWORD || 'SuperAdmin@2026!';
        const adminPass = process.env.SEED_ADMIN_PASSWORD || 'Admin@2026!';
        const userPass = process.env.SEED_USER_PASSWORD || 'Viewer@2026!';

        const [superHash, adminHash, userHash] = await Promise.all([
            bcrypt.hash(superPass, 10),
            bcrypt.hash(adminPass, 10),
            bcrypt.hash(userPass, 10)
        ]);

        await runQuery(
            `INSERT INTO users (username, full_name, email, password_hash, role) VALUES
             ($1, 'Kigen Mark (Super Admin)', 'superadmin@kahunguwaters.co.ke', $2, 'super_admin'),
             ($3, 'Operations Admin', 'admin@kahunguwaters.co.ke', $4, 'admin'),
             ($5, 'Finance Viewer', 'viewer@kahunguwaters.co.ke', $6, 'user')
             ON CONFLICT (username) DO NOTHING`,
            ['superadmin', superHash, 'admin', adminHash, 'viewer', userHash]
        );
    }

    if (process.env.SKIP_DEMO_SEED === 'true') return;

    const custCountRes = await runQuery('SELECT COUNT(*)::int AS cnt FROM customers');
    const finCountRes = await runQuery('SELECT COUNT(*)::int AS cnt FROM financial_transactions');

    if (custCountRes.rows[0].cnt === 0 && finCountRes.rows[0].cnt === 0) {
        const custRes = await runQuery(
            `INSERT INTO customers (full_name, phone, account_number, location, status) VALUES
             ('Wanjiku Kamau', '+254712345601', 'KHG-1001', 'Kahungu North Zone A', 'Active'),
             ('David Kiprop', '+254722889912', 'KHG-1002', 'Kahungu Central Market', 'Active'),
             ('Amina Hassan', '+254733445566', 'KHG-1003', 'Hillside Estate', 'Active'),
             ('Peter Ochieng', '+254701223344', 'KHG-1004', 'Riverbank Ward', 'Active'),
             ('Grace Mutua', '+254798765432', 'KHG-1005', 'Kahungu South', 'Active')
             RETURNING customer_id`
        );

        const cIds = custRes.rows.map((r) => r.customer_id);
        const mtrRes = await runQuery(
            `INSERT INTO meters (customer_id, meter_number, last_reading_value, status) VALUES
             ($1, 'KHG-MTR-001', 245.50, 'Active'),
             ($2, 'KHG-MTR-002', 410.00, 'Active'),
             ($3, 'KHG-MTR-003', 182.25, 'Active'),
             ($4, 'KHG-MTR-004', 520.80, 'Active'),
             ($5, 'KHG-MTR-005', 130.00, 'Active')
             RETURNING meter_id`,
            cIds
        );
        const mIds = mtrRes.rows.map((r) => r.meter_id);

        const invRes = await runQuery(
            `INSERT INTO invoices (customer_id, meter_id, previous_reading, current_reading, consumption, amount_due, status, leak_detected, created_by, created_at) VALUES
             ($1, $6, 215.00, 245.50, 30.50, 1992.50, 'Paid', FALSE, 'admin', NOW() - INTERVAL '45 days'),
             ($2, $7, 375.00, 410.00, 35.00, 2375.00, 'Paid', FALSE, 'admin', NOW() - INTERVAL '30 days'),
             ($3, $8, 160.00, 182.25, 22.25, 1446.25, 'Unpaid', FALSE, 'admin', NOW() - INTERVAL '12 days'),
             ($4, $9, 440.00, 520.80, 80.80, 6268.00, 'Unpaid', TRUE, 'admin', NOW() - INTERVAL '5 days'),
             ($5, $10, 112.00, 130.00, 18.00, 1170.00, 'Paid', FALSE, 'admin', NOW() - INTERVAL '2 days')
             RETURNING invoice_id`,
            [...cIds, ...mIds]
        );

        await runQuery(
            `INSERT INTO payments (invoice_id, transaction_reference, amount_paid, payment_method, recorded_by) VALUES
             ($1, 'MPESA-SJ8912KLA', 1992.50, 'M-Pesa', 'admin'),
             ($2, 'MPESA-TK7721QWE', 2375.00, 'M-Pesa', 'admin'),
             ($3, 'BANK-KCB-99201', 1170.00, 'Bank Transfer', 'admin')`,
            [invRes.rows[0].invoice_id, invRes.rows[1].invoice_id, invRes.rows[4].invoice_id]
        );

        const txRows = buildHistoricalSeedRows();
        const placeholders = [];
        const values = [];
        txRows.forEach((row, idx) => {
            const base = idx * 10;
            placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10})`);
            values.push(...row);
        });

        await runQuery(
            `INSERT INTO financial_transactions
             (transaction_date, type, category, description, amount, reference_code, payment_method, status, source, created_by)
             VALUES ${placeholders.join(', ')}`,
            values
        );

        await runQuery(
            `INSERT INTO system_logs (actor_username, actor_role, action, entity_type, entity_id, severity, details) VALUES
             ('system', 'system', 'SYSTEM_BOOTSTRAP', 'database', 'schema', 'INFO', $1)`,
            [JSON.stringify({ message: 'Initialized Kahungu Water Project 2023–2026 ledger, meters, and leak radar baseline' })]
        );
    }
}

async function initDb() {
    if (!initPromise) {
        initPromise = (async () => {
            await createAdapter();
            await ensureSchema();
            await seedInitialData();
        })().catch((err) => {
            initPromise = null;
            throw err;
        });
    }
    return initPromise;
}

async function closeDb() {
    if (pgPool) {
        await pgPool.end();
        pgPool = null;
    }
    if (pgliteInstance) {
        await pgliteInstance.close();
        pgliteInstance = null;
    }
    initPromise = null;
    dbMode = 'uninitialized';
}

function getDbMode() {
    return dbMode;
}

module.exports = {
    query,
    connect,
    initDb,
    closeDb,
    getDbMode
};
