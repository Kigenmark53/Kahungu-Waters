'use strict';
// Checks the browser-side Excel parser for the monthly import. The function is pulled out of
// public/app.js and run here on sample rows: year filled down, blank amounts as 0, rows with
// no numbers skipped, and a text amount flagged.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const start = src.indexOf('const MONTH_LOOKUP');
const end = src.indexOf('async function previewMonthlyFile');
const parseMonthlyRows = new Function(`${src.slice(start, end)}; return parseMonthlyRows;`)();

test('year is filled down, blanks count as 0, empty rows skipped', () => {
    const aoa = [
        ['Year', 'Month', 'Direct sales', 'New connections', 'Meter payment'],
        [2026, 'January', 1000, '500', '20,000'],
        [null, 'February', '2,000', null, 30000],
        [null, 'March', null, null, null],
        [null, 'April', 0, 0, 0],
        [2025, 'December', 'KES 3,500', 0, 12000],
    ];
    const { rows, warnings } = parseMonthlyRows(aoa);
    assert.deepEqual(rows.map((r) => [r.year, r.month_num]), [[2026, 1], [2026, 2], [2026, 4], [2025, 12]]);
    assert.equal(rows[0].meter_payment, 20000);
    assert.equal(rows[1].new_connections, 0);
    assert.equal(rows[3].direct_sales, 3500);
    assert.deepEqual(warnings, []);
});

test('a text amount and a row with no year are reported, not imported', () => {
    const aoa = [
        ['Year', 'Month', 'Direct sales', 'New connections', 'Meter payment'],
        [2026, 'May', 'n/a', 0, 10],
        [null, 'June', 1, 1, 1],
        [2026, 'Julyy', 1, 1, 1],
    ];
    const { rows, warnings } = parseMonthlyRows(aoa);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].month_num, 6);
    assert.ok(warnings.some((w) => /not a number/.test(w)));
    assert.ok(warnings.some((w) => /not a month name/.test(w)));
});

test('a sheet with no header is rejected', () => {
    assert.throws(() => parseMonthlyRows([['hello', 'world']]), /No header row/);
});
