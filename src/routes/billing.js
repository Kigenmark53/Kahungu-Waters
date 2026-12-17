const express = require('express');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');
const { tariffBreakdown } = require('../../lib/tariff');
const { buildInvoicePdf } = require('../../lib/invoice-pdf');

const router = express.Router();

function calculateWaterTariff(consumption) {
    return tariffBreakdown(consumption).total;
}

async function listInvoicesHandler(req, res) {
    const { status, search } = req.query;
    const conditions = [];
    const params = [];

    if (status && status !== 'All') {
        params.push(status);
        conditions.push(`i.status = $${params.length}`);
    }
    if (search && search.trim()) {
        params.push(`%${search.trim()}%`);
        conditions.push(`(c.full_name ILIKE $${params.length} OR m.meter_number ILIKE $${params.length} OR CAST(i.invoice_id AS TEXT) = $${params.length})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const query = `
        SELECT i.*, c.full_name, c.phone, c.account_number, m.meter_number
        FROM invoices i
        LEFT JOIN customers c ON i.customer_id = c.customer_id
        LEFT JOIN meters m ON i.meter_id = m.meter_id
        ${whereClause}
        ORDER BY i.created_at DESC, i.invoice_id DESC
    `;

    try {
        const [ledger, metrics] = await Promise.all([
            db.query(query, params),
            db.query(`
                SELECT COALESCE(SUM(amount_due), 0)::numeric(14,2) AS total,
                       COALESCE(SUM(CASE WHEN status='Paid' THEN amount_due ELSE 0 END), 0)::numeric(14,2) AS paid,
                       COALESCE(SUM(CASE WHEN status='Unpaid' THEN amount_due ELSE 0 END), 0)::numeric(14,2) AS unpaid,
                       COUNT(invoice_id)::int AS count,
                       COUNT(CASE WHEN leak_detected = TRUE THEN 1 END)::int AS leak_alerts
                FROM invoices
            `)
        ]);

        res.json({
            status: 'Success',
            summary: metrics.rows[0],
            records: ledger.rows
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
}

router.get('/invoices', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), listInvoicesHandler);
router.get('/admin/invoices', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), listInvoicesHandler);

router.post('/meter-reading', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const { customerId, meterId, currentReading } = req.body || {};

    if (!customerId || !meterId || currentReading === undefined) {
        return res.status(400).json({ error: 'Missing customerId, meterId, or currentReading.' });
    }

    try {
        let previousReading;
        const strategyUsed = 'Database Sync';

        const meterResult = await db.query(
            'SELECT meter_id, customer_id, meter_number, last_reading_value FROM meters WHERE meter_id = $1',
            [meterId]
        );
        if (meterResult.rows.length === 0) {
            return res.status(404).json({ error: 'Meter record not found.' });
        }

        previousReading = parseFloat(meterResult.rows[0].last_reading_value);

        const currentReadingVal = parseFloat(currentReading);
        if (Number.isNaN(currentReadingVal) || currentReadingVal < previousReading) {
            return res.status(400).json({ error: `Current reading (${currentReading}) cannot be lower than previous reading (${previousReading}).` });
        }

        const consumption = Math.round((currentReadingVal - previousReading) * 100) / 100;

        // Water Leak Radar Detection
        let isAnomalous = false;
        let anomalyWarning = null;
        const historyResult = await db.query(
            "SELECT consumption FROM invoices WHERE customer_id = $1 AND meter_id = $2 AND status = 'Paid' ORDER BY created_at DESC LIMIT 3",
            [customerId, meterId]
        );

        if (historyResult.rows.length > 0) {
            const sum = historyResult.rows.reduce((acc, row) => acc + parseFloat(row.consumption), 0);
            const historicalAverage = sum / historyResult.rows.length;
            if (historicalAverage > 0 && consumption >= historicalAverage * 2) {
                isAnomalous = true;
                anomalyWarning = `High Consumption Warning: ${consumption} units is >= 2x historical avg (${historicalAverage.toFixed(2)} units).`;
            }
        }

        const totalAmount = calculateWaterTariff(consumption);

        let invoiceId;
        const dbClient = await db.connect();
        try {
            await dbClient.query('BEGIN');
            const invoiceResult = await dbClient.query(
                `INSERT INTO invoices (customer_id, meter_id, previous_reading, current_reading, consumption, amount_due, status, leak_detected, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6, 'Unpaid', $7, $8) RETURNING invoice_id`,
                [customerId, meterId, previousReading, currentReadingVal, consumption, totalAmount, isAnomalous, req.user.username]
            );
            await dbClient.query(
                'UPDATE meters SET last_reading_value = $1, last_reading_date = CURRENT_TIMESTAMP WHERE meter_id = $2',
                [currentReadingVal, meterId]
            );
            await dbClient.query('COMMIT');
            invoiceId = invoiceResult.rows[0].invoice_id;
        } catch (txErr) {
            await dbClient.query('ROLLBACK');
            throw txErr;
        } finally {
            dbClient.release();
        }

        await logAuditEvent({
            req,
            action: 'METER_READING_RECORDED',
            entityType: 'invoice',
            entityId: invoiceId,
            severity: isAnomalous ? 'WARN' : 'INFO',
            details: {
                meterId,
                previousReading,
                currentReading: currentReadingVal,
                consumption,
                totalDueKES: totalAmount,
                leakDetected: isAnomalous
            }
        });

        res.status(201).json({
            status: 'Success',
            strategy: strategyUsed,
            data: {
                invoiceId,
                consumptionUnits: consumption,
                totalDueKES: totalAmount,
                leakDetected: isAnomalous
            },
            ...(isAnomalous && { warning: anomalyWarning })
        });
    } catch (err) {
        console.error('Meter reading error:', err);
        res.status(500).json({ error: 'Internal server error recording meter reading.' });
    }
});

router.post('/pay-invoice', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const { invoiceId, transactionRef, amountPaid, paymentMethod } = req.body || {};

    if (!invoiceId || !transactionRef || !amountPaid) {
        return res.status(400).json({ error: 'Missing invoiceId, transactionRef, or amountPaid.' });
    }

    let invoice;
    let paidNum;
    const dbClient = await db.connect();
    try {
        await dbClient.query('BEGIN');

        const invoiceCheck = await dbClient.query(
            `SELECT i.invoice_id, i.amount_due, i.status, i.meter_id, c.full_name
             FROM invoices i
             LEFT JOIN customers c ON i.customer_id = c.customer_id
             WHERE i.invoice_id = $1 FOR UPDATE OF i`,
            [invoiceId]
        );

        if (invoiceCheck.rows.length === 0) {
            await dbClient.query('ROLLBACK');
            return res.status(404).json({ error: 'Invoice record not found.' });
        }

        invoice = invoiceCheck.rows[0];
        if (invoice.status === 'Paid') {
            await dbClient.query('ROLLBACK');
            return res.status(400).json({ error: 'This invoice has already been settled.' });
        }
        if (invoice.status === 'Voided') {
            await dbClient.query('ROLLBACK');
            return res.status(400).json({ error: 'Cannot pay a voided invoice.' });
        }

        paidNum = parseFloat(amountPaid);
        if (Number.isNaN(paidNum) || paidNum < parseFloat(invoice.amount_due)) {
            await dbClient.query('ROLLBACK');
            return res.status(400).json({ error: `Insufficient payment. Outstanding balance is KES ${invoice.amount_due}` });
        }

        await dbClient.query(
            `INSERT INTO payments (invoice_id, transaction_reference, amount_paid, payment_method, recorded_by)
             VALUES ($1, $2, $3, $4, $5)`,
            [invoiceId, transactionRef.trim(), paidNum, paymentMethod || 'M-Pesa', req.user.username]
        );

        await dbClient.query("UPDATE invoices SET status = 'Paid' WHERE invoice_id = $1", [invoiceId]);

        // Synchronize payment into the Financial Management ledger automatically
        await dbClient.query(
            `INSERT INTO financial_transactions
             (transaction_date, type, category, description, amount, reference_code, payment_method, status, source, invoice_id, created_by)
             VALUES (CURRENT_DATE, 'income', 'Water Billing', $1, $2, $3, $4, 'Completed', 'billing_payment', $5, $6)`,
            [
                `Water Invoice #${invoiceId} settlement (${invoice.full_name || 'Customer'})`,
                paidNum,
                transactionRef.trim(),
                paymentMethod || 'M-Pesa',
                invoiceId,
                req.user.username
            ]
        );

        await dbClient.query('COMMIT');
    } catch (err) {
        await dbClient.query('ROLLBACK');
        console.error('Payment settlement error:', err);
        return res.status(500).json({ error: 'Internal error processing settlement.' });
    } finally {
        dbClient.release();
    }

    await logAuditEvent({
        req,
        action: 'INVOICE_PAID',
        entityType: 'invoice',
        entityId: invoiceId,
        severity: 'INFO',
        details: { transactionReference: transactionRef.trim(), amountPaid: paidNum }
    });

    res.json({
        status: 'Success',
        message: 'Invoice settled successfully.',
        data: { invoiceId, transactionReference: transactionRef.trim(), newStatus: 'Paid' }
    });
});

