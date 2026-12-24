const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');
const { streamType } = require('../../lib/revenue');
const { STREAMS, writeStream, loadMonthlyFromLedger } = require('../services/monthly-ledger');

// New connections are an expense, whatever type was sent with the row.
const forceNewConnectionType = (category, type) => (String(category || '').trim() === 'New Connections' ? 'expense' : type);

const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 } // 5 MB max
});

const HEADER_SYNONYMS = {
    date: ['date', 'transaction_date', 'transaction date', 'trans_date', 'tx_date', 'day', 'posted_date', 'month', 'period'],
    type: ['type', 'transaction_type', 'transaction type', 'kind', 'flow', 'entry_type'],
    category: ['category', 'account', 'expense_category', 'income_category', 'group', 'classification'],
    description: ['description', 'details', 'memo', 'narration', 'notes', 'particulars', 'item'],
    amount: ['amount', 'amount (kes)', 'amount_kes', 'kes', 'total', 'value', 'sum'],
    reference_code: ['reference', 'reference_code', 'ref', 'ref_no', 'receipt', 'txn_ref', 'mpesa_code'],
    payment_method: ['payment_method', 'payment method', 'method', 'channel', 'mode'],
    status: ['status', 'state']
};

const MATRIX_SYNONYMS = {
    month: ['month', 'period', 'date', 'month_year'],
    year: ['year', 'fiscal_year', 'fy'],
    directSales: ['direct sales', 'direct_sales', 'directsales'],
    newConnections: ['new connections', 'new_connections', 'newconnections', 'connections'],
    meterPayment: ['meter payment', 'meter payments', 'meter_payment', 'meter_payments', 'meterpayment']
};

const MONTH_NAMES = {
    january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3,
    april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7,
    august: 8, aug: 8, september: 9, sep: 9, sept: 9,
    october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12
};

function detectColumnMapping(headers) {
    const mapping = {};
    const lowerHeaders = headers.map((h) => String(h).trim().toLowerCase());

    for (const [field, synonyms] of Object.entries(HEADER_SYNONYMS)) {
        const idx = lowerHeaders.findIndex((h) => synonyms.includes(h) || synonyms.some((s) => h.includes(s)));
        if (idx !== -1) {
            mapping[field] = headers[idx];
        }
    }
    return mapping;
}

function detectMatrixColumns(headers) {
    const lowerHeaders = headers.map((h) => String(h).trim().toLowerCase());
    const find = (syns) => {
        const idx = lowerHeaders.findIndex((h) => syns.includes(h) || syns.some((s) => h.includes(s)));
        return idx !== -1 ? headers[idx] : null;
    };
    const directSales = find(MATRIX_SYNONYMS.directSales);
    const newConnections = find(MATRIX_SYNONYMS.newConnections);
    const meterPayment = find(MATRIX_SYNONYMS.meterPayment);
    const monthCol = find(MATRIX_SYNONYMS.month);
    const yearCol = find(MATRIX_SYNONYMS.year);

    const streamCount = [directSales, newConnections, meterPayment].filter(Boolean).length;
    if (streamCount >= 2 && monthCol) {
        return { isMatrix: true, monthCol, yearCol, directSales, newConnections, meterPayment };
    }
    return { isMatrix: false };
}

