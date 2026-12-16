const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { authenticateToken, authorizeRoles, VALID_ROLES, normalizeRole } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');

const router = express.Router();

// All user & RBAC management endpoints require Super Admin
router.use(authenticateToken, authorizeRoles('super_admin'));

router.get('/', async (req, res) => {
    try {
        const result = await db.query(
            `SELECT user_id, username, full_name, email, role, is_active, last_login_at, created_at
             FROM users ORDER BY user_id ASC`
        );
        const users = result.rows.map((u) => ({ ...u, role: normalizeRole(u.role) }));
        res.json(users);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/', async (req, res) => {
    const { username, fullName, email, password, role } = req.body || {};
    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required.' });
    }
    if (String(password).length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const assignedRole = normalizeRole(role || 'user');
    if (!VALID_ROLES.includes(assignedRole)) {
        return res.status(400).json({ error: 'Invalid role specified.' });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        const result = await db.query(
            `INSERT INTO users (username, full_name, email, password_hash, role)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING user_id, username, full_name, email, role, is_active, created_at`,
            [username.trim(), fullName || username.trim(), email || '', hashedPassword, assignedRole]
        );

        await logAuditEvent({
            req,
            action: 'USER_CREATE',
            entityType: 'user',
            entityId: result.rows[0].user_id,
            severity: 'INFO',
            details: { username: result.rows[0].username, role: assignedRole }
        });

        res.status(201).json(result.rows[0]);
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ error: 'Username already exists.' });
        }
        res.status(500).json({ error: err.message });
    }
});

router.put('/:id', async (req, res) => {
    const targetId = parseInt(req.params.id, 10);
    const { fullName, email, role, isActive, password } = req.body || {};

    try {
        const existingRes = await db.query('SELECT * FROM users WHERE user_id = $1', [targetId]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ error: 'User not found.' });
        }
        const existing = existingRes.rows[0];
        const nextRole = role ? normalizeRole(role) : normalizeRole(existing.role);
        const nextActive = isActive !== undefined ? Boolean(isActive) : existing.is_active;

        // Guard against removing or deactivating the last active Super Admin
        if (normalizeRole(existing.role) === 'super_admin' && (nextRole !== 'super_admin' || !nextActive)) {
            const countRes = await db.query(
                "SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'super_admin' AND is_active = TRUE AND user_id <> $1",
                [targetId]
            );
            if (countRes.rows[0].cnt === 0) {
                return res.status(400).json({ error: 'Cannot demote or deactivate the last active Super Admin.' });
            }
        }

        let passwordHash = existing.password_hash;
        if (password && String(password).trim().length > 0) {
            if (String(password).length < 6) {
                return res.status(400).json({ error: 'New password must be at least 6 characters.' });
            }
            passwordHash = await bcrypt.hash(password, 10);
        }

        const updated = await db.query(
            `UPDATE users
             SET full_name = $1, email = $2, role = $3, is_active = $4, password_hash = $5
             WHERE user_id = $6
             RETURNING user_id, username, full_name, email, role, is_active, last_login_at, created_at`,
            [
                fullName !== undefined ? fullName : existing.full_name,
                email !== undefined ? email : existing.email,
                nextRole,
                nextActive,
                passwordHash,
                targetId
            ]
        );

        await logAuditEvent({
            req,
            action: nextRole !== normalizeRole(existing.role) ? 'USER_ROLE_CHANGE' : 'USER_UPDATE',
            entityType: 'user',
            entityId: targetId,
            severity: nextRole !== normalizeRole(existing.role) ? 'CRITICAL' : 'INFO',
            details: {
                targetUsername: existing.username,
                previousRole: normalizeRole(existing.role),
                newRole: nextRole,
                isActive: nextActive,
                passwordReset: Boolean(password)
            }
        });

        res.json(updated.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Super Admin signs a user out everywhere (invalidates all of their tokens).
router.post('/:id/sign-out', async (req, res) => {
    const targetId = parseInt(req.params.id, 10);
    try {
        const result = await db.query(
            'UPDATE users SET session_version = session_version + 1 WHERE user_id = $1 RETURNING user_id, username',
            [targetId]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'User not found.' });
        }
        await logAuditEvent({
            req,
            action: 'USER_SIGN_OUT',
            entityType: 'user',
            entityId: targetId,
            severity: 'WARNING',
            details: { targetUsername: result.rows[0].username }
        });
        res.json({ status: 'Success', message: `${result.rows[0].username} has been signed out.` });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.delete('/:id', async (req, res) => {
    const targetId = parseInt(req.params.id, 10);
    if (targetId === req.user.userId) {
        return res.status(400).json({ error: 'You cannot delete your own active Super Admin session account.' });
    }

    try {
        const existingRes = await db.query('SELECT * FROM users WHERE user_id = $1', [targetId]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ error: 'User not found.' });
        }
        const existing = existingRes.rows[0];

        if (normalizeRole(existing.role) === 'super_admin') {
            const countRes = await db.query(
                "SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'super_admin' AND user_id <> $1",
                [targetId]
            );
            if (countRes.rows[0].cnt === 0) {
                return res.status(400).json({ error: 'Cannot delete the last Super Admin account.' });
            }
        }

        await db.query('DELETE FROM users WHERE user_id = $1', [targetId]);

        await logAuditEvent({
            req,
            action: 'USER_DELETE',
            entityType: 'user',
            entityId: targetId,
            severity: 'CRITICAL',
            details: { deletedUsername: existing.username, deletedRole: existing.role }
        });

        res.json({ status: 'Success', message: 'User account deleted.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
