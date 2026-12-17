// An older database is missing columns that the current schema defines.
// Syncing the schema must add them so the invoice and reconciliation queries work.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { missingColumnStatements } = require('../src/config/db');

const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'src', 'config', 'schema.sql'), 'utf8');

const OLD_SCHEMA = `
CREATE TABLE customers (
    customer_id SERIAL PRIMARY KEY,
    full_name VARCHAR(150) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE meters (
    meter_id SERIAL PRIMARY KEY,
    customer_id INT REFERENCES customers(customer_id) ON DELETE CASCADE,
    last_reading_value NUMERIC(12,2) DEFAULT 0.00
);
CREATE TABLE invoices (
    invoice_id SERIAL PRIMARY KEY,
    customer_id INT REFERENCES customers(customer_id) ON DELETE CASCADE,
    meter_id INT REFERENCES meters(meter_id) ON DELETE CASCADE,
    previous_reading NUMERIC(12,2) NOT NULL,
    current_reading NUMERIC(12,2) NOT NULL,
    consumption NUMERIC(12,2) NOT NULL,
    amount_due NUMERIC(12,2) NOT NULL,
    status VARCHAR(30) DEFAULT 'Unpaid',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO customers (full_name) VALUES ('Old Customer');
INSERT INTO meters (customer_id, last_reading_value) VALUES (1, 100);
`;

// Same backfills db.js runs after the column sync.
const BACKFILLS = [
    "UPDATE customers SET phone = '' WHERE phone IS NULL",
    "UPDATE meters SET meter_number = 'MTR-' || meter_id WHERE meter_number IS NULL",
];

async function syncAll(pg) {
    for (const stmt of [...missingColumnStatements(schemaSql), ...BACKFILLS]) {
        await pg.exec(stmt);
    }
}

test('schema sync: builds ADD COLUMN IF NOT EXISTS for schema columns, with defaults kept', () => {
    const stmts = missingColumnStatements(schemaSql);
    assert.ok(stmts.includes('ALTER TABLE customers ADD COLUMN IF NOT EXISTS phone VARCHAR(50)'));
    assert.ok(stmts.includes('ALTER TABLE meters ADD COLUMN IF NOT EXISTS meter_number VARCHAR(80)'));
    assert.ok(stmts.includes("ALTER TABLE customers ADD COLUMN IF NOT EXISTS status VARCHAR(30) DEFAULT 'Active'"));
    // Primary keys and constraints are not added as columns
    assert.ok(!stmts.some((s) => s.startsWith('ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_id')));
});

test('schema sync: old database gets missing columns and the invoice and reconciliation queries succeed', async () => {
    const pg = new PGlite();
    await pg.exec(OLD_SCHEMA);
    // Startup runs schema.sql on every boot; it creates missing tables and skips existing ones
    await pg.exec(schemaSql);

    // Before the sync, the queries used by the pages fail with the same error the user saw
    await assert.rejects(pg.query('SELECT c.phone FROM customers c'), /phone/);
    await assert.rejects(pg.query('SELECT m.meter_number FROM meters m'), /meter_number/);

    await syncAll(pg);

    const invoices = await pg.query(`
        SELECT i.*, c.full_name, c.phone, c.account_number, m.meter_number
        FROM invoices i
        LEFT JOIN customers c ON i.customer_id = c.customer_id
        LEFT JOIN meters m ON i.meter_id = m.meter_id`);
    assert.equal(invoices.rows.length, 0);

    const meters = await pg.query(`
        SELECT m.meter_id, m.meter_number, c.phone FROM meters m JOIN customers c ON c.customer_id = m.customer_id`);
    assert.equal(meters.rows.length, 1);
    assert.equal(meters.rows[0].meter_number, 'MTR-1', 'existing meter gets a number');
    assert.equal(meters.rows[0].phone, '', 'existing customer gets an empty phone');

    // Running the sync again changes nothing
    await syncAll(pg);
    const again = await pg.query('SELECT meter_number FROM meters');
    assert.equal(again.rows[0].meter_number, 'MTR-1');
});
