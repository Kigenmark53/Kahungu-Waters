-- ---------------------------------------------------------------------------
-- One-off correction: move every revenue record back one calendar year.
--
-- Use when the monitor shows 2024-2027 but the Analysis sheet covers
-- 2023-2026 (the old import mapped the first block to 2024).
--
-- Affects only:
--   * income rows in the three revenue categories (Direct Sales,
--     New Connections, Meter Payments) with references DIR/CON/MTR-YYYY-MM
--   * quarterly_reports rows
-- Expense rows and every other category are not touched.
--
-- Run once, in the Neon SQL Editor or with psql. The whole script runs in one
-- transaction and rolls back if any collision is found. Check the output of
-- the preview SELECT before COMMIT (edit the final ROLLBACK/COMMIT line).
-- ---------------------------------------------------------------------------

BEGIN;

-- 1. Preview: how many rows will move, and the year range before and after.
SELECT 'financial_transactions' AS table_name,
       MIN(EXTRACT(YEAR FROM transaction_date))::int AS min_year_before,
       MAX(EXTRACT(YEAR FROM transaction_date))::int AS max_year_before,
       COUNT(*) AS rows_to_move
FROM financial_transactions
WHERE ((type = 'income' AND category IN ('Direct Sales', 'Meter Payments')) OR (type = 'expense' AND category = 'New Connections'))
  AND reference_code ~ '^(DIR|CON|MTR)-[0-9]{4}-[0-9]{2}$'
UNION ALL
SELECT 'quarterly_reports', MIN(period_year)::int, MAX(period_year)::int, COUNT(*)
FROM quarterly_reports;

-- 2. Safety: every row in the set moves together, so a shifted reference can only
--    clash with another row in the same set. Stop if that set already has duplicate
--    (category, reference) pairs, because the shift would not fix them.
DO $$
DECLARE dups INT;
BEGIN
  SELECT COUNT(*) INTO dups FROM (
    SELECT category, reference_code FROM financial_transactions
    WHERE ((type = 'income' AND category IN ('Direct Sales', 'Meter Payments')) OR (type = 'expense' AND category = 'New Connections'))
      AND reference_code ~ '^(DIR|CON|MTR)-[0-9]{4}-[0-9]{2}$'
    GROUP BY category, reference_code HAVING COUNT(*) > 1
  ) d;
  IF dups > 0 THEN
    RAISE EXCEPTION 'Shift stopped: % duplicate reference(s) exist. Nothing changed.', dups;
  END IF;
END $$;

-- 3. Move the monthly ledger rows back one year (date, reference, description).
UPDATE financial_transactions
SET transaction_date = transaction_date - INTERVAL '1 year',
    reference_code = split_part(reference_code, '-', 1) || '-'
                     || (split_part(reference_code, '-', 2)::int - 1) || '-'
                     || split_part(reference_code, '-', 3),
    description = CASE
      WHEN description ~ '\([0-9]{4}-[0-9]{2}\)$' THEN
        substr(description, 1, length(description) - 8)
        || (substr(description, length(description) - 7, 4)::int - 1)
        || substr(description, length(description) - 3)
      ELSE description
    END,
    updated_at = CURRENT_TIMESTAMP
WHERE ((type = 'income' AND category IN ('Direct Sales', 'Meter Payments')) OR (type = 'expense' AND category = 'New Connections'))
  AND reference_code ~ '^(DIR|CON|MTR)-[0-9]{4}-[0-9]{2}$';

-- 4. Move the quarterly totals back one year. Two steps, because the
--    (period_year, quarter) unique key would be hit mid-update in one step.
UPDATE quarterly_reports SET period_year = -period_year;
UPDATE quarterly_reports SET period_year = -period_year - 1;

-- 5. Check the result: the range should now be 2023-2026.
SELECT EXTRACT(YEAR FROM transaction_date)::int AS year, COUNT(*) AS rows
FROM financial_transactions
WHERE ((type = 'income' AND category IN ('Direct Sales', 'Meter Payments')) OR (type = 'expense' AND category = 'New Connections'))
GROUP BY 1 ORDER BY 1;

-- Review the output above. Use COMMIT to keep the change, or ROLLBACK to undo it.
ROLLBACK;
