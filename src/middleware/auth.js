const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { logAuditEvent } = require('./auditLogger');

const VALID_ROLES = ['super_admin', 'admin', 'user'];

function getJwtSecret() {
    if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim()) {
        return process.env.JWT_SECRET.trim();
    }
    if (process.env.NODE_ENV === 'production') {
        console.warn('⚠️ WARNING: JWT_SECRET is not set in production! Using fallback secret — set JWT_SECRET immediately.');
    }
    return 'kahungu_dev_fallback_secret_change_in_production_2026';
}

function normalizeRole(role) {
    if (!role) return 'user';
    const r = String(role).toLowerCase().trim();
    if (r === 'super_admin' || r === 'superadmin') return 'super_admin';
    if (r === 'admin') return 'admin';
    return 'user'; // maps 'user', 'reader', or anything unrecognized to least-privilege 'user'
}

async function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }

    try {
        const decoded = jwt.verify(token, getJwtSecret());
        // Verify user still exists and is active (also picks up role changes immediately)
        const userCheck = await db.query(
            'SELECT user_id, username, full_name, role, is_active, session_version FROM users WHERE user_id = $1',
            [decoded.userId]
        );

        if (userCheck.rows.length === 0) {
            return res.status(401).json({ error: 'Session invalid: user account no longer exists.' });
        }

        const userRow = userCheck.rows[0];
        if (!userRow.is_active) {
            return res.status(403).json({ error: 'Account has been deactivated. Contact a Super Admin.' });
        }

        if ((decoded.sv ?? 0) !== (userRow.session_version ?? 0)) {
            return res.status(401).json({ error: 'You were signed out. Please sign in again.' });
        }

        req.user = {
            userId: userRow.user_id,
            username: userRow.username,
            fullName: userRow.full_name,
            role: normalizeRole(userRow.role)
        };
        next();
    } catch {
        return res.status(401).json({ error: 'Session expired or invalid token. Please sign in again.' });
    }
}

function authorizeRoles(...allowedRoles) {
    const normalizedAllowed = allowedRoles.map(normalizeRole);

    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ error: 'Authentication required.' });
        }

        if (!normalizedAllowed.includes(req.user.role)) {
            logAuditEvent({
                req,
                action: 'RBAC_ACCESS_DENIED',
                entityType: 'endpoint',
                entityId: `${req.method} ${req.originalUrl}`,
                severity: 'SECURITY',
                details: {
                    requiredRoles: normalizedAllowed,
                    actualRole: req.user.role
                }
            });

            return res.status(403).json({
                error: `Access denied for role "${req.user.role}". Required permission: [${normalizedAllowed.join(', ')}].`
            });
        }

        next();
    };
}

module.exports = {
    VALID_ROLES,
    getJwtSecret,
    normalizeRole,
    authenticateToken,
    authorizeRoles
};
