// Load a backup (spli7 or spl1t: scripts/backup-db.mjs,
// scripts/download-backup.mjs or /api/cron/backup?download=1; .json or
// .json.gz) into an EMPTY D1 database that already has the migrations
// applied. It refuses to run against a database that has groups, so it
// cannot clobber live data.
// Usage:
//   node scripts/restore-db.mjs <file>            into the local database
//   node scripts/restore-db.mjs <file> --remote   into the real one
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { d1Execute, TABLES, targetFlag } from './d1.mjs'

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
// Daily backups from the Blob store are gzipped (.json.gz).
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

function identifier(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`Unexpected column name in the backup: ${name}`)
  }
  return name
}

function insertStatements(table, rows) {
  const statements = []
  let head = ''
  let tuples = []
  let bytes = 0
  const flush = () => {
    if (tuples.length > 0) statements.push(`${head} ${tuples.join(', ')};`)
    tuples = []
    bytes = 0
  }
  for (const row of rows) {
    const columns = Object.keys(row).map(identifier)
    const rowHead = `INSERT INTO ${table} (${columns.join(', ')}) VALUES`
    const tuple = `(${columns.map((column) => literal(row[column])).join(', ')})`
    const size = Buffer.byteLength(tuple)
    if (rowHead !== head || bytes + size > MAX_STATEMENT_BYTES) flush()
    head = rowHead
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

const statements = []
for (const table of TABLES) {
  let rows = backup.tables[table] ?? []
  if (table === 'expenses') {
    // Rows from before migration 0004 have no search_text. Fill it as the
    // app does, lowercased in JavaScript: SQLite LOWER() only folds ASCII.
    rows = rows.map((row) =>
      row.search_text == null
        ? {
            ...row,
            search_text: `${row.title}\n${row.notes ?? ''}`.toLowerCase(),
          }
        : row,
    )
  }
  statements.push(...insertStatements(table, rows))
  console.log(`${table}: ${rows.length}`)
}
// participant_balances is derived and not in backups. Mark every group
// unfilled so its first balance read rebuilds the ledger.
statements.push('UPDATE groups SET balances_ready = 0;')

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
if (!process.exitCode)
  console.log(`restored into the ${target.slice(2)} database`)
