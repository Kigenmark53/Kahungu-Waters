'use strict';
// =============================================================================
// Revenue report parsing (Analysis workbook + Sales & Quarterly PDF) and the
// meter-payment under-collection monitor. Pure functions, no DB access.
// =============================================================================

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DEFAULT_THRESHOLD = 0.9;
// The monitor covers 2023-2026. The Analysis sheet's first 12 months are January 2023,
// and each later block of 12 months is the next year.
const FIRST_YEAR = 2023;

// Where each revenue stream is booked. New connections are an expense; the others are income.
const STREAM_TYPE = { 'Direct Sales': 'income', 'Meter Payments': 'income', 'New Connections': 'expense' };
const streamType = (category) => STREAM_TYPE[String(category || '').trim()] || 'income';
const LAST_YEAR = 2026;

// "4,718" -> 4718 | "KES 1,000" -> 1000 | "—" / "-" / "" -> null
function parseAmount(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/KES|Ksh/gi, '').replace(/,/g, '').replace(/\s+/g, '').trim();
  if (!s || /^[—–-]+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Accepts Date objects, "January 2026", "february", "Sep 2026", "Sept".
function parseMonthCell(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return { month: v.getMonth() + 1, year: v.getFullYear() };
  const s = String(v ?? '').trim();
  const m = s.match(/^([A-Za-z]{3,9})\.?,?\s*(\d{4})?$/);
  if (!m) return null;
  const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
  if (!month) return null;
  return { month, year: m[2] ? parseInt(m[2], 10) : null };
}

// Column/row label -> canonical category
function classifyLabel(v) {
  const s = String(v ?? '').toLowerCase();
  if (!s.trim()) return null;
  if (/direct/.test(s)) return 'direct_sales';
  if (/new\s*conn/.test(s)) return 'new_connections';
  if (/meter|payment/.test(s)) return 'meter_payment';
  if (/total/.test(s)) return 'total';
  return null;
}

// "Q1 2024" or "Q4 2026 (Oct–Nov)" -> { quarter, year }
function parseQuarterLabel(v) {
  const m = String(v ?? '').trim().match(/^Q([1-4])\s*(\d{4})\b/i);
  return m ? { quarter: parseInt(m[1], 10), year: parseInt(m[2], 10) } : null;
}

const isMonthHeader = (v) => /^month$/i.test(String(v ?? '').trim());
const emptyMonth = (y, m) => ({ period_year: y, period_month: m, direct_sales: null, new_connections: null, meter_payment: null });
const emptyQuarter = (y, q) => ({ period_year: y, quarter: q, direct_sales: null, new_connections: null, meter_payment: null });
const sortByPeriod = (a, b) => (a.period_year - b.period_year) || (a.period_month || a.quarter) - (b.period_month || b.quarter);

// -----------------------------------------------------------------------------
// Excel workbook: finds every "Month | <categories>" table and every
// "Q# YYYY" quarter block, regardless of sheet name or column position.
// -----------------------------------------------------------------------------
function parseWorkbook(XLSX, buffer, opts = {}) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const sheets = wb.SheetNames.map((name) => ({
    name,
    rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null, raw: true, blankrows: true }),
  }));

  // Undated monthly tables start in January of startYear (default 2023, the first
  // year of the monitor). A December-to-January wrap moves to the next year.
  const yearAuto = !opts.startYear;
  const baseYear = opts.startYear || FIRST_YEAR;

  const monthly = new Map(), quarterly = new Map(), warnings = [];
  const stats = { sheets: sheets.length, monthlyTables: 0, quarterlyBlocks: 0, sheetsUsed: [] };

  for (const s of sheets) {
    const rows = s.rows; let used = false;

    // ---- Monthly tables
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r] || [];
      for (let c = 0; c < row.length; c++) {
        if (!isMonthHeader(row[c])) continue;
        let end = row.length;
        for (let c2 = c + 1; c2 < row.length; c2++) if (isMonthHeader(row[c2])) { end = c2; break; }
        const cols = {};
        for (let c2 = c + 1; c2 < end; c2++) {
          const k = classifyLabel(row[c2]);
          if (k && k !== 'total' && cols[k] === undefined) cols[k] = c2;
        }
        if (!Object.keys(cols).length) continue;
        stats.monthlyTables++; used = true;

        let year = baseYear, prevMonth = 0;
        for (let rr = r + 1; rr < rows.length; rr++) {
          const p = parseMonthCell((rows[rr] || [])[c]);
          if (!p) break; // blank / "Total" / end of table
          if (p.year) year = p.year;
          else if (prevMonth && p.month < prevMonth) year++; // Dec -> Jan wrap
          prevMonth = p.month;
          const key = `${year}-${p.month}`;
          if (!monthly.has(key)) monthly.set(key, emptyMonth(year, p.month));
          const rec = monthly.get(key);
          for (const [k, ci] of Object.entries(cols)) {
            const v = parseAmount(rows[rr][ci]);
            if (v !== null) rec[k] = v;
          }
        }
      }
    }

    // ---- Quarterly blocks (header row holds "Q1 2024", "Q2 2024", ...)
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r] || [];
      const qcols = [];
      for (let c = 0; c < row.length; c++) {
        const q = parseQuarterLabel(row[c]);
        if (q) qcols.push({ c, ...q });
      }
      if (!qcols.length) continue;
      const minC = qcols[0].c;
      stats.quarterlyBlocks++; used = true;

      for (let rr = r + 1; rr < rows.length; rr++) {
        const rrow = rows[rr] || [];
        let label = null;
        for (let j = minC - 1; j >= Math.max(0, minC - 3); j--) {
          if (String(rrow[j] ?? '').trim()) { label = String(rrow[j]); break; }
        }
        const k = classifyLabel(label);
        if (!k || k === 'total') break; // "Total" closes the block
        for (const q of qcols) {
          const key = `${q.year}-${q.quarter}`;
          if (!quarterly.has(key)) quarterly.set(key, emptyQuarter(q.year, q.quarter));
          const v = parseAmount(rrow[q.c]);
          if (v !== null) quarterly.get(key)[k] = v;
        }
      }
    }
    if (used) stats.sheetsUsed.push(s.name);
  }

  if (yearAuto && monthly.size) {
    warnings.push(`Undated months start at January ${baseYear} and move on one year at each December-to-January wrap. Pass startYear if that is wrong.`);
  }
  if (!monthly.size && !quarterly.size) warnings.push('No revenue tables detected in this workbook.');

  return {
    format: 'workbook',
    monthly: [...monthly.values()].sort(sortByPeriod),
    quarterly: [...quarterly.values()].sort(sortByPeriod),
    stats: { ...stats, baseYear, baseYearAuto: yearAuto },
    warnings,
  };
}

