-- Recurring series (upstream #700) and expense tags (upstream #711).

-- Id of the first expense of a recurring series, shared by every occurrence.
-- Null for one-off expenses and for rows written before this column.
ALTER TABLE expenses ADD COLUMN recurring_series_id TEXT;
CREATE INDEX IF NOT EXISTS idx_expenses_group_series
  ON expenses(group_id, recurring_series_id);

-- Backfill. Each generated copy is created at the moment its predecessor's
-- link records as next_expense_created_at, and copies the title. Following
-- that chain from every first occurrence (one that no link points to) gives
-- each occurrence its series. UNION, not UNION ALL: copies made in the same
-- millisecond could otherwise loop. A title edited on an old occurrence only
-- splits that series in two; it never joins two series together.
WITH RECURSIVE chain(id, series_id) AS (
  SELECT e.id, e.id
  FROM expenses e
  WHERE e.recurrence_rule IS NOT NULL
    AND e.recurrence_rule <> 'NONE'
    AND NOT EXISTS (
      SELECT 1
      FROM recurring_expense_links l
      INNER JOIN expenses p ON p.id = l.current_frame_expense_id
      WHERE l.group_id = e.group_id
        AND l.next_expense_created_at = e.created_at
        AND p.title = e.title
        AND p.id <> e.id
    )
  UNION
  SELECT n.id, c.series_id
  FROM chain c
  INNER JOIN expenses p ON p.id = c.id
  INNER JOIN recurring_expense_links l
    ON l.current_frame_expense_id = p.id
   AND l.next_expense_created_at IS NOT NULL
  INNER JOIN expenses n
    ON n.group_id = l.group_id
   AND n.created_at = l.next_expense_created_at
   AND n.title = p.title
   AND n.id <> p.id
)
UPDATE expenses
SET recurring_series_id = (
  SELECT MIN(chain.series_id) FROM chain WHERE chain.id = expenses.id
)
WHERE id IN (SELECT id FROM chain);

-- Group-owned tags. normalized_name is NFKC + lowercase, computed in JS.
CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  UNIQUE (group_id, normalized_name)
);

CREATE TABLE IF NOT EXISTS expense_tags (
  expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (expense_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_expense_tags_tag ON expense_tags(tag_id);
