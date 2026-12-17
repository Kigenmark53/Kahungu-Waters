-- ---------------------------------------------------------------------------
-- One-off correction: book New Connections as expenses.
--
-- New connection fees were stored as income rows. From this release the system
-- reads them as expenses, so existing "New Connections" rows must be switched
-- to type 'expense'. Other categories are not touched.
--
-- Run once in the Neon SQL Editor (or psql). The script runs in one
-- transaction and ends with ROLLBACK. Check the before/after counts, then
-- change the last line to COMMIT and run again to keep the change.
-- Note: this also switches reconciled rows, because the category is what
-- determines the type.
-- ---------------------------------------------------------------------------

BEGIN;

-- 1. Before: New Connections rows by type.
SELECT type, COUNT(*) AS rows, SUM(amount) AS total
FROM financial_transactions
WHERE category = 'New Connections'
GROUP BY type ORDER BY type;

-- 2. Switch income rows to expense.
UPDATE financial_transactions
SET type = 'expense', updated_at = CURRENT_TIMESTAMP
WHERE category = 'New Connections' AND type = 'income';

-- 3. After: every New Connections row should now be expense.
SELECT type, COUNT(*) AS rows, SUM(amount) AS total
FROM financial_transactions
WHERE category = 'New Connections'
GROUP BY type ORDER BY type;

-- Review the output above. Use COMMIT to keep the change, or ROLLBACK to undo it.
ROLLBACK;
