-- ============================================================
-- KAHUNGU WATER SUPPLIES — MySQL Schema (Aiven Cloud)
-- Run this once in the Aiven Console SQL editor, or via:
--   mysql -h <aiven-host> -P <port> -u <user> -p <db> < db/schema.sql
-- ============================================================

CREATE DATABASE IF NOT EXISTS kahungu_water_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE kahungu_water_db;

-- ---------------- USERS ----------------
CREATE TABLE IF NOT EXISTS users (
    user_id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(80) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('admin','reader','accountant') NOT NULL DEFAULT 'reader',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------- CUSTOMERS ----------------
CREATE TABLE IF NOT EXISTS customers (
    customer_id INT AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(150) NOT NULL,
    phone VARCHAR(30) NOT NULL,
    email VARCHAR(150) NULL,
    address VARCHAR(255) NULL,
    account_number VARCHAR(50) UNIQUE NULL,
    status ENUM('active','inactive','suspended') NOT NULL DEFAULT 'active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_customers_phone (phone),
    INDEX idx_customers_name (full_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------- METERS ----------------
CREATE TABLE IF NOT EXISTS meters (
    meter_id INT AUTO_INCREMENT PRIMARY KEY,
    meter_number VARCHAR(80) NOT NULL UNIQUE,
    customer_id INT NULL,
    last_reading_value DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    status ENUM('active','inactive','faulty') NOT NULL DEFAULT 'active',
    installed_date DATE NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_meters_customer FOREIGN KEY (customer_id) REFERENCES customers(customer_id) ON DELETE SET NULL ON UPDATE CASCADE,
    INDEX idx_meters_customer (customer_id),
    INDEX idx_meters_number (meter_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------- INVOICES (billing + usage history) ----------------
CREATE TABLE IF NOT EXISTS invoices (
    invoice_id INT AUTO_INCREMENT PRIMARY KEY,
    customer_id INT NOT NULL,
    meter_id INT NOT NULL,
    previous_reading DECIMAL(12,2) NOT NULL,
    current_reading DECIMAL(12,2) NOT NULL,
    consumption DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    amount_due DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    status ENUM('Unpaid','Paid','Partial','Overdue','Cancelled') NOT NULL DEFAULT 'Unpaid',
    billing_period_start DATE NULL,
    billing_period_end DATE NULL,
    due_date DATE NULL,
    is_anomalous TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_invoices_customer FOREIGN KEY (customer_id) REFERENCES customers(customer_id) ON DELETE CASCADE,
    CONSTRAINT fk_invoices_meter FOREIGN KEY (meter_id) REFERENCES meters(meter_id) ON DELETE CASCADE,
    INDEX idx_invoices_customer (customer_id),
    INDEX idx_invoices_meter (meter_id),
    INDEX idx_invoices_status (status),
    INDEX idx_invoices_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------- PAYMENTS ----------------
CREATE TABLE IF NOT EXISTS payments (
    payment_id INT AUTO_INCREMENT PRIMARY KEY,
    invoice_id INT NOT NULL,
    transaction_reference VARCHAR(100) NOT NULL UNIQUE,
    amount_paid DECIMAL(12,2) NOT NULL,
    payment_method ENUM('M-Pesa','Cash','Bank','Card','Other') NOT NULL DEFAULT 'M-Pesa',
    payment_date DATE NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_payments_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(invoice_id) ON DELETE CASCADE,
    INDEX idx_payments_invoice (invoice_id),
    INDEX idx_payments_date (payment_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------- EXPENSES (financial management) ----------------
CREATE TABLE IF NOT EXISTS expenses (
    expense_id INT AUTO_INCREMENT PRIMARY KEY,
    category VARCHAR(80) NOT NULL DEFAULT 'Operations',
    description VARCHAR(255) NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    expense_date DATE NOT NULL,
    created_by VARCHAR(80) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_expenses_date (expense_date),
    INDEX idx_expenses_category (category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------- IMPORT BATCHES (audit trail for Excel imports) ----------------
CREATE TABLE IF NOT EXISTS import_batches (
    batch_id INT AUTO_INCREMENT PRIMARY KEY,
    import_type ENUM('customers','invoices','payments','expenses','analysis') NOT NULL,
    filename VARCHAR(255) NULL,
    rows_total INT NOT NULL DEFAULT 0,
    rows_inserted INT NOT NULL DEFAULT 0,
    rows_updated INT NOT NULL DEFAULT 0,
    rows_skipped INT NOT NULL DEFAULT 0,
    imported_by VARCHAR(80) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------- METER READINGS (raw telemetry for monitoring) ----------------
CREATE TABLE IF NOT EXISTS meter_readings (
    reading_id INT AUTO_INCREMENT PRIMARY KEY,
    meter_id INT NOT NULL,
    customer_id INT NULL,
    reading_value DECIMAL(12,2) NOT NULL,
    reading_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    source ENUM('manual','import','api') NOT NULL DEFAULT 'manual',
    CONSTRAINT fk_readings_meter FOREIGN KEY (meter_id) REFERENCES meters(meter_id) ON DELETE CASCADE,
    INDEX idx_readings_meter_date (meter_id, reading_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Existing databases created before v2.1: extend the import type enum (idempotent).
ALTER TABLE import_batches MODIFY import_type ENUM('customers','invoices','payments','expenses','analysis') NOT NULL;

-- ---------------- MONTHLY REVENUE (Analysis workbook / Sales PDF) ----------------
CREATE TABLE IF NOT EXISTS monthly_revenue (
    revenue_id INT AUTO_INCREMENT PRIMARY KEY,
    period_year SMALLINT NOT NULL,
    period_month TINYINT NOT NULL,
    direct_sales DECIMAL(14,2) NULL,
    new_connections DECIMAL(14,2) NULL,
    meter_payment DECIMAL(14,2) NULL,
    source VARCHAR(255) NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_monthly_period (period_year, period_month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------- QUARTERLY REVENUE (reported quarter totals) ----------------
CREATE TABLE IF NOT EXISTS quarterly_reports (
    report_id INT AUTO_INCREMENT PRIMARY KEY,
    period_year SMALLINT NOT NULL,
    quarter TINYINT NOT NULL,
    direct_sales DECIMAL(14,2) NULL,
    new_connections DECIMAL(14,2) NULL,
    meter_payment DECIMAL(14,2) NULL,
    source VARCHAR(255) NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_quarter_period (period_year, quarter)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------- METER GAUGE PHOTOS (reconciliation) ----------------
CREATE TABLE IF NOT EXISTS meter_photos (
    photo_id INT AUTO_INCREMENT PRIMARY KEY,
    meter_id INT NOT NULL,
    mime_type VARCHAR(40) NOT NULL,
    image_data MEDIUMBLOB NOT NULL,
    size_bytes INT NOT NULL,
    gauge_reading DECIMAL(12,2) NULL,
    note VARCHAR(255) NULL,
    captured_by VARCHAR(80) NULL,
    captured_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_photos_meter FOREIGN KEY (meter_id) REFERENCES meters(meter_id) ON DELETE CASCADE,
    INDEX idx_photos_meter_date (meter_id, captured_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