// -----------------------------------------------------------------------------
// "Sales & Quarterly Summary" PDF: section 1 = dated monthly rows,
// section 2 = quarterly rows under a "Q# YYYY" header line.
// -----------------------------------------------------------------------------
function parseReportText(text) {
  const monthly = [], quarterly = new Map(), warnings = [];

  const monthRe = /^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\s+(\S+)\s+(\S+)\s+(\S+)/gim;
  for (const m of text.matchAll(monthRe)) {
    const vals = [m[3], m[4], m[5]].map(parseAmount);
    if (vals.every((v) => v === null)) continue; // "December 2026 — — —" pending row
    monthly.push({
      period_year: parseInt(m[2], 10), period_month: MONTHS[m[1].slice(0, 3).toLowerCase()],
      direct_sales: vals[0], new_connections: vals[1], meter_payment: vals[2],
    });
  }

  const qStart = text.search(/Quarterly Revenue Summary/i);
  if (qStart >= 0) {
    const afterStart = text.slice(qStart);
    const catIdx = afterStart.search(/^Direct Sales\b/im);
    if (catIdx > 0) {
      const quarters = [...afterStart.slice(0, catIdx).matchAll(/Q([1-4])\s+(\d{4})/gi)]
        .map((x) => ({ quarter: parseInt(x[1], 10), year: parseInt(x[2], 10) }));
      const threeIdx = afterStart.search(/^\s*3\.\s*Quarterly/im);
      const section = afterStart.slice(0, threeIdx > catIdx ? threeIdx : afterStart.length);
      const seen = new Set();
      for (const m of section.matchAll(/^(Direct Sales|New Connections|Meter Payment)[ \t]+([\d,.\t —–-]+)$/gim)) {
        const k = classifyLabel(m[1]);
        if (seen.has(k)) continue;
        const toks = m[2].trim().split(/\s+/);
        if (toks.length !== quarters.length) { warnings.push(`${m[1]}: expected ${quarters.length} values, found ${toks.length}`); continue; }
        seen.add(k);
        toks.forEach((t, i) => {
          const q = quarters[i], key = `${q.year}-${q.quarter}`;
          if (!quarterly.has(key)) quarterly.set(key, emptyQuarter(q.year, q.quarter));
          quarterly.get(key)[k] = parseAmount(t);
        });
      }
    }
  }
  if (!monthly.length && !quarterly.size) warnings.push('No revenue rows detected in this PDF.');

  return {
    format: 'pdf',
    monthly: monthly.sort(sortByPeriod),
    quarterly: [...quarterly.values()].sort(sortByPeriod),
    stats: { monthlyRows: monthly.length, quarterlyRows: quarterly.size },
    warnings,
  };
}

