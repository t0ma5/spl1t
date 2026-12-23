// The daily backup: every table that is not derived, copied to the private
// bucket in small parts, a slice per run of the jobs Worker. SQLite writes
// each record as JSON text; the Worker joins the texts and stores them, and
// never parses or builds a row. See src/lib/backup-format.ts for the layout.
//
// Writes during the copy. A slice is one D1 batch, which is one transaction,
// and a slice holds whole groups: each group is in the backup as it was at
// one moment, with all of its rows. Groups copied in different slices are
// from moments up to minutes apart, which no row can notice, because no row
// refers to another group. A group too large for one slice is copied in
// pages, and every page reads the group's version in its own transaction: if
// the version moved, the group is started over. A group that changes four
// times in a row is copied as it comes and named in the manifest
// (`unstable`); the restore script drops rows whose parent is missing, so
// even that restores. A group created after its place was passed is in the
// next night's backup. D1 Time Travel is the second net.
import {
  BACKUP_FORMAT,
  BACKUP_REAL_COLUMNS,
  BACKUP_RECORDS,
  BACKUP_TABLES,
  backupsToDelete,
  manifestDate,
  manifestKey,
  partKey,
  partsPrefix,
  type BackupManifest,
  type BackupRecordKind,
  type BackupTable,
} from '@/lib/backup-format'
import { getD1, type SqlStatement } from '@/lib/db/client'
import type { BackupCounts, BackupState } from '@/lib/jobs/state'

/** The private bucket of the backups (the BACKUPS binding). */
export type BackupStore = {
  put(key: string, text: string): Promise<void>
  delete(keys: string[]): Promise<void>
  list(options: {
    prefix: string
    /** With '/', `prefixes` are the folders directly under `prefix`. */
    delimiter?: string
    cursor?: string
    limit?: number
  }): Promise<{ keys: string[]; prefixes: string[]; cursor?: string }>
}

/**
 * What a slice may hold, in rows: an expense counts as itself, its payer and
 * one share per participant of its group, an activity as one. A slice of this
 * size is a part of some 75 kB. See RUN_STEPS for why it is not larger.
 */
export const BACKUP_SLICE_ROWS = 750
/** Groups looked at to fill one slice. */
const PLAN_GROUPS = 200
/** A page of a large group is never shorter, however many people it has. */
const BIG_MIN_PAGE = 20
/** A large group that changed is started over this often. */
const BIG_RETRIES = 3
/** Folders of unfinished backups older than this are removed. */
const STALE_DAYS = 3

/** D1 queries and store calls one step makes at most. */
export const BACKUP_STEP_OPS = 6

const column = (table: BackupTable, alias: string, name: string) =>
  BACKUP_REAL_COLUMNS[table]?.includes(name)
    ? `CASE WHEN ${alias}.${name} IS NULL THEN NULL
            ELSE printf('%!.17g', ${alias}.${name}) END`
    : `${alias}.${name}`

/** `json_array(...)` of a record: its columns, then its children. */
function recordSql(kind: BackupRecordKind, alias: string): string {
  const { table, children } = BACKUP_RECORDS[kind]
  const own = BACKUP_TABLES[table].map((name) => column(table, alias, name))
  const nested = children.map((child) => {
    const values = (BACKUP_TABLES[child.table] as readonly string[])
      .filter((name) => name !== child.parent)
      .map((name) => column(child.table, 'x', name))
      .join(', ')
    const from = `FROM ${child.table} x WHERE x.${child.parent} = ${alias}.id`
    return 'single' in child && child.single
      ? `json((SELECT json_array(${values}) ${from}))`
      : // By rowid: the order the rows were written in, which the split of
        // an expense depends on.
        `json((SELECT json_group_array(json(v)) FROM (
           SELECT json_array(${values}) AS v ${from} ORDER BY x.rowid)))`
  })
  return `json_array(${[...own, ...nested].join(', ')})`
}

