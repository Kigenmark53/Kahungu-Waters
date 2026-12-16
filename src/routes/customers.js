const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');
const { parseCustomerSheet } = require('../../lib/customers');

const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 4 * 1024 * 1024 }
});

router.get('/', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    const { search } = req.query;
    try {
        let sql = 'SELECT * FROM customers';
        const params = [];
        if (search && search.trim()) {
            sql += ' WHERE full_name ILIKE $1 OR phone ILIKE $1 OR COALESCE(account_number, \'\') ILIKE $1 OR COALESCE(location, \'\') ILIKE $1';
            params.push(`%${search.trim()}%`);
        }
        sql += ' ORDER BY customer_id DESC';
        const result = await db.query(sql, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const { fullName, phone, accountNumber, location, status } = req.body || {};
    if (!fullName || !phone) {
        return res.status(400).json({ error: 'Customer full name and phone number are required.' });
    }

    const acct = accountNumber && accountNumber.trim()
        ? accountNumber.trim()
        : `KHG-${Math.floor(1000 + Math.random() * 9000)}`;

    try {
        const result = await db.query(
            `INSERT INTO customers (full_name, phone, account_number, location, status)
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [fullName.trim(), phone.trim(), acct, location || '', status || 'Active']
        );

        await logAuditEvent({
            req,
            action: 'CUSTOMER_CREATE',
            entityType: 'customer',
            entityId: result.rows[0].customer_id,
            severity: 'INFO',
            details: { fullName: result.rows[0].full_name, accountNumber: acct }
        });

        res.status(201).json(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Account number already exists.' });
        }
        res.status(500).json({ error: err.message });
    }
});

router.put('/:id', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { fullName, phone, accountNumber, location, status } = req.body || {};
    if (!fullName || !phone) {
        return res.status(400).json({ error: 'Customer full name and phone number are required.' });
    }

    try {
        const existingRes = await db.query('SELECT * FROM customers WHERE customer_id = $1', [id]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ error: 'Customer not found.' });
        }
        const existing = existingRes.rows[0];

        const result = await db.query(
            `UPDATE customers
             SET full_name = $1, phone = $2, account_number = $3, location = $4, status = $5, updated_at = CURRENT_TIMESTAMP
             WHERE customer_id = $6 RETURNING *`,
            [
                fullName.trim(),
                phone.trim(),
                accountNumber !== undefined ? accountNumber : existing.account_number,
                location !== undefined ? location : existing.location,
                status !== undefined ? status : existing.status,
                id
            ]
        );

        await logAuditEvent({
            req,
            action: 'CUSTOMER_UPDATE',
            entityType: 'customer',
            entityId: id,
            severity: 'INFO',
            details: { before: existing.full_name, after: result.rows[0].full_name }
        });

        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Delete / remove is a data manipulation restricted strictly to Super Admin
router.delete('/:id', authenticateToken, authorizeRoles('super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    try {
        const existing = await db.query('SELECT * FROM customers WHERE customer_id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Customer not found.' });
        }

        await db.query('DELETE FROM customers WHERE customer_id = $1', [id]);

        await logAuditEvent({
            req,
            action: 'CUSTOMER_DELETE',
            entityType: 'customer',
            entityId: id,
            severity: 'CRITICAL',
            details: { deletedCustomer: existing.rows[0].full_name }
        });

        res.json({ status: 'Success', message: 'Customer account removed.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// -------------------------------------------------------------------------
// Bulk import from Excel / CSV. Re-importing the same file is safe: a row whose
// account number (or, without one, name + phone) already exists is updated.
// The import is all-or-nothing: if any row fails in the database, nothing is saved.
// -------------------------------------------------------------------------
async function nextFreeAccountNumber(conn) {
    for (let attempt = 0; attempt < 20; attempt++) {
        const candidate = `KHG-${Math.floor(1000 + Math.random() * 9000)}`;
        const taken = await conn.query('SELECT 1 FROM customers WHERE account_number = $1 LIMIT 1', [candidate]);
        if (taken.rows.length === 0) return candidate;
    }
    throw new Error('Could not generate a free account number. Try again.');
}

router.get('/import/template', authenticateToken, authorizeRoles('super_admin', 'admin'), (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const sheet = XLSX.utils.aoa_to_sheet([['Account number', 'Full name', 'Phone', 'Location', 'Status']]);
    sheet['!cols'] = [{ wch: 16 }, { wch: 28 }, { wch: 16 }, { wch: 24 }, { wch: 12 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, 'Customers');
    const buffer = format === 'csv'
        ? Buffer.from(XLSX.utils.sheet_to_csv(sheet), 'utf8')
        : XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="customers_template.${format}"`);
    res.send(buffer);
});

router.post('/import', authenticateToken, authorizeRoles('super_admin', 'admin'), (req, res, next) => {
    upload.single('file')(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 4 MB.' : err.message });
        next();
    });
}, async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded. Use field name "file".' });
    const filename = req.file.originalname || 'customers';

    let parsed;
    try {
        parsed = parseCustomerSheet(XLSX, req.file.buffer);
    } catch (e) {
        return res.status(400).json({ error: 'Could not read file: ' + e.message });
    }
    if (!parsed.rows.length) {
        return res.status(400).json({
            error: parsed.errors.length ? 'No valid customer rows. Fix the rows listed below and upload again.' : (parsed.warnings[0] || 'No customer rows found.'),
            errors: parsed.errors,
            warnings: parsed.warnings,
        });
    }

    const counts = { rows: parsed.rows.length, inserted: 0, updated: 0 };
    let conn;
    try {
        conn = await db.connect();
        await conn.query('BEGIN');
        for (const row of parsed.rows) {
            let existing = null;
            if (row.accountNumber) {
                const r = await conn.query('SELECT customer_id FROM customers WHERE account_number = $1', [row.accountNumber]);
                existing = r.rows[0] || null;
            } else {
                const r = await conn.query(
                    'SELECT customer_id FROM customers WHERE phone = $1 AND LOWER(full_name) = LOWER($2) ORDER BY customer_id LIMIT 1',
                    [row.phone, row.fullName]
                );
                existing = r.rows[0] || null;
            }

            if (existing) {
                await conn.query(
                    `UPDATE customers
                     SET full_name = $1, phone = $2,
                         account_number = COALESCE($3, account_number),
                         location = COALESCE(NULLIF($4, ''), location),
                         status = COALESCE($5, status),
                         updated_at = CURRENT_TIMESTAMP
                     WHERE customer_id = $6`,
                    [row.fullName, row.phone, row.accountNumber, row.location, row.status, existing.customer_id]
                );
                counts.updated++;
            } else {
                const acct = row.accountNumber || await nextFreeAccountNumber(conn);
                await conn.query(
                    `INSERT INTO customers (full_name, phone, account_number, location, status)
                     VALUES ($1, $2, $3, $4, $5)`,
                    [row.fullName, row.phone, acct, row.location || '', row.status || 'Active']
                );
                counts.inserted++;
            }
        }
        await conn.query('COMMIT');
    } catch (err) {
        try { if (conn) await conn.query('ROLLBACK'); } catch {}
        const duplicate = err.code === '23505';
        return res.status(duplicate ? 409 : 500).json({
            error: duplicate
                ? 'Two rows would create the same account number or phone record. Nothing was imported.'
                : 'Import failed and nothing was saved: ' + err.message,
        });
    } finally {
        if (conn) conn.release();
    }

    await logAuditEvent({
        req, action: 'CUSTOMER_IMPORT', entityType: 'customer', entityId: null,
        severity: 'INFO', details: { filename, ...counts, skipped: parsed.errors.length },
    });
    res.json({
        status: 'Success', filename, ...counts, skipped: parsed.errors.length,
        errors: parsed.errors, warnings: parsed.warnings, header: parsed.header,
    });
});

module.exports = router;