// pdf.js items -> lines; wide horizontal gaps become spaces so table cells stay separate.
function renderPageText(pageData) {
  return pageData.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false }).then((tc) => {
    let out = '', lastY = null, lastEnd = null;
    for (const it of tc.items) {
      if (!it.str) continue;
      const x = it.transform[4], y = it.transform[5];
      if (lastY === null || Math.abs(y - lastY) > 2) { if (out) out += '\n'; }
      else if (lastEnd !== null && x - lastEnd > 2.5) out += ' ';
      out += it.str; lastY = y; lastEnd = x + (it.width || 0);
    }
    return out + '\n';
  });
}

async function parseReportPdf(buffer) {
  const pdf = require('pdf-parse/lib/pdf-parse.js');
  const data = await pdf(buffer, { pagerender: renderPageText });
  return parseReportText(data.text);
}

// -----------------------------------------------------------------------------
// Under-collection monitor
//  * average monthly meter payment across all recorded months
//  * a month is flagged when it falls below threshold × average
//  * quota per quarter-of-year = average of that quarter's totals across years
//    (same definition as the "Average Quota" block in the report)
//  * a quarter is flagged when its total is below threshold × quota,
//    unless the quarter is still in progress
// -----------------------------------------------------------------------------
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const round2 = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);
const round1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
const quarterTotal = (q) => (q.direct_sales || 0) + (q.new_connections || 0) + (q.meter_payment || 0);

function quarterEnd(year, quarter) {
  return new Date(Date.UTC(year, quarter * 3, 0, 23, 59, 59));
}

function resolveThreshold(t) {
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= 1.5 ? n : DEFAULT_THRESHOLD;
}

// Fixed calendar for the monitor: Jan-Dec for every year in the range (default
// 2023-2026). Only the years change; a month with no import shows as "No data".
// The range grows if a row falls outside it, so nothing is hidden.
function buildCalendar(monthlyRows, averageMeterPayment, floor, fromYear = FIRST_YEAR, toYear = LAST_YEAR) {
  const byKey = new Map();
  for (const m of monthlyRows) {
    byKey.set(`${m.period_year}-${m.period_month}`, m);
  }
  const dataYears = monthlyRows.map((m) => Number(m.period_year));
  const lastYear = Math.max(toYear, ...dataYears, fromYear);
  const firstYear = Math.min(fromYear, ...dataYears, fromYear);
  const years = [];
  for (let y = firstYear; y <= lastYear; y++) years.push(y);

  const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const grid = MONTH_LABELS.map((label, idx) => {
    const month = idx + 1;
    const cells = years.map((year) => {
      const row = byKey.get(`${year}-${month}`) || {};
      const amt = (v) => (v === null || v === undefined ? null : Number(v));
      const value = amt(row.meter_payment);
      const status = value === null ? 'No data'
        : averageMeterPayment === null || floor === null ? 'OK'
        : value < floor ? 'Under-collected' : 'OK';
      return {
        period_year: year, period_month: month,
        meter_payment: value,
        new_connections: amt(row.new_connections), // shown as expenses in the monitor
        direct_sales: amt(row.direct_sales),
        status,
      };
    });
    return { month, label, cells };
  });
  return { years, grid };
}

