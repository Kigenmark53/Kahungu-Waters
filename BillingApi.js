require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const { createClient } = require('redis');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
app.use(express.json());

app.use(express.static('public'));

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'kahungu_secret_security_key_2026';

// =========================================================================
// 1. DIRECT NEON CLOUD POSTGRES & LOCAL REDIS CONFIGURATION
// =========================================================================

// Connection pool targeting your Neon Cloud instance directly
const dbPool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false } // Required for secure cloud handshakes
});

// Local memory cache engine configuration
const redisClient = createClient({ 
  url: process.env.REDIS_URL || 'redis://127.0.0.1:6379' 
});

redisClient.on('error', (err) => console.error('❌ Redis Cache Error:', err));

(async () => {
    try {
        await redisClient.connect();
        console.log('🚀 Connected to local Redis Cache successfully.');
        
        const client = await dbPool.connect();
        console.log('☁️ Connected to Cloud Neon PostgreSQL Database natively via PG Pool.');
        client.release();
    } catch (err) {
        console.error('❌ Infrastructure connection failed:', err.message);
    }
})();

// =========================================================================
// SECURITY & AUTHORIZATION MIDDLEWARE LAYER
// =========================================================================

function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Access Denied. No token provided in Authorization header.' });
    }

    try {
        jwt.verify(token, JWT_SECRET, (err, decodedUser) => {
            if (err) {
                return res.status(403).json({ error: 'Access Denied. Your token is invalid or expired.' });
            }
            req.user = decodedUser;
            next();
        });
    } catch (error) {
        return res.status(403).json({ error: 'Access Denied. Your token is invalid or expired.' });
    }
}

function authorizeRoles(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(500).json({ error: 'Security Context Error: Core token authentication must execute first.' });
        }

        if (!allowedRoles.includes(req.user.role)) {
            console.warn(`⚠️ SECURITY ALERT: User ${req.user.username} (Role: ${req.user.role}) attempted unauthorized access.`);
            return res.status(403).json({ 
                error: `Access Denied. Forbidden role permission scope. Requires: [${allowedRoles.join(', ')}]` 
            });
        }

        next();
    };
}

// =========================================================================
// 2. CORE UTILITY SERVICES & METER CALCULATIONS
// =========================================================================

/**
 * POST /api/meter-reading
 * Creates a brand new billing invoice. 
 * Features automatic Redis caching lookup and an historical trend radar for water leak warnings.
 */
