// The layout of a backup in the bucket, shared by the jobs Worker that
// writes it (src/lib/jobs/backup.ts) and the script that turns it back into
// tables (scripts/download-backup.mjs). Plain data, no imports.
//
//   manifests/spl1t-backup-<date>.json   written last: the backup is complete
//   parts/<date>/000001.json ...         {"g":[...],"e":[...],"a":[...]}
//
// A part holds records as JSON arrays that SQLite wrote: a group with its
// participants and tags ("g"), an expense with its payers, shares,
// documents, tag links and recurring link ("e"), an activity ("a"). The
// values come first, in the order of the column lists below, then one array
// (of arrays) per child table.

export const BACKUP_FORMAT = 'spl1t-backup-2'
/** What scripts/restore-db.mjs reads, and what spli7 writes. */
export const RESTORE_FORMAT = 'spli7-backup-1'

/**
 * Every table of a backup and its columns, in an order that restores without
 * breaking a foreign key. Left out on purpose: pin_attempts (short-lived
 * rate limits), participant_balances (derived, the restore rebuilds it),
 * receipt_files and app_state (rebuilt by the jobs), version_conflict
 * (always empty). src/server/jobs.test.ts fails when a migration adds a
 * table or a column that is neither here nor in that list.
 */
export const BACKUP_TABLES = {
  groups: [
    'id',
    'name',
    'information',
    'currency',
    'currency_code',
    'pin_hash',
    'default_split_mode',
    'fixed_expense_date_groups',
    'version',
    'created_at',
    'last_activity_at',
    'last_seen_at',
    'deleted_at',
    'balances_ready',
  ],
  participants: ['id', 'group_id', 'name', 'sort_order', 'payment_methods'],
  expenses: [
    'id',
    'group_id',
    'expense_date',
    'title',
    'category_id',
    'amount',
    'original_amount',
    'original_currency',
    'conversion_rate',
    'is_reimbursement',
    'split_mode',
    'created_at',
    'notes',
    'recurrence_rule',
    'search_text',
    'recurring_series_id',
    'recurrence_interval',
    'recurrence_end_date',
  ],
  expense_paid_by: ['expense_id', 'participant_id', 'amount'],
  expense_paid_for: ['expense_id', 'participant_id', 'shares', 'owed'],
  expense_documents: ['id', 'expense_id', 'url', 'width', 'height'],
  tags: ['id', 'group_id', 'name', 'normalized_name'],
  expense_tags: ['expense_id', 'tag_id'],
  recurring_expense_links: [
    'id',
    'group_id',
    'current_frame_expense_id',
    'next_expense_created_at',
    'next_expense_date',
    'anchor_day',
  ],
  activities: [
    'id',
    'group_id',
    'time',
    'activity_type',
    'participant_id',
    'expense_id',
    'data',
  ],
} as const

export type BackupTable = keyof typeof BACKUP_TABLES

export const NOT_IN_BACKUP = [
  'pin_attempts',
  'participant_balances',
  'receipt_files',
  'app_state',
  'version_conflict',
]

/**
 * Numbers SQLite's JSON would round to 15 digits travel as text with 17,
 * which is every digit a double has. The download script makes them numbers
 * again.
 */
export const BACKUP_REAL_COLUMNS: Partial<Record<BackupTable, string[]>> = {
  expenses: ['conversion_rate'],
}

/**
 * The child tables nested in a record, in order, after the record's own
 * columns. `parent` is the child's column that holds the record's id: it is
 * not repeated in the child's values. `single`: one row or null.
 */
export const BACKUP_RECORDS = {
  g: {
    table: 'groups',
    children: [
      { table: 'participants', parent: 'group_id' },
      { table: 'tags', parent: 'group_id' },
    ],
  },
  e: {
    table: 'expenses',
    children: [
      { table: 'expense_paid_by', parent: 'expense_id' },
      { table: 'expense_paid_for', parent: 'expense_id' },
      { table: 'expense_documents', parent: 'expense_id' },
      { table: 'expense_tags', parent: 'expense_id' },
      {
        table: 'recurring_expense_links',
        parent: 'current_frame_expense_id',
        single: true,
      },
    ],
  },
  a: { table: 'activities', children: [] },
} as const

export type BackupRecordKind = keyof typeof BACKUP_RECORDS

export const manifestKey = (date: string) =>
  `manifests/spl1t-backup-${date}.json`
export const partKey = (date: string, part: number) =>
  `parts/${date}/${String(part).padStart(6, '0')}.json`
export const partsPrefix = (date: string) => `parts/${date}/`

export function manifestDate(key: string): string | null {
  return (
    /^manifests\/spl1t-backup-(\d{4}-\d{2}-\d{2})\.json$/.exec(key)?.[1] ?? null
  )
}

const KEEP_DAILY = 30
const KEEP_MONTHLY = 12

/**
 * Which dated backups to delete: all but the newest `KEEP_DAILY` days and the
 * first backup of each of the last `KEEP_MONTHLY` months.
 */
export function backupsToDelete(dates: string[]): string[] {
  const sorted = Array.from(new Set(dates)).sort().reverse()
  const keep = new Set(sorted.slice(0, KEEP_DAILY))
  const firstOfMonth = new Map<string, string>()
  for (const date of sorted) firstOfMonth.set(date.slice(0, 7), date)
  Array.from(firstOfMonth.entries())
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .slice(0, KEEP_MONTHLY)
    .forEach(([, date]) => keep.add(date))
  return sorted.filter((date) => !keep.has(date))
}

export type BackupManifest = {
  format: typeof BACKUP_FORMAT
  date: string
  startedAt: string
  finishedAt: string
  parts: number
  /** Rows in the backup, by table. */
  rows: Record<string, number>
  tables: Record<string, readonly string[]>
  records: typeof BACKUP_RECORDS
  realColumns: typeof BACKUP_REAL_COLUMNS
  /** Groups that were copied while they changed. */
  unstable: string[]
}

/**
 * Turn the records of one part into table rows (objects by column name) and
 * add them to `tables`. Used by the download script and the tests.
 */
export function flattenBackupPart(
  part: Partial<Record<BackupRecordKind, unknown[][]>>,
  tables: Record<string, Record<string, unknown>[]>,
) {
  const real = (table: BackupTable) => BACKUP_REAL_COLUMNS[table] ?? []
  const row = (table: BackupTable, columns: string[], values: unknown[]) => {
    const out: Record<string, unknown> = {}
    columns.forEach((column, index) => {
      const value = values[index] ?? null
      out[column] =
        value !== null && real(table).includes(column) ? Number(value) : value
    })
    ;(tables[table] ??= []).push(out)
    return out
  }
  for (const kind of Object.keys(BACKUP_RECORDS) as BackupRecordKind[]) {
    const { table, children } = BACKUP_RECORDS[kind]
    const columns = BACKUP_TABLES[table] as readonly string[]
    for (const record of part[kind] ?? []) {
      const parent = row(table, [...columns], record)
      children.forEach((child, index) => {
        const nested = record[columns.length + index] as
          unknown[][] | unknown[] | null
        if (nested === null || nested === undefined) return
        const childColumns = (
          BACKUP_TABLES[child.table] as readonly string[]
        ).filter((column) => column !== child.parent)
        const rows = (
          'single' in child && child.single ? [nested] : nested
        ) as unknown[][]
        for (const values of rows) {
          row(child.table, childColumns, values)[child.parent] = parent.id
        }
      })
    }
  }
}