/** The record and how many rows of each child table it holds. */
function recordSelect(kind: BackupRecordKind, alias: string, extra = '') {
  const { table, children } = BACKUP_RECORDS[kind]
  const own = BACKUP_TABLES[table].length
  const counts = children.map((child, index) =>
    'single' in child && child.single
      ? `(json_type(j, '$[${own + index}]') = 'array') AS c${index}`
      : `json_array_length(j, '$[${own + index}]') AS c${index}`,
  )
  return {
    outer: ['j', ...counts].join(', '),
    inner: `${recordSql(kind, alias)} AS j${extra}`,
  }
}

type RecordRow = { j: string; [count: string]: unknown }

/** Add the rows of one statement to the counts; their texts, joined. */
function take(
  kind: BackupRecordKind,
  rows: RecordRow[],
  counts: BackupCounts,
): string {
  const { table, children } = BACKUP_RECORDS[kind]
  counts[table] = (counts[table] ?? 0) + rows.length
  const texts: string[] = []
  for (const row of rows) {
    texts.push(row.j)
    for (let index = 0; index < children.length; index++) {
      const name = children[index].table
      counts[name] = (counts[name] ?? 0) + Number(row[`c${index}`] ?? 0)
    }
  }
  return texts.join(',')
}

const IN_RANGE = '(SELECT id FROM groups WHERE rowid > ?1 AND rowid <= ?2)'

function headsSelect(db: Db, after: number, upTo: number): SqlStatement {
  const { outer, inner } = recordSelect('g', 'g')
  return db
    .prepare(
      `SELECT ${outer} FROM (SELECT ${inner} FROM groups g
         WHERE g.rowid > ?1 AND g.rowid <= ?2 ORDER BY g.rowid)`,
    )
    .bind(after, upTo)
}

type Db = Awaited<ReturnType<typeof getD1>>

type PlanRow = {
  rid: number
  id: string
  version: number
  people: number
  expenses: number
  activities: number
}

const groupWeight = (row: PlanRow) =>
  2 + row.expenses * (3 + row.people) + row.activities

/** The cursor of a page of a large group: the sort key of its last row. */
type PageKey = (string | number)[]

function expensesPage(
  db: Db,
  groupId: string,
  after: PageKey | null,
  n: number,
) {
  const { outer, inner } = recordSelect(
    'e',
    'e',
    ', e.expense_date AS k0, e.created_at AS k1, e.id AS k2',
  )
  const keyset = after
    ? `AND (e.expense_date < ?3 OR (e.expense_date = ?3 AND e.created_at < ?4)
        OR (e.expense_date = ?3 AND e.created_at = ?4 AND e.id < ?5))`
    : ''
  return db
    .prepare(
      `SELECT ${outer}, k0, k1, k2 FROM (SELECT ${inner} FROM expenses e
         WHERE e.group_id = ?1 ${keyset}
         ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC LIMIT ?2)`,
    )
    .bind(groupId, n, ...(after ?? []))
}

function activitiesPage(
  db: Db,
  groupId: string,
  after: PageKey | null,
  n: number,
) {
  const { outer, inner } = recordSelect('a', 'a', ', a.time AS k0, a.id AS k1')
  const keyset = after ? 'AND (a.time < ?3 OR (a.time = ?3 AND a.id < ?4))' : ''
  return db
    .prepare(
      `SELECT ${outer}, k0, k1 FROM (SELECT ${inner} FROM activities a
         WHERE a.group_id = ?1 ${keyset}
         ORDER BY a.time DESC, a.id DESC LIMIT ?2)`,
    )
    .bind(groupId, n, ...(after ?? []))
}

async function putPart(
  state: BackupState,
  store: BackupStore,
  texts: Partial<Record<BackupRecordKind, string>>,
) {
  const body = (Object.keys(texts) as BackupRecordKind[])
    .map((kind) => `"${kind}":[${texts[kind]}]`)
    .join(',')
  // The object first, then the counter: a run killed in between writes the
  // same part again.
  await store.put(partKey(state.day, state.part + 1), `{${body}}`)
  state.part += 1
}