app.post('/api/meter-reading', authenticateToken, authorizeRoles('admin', 'reader'), async (req, res) => {
    const { customerId, meterId, currentReading } = req.body;

    if (!customerId || !meterId || currentReading === undefined) {
        return res.status(400).json({ error: 'Missing customerId, meterId, or currentReading.' });
    }

    const redisKey = `meter:${meterId}:last_reading`;
    let previousReading;
    let strategyUsed = '';

    try {
        // --- STEP A: REDIS FAST CACHE CHECK ---
        const cachedReading = await redisClient.get(redisKey);
        
        if (cachedReading !== null) {
            previousReading = parseFloat(cachedReading);
            strategyUsed = 'Cache Hit (Redis)';
        } else {
            // --- STEP B: CACHE MISS -> DIRECT CLOUD NEON LOOKUP ---
            const meterResult = await dbPool.query('SELECT last_reading_value FROM meters WHERE meter_id = $1', [meterId]);

            if (meterResult.rows.length === 0) {
                return res.status(404).json({ error: 'Meter record not found.' });
            }

            previousReading = parseFloat(meterResult.rows[0].last_reading_value);
            strategyUsed = 'Cache Miss / Cloud Neon Sync';
            await redisClient.setEx(redisKey, 3600, previousReading.toString());
        }

        const currentReadingVal = parseFloat(currentReading);
        if (currentReadingVal < previousReading) {
            return res.status(400).json({ error: 'Current reading cannot be lower than the previous reading.' });
        }

        const consumption = currentReadingVal - previousReading;
        
        // --- STEP C: WATER LEAK RADAR DETECTION ---
        let isAnomalous = false;
        let anomalyWarning = null;
        
        const historyResult = await dbPool.query(
            "SELECT consumption FROM invoices WHERE customer_id = $1 AND meter_id = $2 AND status = 'Paid' ORDER BY created_at DESC LIMIT 3",
            [customerId, meterId]
        );

        if (historyResult.rows.length > 0) {
            const sum = historyResult.rows.reduce((acc, row) => acc + parseFloat(row.consumption), 0);
            const historicalAverage = sum / historyResult.rows.length;
            
            if (historicalAverage > 0 && consumption >= (historicalAverage * 2)) {
                isAnomalous = true;
                anomalyWarning = `High Consumption Warning: Current usage (${consumption} units) is significantly higher than your historical average of ${historicalAverage.toFixed(2)} units.`;
            }
        }

        // --- STEP D: TIERED TARIFF CALCULATION (KES) ---
        const standingCharge = 200;
        let consumptionCost = 0;
        let remainingUnits = consumption;

        if (remainingUnits > 10) { consumptionCost += 10 * 45; remainingUnits -= 10; }
        else { consumptionCost += remainingUnits * 45; remainingUnits = 0; }

        if (remainingUnits > 0) {
            if (remainingUnits > 20) { consumptionCost += 20 * 65; remainingUnits -= 20; }
            else { consumptionCost += remainingUnits * 65; remainingUnits = 0; }
        }

        if (remainingUnits > 0) { consumptionCost += remainingUnits * 85; }

        const totalAmount = consumptionCost + standingCharge;

        // --- STEP E: ATOMIC POSTGRESQL TRANSACTION ---
        const dbClient = await dbPool.connect();
        try {
            await dbClient.query('BEGIN');

            const invoiceResult = await dbClient.query(
                `INSERT INTO invoices (customer_id, meter_id, previous_reading, current_reading, consumption, amount_due, status) 
                 VALUES ($1, $2, $3, $4, $5, $6, 'Unpaid') RETURNING invoice_id`,
                [customerId, meterId, previousReading, currentReadingVal, consumption, totalAmount]
            );

            await dbClient.query('UPDATE meters SET last_reading_value = $1 WHERE meter_id = $2', [currentReadingVal, meterId]);
            await dbClient.query('COMMIT');

            // Dispatch simulated SMS alert
            const mockPhone = "+254712345678";
            let smsMessage = `Dear Customer, your water bill for Meter #${meterId} is KES ${totalAmount.toLocaleString()}. Please pay via Paybill 999100.`;
            if (isAnomalous) smsMessage = `⚠️ ALERT: Unusual consumption spike of ${consumption} Units detected on Meter #${meterId}. Please check for internal leaks.`;
            
            sendBillingSMS(mockPhone, smsMessage).catch(err => console.error('SMS Error:', err));

            // Sync fresh snapshot to local Redis cache
            await redisClient.setEx(redisKey, 3600, currentReading.toString());

            res.status(201).json({
                status: 'Success',
                strategy: strategyUsed,
                data: {
                    invoiceId: invoiceResult.rows[0].invoice_id,
                    consumptionUnits: consumption,
                    totalDueKES: totalAmount,
                    leakDetected: isAnomalous
                },
                ...(isAnomalous && { warning: anomalyWarning })
            });
        } catch (txError) {
            await dbClient.query('ROLLBACK');
            throw txError;
        } finally {
            dbClient.release();
        }
    } catch (err) {
        console.error('❌ Error handling meter reading:', err);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

/**
 * POST /api/pay-invoice
 * Manual ledger settlement endpoint. Records the payment transaction and marks the invoice as Paid.
 */
app.post('/api/pay-invoice', async (req, res) => {
    const { invoiceId, transactionRef, amountPaid } = req.body;

    if (!invoiceId || !transactionRef || !amountPaid) {
        return res.status(400).json({ error: 'Missing invoiceId, transactionRef, or amountPaid.' });
    }

    const dbClient = await dbPool.connect();
    try {
        await dbClient.query('BEGIN');

        const invoiceCheck = await dbClient.query('SELECT amount_due, status, meter_id FROM invoices WHERE invoice_id = $1 FOR UPDATE', [invoiceId]);

        if (invoiceCheck.rows.length === 0) {
            await dbClient.query('ROLLBACK');
            return res.status(404).json({ error: 'Invoice record not found.' });
        }

        const invoice = invoiceCheck.rows[0];
        if (invoice.status === 'Paid') {
            await dbClient.query('ROLLBACK');
            return res.status(400).json({ error: 'This invoice has already been fully settled.' });
        }

        if (parseFloat(amountPaid) < parseFloat(invoice.amount_due)) {
            await dbClient.query('ROLLBACK');
            return res.status(400).json({ error: `Insufficient payment. Outstanding balance is KES ${invoice.amount_due}` });
        }

        await dbClient.query('INSERT INTO payments (invoice_id, transaction_reference, amount_paid) VALUES ($1, $2, $3)', [invoiceId, transactionRef, parseFloat(amountPaid)]);
        await dbClient.query("UPDATE invoices SET status = 'Paid' WHERE invoice_id = $1", [invoiceId]);
        await dbClient.query('COMMIT');

        // Clear local Redis cache reading to force clean database sync on next sequence run
        await redisClient.del(`meter:${invoice.meter_id}:last_reading`);

        res.status(200).json({ status: 'Success', message: 'Invoice settled successfully.', data: { invoiceId, transactionRef, newStatus: 'Paid' } });
    } catch (err) {
        await dbClient.query('ROLLBACK');
        console.error('❌ Payment Settlement Error:', err);
        res.status(500).json({ error: 'Internal Server Error processing settlement.' });
    } finally {
        dbClient.release();
    }
});

// =========================================================================
// 3. COMPLETE DATA CRUD OPERATIONS FOR FRONTEND INTEGRATION
// =========================================================================

// --- CUSTOMERS CRUD ---
app.post('/api/customers', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const { fullName, phone } = req.body;
    try {
        const result = await dbPool.query('INSERT INTO customers (full_name, phone) VALUES ($1, $2) RETURNING *', [fullName, phone]);
        res.status(201).json(result.rows[0]);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/customers', authenticateToken, async (req, res) => {
    try {
        const result = await dbPool.query('SELECT * FROM customers ORDER BY customer_id DESC');
        res.status(200).json(result.rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/customers/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const { fullName, phone } = req.body;
    try {
        const result = await dbPool.query('UPDATE customers SET full_name = $1, phone = $2 WHERE customer_id = $3 RETURNING *', [fullName, phone, req.params.id]);
        res.status(200).json(result.rows[0]);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/customers/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        await dbPool.query('DELETE FROM customers WHERE customer_id = $1', [req.params.id]);
        res.status(200).json({ status: 'Success', message: 'Customer account removed.' });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// --- METERS CRUD ---
app.post('/api/meters', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const { meterNumber, customerId, lastReadingValue } = req.body;
    try {
        const result = await dbPool.query('INSERT INTO meters (meter_number, customer_id, last_reading_value) VALUES ($1, $2, $3) RETURNING *', [meterNumber, customerId, lastReadingValue || 0]);
        res.status(201).json(result.rows[0]);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/meters', authenticateToken, async (req, res) => {
    try {
        const result = await dbPool.query('SELECT m.*, c.full_name FROM meters m JOIN customers c ON m.customer_id = c.customer_id');
        res.status(200).json(result.rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/meters/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const { meterNumber, lastReadingValue } = req.body;
    try {
        const result = await dbPool.query('UPDATE meters SET meter_number = $1, last_reading_value = $2 WHERE meter_id = $3 RETURNING *', [meterNumber, lastReadingValue, req.params.id]);
        await redisClient.del(`meter:${req.params.id}:last_reading`); // Flush cache to keep data in sync
        res.status(200).json(result.rows[0]);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/meters/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        await dbPool.query('DELETE FROM meters WHERE meter_id = $1', [req.params.id]);
        await redisClient.del(`meter:${req.params.id}:last_reading`);
        res.status(200).json({ status: 'Success', message: 'Meter record deleted.' });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// --- INVOICES CRUD & SYSTEM AUDITING ---
app.get('/api/admin/invoices', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const { status } = req.query;
    let query = 'SELECT i.*, c.full_name FROM invoices i JOIN customers c ON i.customer_id = c.customer_id';
    const params = [];
    if (status) { query += ' WHERE i.status = $1'; params.push(status); }
    query += ' ORDER BY i.created_at DESC';

    try {
        const ledger = await dbPool.query(query, params);
        const metrics = await dbPool.query(`
            SELECT COALESCE(SUM(amount_due), 0) as total,
                   COALESCE(SUM(CASE WHEN status='Paid' THEN amount_due ELSE 0 END), 0) as paid,
                   COALESCE(SUM(CASE WHEN status='Unpaid' THEN amount_due ELSE 0 END), 0) as unpaid,
                   COUNT(invoice_id) as count FROM invoices
        `);
        const summary = metrics.rows[0];
        res.status(200).json({ status: 'Success', summary, records: ledger.rows });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/invoices/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        await dbPool.query('DELETE FROM invoices WHERE invoice_id = $1', [req.params.id]);
        res.status(200).json({ status: 'Success', message: 'Invoice removed from cloud logs.' });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// =========================================================================
// 4. SECURITY & AUTHENTICATION ENDPOINTS
// =========================================================================

app.post('/api/auth/register', async (req, res) => {
    const { username, password, role } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Username and password fields are required.' });

    try {
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);
        const userRole = role === 'admin' ? 'admin' : 'reader';

        const result = await dbPool.query(
            'INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING user_id, username, role',
            [username, hashedPassword, userRole]
        );
        res.status(201).json({ status: 'Success', user: result.rows[0] });
    } catch (err) {
        if (err.code === '23505') return res.status(400).json({ error: 'Username already exists within the system registry.' });
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body;
    try {
        const result = await dbPool.query('SELECT * FROM users WHERE username = $1', [username]);
        if (result.rows.length === 0) return res.status(401).json({ error: 'Invalid username or password credentials.' });

        const user = result.rows[0];
        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) return res.status(401).json({ error: 'Invalid username or password credentials.' });

        const token = jwt.sign({ userId: user.user_id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '24h' });
        res.status(200).json({ status: 'Success', token });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// =========================================================================
// 5. SIMULATED NOTIFICATION GATEWAY
// =========================================================================

async function sendBillingSMS(phoneNumber, messageContent) {
    console.log(`\n📱 [SMS OUTBOX] -> TO: ${phoneNumber}\n💬 "${messageContent}"\n[ Delivered via SenderID: KAHUNGU_H2O ]\n`);
    return { success: true, messageId: `AT_MSG_${Math.floor(Math.random() * 900000 + 100000)}` };
}

app.listen(PORT, () => {
    console.log(`🚀 Kahungu Direct Billing Engine operating cleanly on port ${PORT}`);
});