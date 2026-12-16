'use strict';
// The purge removes only the demo rows that earlier versions seeded.
process.env.NODE_ENV = 'test';
process.env.PGLITE_MEMORY = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_kahungu_2026';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const cache = require('../src/config/cache');
const { purgeDemoData } = require('../scripts/purge-demo-data');

test.after(async () => {
    await cache.closeCache();
    await db.closeDb();
});

test('purge removes only the seeded demo rows, keeps real ones', async () => {
    await db.initDb();
    const q = (t, p = []) => db.query(t, p);
    const count = async (t) => (await q(`SELECT COUNT(*)::int AS c FROM ${t}`)).rows[0].c;

    // Demo rows as the old seed wrote them
    await q(`INSERT INTO financial_transactions (transaction_date, type, category, description, amount, reference_code, payment_method, status, source, created_by)
             VALUES ('2026-07-28', 'income', 'Meter Payments', 'seed', 102350, 'MTR-2026-07', 'M-Pesa', 'Reconciled', 'manual', 'superadmin'),
                    ('2023-03-15', 'expense', 'Electricity & Pumping', 'seed', 112000, 'KPLC-23Q1', 'Bank Transfer', 'Completed', 'manual', 'admin'),
                    ('2026-07-28', 'income', 'New Connections', 'seed', 2400, 'CON-2026-07', 'M-Pesa', 'Reconciled', 'manual', 'admin')`);
    await q(`INSERT INTO customers (full_name, phone, account_number) VALUES ('Wanjiku Kamau', '+254712345601', 'KHG-1001')`);
    // Real rows that must survive
    await q(`INSERT INTO financial_transactions (transaction_date, type, category, description, amount, reference_code, payment_method, status, source, created_by)
             VALUES ('2026-11-28', 'income', 'Meter Payments', 'import', 90000, 'MTR-2026-11', 'M-Pesa', 'Completed', 'spreadsheet_import', 'superadmin'),
                    ('2026-11-02', 'income', 'Direct Sales', 'manual sale', 500, 'DIR-MANUAL-1', 'Cash', 'Completed', 'manual', 'admin'),
                    ('2026-06-02', 'income', 'Meter Payments', 'typed by admin', 1000, 'MTR-2026-06', 'M-Pesa', 'Completed', 'manual', 'admin')`);
    await q(`INSERT INTO customers (full_name, phone, account_number) VALUES ('Real Client', '+254700000009', 'KHG-2001')`);

    const logs = [];
    const dry = await purgeDemoData(db, { apply: false, log: (m) => logs.push(m) });
    assert.equal(dry.ledgerRows, 3);
    assert.equal(dry.customers, 1);
    assert.equal(dry.applied, false);
    assert.equal(await count('financial_transactions'), 6, 'dry run changes nothing');

    const done = await purgeDemoData(db, { apply: true, log: () => {} });
    assert.equal(done.applied, true);
    assert.equal(await count('financial_transactions'), 3);
    assert.equal(await count('customers'), 1);
    const kept = await q(`SELECT reference_code FROM financial_transactions ORDER BY reference_code`);
    assert.deepEqual(kept.rows.map((r) => r.reference_code), ['DIR-MANUAL-1', 'MTR-2026-06', 'MTR-2026-11']);
    const cust = await q(`SELECT account_number FROM customers`);
    assert.equal(cust.rows[0].account_number, 'KHG-2001');
});
