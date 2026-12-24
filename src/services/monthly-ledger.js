const db = require('../config/db');
const { streamType } = require('../../lib/revenue');

// Monthly ledger access shared by the revenue and finance routes.
// Every monthly figure lives in financial_transactions; there is no separate summary table.

// Monthly streams and how they are written to financial_transactions.
// Same categories / reference codes as the seeded ledger and the matrix import.
const STREAMS = [
    { key: 'direct_sales', category: 'Direct Sales', type: streamType('Direct Sales'), prefix: 'DIR', method: 'Cash', description: 'Direct water kiosk & bulk tanker sales', keepZero: false },
    { key: 'new_connections', category: 'New Connections', type: streamType('New Connections'), prefix: 'CON', method: 'M-Pesa', description: 'New water connection & installation fees', keepZero: false },
    // A month with zero meter collections is exactly what the monitor must flag, so keep it.
    { key: 'meter_payment', category: 'Meter Payments', type: streamType('Meter Payments'), prefix: 'MTR', method: 'M-Pesa', description: 'Monthly recurring meter billing collections', keepZero: true },
];

const ymOf = (row) => `${row.period_year}-${String(row.period_month).padStart(2, '0')}`;

// Write one monthly stream value. Overwrites an existing row for the same month,
// except reconciled rows, which only a super admin may change.
async function writeStream(conn, row, stream, ctx) {
    const ym = ymOf(row);
    const amount = row[stream.key];
    if (amount === null || amount === undefined) return { action: 'none' };

    const ref = `${stream.prefix}-${ym}`;
    const date = `${ym}-28`;
    const description = `${stream.description} (${ym})`;
    const existing = await conn.query(
        `SELECT transaction_id, status FROM financial_transactions WHERE category = $1 AND reference_code = $2 LIMIT 1`,
        [stream.category, ref]
    );

    if (existing.rows.length) {
        const found = existing.rows[0];
        if (found.status === 'Reconciled' && ctx.role !== 'super_admin') return { action: 'skipped-reconciled' };
        await conn.query(
            `UPDATE financial_transactions SET type = $1, amount = $2, transaction_date = $3, description = $4, status = $5, updated_by = $6, updated_at = CURRENT_TIMESTAMP
             WHERE transaction_id = $7`,
            [stream.type, amount, date, description, ctx.status, ctx.username, found.transaction_id]
        );
        return { action: 'updated', amount };
    }

    if (amount === 0 && !stream.keepZero) return { action: 'none' };
    await conn.query(
        `INSERT INTO financial_transactions (transaction_date, type, category, description, amount, reference_code, payment_method, status, source, import_batch_id, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'spreadsheet_import', $9, $10, $10)`,
        [date, stream.type, stream.category, description, amount, ref, stream.method, ctx.status, ctx.batchId, ctx.username]
    );
    return { action: 'inserted', amount };
}

async function loadMonthlyFromLedger() {
    // Each stream is read only from its own type (income or expense).
    const streamWhere = STREAMS.map((s, i) => `(category = $${2 * i + 1} AND type = $${2 * i + 2})`).join(' OR ');
    const result = await db.query(
        `SELECT CAST(EXTRACT(YEAR FROM transaction_date) AS INTEGER) AS period_year,
                CAST(EXTRACT(MONTH FROM transaction_date) AS INTEGER) AS period_month,
                category, SUM(amount) AS amount
         FROM financial_transactions
         WHERE ${streamWhere}
         GROUP BY 1, 2, 3`,
        STREAMS.flatMap((s) => [s.category, s.type])
    );
    const byMonth = new Map();
    for (const r of result.rows) {
        const key = `${r.period_year}-${r.period_month}`;
        if (!byMonth.has(key)) byMonth.set(key, { period_year: r.period_year, period_month: r.period_month, direct_sales: null, new_connections: null, meter_payment: null });
        const stream = STREAMS.find((s) => s.category === r.category);
        byMonth.get(key)[stream.key] = Number(r.amount);
    }
    return [...byMonth.values()].sort((a, b) => (a.period_year - b.period_year) || (a.period_month - b.period_month));
}

module.exports = { STREAMS, ymOf, writeStream, loadMonthlyFromLedger };