function buildMonitor(monthlyRows, quarterlyRows, threshold, today = new Date()) {
  const t = resolveThreshold(threshold);
  const monthly = monthlyRows.map((r) => ({ ...r, direct_sales: num(r.direct_sales), new_connections: num(r.new_connections), meter_payment: num(r.meter_payment) }))
    .sort(sortByPeriod);
  const quarterly = quarterlyRows.map((r) => ({ ...r, direct_sales: num(r.direct_sales), new_connections: num(r.new_connections), meter_payment: num(r.meter_payment) }))
    .sort(sortByPeriod);

  const payments = monthly.map((m) => m.meter_payment).filter((v) => v !== null);
  const avg = payments.length ? payments.reduce((a, b) => a + b, 0) / payments.length : 0;
  const floor = avg * t;

  const months = monthly.map((m) => {
    const v = m.meter_payment;
    return {
      period_year: m.period_year, period_month: m.period_month,
      direct_sales: m.direct_sales, new_connections: m.new_connections, meter_payment: v,
      status: v === null ? 'No data' : v < floor ? 'Under-collected' : 'OK',
      variancePct: v === null || !avg ? null : round1(((v - avg) / avg) * 100),
      gapToAverage: v === null ? null : round2(avg - v),
    };
  });

  // Quota as in the report's Average Quota block: a quarter's quota is the average of
  // that quarter's totals in this year and the year before (Q1 24/25 = avg(Q1 2024, Q1 2025)).
  const byKey = new Map(quarterly.map((r) => [`${r.period_year}-${r.quarter}`, r]));
  const hasAmounts = (r) => [r.direct_sales, r.new_connections, r.meter_payment].some((v) => v !== null);
  const pairQuota = (year, quarter) => {
    const prev = byKey.get(`${year - 1}-${quarter}`), cur = byKey.get(`${year}-${quarter}`);
    if (!prev || !cur || !hasAmounts(prev) || !hasAmounts(cur)) return null;
    return (quarterTotal(prev) + quarterTotal(cur)) / 2;
  };

  const quarters = quarterly.map((q) => {
    const total = quarterTotal(q), quota = pairQuota(q.period_year, q.quarter);
    let status;
    if (quarterEnd(q.period_year, q.quarter) > today) status = 'In progress';
    else if (!hasAmounts(q)) status = 'No data';
    else if (quota === null) status = 'No quota';
    else status = total < quota * t ? 'Under-collected' : 'OK';
    return { ...q, total: round2(hasAmounts(q) ? total : null), quota: round2(quota), status };
  });

  // Summary per quarter-of-year: average of the available pair quotas.
  const quotas = {};
  for (let q = 1; q <= 4; q++) {
    const vals = quarters.filter((r) => r.quarter === q && r.quota !== null).map((r) => r.quota);
    quotas[q] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }

  return {
    averageMeterPayment: round2(avg),
    threshold: t,
    floor: round2(floor),
    monthsRecorded: payments.length,
    flaggedMonths: months.filter((m) => m.status === 'Under-collected').length,
    flaggedQuarters: quarters.filter((q) => q.status === 'Under-collected').length,
    months,
    quarters,
    quotas: [1, 2, 3, 4].map((q) => ({ quarter: q, average: round2(quotas[q]) })),
  };
}

module.exports = {
  MONTHS, DEFAULT_THRESHOLD, FIRST_YEAR, LAST_YEAR, STREAM_TYPE, streamType,
  parseAmount, parseMonthCell, classifyLabel, parseQuarterLabel,
  parseWorkbook, parseReportText, parseReportPdf, renderPageText,
  buildMonitor, buildCalendar, resolveThreshold, quarterEnd,
};
