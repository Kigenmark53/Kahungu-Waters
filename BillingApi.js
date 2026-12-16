require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
const { createClient } = require('redis');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const XLSX = require('xlsx');
const path = require('path');
const { parseWorkbook, parseReportPdf, buildMonitor, resolveThreshold } = require('./lib/revenue');
const { classifyMeter, summarize, ALLOWED_PHOTO_TYPES } = require('./lib/reconciliation');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
// Meter-payment under-collection threshold (fraction of the average). Default 0.9 = flag below 90%.
const UNDER_COLLECTION_THRESHOLD = resolveThreshold(process.env.UNDER_COLLECTION_THRESHOLD);
const JWT_SECRET = process.env.JWT_SECRET || 'kahungu_secret_security_key_2026';

// =========================================================================
// 1. MYSQL (AIVEN) + REDIS CONFIGURATION
// =========================================================================
function parseDbConfig() {
  if (process.env.DATABASE_URL) {
    try {
      const u = new URL(process.env.DATABASE_URL);
      const sslMode = (u.searchParams.get('ssl-mode') || '').toLowerCase();
      return {
        host: u.hostname,
        port: parseInt(u.port || '3306', 10),
        user: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database: u.pathname.replace(/^\//, '') || 'kahungu_water_db',
        ssl: sslMode === 'disable' ? undefined : { rejectUnauthorized: false },
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        enableKeepAlive: true,
      };
    } catch (e) {
      console.warn('⚠️ Could not parse DATABASE_URL, falling back to MYSQL_* vars:', e.message);
    }
  }
  return {
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: parseInt(process.env.MYSQL_PORT || '3306', 10),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'kahungu_water_db',
    ssl: process.env.MYSQL_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    enableKeepAlive: true,
  };
}

const dbPool = mysql.createPool(parseDbConfig());

// Redis — stays as cache layer (Aiven Redis / Render Key Value / local)
let redisClient = null;
let redisReady = false;
async function initRedis() {
  const url = process.env.REDIS_URL;
  if (!url) { console.log('ℹ️ REDIS_URL not set — running without Redis cache (DB fallback active).'); return; }
  try {
    redisClient = createClient({ url, socket: { reconnectStrategy: (r) => Math.min(r * 500, 5000) } });
    redisClient.on('error', (err) => { redisReady = false; console.error('❌ Redis Cache Error:', err.message); });
    redisClient.on('ready', () => { redisReady = true; console.log('🚀 Connected to Redis Cache.'); });
    await redisClient.connect();
    redisReady = true;
  } catch (err) {
    console.warn('⚠️ Redis unavailable, continuing with MySQL-only mode:', err.message);
    redisClient = null;
  }
}
async function cacheGet(key) { if (!redisClient || !redisReady) return null; try { return await redisClient.get(key); } catch { return null; } }
async function cacheSet(key, val, ttl = 3600) { if (!redisClient || !redisReady) return; try { await redisClient.setEx(key, ttl, String(val)); } catch {} }
async function cacheDel(key) { if (!redisClient || !redisReady) return; try { await redisClient.del(key); } catch {} }

initRedis().then(async () => {
  try {
    const conn = await dbPool.getConnection();
    console.log('☁️ Connected to MySQL (Aiven) successfully.');
    conn.release();
  } catch (err) {
    console.warn('⚠️ MySQL not reachable yet (check DATABASE_URL / Aiven service):', err.message);
  }
});

// =========================================================================
// SECURITY MIDDLEWARE
// =========================================================================
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Access Denied. No token provided.' });
  try {
    jwt.verify(token, JWT_SECRET, (err, decoded) => {
      if (err) return res.status(403).json({ error: 'Access Denied. Token invalid or expired.' });
      req.user = decoded; next();
    });
  } catch { return res.status(403).json({ error: 'Access Denied. Token invalid or expired.' }); }
}
function authorizeRoles(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(500).json({ error: 'Security Context Error: auth must run first.' });
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: `Access Denied. Requires: [${roles.join(', ')}]` });
    next();
  };
}

// =========================================================================
// HELPERS
// =========================================================================
function calcTariff(consumption) {
  const standingCharge = 200;
  let cost = 0, rem = consumption;
  const t1 = Math.min(rem, 10); cost += t1 * 45; rem -= t1;
  const t2 = Math.min(rem, 20); cost += t2 * 65; rem -= t2;
  if (rem > 0) cost += rem * 85;
  return cost + standingCharge;
}
function num(v, d = 0) { const n = parseFloat(v); return Number.isFinite(n) ? n : d; }
function str(v) { return v == null ? '' : String(v).trim(); }

// =========================================================================
// HEALTH
// =========================================================================
app.get('/health', (req, res) => res.json({ status: 'ok', service: 'kahungu-waters', time: new Date().toISOString(), redis: redisReady }));
app.get('/api/health', async (req, res) => {
  let db = false;
  try { const c = await dbPool.getConnection(); await c.ping(); c.release(); db = true; } catch {}
  res.json({ status: 'ok', db, redis: redisReady });
});

