/**
 * @jest-environment node
 */
// The daily jobs as the jobs Worker runs them: `runJobs` once per cron tick,
// on the real SQL and two buckets in memory. Every run is held to the limits
// of a Worker on the free plan.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `jb${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)

import {
  BACKUP_FORMAT,
  BACKUP_TABLES,
  backupsToDelete,
  flattenBackupPart,
  manifestKey,
  NOT_IN_BACKUP,
  partKey,
  type BackupManifest,
} from '@/lib/backup-format'
import { PURGE_ROWS_PER_DAY } from '@/lib/daily-limits'
import { documentUrl, setDocumentStore } from '@/lib/documents'
import { ORPHAN_AFTER_DAYS } from '@/lib/jobs/receipts'
import { runJobs } from '@/lib/jobs/run'
import * as jobsState from '@/lib/jobs/state'
import { db, migrate } from '@/server/api-test-helper'
import { seedDocId, seedGroups } from '@/server/seed-test-db'
import { memoryBackupStore, memoryDocumentStore } from '@/server/test-stores'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const NIGHT = new Date('2026-12-24T01:00:00.000Z')
const minutes = (n: number, from = NIGHT) =>
  new Date(from.getTime() + n * 60 * 1000)
const days = (n: number, from = NIGHT) => minutes(n * 24 * 60, from)

let backups: ReturnType<typeof memoryBackupStore>
let receipts: ReturnType<typeof memoryDocumentStore>
/** The most calls to D1 and R2 any run of the test made. */
let worstRun = 0

beforeEach(() => {
  migrate()
  backups = memoryBackupStore()
  receipts = memoryDocumentStore()
  setDocumentStore(receipts.store)
  worstRun = 0
})
afterEach(() => {
  setDocumentStore(null)
  jest.restoreAllMocks()
})

/** One cron tick. A Worker may make 50 calls to D1 and R2 together. */
async function tick(
  now: Date,
  store: typeof backups.store | null = backups.store,
) {
  const before = db.queries + backups.counters.calls + receipts.counters.calls
  const result = await runJobs({ now, backups: store })
  const used =
    db.queries + backups.counters.calls + receipts.counters.calls - before
  worstRun = Math.max(worstRun, used)
  expect(used).toBeLessThan(50)
  return result
}

/** Tick every five minutes until a run finds nothing left to do. */
async function night(from = NIGHT, maxRuns = 500) {
  let runs = 0
  for (; runs < maxRuns; runs++) {
    const result = await tick(minutes(runs * 5, from))
    if (result.ran && result.idle) return runs + 1
  }
  throw new Error(`not finished after ${maxRuns} runs`)
}

const state = () =>
  JSON.parse(
    (
      db.sqlite
        .prepare("SELECT value FROM app_state WHERE key = 'jobs'")
        .get() as { value: string }
    ).value,
  ) as jobsState.JobsState

const KEYS: Record<string, string> = {
  expense_paid_by: 'expense_id, participant_id',
  expense_paid_for: 'expense_id, participant_id',
  expense_tags: 'expense_id, tag_id',
}

type Tables = Record<string, Record<string, unknown>[]>

/** Every table of a backup, as the database has it. */
function databaseTables(only?: (groupId: string) => boolean) {
  const tables: Tables = {}
  for (const [table, columns] of Object.entries(BACKUP_TABLES)) {
    tables[table] = db.sqlite
      .prepare(
        `SELECT ${columns.join(', ')} FROM ${table} ORDER BY ${KEYS[table] ?? 'id'}`,
      )
      .all() as Record<string, unknown>[]
  }
  if (!only) return tables
  const keep = (
    rows: Record<string, unknown>[],
    column: string,
    ids: Set<unknown>,
  ) => rows.filter((row) => ids.has(row[column]))
  const groups = new Set(
    tables.groups.map((row) => row.id).filter((id) => only(String(id))),
  )
  for (const table of [
    'participants',
    'expenses',
    'tags',
    'activities',
    'recurring_expense_links',
  ])
    tables[table] = keep(tables[table], 'group_id', groups)
  tables.groups = keep(tables.groups, 'id', groups)
  const expenses = new Set(tables.expenses.map((row) => row.id))
  for (const table of [
    'expense_paid_by',
    'expense_paid_for',
    'expense_documents',
    'expense_tags',
  ])
    tables[table] = keep(tables[table], 'expense_id', expenses)
  return tables
}

const sortKey = (table: string, row: Record<string, unknown>) =>
  (KEYS[table] ?? 'id')
    .split(', ')
    .map((column) => row[column])
    .join('|')

