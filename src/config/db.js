const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

let pgPool = null;
let pgliteInstance = null;
let dbMode = 'uninitialized';
let initPromise = null;
let pgliteMutex = Promise.resolve();

function isPgUrlConfigured() {
    const url = process.env.DATABASE_URL;
    if (!url || !url.trim()) return false;
    // Ignore obvious unedited example placeholders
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
        // Verify connectivity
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
    // Serialized transaction client for PGlite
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
        // Backfill legacy columns if an older schema existed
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

async function seedInitialData() {
    const userCountRes = pgPool
        ? await pgPool.query('SELECT COUNT(*)::int AS cnt FROM users')
        : await pgliteInstance.query('SELECT COUNT(*)::int AS cnt FROM users');

    const runQuery = (text, params = []) => (pgPool ? pgPool.query(text, params) : pgliteInstance.query(text, params));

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
             RETURNING invoice_id, amount_due, status`,
            [...cIds, ...mIds]
        );

        await runQuery(
            `INSERT INTO payments (invoice_id, transaction_reference, amount_paid, payment_method, recorded_by) VALUES
             ($1, 'MPESA-SJ8912KLA', 1992.50, 'M-Pesa', 'admin'),
             ($2, 'MPESA-TK7721QWE', 2375.00, 'M-Pesa', 'admin'),
             ($3, 'BANK-KCB-99201', 1170.00, 'Bank Transfer', 'admin')`,
            [invRes.rows[0].invoice_id, invRes.rows[1].invoice_id, invRes.rows[4].invoice_id]
        );

        // 6 months of realistic financial management data
        await runQuery(`
            INSERT INTO financial_transactions (transaction_date, type, category, description, amount, reference_code, payment_method, status, source, created_by) VALUES
            (CURRENT_DATE - INTERVAL '155 days', 'income', 'Water Billing', 'Monthly Zone A & Central water collections', 142500.00, 'COLL-2026-06', 'M-Pesa', 'Reconciled', 'manual', 'superadmin'),
            (CURRENT_DATE - INTERVAL '150 days', 'expense', 'Electricity & Pumping', 'Borehole pump station grid power bill', 38400.00, 'KPLC-0626', 'Bank Transfer', 'Reconciled', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '145 days', 'expense', 'Staff Salaries', 'Field technicians & billing operators payroll', 52000.00, 'PAY-2026-06', 'Bank Transfer', 'Reconciled', 'manual', 'superadmin'),
            (CURRENT_DATE - INTERVAL '125 days', 'income', 'Water Billing', 'Monthly subscriber tariff settlements', 158900.00, 'COLL-2026-07', 'M-Pesa', 'Reconciled', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '122 days', 'income', 'Connection Fees', 'New residential meter installation fees (4 units)', 24000.00, 'CONN-0726', 'M-Pesa', 'Completed', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '118 days', 'expense', 'Maintenance & Repairs', 'Mainline HDPE pipe joint replacement — Hillside', 29500.00, 'MNT-7712', 'Cash', 'Completed', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '95 days', 'income', 'Water Billing', 'August cycle billed water revenue', 169400.00, 'COLL-2026-08', 'M-Pesa', 'Reconciled', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '90 days', 'expense', 'Chemicals & Treatment', 'Chlorine & water quality testing reagents', 18200.00, 'CHM-0826', 'Bank Transfer', 'Completed', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '85 days', 'expense', 'Electricity & Pumping', 'Main booster station power tariff', 41200.00, 'KPLC-0826', 'Bank Transfer', 'Reconciled', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '65 days', 'income', 'Water Billing', 'September subscriber payments', 184200.00, 'COLL-2026-09', 'M-Pesa', 'Reconciled', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '60 days', 'expense', 'Staff Salaries', 'September staff payroll & field allowances', 56000.00, 'PAY-2026-09', 'Bank Transfer', 'Reconciled', 'manual', 'superadmin'),
            (CURRENT_DATE - INTERVAL '55 days', 'expense', 'Equipment & Pipes', 'Smart brass water meters bulk restock', 44000.00, 'EQP-0926', 'Bank Transfer', 'Completed', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '35 days', 'income', 'Water Billing', 'October subscriber billing collections', 201800.00, 'COLL-2026-10', 'M-Pesa', 'Completed', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '32 days', 'income', 'Grants & Subsidies', 'County rural water infrastructure maintenance grant', 65000.00, 'GRNT-1026', 'Bank Transfer', 'Reconciled', 'manual', 'superadmin'),
            (CURRENT_DATE - INTERVAL '28 days', 'expense', 'Electricity & Pumping', 'October pumping station electricity', 43600.00, 'KPLC-1026', 'Bank Transfer', 'Completed', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '20 days', 'expense', 'Maintenance & Repairs', 'Valve calibration & Riverbank leak seal', 19800.00, 'MNT-1026', 'M-Pesa', 'Completed', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '10 days', 'income', 'Water Billing', 'Early November collections batch', 118500.00, 'COLL-2026-11A', 'M-Pesa', 'Completed', 'manual', 'admin'),
            (CURRENT_DATE - INTERVAL '5 days', 'expense', 'Office & Admin', 'SMS gateway credits & cloud hosting', 8500.00, 'ADM-1126', 'Card', 'Completed', 'manual', 'admin')
        `);

        await runQuery(
            `INSERT INTO system_logs (actor_username, actor_role, action, entity_type, entity_id, severity, details) VALUES
             ('system', 'system', 'SYSTEM_BOOTSTRAP', 'database', 'schema', 'INFO', $1)`,
            [JSON.stringify({ message: 'Initial Kahungu Water schema & baseline records initialized' })]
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
