'use strict';
// Removes the demo data that earlier versions seeded into a database:
//   - the 2023-2026 monthly ledger rows (MTR-/CON-/DIR-YYYY-MM) and the quarterly expense rows
//   - the five demo customers (KHG-1001..1005) with their meters, invoices and payments
// Only rows that match the seeded reference codes and seeded creator are removed.
// Spreadsheet imports, billing payments, users and quarterly reports are kept.
//
// Usage:
//   node scripts/purge-demo-data.js          # dry run: shows what would be removed
//   node scripts/purge-demo-data.js --yes    # removes the rows in one transaction
require('dotenv').config();
const db = require('../src/config/db');

// Exact reference codes the old seed wrote. Creator matters: MTR rows were
// created by 'superadmin', CON/DIR and expense rows by 'admin'.
const SEED_MONTHS = [];
for (let y = 2023; y <= 2026; y++) {
    for (let m = 1; m <= 12; m++) {
        if (y === 2026 && m > 8) break; // seed ran Jan 2023 - Aug 2026
        SEED_MONTHS.push(`${y}-${String(m).padStart(2, '0')}`);
    }
}
const SEED_MTR_REFS = SEED_MONTHS.map((ym) => `MTR-${ym}`);
const SEED_CON_DIR_REFS = SEED_MONTHS.flatMap((ym) => [`CON-${ym}`, `DIR-${ym}`]);
const SEED_EXPENSE_REFS = [
    'KPLC-23Q1', 'EQP-23Q2', 'PAY-23Q3', 'MNT-23Q4',
    'KPLC-24Q1', 'PAY-24Q2', 'CHM-24Q3', 'MNT-24Q4',
    'KPLC-25Q1', 'PAY-25Q2', 'EQP-25Q3', 'MNT-25Q4',
    'KPLC-26Q1', 'PAY-26Q2', 'CHM-26Q2', 'MNT-2608',
];
const SEED_CUSTOMERS = [
    ['KHG-1001', 'Wanjiku Kamau'],
    ['KHG-1002', 'David Kiprop'],
    ['KHG-1003', 'Amina Hassan'],
    ['KHG-1004', 'Peter Ochieng'],
    ['KHG-1005', 'Grace Mutua'],
];

// Returns the counts that match the seed; deletes them only when apply is true.
async function purgeDemoData(conn, { apply = false, log = console.log } = {}) {
    const ledgerWhere = `source = 'manual' AND (
            (reference_code = ANY($1) AND created_by = 'superadmin')
         OR (reference_code = ANY($2) AND created_by = 'admin')
         OR (reference_code = ANY($3) AND created_by = 'admin'))`;
    const ledgerParams = [SEED_MTR_REFS, SEED_CON_DIR_REFS, SEED_EXPENSE_REFS];
    const ledger = await conn.query(`SELECT COUNT(*)::int AS cnt, COALESCE(SUM(amount), 0)::float AS total FROM financial_transactions WHERE ${ledgerWhere}`, ledgerParams);

    const custWhere = `account_number = ANY($1) AND full_name = ANY($2)`;
    const custParams = [SEED_CUSTOMERS.map((c) => c[0]), SEED_CUSTOMERS.map((c) => c[1])];
    const customers = await conn.query(`SELECT COUNT(*)::int AS cnt FROM customers WHERE ${custWhere}`, custParams);

    const result = { ledgerRows: ledger.rows[0].cnt, ledgerTotal: ledger.rows[0].total, customers: customers.rows[0].cnt, applied: false };
    log(`Financial rows matching seed: ${result.ledgerRows} (total ${result.ledgerTotal})`);
    log(`Demo customers matching seed: ${result.customers} (with their meters, invoices and payments)`);

    if (!apply) {
        log('Dry run only. Re-run with --yes to remove these rows.');
        return result;
    }
    await conn.query(`DELETE FROM financial_transactions WHERE ${ledgerWhere}`, ledgerParams);
    await conn.query(`DELETE FROM customers WHERE ${custWhere}`, custParams);
    result.applied = true;
    log('Demo data removed.');
    return result;
}

async function main() {
    const apply = process.argv.includes('--yes');
    await db.initDb();
    const conn = await db.connect();
    try {
        await conn.query('BEGIN');
        await purgeDemoData(conn, { apply });
        await conn.query(apply ? 'COMMIT' : 'ROLLBACK');
    } catch (err) {
        await conn.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        if (conn.release) conn.release();
    }
}

module.exports = { purgeDemoData };

if (require.main === module) {
    main()
        .catch((err) => {
            console.error('Purge failed:', err.message);
            process.exitCode = 1;
        })
        .finally(() => db.closeDb());
}