/** The backup of `date` as tables, as scripts/download-backup.mjs builds them. */
function readBackup(date = '2026-12-24') {
  const manifest = JSON.parse(
    backups.objects.get(manifestKey(date))!,
  ) as BackupManifest
  const tables: Tables = Object.fromEntries(
    Object.keys(BACKUP_TABLES).map((table) => [table, []]),
  )
  for (let part = 1; part <= manifest.parts; part++) {
    flattenBackupPart(
      JSON.parse(backups.objects.get(partKey(date, part))!) as Parameters<
        typeof flattenBackupPart
      >[0],
      tables,
    )
  }
  for (const [table, rows] of Object.entries(tables)) {
    rows.sort((a, b) => (sortKey(table, a) < sortKey(table, b) ? -1 : 1))
    // The columns in the order of the table.
    tables[table] = rows.map((row) =>
      Object.fromEntries(
        (BACKUP_TABLES as Record<string, readonly string[]>)[table].map(
          (column) => [column, row[column]],
        ),
      ),
    )
  }
  return { manifest, tables }
}

/** No row of the backup points at a row that is not in it. */
function expectWhole(tables: Tables) {
  const ids = (table: string) => new Set(tables[table].map((row) => row.id))
  const groups = ids('groups')
  const expenses = ids('expenses')
  const people = ids('participants')
  const tags = ids('tags')
  const missing: string[] = []
  const check = (table: string, column: string, known: Set<unknown>) => {
    for (const row of tables[table])
      if (!known.has(row[column])) missing.push(`${table}.${column}`)
  }
  for (const table of [
    'participants',
    'expenses',
    'tags',
    'activities',
    'recurring_expense_links',
  ])
    check(table, 'group_id', groups)
  for (const table of [
    'expense_paid_by',
    'expense_paid_for',
    'expense_documents',
    'expense_tags',
  ])
    check(table, 'expense_id', expenses)
  check('expense_paid_by', 'participant_id', people)
  check('expense_paid_for', 'participant_id', people)
  check('expense_tags', 'tag_id', tags)
  expect(missing).toEqual([])
}

/** A change as the app makes it: rows and the group's version together. */
function addExpense(groupId: string, n: number) {
  const id = `${groupId}-new${n}`
  db.sqlite.exec('BEGIN')
  db.sqlite
    .prepare(
      `INSERT INTO expenses (id, group_id, expense_date, title, category_id, amount,
         is_reimbursement, split_mode, created_at, recurrence_interval)
       VALUES (?, ?, '2030-01-01T00:00:00.000Z', 'Late', 0, 300, 0, 'EVENLY', ?, 1)`,
    )
    .run(id, groupId, new Date(Date.UTC(2030, 0, 1, 0, 0, n)).toISOString())
  db.sqlite
    .prepare(
      'INSERT INTO expense_paid_by (expense_id, participant_id, amount) VALUES (?, ?, 300)',
    )
    .run(id, `${groupId}-p000`)
  db.sqlite
    .prepare(
      'INSERT INTO expense_paid_for (expense_id, participant_id, shares, owed) VALUES (?, ?, 1, 300)',
    )
    .run(id, `${groupId}-p000`)
  db.sqlite
    .prepare('UPDATE groups SET version = version + 1 WHERE id = ?')
    .run(groupId)
  db.sqlite.exec('COMMIT')
}

const partCount = () =>
  Array.from(backups.objects.keys()).filter((key) => key.startsWith('parts/'))
    .length

// The other jobs are done for the day: they do not change the data while
// the copy runs.
function backupOnly() {
  const done = jobsState.initialJobsState()
  for (const job of ['recurring', 'cleanup', 'receipts'] as const)
    Object.assign(done[job], { day: '2026-12-24', done: true })
  db.sqlite
    .prepare("INSERT INTO app_state (key, value) VALUES ('jobs', ?)")
    .run(JSON.stringify(done))
}

describe('the tables of a backup', () => {
  it('are all the tables and columns there are, but the ones left out on purpose', () => {
    const tables = (
      db.sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        )
        .all() as { name: string }[]
    ).map((row) => row.name)
    expect([...Object.keys(BACKUP_TABLES), ...NOT_IN_BACKUP].sort()).toEqual(
      tables.sort(),
    )
    for (const [table, columns] of Object.entries(BACKUP_TABLES)) {
      const actual = (
        db.sqlite.prepare(`PRAGMA table_info(${table})`).all() as {
          name: string
        }[]
      ).map((row) => row.name)
      expect([table, [...columns].sort()]).toEqual([table, actual.sort()])
    }
  })

  it('are the ones the scripts restore, in the same order', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/d1.mjs'), 'utf8')
    const list = /export const TABLES = \[([^\]]*)\]/.exec(script)![1]
    expect(list.match(/[a-z_]+/g)).toEqual(Object.keys(BACKUP_TABLES))
  })
})

