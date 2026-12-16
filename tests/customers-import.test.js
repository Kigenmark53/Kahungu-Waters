'use strict';
// Customer import from Excel / CSV: parsing rules and the API (roles, upsert, template).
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
const { parseCustomerSheet } = require('../lib/customers');

function sheetBuffer(rows, bookType = 'xlsx') {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Customers');
    return XLSX.write(wb, { type: 'buffer', bookType });
}

test('parser: header below a title, aliases, blank rows keep sheet row numbers', () => {
    const buf = sheetBuffer([
        ['KAHUNGU CUSTOMERS'], [],
        ['Account number', 'Customer name', 'Mobile', 'Area', 'Status'],
        ['KHG-2001', 'Jane Wanjiku', '0712 345 678', 'Kahungu Ridge', 'Active'],
        [null, null, null, null, null],
        [null, 'Peter Otieno', '0722000111', 'Lower Kahungu', null],
    ]);
    const p = parseCustomerSheet(XLSX, buf);
    assert.equal(p.header.row, 3);
    assert.deepEqual(p.rows.map((r) => [r.rowNumber, r.fullName, r.accountNumber]), [[4, 'Jane Wanjiku', 'KHG-2001'], [6, 'Peter Otieno', null]]);
    assert.equal(p.rows[0].location, 'Kahungu Ridge');
    assert.equal(p.rows[0].phone, '0712 345 678');
});

test('parser: rows missing a name or phone and duplicate accounts are reported, not imported', () => {
    const buf = sheetBuffer([
        ['Account number', 'Full name', 'Phone'],
        ['KHG-3001', 'A', '0700'],
        ['KHG-3001', 'B', '0701'],
        [null, null, '0702'],
        [null, 'C', ''],
    ]);
    const p = parseCustomerSheet(XLSX, buf);
    assert.deepEqual(p.rows.map((r) => r.fullName), ['A']);
    assert.equal(p.errors.length, 3);
    assert.match(p.errors[0].error, /also appears on row 2/);
    assert.match(p.errors[1].error, /Full name is missing/);
    assert.match(p.errors[2].error, /Phone is missing/);
});

test('parser: keeps the leading zero of a CSV phone number', () => {
    const p = parseCustomerSheet(XLSX, Buffer.from('Name,Phone\nAmina,0711222333\n'));
    assert.equal(p.rows[0].phone, '0711222333');
});

test('parser: a file without name and phone columns is rejected with a warning', () => {
    const p = parseCustomerSheet(XLSX, sheetBuffer([['Foo', 'Bar'], ['1', '2']]));
    assert.equal(p.rows.length, 0);
    assert.match(p.warnings[0], /No header row found/);
});

// ---- API ----------------------------------------------------------------
let server, baseUrl;
const tokens = {};

async function login(username, password) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
    });
    assert.equal(res.status, 200, `login ${username}`);
    return (await res.json()).token;
}

async function upload(token, buffer, filename) {
    const form = new FormData();
    form.append('file', new Blob([buffer]), filename);
    const res = await fetch(`${baseUrl}/api/customers/import`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
}

test.before(async () => {
    await db.initDb();
    await createTestAccounts();
    server = http.createServer(createApp());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    tokens.admin = await login('admin', 'Admin@2026!');
    tokens.viewer = await login('viewer', 'Viewer@2026!');
});

test.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.closeDb();
});

test('viewers cannot import customers or download the template', async () => {
    const buf = sheetBuffer([['Full name', 'Phone'], ['Nobody', '0700']]);
    assert.equal((await upload(tokens.viewer, buf, 'c.xlsx')).status, 403);
    const tpl = await fetch(`${baseUrl}/api/customers/import/template`, { headers: { Authorization: `Bearer ${tokens.viewer}` } });
    assert.equal(tpl.status, 403);
});

