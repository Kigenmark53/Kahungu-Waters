require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

function parseDbConfig() {
  if (process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    return {
      host: u.hostname,
      port: parseInt(u.port || '3306', 10),
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: u.pathname.replace(/^\//, '') || 'kahungu_water_db',
      ssl: u.searchParams.get('ssl-mode') === 'disable' ? undefined : { rejectUnauthorized: false },
      multipleStatements: true,
    };
  }
  return {
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: parseInt(process.env.MYSQL_PORT || '3306', 10),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'kahungu_water_db',
    ssl: process.env.MYSQL_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    multipleStatements: true,
  };
}

(async () => {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const cfg = parseDbConfig();
  console.log(`🔌 Connecting to MySQL at ${cfg.host}:${cfg.port}/${cfg.database} ...`);
  const conn = await mysql.createConnection(cfg);
  await conn.query(sql);
  console.log('✅ Schema applied successfully.');
  await conn.end();
})().catch((e) => { console.error('❌ Migration failed:', e.message); process.exit(1); });
