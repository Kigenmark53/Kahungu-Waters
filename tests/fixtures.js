'use strict';
// Test-only fixtures. The app itself creates no accounts: tests add the three
// roles they need, with passwords that exist only in the test suite.
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');

const TEST_ACCOUNTS = [
    { username: 'superadmin', fullName: 'Test Super Admin', password: 'SuperAdmin@2026!', role: 'super_admin' },
    { username: 'admin', fullName: 'Test Admin', password: 'Admin@2026!', role: 'admin' },
    { username: 'viewer', fullName: 'Test Viewer', password: 'Viewer@2026!', role: 'user' }
];

async function createTestAccounts() {
    for (const account of TEST_ACCOUNTS) {
        const hash = await bcrypt.hash(account.password, 4);
        await db.query(
            `INSERT INTO users (username, full_name, email, password_hash, role)
             VALUES ($1, $2, '', $3, $4)
             ON CONFLICT (username) DO NOTHING`,
            [account.username, account.fullName, hash, account.role]
        );
    }
}

module.exports = { createTestAccounts };