describe('the nightly backup', () => {
  const seed = () =>
    seedGroups(db.sqlite, [
      { id: 'empty' },
      { id: 'small', expenses: 40, documentEvery: 4, recurring: 2 },
      { id: 'mid', people: 6, expenses: 250 },
      // Too large for one slice: copied in pages.
      { id: 'big', people: 5, expenses: 1500, activities: 4000 },
      { id: 'deleted', expenses: 5, deletedAt: '2026-12-20T00:00:00.000Z' },
      ...Array.from({ length: 30 }, (_, i) => ({
        id: `tiny${i}`,
        expenses: 3,
      })),
      { id: 'last', expenses: 10 },
    ])

  it('copies every table, in parts, and writes the manifest last', async () => {
    seed()
    backupOnly()
    const runs = await night()
    expect(runs).toBeGreaterThan(1)
    const { manifest, tables } = readBackup()
    expect(manifest.format).toBe(BACKUP_FORMAT)
    expect(manifest.unstable).toEqual([])
    expect(manifest.parts).toBeGreaterThan(8)
    expect(tables).toEqual(databaseTables())
    expectWhole(tables)
    // The counts SQLite gave are the rows there are.
    expect(manifest.rows).toEqual(
      Object.fromEntries(
        Object.entries(tables).map(([table, rows]) => [table, rows.length]),
      ),
    )
    expect(manifest.rows.expenses).toBe(40 + 2 + 250 + 1500 + 5 + 90 + 10)
    // Nothing else was written before the manifest.
    const puts = backups.counters.puts
    expect(puts.indexOf(manifestKey('2026-12-24'))).toBe(puts.length - 1)
    expect(puts.slice(0, -1)).toEqual(
      Array.from({ length: manifest.parts }, (_, i) =>
        partKey('2026-12-24', i + 1),
      ),
    )
    // Small groups share a part, so the bucket is not written to per group.
    expect(manifest.parts).toBeLessThan(40)
    // A double comes back with every digit.
    const rates = tables.expenses
      .map((row) => row.conversion_rate)
      .filter((rate) => rate !== null)
    expect(rates).toContain(1 / 3)
    expect(rates.length).toBeGreaterThan(300)
  })

  it('tells /api/health when it was complete', async () => {
    seedGroups(db.sqlite, [{ id: 'small', expenses: 4 }])
    backupOnly()
    expect(
      db.sqlite.prepare("SELECT 1 FROM app_state WHERE key = 'backup'").get(),
    ).toBeUndefined()
    await night()
    const note = JSON.parse(
      (
        db.sqlite
          .prepare("SELECT value FROM app_state WHERE key = 'backup'")
          .get() as { value: string }
      ).value,
    ) as { finishedAt: string }
    expect(note).toMatchObject({
      date: '2026-12-24',
      startedAt: NIGHT.toISOString(),
      rows: { groups: 1, expenses: 4 },
    })
    expect(Date.parse(note.finishedAt)).toBeGreaterThanOrEqual(NIGHT.getTime())
  })

  it('goes on where a run stopped that failed or was killed', async () => {
    seed()
    backupOnly()
    await tick(NIGHT)
    const partsBefore = state().backup.part
    expect(partsBefore).toBeGreaterThan(0)
    expect(state().backup.copied).toBe(false)

    // The bucket fails: the run ends, the state keeps the last good slice.
    const put = backups.store.put
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    backups.store.put = async () => {
      throw new Error('R2 is down')
    }
    const failed = await tick(minutes(5))
    expect(failed).toMatchObject({ ran: true, idle: false })
    expect(state().backup.part).toBe(partsBefore)
    expect(state().errors.backup.message).toBe('R2 is down')
    backups.store.put = put

    // Killed after its work, before the state was saved: the lease is still
    // held, so the next tick does nothing, and the one after repeats the
    // slices, which writes the same parts again.
    db.sqlite.exec(
      `CREATE TRIGGER killed BEFORE UPDATE OF value ON app_state
       WHEN json_extract(NEW.value, '$.lease') = 0
       BEGIN SELECT RAISE(ABORT, 'killed'); END`,
    )
    await expect(tick(minutes(10))).rejects.toThrow('killed')
    db.sqlite.exec('DROP TRIGGER killed')
    expect(partCount()).toBeGreaterThan(partsBefore)
    expect(state().backup.part).toBe(partsBefore)
    expect(await tick(minutes(11))).toEqual({ ran: false })
    const resumed = await tick(minutes(15))
    expect(resumed.ran).toBe(true)
    expect(state().backup.part).toBeGreaterThan(partsBefore)
    expect(state().errors.backup).toBeUndefined()
    error.mockRestore()

    await night(minutes(20))
    const { manifest, tables } = readBackup()
    expect(tables).toEqual(databaseTables())
    expect(manifest.unstable).toEqual([])
    // No part is left over from the slices that were written twice.
    expect(partCount()).toBe(manifest.parts)
  })

  it('runs once when several are started together', async () => {
    seed()
    backupOnly()
    const results = await Promise.all([
      runJobs({ now: NIGHT, backups: backups.store }),
      runJobs({ now: NIGHT, backups: backups.store }),
      runJobs({ now: NIGHT, backups: backups.store }),
    ])
    expect(results.filter((result) => result.ran)).toHaveLength(1)
    await night(minutes(5))
    expect(readBackup().tables).toEqual(databaseTables())
  })

  it('holds each group as it was at one moment, whatever is written meanwhile', async () => {
    seed()
    backupOnly()
    const before = databaseTables()
    // One slice: `small` is copied, `last` is not yet.
    await tick(NIGHT)
    expect(state().backup.group).toBeGreaterThan(0)
    expect(state().backup.copied).toBe(false)
    addExpense('small', 1)
    addExpense('last', 1)
    // A group made before the copy reaches the end is in today's backup.
    seedGroups(db.sqlite, [{ id: 'newcomer', expenses: 2 }])
    await night(minutes(5))
    const { tables, manifest } = readBackup()
    expectWhole(tables)
    expect(manifest.unstable).toEqual([])
    const of = (all: Tables, group: string) =>
      all.expenses.filter((row) => row.group_id === group).length
    // Copied before the write: as it was. Copied after: as it is now.
    expect(of(tables, 'small')).toBe(of(before, 'small'))
    expect(of(tables, 'last')).toBe(of(before, 'last') + 1)
    expect(of(tables, 'newcomer')).toBe(2)
    // Every other group is exactly what the database has.
    const now = databaseTables((id) => id !== 'small')
    for (const table of Object.keys(now)) {
      const expected = new Set(now[table].map((row) => sortKey(table, row)))
      const got = tables[table].filter((row) =>
        expected.has(sortKey(table, row)),
      )
      expect([table, got]).toEqual([table, now[table]])
    }
  })

  it('starts a large group over when it changes between its pages', async () => {
    seedGroups(db.sqlite, [
      { id: 'big', people: 5, expenses: 1500, activities: 4000 },
      { id: 'after', expenses: 3 },
    ])
    backupOnly()
    await tick(NIGHT)
    const started = state().backup
    expect(started.big).toMatchObject({ id: 'big', checked: true })
    expect(started.part).toBeGreaterThan(0)

    addExpense('big', 1)
    await tick(minutes(5))
    // Back at the start of the group, then on with its first pages.
    expect(state().backup.retry).toEqual({ id: 'big', tries: 1 })
    await night(minutes(10))
    const { manifest, tables } = readBackup()
    expect(manifest.unstable).toEqual([])
    expect(tables).toEqual(databaseTables())
    expect(partCount()).toBe(manifest.parts)
  })

  it('finishes even if a large group never stops changing, and says so', async () => {
    seedGroups(db.sqlite, [
      { id: 'big', people: 5, expenses: 1500, activities: 4000 },
      { id: 'after', expenses: 3 },
    ])
    backupOnly()
    let runs = 0
    for (; runs < 300; runs++) {
      const result = await tick(minutes(runs * 5))
      if (result.ran && result.idle) break
      if (state().backup.big) addExpense('big', runs)
    }
    expect(runs).toBeLessThan(300)
    const { manifest, tables } = readBackup()
    expect(manifest.unstable).toEqual(['big'])
    // The rest is whole, and the restore script drops rows without parents.
    expect(
      tables.expenses.filter((row) => row.group_id === 'after'),
    ).toHaveLength(3)
    expect(manifest.rows.expenses).toBe(tables.expenses.length)
  })

  it('skips a group that is deleted while it is copied', async () => {
    seedGroups(db.sqlite, [
      { id: 'big', people: 5, expenses: 1500, activities: 100 },
      { id: 'after', expenses: 3 },
    ])
    backupOnly()
    await tick(NIGHT)
    expect(state().backup.big?.id).toBe('big')
    db.sqlite.exec('PRAGMA foreign_keys = OFF')
    for (const table of ['activities', 'participants', 'tags', 'expenses'])
      db.sqlite.exec(`DELETE FROM ${table} WHERE group_id = 'big'`)
    for (const table of ['expense_paid_by', 'expense_paid_for', 'expense_tags'])
      db.sqlite.exec(`DELETE FROM ${table} WHERE expense_id LIKE 'big-%'`)
    db.sqlite.exec("DELETE FROM groups WHERE id = 'big'")
    db.sqlite.exec('PRAGMA foreign_keys = ON')
    await night(minutes(5))
    const { tables, manifest } = readBackup()
    expect(tables.groups.map((row) => row.id)).toEqual(['after'])
    expect(tables).toEqual(databaseTables())
    // Parts of the group that were written before it went are past the
    // manifest's count: nothing reads them, and they go with the folder.
    expect(partCount()).toBeGreaterThanOrEqual(manifest.parts)
  })

  it('keeps 30 daily and 12 monthly backups, and removes what was never finished', async () => {
    seedGroups(db.sqlite, [{ id: 'small', expenses: 4 }])
    backupOnly()
    // 400 earlier nights, each complete, with two parts.
    const earlier = Array.from({ length: 400 }, (_, i) =>
      days(-(i + 1))
        .toISOString()
        .slice(0, 10),
    )
    for (const date of earlier) {
      backups.objects.set(partKey(date, 1), '{}')
      backups.objects.set(partKey(date, 2), '{}')
      backups.objects.set(manifestKey(date), '{}')
    }
    // Two that never got their manifest: an old one, and last night's, which
    // may still be looked at.
    backups.objects.delete(manifestKey('2026-11-30'))
    backups.objects.delete(manifestKey('2026-12-23'))

    await night(NIGHT, 2000)
    const dates = (prefix: string, pattern: RegExp) =>
      Array.from(
        new Set(
          Array.from(backups.objects.keys())
            .filter((key) => key.startsWith(prefix))
            .map((key) => pattern.exec(key)![1]),
        ),
      ).sort()
    const complete = [
      '2026-12-24',
      ...earlier.filter(
        (date) => date !== '2026-11-30' && date !== '2026-12-23',
      ),
    ]
    const removed = new Set(backupsToDelete(complete))
    const kept = complete.filter((date) => !removed.has(date)).sort()
    expect(kept.length).toBeGreaterThanOrEqual(30 + 10)
    expect(kept.length).toBeLessThanOrEqual(30 + 12)
    expect(dates('manifests/', /backup-(.{10})/)).toEqual(kept)
    expect(dates('parts/', /parts\/(.{10})/)).toEqual(
      [...kept, '2026-12-23'].sort(),
    )
    expect(state().backup).toMatchObject({ done: true, pruned: true })
  })

  it('does nothing without the bucket', async () => {
    seedGroups(db.sqlite, [{ id: 'small', expenses: 4 }])
    backupOnly()
    const result = await tick(NIGHT, null)
    expect(result).toMatchObject({ ran: true, idle: true })
    expect(backups.objects.size).toBe(0)
  })

  it('makes one backup a day', async () => {
    seedGroups(db.sqlite, [{ id: 'small', expenses: 4 }])
    backupOnly()
    await night()
    const puts = backups.counters.puts.length
    const before = db.queries
    // The rest of the night: nothing to do, two queries a run.
    for (let run = 0; run < 5; run++)
      expect(await tick(minutes(60 + run * 5))).toMatchObject({ idle: true })
    expect(backups.counters.puts).toHaveLength(puts)
    expect(db.queries - before).toBe(10)

    addExpense('small', 1)
    await night(days(1))
    expect(readBackup('2026-12-25').manifest.rows.expenses).toBe(5)
    expect(readBackup('2026-12-24').manifest.rows.expenses).toBe(4)
  })
})

