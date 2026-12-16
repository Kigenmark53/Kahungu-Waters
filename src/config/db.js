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

// Bootstrap only: creates the three sign-in accounts on an empty database.
// No business data is seeded. Sales, customers, meters and finance figures are
// loaded from the operator's own spreadsheets or entered in the console.
async function seedInitialData() {
    const runQuery = (text, params = []) => (pgPool ? pgPool.query(text, params) : pgliteInstance.query(text, params));
    const userCountRes = await runQuery('SELECT COUNT(*)::int AS cnt FROM users');
    if (userCountRes.rows[0].cnt > 0) return;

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
