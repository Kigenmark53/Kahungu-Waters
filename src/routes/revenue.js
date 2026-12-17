const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');
const { parseWorkbook, parseReportPdf, buildMonitor, buildCalendar, resolveThreshold, streamType } = require('../../lib/revenue');

const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 4 * 1024 * 1024 } // stays under serverless request body limits
});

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

// -------------------------------------------------------------------------
// POST /api/revenue/import-analysis?startYear=  (multipart "file": .xlsx/.xls/.csv or .pdf)
// -------------------------------------------------------------------------
router.post('/import-analysis', authenticateToken, authorizeRoles('super_admin', 'admin'), (req, res, next) => {
    upload.single('file')(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 4 MB.' : err.message });
        next();
    });
}, async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded. Use field name "file".' });

    const filename = req.file.originalname || 'sales-analysis';
    const startYear = parseInt(req.query.startYear, 10) || null;
    const isPdf = /pdf/i.test(req.file.mimetype || '') || /\.pdf$/i.test(filename);

    let parsed;
    try {
        if (isPdf) parsed = await parseReportPdf(req.file.buffer);
        else parsed = parseWorkbook(XLSX, req.file.buffer, { startYear });
    } catch (e) {
        return res.status(400).json({ error: 'Could not read file: ' + e.message });
    }
    if (!parsed.monthly.length && !parsed.quarterly.length) {
        return res.status(400).json({
            error: 'No revenue data detected. Expected a "Month" header with Direct sales / New connections / Meter payment columns, and/or "Q1 2024"-style quarter headers.',
            warnings: parsed.warnings,
        });
    }

    const isSuper = req.user.role === 'super_admin';
    const status = isSuper ? 'Reconciled' : 'Completed';
    const counts = { monthlyRows: parsed.monthly.length, quarterlyRows: parsed.quarterly.length, ledgerInserted: 0, ledgerUpdated: 0, skippedReconciled: 0 };
    let totalIncome = 0;

    let result = null, conn;
    try {
        conn = await db.connect();
        await conn.query('BEGIN');
        const batch = await conn.query(
            `INSERT INTO import_batches (filename, row_count, total_income, total_expense, imported_by) VALUES ($1, $2, 0, 0, $3) RETURNING batch_id`,
            [filename, parsed.monthly.length * STREAMS.length + parsed.quarterly.length, req.user.username]
        );
        const batchId = batch.rows[0].batch_id;
        const ctx = { batchId, username: req.user.username, role: req.user.role, status };

        for (const m of parsed.monthly) {
            for (const stream of STREAMS) {
                const r = await writeStream(conn, m, stream, ctx);
                if (r.action === 'inserted') { counts.ledgerInserted++; totalIncome += r.amount; }
                else if (r.action === 'updated') { counts.ledgerUpdated++; totalIncome += r.amount; }
                else if (r.action === 'skipped-reconciled') counts.skippedReconciled++;
            }
        }

        for (const q of parsed.quarterly) {
            await conn.query(
                `INSERT INTO quarterly_reports (period_year, quarter, direct_sales, new_connections, meter_payment, source)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (period_year, quarter) DO UPDATE SET
                   direct_sales = COALESCE(EXCLUDED.direct_sales, quarterly_reports.direct_sales),
                   new_connections = COALESCE(EXCLUDED.new_connections, quarterly_reports.new_connections),
                   meter_payment = COALESCE(EXCLUDED.meter_payment, quarterly_reports.meter_payment),
                   source = EXCLUDED.source, updated_at = CURRENT_TIMESTAMP`,
                [q.period_year, q.quarter, q.direct_sales, q.new_connections, q.meter_payment, filename]
            );
        }

        await conn.query('UPDATE import_batches SET total_income = $1 WHERE batch_id = $2', [Math.round(totalIncome * 100) / 100, batchId]);
        await conn.query('COMMIT');
        result = { batchId };
    } catch (err) {
        try { if (conn) await conn.query('ROLLBACK'); } catch {}
        console.error('❌ revenue analysis import:', err);
        return res.status(500).json({ error: err.message });
    } finally {
        // Release before any further DB work: the embedded PGlite client is single-lock.
        if (conn) conn.release();
    }

    const years = [...new Set([...parsed.monthly, ...parsed.quarterly].map((r) => r.period_year))].sort();
    await logAuditEvent({
        req, action: 'REVENUE_ANALYSIS_IMPORT', entityType: 'import_batch', entityId: result.batchId,
        details: { filename, format: parsed.format, ...counts, years },
    });
    res.json({
        status: 'Success', batchId: result.batchId, format: parsed.format, filename,
        detected: { ...counts, years, ...parsed.stats },
        warnings: [
            ...parsed.warnings,
            ...(counts.skippedReconciled ? [`${counts.skippedReconciled} reconciled entr${counts.skippedReconciled === 1 ? 'y was' : 'ies were'} left unchanged. Only a super admin can overwrite reconciled figures.`] : []),
        ],
    });
});

// -------------------------------------------------------------------------
// Read endpoints (all signed-in roles can view)
// -------------------------------------------------------------------------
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

async function loadQuarterly() {
    const result = await db.query('SELECT period_year, quarter, direct_sales, new_connections, meter_payment, source FROM quarterly_reports ORDER BY period_year, quarter');
    return result.rows;
}

router.get('/quarterly', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    try { res.json(await loadQuarterly()); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/monthly', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    try { res.json(await loadMonthlyFromLedger()); }
    catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/revenue/monitor?threshold=0.9&months=12
// threshold: fraction of the average (default from UNDER_COLLECTION_THRESHOLD or 0.9)
// months:    optional, average over the latest N months only (default: all recorded months)
router.get('/monitor', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    try {
        const threshold = resolveThreshold(req.query.threshold ?? process.env.UNDER_COLLECTION_THRESHOLD);
        const allMonthly = await loadMonthlyFromLedger();
        let monthly = allMonthly;
        const windowN = parseInt(req.query.months, 10);
        if (windowN > 0) monthly = monthly.slice(-windowN);
        const quarterly = await loadQuarterly();
        const monitor = buildMonitor(monthly, quarterly, threshold);
        // Calendar always covers every recorded month, regardless of the averaging window.
        const calendar = buildCalendar(allMonthly, monitor.averageMeterPayment, monitor.floor);
        res.json({ ...monitor, calendar });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
