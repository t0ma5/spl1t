// Make a file of made-up groups (thousands of expenses) for trying the app,
// the jobs Worker and a restore on this machine: no real data anywhere.
// Usage:
//   node scripts/seed-local.mjs [expenses of the largest group, default 5000]
//   node scripts/restore-db.mjs backups/seed.json     into the local database
// The file has the format of a backup. A quarter of its shares come without
// their amounts, as in a backup from before the balance ledger.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { loadTs, TABLES } from './d1.mjs'

const largest = Number(process.argv[2] ?? 5000)
const { seedGroups } = await loadTs('src/server/seed-test-db.ts')

const sqlite = new DatabaseSync(':memory:')
const migrations = join(process.cwd(), 'migrations')
for (const name of readdirSync(migrations).sort()) {
  if (name.endsWith('.sql')) sqlite.exec(readFileSync(join(migrations, name), 'utf8'))
}

const monthsAgo = new Date()
monthsAgo.setUTCMonth(monthsAgo.getUTCMonth() - 2, 1)
monthsAgo.setUTCHours(0, 0, 0, 0)
const daysAgo = (days) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
seedGroups(sqlite, [
  { id: 'big', people: 6, expenses: largest, documentEvery: 100 },
  { id: 'wide', people: 20, expenses: 400 },
  { id: 'gone', people: 4, expenses: 300, deletedAt: daysAgo(45) },
  { id: 'grace', expenses: 20, deletedAt: daysAgo(3) },
  { id: 'stale', expenses: 20, lastActivityAt: '2024-01-01T00:00:00.000Z' },
  ...Array.from({ length: 60 }, (_, i) => ({
    id: `g${String(i).padStart(3, '0')}`,
    expenses: 15,
    recurring: i % 6 === 0 ? 1 : 0,
    recurringSince: monthsAgo.toISOString(),
  })),
])

const tables = Object.fromEntries(
  TABLES.map((table) => [
    table,
    sqlite.prepare(`SELECT * FROM ${table}`).all(),
  ]),
)
tables.expense_paid_for.forEach((row, index) => {
  if (row.expense_id.startsWith('wide-') || index % 97 === 0) row.owed = null
})
const dir = join(process.cwd(), 'backups')
mkdirSync(dir, { recursive: true })
const file = join(dir, 'seed.json')
writeFileSync(
  file,
  JSON.stringify({
    ok: true,
    format: 'spli7-backup-1',
    exportedAt: new Date().toISOString(),
    tables,
  }),
)
console.log(
  `wrote ${file}\n${TABLES.map((t) => `${t}=${tables[t].length}`).join(' ')}`,
)
