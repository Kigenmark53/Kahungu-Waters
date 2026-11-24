const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const { logAuditEvent } = require('../middleware/auditLogger');

const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 } // 5 MB max
});

const HEADER_SYNONYMS = {
    date: ['date', 'transaction_date', 'transaction date', 'trans_date', 'tx_date', 'day', 'posted_date'],
    type: ['type', 'transaction_type', 'transaction type', 'kind', 'flow', 'entry_type'],
    category: ['category', 'account', 'expense_category', 'income_category', 'group', 'classification'],
    description: ['description', 'details', 'memo', 'narration', 'notes', 'particulars', 'item'],
    amount: ['amount', 'amount (kes)', 'amount_kes', 'kes', 'total', 'value', 'sum'],
    reference_code: ['reference', 'reference_code', 'ref', 'ref_no', 'receipt', 'txn_ref', 'mpesa_code'],
    payment_method: ['payment_method', 'payment method', 'method', 'channel', 'mode'],
    status: ['status', 'state']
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

function parseSpreadsheetDate(rawVal) {
    if (rawVal === null || rawVal === undefined || rawVal === '') {
        return null;
    }
    if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
        return rawVal.toISOString().slice(0, 10);
    }
    if (typeof rawVal === 'number' && rawVal > 20000 && rawVal < 80000) {
        // Excel serial date number
        const parsed = XLSX.SSF.parse_date_code(rawVal);
        if (parsed && parsed.y && parsed.m && parsed.d) {
            const mm = String(parsed.m).padStart(2, '0');
            const dd = String(parsed.d).padStart(2, '0');
            return `${parsed.y}-${mm}-${dd}`;
        }
    }
    const str = String(rawVal).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
        return str.slice(0, 10);
    }
    // Support DD/MM/YYYY or MM/DD/YYYY
    const slashMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (slashMatch) {
        const p1 = parseInt(slashMatch[1], 10);
        const p2 = parseInt(slashMatch[2], 10);
        const yyyy = slashMatch[3];
        // If first part > 12, definitely DD/MM/YYYY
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
    const cleaned = String(rawVal).replace(/[^0-9.\-]/g, '');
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

function mapAndValidateRows(rawRows, mapping, userRole) {
    const validRows = [];
    const errors = [];

    rawRows.forEach((raw, idx) => {
        const rowNumber = idx + 2; // 1-indexed + header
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
            status = 'Completed'; // Only Super Admin can mark records Reconciled
        }

        if (rowIssues.length > 0) {
            errors.push({ rowNumber, issues: rowIssues, raw });
        } else {
            validRows.push({
                rowNumber,
                transaction_date: parsedDate,
                type: parsedType,
                category: String(rawCategory || (parsedType === 'income' ? 'Water Billing' : 'Operations')).trim(),
                description,
                amount: Math.abs(parsedAmount),
                reference_code: String(rawRef || '').trim(),
                payment_method: String(rawMethod || 'Bank Transfer').trim(),
                status
            });
        }
    });

    return { validRows, errors };
}

// =========================================================================
// TRANSACTIONS CRUD & ANALYTICS
// =========================================================================

