-- Receipt photos in R2, and the state of the daily jobs (PORT.md step 5).

-- One row per receipt object in the bucket (receipts/{group_id}/{doc_id}),
-- written before the object and removed after it, so the storage caps and
-- the cleanup never have to list the bucket. No foreign key to groups: the
-- rows of a purged group are what its objects are found by.
CREATE TABLE receipt_files (
  group_id TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (group_id, doc_id)
);

-- Small values outside any group: 'receipt_bytes' (the sum of
-- receipt_files.bytes, kept in the batch that changes the table), 'jobs'
-- (cursors of the jobs Worker; `rev` is its lock) and 'backup' (the last
-- complete backup, for /api/health).
CREATE TABLE app_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0
);
INSERT INTO app_state (key, value) VALUES ('receipt_bytes', '0');

-- "Is this receipt on an expense?" for the orphan cleanup.
CREATE INDEX idx_expense_documents_url ON expense_documents(url);

-- Links that can still create an occurrence. The older index on
-- next_expense_date alone also holds every link that already did, and those
-- only grow: the checks for due expenses read all of them.
CREATE INDEX idx_recurring_open
  ON recurring_expense_links(group_id, next_expense_date)
  WHERE next_expense_created_at IS NULL;

-- The documents of one expense: the export and the backup read them per
-- expense, and deleting an expense looks for them.
CREATE INDEX idx_expense_documents_expense ON expense_documents(expense_id);
