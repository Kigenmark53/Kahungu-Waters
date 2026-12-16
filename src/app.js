const path = require('path');
const express = require('express');
const db = require('./config/db');
const cache = require('./config/cache');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const customerRoutes = require('./routes/customers');
const meterRoutes = require('./routes/meters');
const billingRoutes = require('./routes/billing');
const financeRoutes = require('./routes/finance');
const logRoutes = require('./routes/logs');
const revenueRoutes = require('./routes/revenue');
const reconciliationRoutes = require('./routes/reconciliation');

function createApp() {
    const app = express();
    app.set('trust proxy', 1);

    // Security headers compatible with cloud proxies & preview iframes
    app.use((req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        next();
    });

    app.use(express.json({ limit: '5mb' }));
    app.use(express.urlencoded({ extended: true }));

    // Ensure DB is initialized lazily on first request (critical for Vercel serverless cold starts)
    app.use('/api', async (req, res, next) => {
        try {
            await db.initDb();
            next();
        } catch (err) {
            console.error('Database initialization failure:', err);
            res.status(503).json({ error: 'Database connection unavailable.' });
        }
    });

    // Health check endpoint for deployment platforms (Vercel, Render, Fly, Docker)
    app.get('/api/health', async (req, res) => {
        try {
            await db.query('SELECT 1');
            res.json({
                status: 'ok',
                service: 'Kahungu Water Supplies API',
                dbMode: db.getDbMode(),
                cacheMode: cache.getCacheMode(),
                timestamp: new Date().toISOString()
            });
        } catch (err) {
            res.status(503).json({
                status: 'degraded',
                error: err.message
            });
        }
    });

    // API Routes
    app.use('/api/auth', authRoutes);
    app.use('/api/users', userRoutes);
    app.use('/api/customers', customerRoutes);
    app.use('/api/meters', meterRoutes);
    app.use('/api', billingRoutes);
    app.use('/api/finance', financeRoutes);
    app.use('/api/revenue', revenueRoutes);
    app.use('/api', reconciliationRoutes);
    app.use('/api/logs', logRoutes);

    // 404 for unknown API paths
    app.use('/api', (req, res) => {
        res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
    });

    // Static frontend SPA
    const publicDir = path.join(process.cwd(), 'public');
    app.use(express.static(publicDir));

    // SPA fallback for client routes
    app.get('/{*splat}', (req, res) => {
        res.sendFile(path.join(publicDir, 'index.html'));
    });

    // Global error handler
    app.use((err, req, res, next) => {
        if (err && err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ error: 'Uploaded spreadsheet exceeds the 5 MB size limit.' });
        }
        console.error('Unhandled API Error:', err);
        res.status(500).json({ error: err?.message || 'Internal Server Error' });
    });

    return app;
}

module.exports = { createApp };