// =========================================================================
// 2. METER READING + BILLING (Redis cache + leak radar + tariff)
// =========================================================================
app.post('/api/meter-reading', authenticateToken, authorizeRoles('admin', 'reader', 'accountant'), async (req, res) => {
  const { customerId, meterId, currentReading } = req.body;
  if (!customerId || !meterId || currentReading === undefined)
    return res.status(400).json({ error: 'Missing customerId, meterId, or currentReading.' });

  const redisKey = `meter:${meterId}:last_reading`;
  let previousReading, strategyUsed = '';
  try {
    const cached = await cacheGet(redisKey);
    if (cached !== null) { previousReading = parseFloat(cached); strategyUsed = 'Cache Hit (Redis)'; }
    else {
      const [rows] = await dbPool.query('SELECT last_reading_value FROM meters WHERE meter_id = ?', [meterId]);
      if (!rows.length) return res.status(404).json({ error: 'Meter record not found.' });
      previousReading = parseFloat(rows[0].last_reading_value);
      strategyUsed = 'Cache Miss / MySQL Sync';
      await cacheSet(redisKey, previousReading, 3600);
    }
    const currentVal = parseFloat(currentReading);
    if (currentVal < previousReading) return res.status(400).json({ error: 'Current reading cannot be lower than previous reading.' });
    const consumption = currentVal - previousReading;

    // Leak radar: compare to last 3 paid invoices
    let isAnomalous = false, anomalyWarning = null;
    const [hist] = await dbPool.query(
      "SELECT consumption FROM invoices WHERE customer_id = ? AND meter_id = ? AND status = 'Paid' ORDER BY created_at DESC LIMIT 3",
      [customerId, meterId]
    );
    if (hist.length) {
      const avg = hist.reduce((a, r) => a + parseFloat(r.consumption), 0) / hist.length;
      if (avg > 0 && consumption >= avg * 2) {
        isAnomalous = true;
        anomalyWarning = `High Consumption Warning: ${consumption} units vs historical avg ${avg.toFixed(2)} units. Possible leak.`;
      }
    }
    const totalAmount = calcTariff(consumption);
    const conn = await dbPool.getConnection();
    try {
      await conn.beginTransaction();
      const [inv] = await conn.query(
        `INSERT INTO invoices (customer_id, meter_id, previous_reading, current_reading, consumption, amount_due, status, is_anomalous)
         VALUES (?,?,?,?,?,?, 'Unpaid', ?)`,
        [customerId, meterId, previousReading, currentVal, consumption, totalAmount, isAnomalous ? 1 : 0]
      );
      await conn.query('UPDATE meters SET last_reading_value = ? WHERE meter_id = ?', [currentVal, meterId]);
      await conn.query('INSERT INTO meter_readings (meter_id, customer_id, reading_value, source) VALUES (?,?,?,?)', [meterId, customerId, currentVal, 'manual']);
      await conn.commit();
      sendBillingSMS('+254712345678', `Dear Customer, your water bill for Meter #${meterId} is KES ${totalAmount.toLocaleString()}. Pay via Paybill 999100.`);
      await cacheSet(redisKey, currentVal, 3600);
      res.status(201).json({ status: 'Success', strategy: strategyUsed, data: { invoiceId: inv.insertId, consumptionUnits: consumption, totalDueKES: totalAmount, leakDetected: isAnomalous }, ...(isAnomalous && { warning: anomalyWarning }) });
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  } catch (err) { console.error('❌ meter-reading:', err); res.status(500).json({ error: 'Internal Server Error' }); }
});

// =========================================================================
// 3. PAYMENTS
// =========================================================================
app.post('/api/pay-invoice', async (req, res) => {
  const { invoiceId, transactionRef, amountPaid, paymentMethod } = req.body;
  if (!invoiceId || !transactionRef || !amountPaid) return res.status(400).json({ error: 'Missing invoiceId, transactionRef, or amountPaid.' });
  const conn = await dbPool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT amount_due, status, meter_id FROM invoices WHERE invoice_id = ? FOR UPDATE', [invoiceId]);
    if (!rows.length) { await conn.rollback(); return res.status(404).json({ error: 'Invoice not found.' }); }
    const inv = rows[0];
    if (inv.status === 'Paid') { await conn.rollback(); return res.status(400).json({ error: 'Invoice already settled.' }); }
    if (parseFloat(amountPaid) < parseFloat(inv.amount_due)) { await conn.rollback(); return res.status(400).json({ error: `Insufficient payment. Outstanding: KES ${inv.amount_due}` }); }
    await conn.query('INSERT INTO payments (invoice_id, transaction_reference, amount_paid, payment_method) VALUES (?,?,?,?)',
      [invoiceId, transactionRef, parseFloat(amountPaid), paymentMethod || 'M-Pesa']);
    await conn.query("UPDATE invoices SET status = 'Paid' WHERE invoice_id = ?", [invoiceId]);
    await conn.commit();
    await cacheDel(`meter:${inv.meter_id}:last_reading`);
    res.status(200).json({ status: 'Success', message: 'Invoice settled.', data: { invoiceId, transactionRef, newStatus: 'Paid' } });
  } catch (err) { try { await conn.rollback(); } catch {} console.error('❌ pay-invoice:', err); res.status(500).json({ error: 'Internal Server Error' }); }
  finally { conn.release(); }
});