test('template downloads as Excel and CSV with the expected headers', async () => {
    const xlsx = await fetch(`${baseUrl}/api/customers/import/template`, { headers: { Authorization: `Bearer ${tokens.admin}` } });
    assert.equal(xlsx.status, 200);
    assert.match(xlsx.headers.get('content-type'), /spreadsheetml/);
    const wb = XLSX.read(Buffer.from(await xlsx.arrayBuffer()), { type: 'buffer' });
    assert.deepEqual(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })[0], ['Account number', 'Full name', 'Phone', 'Location', 'Status']);

    const csv = await fetch(`${baseUrl}/api/customers/import/template?format=csv`, { headers: { Authorization: `Bearer ${tokens.admin}` } });
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.equal((await csv.text()).trim(), 'Account number,Full name,Phone,Location,Status');
});

test('admin imports a sheet: new customers added, bad rows skipped and listed', async () => {
    const buf = sheetBuffer([
        ['Account number', 'Full name', 'Phone', 'Location', 'Status'],
        ['KHG-5001', 'Jane Wanjiku', '0712345678', 'Kahungu Ridge', 'Active'],
        ['KHG-5002', 'Peter Otieno', '0722000111', 'Lower Kahungu', ''],
        ['KHG-5003', 'No Phone', '', 'Ridge', ''],
    ]);
    const res = await upload(tokens.admin, buf, 'customers.xlsx');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.inserted, 2);
    assert.equal(res.data.updated, 0);
    assert.equal(res.data.skipped, 1);
    assert.match(res.data.errors[0].error, /Phone is missing/);

    const list = await fetch(`${baseUrl}/api/customers?search=KHG-5`, { headers: { Authorization: `Bearer ${tokens.admin}` } });
    const rows = await list.json();
    assert.deepEqual(rows.map((r) => r.account_number).sort(), ['KHG-5001', 'KHG-5002']);
    assert.equal(rows.find((r) => r.account_number === 'KHG-5002').status, 'Active');
});

test('re-importing the updated sheet updates existing customers instead of duplicating them', async () => {
    const buf = sheetBuffer([
        ['Account number', 'Full name', 'Phone', 'Location', 'Status'],
        ['KHG-5001', 'Jane Wanjiku Mwangi', '0712345678', 'Kahungu Heights', 'Active'],
        ['KHG-5004', 'New Subscriber', '0733444555', '', ''],
    ]);
    const res = await upload(tokens.admin, buf, 'customers-update.xlsx');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.inserted, 1);
    assert.equal(res.data.updated, 1);

    const rows = await (await fetch(`${baseUrl}/api/customers?search=KHG-500`, { headers: { Authorization: `Bearer ${tokens.admin}` } })).json();
    assert.equal(rows.length, 3);
    const jane = rows.find((r) => r.account_number === 'KHG-5001');
    assert.equal(jane.full_name, 'Jane Wanjiku Mwangi');
    assert.equal(jane.location, 'Kahungu Heights');
    const generated = rows.find((r) => r.account_number === 'KHG-5004');
    assert.match(generated.account_number, /^KHG-5004$/);
});

test('rows without an account number match on name and phone, and get a generated account', async () => {
    const buf = sheetBuffer([
        ['Full name', 'Phone', 'Location'],
        ['Amina Hassan', '0744000111', 'Mtwapa'],
        ['Amina Hassan', '0744000111', 'Mtwapa Road'],
    ]);
    const res = await upload(tokens.admin, buf, 'no-accounts.csv');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.inserted, 1);
    assert.equal(res.data.updated, 1);
    const rows = await (await fetch(`${baseUrl}/api/customers?search=Amina`, { headers: { Authorization: `Bearer ${tokens.admin}` } })).json();
    assert.equal(rows.length, 1);
    assert.match(rows[0].account_number, /^KHG-\d{4}$/);
    assert.equal(rows[0].location, 'Mtwapa Road');
});

test('a file with no valid customer rows is refused with the row errors', async () => {
    const buf = sheetBuffer([['Full name', 'Phone'], ['Only a name', ''], ['', '0700']]);
    const res = await upload(tokens.admin, buf, 'bad.xlsx');
    assert.equal(res.status, 400);
    assert.equal(res.data.errors.length, 2);
});

test('a file without the customer columns is refused', async () => {
    const res = await upload(tokens.admin, sheetBuffer([['Month', 'Meter payment'], ['January', 100]]), 'wrong.xlsx');
    assert.equal(res.status, 400);
    assert.match(res.data.error, /No header row found/);
});
