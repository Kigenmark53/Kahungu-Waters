'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const XLSX = require('xlsx');
const R = require('../lib/revenue');
const { classifyMeter, summarize } = require('../lib/reconciliation');

// Workbook replicating the screenshot layout: two side-by-side Month tables
// (C:E and G:H), quarter blocks in J:P, and a lowercase month + a year wrap.
function buildAnalysisWorkbook() {
  const grid = Array.from({ length: 30 }, () => Array(21).fill(null));
  const put = (r, c, v) => { grid[r - 1][c - 1] = v; };
  // Monthly table 1 (C=3 .. E=5)
  put(5, 3, 'Month'); put(5, 4, 'Direct sales'); put(5, 5, 'New connections');
  const months = ['January', 'february', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February'];
  months.forEach((m, i) => {
    put(6 + i, 3, m);
    put(6 + i, 4, 1000 + i);
    put(6 + i, 5, i === 4 ? null : 200 + i); // blank cell stays null
  });
  // Monthly table 2 (G=7 .. H=8) with an extra Column1 header
  put(5, 7, 'Month'); put(5, 8, 'Meter payment'); put(5, 9, 'Column1');
  months.forEach((m, i) => { put(6 + i, 7, m); put(6 + i, 8, 50000 + i * 100); });
  // Quarterly blocks: header row 3 with Q labels in K..M, labels in J
  put(3, 11, 'Q1 2024'); put(3, 12, 'Q1 2025'); put(3, 13, 'Q2 2024');
  put(4, 10, 'Direct sales'); put(4, 11, 191212); put(4, 12, 128368); put(4, 13, 20137);
  put(5, 10, 'New connections'); put(5, 11, 230200); put(5, 12, 68700); put(5, 13, 98060);
  put(6, 10, 'Meter Payment'); put(6, 11, 140500); put(6, 12, 236200); put(6, 13, 157170);
  put(7, 10, 'Total'); put(7, 11, 561912);
  // Average quota block (must NOT be mistaken for a quarter header)
  put(2, 18, 'Q1(24/25)'); put(3, 18, 497590);
  // Second quarter block lower down
  put(9, 11, 'Q4 2024'); put(9, 12, 'Q4 2025');
  put(10, 10, 'Direct sales'); put(10, 11, 27144); put(10, 12, 14363);
  put(11, 10, 'New Connections'); put(11, 11, 68800); put(11, 12, 50800);
  put(12, 10, 'Meter Payment'); put(12, 11, 214600); put(12, 12, 216050);
  const ws = XLSX.utils.aoa_to_sheet(grid);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Analysis');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

test('parseAmount handles commas, dashes and blanks', () => {
  assert.equal(R.parseAmount('4,718'), 4718);
  assert.equal(R.parseAmount('KES 1,000.50'), 1000.5);
  assert.equal(R.parseAmount('—'), null);
  assert.equal(R.parseAmount(''), null);
  assert.equal(R.parseAmount(42), 42);
});

test('parseMonthCell understands names, years and Excel dates', () => {
  assert.deepEqual(R.parseMonthCell('february'), { month: 2, year: null });
  assert.deepEqual(R.parseMonthCell('Sep 2026'), { month: 9, year: 2026 });
  assert.deepEqual(R.parseMonthCell(new Date(2025, 2, 1)), { month: 3, year: 2025 });
  assert.equal(R.parseMonthCell('Total'), null);
  assert.equal(R.parseMonthCell('Month'), null);
});

test('workbook: detects side-by-side monthly tables, year wrap and quarter blocks', () => {
  const p = R.parseWorkbook(XLSX, buildAnalysisWorkbook(), { startYear: 2024 });
  assert.equal(p.stats.monthlyTables, 2);
  assert.equal(p.stats.quarterlyBlocks, 2);
  // 14 month rows, Jan 2024 .. Feb 2025
  assert.equal(p.monthly.length, 14);
  const jan25 = p.monthly.find((m) => m.period_year === 2025 && m.period_month === 1);
  assert.ok(jan25, 'January wraps to 2025');
  assert.equal(jan25.direct_sales, 1012);
  assert.equal(jan25.meter_payment, 50000 + 12 * 100);
  const may24 = p.monthly.find((m) => m.period_year === 2024 && m.period_month === 5);
  assert.equal(may24.new_connections, null, 'blank cell stays null');
  assert.equal(p.monthly.find((m) => m.period_year === 2024 && m.period_month === 11).new_connections, 210);
  assert.equal(p.monthly.find((m) => m.period_year === 2024 && m.period_month === 2).direct_sales, 1001);
  // quarters
  const q1_24 = p.quarterly.find((q) => q.period_year === 2024 && q.quarter === 1);
  assert.deepEqual([q1_24.direct_sales, q1_24.new_connections, q1_24.meter_payment], [191212, 230200, 140500]);
  const q4_25 = p.quarterly.find((q) => q.period_year === 2025 && q.quarter === 4);
  assert.equal(q4_25.meter_payment, 216050);
  assert.equal(p.quarterly.length, 5); // Q1'24, Q1'25, Q2'24, Q4'24, Q4'25
});

test('workbook: undated months start at January 2023 by default, with a warning', () => {
  const p = R.parseWorkbook(XLSX, buildAnalysisWorkbook());
  assert.equal(p.stats.baseYear, 2023);
  assert.equal(p.stats.baseYearAuto, true);
  assert.ok(p.warnings.some((w) => /start at January 2023/.test(w)));
});

test('workbook: four stacked 12-month blocks map to 2023, 2024, 2025 and 2026', () => {
  const grid = Array.from({ length: 52 }, () => Array(3).fill(null));
  grid[0] = ['Month', 'Direct sales', 'Meter payment'];
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  for (let i = 0; i < 48; i++) {
    grid[1 + i] = [names[i % 12], 1000 + i, 2000 + i];
  }
  const ws = XLSX.utils.aoa_to_sheet(grid);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Analysis');
  const p = R.parseWorkbook(XLSX, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  const years = [...new Set(p.monthly.map((m) => m.period_year))];
  assert.deepEqual(years, [2023, 2024, 2025, 2026]);
  assert.equal(p.monthly.length, 48);
  // first 12 rows are 2023: January 2023 = 2000 meter payment, December 2026 = 2047
  assert.equal(p.monthly.find((m) => m.period_year === 2023 && m.period_month === 1).meter_payment, 2000);
  assert.equal(p.monthly.find((m) => m.period_year === 2026 && m.period_month === 12).meter_payment, 2047);
});

test('workbook: a dated Month cell overrides the sequence year', () => {
  const ws = XLSX.utils.aoa_to_sheet([
    ['Month', 'Meter payment'],
    ['July 2026', 101810],
    ['August 2026', 101685],
  ]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'S');
  const p = R.parseWorkbook(XLSX, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  assert.deepEqual(p.monthly.map((m) => [m.period_year, m.period_month, m.meter_payment]), [[2026, 7, 101810], [2026, 8, 101685]]);
});

test('PDF report text: monthly rows, quarterly rows and skipped pending row', () => {
  const text = [
    '1. Updated Monthly Revenue Records (2026)',
    'Month Direct Sales New Connections Meter Payment Notes / Record Status',
    'July 2026 4,718 2,400 101,810 Q3 — Prior recorded entry',
    'October 2026 7,000 16,840 86,400 ADDED (ROW 51)',
    'December 2026 — — — Pending Q4 entry (Row 53)',
    '2. Quarterly Revenue Summary & Year-over-Year Comparison (2025 vs. 2026)',
    'Q1 2025 Q2 2025 Q3 2025 Q4 2025 Q1 2026 Q2 2026 Q3 2026 Q4 2026 (Oct–Nov)',
    'Direct Sales 11,763 12,670 12,354 13,205 12,869 13,270 13,842 7,849',
    'New Connections 5,100 7,200 6,600 6,900 6,300 7,200 5,300 18,240',
    'Meter Payment 277,420 289,310 284,760 294,150 290,850 298,420 295,020 191,280',
    'Quarterly Total 294,283 309,180 303,714 314,255 310,019 318,890 314,162 217,369',
    '3. Quarterly Average Quotas (2025 / 2026 Comparison Block)',
    'Average Quota (25/26) 302,151.0 314,035.0 308,938.0 265,812.0',
  ].join('\n');
  const p = R.parseReportText(text);
  assert.equal(p.monthly.length, 2);
  assert.deepEqual(p.monthly[1], { period_year: 2026, period_month: 10, direct_sales: 7000, new_connections: 16840, meter_payment: 86400 });
  assert.equal(p.quarterly.length, 8);
  const q42026 = p.quarterly[7];
  assert.deepEqual([q42026.period_year, q42026.quarter, q42026.direct_sales, q42026.meter_payment], [2026, 4, 7849, 191280]);
  assert.deepEqual(p.warnings, []);
});

test('PDF report: real Sales & Quarterly Summary reproduces the report quotas', async (t) => {
  const pdfPath = process.env.REVENUE_PDF_FIXTURE || '/tmp/arena-coding-uploads/Kahungu Water Project - Sales & Quarterly Summary.pdf';
  if (!fs.existsSync(pdfPath)) return t.skip('PDF fixture not available');
  const p = await R.parseReportPdf(fs.readFileSync(pdfPath));
  assert.equal(p.monthly.length, 5);
  assert.equal(p.quarterly.length, 8);
  const mon = R.buildMonitor(p.monthly, p.quarterly, undefined, new Date('2026-11-24T00:00:00Z'));
  // "Average Quota (25/26)" row of the report
  assert.deepEqual(mon.quotas.map((q) => q.average), [302151, 314035, 308938, 265812]);
  assert.equal(mon.quarters.find((q) => q.period_year === 2026 && q.quarter === 4).status, 'In progress');
});

test('monitor: flags months below threshold × average meter payment', () => {
  const monthly = [
    { period_year: 2026, period_month: 7, meter_payment: '101810' },
    { period_year: 2026, period_month: 8, meter_payment: '101685' },
    { period_year: 2026, period_month: 9, meter_payment: '91525' },
    { period_year: 2026, period_month: 10, meter_payment: '86400' },
    { period_year: 2026, period_month: 11, meter_payment: '104880' },
    { period_year: 2026, period_month: 12, meter_payment: null },
  ];
  const mon = R.buildMonitor(monthly, [], 0.9);
  assert.equal(mon.averageMeterPayment, 97260);
  assert.equal(mon.floor, 87534);
  assert.equal(mon.monthsRecorded, 5);
  assert.equal(mon.flaggedMonths, 1);
  assert.equal(mon.months.find((m) => m.period_month === 10).status, 'Under-collected');
  assert.equal(mon.months.find((m) => m.period_month === 12).status, 'No data');
  assert.equal(R.buildMonitor(monthly, [], 0.99).flaggedMonths, 2); // stricter threshold flags more
});

test('monitor: invalid threshold falls back to 0.9', () => {
  assert.equal(R.resolveThreshold('abc'), 0.9);
  assert.equal(R.resolveThreshold(-1), 0.9);
  assert.equal(R.resolveThreshold('0.85'), 0.85);
});

test('monitor: a completed quarter below quota is flagged, an open one is not', () => {
  const quarterly = [
    { period_year: 2025, quarter: 4, direct_sales: 0, new_connections: 0, meter_payment: 300000 },
    { period_year: 2026, quarter: 4, direct_sales: 0, new_connections: 0, meter_payment: 100000 },
  ];
  const past = R.buildMonitor([], quarterly, 0.9, new Date('2027-03-01T00:00:00Z'));
  assert.equal(past.quarters.find((q) => q.period_year === 2026).status, 'Under-collected');
  const open = R.buildMonitor([], quarterly, 0.9, new Date('2026-11-24T00:00:00Z'));
  assert.equal(open.quarters.find((q) => q.period_year === 2026).status, 'In progress');
});

test('reconciliation: missing, stale, mismatch and confirmed', () => {
  const now = new Date('2026-11-24T12:00:00Z');
  const meter = { last_reading_value: 175.5 };
  assert.equal(classifyMeter(meter, null, { now }).status, 'Missing photo');
  const old = { captured_at: '2026-09-01T10:00:00Z', gauge_reading: 175.5 };
  assert.equal(classifyMeter(meter, old, { now }).status, 'Stale photo');
  const mismatch = { captured_at: '2026-11-20T10:00:00Z', gauge_reading: '190.00' };
  const mm = classifyMeter(meter, mismatch, { now });
  assert.equal(mm.status, 'Mismatch');
  assert.equal(mm.difference, 14.5);
  const ok = { captured_at: '2026-11-20T10:00:00Z', gauge_reading: '175.80' };
  assert.equal(classifyMeter(meter, ok, { now }).status, 'Confirmed');
  const noGauge = { captured_at: '2026-11-20T10:00:00Z', gauge_reading: null };
  assert.equal(classifyMeter(meter, noGauge, { now }).status, 'Confirmed');
  assert.deepEqual(summarize([{ status: 'Confirmed' }, { status: 'Mismatch' }, { status: 'Missing photo' }]),
    { total: 3, confirmed: 1, mismatch: 1, stale: 0, missing: 1 });
});


test('calendar: each cell carries meter payment, new connections and direct sales', () => {
  const { buildCalendar } = require('../lib/revenue');
  const cal = buildCalendar(
    [{ period_year: 2024, period_month: 3, meter_payment: 63400, new_connections: 78000, direct_sales: 49717 }],
    60000, 54000,
  );
  const mar = cal.grid[2].cells.find((c) => c.period_year === 2024);
  assert.deepEqual([mar.meter_payment, mar.new_connections, mar.direct_sales, mar.status], [63400, 78000, 49717, 'OK']);
});

test('calendar: fixed Jan-Dec for 2023-2026, flags use the floor, extends for other years', () => {
  const { buildCalendar } = require('../lib/revenue');
  const cal = buildCalendar(
    [{ period_year: 2026, period_month: 7, meter_payment: 100000 }, { period_year: 2026, period_month: 10, meter_payment: 50000 }],
    90000, 81000,
  );
  assert.deepEqual(cal.years, [2023, 2024, 2025, 2026]);
  assert.equal(cal.grid.length, 12);
  const jul = cal.grid[6].cells.find((c) => c.period_year === 2026);
  assert.equal(jul.status, 'OK');
  assert.equal(jul.new_connections, null, 'streams not supplied stay null');
  const oct = cal.grid[9].cells.find((c) => c.period_year === 2026);
  assert.equal(oct.status, 'Under-collected');
  assert.equal(cal.grid[0].cells[0].status, 'No data');
  assert.deepEqual(buildCalendar([{ period_year: 2027, period_month: 1, meter_payment: 1 }], null, null).years, [2023, 2024, 2025, 2026, 2027]);
});