// =========================================================================
// 4. CUSTOMERS / METERS / INVOICES CRUD
// =========================================================================
app.post('/api/customers', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  const { fullName, phone, email, address, accountNumber } = req.body;
  if (!fullName || !phone) return res.status(400).json({ error: 'fullName and phone are required.' });
  try {
    const [r] = await dbPool.query('INSERT INTO customers (full_name, phone, email, address, account_number) VALUES (?,?,?,?,?)',
      [fullName, phone, email || null, address || null, accountNumber || null]);
    const [rows] = await dbPool.query('SELECT * FROM customers WHERE customer_id = ?', [r.insertId]);
    res.status(201).json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.get('/api/customers', authenticateToken, async (req, res) => {
  try { const [rows] = await dbPool.query('SELECT * FROM customers ORDER BY customer_id DESC'); res.json(rows); }
  catch (err) { res.status(500).json({ error: err.message }); }
});
app.put('/api/customers/:id', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  const { fullName, phone, email, address, accountNumber, status } = req.body;
  try {
    await dbPool.query('UPDATE customers SET full_name=?, phone=?, email=?, address=?, account_number=?, status=? WHERE customer_id=?',
      [fullName, phone, email || null, address || null, accountNumber || null, status || 'active', req.params.id]);
    const [rows] = await dbPool.query('SELECT * FROM customers WHERE customer_id = ?', [req.params.id]);
    res.json(rows[0] || { error: 'Not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.delete('/api/customers/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try { await dbPool.query('DELETE FROM customers WHERE customer_id = ?', [req.params.id]); res.json({ status: 'Success', message: 'Customer removed.' }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/meters', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { meterNumber, customerId, lastReadingValue } = req.body;
  if (!meterNumber) return res.status(400).json({ error: 'meterNumber is required.' });
  try {
    const [r] = await dbPool.query('INSERT INTO meters (meter_number, customer_id, last_reading_value) VALUES (?,?,?)',
      [meterNumber, customerId || null, lastReadingValue || 0]);
    const [rows] = await dbPool.query('SELECT * FROM meters WHERE meter_id = ?', [r.insertId]);
    res.status(201).json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.get('/api/meters', authenticateToken, async (req, res) => {
  try {
    const [rows] = await dbPool.query('SELECT m.*, c.full_name FROM meters m LEFT JOIN customers c ON m.customer_id = c.customer_id ORDER BY m.meter_id DESC');
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.put('/api/meters/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { meterNumber, lastReadingValue, status } = req.body;
  try {
    await dbPool.query('UPDATE meters SET meter_number=?, last_reading_value=?, status=? WHERE meter_id=?',
      [meterNumber, lastReadingValue, status || 'active', req.params.id]);
    await cacheDel(`meter:${req.params.id}:last_reading`);
    const [rows] = await dbPool.query('SELECT * FROM meters WHERE meter_id = ?', [req.params.id]);
    res.json(rows[0] || { error: 'Not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.delete('/api/meters/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try { await dbPool.query('DELETE FROM meters WHERE meter_id = ?', [req.params.id]); await cacheDel(`meter:${req.params.id}:last_reading`); res.json({ status: 'Success', message: 'Meter deleted.' }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/admin/invoices', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  const { status } = req.query;
  try {
    let q = 'SELECT i.*, c.full_name, m.meter_number FROM invoices i JOIN customers c ON i.customer_id = c.customer_id JOIN meters m ON i.meter_id = m.meter_id';
    const params = [];
    if (status) { q += ' WHERE i.status = ?'; params.push(status); }
    q += ' ORDER BY i.created_at DESC';
    const [ledger] = await dbPool.query(q, params);
    const [m] = await dbPool.query(`SELECT COALESCE(SUM(amount_due),0) AS total, COALESCE(SUM(CASE WHEN status='Paid' THEN amount_due ELSE 0 END),0) AS paid,
      COALESCE(SUM(CASE WHEN status='Unpaid' THEN amount_due ELSE 0 END),0) AS unpaid, COUNT(*) AS count FROM invoices`);
    res.json({ status: 'Success', summary: m[0], records: ledger });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.delete('/api/invoices/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try { await dbPool.query('DELETE FROM invoices WHERE invoice_id = ?', [req.params.id]); res.json({ status: 'Success', message: 'Invoice removed.' }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// =========================================================================
// 5. WATER USAGE MONITORING
// =========================================================================
app.get('/api/stats/overview', authenticateToken, async (req, res) => {
  try {
    const [[cust]] = await dbPool.query('SELECT COUNT(*) AS total FROM customers');
    const [[mtr]] = await dbPool.query('SELECT COUNT(*) AS total FROM meters');
    const [[inv]] = await dbPool.query(`SELECT COUNT(*) AS total, COALESCE(SUM(consumption),0) AS totalConsumption,
      COALESCE(SUM(amount_due),0) AS totalBilled FROM invoices`);
    const [[pay]] = await dbPool.query(`SELECT COALESCE(SUM(amount_paid),0) AS collected FROM payments`);
    const [[unpaid]] = await dbPool.query(`SELECT COUNT(*) AS total FROM invoices WHERE status='Unpaid'`);
    const [[leaks]] = await dbPool.query(`SELECT COUNT(*) AS total FROM invoices WHERE is_anomalous=1`);
    const [[exp]] = await dbPool.query(`SELECT COALESCE(SUM(amount),0) AS total FROM expenses`);
    const collected = parseFloat(pay.collected || 0), billed = parseFloat(inv.totalBilled || 0);
    res.json({
      customers: cust.total, meters: mtr.total, invoices: inv.total, unpaidInvoices: unpaid.total,
      totalConsumption: parseFloat(inv.totalConsumption || 0), totalBilled: billed, collected,
      outstanding: Math.max(billed - collected, 0),
      collectionRate: billed ? Math.round((collected / billed) * 100) : 0,
      leakAlerts: leaks.total, expenses: parseFloat(exp.total || 0),
      netBalance: collected - parseFloat(exp.total || 0),
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/stats/usage-trend', authenticateToken, async (req, res) => {
  try {
    const [daily] = await dbPool.query(`SELECT DATE(created_at) AS day, COALESCE(SUM(consumption),0) AS consumption, COALESCE(SUM(amount_due),0) AS revenue
      FROM invoices WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) GROUP BY DATE(created_at) ORDER BY day ASC`);
    const [monthly] = await dbPool.query(`SELECT DATE_FORMAT(created_at,'%Y-%m') AS month, COALESCE(SUM(consumption),0) AS consumption, COALESCE(SUM(amount_due),0) AS revenue
      FROM invoices WHERE created_at >= DATE_SUB(NOW(), INTERVAL 12 MONTH) GROUP BY DATE_FORMAT(created_at,'%Y-%m') ORDER BY month ASC`);
    res.json({ daily, monthly });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/stats/top-consumers', authenticateToken, async (req, res) => {
  try {
    const [rows] = await dbPool.query(`SELECT c.customer_id, c.full_name, c.phone, m.meter_number,
      COALESCE(SUM(i.consumption),0) AS totalConsumption, COALESCE(SUM(i.amount_due),0) AS totalBilled, COUNT(i.invoice_id) AS invoiceCount
      FROM customers c LEFT JOIN meters m ON m.customer_id = c.customer_id LEFT JOIN invoices i ON i.customer_id = c.customer_id
      GROUP BY c.customer_id, m.meter_number ORDER BY totalConsumption DESC LIMIT 10`);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/stats/leak-alerts', authenticateToken, async (req, res) => {
  try {
    const [rows] = await dbPool.query(`SELECT i.*, c.full_name, m.meter_number FROM invoices i
      JOIN customers c ON i.customer_id = c.customer_id JOIN meters m ON i.meter_id = m.meter_id
      WHERE i.is_anomalous = 1 ORDER BY i.created_at DESC LIMIT 20`);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/stats/meter/:id/history', authenticateToken, async (req, res) => {
  try {
    const [rows] = await dbPool.query(`SELECT * FROM meter_readings WHERE meter_id = ? ORDER BY reading_date DESC LIMIT 50`, [req.params.id]);
    const [invs] = await dbPool.query(`SELECT * FROM invoices WHERE meter_id = ? ORDER BY created_at DESC LIMIT 20`, [req.params.id]);
    res.json({ readings: rows, invoices: invs });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// =========================================================================
// 6. FINANCIAL MANAGEMENT
// =========================================================================
app.get('/api/finance/summary', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  try {
    const [[billed]] = await dbPool.query(`SELECT COALESCE(SUM(amount_due),0) AS v FROM invoices`);
    const [[collected]] = await dbPool.query(`SELECT COALESCE(SUM(amount_paid),0) AS v FROM payments`);
    const [[expenses]] = await dbPool.query(`SELECT COALESCE(SUM(amount),0) AS v FROM expenses`);
    const [byMethod] = await dbPool.query(`SELECT payment_method, COALESCE(SUM(amount_paid),0) AS total, COUNT(*) AS count FROM payments GROUP BY payment_method`);
    const [monthly] = await dbPool.query(`SELECT DATE_FORMAT(created_at,'%Y-%m') AS month, COALESCE(SUM(amount_due),0) AS billed FROM invoices
      WHERE created_at >= DATE_SUB(NOW(), INTERVAL 6 MONTH) GROUP BY DATE_FORMAT(created_at,'%Y-%m') ORDER BY month ASC`);
    const [monthlyExp] = await dbPool.query(`SELECT DATE_FORMAT(expense_date,'%Y-%m') AS month, COALESCE(SUM(amount),0) AS expenses FROM expenses
      WHERE expense_date >= DATE_SUB(NOW(), INTERVAL 6 MONTH) GROUP BY DATE_FORMAT(expense_date,'%Y-%m') ORDER BY month ASC`);
    const b = parseFloat(billed.v || 0), c = parseFloat(collected.v || 0), e = parseFloat(expenses.v || 0);
    res.json({ totalBilled: b, totalCollected: c, outstanding: Math.max(b - c, 0), totalExpenses: e, netProfit: c - e,
      collectionRate: b ? Math.round((c / b) * 100) : 0, byMethod, monthly, monthlyExpenses: monthlyExp });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/finance/payments', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  try {
    const [rows] = await dbPool.query(`SELECT p.*, i.customer_id, c.full_name, m.meter_number FROM payments p
      JOIN invoices i ON p.invoice_id = i.invoice_id JOIN customers c ON i.customer_id = c.customer_id JOIN meters m ON i.meter_id = m.meter_id
      ORDER BY p.created_at DESC LIMIT 100`);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/finance/expenses', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  try { const [rows] = await dbPool.query('SELECT * FROM expenses ORDER BY expense_date DESC'); res.json(rows); }
  catch (err) { res.status(500).json({ error: err.message }); }
});
app.post('/api/finance/expenses', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  const { category, description, amount, expenseDate } = req.body;
  if (!description || !amount) return res.status(400).json({ error: 'description and amount required.' });
  try {
    const [r] = await dbPool.query('INSERT INTO expenses (category, description, amount, expense_date, created_by) VALUES (?,?,?,?,?)',
      [category || 'Operations', description, amount, expenseDate || new Date().toISOString().slice(0, 10), req.user.username]);
    const [rows] = await dbPool.query('SELECT * FROM expenses WHERE expense_id = ?', [r.insertId]);
    res.status(201).json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});
app.delete('/api/finance/expenses/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try { await dbPool.query('DELETE FROM expenses WHERE expense_id = ?', [req.params.id]); res.json({ status: 'Success' }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// =========================================================================
// 7. EXCEL IMPORT (customers / invoices / payments / expenses)
// =========================================================================
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

async function findOrCreateCustomer(conn, fullName, phone, email, address) {
  const name = str(fullName), ph = str(phone);
  if (!name && !ph) return null;
  if (ph) {
    const [r] = await conn.query('SELECT customer_id FROM customers WHERE phone = ? LIMIT 1', [ph]);
    if (r.length) return r[0].customer_id;
  }
  if (name) {
    const [r] = await conn.query('SELECT customer_id FROM customers WHERE full_name = ? LIMIT 1', [name]);
    if (r.length) return r[0].customer_id;
  }
  const [ins] = await conn.query('INSERT INTO customers (full_name, phone, email, address) VALUES (?,?,?,?)',
    [name || 'Unknown', ph || '0000000000', str(email) || null, str(address) || null]);
  return ins.insertId;
}
async function findOrCreateMeter(conn, meterNumber, customerId) {
  const num = str(meterNumber);
  if (!num) return null;
  const [r] = await conn.query('SELECT meter_id FROM meters WHERE meter_number = ? LIMIT 1', [num]);
  if (r.length) return r[0].meter_id;
  const [ins] = await conn.query('INSERT INTO meters (meter_number, customer_id, last_reading_value) VALUES (?,?,0)', [num, customerId || null]);
  return ins.insertId;
}

app.post('/api/finance/import', authenticateToken, authorizeRoles('admin', 'accountant'), upload.single('file'), async (req, res) => {
  const type = (req.query.type || 'invoices').toLowerCase();
  if (!req.file) return res.status(400).json({ error: 'No file uploaded. Use field name "file".' });
  if (!['customers', 'invoices', 'payments', 'expenses', 'analysis'].includes(type)) return res.status(400).json({ error: 'type must be analysis|customers|invoices|payments|expenses' });
  if (type === 'analysis') return importAnalysis(req, res);
  let rows = [];
  try {
    const wb = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
  } catch (e) { return res.status(400).json({ error: 'Could not parse Excel file: ' + e.message }); }

  let conn, inserted = 0, updated = 0, skipped = 0; const errors = [];
  try {
    conn = await dbPool.getConnection();
    await conn.beginTransaction();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]; const line = i + 2;
      try {
        if (type === 'customers') {
          const fullName = str(r.full_name || r.name || r.customer_name);
          const phone = str(r.phone || r.phone_number);
          if (!fullName) { skipped++; errors.push(`Row ${line}: missing full_name`); continue; }
          const cid = await findOrCreateCustomer(conn, fullName, phone, r.email, r.address);
          if (cid) inserted++; else skipped++;
        } else if (type === 'invoices') {
          const cid = await findOrCreateCustomer(conn, r.full_name || r.customer_name || r.name, r.phone, r.email, r.address);
          const mid = await findOrCreateMeter(conn, r.meter_number || r.meter || r.serial_number, cid);
          if (!cid || !mid) { skipped++; errors.push(`Row ${line}: missing customer/meter`); continue; }
          let prev = num(r.previous_reading, 0), curr = num(r.current_reading, prev);
          if (curr < prev) { skipped++; errors.push(`Row ${line}: current < previous`); continue; }
          const consumption = num(r.consumption, curr - prev);
          const amount = r.amount_due ? num(r.amount_due) : calcTariff(consumption);
          const status = ['Paid', 'Unpaid', 'Partial', 'Overdue'].includes(str(r.status)) ? str(r.status) : 'Unpaid';
          await conn.query(`INSERT INTO invoices (customer_id, meter_id, previous_reading, current_reading, consumption, amount_due, status, due_date)
            VALUES (?,?,?,?,?,?,?,?)`, [cid, mid, prev, curr, consumption, amount, status, r.due_date || null]);
          await conn.query('UPDATE meters SET last_reading_value = ? WHERE meter_id = ?', [curr, mid]);
          await conn.query('INSERT INTO meter_readings (meter_id, customer_id, reading_value, source) VALUES (?,?,?,?)', [mid, cid, curr, 'import']);
          inserted++;
        } else if (type === 'payments') {
          const ref = str(r.transaction_reference || r.transaction_ref || r.reference);
          const amt = num(r.amount_paid || r.amount);
          let invoiceId = parseInt(r.invoice_id || 0, 10);
          if (!invoiceId && (r.meter_number || r.customer_name || r.full_name)) {
            const [q] = await conn.query(`SELECT i.invoice_id FROM invoices i JOIN customers c ON i.customer_id=c.customer_id JOIN meters m ON i.meter_id=m.meter_id
              WHERE (m.meter_number=? OR c.full_name=?) AND i.status!='Paid' ORDER BY i.created_at DESC LIMIT 1`,
              [str(r.meter_number), str(r.customer_name || r.full_name)]);
            if (q.length) invoiceId = q[0].invoice_id;
          }
          if (!invoiceId || !ref || !amt) { skipped++; errors.push(`Row ${line}: missing invoice_id/transaction_reference/amount_paid`); continue; }
          await conn.query('INSERT INTO payments (invoice_id, transaction_reference, amount_paid, payment_method, payment_date) VALUES (?,?,?,?,?)',
            [invoiceId, ref, amt, str(r.payment_method) || 'M-Pesa', r.payment_date || null]);
          await conn.query("UPDATE invoices SET status='Paid' WHERE invoice_id=?", [invoiceId]);
          inserted++;
        } else if (type === 'expenses') {
          const desc = str(r.description || r.name);
          const amt = num(r.amount);
          if (!desc || !amt) { skipped++; errors.push(`Row ${line}: missing description/amount`); continue; }
          await conn.query('INSERT INTO expenses (category, description, amount, expense_date, created_by) VALUES (?,?,?,?,?)',
            [str(r.category) || 'Operations', desc, amt, r.expense_date || r.date || new Date().toISOString().slice(0, 10), req.user.username]);
          inserted++;
        }
      } catch (e) { skipped++; errors.push(`Row ${line}: ${e.message}`); }
    }
    const [batch] = await conn.query('INSERT INTO import_batches (import_type, filename, rows_total, rows_inserted, rows_skipped, imported_by) VALUES (?,?,?,?,?,?)',
      [type, req.file.originalname, rows.length, inserted, skipped, req.user.username]);
    await conn.commit();
    // Flush meter caches after bulk import
    try { if (redisClient && redisReady) { const keys = await redisClient.keys('meter:*:last_reading'); if (keys.length) await redisClient.del(keys); } } catch {}
    res.json({ status: 'Success', batchId: batch.insertId, type, total: rows.length, inserted, updated, skipped, errors: errors.slice(0, 50) });
  } catch (err) { try { if (conn) await conn.rollback(); } catch {} console.error('❌ import:', err); res.status(500).json({ error: err.message }); }
  finally { if (conn) conn.release(); }
});

app.get('/api/finance/imports', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  try { const [rows] = await dbPool.query('SELECT * FROM import_batches ORDER BY created_at DESC LIMIT 50'); res.json(rows); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// =========================================================================
// 7b. SALES ANALYSIS IMPORT (Analysis workbook or Sales & Quarterly PDF)
//     Auto-detects Month tables, quarter blocks and PDF report rows.
// =========================================================================
async function importAnalysis(req, res) {
  const startYear = parseInt(req.query.startYear, 10) || null;
  const filename = req.file.originalname || 'analysis';
  const isPdf = /pdf/i.test(req.file.mimetype || '') || /\.pdf$/i.test(filename);
  let parsed;
  try {
    parsed = isPdf ? await parseReportPdf(req.file.buffer) : parseWorkbook(XLSX, req.file.buffer, { startYear });
  } catch (e) { return res.status(400).json({ error: 'Could not read file: ' + e.message }); }

  if (!parsed.monthly.length && !parsed.quarterly.length) {
    return res.status(400).json({ error: 'No revenue data detected. Expected a "Month" header with Direct sales / New connections / Meter payment columns, and/or "Q1 2024"-style quarter headers.', warnings: parsed.warnings });
  }

  let conn;
  try {
    conn = await dbPool.getConnection();
    await conn.beginTransaction();
    for (const m of parsed.monthly) {
      await conn.query(`INSERT INTO monthly_revenue (period_year, period_month, direct_sales, new_connections, meter_payment, source)
        VALUES (?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE direct_sales = COALESCE(VALUES(direct_sales), direct_sales),
          new_connections = COALESCE(VALUES(new_connections), new_connections),
          meter_payment = COALESCE(VALUES(meter_payment), meter_payment), source = VALUES(source)`,
        [m.period_year, m.period_month, m.direct_sales, m.new_connections, m.meter_payment, filename]);
    }
    for (const q of parsed.quarterly) {
      await conn.query(`INSERT INTO quarterly_reports (period_year, quarter, direct_sales, new_connections, meter_payment, source)
        VALUES (?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE direct_sales = COALESCE(VALUES(direct_sales), direct_sales),
          new_connections = COALESCE(VALUES(new_connections), new_connections),
          meter_payment = COALESCE(VALUES(meter_payment), meter_payment), source = VALUES(source)`,
        [q.period_year, q.quarter, q.direct_sales, q.new_connections, q.meter_payment, filename]);
    }
    const total = parsed.monthly.length + parsed.quarterly.length;
    const [batch] = await conn.query('INSERT INTO import_batches (import_type, filename, rows_total, rows_inserted, rows_skipped, imported_by) VALUES (?,?,?,?,?,?)',
      ['analysis', filename, total, total, 0, req.user.username]);
    await conn.commit();
    const years = [...new Set([...parsed.monthly, ...parsed.quarterly].map((r) => r.period_year))].sort();
    res.json({
      status: 'Success', batchId: batch.insertId, type: 'analysis', format: parsed.format,
      total, inserted: total, updated: 0, skipped: 0, errors: [],
      detected: { monthlyRows: parsed.monthly.length, quarterlyRows: parsed.quarterly.length, years, ...parsed.stats },
      warnings: parsed.warnings,
    });
  } catch (err) {
    try { await conn.rollback(); } catch {}
    console.error('❌ analysis import:', err);
    res.status(500).json({ error: err.message });
  } finally { if (conn) conn.release(); }
}

// =========================================================================
// 7c. REVENUE + METER-PAYMENT UNDER-COLLECTION MONITOR
// =========================================================================
app.get('/api/revenue/monthly', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  try { const [rows] = await dbPool.query('SELECT * FROM monthly_revenue ORDER BY period_year, period_month'); res.json(rows); }
  catch (err) { res.status(500).json({ error: err.message }); }
});
app.get('/api/revenue/quarterly', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  try { const [rows] = await dbPool.query('SELECT * FROM quarterly_reports ORDER BY period_year, quarter'); res.json(rows); }
  catch (err) { res.status(500).json({ error: err.message }); }
});
app.get('/api/revenue/monitor', authenticateToken, authorizeRoles('admin', 'accountant'), async (req, res) => {
  const threshold = req.query.threshold !== undefined ? resolveThreshold(req.query.threshold) : UNDER_COLLECTION_THRESHOLD;
  try {
    const [monthly] = await dbPool.query('SELECT * FROM monthly_revenue ORDER BY period_year, period_month');
    const [quarterly] = await dbPool.query('SELECT * FROM quarterly_reports ORDER BY period_year, quarter');
    res.json(buildMonitor(monthly, quarterly, threshold));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// =========================================================================
// 7d. METER GAUGE PHOTOS + RECONCILIATION
//     Camera/gallery photo per meter, optional gauge reading, compared with
//     the recorded reading and the client it is allocated to.
// =========================================================================
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.post('/api/meters/:id/photos', authenticateToken, authorizeRoles('admin', 'reader', 'accountant'), (req, res, next) => {
  photoUpload.single('photo')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Photo is larger than 5 MB.' : err.message });
    next();
  });
}, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No photo uploaded. Use field name "photo".' });
  if (!ALLOWED_PHOTO_TYPES.includes(req.file.mimetype)) return res.status(415).json({ error: 'Photo must be JPEG, PNG or WebP.' });
  const raw = req.body.gauge_reading;
  const gauge = raw === undefined || raw === '' ? null : parseFloat(raw);
  if (gauge !== null && !Number.isFinite(gauge)) return res.status(400).json({ error: 'gauge_reading must be a number.' });
  try {
    const [m] = await dbPool.query('SELECT meter_id FROM meters WHERE meter_id = ?', [req.params.id]);
    if (!m.length) return res.status(404).json({ error: 'Meter not found.' });
    const [r] = await dbPool.query(`INSERT INTO meter_photos (meter_id, mime_type, image_data, size_bytes, gauge_reading, note, captured_by)
      VALUES (?,?,?,?,?,?,?)`, [req.params.id, req.file.mimetype, req.file.buffer, req.file.size, gauge, str(req.body.note).slice(0, 255) || null, req.user.username]);
    res.status(201).json({ status: 'Success', photoId: r.insertId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/meters/:id/photos', authenticateToken, async (req, res) => {
  try {
    const [rows] = await dbPool.query(`SELECT photo_id, meter_id, mime_type, size_bytes, gauge_reading, note, captured_by, captured_at
      FROM meter_photos WHERE meter_id = ? ORDER BY captured_at DESC, photo_id DESC LIMIT 50`, [req.params.id]);
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/photos/:id', authenticateToken, async (req, res) => {
  try {
    const [rows] = await dbPool.query('SELECT mime_type, image_data FROM meter_photos WHERE photo_id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Photo not found.' });
    res.set('Content-Type', rows[0].mime_type);
    res.set('Cache-Control', 'private, max-age=3600');
    res.send(rows[0].image_data);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/photos/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try { await dbPool.query('DELETE FROM meter_photos WHERE photo_id = ?', [req.params.id]); res.json({ status: 'Success' }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/reconciliation', authenticateToken, async (req, res) => {
  try {
    const [rows] = await dbPool.query(`SELECT m.meter_id, m.meter_number, m.last_reading_value, m.status AS meter_status,
        c.customer_id, c.full_name, c.phone,
        (SELECT COUNT(*) FROM meter_photos mp WHERE mp.meter_id = m.meter_id) AS photo_count,
        lp.photo_id, lp.captured_at, lp.gauge_reading, lp.note, lp.captured_by
      FROM meters m
      LEFT JOIN customers c ON c.customer_id = m.customer_id
      LEFT JOIN meter_photos lp ON lp.photo_id = (SELECT p2.photo_id FROM meter_photos p2 WHERE p2.meter_id = m.meter_id
        ORDER BY p2.captured_at DESC, p2.photo_id DESC LIMIT 1)
      ORDER BY m.meter_number`);
    const now = new Date();
    const items = rows.map((r) => {
      const photo = r.photo_id ? { captured_at: r.captured_at, gauge_reading: r.gauge_reading } : null;
      const check = classifyMeter({ last_reading_value: r.last_reading_value }, photo, { now });
      return {
        meterId: r.meter_id, meterNumber: r.meter_number, meterStatus: r.meter_status,
        recordedReading: parseFloat(r.last_reading_value),
        customerId: r.customer_id, customerName: r.full_name, phone: r.phone,
        photoCount: Number(r.photo_count || 0),
        latestPhoto: r.photo_id ? { photoId: r.photo_id, capturedAt: r.captured_at, gaugeReading: r.gauge_reading === null ? null : parseFloat(r.gauge_reading), note: r.note, capturedBy: r.captured_by } : null,
        ...check,
      };
    });
    res.json({ summary: summarize(items), items });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// =========================================================================
// 8. AUTH
// =========================================================================
app.post('/api/auth/register', async (req, res) => {
  const { username, password, role } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required.' });
  try {
    const hash = await bcrypt.hash(password, 10);
    const userRole = ['admin', 'reader', 'accountant'].includes(role) ? role : 'reader';
    const [r] = await dbPool.query('INSERT INTO users (username, password_hash, role) VALUES (?,?,?)', [username, hash, userRole]);
    const [rows] = await dbPool.query('SELECT user_id, username, role FROM users WHERE user_id = ?', [r.insertId]);
    res.status(201).json({ status: 'Success', user: rows[0] });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(400).json({ error: 'Username already exists.' });
    res.status(500).json({ error: err.message });
  }
});
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  try {
    const [rows] = await dbPool.query('SELECT * FROM users WHERE username = ?', [username]);
    if (!rows.length) return res.status(401).json({ error: 'Invalid username or password.' });
    const user = rows[0];
    if (!await bcrypt.compare(password, user.password_hash)) return res.status(401).json({ error: 'Invalid username or password.' });
    const token = jwt.sign({ userId: user.user_id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '24h' });
    res.json({ status: 'Success', token });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// =========================================================================
// 9. SMS (simulated — swap for Africa's Talking / Twilio)
// =========================================================================
async function sendBillingSMS(phoneNumber, messageContent) {
  console.log(`\n📱 [SMS OUTBOX] -> TO: ${phoneNumber}\n💬 "${messageContent}"\n[ SenderID: KAHUNGU_H2O ]\n`);
  return { success: true, messageId: `AT_MSG_${Math.floor(Math.random() * 900000 + 100000)}` };
}

app.listen(PORT, '0.0.0.0', () => console.log(`🚀 Kahungu Waters API running on port ${PORT} (MySQL/Aiven + Redis)`));
