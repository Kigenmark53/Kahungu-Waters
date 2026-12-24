'use strict';
// Integration tests for the monthly finance import (JSON rows) and the finance overview. Runs against the in-memory PGlite database, so the SQL is
// executed for real.
process.env.NODE_ENV = 'test';
process.env.PGLITE_MEMORY = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_kahungu_2026';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const XLSX = require('xlsx');

const { createApp } = require('../src/app');
const db = require('../src/config/db');
const { createTestAccounts } = require('./fixtures');

let server, baseUrl;
const tokens = {};

async function req(path, { method = 'GET', token = null, body = null } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload = body;
    if (body && !(body instanceof FormData) && typeof body === 'object') {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${path}`, { method, headers, body: payload });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, contentType: ct };
}

test.before(async () => {
    await db.initDb();
    await createTestAccounts();
    server = http.createServer(createApp());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    for (const [key, username, password] of [
        ['superadmin', 'superadmin', 'SuperAdmin@2026!'],
        ['admin', 'admin', 'Admin@2026!'],
        ['user', 'viewer', 'Viewer@2026!'],
    ]) {
        const res = await req('/api/auth/login', { method: 'POST', body: { username, password } });
        assert.equal(res.status, 200, `login ${username}`);
        tokens[key] = res.data.token;
    }
});

test.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.closeDb();
});

test('RBAC: viewer cannot import, anonymous is rejected, viewer can read overview', async () => {
    const rows = [{ year: 2026, month_num: 1, month_name: 'January', direct_sales: 1, new_connections: 0, meter_payment: 1 }];
    const v = await req('/api/finance/monthly-import', { method: 'POST', token: tokens.user, body: { rows } });
    assert.equal(v.status, 403);
    const anon = await req('/api/finance/monthly-import', { method: 'POST', body: { rows } });
    assert.equal(anon.status, 401);
    const ov = await req('/api/finance/overview', { token: tokens.user });
    assert.equal(ov.status, 200);
});

test('Monthly import rejects an empty body and bad month numbers', async () => {
    const empty = await req('/api/finance/monthly-import', { method: 'POST', token: tokens.admin, body: { rows: [] } });
    assert.equal(empty.status, 400);
    assert.equal(empty.data.error, 'No valid financial rows provided.');
    const bad = await req('/api/finance/monthly-import', { method: 'POST', token: tokens.admin, body: { rows: [{ year: 2026, month_num: 13, meter_payment: 5 }] } });
    assert.equal(bad.status, 400);
});

test('Monthly import writes months, blanks count as zero, rows with no numbers are skipped', async () => {
    const rows = [
        { year: 2026, month_num: 1, month_name: 'January', direct_sales: 1000, new_connections: 500, meter_payment: 20000 },
        { year: 2026, month_num: 2, month_name: 'February', direct_sales: '2,000', new_connections: '', meter_payment: 30000 },
        { year: 2026, month_num: 3, month_name: 'March', direct_sales: '', new_connections: '', meter_payment: '' },
    ];
    const res = await req('/api/finance/monthly-import', { method: 'POST', token: tokens.admin, body: { rows } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.importedCount, 2, 'the all-blank March row is skipped');
    assert.ok(res.data.batchId);
});

test('Overview: KPIs, quarter rollups and monthly rows follow the ledger; new connections are not revenue', async () => {
    const res = await req('/api/finance/overview?year=2026', { token: tokens.user });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.years, [2026]);
    assert.equal(res.data.kpis.direct_sales_total, 3000);
    assert.equal(res.data.kpis.meter_payment_total, 50000);
    assert.equal(res.data.kpis.new_connections_total, 500);
    assert.equal(res.data.kpis.grand_total, 53000, 'revenue = direct sales + meter payments');
    assert.equal(res.data.quarterly.length, 1);
    assert.equal(res.data.quarterly[0].quarter, 1);
    assert.equal(res.data.monthly.length, 2);
    assert.equal(res.data.monthly[0].total_revenue, 21000);
});

test('Monthly re-import overwrites the same month instead of duplicating it', async () => {
    const rows = [{ year: 2026, month_num: 2, month_name: 'February', direct_sales: 2000, new_connections: 0, meter_payment: 45000 }];
    const res = await req('/api/finance/monthly-import', { method: 'POST', token: tokens.admin, body: { rows } });
    assert.equal(res.status, 200);
    assert.equal(res.data.updated, 2, 'direct sales and meter payment for February were updated');
    const ov = await req('/api/finance/overview?year=2026', { token: tokens.user });
    assert.equal(ov.data.kpis.meter_payment_total, 65000);
    assert.equal(ov.data.monthly.length, 2);
});

test('Overview rejects a malformed year and accepts all', async () => {
    const bad = await req('/api/finance/overview?year=20x6', { token: tokens.user });
    assert.equal(bad.status, 400);
    const all = await req('/api/finance/overview?year=all', { token: tokens.user });
    assert.equal(all.status, 200);
    assert.equal(all.data.year, 'all');
});
