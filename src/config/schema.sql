-- =========================================================================
-- Kahungu Water Supplies — PostgreSQL Schema
-- Compatible with Neon Cloud PostgreSQL, standard PostgreSQL 15+, & PGlite
-- =========================================================================

CREATE TABLE IF NOT EXISTS users (
    user_id SERIAL PRIMARY KEY,
    username VARCHAR(100) UNIQUE NOT NULL,
    full_name VARCHAR(150) DEFAULT '',
    email VARCHAR(150) DEFAULT '',
    password_hash TEXT NOT NULL,
    role VARCHAR(30) NOT NULL DEFAULT 'user',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
-- Bumped on sign-out; tokens carry the version they were issued with.
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS customers (
    customer_id SERIAL PRIMARY KEY,
    full_name VARCHAR(150) NOT NULL,
    phone VARCHAR(50) NOT NULL,
    account_number VARCHAR(60) UNIQUE,
    location VARCHAR(150) DEFAULT '',
    status VARCHAR(30) DEFAULT 'Active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS meters (
    meter_id SERIAL PRIMARY KEY,
    customer_id INT REFERENCES customers(customer_id) ON DELETE CASCADE,
    meter_number VARCHAR(80) UNIQUE NOT NULL,
    last_reading_value NUMERIC(12,2) DEFAULT 0.00,
    last_reading_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    status VARCHAR(30) DEFAULT 'Active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS invoices (
    invoice_id SERIAL PRIMARY KEY,
    customer_id INT REFERENCES customers(customer_id) ON DELETE CASCADE,
    meter_id INT REFERENCES meters(meter_id) ON DELETE CASCADE,
    previous_reading NUMERIC(12,2) NOT NULL,
    current_reading NUMERIC(12,2) NOT NULL,
    consumption NUMERIC(12,2) NOT NULL,
    amount_due NUMERIC(12,2) NOT NULL,
    status VARCHAR(30) DEFAULT 'Unpaid',
    leak_detected BOOLEAN DEFAULT FALSE,
    created_by VARCHAR(100),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payments (
    payment_id SERIAL PRIMARY KEY,
    invoice_id INT REFERENCES invoices(invoice_id) ON DELETE CASCADE,
    transaction_reference VARCHAR(120) NOT NULL,
    amount_paid NUMERIC(12,2) NOT NULL,
    payment_method VARCHAR(60) DEFAULT 'M-Pesa',
    recorded_by VARCHAR(100),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS import_batches (
    batch_id SERIAL PRIMARY KEY,
    filename VARCHAR(255) NOT NULL,
    row_count INT NOT NULL DEFAULT 0,
    total_income NUMERIC(14,2) DEFAULT 0,
    total_expense NUMERIC(14,2) DEFAULT 0,
    imported_by VARCHAR(100) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS financial_transactions (
    transaction_id SERIAL PRIMARY KEY,
    transaction_date DATE NOT NULL,
    type VARCHAR(20) NOT NULL CHECK (type IN ('income', 'expense')),
    category VARCHAR(100) NOT NULL,
    description TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
    reference_code VARCHAR(120) DEFAULT '',
    payment_method VARCHAR(60) DEFAULT 'Bank Transfer',
    status VARCHAR(30) DEFAULT 'Completed',
    source VARCHAR(40) DEFAULT 'manual',
    import_batch_id INT REFERENCES import_batches(batch_id) ON DELETE CASCADE,
    invoice_id INT REFERENCES invoices(invoice_id) ON DELETE CASCADE,
    created_by VARCHAR(100),
    updated_by VARCHAR(100),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS system_logs (
    log_id SERIAL PRIMARY KEY,
    actor_username VARCHAR(100),
    actor_role VARCHAR(30),
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(60),
    entity_id VARCHAR(60),
    severity VARCHAR(20) DEFAULT 'INFO',
    details JSONB DEFAULT '{}'::jsonb,
    ip_address VARCHAR(80),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_invoices_created_at ON invoices(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);
CREATE INDEX IF NOT EXISTS idx_finance_date ON financial_transactions(transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_finance_type ON financial_transactions(type);
CREATE INDEX IF NOT EXISTS idx_logs_created_at ON system_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_action ON system_logs(action);

-- =========================================================================
-- Sales analysis: reported quarterly totals (Analysis workbook / Sales PDF).
-- Monthly figures are written to financial_transactions (same convention as
-- the monthly matrix import: categories "Direct Sales", "New Connections",
-- "Meter Payments"; reference MTR-/CON-/DIR-YYYY-MM).
-- =========================================================================
CREATE TABLE IF NOT EXISTS quarterly_reports (
    report_id SERIAL PRIMARY KEY,
    period_year SMALLINT NOT NULL,
    quarter SMALLINT NOT NULL CHECK (quarter BETWEEN 1 AND 4),
    direct_sales NUMERIC(14,2),
    new_connections NUMERIC(14,2),
    meter_payment NUMERIC(14,2),
    source VARCHAR(255),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (period_year, quarter)
);

CREATE INDEX IF NOT EXISTS idx_finance_category_ref ON financial_transactions(category, reference_code);

-- =========================================================================
-- Meter gauge photos (reconciliation). Stored in the database so they work on
-- serverless hosts where local disk is not persistent.
-- =========================================================================
CREATE TABLE IF NOT EXISTS meter_photos (
    photo_id SERIAL PRIMARY KEY,
    meter_id INT NOT NULL REFERENCES meters(meter_id) ON DELETE CASCADE,
    mime_type VARCHAR(40) NOT NULL,
    image_data BYTEA NOT NULL,
    size_bytes INT NOT NULL,
    gauge_reading NUMERIC(12,2),
    note VARCHAR(255),
    captured_by VARCHAR(100),
    captured_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_meter_photos_meter ON meter_photos(meter_id, captured_at DESC);
