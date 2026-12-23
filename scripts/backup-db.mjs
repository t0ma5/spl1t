// Dump every app table from D1 to backups/spl1t-backup-<date>.json, in the
// same format as spli7 (spli7-backup-1), so either app's dump restores here.
// Usage:
//   node scripts/backup-db.mjs            the local database
//   node scripts/backup-db.mjs --remote   the real one (needs wrangler login)
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { d1Execute, TABLES, targetFlag } from './d1.mjs'

const target = targetFlag()
// One wrangler call: a statement per table, results in the same order.
const results = d1Execute(target, [
  '--command',
  TABLES.map((table) => `SELECT * FROM ${table}`).join('; '),
])
const tables = Object.fromEntries(
  TABLES.map((table, index) => [table, results[index].results]),
)

const exportedAt = new Date().toISOString()
const dir = join(process.cwd(), 'backups')
mkdirSync(dir, { recursive: true })
const file = join(dir, `spl1t-backup-${exportedAt.slice(0, 10)}.json`)
writeFileSync(
  file,
  JSON.stringify({ ok: true, format: 'spli7-backup-1', exportedAt, tables }),
)
const counts = TABLES.map((t) => `${t}=${tables[t].length}`).join(' ')
console.log(`wrote ${file} (${target.slice(2)})\n${counts}`)
