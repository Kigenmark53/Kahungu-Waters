const express = require('express');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');

const router = express.Router();

// System Logs are strictly restricted to Super Admin
router.use(authenticateToken, authorizeRoles('super_admin'));

router.get('/', async (req, res) => {
    const { severity, action, actor, search, limit = 100, offset = 0 } = req.query;
    const conditions = [];
    const params = [];

    if (severity && severity !== 'ALL') {
        params.push(severity);
        conditions.push(`severity = $${params.length}`);
    }
    if (action && action !== 'ALL') {
        params.push(action);
        conditions.push(`action = $${params.length}`);
    }
    if (actor && actor.trim()) {
        params.push(`%${actor.trim()}%`);
        conditions.push(`actor_username ILIKE $${params.length}`);
    }
    if (search && search.trim()) {
        params.push(`%${search.trim()}%`);
        conditions.push(`(action ILIKE $${params.length} OR actor_username ILIKE $${params.length} OR COALESCE(entity_type,'') ILIKE $${params.length} OR CAST(details AS TEXT) ILIKE $${params.length})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
    const parsedOffset = Math.max(parseInt(offset, 10) || 0, 0);

    try {
        const [logsRes, countRes, statsRes] = await Promise.all([
            db.query(
                `SELECT * FROM system_logs ${whereClause} ORDER BY created_at DESC, log_id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
                [...params, parsedLimit, parsedOffset]
            ),
            db.query(`SELECT COUNT(*)::int AS total FROM system_logs ${whereClause}`, params),
            db.query(`
                SELECT
                    COUNT(*)::int AS total_events,
                    COUNT(CASE WHEN severity = 'SECURITY' THEN 1 END)::int AS security_events,
                    COUNT(CASE WHEN severity = 'CRITICAL' THEN 1 END)::int AS critical_events,
                    COUNT(CASE WHEN severity = 'WARN' THEN 1 END)::int AS warning_events
                FROM system_logs
            `)
        ]);

        res.json({
            logs: logsRes.rows,
            total: countRes.rows[0].total,
            stats: statsRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
