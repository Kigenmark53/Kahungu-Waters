-- Active: 1779873384040@@127.0.0.1@3306
-- =========================================================
-- KAHUNGU WATER PROJECT - CORE SYSTEM SETUP
-- =========================================================

-- 1. Remove the old misnamed plural database to prevent configuration mismatches
DROP DATABASE IF EXISTS kahungu_waters;

-- 2. Drop and recreate the exact database schema your .env file expects
DROP DATABASE IF EXISTS kahungu_water_db;
CREATE DATABASE kahungu_water_db;
USE kahungu_water_db;

-- 3. Create Customers Table
CREATE TABLE customers (
    customer_id INT AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    account_number VARCHAR(50) UNIQUE NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 4. Create Meters Table
CREATE TABLE meters (
    meter_id INT AUTO_INCREMENT PRIMARY KEY,
    customer_id INT,
    serial_number VARCHAR(50) UNIQUE NOT NULL,
    last_reading_value DECIMAL(10,2) DEFAULT 0.00,
    last_reading_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(customer_id) ON DELETE SET NULL
);

-- 5. Create Invoices Table (Tracks all utility values in Kenya Shillings - KES)
CREATE TABLE invoices (
    invoice_id INT AUTO_INCREMENT PRIMARY KEY,
    customer_id INT,
    meter_id INT,
    previous_reading DECIMAL(10,2) NOT NULL,
    current_reading DECIMAL(10,2) NOT NULL,
    consumption DECIMAL(10,2) NOT NULL,
    amount_due DECIMAL(10,2) NOT NULL, -- Calculated total in KES
    status VARCHAR(20) DEFAULT 'Unpaid', -- Default state before settlement
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(customer_id),
    FOREIGN KEY (meter_id) REFERENCES meters(meter_id)
);

-- 6. Insert Phase 2 Baseline Seed Data (Crucial for Postman Verification)
INSERT INTO customers (customer_id, full_name, account_number) 
VALUES (1, 'Test Customer', 'ACC-001');

INSERT INTO meters (meter_id, customer_id, serial_number, last_reading_value) 
VALUES (1, 1, 'MTR-999', 100.00);