function startBig(state: BackupState, group: PlanRow) {
  const retried = state.retry?.id === group.id ? state.retry.tries : 0
  const checked = retried < BIG_RETRIES
  if (!checked && !state.unstable.includes(group.id)) {
    state.unstable.push(group.id)
  }
  state.big = {
    rowid: group.rid,
    id: group.id,
    version: group.version,
    people: group.people,
    phase: 'expenses',
    after: null,
    part: state.part,
    rows: { ...state.rows },
    checked,
  }
}

/** One page of a group that does not fit a slice. */
async function bigStep(state: BackupState, store: BackupStore) {
  const db = await getD1()
  const big = state.big!
  const first = big.phase === 'expenses' && big.after === null
  const length =
    big.phase === 'expenses'
      ? Math.max(BIG_MIN_PAGE, Math.floor(BACKUP_SLICE_ROWS / (3 + big.people)))
      : BACKUP_SLICE_ROWS
  const after = big.after ? (JSON.parse(big.after) as PageKey) : null
  const results = await db.batch([
    db
      .prepare('SELECT version FROM groups WHERE rowid = ? AND id = ?')
      .bind(big.rowid, big.id),
    big.phase === 'expenses'
      ? expensesPage(db, big.id, after, length)
      : activitiesPage(db, big.id, after, length),
    ...(first ? [headsSelect(db, big.rowid - 1, big.rowid)] : []),
  ])
  const version = (results[0].results as { version: number }[])[0]?.version
  if (version === undefined || (big.checked && version !== big.version)) {
    // Deleted, or changed since its first page: what was written of it is
    // overwritten by the parts that follow.
    state.part = big.part
    state.rows = big.rows
    state.big = null
    if (version === undefined) {
      state.group = big.rowid
      state.retry = null
    } else {
      const tries = state.retry?.id === big.id ? state.retry.tries : 0
      state.retry = { id: big.id, tries: tries + 1 }
    }
    return
  }
  const rows = results[1].results as (RecordRow & {
    k0: string
    k1: string
    k2?: string
  })[]
  const kind = big.phase === 'expenses' ? 'e' : 'a'
  const texts: Partial<Record<BackupRecordKind, string>> = {}
  if (first) texts.g = take('g', results[2].results as RecordRow[], state.rows)
  texts[kind] = take(kind, rows, state.rows)
  await putPart(state, store, texts)

  const last = rows[rows.length - 1]
  if (rows.length >= length && last) {
    big.after = JSON.stringify(
      kind === 'e' ? [last.k0, last.k1, last.k2] : [last.k0, last.k1],
    )
  } else if (big.phase === 'expenses') {
    big.phase = 'activities'
    big.after = null
  } else {
    state.group = big.rowid
    state.big = null
    state.retry = null
  }
}

/** One slice of the copy. True when every group is copied. */
async function copyStep(state: BackupState, store: BackupStore) {
  if (state.big) {
    await bigStep(state, store)
    return false
  }
  const db = await getD1()
  const { results: plan } = await db
    .prepare(
      `SELECT g.rowid AS rid, g.id, g.version,
         (SELECT COUNT(*) FROM participants WHERE group_id = g.id) AS people,
         (SELECT COUNT(*) FROM expenses WHERE group_id = g.id) AS expenses,
         (SELECT COUNT(*) FROM activities WHERE group_id = g.id) AS activities
       FROM groups g WHERE g.rowid > ?1 ORDER BY g.rowid LIMIT ?2`,
    )
    .bind(state.group, state.narrow ? 1 : PLAN_GROUPS)
    .all<PlanRow>()
  if (plan.length === 0) return true
  if (groupWeight(plan[0]) > BACKUP_SLICE_ROWS) {
    startBig(state, plan[0])
    state.narrow = false
    return false
  }
  let weight = 0
  let groups = 0
  for (const row of plan) {
    const next = weight + groupWeight(row)
    if (groups > 0 && next > BACKUP_SLICE_ROWS) break
    weight = next
    groups += 1
  }
  const upTo = plan[groups - 1].rid
  // The groups may have grown since they were counted.
  const limit = BACKUP_SLICE_ROWS * 2
  const e = recordSelect('e', 'e')
  const a = recordSelect('a', 'a')
  const results = await db.batch([
    headsSelect(db, state.group, upTo),
    db
      .prepare(
        `SELECT ${e.outer} FROM (SELECT ${e.inner} FROM expenses e
           WHERE e.group_id IN ${IN_RANGE} LIMIT ?3)`,
      )
      .bind(state.group, upTo, limit + 1),
    db
      .prepare(
        `SELECT ${a.outer} FROM (SELECT ${a.inner} FROM activities a
           WHERE a.group_id IN ${IN_RANGE} LIMIT ?3)`,
      )
      .bind(state.group, upTo, limit + 1),
  ])
  const [heads, expenses, activities] = results.map(
    (result) => result.results as RecordRow[],
  )
  if (expenses.length > limit || activities.length > limit) {
    // Far more than counted: take one group, and that one in pages.
    if (groups === 1) startBig(state, plan[0])
    state.narrow = groups > 1
    return false
  }
  await putPart(state, store, {
    g: take('g', heads, state.rows),
    e: take('e', expenses, state.rows),
    a: take('a', activities, state.rows),
  })
  state.group = upTo
  state.narrow = false
  return false
}