router.get('/transactions', authenticateToken, authorizeRoles('super_admin', 'admin', 'user'), async (req, res) => {
    const { type, category, status, startDate, endDate, search } = req.query;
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
    const { months = 12 } = req.query;
    const monthWindow = Math.min(Math.max(parseInt(months, 10) || 12, 1), 36);

    try {
        const [kpiRes, monthlyRes, expenseCatRes, incomeCatRes, methodRes, invoiceWaterRes, opsRes] = await Promise.all([
            db.query(`
                SELECT
                    COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0)::numeric(14,2) AS total_income,
                    COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0)::numeric(14,2) AS total_expense,
                    COALESCE(SUM(CASE WHEN type = 'income' AND DATE_TRUNC('month', transaction_date) = DATE_TRUNC('month', CURRENT_DATE) THEN amount ELSE 0 END), 0)::numeric(14,2) AS current_month_income,
                    COALESCE(SUM(CASE WHEN type = 'expense' AND DATE_TRUNC('month', transaction_date) = DATE_TRUNC('month', CURRENT_DATE) THEN amount ELSE 0 END), 0)::numeric(14,2) AS current_month_expense,
                    COUNT(*)::int AS transaction_count
                FROM financial_transactions
            `),
            db.query(
                `SELECT
                    TO_CHAR(DATE_TRUNC('month', transaction_date), 'YYYY-MM') AS month,
                    COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0)::numeric(14,2) AS income,
                    COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0)::numeric(14,2) AS expense
                 FROM financial_transactions
                 WHERE transaction_date >= (DATE_TRUNC('month', CURRENT_DATE) - ($1 || ' months')::interval)
                 GROUP BY DATE_TRUNC('month', transaction_date)
                 ORDER BY DATE_TRUNC('month', transaction_date) ASC`,
                [monthWindow - 1]
            ),
            db.query(`
                SELECT category, COALESCE(SUM(amount), 0)::numeric(14,2) AS total
                FROM financial_transactions
                WHERE type = 'expense'
                GROUP BY category
                ORDER BY total DESC
            `),
            db.query(`
                SELECT category, COALESCE(SUM(amount), 0)::numeric(14,2) AS total
                FROM financial_transactions
                WHERE type = 'income'
                GROUP BY category
                ORDER BY total DESC
            `),
            db.query(`
                SELECT payment_method AS method, COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::numeric(14,2) AS total
                FROM financial_transactions
                GROUP BY payment_method
                ORDER BY total DESC
            `),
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

        res.json({
            kpis: {
                totalIncome,
                totalExpense,
                netBalance,
                profitMargin,
                currentMonthIncome: parseFloat(kpi.current_month_income),
                currentMonthExpense: parseFloat(kpi.current_month_expense),
                transactionCount: kpi.transaction_count,
                activeCustomers: opsRes.rows[0].active_customers,
                activeMeters: opsRes.rows[0].active_meters,
                unpaidReceivables: parseFloat(opsRes.rows[0].unpaid_receivables),
                leakAlerts: opsRes.rows[0].leak_alerts
            },
            monthlySeries: monthlyRes.rows.map((r) => ({
                month: r.month,
                income: parseFloat(r.income),
                expense: parseFloat(r.expense),
                net: Math.round((parseFloat(r.income) - parseFloat(r.expense)) * 100) / 100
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

    const normalizedType = normalizeTransactionType(type);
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

        // Manipulating reconciled or auto-generated ledger entries is Super Admin ONLY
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

        const nextType = type ? normalizeTransactionType(type) : existing.type;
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
    const sampleRows = [
        {
            Date: '2026-11-01',
            Type: 'Income',
            Category: 'Water Billing',
            Description: 'Zone B Monthly Meter Collections',
            Amount: 78500,
            Reference: 'MPESA-NOV01',
            'Payment Method': 'M-Pesa',
            Status: 'Completed'
        },
        {
            Date: '2026-11-03',
            Type: 'Expense',
            Category: 'Electricity & Pumping',
            Description: 'Main Borehole Pump Electricity Tariff',
            Amount: 32400,
            Reference: 'KPLC-NOV03',
            'Payment Method': 'Bank Transfer',
            Status: 'Completed'
        },
        {
            Date: '2026-11-05',
            Type: 'Expense',
            Category: 'Maintenance & Repairs',
            Description: 'Distribution Valve Replacement',
            Amount: 14500,
            Reference: 'MNT-NOV05',
            'Payment Method': 'Cash',
            Status: 'Completed'
        }
    ];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    XLSX.utils.book_append_sheet(wb, ws, 'Financial_Template');

    if (format === 'csv') {
        const csv = XLSX.utils.sheet_to_csv(ws);
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename="kahungu_finance_template.csv"');
        return res.send(csv);
    }

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="kahungu_finance_template.xlsx"');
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
        const { validRows, errors } = mapAndValidateRows(rows, mapping, req.user.role);

        const totalIncome = validRows.filter((r) => r.type === 'income').reduce((sum, r) => sum + r.amount, 0);
        const totalExpense = validRows.filter((r) => r.type === 'expense').reduce((sum, r) => sum + r.amount, 0);

        res.json({
            filename: req.file.originalname,
            sheetName,
            headers,
            mapping,
            totalRows: rows.length,
            validCount: validRows.length,
            errorCount: errors.length,
            totalIncome: Math.round(totalIncome * 100) / 100,
            totalExpense: Math.round(totalExpense * 100) / 100,
            previewRows: validRows.slice(0, 100),
            rawRows: rows.slice(0, 500),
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
            if (req.body?.mapping) {
                try {
                    customMapping = JSON.parse(req.body.mapping);
                } catch {
                    customMapping = null;
                }
            }
            const mapping = customMapping || detectColumnMapping(headers);
            const { validRows, errors } = mapAndValidateRows(rows, mapping, req.user.role);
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

// Rollback / delete an import batch -> Super Admin ONLY
router.delete('/imports/:batchId', authenticateToken, authorizeRoles('super_admin'), async (req, res) => {
    const batchId = parseInt(req.params.batchId, 10);
    try {
        const existing = await db.query('SELECT * FROM import_batches WHERE batch_id = $1', [batchId]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Import batch not found.' });
        }

        // ON DELETE CASCADE automatically removes associated financial_transactions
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

module.exports = router;
