require('dotenv').config();
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');

function parseDbConfig() {
  if (process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    return {
      host: u.hostname, port: parseInt(u.port || '3306', 10),
      user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
      database: u.pathname.replace(/^\//, '') || 'kahungu_water_db',
      ssl: u.searchParams.get('ssl-mode') === 'disable' ? undefined : { rejectUnauthorized: false },
    };
  }
  return {
    host: process.env.MYSQL_HOST || '127.0.0.1', port: parseInt(process.env.MYSQL_PORT || '3306', 10),
    user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'kahungu_water_db',
    ssl: process.env.MYSQL_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  };
}

(async () => {
  const pool = mysql.createPool({ ...parseDbConfig(), waitForConnections: true, connectionLimit: 5 });
  const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD || 'AdminSecure2026', 10);
  await pool.query(
    `INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')
     ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = 'admin'`,
    [process.env.ADMIN_USERNAME || 'kigen_admin', hash]
  );
  console.log(`✅ Admin user ready: ${process.env.ADMIN_USERNAME || 'kigen_admin'}`);

  // Sample customers / meters / invoices for demo monitoring charts
  const [cust] = await pool.query(
    `INSERT INTO customers (full_name, phone, email, address, account_number) VALUES
     ('Sandra Mwangi', '+254712345678', 'sandra@example.com', 'Kahungu, Nairobi', 'ACC-001'),
     ('James Otieno', '+254722987654', 'james@example.com', 'Kahungu, Nairobi', 'ACC-002'),
     ('Grace Wanjiku', '+254733111222', 'grace@example.com', 'Kahungu, Nairobi', 'ACC-003')
     ON DUPLICATE KEY UPDATE full_name = VALUES(full_name)`
  );
  const [c1] = await pool.query('SELECT customer_id FROM customers WHERE account_number = ?', ['ACC-001']);
  const [c2] = await pool.query('SELECT customer_id FROM customers WHERE account_number = ?', ['ACC-002']);
  const [c3] = await pool.query('SELECT customer_id FROM customers WHERE account_number = ?', ['ACC-003']);

  await pool.query(
    `INSERT INTO meters (meter_number, customer_id, last_reading_value) VALUES
     ('KAHUNGU-MTR-001', ?, 175.50), ('KAHUNGU-MTR-002', ?, 320.00), ('KAHUNGU-MTR-003', ?, 98.75)
     ON DUPLICATE KEY UPDATE last_reading_value = VALUES(last_reading_value)`,
    [c1[0].customer_id, c2[0].customer_id, c3[0].customer_id]
  );
  const [m1] = await pool.query('SELECT meter_id FROM meters WHERE meter_number = ?', ['KAHUNGU-MTR-001']);
  const [m2] = await pool.query('SELECT meter_id FROM meters WHERE meter_number = ?', ['KAHUNGU-MTR-002']);
  const [m3] = await pool.query('SELECT meter_id FROM meters WHERE meter_number = ?', ['KAHUNGU-MTR-003']);

  const sampleInvoices = [
    [c1[0].customer_id, m1[0].meter_id, 100, 140, 40, 2450, 'Paid'],
    [c1[0].customer_id, m1[0].meter_id, 140, 175.5, 35.5, 2207.5, 'Unpaid'],
    [c2[0].customer_id, m2[0].meter_id, 250, 320, 70, 5150, 'Paid'],
    [c3[0].customer_id, m3[0].meter_id, 60, 98.75, 38.75, 2387.5, 'Unpaid'],
  ];
  for (const inv of sampleInvoices) {
    await pool.query(
      'INSERT INTO invoices (customer_id, meter_id, previous_reading, current_reading, consumption, amount_due, status) VALUES (?,?,?,?,?,?,?)',
      inv
    );
  }
  console.log('✅ Sample customers, meters & invoices seeded.');
  await pool.end();
})().catch((e) => { console.error('❌ Seed failed:', e.message); process.exit(1); });
