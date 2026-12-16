const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { authenticateToken, getJwtSecret, normalizeRole } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');

const router = express.Router();

function isDemoMode() {
    if (process.env.DEMO_MODE === 'false') return false;
    if (process.env.DEMO_MODE === 'true') return true;
    return process.env.NODE_ENV !== 'production';
}

router.get('/demo-status', (req, res) => {
    res.json({
        demoMode: isDemoMode(),
        dbMode: db.getDbMode()
    });
});

router.post('/login', async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required.' });
    }

    try {
        const result = await db.query('SELECT * FROM users WHERE LOWER(username) = LOWER($1)', [username.trim()]);
        if (result.rows.length === 0) {
            await logAuditEvent({
                req,
                actorUsername: username.trim(),
                actorRole: 'unknown',
                action: 'AUTH_LOGIN_FAILED',
                entityType: 'user',
                severity: 'SECURITY',
                details: { reason: 'User not found' }
            });
            return res.status(401).json({ error: 'Invalid username or password credentials.' });
        }

        const user = result.rows[0];
        if (!user.is_active) {
            await logAuditEvent({
                req,
                actorUsername: user.username,
                actorRole: normalizeRole(user.role),
                action: 'AUTH_LOGIN_BLOCKED',
                entityType: 'user',
                entityId: user.user_id,
                severity: 'SECURITY',
                details: { reason: 'Account deactivated' }
            });
            return res.status(403).json({ error: 'This account is deactivated. Contact a Super Admin.' });
        }

        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            await logAuditEvent({
                req,
                actorUsername: user.username,
                actorRole: normalizeRole(user.role),
                action: 'AUTH_LOGIN_FAILED',
                entityType: 'user',
                entityId: user.user_id,
                severity: 'SECURITY',
                details: { reason: 'Invalid password' }
            });
            return res.status(401).json({ error: 'Invalid username or password credentials.' });
        }

        const role = normalizeRole(user.role);
        await db.query('UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE user_id = $1', [user.user_id]);

        const token = jwt.sign(
            { userId: user.user_id, username: user.username, role, sv: user.session_version ?? 0 },
            getJwtSecret(),
            { expiresIn: '24h' }
        );

        await logAuditEvent({
            req,
            actorUsername: user.username,
            actorRole: role,
            action: 'AUTH_LOGIN',
            entityType: 'user',
            entityId: user.user_id,
            severity: 'INFO',
            details: { message: 'User authenticated successfully' }
        });

        res.json({
            status: 'Success',
            token,
            user: {
                userId: user.user_id,
                username: user.username,
                fullName: user.full_name,
                email: user.email,
                role
            }
        });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'Authentication service error.' });
    }
});

// Public registration only provisions least-privilege 'user' (view-only) accounts
router.post('/register', async (req, res) => {
    const { username, password, fullName, email, role } = req.body || {};
    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required.' });
    }
    if (String(password).length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (role && normalizeRole(role) !== 'user') {
        await logAuditEvent({
            req,
            actorUsername: username,
            actorRole: 'guest',
            action: 'AUTH_PRIVILEGE_ESCALATION_BLOCKED',
            entityType: 'user',
            severity: 'SECURITY',
            details: { requestedRole: role }
        });
        return res.status(403).json({ error: 'Self-registration is restricted to view-only User accounts.' });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        const result = await db.query(
            `INSERT INTO users (username, full_name, email, password_hash, role)
             VALUES ($1, $2, $3, $4, 'user')
             RETURNING user_id, username, full_name, email, role, created_at`,
            [username.trim(), fullName || username.trim(), email || '', hashedPassword]
        );

        await logAuditEvent({
            req,
            actorUsername: result.rows[0].username,
            actorRole: 'user',
            action: 'AUTH_REGISTER',
            entityType: 'user',
            entityId: result.rows[0].user_id,
            severity: 'INFO',
            details: { role: 'user' }
        });

        res.status(201).json({ status: 'Success', user: result.rows[0] });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Username already exists.' });
        }
        res.status(500).json({ error: err.message });
    }
});

// Ends every session of the signed-in user (all devices), so the token stops working server-side.
router.post('/logout', authenticateToken, async (req, res) => {
    try {
        await db.query('UPDATE users SET session_version = session_version + 1 WHERE user_id = $1', [req.user.userId]);
        await logAuditEvent({
            req,
            action: 'AUTH_LOGOUT',
            entityType: 'user',
            entityId: req.user.userId,
            severity: 'INFO',
            details: { username: req.user.username }
        });
        res.json({ status: 'Success', message: 'Signed out.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.get('/me', authenticateToken, (req, res) => {
    res.json({
        user: req.user,
        permissions: {
            canView: true,
            canAdd: req.user.role === 'super_admin' || req.user.role === 'admin',
            canEdit: req.user.role === 'super_admin' || req.user.role === 'admin',
            canManipulate: req.user.role === 'super_admin',
            canDelete: req.user.role === 'super_admin',
            canViewLogs: req.user.role === 'super_admin',
            canManageUsers: req.user.role === 'super_admin'
        }
    });
});

module.exports = router;