describe('backup retention', () => {
  function daysBack(from: string, count: number): string[] {
    const start = new Date(`${from}T00:00:00.000Z`)
    return Array.from({ length: count }, (_, i) => {
      const date = new Date(start)
      date.setUTCDate(date.getUTCDate() - i)
      return date.toISOString().slice(0, 10)
    })
  }

  it('keeps everything while there are fewer than 30 days', () => {
    expect(backupsToDelete(daysBack('2026-10-24', 30))).toEqual([])
  })

  it('keeps 30 days plus the first backup of each of 12 months', () => {
    const all = daysBack('2026-10-24', 500)
    const removed = new Set(backupsToDelete(all))
    const kept = all.filter((date) => !removed.has(date))
    // 30 most recent, plus the 1st of each month from 2025-11 to 2026-09
    // (October's first is inside the 30 days and November 2025 is month 12).
    expect(kept).toHaveLength(30 + 11)
    expect(kept).toContain('2026-09-01')
    expect(kept).toContain('2025-11-01')
    expect(kept).not.toContain('2025-10-01')
    expect(kept).not.toContain('2026-09-02')
  })
})

describe('recurring expenses that are due', () => {
  const count = (groupId: string) =>
    Number(
      (
        db.sqlite
          .prepare('SELECT COUNT(*) AS n FROM expenses WHERE group_id = ?')
          .get(groupId) as { n: number }
      ).n,
    )

  it('are created for every group, a group per step, and only once', async () => {
    const since = new Date()
    since.setUTCMonth(since.getUTCMonth() - 3, 1)
    since.setUTCHours(0, 0, 0, 0)
    seedGroups(
      db.sqlite,
      Array.from({ length: 12 }, (_, i) => ({
        id: `rent${String(i).padStart(2, '0')}`,
        expenses: 2,
        recurring: i % 3 === 0 ? 0 : 1,
        recurringSince: since.toISOString(),
      })),
    )
    const now = new Date()
    for (let run = 0; run < 40; run++) {
      const result = await tick(minutes(run * 5, now), null)
      if (result.ran && result.idle) break
    }
    for (let i = 0; i < 12; i++) {
      const id = `rent${String(i).padStart(2, '0')}`
      // The two, the open one, and one for each month since.
      expect([id, count(id)]).toEqual([id, i % 3 === 0 ? 2 : 2 + 1 + 4])
    }
    expect(state().recurring).toMatchObject({ done: true, created: 8 * 4 })

    // The next night finds nothing due: no group is written to.
    const versions = () =>
      db.sqlite.prepare('SELECT id, version FROM groups ORDER BY id').all()
    const before = versions()
    for (let run = 0; run < 5; run++)
      await tick(minutes(run * 5, days(1, now)), null)
    expect(versions()).toEqual(before)
    expect(state().recurring).toMatchObject({ done: true, created: 0 })
  })

  it('catch up on a group that is far behind, some per run', async () => {
    const since = new Date()
    since.setUTCDate(since.getUTCDate() - 70)
    since.setUTCHours(0, 0, 0, 0)
    seedGroups(db.sqlite, [
      {
        id: 'daily',
        expenses: 1,
        recurring: 1,
        recurringSince: since.toISOString(),
      },
    ])
    db.sqlite.exec(
      "UPDATE expenses SET recurrence_rule = 'DAILY' WHERE recurrence_rule = 'MONTHLY'",
    )
    const now = new Date()
    const first = await tick(now, null)
    expect(first).toMatchObject({ ran: true, idle: false })
    // Not all 70 in one run.
    expect(count('daily')).toBeLessThan(2 + 70)
    expect(count('daily')).toBeGreaterThan(2)
    for (let run = 1; run < 60; run++) {
      const result = await tick(minutes(run * 5, now), null)
      if (result.ran && result.idle) break
    }
    expect(count('daily')).toBeGreaterThanOrEqual(2 + 70)
    expect(state().recurring.done).toBe(true)
  })
})

