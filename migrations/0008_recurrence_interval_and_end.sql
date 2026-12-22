-- Custom repeat intervals and an end date (upstream #731).
-- Repeat every N units of recurrence_rule: MONTHLY with 6 is half-yearly.
ALTER TABLE expenses ADD COLUMN recurrence_interval INTEGER NOT NULL DEFAULT 1;
-- Last day (YYYY-MM-DD) an occurrence may fall on. Null repeats forever.
ALTER TABLE expenses ADD COLUMN recurrence_end_date TEXT;
