'use strict';
// A fresh database starts with no accounts: no default passwords exist anywhere.
process.env.NODE_ENV = 'test';
process.env.PGLITE_MEMORY = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_kahungu_2026';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createApp } = require('../src/app');
const db = require('../src/config/db');

let server, baseUrl;

test.before(async () => {
    await db.initDb();
    server = http.createServer(createApp());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.closeDb();
});

test('Fresh database has no users and the old default passwords no longer sign in', async () => {
    const count = await db.query('SELECT COUNT(*)::int AS cnt FROM users');
    assert.equal(count.rows[0].cnt, 0);

    for (const [username, password] of [
        ['superadmin', 'SuperAdmin@2026!'],
        ['admin', 'Admin@2026!'],
        ['viewer', 'Viewer@2026!']
    ]) {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        assert.equal(res.status, 401, `${username} should not exist on a fresh database`);
    }
});

test('Redis is gone: health reports the database only', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.cacheMode, undefined);
    assert.equal(data.dbMode, 'pglite-memory');
});