describe('the nightly cleanup', () => {
  const groupIds = () =>
    (
      db.sqlite.prepare('SELECT id FROM groups ORDER BY id').all() as {
        id: string
      }[]
    ).map((row) => row.id)

  function addReceipt(
    groupId: string,
    n: number,
    createdAt: string,
    bytes = 10,
  ) {
    const docId = seedDocId(groupId, n)
    db.sqlite
      .prepare(
        'INSERT INTO receipt_files (group_id, doc_id, bytes, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(groupId, docId, bytes, createdAt)
    db.sqlite
      .prepare(
        "UPDATE app_state SET value = CAST(value AS INTEGER) + ? WHERE key = 'receipt_bytes'",
      )
      .run(bytes)
    receipts.objects.set(`receipts/${groupId}/${docId}`, {
      bytes: new Uint8Array(bytes),
      contentType: 'image/jpeg',
      uploadedAt: createdAt,
    })
    return docId
  }
  const receiptRows = () =>
    (
      db.sqlite
        .prepare('SELECT group_id, doc_id FROM receipt_files ORDER BY 1, 2')
        .all() as { group_id: string; doc_id: string }[]
    ).map((row) => `${row.group_id}/${row.doc_id}`)
  const total = () =>
    Number(
      (
        db.sqlite
          .prepare("SELECT value FROM app_state WHERE key = 'receipt_bytes'")
          .get() as { value: string }
      ).value,
    )

  it('purges groups deleted over 30 days ago with their photos, and no others', async () => {
    seedGroups(db.sqlite, [
      { id: 'keep', expenses: 30, documentEvery: 5 },
      {
        id: 'gone',
        expenses: 120,
        activities: 400,
        documentEvery: 10,
        deletedAt: days(-31).toISOString(),
      },
      { id: 'grace', expenses: 5, deletedAt: days(-29).toISOString() },
      { id: 'stale', expenses: 5, lastActivityAt: '2024-01-01T00:00:00.000Z' },
      { id: 'gone2', expenses: 3, deletedAt: days(-400).toISOString() },
    ])
    for (let n = 0; n < 120; n += 10)
      addReceipt('gone', n, days(-100).toISOString())
    for (let n = 0; n < 30; n += 5)
      addReceipt('keep', n, days(-100).toISOString())
    const keptTables = () =>
      databaseTables((id) => id === 'keep' || id === 'grace')
    const before = keptTables()

    const runs = await night(NIGHT, 200)
    expect(runs).toBeGreaterThan(1)
    expect(groupIds()).toEqual(['grace', 'keep', 'stale'])
    // Nobody opened it for two years: deleted, and kept 30 days more.
    expect(
      db.sqlite
        .prepare("SELECT deleted_at FROM groups WHERE id = 'stale'")
        .get(),
    ).toEqual({ deleted_at: NIGHT.toISOString() })
    expect(keptTables()).toEqual(before)
    for (const table of Object.keys(BACKUP_TABLES)) {
      const column = table.startsWith('expense_') ? 'expense_id' : 'id'
      expect([
        table,
        (
          db.sqlite
            .prepare(
              `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} LIKE 'gone%'`,
            )
            .get() as { n: number }
        ).n,
      ]).toEqual([table, 0])
    }
    expect(receiptRows()).toHaveLength(6)
    expect(receiptRows().every((row) => row.startsWith('keep/'))).toBe(true)
    expect(receipts.objects.size).toBe(6)
    expect(
      Array.from(receipts.objects.keys()).every((key) =>
        key.startsWith('receipts/keep/'),
      ),
    ).toBe(true)
    expect(total()).toBe(60)
    expect(state().cleanup).toMatchObject({
      done: true,
      purged: 2,
      softDeleted: 1,
    })
  })

  it('spreads a large purge over several nights', async () => {
    seedGroups(db.sqlite, [
      {
        id: 'huge',
        expenses: 600,
        activities: 600,
        deletedAt: days(-40).toISOString(),
      },
      { id: 'keep', expenses: 3 },
    ])
    await night(NIGHT, 200)
    const left = () =>
      (
        db.sqlite
          .prepare("SELECT COUNT(*) AS n FROM expenses WHERE group_id = 'huge'")
          .get() as { n: number }
      ).n
    // A night deletes a bounded number of rows.
    expect(state().cleanup.purgeRows).toBeGreaterThanOrEqual(PURGE_ROWS_PER_DAY)
    expect(state().cleanup.purgeRows).toBeLessThan(PURGE_ROWS_PER_DAY + 1500)
    expect(left()).toBeGreaterThan(0)
    expect(left()).toBeLessThan(600)
    // Nobody can restore what is left of it.
    expect(
      db.sqlite
        .prepare("SELECT deleted_at FROM groups WHERE id = 'huge'")
        .get(),
    ).not.toEqual({ deleted_at: days(-40).toISOString() })
    await night(days(1), 200)
    await night(days(2), 200)
    expect(left()).toBe(0)
    expect(groupIds()).toEqual(['keep'])
  })

  it('removes photos that are on no expense, after a week', async () => {
    seedGroups(db.sqlite, [{ id: 'g', expenses: 12, documentEvery: 3 }])
    const old = days(-ORPHAN_AFTER_DAYS - 1).toISOString()
    const fresh = days(-1).toISOString()
    const used = [0, 3, 6, 9].map((n) => addReceipt('g', n, old))
    const orphan = addReceipt('g', 100, old)
    const unsaved = addReceipt('g', 101, fresh)
    // A row whose object is already gone.
    const lost = addReceipt('g', 102, old)
    receipts.objects.delete(`receipts/g/${lost}`)

    await night(NIGHT, 50)
    expect(receiptRows()).toEqual(
      [...used, unsaved].map((id) => `g/${id}`).sort(),
    )
    expect(receipts.objects.has(`receipts/g/${orphan}`)).toBe(false)
    expect(receipts.objects.has(`receipts/g/${unsaved}`)).toBe(true)
    expect(receipts.objects.size).toBe(5)
    expect(total()).toBe(50)
    expect(state().receipts).toMatchObject({ done: true, removedRows: 2 })
  })

  it('leaves the bucket alone while the database knows of no photo', async () => {
    // As during a restore: the bucket is the only copy of the photos.
    const old = days(-30).toISOString()
    addReceipt('g', 1, old)
    receipts.objects.set(`receipts/g/${seedDocId('g', 2)}`, {
      bytes: new Uint8Array(7),
      contentType: 'image/jpeg',
      uploadedAt: old,
    })
    // Emptied first, then the groups arrive before their photos' rows.
    await night(NIGHT, 50)
    seedGroups(db.sqlite, [{ id: 'g', expenses: 3 }])
    await night(days(1), 50)
    expect(receipts.objects.size).toBe(2)
    expect(receiptRows()).toHaveLength(1)
  })

  it('counts photos it finds in the bucket, and removes strays', async () => {
    // As after a move from spli7 or a restore: the expenses name photos, the
    // bucket has them, the table knows none.
    seedGroups(db.sqlite, [{ id: 'g', expenses: 12, documentEvery: 3 }])
    const old = days(-30).toISOString()
    const put = (key: string, uploadedAt: string, bytes = 7) =>
      receipts.objects.set(key, {
        bytes: new Uint8Array(bytes),
        contentType: 'image/jpeg',
        uploadedAt,
      })
    for (const n of [0, 3, 6, 9]) put(`receipts/g/${seedDocId('g', n)}`, old)
    put(`receipts/g/${seedDocId('g', 500)}`, old)
    put(`receipts/nogroup/${seedDocId('x', 1)}`, old)
    put(`receipts/g/${seedDocId('g', 501)}`, days(-1).toISOString())
    put('receipts/not-a-receipt.txt', old)

    await night(NIGHT, 50)
    expect(receiptRows()).toEqual(
      [0, 3, 6, 9].map((n) => `g/${seedDocId('g', n)}`).sort(),
    )
    expect(total()).toBe(28)
    expect(Array.from(receipts.objects.keys()).sort()).toEqual(
      [
        ...[0, 3, 6, 9].map((n) => `receipts/g/${seedDocId('g', n)}`),
        // Too new to tell: its expense may not be saved yet.
        `receipts/g/${seedDocId('g', 501)}`,
        // Not a name this app gives: left alone.
        'receipts/not-a-receipt.txt',
      ].sort(),
    )
    expect(state().receipts).toMatchObject({ adopted: 4, removedObjects: 2 })
    expect(
      db.sqlite
        .prepare('SELECT COUNT(*) AS n FROM expense_documents WHERE url = ?')
        .get(documentUrl('g', seedDocId('g', 0))),
    ).toEqual({ n: 1 })
  })
})

describe('a run of the jobs', () => {
  it('gives every job its turn, however much another has to do', async () => {
    const since = new Date()
    since.setUTCMonth(since.getUTCMonth() - 2, 1)
    since.setUTCHours(0, 0, 0, 0)
    seedGroups(db.sqlite, [
      {
        id: 'big',
        people: 5,
        expenses: 1500,
        activities: 4000,
        documentEvery: 500,
      },
      { id: 'gone', expenses: 900, deletedAt: '2026-01-01T00:00:00.000Z' },
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `rent${String(i).padStart(2, '0')}`,
        expenses: 1,
        recurring: 1,
        recurringSince: since.toISOString(),
      })),
    ])
    for (let n = 0; n < 2000; n++)
      db.sqlite
        .prepare(
          "INSERT INTO receipt_files (group_id, doc_id, bytes, created_at) VALUES ('big', ?, 1, '2026-12-23T00:00:00.000Z')",
        )
        .run(seedDocId('big', n))
    const now = new Date()
    const steps: Record<string, number> = {}
    for (let run = 0; run < 4; run++) {
      const result = await tick(minutes(run * 5, now))
      expect(result).toMatchObject({ ran: true, idle: false })
      if (result.ran)
        for (const [job, n] of Object.entries(result.steps))
          steps[job] = (steps[job] ?? 0) + n
    }
    // All four had work in each of these runs, and got the same share.
    expect(steps).toEqual({ recurring: 2, cleanup: 2, receipts: 2, backup: 2 })
    expect(worstRun).toBeLessThan(50)
  })

  it('goes on with the others when one job fails', async () => {
    seedGroups(db.sqlite, [
      { id: 'small', expenses: 4 },
      { id: 'gone', expenses: 4, deletedAt: '2026-01-01T00:00:00.000Z' },
    ])
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    backups.store.put = async () => {
      throw new Error('R2 is down')
    }
    for (let run = 0; run < 10; run++) await tick(minutes(run * 5))
    error.mockRestore()
    expect(state().errors.backup.message).toBe('R2 is down')
    expect(state().cleanup).toMatchObject({ done: true, purged: 1 })
    expect(state().backup.done).toBe(false)
  })
})
