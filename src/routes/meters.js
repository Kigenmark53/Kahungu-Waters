const express = require('express');
const db = require('../config/db');
const cache = require('../config/cache');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');

const router = express.Router();

router.get('/', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    try {
        const result = await db.query(
            `SELECT m.*, c.full_name, c.account_number
             FROM meters m
             LEFT JOIN customers c ON m.customer_id = c.customer_id
             ORDER BY m.meter_id DESC`
        );
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const { meterNumber, customerId, lastReadingValue, status } = req.body || {};
    if (!meterNumber || !customerId) {
        return res.status(400).json({ error: 'Meter number and customer ID are required.' });
    }

    try {
        const custCheck = await db.query('SELECT customer_id FROM customers WHERE customer_id = $1', [customerId]);
        if (custCheck.rows.length === 0) {
            return res.status(404).json({ error: 'Assigned customer ID does not exist.' });
        }

        const result = await db.query(
            `INSERT INTO meters (meter_number, customer_id, last_reading_value, status)
             VALUES ($1, $2, $3, $4) RETURNING *`,
            [meterNumber.trim(), parseInt(customerId, 10), parseFloat(lastReadingValue || 0), status || 'Active']
        );

        await logAuditEvent({
            req,
            action: 'METER_CREATE',
            entityType: 'meter',
            entityId: result.rows[0].meter_id,
            severity: 'INFO',
            details: { meterNumber: result.rows[0].meter_number, customerId }
        });

        res.status(201).json(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Meter serial number already exists.' });
        }
        res.status(500).json({ error: err.message });
    }
});

router.put('/:id', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { meterNumber, customerId, lastReadingValue, status } = req.body || {};

    try {
        const existingRes = await db.query('SELECT * FROM meters WHERE meter_id = $1', [id]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ error: 'Meter record not found.' });
        }
        const existing = existingRes.rows[0];

        // Directly manipulating historical baseline meter readings is restricted to Super Admin
        const incomingReading = lastReadingValue !== undefined ? parseFloat(lastReadingValue) : parseFloat(existing.last_reading_value);
        const readingChanged = Math.abs(incomingReading - parseFloat(existing.last_reading_value)) > 0.0001;

        if (readingChanged && req.user.role !== 'super_admin') {
            await logAuditEvent({
                req,
                action: 'METER_OVERRIDE_BLOCKED',
                entityType: 'meter',
                entityId: id,
                severity: 'SECURITY',
                details: { attemptedValue: incomingReading, currentValue: existing.last_reading_value }
            });
            return res.status(403).json({
                error: 'Only a Super Admin can manually override/manipulate a meter baseline reading.'
            });
        }

        const result = await db.query(
            `UPDATE meters
             SET meter_number = $1, customer_id = $2, last_reading_value = $3, status = $4
             WHERE meter_id = $5 RETURNING *`,
            [
                meterNumber ? meterNumber.trim() : existing.meter_number,
                customerId !== undefined ? parseInt(customerId, 10) : existing.customer_id,
                incomingReading,
                status || existing.status,
                id
            ]
        );

        await cache.del(`meter:${id}:last_reading`);

        await logAuditEvent({
            req,
            action: readingChanged ? 'METER_BASELINE_MANIPULATE' : 'METER_UPDATE',
            entityType: 'meter',
            entityId: id,
            severity: readingChanged ? 'CRITICAL' : 'INFO',
            details: {
                meterNumber: result.rows[0].meter_number,
                previousReading: existing.last_reading_value,
                newReading: incomingReading
            }
        });

        res.json(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Meter serial number already exists.' });
        }
        res.status(500).json({ error: err.message });
    }
});

router.delete('/:id', authenticateToken, authorizeRoles('super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    try {
        const existing = await db.query('SELECT * FROM meters WHERE meter_id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Meter record not found.' });
        }

        await db.query('DELETE FROM meters WHERE meter_id = $1', [id]);
        await cache.del(`meter:${id}:last_reading`);

        await logAuditEvent({
            req,
            action: 'METER_DELETE',
            entityType: 'meter',
            entityId: id,
            severity: 'CRITICAL',
            details: { meterNumber: existing.rows[0].meter_number }
        });

        res.json({ status: 'Success', message: 'Meter record deleted.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
