-- Always empty. A guarded write inserts NULL here when the group version it
-- read is stale; the NOT NULL error rolls back the whole D1 batch, and only
-- this table's error is reported as a conflict (src/lib/db/d1.ts).
CREATE TABLE version_conflict (stale INTEGER NOT NULL);