function parseSpreadsheetDate(rawVal) {
    if (rawVal === null || rawVal === undefined || rawVal === '') {
        return null;
    }
    if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
        return rawVal.toISOString().slice(0, 10);
    }
    if (typeof rawVal === 'number' && rawVal > 20000 && rawVal < 80000) {
        const parsed = XLSX.SSF.parse_date_code(rawVal);
        if (parsed && parsed.y && parsed.m && parsed.d) {
            return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
        }
    }
    const str = String(rawVal).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
        return str.slice(0, 10);
    }
    if (/^\d{4}-\d{2}$/.test(str)) {
        return `${str}-28`;
    }
    const slashMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (slashMatch) {
        const p1 = parseInt(slashMatch[1], 10);
        const p2 = parseInt(slashMatch[2], 10);
        const yyyy = slashMatch[3];
        const day = p1 > 12 ? p1 : p2 > 12 ? p2 : p1;
        const month = p1 > 12 ? p2 : p2 > 12 ? p1 : p2;
        return `${yyyy}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
    const d = new Date(str);
    if (!Number.isNaN(d.getTime())) {
        return d.toISOString().slice(0, 10);
    }
    return null;
}

function parseMatrixMonthYear(rawMonth, rawYear) {
    const direct = parseSpreadsheetDate(rawMonth);
    if (direct) return direct;

    const str = String(rawMonth || '').trim().toLowerCase();
    const yearInStr = str.match(/\b(20\d{2})\b/);
    const year = rawYear ? parseInt(String(rawYear).replace(/\D/g, ''), 10) : (yearInStr ? parseInt(yearInStr[1], 10) : new Date().getFullYear());

    for (const [name, num] of Object.entries(MONTH_NAMES)) {
        if (str.includes(name)) {
            return `${year}-${String(num).padStart(2, '0')}-28`;
        }
    }
    return null;
}

function normalizeTransactionType(rawType) {
    const val = String(rawType || '').trim().toLowerCase();
    if (['income', 'revenue', 'inflow', 'credit', 'cr', 'receipt', 'sales', 'collection'].includes(val)) {
        return 'income';
    }
    if (['expense', 'cost', 'outflow', 'debit', 'dr', 'payment', 'expenditure', 'bill'].includes(val)) {
        return 'expense';
    }
    return null;
}

function parseAmount(rawVal) {
    if (typeof rawVal === 'number') {
        return Number.isFinite(rawVal) ? Math.round(rawVal * 100) / 100 : null;
    }
    if (rawVal === null || rawVal === undefined) return null;
    const str = String(rawVal).trim();
    if (!str || str === '—' || str === '-' || str.toLowerCase() === 'pending') return 0;
    const cleaned = str.replace(/[^0-9.\-]/g, '');
    if (!cleaned) return null;
    const num = parseFloat(cleaned);
    return Number.isFinite(num) ? Math.round(num * 100) / 100 : null;
}

function parseWorkbookBuffer(buffer) {
    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
        throw new Error('Spreadsheet contains no worksheets.');
    }
    const sheet = workbook.Sheets[firstSheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
    if (rows.length === 0) {
        throw new Error('Spreadsheet is empty. Please include a header row and at least one data row.');
    }
    const headers = Object.keys(rows[0]);
    return { sheetName: firstSheetName, headers, rows };
}

function mapAndValidateMatrixRows(rawRows, matrixInfo, userRole) {
    const validRows = [];
    const errors = [];
    let activeYear = new Date().getFullYear();

    rawRows.forEach((raw, idx) => {
        const rowNumber = idx + 2;
        const monthVal = String(raw[matrixInfo.monthCol] || '').trim();
        if (!monthVal) return;

        // Skip summary total rows (e.g. "2023 Total", "Total", "2026 Total (YTD)")
        if (/total/i.test(monthVal)) {
            const yrMatch = monthVal.match(/\b(20\d{2})\b/);
            if (yrMatch) activeYear = parseInt(yrMatch[1], 10) + 1;
            return;
        }

        const yearVal = matrixInfo.yearCol ? raw[matrixInfo.yearCol] : activeYear;
        const parsedDate = parseMatrixMonthYear(monthVal, yearVal);
        if (!parsedDate) {
            errors.push({ rowNumber, issues: [`Unrecognized month "${monthVal}"`], raw });
            return;
        }
        const ym = parsedDate.slice(0, 7);

        const streams = [
            { col: matrixInfo.meterPayment, category: 'Meter Payments', prefix: 'MTR', method: 'M-Pesa' },
            { col: matrixInfo.newConnections, category: 'New Connections', prefix: 'CON', method: 'M-Pesa' },
            { col: matrixInfo.directSales, category: 'Direct Sales', prefix: 'DIR', method: 'Cash' }
        ];

        for (const s of streams) {
            if (!s.col) continue;
            const amt = parseAmount(raw[s.col]);
            if (amt && amt > 0) {
                validRows.push({
                    rowNumber,
                    transaction_date: parsedDate,
                    type: streamType(s.category),
                    category: s.category,
                    description: `${s.category} monthly collections (${monthVal} ${ym.slice(0, 4)})`,
                    amount: amt,
                    reference_code: `${s.prefix}-${ym}`,
                    payment_method: s.method,
                    status: userRole === 'super_admin' ? 'Reconciled' : 'Completed'
                });
            }
        }
    });

    return { validRows, errors };
}

function mapAndValidateRows(rawRows, mapping, userRole, headers = []) {
    // Check if spreadsheet is a Kahungu multi-stream monthly matrix
    if (headers.length > 0) {
        const matrixInfo = detectMatrixColumns(headers);
        if (matrixInfo.isMatrix) {
            return { ...mapAndValidateMatrixRows(rawRows, matrixInfo, userRole), detectedFormat: 'kahungu_monthly_matrix' };
        }
    }

    const validRows = [];
    const errors = [];

    rawRows.forEach((raw, idx) => {
        const rowNumber = idx + 2;
        const rawDate = mapping.date ? raw[mapping.date] : raw.date;
        const rawType = mapping.type ? raw[mapping.type] : raw.type;
        const rawCategory = mapping.category ? raw[mapping.category] : raw.category;
        const rawDesc = mapping.description ? raw[mapping.description] : raw.description;
        const rawAmount = mapping.amount ? raw[mapping.amount] : raw.amount;
        const rawRef = mapping.reference_code ? raw[mapping.reference_code] : raw.reference_code;
        const rawMethod = mapping.payment_method ? raw[mapping.payment_method] : raw.payment_method;
        const rawStatus = mapping.status ? raw[mapping.status] : raw.status;

        const parsedDate = parseSpreadsheetDate(rawDate) || new Date().toISOString().slice(0, 10);
        let parsedAmount = parseAmount(rawAmount);
        let parsedType = normalizeTransactionType(rawType);

        if (!parsedType && parsedAmount !== null && parsedAmount < 0) {
            parsedType = 'expense';
            parsedAmount = Math.abs(parsedAmount);
        }

        const rowIssues = [];
        if (!parsedType) rowIssues.push(`Invalid or missing type ("${rawType || ''}", expected Income or Expense)`);
        if (parsedAmount === null || parsedAmount <= 0) rowIssues.push(`Invalid amount ("${rawAmount || ''}")`);
        const description = String(rawDesc || '').trim();
        if (!description) rowIssues.push('Missing description');

        let status = String(rawStatus || 'Completed').trim();
        if (!['Completed', 'Pending', 'Reconciled'].includes(status)) {
            status = 'Completed';
        }
        if (status === 'Reconciled' && userRole !== 'super_admin') {
            status = 'Completed';
        }

        if (rowIssues.length > 0) {
            errors.push({ rowNumber, issues: rowIssues, raw });
        } else {
            validRows.push({
                rowNumber,
                transaction_date: parsedDate,
                type: forceNewConnectionType(rawCategory, parsedType),
                category: String(rawCategory || (parsedType === 'income' ? 'Meter Payments' : 'Operations')).trim(),
                description,
                amount: Math.abs(parsedAmount),
                reference_code: String(rawRef || '').trim(),
                payment_method: String(rawMethod || 'Bank Transfer').trim(),
                status
            });
        }
    });

    return { validRows, errors, detectedFormat: 'standard_ledger' };
}

// =========================================================================
// TRANSACTIONS CRUD & ANALYTICS
// =========================================================================

router.get('/transactions', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    const { type, category, status, startDate, endDate, year, search } = req.query;
    const conditions = [];
    const params = [];

    if (type && type !== 'all') {
        params.push(type.toLowerCase());
        conditions.push(`type = $${params.length}`);
    }
    if (category && category !== 'all') {
        params.push(category);
        conditions.push(`category = $${params.length}`);
    }
    if (status && status !== 'all') {
        params.push(status);
        conditions.push(`status = $${params.length}`);
    }
    if (year && year !== 'all' && /^\d{4}$/.test(year)) {
        params.push(parseInt(year, 10));
        conditions.push(`EXTRACT(YEAR FROM transaction_date) = $${params.length}`);
    }
    if (startDate) {
        params.push(startDate);
        conditions.push(`transaction_date >= $${params.length}`);
    }
    if (endDate) {
        params.push(endDate);
        conditions.push(`transaction_date <= $${params.length}`);
    }
    if (search && search.trim()) {
        params.push(`%${search.trim()}%`);
        conditions.push(`(description ILIKE $${params.length} OR category ILIKE $${params.length} OR COALESCE(reference_code,'') ILIKE $${params.length})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    try {
        const result = await db.query(
            `SELECT * FROM financial_transactions ${whereClause} ORDER BY transaction_date DESC, transaction_id DESC`,
            params
        );
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.get('/analytics', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    const { year = 'all' } = req.query;
    const hasYearFilter = year && year !== 'all' && /^\d{4}$/.test(String(year));
    const filterYear = hasYearFilter ? parseInt(year, 10) : null;

    const yearWhere = hasYearFilter ? 'WHERE EXTRACT(YEAR FROM transaction_date) = $1' : '';
    const yearParams = hasYearFilter ? [filterYear] : [];

    try {
        const [kpiRes, monthlyRes, annualRes, quarterlyRes, expenseCatRes, incomeCatRes, methodRes, invoiceWaterRes, opsRes] = await Promise.all([
            db.query(
                `SELECT
                    COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0)::numeric(14,2) AS total_income,
                    COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0)::numeric(14,2) AS total_expense,
                    COALESCE(SUM(CASE WHEN type = 'income' AND category IN ('Meter Payments', 'Water Billing') THEN amount ELSE 0 END), 0)::numeric(14,2) AS meter_payments_total,
                    COALESCE(SUM(CASE WHEN type = 'expense' AND category = 'New Connections' THEN amount ELSE 0 END), 0)::numeric(14,2) AS new_connections_total,
                    COALESCE(SUM(CASE WHEN type = 'income' AND category = 'Direct Sales' THEN amount ELSE 0 END), 0)::numeric(14,2) AS direct_sales_total,
                    COUNT(*)::int AS transaction_count
                FROM financial_transactions ${yearWhere}`,
                yearParams
            ),
            db.query(
                `SELECT
                    TO_CHAR(DATE_TRUNC('month', transaction_date), 'YYYY-MM') AS month,
                    COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0)::numeric(14,2) AS income,
                    COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0)::numeric(14,2) AS expense,
                    COALESCE(SUM(CASE WHEN type = 'income' AND category IN ('Meter Payments', 'Water Billing') THEN amount ELSE 0 END), 0)::numeric(14,2) AS meter_payments,
                    COALESCE(SUM(CASE WHEN type = 'expense' AND category = 'New Connections' THEN amount ELSE 0 END), 0)::numeric(14,2) AS new_connections,
                    COALESCE(SUM(CASE WHEN type = 'income' AND category = 'Direct Sales' THEN amount ELSE 0 END), 0)::numeric(14,2) AS direct_sales
                 FROM financial_transactions ${yearWhere}
                 GROUP BY DATE_TRUNC('month', transaction_date)
                 ORDER BY DATE_TRUNC('month', transaction_date) ASC`,
                yearParams
            ),
            db.query(`
                SELECT
                    EXTRACT(YEAR FROM transaction_date)::int AS year,
                    COALESCE(SUM(CASE WHEN type = 'income' AND category = 'Direct Sales' THEN amount ELSE 0 END), 0)::numeric(14,2) AS direct_sales,
                    COALESCE(SUM(CASE WHEN type = 'expense' AND category = 'New Connections' THEN amount ELSE 0 END), 0)::numeric(14,2) AS new_connections,
                    COALESCE(SUM(CASE WHEN type = 'income' AND category IN ('Meter Payments', 'Water Billing') THEN amount ELSE 0 END), 0)::numeric(14,2) AS meter_payments,
                    COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0)::numeric(14,2) AS total_income,
                    COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0)::numeric(14,2) AS total_expense
                FROM financial_transactions
                GROUP BY EXTRACT(YEAR FROM transaction_date)
                ORDER BY year ASC
            `),
            db.query(
                `SELECT
                    EXTRACT(YEAR FROM transaction_date)::int AS yr,
                    EXTRACT(QUARTER FROM transaction_date)::int AS qtr,
                    COALESCE(SUM(CASE WHEN type = 'income' AND category = 'Direct Sales' THEN amount ELSE 0 END), 0)::numeric(14,2) AS direct_sales,
                    COALESCE(SUM(CASE WHEN type = 'expense' AND category = 'New Connections' THEN amount ELSE 0 END), 0)::numeric(14,2) AS new_connections,
                    COALESCE(SUM(CASE WHEN type = 'income' AND category IN ('Meter Payments', 'Water Billing') THEN amount ELSE 0 END), 0)::numeric(14,2) AS meter_payments,
                    COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0)::numeric(14,2) AS total_income
                 FROM financial_transactions ${yearWhere}
                 GROUP BY EXTRACT(YEAR FROM transaction_date), EXTRACT(QUARTER FROM transaction_date)
                 ORDER BY yr ASC, qtr ASC`,
                yearParams
            ),
            db.query(
                `SELECT category, COALESCE(SUM(amount), 0)::numeric(14,2) AS total
                 FROM financial_transactions
                 ${hasYearFilter ? `${yearWhere} AND type = 'expense'` : "WHERE type = 'expense'"}
                 GROUP BY category
                 ORDER BY total DESC`,
                yearParams
            ),
            db.query(
                `SELECT category, COALESCE(SUM(amount), 0)::numeric(14,2) AS total
                 FROM financial_transactions
                 ${hasYearFilter ? `${yearWhere} AND type = 'income'` : "WHERE type = 'income'"}
                 GROUP BY category
                 ORDER BY total DESC`,
                yearParams
            ),
            db.query(
                `SELECT payment_method AS method, COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::numeric(14,2) AS total
                 FROM financial_transactions ${yearWhere}
                 GROUP BY payment_method
                 ORDER BY total DESC`,
                yearParams
            ),
            db.query(`
                SELECT
                    TO_CHAR(DATE_TRUNC('month', created_at), 'YYYY-MM') AS month,
                    COALESCE(SUM(consumption), 0)::numeric(14,2) AS units_consumed,
                    COALESCE(SUM(amount_due), 0)::numeric(14,2) AS amount_billed,
                    COALESCE(SUM(CASE WHEN status = 'Paid' THEN amount_due ELSE 0 END), 0)::numeric(14,2) AS amount_collected
                FROM invoices
                GROUP BY DATE_TRUNC('month', created_at)
                ORDER BY DATE_TRUNC('month', created_at) ASC
            `),
            db.query(`
                SELECT
                    (SELECT COUNT(*)::int FROM customers WHERE status = 'Active') AS active_customers,
                    (SELECT COUNT(*)::int FROM meters WHERE status = 'Active') AS active_meters,
                    (SELECT COALESCE(SUM(amount_due), 0)::numeric(14,2) FROM invoices WHERE status = 'Unpaid') AS unpaid_receivables,
                    (SELECT COUNT(*)::int FROM invoices WHERE leak_detected = TRUE) AS leak_alerts
            `)
        ]);

        const kpi = kpiRes.rows[0];
        const totalIncome = parseFloat(kpi.total_income);
        const totalExpense = parseFloat(kpi.total_expense);
        const netBalance = Math.round((totalIncome - totalExpense) * 100) / 100;
        const profitMargin = totalIncome > 0 ? Math.round(((totalIncome - totalExpense) / totalIncome) * 1000) / 10 : 0;

        const annualRows = annualRes.rows.map((r, idx, arr) => {
            const total = parseFloat(r.total_income);
            const expense = parseFloat(r.total_expense);
            const prevTotal = idx > 0 ? parseFloat(arr[idx - 1].total_income) : null;
            const yoyChange = prevTotal && prevTotal > 0 ? Math.round(((total - prevTotal) / prevTotal) * 1000) / 10 : null;
            return {
                year: r.year,
                directSales: parseFloat(r.direct_sales),
                newConnections: parseFloat(r.new_connections),
                meterPayments: parseFloat(r.meter_payments),
                totalIncome: total,
                totalExpense: expense,
                net: Math.round((total - expense) * 100) / 100,
                yoyChange
            };
        });

        const meterPayTotal = parseFloat(kpi.meter_payments_total);
        const newConnTotal = parseFloat(kpi.new_connections_total);
        const directSalesTotal = parseFloat(kpi.direct_sales_total);
        const otherIncomeTotal = Math.max(0, Math.round((totalIncome - (meterPayTotal + directSalesTotal)) * 100) / 100);

        const revenueMix = [
            { stream: 'Meter Payments', total: meterPayTotal, share: totalIncome > 0 ? Math.round((meterPayTotal / totalIncome) * 1000) / 10 : 0 },
            { stream: 'Direct Sales', total: directSalesTotal, share: totalIncome > 0 ? Math.round((directSalesTotal / totalIncome) * 1000) / 10 : 0 }
        ];
        if (otherIncomeTotal > 0) {
            revenueMix.push({
                stream: 'Other Revenue',
                total: otherIncomeTotal,
                share: totalIncome > 0 ? Math.round((otherIncomeTotal / totalIncome) * 1000) / 10 : 0
            });
        }

        res.json({
            kpis: {
                totalIncome,
                totalExpense,
                netBalance,
                profitMargin,
                meterPaymentsTotal: meterPayTotal,
                newConnectionsTotal: newConnTotal,
                directSalesTotal,
                transactionCount: kpi.transaction_count,
                activeCustomers: opsRes.rows[0].active_customers,
                activeMeters: opsRes.rows[0].active_meters,
                unpaidReceivables: parseFloat(opsRes.rows[0].unpaid_receivables),
                leakAlerts: opsRes.rows[0].leak_alerts
            },
            revenueMix,
            annualSummary: annualRows,
            quarterlySeries: quarterlyRes.rows.map((r) => ({
                quarter: `Q${r.qtr} ${r.yr}`,
                directSales: parseFloat(r.direct_sales),
                newConnections: parseFloat(r.new_connections),
                meterPayments: parseFloat(r.meter_payments),
                total: parseFloat(r.total_income)
            })),
            monthlySeries: monthlyRes.rows.map((r) => ({
                month: r.month,
                income: parseFloat(r.income),
                expense: parseFloat(r.expense),
                net: Math.round((parseFloat(r.income) - parseFloat(r.expense)) * 100) / 100,
                meterPayments: parseFloat(r.meter_payments),
                newConnections: parseFloat(r.new_connections),
                directSales: parseFloat(r.direct_sales)
            })),
            expenseByCategory: expenseCatRes.rows.map((r) => ({ category: r.category, total: parseFloat(r.total) })),
            incomeByCategory: incomeCatRes.rows.map((r) => ({ category: r.category, total: parseFloat(r.total) })),
            paymentMethodBreakdown: methodRes.rows.map((r) => ({
                method: r.method,
                count: r.count,
                total: parseFloat(r.total)
            })),
            waterConsumptionSeries: invoiceWaterRes.rows.map((r) => ({
                month: r.month,
                unitsConsumed: parseFloat(r.units_consumed),
                amountBilled: parseFloat(r.amount_billed),
                amountCollected: parseFloat(r.amount_collected)
            }))
        });
    } catch (err) {
        console.error('Finance analytics error:', err);
        res.status(500).json({ error: err.message });
    }
});

router.post('/transactions', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const {
        transactionDate,
        type,
        category,
        description,
        amount,
        referenceCode,
        paymentMethod,
        status
    } = req.body || {};

    const normalizedType = forceNewConnectionType(category, normalizeTransactionType(type));
    const parsedAmount = parseAmount(amount);
    if (!normalizedType || !category || !description || parsedAmount === null || parsedAmount <= 0) {
        return res.status(400).json({ error: 'Valid type (income/expense), category, description, and positive amount are required.' });
    }

    let finalStatus = ['Completed', 'Pending', 'Reconciled'].includes(status) ? status : 'Completed';
    if (finalStatus === 'Reconciled' && req.user.role !== 'super_admin') {
        return res.status(403).json({ error: 'Only a Super Admin can mark transactions as Reconciled.' });
    }

    const txDate = parseSpreadsheetDate(transactionDate) || new Date().toISOString().slice(0, 10);

    try {
        const result = await db.query(
            `INSERT INTO financial_transactions
             (transaction_date, type, category, description, amount, reference_code, payment_method, status, source, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'manual', $9)
             RETURNING *`,
            [
                txDate,
                normalizedType,
                category.trim(),
                description.trim(),
                parsedAmount,
                (referenceCode || '').trim(),
                (paymentMethod || 'Bank Transfer').trim(),
                finalStatus,
                req.user.username
            ]
        );

        await logAuditEvent({
            req,
            action: 'FINANCE_CREATE',
            entityType: 'financial_transaction',
            entityId: result.rows[0].transaction_id,
            severity: 'INFO',
            details: { type: normalizedType, category, amount: parsedAmount }
        });

        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.put('/transactions/:id', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const {
        transactionDate,
        type,
        category,
        description,
        amount,
        referenceCode,
        paymentMethod,
        status
    } = req.body || {};

    try {
        const existingRes = await db.query('SELECT * FROM financial_transactions WHERE transaction_id = $1', [id]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ error: 'Financial transaction not found.' });
        }
        const existing = existingRes.rows[0];

        if ((existing.status === 'Reconciled' || existing.source === 'billing_payment') && req.user.role !== 'super_admin') {
            await logAuditEvent({
                req,
                action: 'FINANCE_MANIPULATION_BLOCKED',
                entityType: 'financial_transaction',
                entityId: id,
                severity: 'SECURITY',
                details: { reason: 'Admin attempted to modify reconciled/billing-linked record' }
            });
            return res.status(403).json({
                error: 'Reconciled or billing-linked ledger entries can only be manipulated by a Super Admin.'
            });
        }

        const nextType = forceNewConnectionType(category || existing.category, type ? normalizeTransactionType(type) : existing.type);
        const nextAmount = amount !== undefined ? parseAmount(amount) : parseFloat(existing.amount);
        if (!nextType || nextAmount === null || nextAmount <= 0) {
            return res.status(400).json({ error: 'Invalid transaction type or amount.' });
        }

        const nextStatus = status && ['Completed', 'Pending', 'Reconciled'].includes(status) ? status : existing.status;
        if (nextStatus === 'Reconciled' && existing.status !== 'Reconciled' && req.user.role !== 'super_admin') {
            return res.status(403).json({ error: 'Only a Super Admin can reconcile financial transactions.' });
        }

        const nextDate = transactionDate ? parseSpreadsheetDate(transactionDate) : existing.transaction_date;

        const updated = await db.query(
            `UPDATE financial_transactions
             SET transaction_date = $1, type = $2, category = $3, description = $4, amount = $5,
                 reference_code = $6, payment_method = $7, status = $8, updated_by = $9, updated_at = CURRENT_TIMESTAMP
             WHERE transaction_id = $10
             RETURNING *`,
            [
                nextDate,
                nextType,
                category !== undefined ? category.trim() : existing.category,
                description !== undefined ? description.trim() : existing.description,
                nextAmount,
                referenceCode !== undefined ? referenceCode.trim() : existing.reference_code,
                paymentMethod !== undefined ? paymentMethod.trim() : existing.payment_method,
                nextStatus,
                req.user.username,
                id
            ]
        );

        await logAuditEvent({
            req,
            action: existing.status === 'Reconciled' ? 'FINANCE_RECONCILED_MANIPULATE' : 'FINANCE_UPDATE',
            entityType: 'financial_transaction',
            entityId: id,
            severity: existing.status === 'Reconciled' ? 'CRITICAL' : 'INFO',
            details: {
                previousAmount: existing.amount,
                newAmount: nextAmount,
                previousStatus: existing.status,
                newStatus: nextStatus
            }
        });

        res.json(updated.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.delete('/transactions/:id', authenticateToken, authorizeRoles('super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    try {
        const existing = await db.query('SELECT * FROM financial_transactions WHERE transaction_id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Financial transaction not found.' });
        }

        await db.query('DELETE FROM financial_transactions WHERE transaction_id = $1', [id]);

        await logAuditEvent({
            req,
            action: 'FINANCE_DELETE',
            entityType: 'financial_transaction',
            entityId: id,
            severity: 'CRITICAL',
            details: {
                deletedAmount: existing.rows[0].amount,
                deletedType: existing.rows[0].type,
                description: existing.rows[0].description
            }
        });

        res.json({ status: 'Success', message: 'Financial transaction deleted.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// =========================================================================
// SPREADSHEET TEMPLATE, EXPORT & IMPORT WIZARD
// =========================================================================

router.get('/template', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const templateType = req.query.template === 'matrix' ? 'matrix' : 'ledger';

    const sampleRows = templateType === 'matrix'
        ? [
            { Month: 'September 2026', 'Direct Sales': 12500, 'New Connections': 15000, 'Meter Payment': 108400 },
            { Month: 'October 2026', 'Direct Sales': 9800, 'New Connections': 22000, 'Meter Payment': 114200 }
        ]
        : [
            {
                Date: '2026-09-28',
                Type: 'Income',
                Category: 'Meter Payments',
                Description: 'September recurring meter billing collections',
                Amount: 108400,
                Reference: 'MTR-2026-09',
                'Payment Method': 'M-Pesa',
                Status: 'Completed'
            },
            {
                Date: '2026-09-28',
                Type: 'Income',
                Category: 'New Connections',
                Description: 'New subscriber connection fees',
                Amount: 15000,
                Reference: 'CON-2026-09',
                'Payment Method': 'M-Pesa',
                Status: 'Completed'
            },
            {
                Date: '2026-09-28',
                Type: 'Expense',
                Category: 'Electricity & Pumping',
                Description: 'Borehole pump grid power bill',
                Amount: 38200,
                Reference: 'KPLC-2609',
                'Payment Method': 'Bank Transfer',
                Status: 'Completed'
            }
        ];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    XLSX.utils.book_append_sheet(wb, ws, 'Financial_Template');

    if (format === 'csv') {
        const csv = XLSX.utils.sheet_to_csv(ws);
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename="kahungu_${templateType}_template.csv"`);
        return res.send(csv);
    }

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="kahungu_${templateType}_template.xlsx"`);
    return res.send(buf);
});

router.get('/export', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const sanitizeCell = (val) => {
        const s = String(val ?? '');
        return /^[=+\-@]/.test(s) ? `'${s}` : s;
    };

    try {
        const result = await db.query('SELECT * FROM financial_transactions ORDER BY transaction_date DESC, transaction_id DESC');
        const exportRows = result.rows.map((r) => ({
            ID: r.transaction_id,
            Date: String(r.transaction_date).slice(0, 10),
            Type: r.type === 'income' ? 'Income' : 'Expense',
            Category: sanitizeCell(r.category),
            Description: sanitizeCell(r.description),
            'Amount (KES)': parseFloat(r.amount),
            Reference: sanitizeCell(r.reference_code),
            'Payment Method': sanitizeCell(r.payment_method),
            Status: r.status,
            Source: r.source
        }));

        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.json_to_sheet(exportRows);
        XLSX.utils.book_append_sheet(wb, ws, 'Financial_Ledger');

        if (format === 'csv') {
            const csv = XLSX.utils.sheet_to_csv(ws);
            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', 'attachment; filename="kahungu_financial_ledger.csv"');
            return res.send(csv);
        }

        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="kahungu_financial_ledger.xlsx"');
        return res.send(buf);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/import/preview', authenticateToken, authorizeRoles('super_admin', 'admin'), upload.single('file'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'Please upload a .xlsx, .xls, or .csv spreadsheet file.' });
    }

    try {
        const { sheetName, headers, rows } = parseWorkbookBuffer(req.file.buffer);
        let customMapping = null;
        if (req.body?.mapping) {
            try {
                customMapping = JSON.parse(req.body.mapping);
            } catch {
                customMapping = null;
            }
        }
        const mapping = customMapping || detectColumnMapping(headers);
        const { validRows, errors, detectedFormat } = mapAndValidateRows(rows, mapping, req.user.role, customMapping ? [] : headers);

        const totalIncome = validRows.filter((r) => r.type === 'income').reduce((sum, r) => sum + r.amount, 0);
        const totalExpense = validRows.filter((r) => r.type === 'expense').reduce((sum, r) => sum + r.amount, 0);

        res.json({
            filename: req.file.originalname,
            sheetName,
            detectedFormat,
            headers,
            mapping,
            totalRows: rows.length,
            validCount: validRows.length,
            errorCount: errors.length,
            totalIncome: Math.round(totalIncome * 100) / 100,
            totalExpense: Math.round(totalExpense * 100) / 100,
            previewRows: validRows.slice(0, 150),
            errors: errors.slice(0, 50)
        });
    } catch (err) {
        res.status(400).json({ error: err.message || 'Unable to parse spreadsheet.' });
    }
});

router.post('/import', authenticateToken, authorizeRoles('super_admin', 'admin'), upload.single('file'), async (req, res) => {
    try {
        let filename = req.body?.filename || 'spreadsheet_import.xlsx';
        let rowsToImport = [];

        if (req.file) {
            filename = req.file.originalname;
            const { headers, rows } = parseWorkbookBuffer(req.file.buffer);
            let customMapping = null;
            if (req.body?.mapping && req.body.mapping !== '{}') {
                try {
                    customMapping = JSON.parse(req.body.mapping);
                } catch {
                    customMapping = null;
                }
            }
            const mapping = customMapping || detectColumnMapping(headers);
            const { validRows, errors } = mapAndValidateRows(rows, mapping, req.user.role, customMapping ? [] : headers);
            if (validRows.length === 0) {
                return res.status(400).json({
                    error: 'No valid financial rows found in spreadsheet.',
                    errors
                });
            }
            rowsToImport = validRows;
        } else if (Array.isArray(req.body?.rows)) {
            const { validRows, errors } = mapAndValidateRows(req.body.rows, {}, req.user.role);
            if (validRows.length === 0) {
                return res.status(400).json({ error: 'No valid rows provided for import.', errors });
            }
            rowsToImport = validRows;
        } else {
            return res.status(400).json({ error: 'Provide either a spreadsheet file or validated rows array.' });
        }

        const totalIncome = Math.round(rowsToImport.filter((r) => r.type === 'income').reduce((s, r) => s + r.amount, 0) * 100) / 100;
        const totalExpense = Math.round(rowsToImport.filter((r) => r.type === 'expense').reduce((s, r) => s + r.amount, 0) * 100) / 100;

        let batchRow;
        const dbClient = await db.connect();
        try {
            await dbClient.query('BEGIN');

            const batchRes = await dbClient.query(
                `INSERT INTO import_batches (filename, row_count, total_income, total_expense, imported_by)
                 VALUES ($1, $2, $3, $4, $5) RETURNING *`,
                [filename, rowsToImport.length, totalIncome, totalExpense, req.user.username]
            );
            batchRow = batchRes.rows[0];
            const batchId = batchRow.batch_id;

            for (const row of rowsToImport) {
                await dbClient.query(
                    `INSERT INTO financial_transactions
                     (transaction_date, type, category, description, amount, reference_code, payment_method, status, source, import_batch_id, created_by)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'spreadsheet_import', $9, $10)`,
                    [
                        row.transaction_date,
                        row.type,
                        row.category,
                        row.description,
                        row.amount,
                        row.reference_code,
                        row.payment_method,
                        row.status,
                        batchId,
                        req.user.username
                    ]
                );
            }

            await dbClient.query('COMMIT');
        } catch (txErr) {
            await dbClient.query('ROLLBACK');
            throw txErr;
        } finally {
            dbClient.release();
        }

        await logAuditEvent({
            req,
            action: 'SPREADSHEET_IMPORT',
            entityType: 'import_batch',
            entityId: batchRow.batch_id,
            severity: 'INFO',
            details: {
                filename,
                importedRows: rowsToImport.length,
                totalIncome,
                totalExpense
            }
        });

        res.status(201).json({
            status: 'Success',
            batch: batchRow,
            importedCount: rowsToImport.length
        });
    } catch (err) {
        console.error('Spreadsheet import error:', err);
        res.status(500).json({ error: err.message || 'Import failed.' });
    }
});

router.get('/imports', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    try {
        const result = await db.query('SELECT * FROM import_batches ORDER BY created_at DESC, batch_id DESC LIMIT 50');
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.delete('/imports/:batchId', authenticateToken, authorizeRoles('super_admin'), async (req, res) => {
    const batchId = parseInt(req.params.batchId, 10);
    try {
        const existing = await db.query('SELECT * FROM import_batches WHERE batch_id = $1', [batchId]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Import batch not found.' });
        }

        await db.query('DELETE FROM import_batches WHERE batch_id = $1', [batchId]);

        await logAuditEvent({
            req,
            action: 'IMPORT_BATCH_ROLLBACK',
            entityType: 'import_batch',
            entityId: batchId,
            severity: 'CRITICAL',
            details: {
                filename: existing.rows[0].filename,
                rolledBackRows: existing.rows[0].row_count
            }
        });

        res.json({ status: 'Success', message: 'Import batch and its transactions rolled back.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// -------------------------------------------------------------------------
// POST /api/finance/monthly-import  (JSON rows from the browser Excel parser)
// Body: { rows: [{ year, month_num, month_name?, direct_sales, new_connections, meter_payment }] }
// Blank or missing amounts count as 0. Rows with no numbers at all are skipped.
// The POST /api/finance/import path is already the file upload, so this uses its own path.
// -------------------------------------------------------------------------
const toAmount = (v) => {
    if (v === null || v === undefined || v === '') return 0;
    const n = Number(String(v).replace(/[,\sKES]/gi, ''));
    return Number.isFinite(n) ? n : NaN;
};

router.post('/monthly-import', authenticateToken, authorizeRoles('super_admin', 'admin'), async (req, res) => {
    const rows = req.body && req.body.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
        return res.status(400).json({ error: 'No valid financial rows provided.' });
    }

    const clean = [];
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i] || {};
        const year = parseInt(r.year, 10);
        const month = parseInt(r.month_num, 10);
        if (!(year >= 2000 && year <= 2100) || !(month >= 1 && month <= 12)) {
            return res.status(400).json({ error: `Row ${i + 1}: year and month_num (1–12) are required.` });
        }
        const amounts = { direct_sales: toAmount(r.direct_sales), new_connections: toAmount(r.new_connections), meter_payment: toAmount(r.meter_payment) };
        if (Object.values(amounts).some((v) => Number.isNaN(v) || v < 0)) {
            return res.status(400).json({ error: `Row ${i + 1}: amounts must be numbers of zero or more.` });
        }
        if (Object.values(amounts).every((v) => v === 0) && !(r.direct_sales || r.new_connections || r.meter_payment)) continue;
        clean.push({ period_year: year, period_month: month, ...amounts });
    }
    if (clean.length === 0) {
        return res.status(400).json({ error: 'No rows with amounts to import.' });
    }

    const isSuper = req.user.role === 'super_admin';
    const status = isSuper ? 'Reconciled' : 'Completed';
    const counts = { inserted: 0, updated: 0, skippedReconciled: 0 };
    let batchId = null, conn;
    try {
        conn = await db.connect();
        await conn.query('BEGIN');
        const batch = await conn.query(
            `INSERT INTO import_batches (filename, row_count, total_income, total_expense, imported_by) VALUES ($1, $2, 0, 0, $3) RETURNING batch_id`,
            ['monthly-import (browser)', clean.length, req.user.username]
        );
        batchId = batch.rows[0].batch_id;
        const ctx = { batchId, username: req.user.username, role: req.user.role, status };
        let income = 0;
        for (const row of clean) {
            for (const stream of STREAMS) {
                const r = await writeStream(conn, row, stream, ctx);
                if (r.action === 'inserted') { counts.inserted++; if (stream.type === 'income') income += r.amount; }
                else if (r.action === 'updated') { counts.updated++; if (stream.type === 'income') income += r.amount; }
                else if (r.action === 'skipped-reconciled') counts.skippedReconciled++;
            }
        }
        await conn.query('UPDATE import_batches SET total_income = $1 WHERE batch_id = $2', [Math.round(income * 100) / 100, batchId]);
        await conn.query('COMMIT');
    } catch (err) {
        try { if (conn) await conn.query('ROLLBACK'); } catch {}
        return res.status(500).json({ error: err.message });
    } finally {
        if (conn) conn.release();
    }

    await logAuditEvent({
        req, action: 'FINANCE_MONTHLY_IMPORT', entityType: 'import_batch', entityId: batchId,
        details: { rows: clean.length, ...counts },
    });
    res.status(200).json({
        status: 'Success', batchId, importedCount: clean.length, ...counts,
        warnings: counts.skippedReconciled ? [`${counts.skippedReconciled} reconciled entr${counts.skippedReconciled === 1 ? 'y was' : 'ies were'} left unchanged. Only a super admin can overwrite reconciled figures.`] : [],
    });
});

// -------------------------------------------------------------------------
// GET /api/finance/overview?year=2026   (all signed-in roles)
// Revenue = direct sales + meter payments. New connections are an expense,
// so they are reported separately and not added to revenue.
// -------------------------------------------------------------------------
router.get('/overview', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    const year = req.query.year && req.query.year !== 'all' ? parseInt(req.query.year, 10) : null;
    if (req.query.year && req.query.year !== 'all' && !(year >= 2000 && year <= 2100)) {
        return res.status(400).json({ error: 'year must be a year such as 2026, or omitted.' });
    }
    try {
        const all = await loadMonthlyFromLedger();
        const years = [...new Set(all.map((m) => m.period_year))].sort((a, b) => a - b);
        const sum = (rows, key) => rows.reduce((t, r) => t + (Number(r[key]) || 0), 0);
        const round = (n) => Math.round(n * 100) / 100;

        const selected = all.filter((m) => !year || m.period_year === year).map((m) => {
            const direct = m.direct_sales, meter = m.meter_payment;
            const total = direct === null && meter === null ? null : round((direct || 0) + (meter || 0));
            return {
                year: m.period_year, month_num: m.period_month,
                quarter: Math.ceil(m.period_month / 3),
                direct_sales: direct, new_connections: m.new_connections, meter_payment: meter, total_revenue: total,
            };
        });

        const byQuarter = new Map();
        for (const m of selected) {
            const key = `${m.year}-${m.quarter}`;
            if (!byQuarter.has(key)) byQuarter.set(key, { year: m.year, quarter: m.quarter, direct_sales: 0, new_connections: 0, meter_payment: 0, total_revenue: 0 });
            const q = byQuarter.get(key);
            q.direct_sales = round(q.direct_sales + (m.direct_sales || 0));
            q.new_connections = round(q.new_connections + (m.new_connections || 0));
            q.meter_payment = round(q.meter_payment + (m.meter_payment || 0));
            q.total_revenue = round(q.total_revenue + (m.total_revenue || 0));
        }
        const quarterly = [...byQuarter.values()].sort((a, b) => (a.year - b.year) || (a.quarter - b.quarter));

        res.status(200).json({
            year: year || 'all',
            years,
            kpis: {
                direct_sales_total: round(sum(selected, 'direct_sales')),
                new_connections_total: round(sum(selected, 'new_connections')),
                meter_payment_total: round(sum(selected, 'meter_payment')),
                grand_total: round(sum(selected, 'total_revenue')),
            },
            quarterly,
            monthly: selected,
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
