const express = require('express');
const multer = require('multer');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');
const { classifyMeter, summarize, ALLOWED_PHOTO_TYPES } = require('../../lib/reconciliation');

const router = express.Router();

// Kept under 4 MB: Vercel rejects larger request bodies. The browser downscales photos first.
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } });

const num = (v) => (v === null || v === undefined ? null : Number(v));

// GET /api/reconciliation — every meter with its client and latest gauge photo status
router.get('/reconciliation', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    try {
        const result = await db.query(`
            SELECT m.meter_id, m.meter_number, m.last_reading_value, m.status AS meter_status,
                   c.customer_id, c.full_name, c.phone, c.account_number,
                   (SELECT COUNT(*) FROM meter_photos mp WHERE mp.meter_id = m.meter_id) AS photo_count,
                   lp.photo_id, lp.captured_at, lp.gauge_reading, lp.note, lp.captured_by
            FROM meters m
            LEFT JOIN customers c ON c.customer_id = m.customer_id
            LEFT JOIN LATERAL (
                SELECT photo_id, captured_at, gauge_reading, note, captured_by
                FROM meter_photos p WHERE p.meter_id = m.meter_id
                ORDER BY captured_at DESC, photo_id DESC LIMIT 1
            ) lp ON TRUE
            ORDER BY m.meter_number`);
        const now = new Date();
        const items = result.rows.map((r) => {
            const photo = r.photo_id ? { captured_at: r.captured_at, gauge_reading: num(r.gauge_reading) } : null;
            const check = classifyMeter({ last_reading_value: num(r.last_reading_value) }, photo, { now });
            return {
                meterId: r.meter_id,
                meterNumber: r.meter_number,
                meterStatus: r.meter_status,
                recordedReading: num(r.last_reading_value),
                customerId: r.customer_id,
                customerName: r.full_name,
                phone: r.phone,
                accountNumber: r.account_number,
                photoCount: Number(r.photo_count || 0),
                latestPhoto: r.photo_id ? {
                    photoId: r.photo_id,
                    capturedAt: r.captured_at,
                    gaugeReading: num(r.gauge_reading),
                    note: r.note,
                    capturedBy: r.captured_by,
                } : null,
                ...check,
            };
        });
        res.json({ summary: summarize(items), items });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/meters/:id/photos — multipart "photo" + optional gauge_reading, note
router.post('/meters/:id/photos', authenticateToken, authorizeRoles('super_admin', 'admin'), (req, res, next) => {
    photoUpload.single('photo')(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Photo is larger than 4 MB.' : err.message });
        next();
    });
}, async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No photo uploaded. Use field name "photo".' });
    if (!ALLOWED_PHOTO_TYPES.includes(req.file.mimetype)) return res.status(415).json({ error: 'Photo must be JPEG, PNG or WebP.' });

    const raw = req.body?.gauge_reading;
    const gauge = raw === undefined || raw === '' ? null : parseFloat(raw);
    if (gauge !== null && !Number.isFinite(gauge)) return res.status(400).json({ error: 'gauge_reading must be a number.' });
    const note = String(req.body?.note ?? '').trim().slice(0, 255) || null;

    try {
        const meter = await db.query('SELECT meter_id, meter_number FROM meters WHERE meter_id = $1', [req.params.id]);
        if (!meter.rows.length) return res.status(404).json({ error: 'Meter not found.' });

        const inserted = await db.query(
            `INSERT INTO meter_photos (meter_id, mime_type, image_data, size_bytes, gauge_reading, note, captured_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING photo_id`,
            [req.params.id, req.file.mimetype, req.file.buffer, req.file.size, gauge, note, req.user.username]
        );
        const photoId = inserted.rows[0].photo_id;
        await logAuditEvent({ req, action: 'METER_PHOTO_UPLOAD', entityType: 'meter', entityId: req.params.id,
            details: { photoId, meterNumber: meter.rows[0].meter_number, gaugeReading: gauge } });
        res.status(201).json({ status: 'Success', photoId });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/meters/:id/photos — newest first, metadata only
router.get('/meters/:id/photos', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    try {
        const result = await db.query(
            `SELECT photo_id, meter_id, mime_type, size_bytes, gauge_reading, note, captured_by, captured_at
             FROM meter_photos WHERE meter_id = $1 ORDER BY captured_at DESC, photo_id DESC LIMIT 50`,
            [req.params.id]
        );
        res.json(result.rows.map((r) => ({ ...r, gauge_reading: num(r.gauge_reading) })));
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/photos/:id — the image bytes (requires the Authorization header, so the UI fetches it as a blob)
router.get('/photos/:id', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    try {
        const result = await db.query('SELECT mime_type, image_data FROM meter_photos WHERE photo_id = $1', [req.params.id]);
        if (!result.rows.length) return res.status(404).json({ error: 'Photo not found.' });
        res.set('Content-Type', result.rows[0].mime_type);
        res.set('Cache-Control', 'private, max-age=3600');
        res.send(Buffer.from(result.rows[0].image_data));
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/photos/:id — super admin only
router.delete('/photos/:id', authenticateToken, authorizeRoles('super_admin'), async (req, res) => {
    try {
        const removed = await db.query('DELETE FROM meter_photos WHERE photo_id = $1 RETURNING meter_id', [req.params.id]);
        if (!removed.rows.length) return res.status(404).json({ error: 'Photo not found.' });
        await logAuditEvent({ req, action: 'METER_PHOTO_DELETE', entityType: 'meter', entityId: removed.rows[0].meter_id, severity: 'WARNING',
            details: { photoId: req.params.id } });
        res.json({ status: 'Success' });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