const dayBefore = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) - days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)

/**
 * Remove one folder page of the backups that are past their time: 30 daily
 * and 12 monthly complete ones are kept. What is complete is read from the
 * bucket (its manifests), not from the database: a restored database must
 * not make the backups newer than itself look unfinished.
 */
async function pruneStep(state: BackupState, store: BackupStore) {
  const manifests = await store.list({ prefix: 'manifests/', limit: 1000 })
  const complete = manifests.keys.flatMap((key) => manifestDate(key) ?? [])
  const expired = new Set(backupsToDelete(complete))
  const folders = await store.list({ prefix: 'parts/', delimiter: '/' })
  const stale = dayBefore(state.day, STALE_DAYS)
  const victim =
    Array.from(expired).sort()[0] ??
    folders.prefixes
      .map((prefix) => prefix.slice('parts/'.length, -1))
      .filter((date) => !complete.includes(date) && date < stale)
      .sort()[0]
  if (!victim) {
    state.pruned = true
    return
  }
  const parts = await store.list({ prefix: partsPrefix(victim), limit: 500 })
  // The parts first: while the manifest is there, a run that is killed here
  // finds this backup again.
  if (parts.keys.length > 0) await store.delete(parts.keys)
  if (!parts.cursor && expired.has(victim)) {
    await store.delete([manifestKey(victim)])
  }
}

/**
 * One slice of the backup. `also` is the note for /api/health, to be saved
 * in the same transaction as the state that says the backup is complete.
 */
export async function backupStep(
  state: BackupState,
  now: Date,
  store: BackupStore | null,
): Promise<{ key: string; value: string } | undefined> {
  if (!store) {
    state.done = true
    return
  }
  if (!state.copied) {
    if (!(await copyStep(state, store))) return
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      date: state.day,
      startedAt: state.startedAt,
      finishedAt: now.toISOString(),
      parts: state.part,
      rows: Object.fromEntries(
        Object.keys(BACKUP_TABLES).map((table) => [
          table,
          state.rows[table] ?? 0,
        ]),
      ),
      tables: BACKUP_TABLES,
      records: BACKUP_RECORDS,
      realColumns: BACKUP_REAL_COLUMNS,
      unstable: state.unstable,
    }
    // Last: only a backup with a manifest is complete.
    await store.put(manifestKey(state.day), JSON.stringify(manifest))
    state.copied = true
    return {
      key: 'backup',
      value: JSON.stringify({
        date: manifest.date,
        startedAt: manifest.startedAt,
        finishedAt: manifest.finishedAt,
        parts: manifest.parts,
        rows: manifest.rows,
      }),
    }
  }
  if (!state.pruned) await pruneStep(state, store)
  state.done = state.pruned
}

export function resetBackup(day: string, now: Date): BackupState {
  return {
    day,
    done: false,
    startedAt: now.toISOString(),
    group: 0,
    part: 0,
    rows: {},
    narrow: false,
    big: null,
    retry: null,
    unstable: [],
    copied: false,
    pruned: false,
  }
}
