'use strict';
// Integration tests for sales-analysis import, the collection monitor and gauge
// reconciliation. Runs against the in-memory PGlite database, so the SQL is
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

// Same figures as the "Sales & Quarterly Summary" PDF, laid out as a workbook:
// quarter blocks across the top, a dated Month table below.
function buildReportWorkbook(julMeterOverride = null) {
    const aoa = [];
    aoa.push(['', 'Q1 2025', 'Q2 2025', 'Q3 2025', 'Q4 2025', 'Q1 2026', 'Q2 2026', 'Q3 2026', 'Q4 2026 (Oct–Nov)']);
    aoa.push(['Direct sales', 11763, 12670, 12354, 13205, 12869, 13270, 13842, 7849]);
    aoa.push(['New connections', 5100, 7200, 6600, 6900, 6300, 7200, 5300, 18240]);
    aoa.push(['Meter payment', 277420, 289310, 284760, 294150, 290850, 298420, 295020, 191280]);
    aoa.push(['Total', 294283, 309180, 303714, 314255, 310019, 318890, 314162, 217369]);
    aoa.push([]);
    aoa.push(['Month', 'Direct sales', 'New connections', 'Meter payment']);
    aoa.push(['July 2026', 4718, 2400, julMeterOverride ?? 101810]);
    aoa.push(['August 2026', 4700, 2100, 101685]);
    aoa.push(['September 2026', 4424, 800, 91525]);
    aoa.push(['October 2026', 7000, 16840, 86400]);
    aoa.push(['November 2026', 849, 1400, 104880]);
    aoa.push(['December 2026', null, null, null]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Analysis');
    return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

function uploadForm(field, buffer, filename, mime) {
    const fd = new FormData();
    fd.append(field, new Blob([buffer], { type: mime }), filename);
    return fd;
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

test('RBAC: viewer can read the monitor but cannot import sales analysis', async () => {
    const monitor = await req('/api/revenue/monitor', { token: tokens.user });
    assert.equal(monitor.status, 200);
    const imp = await req('/api/revenue/import-analysis', {
        method: 'POST', token: tokens.user,
        body: uploadForm('file', buildReportWorkbook(), 'report.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    });
    assert.equal(imp.status, 403);
});

test('Monitor starts empty: no demo ledger, fixed Jan-Dec calendar for 2023-2026', async () => {
    const res = await req('/api/revenue/monitor', { token: tokens.user });
    assert.equal(res.status, 200);
    assert.equal(res.data.threshold, 0.9);
    assert.equal(res.data.monthsRecorded, 0, 'no months are seeded');
    assert.equal(res.data.averageMeterPayment, 0);
    assert.deepEqual(res.data.calendar.years, [2023, 2024, 2025, 2026]);
    assert.equal(res.data.calendar.grid.length, 12);
    assert.equal(res.data.calendar.grid[0].label, 'January');
    assert.equal(res.data.calendar.grid[11].label, 'December');
    assert.ok(res.data.calendar.grid.every((row) => row.cells.every((c) => c.status === 'No data')));
});

test('Admin import into an empty ledger adds months as Completed', async () => {
    const res = await req('/api/revenue/import-analysis', {
        method: 'POST', token: tokens.admin,
        body: uploadForm('file', buildReportWorkbook(), 'report.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.format, 'workbook');
    assert.equal(res.data.detected.quarterlyRows, 8);
    assert.equal(res.data.detected.monthlyRows, 6);
    assert.equal(res.data.detected.skippedReconciled, 0);

    const monthly = await req('/api/revenue/monthly', { token: tokens.user });
    const oct = monthly.data.find((m) => m.period_year === 2026 && m.period_month === 10);
    assert.equal(Number(oct.meter_payment), 86400);
    const monitor = await req('/api/revenue/monitor', { token: tokens.user });
    const octCell = monitor.data.calendar.grid[9].cells.find((c) => c.period_year === 2026);
    assert.equal(octCell.meter_payment, 86400);
    assert.equal(octCell.status, 'Under-collected');
    const jan23 = monitor.data.calendar.grid[0].cells[0];
    assert.equal(jan23.status, 'No data', 'months without an import stay blank');
});

test('Super admin import marks rows Reconciled; admins cannot overwrite them', async () => {
    const sup = await req('/api/revenue/import-analysis', {
        method: 'POST', token: tokens.superadmin,
        body: uploadForm('file', buildReportWorkbook(), 'report.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    });
    assert.equal(sup.status, 200, JSON.stringify(sup.data));
    assert.equal(sup.data.detected.skippedReconciled, 0);

    const adm = await req('/api/revenue/import-analysis', {
        method: 'POST', token: tokens.admin,
        body: uploadForm('file', buildReportWorkbook(999), 'report.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    });
    assert.equal(adm.status, 200, JSON.stringify(adm.data));
    assert.ok(adm.data.detected.skippedReconciled > 0);
    assert.ok(adm.data.warnings.some((w) => /reconciled/.test(w)));

    const monthly = await req('/api/revenue/monthly', { token: tokens.user });
    const jul = monthly.data.find((m) => m.period_year === 2026 && m.period_month === 7);
    assert.equal(Number(jul.meter_payment), 101810, 'admin must not overwrite reconciled July');
});

test('Super admin import overwrites reconciled rows with the updated figures', async () => {
    const changed = await req('/api/revenue/import-analysis', {
        method: 'POST', token: tokens.superadmin,
        body: uploadForm('file', buildReportWorkbook(999), 'report.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.data.detected.skippedReconciled, 0);
    let monthly = await req('/api/revenue/monthly', { token: tokens.user });
    assert.equal(Number(monthly.data.find((m) => m.period_year === 2026 && m.period_month === 7).meter_payment), 999);

    // Restore the report figures so the monitor tests below use the published numbers.
    const restore = await req('/api/revenue/import-analysis', {
        method: 'POST', token: tokens.superadmin,
        body: uploadForm('file', buildReportWorkbook(), 'report.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    });
    assert.equal(restore.status, 200);
    monthly = await req('/api/revenue/monthly', { token: tokens.user });
    const jul = monthly.data.find((m) => m.period_year === 2026 && m.period_month === 7);
    assert.equal(Number(jul.meter_payment), 101810);
    const sep = monthly.data.find((m) => m.period_year === 2026 && m.period_month === 9);
    assert.equal(Number(sep.new_connections), 800);
});

test('Monitor: October 2026 is flagged against the latest five months (avg 97,260)', async () => {
    const res = await req('/api/revenue/monitor?months=5', { token: tokens.user });
    assert.equal(res.status, 200);
    assert.equal(res.data.averageMeterPayment, 97260);
    assert.equal(res.data.floor, 87534);
    const oct = res.data.months.find((m) => m.period_month === 10 && m.period_year === 2026);
    assert.equal(oct.status, 'Under-collected');
    assert.equal(res.data.flaggedMonths, 1);
});

test('Quarterly quotas match the report: Q1 average (25/26) = 302,151', async () => {
    const res = await req('/api/revenue/monitor', { token: tokens.user });
    assert.deepEqual(res.data.quotas.map((q) => q.average), [302151, 314035, 308938, 265812]);
    const q4 = res.data.quarters.find((q) => q.period_year === 2026 && q.quarter === 4);
    assert.equal(q4.status, 'In progress');
});

test('Analysis import rejects a spreadsheet with no revenue tables', async () => {
    const ws = XLSX.utils.aoa_to_sheet([['a', 'b'], [1, 2]]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'S');
    const buf = Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    const res = await req('/api/revenue/import-analysis', {
        method: 'POST', token: tokens.superadmin,
        body: uploadForm('file', buf, 'plain.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    });
    assert.equal(res.status, 400);
});

// A tiny valid PNG (1x1) — enough for the storage and retrieval checks.
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

test('Gauge photos: upload, reconcile, view, and role limits', async () => {
    const cust = await req('/api/customers', { method: 'POST', token: tokens.admin, body: { fullName: 'Test Client', phone: '+254700000001', location: 'Zone T' } });
    assert.equal(cust.status, 201, JSON.stringify(cust.data));
    const mk = await req('/api/meters', { method: 'POST', token: tokens.admin, body: { meterNumber: 'KHG-MTR-001', customerId: cust.data.customer_id, lastReadingValue: 245.5 } });
    assert.equal(mk.status, 201, JSON.stringify(mk.data));
    const mk2 = await req('/api/meters', { method: 'POST', token: tokens.admin, body: { meterNumber: 'KHG-MTR-002', customerId: cust.data.customer_id, lastReadingValue: 410 } });
    assert.equal(mk2.status, 201, JSON.stringify(mk2.data));
    const meter = { meter_id: mk.data.meter_id };

    // Viewer cannot upload
    const denied = await req(`/api/meters/${meter.meter_id}/photos`, {
        method: 'POST', token: tokens.user, body: uploadForm('photo', PNG_1PX, 'gauge.png', 'image/png'),
    });
    assert.equal(denied.status, 403);

    // Wrong type rejected
    const wrongType = await req(`/api/meters/${meter.meter_id}/photos`, {
        method: 'POST', token: tokens.admin, body: uploadForm('photo', Buffer.from('hello'), 'x.txt', 'text/plain'),
    });
    assert.equal(wrongType.status, 415);

    // Admin uploads with a gauge reading that differs from the recorded one (245.50)
    const fd = uploadForm('photo', PNG_1PX, 'gauge.png', 'image/png');
    fd.append('gauge_reading', '260.00');
    fd.append('note', 'Gauge clear');
    const up = await req(`/api/meters/${meter.meter_id}/photos`, { method: 'POST', token: tokens.admin, body: fd });
    assert.equal(up.status, 201, JSON.stringify(up.data));
    const photoId = up.data.photoId;

    const recon = await req('/api/reconciliation', { token: tokens.user });
    assert.equal(recon.status, 200);
    const row = recon.data.items.find((r) => r.meterNumber === 'KHG-MTR-001');
    assert.equal(row.status, 'Mismatch');
    assert.equal(row.difference, 14.5);
    assert.equal(row.latestPhoto.photoId, photoId);
    assert.equal(row.photoCount, 1);
    assert.ok(row.customerName, 'meter is allocated to a client');

    // Other meters without photos are reported as missing
    const other = recon.data.items.find((r) => r.meterNumber === 'KHG-MTR-002');
    assert.equal(other.status, 'Missing photo');
    assert.ok(recon.data.summary.missing >= 1);

    // Viewer can list and fetch the image bytes
    const list = await req(`/api/meters/${meter.meter_id}/photos`, { token: tokens.user });
    assert.equal(list.status, 200);
    assert.equal(list.data.length, 1);
    assert.equal(Number(list.data[0].gauge_reading), 260);
    const img = await req(`/api/photos/${photoId}`, { token: tokens.user });
    assert.equal(img.status, 200);
    assert.match(img.contentType, /image\/png/);
    assert.ok(img.data.equals(PNG_1PX), 'stored bytes round-trip unchanged');

    // Admin cannot delete; super admin can
    const adminDel = await req(`/api/photos/${photoId}`, { method: 'DELETE', token: tokens.admin });
    assert.equal(adminDel.status, 403);
    const superDel = await req(`/api/photos/${photoId}`, { method: 'DELETE', token: tokens.superadmin });
    assert.equal(superDel.status, 200);
    const after = await req('/api/reconciliation', { token: tokens.user });
    assert.equal(after.data.items.find((r) => r.meterNumber === 'KHG-MTR-001').status, 'Missing photo');
});
