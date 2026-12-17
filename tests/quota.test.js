// Quota uses the workbook's pairing: a quarter's quota = average of that quarter in this year
// and the year before. Values are the Analysis sheet's quarter totals.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMonitor } = require('../lib/revenue');

const q = (y, quarter, d, n, m) => ({ period_year: y, quarter, direct_sales: d, new_connections: n, meter_payment: m, source: 'test' });
const quarterly = [
    q(2024, 1, 191212, 230200, 140500), // total 561,912
    q(2025, 1, 128368, 68700, 236200),  // total 433,268
    q(2026, 1, 24271, 63900, 252700),   // total 340,871
    q(2024, 4, 27144, 68800, 214600),   // total 310,544
    q(2025, 4, 14363, 50800, 216050),   // total 281,213
    q(2026, 4, 7849, 18240, 191280),    // total 217,369
    q(2026, 2, null, null, null),       // no amounts stored
];
const mon = buildMonitor([], quarterly, undefined, new Date('2026-11-24T00:00:00Z'));
const find = (y, quarter) => mon.quarters.find((r) => r.period_year === y && r.quarter === quarter);

test('quota matches the Average Quota block in the sheet', () => {
    assert.equal(find(2025, 1).quota, 497590);     // Q1(24/25)
    assert.equal(find(2026, 1).quota, 387069.5);   // Q1(25/26)
    assert.equal(find(2026, 4).quota, 249291);     // Q4(25/26)
    assert.equal(find(2025, 4).quota, 295878.5);   // Q4(24/25)
    assert.equal(find(2024, 1).quota, null);       // no earlier year to pair with
});

test('a quarter below its quota is flagged; no-data quarters are not shown as 0', () => {
    assert.equal(find(2026, 1).status, 'Under-collected'); // 340,871 < 0.9 x 387,069.5
    assert.equal(find(2025, 4).status, 'OK');              // 281,213 >= 0.9 x 295,878.5
    assert.equal(find(2026, 4).status, 'In progress');     // quarter not finished on 24 Nov 2026
});

test('no-data quarter shows No data and a null total', () => {
    const r = find(2026, 2);
    assert.equal(r.status, 'No data');
    assert.equal(r.total, null);
});
