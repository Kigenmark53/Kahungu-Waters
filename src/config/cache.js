const { createClient } = require('redis');

const memoryStore = new Map();
let redisClient = null;
let redisReady = false;
let initAttempted = false;

async function ensureRedis() {
    if (initAttempted) return;
    initAttempted = true;

    const redisUrl = process.env.REDIS_URL && process.env.REDIS_URL.trim();
    if (!redisUrl) return;

    try {
        redisClient = createClient({
            url: redisUrl,
            socket: {
                connectTimeout: 3000,
                reconnectStrategy: (retries) => (retries > 2 ? false : 500)
            }
        });
        redisClient.on('error', (err) => {
            redisReady = false;
            if (process.env.NODE_ENV !== 'test') {
                console.warn('⚠️ Redis fallback active:', err.message);
            }
        });
        redisClient.on('ready', () => {
            redisReady = true;
        });
        await redisClient.connect();
        redisReady = true;
        console.log('🚀 Connected to Redis cache.');
    } catch (err) {
        redisReady = false;
        redisClient = null;
        console.warn('⚠️ Redis unavailable, using in-memory TTL cache:', err.message);
    }
}

async function get(key) {
    await ensureRedis();
    if (redisReady && redisClient) {
        try {
            return await redisClient.get(key);
        } catch {
            // Fall through to memory cache
        }
    }
    const entry = memoryStore.get(key);
    if (!entry) return null;
    if (entry.expiresAt && Date.now() > entry.expiresAt) {
        memoryStore.delete(key);
        return null;
    }
    return entry.value;
}

async function setEx(key, ttlSeconds, value) {
    await ensureRedis();
    if (redisReady && redisClient) {
        try {
            await redisClient.setEx(key, ttlSeconds, String(value));
            return;
        } catch {
            // Fall through
        }
    }
    memoryStore.set(key, {
        value: String(value),
        expiresAt: Date.now() + ttlSeconds * 1000
    });
}

async function del(key) {
    await ensureRedis();
    memoryStore.delete(key);
    if (redisReady && redisClient) {
        try {
            await redisClient.del(key);
        } catch {
            // Ignore
        }
    }
}

function getCacheMode() {
    return redisReady ? 'redis' : 'in-memory';
}

async function closeCache() {
    memoryStore.clear();
    if (redisClient) {
        try {
            await redisClient.quit();
        } catch {
            // Ignore
        }
        redisClient = null;
        redisReady = false;
    }
    initAttempted = false;
}

module.exports = {
    get,
    setEx,
    del,
    getCacheMode,
    closeCache
};
