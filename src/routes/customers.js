const express = require('express');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');

const router = express.Router();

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

module.exports = router;
