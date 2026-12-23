// What the daily jobs remember between runs: one JSON value in `app_state`
// (key 'jobs'). A run of the jobs Worker does a small slice of every job and
// writes its cursors back, so the next run goes on where this one stopped,
// also when this one was killed half way.
import { getD1 } from '@/lib/db/client'

export type RecurringState = {
  day: string
  done: boolean
  /** Groups up to this id were looked at in this pass. */
  after: string
  /** A group still had occurrences left: go through the groups once more. */
  capped: boolean
  passes: number
  created: number
  failed: number
}

export type CleanupState = {
  day: string
  done: boolean
  inactiveDone: boolean
  attemptsDone: boolean
  /** Expired groups up to this id are purged or were skipped. */
  after: string
  /** The group being purged; kept over the day's end. */
  purging: string | null
  /** Rows purges wrote this day, which D1's daily allowance limits. */
  purgeRows: number
  softDeleted: number
  purged: number
  prunedAttempts: number
}

export type ReceiptsState = {
  day: string
  done: boolean
  /** Rows of receipt_files up to this key were checked. */
  afterGroup: string
  afterDoc: string
  rowsDone: boolean
  /** Where the walk through the bucket stands. */
  cursor: string | null
  removedRows: number
  removedObjects: number
  adopted: number
}

export type BackupCounts = Record<string, number>

export type BackupState = {
  day: string
  done: boolean
  startedAt: string
  /** rowid of the last group that is in the backup whole. */
  group: number
  /** Parts written so far. */
  part: number
  /** Rows written so far, by table. */
  rows: BackupCounts
  /** Take one group per slice: a slice of several came out too large. */
  narrow: boolean
  /** A group too large for one slice, copied in pages. */
  big: {
    rowid: number
    id: string
    version: number
    people: number
    phase: 'expenses' | 'activities'
    /** Cursor of the last row copied, in the page order of its phase. */
    after: string | null
    /** `part` and `rows` when the group began, to start it over. */
    part: number
    rows: BackupCounts
    /** False once the group changed too often: it is copied as it comes. */
    checked: boolean
  } | null
  /** How often the group in `retry` was started over. */
  retry: { id: string; tries: number } | null
  /** Groups copied while they changed: see BACKUP_CONSISTENCY. */
  unstable: string[]
  /** Every group is in the parts and the manifest is written. */
  copied: boolean
  /** After the manifest: old backups are removed, one folder at a time. */
  pruned: boolean
}

export type JobsState = {
  /** A run holds the state until this time (ms); 0 when no run has it. */
  lease: number
  recurring: RecurringState
  cleanup: CleanupState
  receipts: ReceiptsState
  backup: BackupState
  /** The last failure of each job, for whoever reads the row. */
  errors: Record<string, { at: string; message: string }>
}

export function initialJobsState(): JobsState {
  return {
    lease: 0,
    recurring: {
      day: '',
      done: true,
      after: '',
      capped: false,
      passes: 0,
      created: 0,
      failed: 0,
    },
    cleanup: {
      day: '',
      done: true,
      inactiveDone: false,
      attemptsDone: false,
      after: '',
      purging: null,
      purgeRows: 0,
      softDeleted: 0,
      purged: 0,
      prunedAttempts: 0,
    },
    receipts: {
      day: '',
      done: true,
      afterGroup: '',
      afterDoc: '',
      rowsDone: false,
      cursor: null,
      removedRows: 0,
      removedObjects: 0,
      adopted: 0,
    },
    backup: {
      day: '',
      done: true,
      startedAt: '',
      group: 0,
      part: 0,
      rows: {},
      narrow: false,
      big: null,
      retry: null,
      unstable: [],
      copied: true,
      pruned: true,
    },
    errors: {},
  }
}

/**
 * A run may hold the state this long. A Worker started by a cron that fires
 * more than once an hour is stopped after 30 seconds, so a lease that has
 * run out belongs to a run that no longer exists.
 */
export const LEASE_MS = 2 * 60 * 1000

/** Another run took the state over: this one must stop writing. */
export class LostLeaseError extends Error {}

/**
 * Take the state for this run, in one statement that both checks and writes:
 * of two runs started at once only one gets it. Null while another run
 * holds it.
 */
export async function acquireJobsState(
  now: number,
): Promise<{ state: JobsState; rev: number } | null> {
  const db = await getD1()
  const [, taken] = await db.batch([
    db
      .prepare(
        `INSERT INTO app_state (key, value) VALUES ('jobs', ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .bind(JSON.stringify(initialJobsState())),
    db
      .prepare(
        `UPDATE app_state
         SET rev = rev + 1, value = json_set(value, '$.lease', ?1)
         WHERE key = 'jobs' AND IFNULL(json_extract(value, '$.lease'), 0) < ?2
         RETURNING value, rev`,
      )
      .bind(now + LEASE_MS, now),
  ])
  const row = (taken.results as { value: string; rev: number }[])[0]
  if (!row) return null
  // A state written by an older version may lack a job added since.
  const initial = initialJobsState()
  const stored = JSON.parse(row.value) as Partial<JobsState>
  return {
    state: {
      ...initial,
      ...stored,
      recurring: { ...initial.recurring, ...stored.recurring },
      cleanup: { ...initial.cleanup, ...stored.cleanup },
      receipts: { ...initial.receipts, ...stored.receipts },
      backup: { ...initial.backup, ...stored.backup },
      lease: now + LEASE_MS,
    },
    rev: row.rev,
  }
}

/**
 * Write the state back if this run still holds it; the new `rev`. `also`
 * runs in the same transaction, and only when the state was written.
 */
export async function saveJobsState(
  state: JobsState,
  rev: number,
  also?: { key: string; value: string },
): Promise<number> {
  const db = await getD1()
  const statements = [
    db
      .prepare(
        `UPDATE app_state SET value = ?, rev = rev + 1
         WHERE key = 'jobs' AND rev = ?`,
      )
      .bind(JSON.stringify(state), rev),
  ]
  if (also) {
    statements.push(
      db
        .prepare(
          `INSERT INTO app_state (key, value) SELECT ?1, ?2 WHERE changes() > 0
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, rev = rev + 1`,
        )
        .bind(also.key, also.value),
    )
  }
  const [saved] = await db.batch(statements)
  if (saved.meta.changes !== 1) {
    throw new LostLeaseError('Another run took over the jobs state')
  }
  return rev + 1
}