// Direct status override / manipulation -> Super Admin ONLY
router.patch('/invoices/:id/status', authenticateToken, authorizeRoles('super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { status, reason } = req.body || {};
    if (!['Paid', 'Unpaid', 'Voided'].includes(status)) {
        return res.status(400).json({ error: 'Status must be Paid, Unpaid, or Voided.' });
    }

    try {
        const existing = await db.query('SELECT * FROM invoices WHERE invoice_id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Invoice not found.' });
        }

        const updated = await db.query('UPDATE invoices SET status = $1 WHERE invoice_id = $2 RETURNING *', [status, id]);

        await logAuditEvent({
            req,
            action: 'INVOICE_STATUS_MANIPULATE',
            entityType: 'invoice',
            entityId: id,
            severity: 'CRITICAL',
            details: {
                previousStatus: existing.rows[0].status,
                newStatus: status,
                reason: reason || 'Super Admin manual adjustment'
            }
        });

        res.json(updated.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// PDF invoice for one customer invoice. Super admins and admins only.
router.get('/invoices/:id/pdf', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid invoice id.' });
    }
    try {
        const result = await db.query(
            `SELECT i.*, c.full_name, c.phone, c.account_number, c.location, m.meter_number
             FROM invoices i
             LEFT JOIN customers c ON i.customer_id = c.customer_id
             LEFT JOIN meters m ON i.meter_id = m.meter_id
             WHERE i.invoice_id = $1`,
            [id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Invoice not found.' });
        }

        const pdf = buildInvoicePdf(result.rows[0]);

        await logAuditEvent({
            req,
            action: 'INVOICE_PDF',
            entityType: 'invoice',
            entityId: id,
            details: { amount_due: result.rows[0].amount_due, status: result.rows[0].status }
        });

        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="invoice-${id}.pdf"`,
            'Content-Length': pdf.length,
            'Cache-Control': 'no-store'
        });
        res.send(pdf);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.delete('/invoices/:id', authenticateToken, authorizeRoles('super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    try {
        const existing = await db.query('SELECT * FROM invoices WHERE invoice_id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Invoice not found.' });
        }

        await db.query('DELETE FROM invoices WHERE invoice_id = $1', [id]);

        await logAuditEvent({
            req,
            action: 'INVOICE_DELETE',
            entityType: 'invoice',
            entityId: id,
            severity: 'CRITICAL',
            details: { amountDue: existing.rows[0].amount_due, status: existing.rows[0].status }
        });

        res.json({ status: 'Success', message: 'Invoice removed from records.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
