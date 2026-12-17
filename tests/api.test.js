const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const XLSX = require('xlsx');

process.env.NODE_ENV = 'test';
process.env.PGLITE_MEMORY = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_kahungu_2026';

const { createApp } = require('../src/app');
const db = require('../src/config/db');
const { createTestAccounts } = require('./fixtures');

let server;
let baseUrl;
let tokens = {};

async function req(path, { method = 'GET', token = null, body = null, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (token) reqHeaders['Authorization'] = `Bearer ${token}`;
    let payload = body;
    if (body && !(body instanceof FormData) && typeof body === 'object') {
        reqHeaders['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
    }

    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: reqHeaders,
        body: payload
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, data };
}

test.before(async () => {
    await db.initDb();
    await createTestAccounts();
    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Sign in all 3 seeded RBAC accounts
    for (const [key, username, password] of [
        ['superadmin', 'superadmin', 'SuperAdmin@2026!'],
        ['admin', 'admin', 'Admin@2026!'],
        ['user', 'viewer', 'Viewer@2026!']
    ]) {
        const res = await req('/api/auth/login', {
            method: 'POST',
            body: { username, password }
        });
        assert.equal(res.status, 200, `Expected login success for ${username}`);
        tokens[key] = res.data.token;
    }
});

test.after(async () => {
    if (server) {
        await new Promise((resolve) => server.close(resolve));
    }
    await db.closeDb();
});

test('Health check responds with ok and DB mode', async () => {
    const res = await req('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'ok');
    assert.equal(res.data.dbMode, 'pglite-memory');
});

test('Public registration blocks privilege escalation to admin or super_admin', async () => {
    const blocked = await req('/api/auth/register', {
        method: 'POST',
        body: { username: 'hacker', password: 'password123', role: 'super_admin' }
    });
    assert.equal(blocked.status, 403);

    const allowed = await req('/api/auth/register', {
        method: 'POST',
        body: { username: 'new_viewer', password: 'password123', fullName: 'New Viewer' }
    });
    assert.equal(allowed.status, 201);
    assert.equal(allowed.data.user.role, 'user');
});

test('RBAC: View-only User can GET data but is blocked (403) from mutations & logs', async () => {
    assert.equal((await req('/api/customers', { token: tokens.user })).status, 200);
    assert.equal((await req('/api/meters', { token: tokens.user })).status, 200);
    assert.equal((await req('/api/invoices', { token: tokens.user })).status, 200);
    assert.equal((await req('/api/finance/transactions', { token: tokens.user })).status, 200);
    assert.equal((await req('/api/finance/analytics', { token: tokens.user })).status, 200);

    // Blocked from adding/editing/deleting/logs/users
    assert.equal((await req('/api/customers', { method: 'POST', token: tokens.user, body: { fullName: 'X', phone: '123' } })).status, 403);
    assert.equal((await req('/api/finance/transactions', { method: 'POST', token: tokens.user, body: { type: 'income', category: 'Test', description: 'Test', amount: 100 } })).status, 403);
    assert.equal((await req('/api/logs', { token: tokens.user })).status, 403);
    assert.equal((await req('/api/users', { token: tokens.user })).status, 403);
});

test('RBAC: Admin can Add and Edit, but CANNOT Delete, Manipulate, or View System Logs', async () => {
    // Admin CAN add & edit customer
    const createdCust = await req('/api/customers', {
        method: 'POST',
        token: tokens.admin,
        body: { fullName: 'Samuel Njoroge', phone: '+254700112233', location: 'Zone C' }
    });
    assert.equal(createdCust.status, 201);
    const custId = createdCust.data.customer_id;

    const editedCust = await req(`/api/customers/${custId}`, {
        method: 'PUT',
        token: tokens.admin,
        body: { fullName: 'Samuel Njoroge Updated', phone: '+254700112233' }
    });
    assert.equal(editedCust.status, 200);
    assert.equal(editedCust.data.full_name, 'Samuel Njoroge Updated');

    // Admin CANNOT delete customer (403)
    const delBlocked = await req(`/api/customers/${custId}`, { method: 'DELETE', token: tokens.admin });
    assert.equal(delBlocked.status, 403);

    // Admin CANNOT view system logs or manage users (403)
    assert.equal((await req('/api/logs', { token: tokens.admin })).status, 403);
    assert.equal((await req('/api/users', { token: tokens.admin })).status, 403);

    // Admin CAN add meter, CANNOT directly override meter baseline reading
    const createdMeter = await req('/api/meters', {
        method: 'POST',
        token: tokens.admin,
        body: { meterNumber: 'KHG-TEST-900', customerId: custId, lastReadingValue: 100 }
    });
    assert.equal(createdMeter.status, 201);
    const meterId = createdMeter.data.meter_id;

    const baselineOverrideBlocked = await req(`/api/meters/${meterId}`, {
        method: 'PUT',
        token: tokens.admin,
        body: { meterNumber: 'KHG-TEST-900', customerId: custId, lastReadingValue: 999 }
    });
    assert.equal(baselineOverrideBlocked.status, 403);

    // Super Admin CAN override baseline and delete
    const superOverride = await req(`/api/meters/${meterId}`, {
        method: 'PUT',
        token: tokens.superadmin,
        body: { meterNumber: 'KHG-TEST-900', customerId: custId, lastReadingValue: 150 }
    });
    assert.equal(superOverride.status, 200);
    assert.equal(parseFloat(superOverride.data.last_reading_value), 150);

    // Cleanup via Super Admin
    assert.equal((await req(`/api/customers/${custId}`, { method: 'DELETE', token: tokens.superadmin })).status, 200);
});

test('Water billing calculates tiered KES tariff, detects leaks, and syncs payments to Financial Ledger', async () => {
    const cust = await req('/api/customers', {
        method: 'POST',
        token: tokens.admin,
        body: { fullName: 'Billing Test Client', phone: '+254799000111' }
    });
    const mtr = await req('/api/meters', {
        method: 'POST',
        token: tokens.admin,
        body: { meterNumber: 'KHG-BILL-01', customerId: cust.data.customer_id, lastReadingValue: 100 }
    });

    // 10 units: 200 + 10*45 = 650 KES
    const inv1 = await req('/api/meter-reading', {
        method: 'POST',
        token: tokens.admin,
        body: { customerId: cust.data.customer_id, meterId: mtr.data.meter_id, currentReading: 110 }
    });
    assert.equal(inv1.status, 201);
    assert.equal(inv1.data.data.totalDueKES, 650);

    // Admin pays invoice -> auto creates financial_transactions income row
    const pay = await req('/api/pay-invoice', {
        method: 'POST',
        token: tokens.admin,
        body: { invoiceId: inv1.data.data.invoiceId, transactionRef: 'MPESA-TEST-001', amountPaid: 650 }
    });
    assert.equal(pay.status, 200);

    // Verify synced financial transaction exists
    const fin = await req('/api/finance/transactions?search=MPESA-TEST-001', { token: tokens.user });
    assert.equal(fin.status, 200);
    assert.equal(fin.data.length, 1);
    assert.equal(parseFloat(fin.data[0].amount), 650);

    // Admin cannot override invoice status (Super Admin only)
    assert.equal((await req(`/api/invoices/${inv1.data.data.invoiceId}/status`, {
        method: 'PATCH',
        token: tokens.admin,
        body: { status: 'Voided' }
    })).status, 403);

    // Super Admin can override invoice status
    assert.equal((await req(`/api/invoices/${inv1.data.data.invoiceId}/status`, {
        method: 'PATCH',
        token: tokens.superadmin,
        body: { status: 'Voided', reason: 'Test void' }
    })).status, 200);
});

test('Financial Management Spreadsheet Import (.xlsx) previews, imports, updates graphs, and Super Admin can rollback', async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([
        { Date: '2026-11-10', Type: 'Income', Category: 'Water Billing', Description: 'Excel Batch Income 1', Amount: '45,000', Reference: 'XLS-01', 'Payment Method': 'M-Pesa' },
        { Date: '2026-11-11', Type: 'Expense', Category: 'Maintenance & Repairs', Description: 'Excel Batch Pipe Fix', Amount: 12000, Reference: 'XLS-02', 'Payment Method': 'Cash' }
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const xlsxBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const previewForm = new FormData();
    previewForm.append('file', new Blob([xlsxBuffer]), 'november_ledger.xlsx');
    const previewRes = await req('/api/finance/import/preview', {
        method: 'POST',
        token: tokens.admin,
        body: previewForm
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.validCount, 2);
    assert.equal(previewRes.data.totalIncome, 45000);
    assert.equal(previewRes.data.totalExpense, 12000);

    // Commit import as Admin
    const commitForm = new FormData();
    commitForm.append('file', new Blob([xlsxBuffer]), 'november_ledger.xlsx');
    const commitRes = await req('/api/finance/import', {
        method: 'POST',
        token: tokens.admin,
        body: commitForm
    });
    assert.equal(commitRes.status, 201);
    assert.equal(commitRes.data.importedCount, 2);
    const batchId = commitRes.data.batch.batch_id;

    // Admin CANNOT rollback batch (403)
    const adminRollback = await req(`/api/finance/imports/${batchId}`, {
        method: 'DELETE',
        token: tokens.admin
    });
    assert.equal(adminRollback.status, 403);

    // Super Admin CAN rollback batch
    const superRollback = await req(`/api/finance/imports/${batchId}`, {
        method: 'DELETE',
        token: tokens.superadmin
    });
    assert.equal(superRollback.status, 200);
});

test('Finance starts without demo data: analytics only reflect entries made in this run', async () => {
    const analytics = await req('/api/finance/analytics?year=all', { token: tokens.user });
    assert.equal(analytics.status, 200);
    // The only income so far is the 650 KES billing payment recorded earlier in this run.
    assert.equal(analytics.data.kpis.totalIncome, 650);
    assert.ok(Array.isArray(analytics.data.annualSummary));
    assert.ok(!analytics.data.annualSummary.some((y) => y.year === 2023), 'no seeded 2023 rows');

    // Test Kahungu Monthly Matrix spreadsheet preview & import
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([
        { Month: 'Sep 2026', 'Direct Sales': 3500, 'New Connections': 8000, 'Meter Payment': 89000 },
        { Month: 'Oct 2026', 'Direct Sales': 4200, 'New Connections': 0, 'Meter Payment': 92000 }
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Monthly Matrix');
    const matrixBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const previewForm = new FormData();
    previewForm.append('file', new Blob([matrixBuf]), 'kahungu_sep_oct_2026.xlsx');
    const previewRes = await req('/api/finance/import/preview', {
        method: 'POST',
        token: tokens.admin,
        body: previewForm
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.detectedFormat, 'kahungu_monthly_matrix');
    assert.equal(previewRes.data.validCount, 5); // 3 streams for Sep + 2 non-zero streams for Oct
    // New Connections (8,000) are an expense, so they are not in income.
    assert.equal(previewRes.data.totalIncome, 188700);
    assert.equal(previewRes.data.totalExpense, 8000);

    // A manual entry for New Connections is stored as an expense even if sent as income.
    const manual = await req('/api/finance/transactions', {
        method: 'POST', token: tokens.admin,
        body: { type: 'income', category: 'New Connections', description: 'Connection fee test', amount: 1500, transactionDate: '2026-09-15' }
    });
    assert.equal(manual.status, 201);
    assert.equal(manual.data.type, 'expense');
});

test('Super Admin can inspect System Audit Logs including RBAC security events', async () => {
    const logsRes = await req('/api/logs?severity=SECURITY', { token: tokens.superadmin });
    assert.equal(logsRes.status, 200);
    assert.ok(logsRes.data.logs.length > 0, 'Expected security audit events to be recorded');
    assert.ok(logsRes.data.stats.total_events > 0);
});

test('Invoice PDF: admin and super admin can download; user and anonymous cannot', async () => {
    const cust = await req('/api/customers', {
        method: 'POST', token: tokens.admin,
        body: { fullName: 'PDF Test Client', phone: '+254700123456', location: 'Kahungu North' }
    });
    assert.equal(cust.status, 201);
    const mtr = await req('/api/meters', {
        method: 'POST', token: tokens.admin,
        body: { meterNumber: 'KHG-PDF-01', customerId: cust.data.customer_id, lastReadingValue: 200 }
    });
    const inv = await req('/api/meter-reading', {
        method: 'POST', token: tokens.admin,
        body: { customerId: cust.data.customer_id, meterId: mtr.data.meter_id, currentReading: 225 }
    });
    assert.equal(inv.status, 201);
    const invoiceId = inv.data.data.invoiceId;

    // Admin: PDF comes back as an attachment
    const adminPdf = await fetch(`${baseUrl}/api/invoices/${invoiceId}/pdf`, { headers: { Authorization: `Bearer ${tokens.admin}` } });
    assert.equal(adminPdf.status, 200);
    assert.equal(adminPdf.headers.get('content-type'), 'application/pdf');
    assert.match(adminPdf.headers.get('content-disposition'), new RegExp(`invoice-${invoiceId}\\.pdf`));
    const bytes = Buffer.from(await adminPdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(bytes.subarray(-6).toString('latin1').includes('%%EOF'));

    // Super admin: allowed
    const superRes = await fetch(`${baseUrl}/api/invoices/${invoiceId}/pdf`, { headers: { Authorization: `Bearer ${tokens.superadmin}` } });
    assert.equal(superRes.status, 200);

    // Read-only user and anonymous: blocked
    assert.equal((await req(`/api/invoices/${invoiceId}/pdf`, { token: tokens.user })).status, 403);
    assert.equal((await req(`/api/invoices/${invoiceId}/pdf`)).status, 401);

    // Unknown and invalid ids
    assert.equal((await req('/api/invoices/999999/pdf', { token: tokens.admin })).status, 404);
    assert.equal((await req('/api/invoices/abc/pdf', { token: tokens.admin })).status, 400);

    // Cleanup
    assert.equal((await req(`/api/customers/${cust.data.customer_id}`, { method: 'DELETE', token: tokens.superadmin })).status, 200);
});
