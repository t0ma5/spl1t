// Load a backup into an EMPTY D1 database that already has the migrations
// applied. It reads the file of scripts/download-backup.mjs (the daily
// backups of this app), of scripts/backup-db.mjs, and a backup made by
// spli7 (.json or .json.gz). It refuses to run against a database that has
// groups, so it cannot clobber live data.
// Usage:
//   node scripts/restore-db.mjs <file>            into the local database
//   node scripts/restore-db.mjs <file> --remote   into the real one
//
// The balances are restored too: every share gets its amount and every
// participant their sums here, so no request has to work them out (for a
// group of 5,000 expenses that is more CPU time than a request may use).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { d1Execute, loadTs, TABLES, targetFlag } from './d1.mjs'

// D1 allows 100 KB per SQL statement; stay well under it.
const MAX_STATEMENT_BYTES = 50_000

const argv = process.argv.slice(2)
const file = argv.find((arg) => !arg.startsWith('--'))
if (!file) {
  console.error('Usage: node scripts/restore-db.mjs <file> [--remote]')
  process.exit(1)
}
const target = targetFlag(argv)
const raw = readFileSync(file)
// spli7's daily backups are gzipped (.json.gz).
const backup = JSON.parse(
  (file.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'),
)
if (backup.format !== 'spli7-backup-1') {
  console.error(`Unknown backup format: ${backup.format}`)
  process.exit(1)
}

// The values go into the SQL text (a file has no bound parameters), so every
// one is written as a literal here and every name is checked.
function literal(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`
  throw new Error(`Cannot restore a value of type ${typeof value}`)
}

function insertStatements(table, columns, rows) {
  const head = `INSERT INTO ${table} (${columns.join(', ')}) VALUES`
  const statements = []
  let tuples = []
  let bytes = 0
  const flush = () => {
    if (tuples.length > 0) statements.push(`${head} ${tuples.join(', ')};`)
    tuples = []
    bytes = 0
  }
  for (const row of rows) {
    const tuple = `(${columns.map((column) => literal(row[column])).join(', ')})`
    const size = Buffer.byteLength(tuple)
    if (bytes + size > MAX_STATEMENT_BYTES) flush()
    tuples.push(tuple)
    bytes += size
  }
  flush()
  return statements
}

let existing
try {
  ;[existing] = d1Execute(target, [
    '--command',
    'SELECT COUNT(*) AS n FROM groups',
  ])
} catch (error) {
  console.error(
    `Cannot read the ${target.slice(2)} database. Are the migrations applied (npm run db:migrate:${target.slice(2)})?\n${error.message}`,
  )
  process.exit(1)
}
if (Number(existing.results[0].n) > 0) {
  console.error(
    'Target database already has groups. Restore into an empty one.',
  )
  process.exit(1)
}

const { BACKUP_TABLES } = await loadTs('src/lib/backup-format.ts')
const tables = Object.fromEntries(
  TABLES.map((table) => [table, backup.tables[table] ?? []]),
)

// Rows from before migration 0004 have no search_text. Fill it as the app
// does, lowercased in JavaScript: SQLite LOWER() only folds ASCII.
tables.expenses = tables.expenses.map((row) =>
  row.search_text == null
    ? { ...row, search_text: `${row.title}\n${row.notes ?? ''}`.toLowerCase() }
    : row,
)

// A row whose parent is not in the backup cannot be inserted. A daily backup
// copies a group at one moment, so this only happens for a group that kept
// changing while it was copied (the backup's `unstable` list).
const ids = (table) => new Set(tables[table].map((row) => row.id))
function keepWithParent(table, parents) {
  const before = tables[table].length
  tables[table] = tables[table].filter((row) =>
    Object.entries(parents).every(
      ([column, known]) => row[column] == null || known.has(row[column]),
    ),
  )
  const dropped = before - tables[table].length
  if (dropped > 0) {
    console.warn(`${table}: left out ${dropped} rows without their parent`)
  }
}
const groupIds = ids('groups')
keepWithParent('participants', { group_id: groupIds })
keepWithParent('tags', { group_id: groupIds })
keepWithParent('expenses', { group_id: groupIds })
const participantIds = ids('participants')
const expenseIds = ids('expenses')
for (const table of ['expense_paid_by', 'expense_paid_for']) {
  keepWithParent(table, {
    expense_id: expenseIds,
    participant_id: participantIds,
  })
}
keepWithParent('expense_documents', { expense_id: expenseIds })
keepWithParent('expense_tags', { expense_id: expenseIds, tag_id: ids('tags') })
keepWithParent('recurring_expense_links', {
  group_id: groupIds,
  current_frame_expense_id: expenseIds,
})
keepWithParent('activities', { group_id: groupIds })

// Shares that never got their amount (groups nobody opened since the ledger
// came, or a backup from before it): work it out now, with the app's own
// split. Amounts that are in the backup are kept as they are.
const sharesOf = new Map()
for (const row of tables.expense_paid_for) {
  if (!sharesOf.has(row.expense_id)) sharesOf.set(row.expense_id, [])
  sharesOf.get(row.expense_id).push(row)
}
const unfilled = tables.expenses.filter((expense) =>
  (sharesOf.get(expense.id) ?? []).some((row) => row.owed == null),
)
if (unfilled.length > 0) {
  const { expenseOwedAmounts } = await loadTs('src/lib/balance-ledger.ts')
  for (const expense of unfilled) {
    // In the order the app reads the shares of an expense.
    const rows = sharesOf
      .get(expense.id)
      .slice()
      .sort((a, b) =>
        a.participant_id < b.participant_id
          ? -1
          : a.participant_id > b.participant_id
            ? 1
            : 0,
      )
    const owed = expenseOwedAmounts({
      id: expense.id,
      amount: expense.amount,
      splitMode: expense.split_mode,
      paidFor: rows.map((row) => ({
        participantId: row.participant_id,
        shares: row.shares,
      })),
    })
    rows.forEach((row, index) => {
      row.owed = owed[index].owed
    })
  }
  console.log(`worked out the shares of ${unfilled.length} expenses`)
}

const statements = []
for (const table of TABLES) {
  // Only the columns this database has: a backup may carry others.
  const columns = BACKUP_TABLES[table].filter((column) =>
    tables[table].some((row) => column in row),
  )
  statements.push(...insertStatements(table, columns, tables[table]))
  console.log(`${table}: ${tables[table].length}`)
}
// The sums of every participant, as the app keeps them with each write
// (balanceRefresh in src/lib/db/d1.ts), for all groups at once.
statements.push(
  [
    'INSERT INTO participant_balances (group_id, participant_id, paid, owed)',
    'SELECT group_id, participant_id, SUM(paid), SUM(owed) FROM (',
    'SELECT e.group_id, pb.participant_id, pb.amount AS paid, 0 AS owed',
    'FROM expense_paid_by pb INNER JOIN expenses e ON e.id = pb.expense_id',
    'UNION ALL',
    'SELECT e.group_id, pf.participant_id, 0 AS paid, IFNULL(pf.owed, 0) AS owed',
    'FROM expense_paid_for pf INNER JOIN expenses e ON e.id = pf.expense_id',
    ') GROUP BY group_id, participant_id;',
  ].join(' '),
  'UPDATE groups SET balances_ready = 1;',
)

const dir = mkdtempSync(join(tmpdir(), 'spl1t-restore-'))
const sqlFile = join(dir, 'restore.sql')
try {
  writeFileSync(sqlFile, statements.join('\n'))
  d1Execute(target, ['--file', sqlFile])
} catch (error) {
  console.error(
    `Restore failed. The database may hold part of the backup: empty it before trying again.\n${error.message}`,
  )
  process.exitCode = 1
} finally {
  // The file holds real people's data.
  rmSync(dir, { recursive: true, force: true })
}
if (!process.exitCode) {
  console.log(
    `restored into the ${target.slice(2)} database, balances included.\n` +
      'Receipt photos are not in a backup: they stay in the bucket spl1t-receipts, ' +
      'and the nightly jobs count them again (PORT.md).',
  )
}
