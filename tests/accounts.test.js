'use strict';
// Sign-in sessions and user management: logout, super admin sign-out, add and remove users.
process.env.NODE_ENV = 'test';
process.env.PGLITE_MEMORY = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_kahungu_2026';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createApp } = require('../src/app');
const db = require('../src/config/db');
const { createTestAccounts } = require('./fixtures');

let server, baseUrl;

async function req(path, { method = 'GET', token = null, body = null } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload = null;
    if (body) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${path}`, { method, headers, body: payload });
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
}

async function login(username, password) {
    const res = await req('/api/auth/login', { method: 'POST', body: { username, password } });
    assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.data)}`);
    return res.data.token;
}

test.before(async () => {
    await db.initDb();
    await createTestAccounts();
    server = http.createServer(createApp());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.closeDb();
});

test('Logout ends the session on the server: the old token stops working', async () => {
    const token = await login('viewer', 'Viewer@2026!');
    assert.equal((await req('/api/auth/me', { token })).status, 200);

    const out = await req('/api/auth/logout', { method: 'POST', token });
    assert.equal(out.status, 200);

    const after = await req('/api/auth/me', { token });
    assert.equal(after.status, 401);
    assert.match(after.data.error, /signed out/i);

    // Signing in again issues a working token
    const fresh = await login('viewer', 'Viewer@2026!');
    assert.equal((await req('/api/auth/me', { token: fresh })).status, 200);
});

test('Super Admin can sign any other user out; admins and viewers cannot', async () => {
    const superToken = await login('superadmin', 'SuperAdmin@2026!');
    const viewerToken = await login('viewer', 'Viewer@2026!');
    const viewerId = (await req('/api/auth/me', { token: viewerToken })).data.user.userId;

    assert.equal((await req(`/api/users/${viewerId}/sign-out`, { method: 'POST', token: viewerToken })).status, 403);
    const adminToken = await login('admin', 'Admin@2026!');
    assert.equal((await req(`/api/users/${viewerId}/sign-out`, { method: 'POST', token: adminToken })).status, 403);

    const res = await req(`/api/users/${viewerId}/sign-out`, { method: 'POST', token: superToken });
    assert.equal(res.status, 200);
    assert.equal((await req('/api/customers', { token: viewerToken })).status, 401);

    // Unknown user id is a 404
    assert.equal((await req('/api/users/999999/sign-out', { method: 'POST', token: superToken })).status, 404);
});

test('Super Admin adds a user, the user can sign in, then the Super Admin removes them', async () => {
    const superToken = await login('superadmin', 'SuperAdmin@2026!');

    const created = await req('/api/users', {
        method: 'POST', token: superToken,
        body: { username: 'field_clerk', fullName: 'Field Clerk', password: 'Clerk@2026', role: 'admin' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.role, 'admin');

    const clerkToken = await login('field_clerk', 'Clerk@2026');
    assert.equal((await req('/api/auth/me', { token: clerkToken })).status, 200);

    const removed = await req(`/api/users/${created.data.user_id}`, { method: 'DELETE', token: superToken });
    assert.equal(removed.status, 200);

    // Their existing token is no longer accepted, and they cannot sign in
    assert.equal((await req('/api/auth/me', { token: clerkToken })).status, 401);
    const retry = await req('/api/auth/login', { method: 'POST', body: { username: 'field_clerk', password: 'Clerk@2026' } });
    assert.equal(retry.status, 401);
});

test('Only Super Admins manage users, and the last Super Admin cannot be removed', async () => {
    const adminToken = await login('admin', 'Admin@2026!');
    assert.equal((await req('/api/users', { token: adminToken })).status, 403);
    assert.equal((await req('/api/users', { method: 'POST', token: adminToken, body: { username: 'x', password: 'secret1' } })).status, 403);

    const superToken = await login('superadmin', 'SuperAdmin@2026!');
    const me = (await req('/api/auth/me', { token: superToken })).data.user;
    const self = await req(`/api/users/${me.userId}`, { method: 'DELETE', token: superToken });
    assert.equal(self.status, 400);
});

test('Duplicate usernames are rejected when adding a user', async () => {
    const superToken = await login('superadmin', 'SuperAdmin@2026!');
    const dup = await req('/api/users', { method: 'POST', token: superToken, body: { username: 'viewer', password: 'secret1' } });
    assert.equal(dup.status, 409);
});
