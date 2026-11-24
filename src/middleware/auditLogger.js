const db = require('../config/db');

function extractClientIp(req) {
    if (!req) return 'system';
    const forwarded = req.headers?.['x-forwarded-for'];
    if (forwarded) return String(forwarded).split(',')[0].trim();
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Persists an audit trail event to `system_logs`.
 * Never throws so auditing never breaks primary request flows.
 */
async function logAuditEvent({
    req = null,
    actorUsername = null,
    actorRole = null,
    action,
    entityType = null,
    entityId = null,
    severity = 'INFO',
    details = {}
}) {
    try {
        const username = actorUsername || req?.user?.username || 'anonymous';
        const role = actorRole || req?.user?.role || 'guest';
        const ip = extractClientIp(req);

        await db.query(
            `INSERT INTO system_logs (actor_username, actor_role, action, entity_type, entity_id, severity, details, ip_address)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
                username,
                role,
                action,
                entityType,
                entityId !== null && entityId !== undefined ? String(entityId) : null,
                severity,
                JSON.stringify(details || {}),
                ip
            ]
        );
    } catch (err) {
        if (process.env.NODE_ENV !== 'test') {
            console.error('Audit logging warning:', err.message);
        }
    }
}

module.exports = {
    logAuditEvent
};
