// Download one of the daily backups the jobs Worker writes to the private
// bucket spl1t-backups, and turn its parts into one file that
// scripts/restore-db.mjs reads.
// Usage:
//   node scripts/download-backup.mjs                  the newest, local bucket
//   node scripts/download-backup.mjs 2026-12-24       that day's
//   node scripts/download-backup.mjs latest --remote  from the real bucket
// The file lands in backups/ (gitignored). A backup is complete only when
// its manifest exists: the manifest is written last.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BACKUP_BUCKET,
  d1Execute,
  loadTs,
  r2Get,
  TABLES,
  targetFlag,
} from './d1.mjs'

const argv = process.argv.slice(2)
const target = targetFlag(argv)
const wanted = argv.find((arg) => !arg.startsWith('--')) ?? 'latest'
const format = await loadTs('src/lib/backup-format.ts')

const readManifest = (date) => {
  const bytes = r2Get(target, BACKUP_BUCKET, format.manifestKey(date))
  return bytes ? JSON.parse(bytes.toString('utf8')) : null
}

let manifest = null
if (wanted === 'latest') {
  // The database knows the last complete backup; if it cannot say (it may
  // be the thing that is broken), look for the newest manifest by date.
  let known
  try {
    const [answer] = d1Execute(target, [
      '--command',
      "SELECT json_extract(value, '$.date') AS date FROM app_state WHERE key = 'backup'",
    ])
    known = answer.results[0]?.date
  } catch {
    known = undefined
  }
  if (known) manifest = readManifest(known)
  for (let back = 0; !manifest && back < 40; back++) {
    const date = new Date(Date.now() - back * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10)
    manifest = readManifest(date)
  }
} else if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(wanted)) {
  manifest = readManifest(wanted)
} else {
  console.error(
    'Usage: node scripts/download-backup.mjs [latest|YYYY-MM-DD] [--remote]',
  )
  process.exit(1)
}
if (!manifest) {
  console.error(
    `No complete backup for ${wanted} in the ${target.slice(2)} bucket ${BACKUP_BUCKET}.`,
  )
  process.exit(1)
}
if (manifest.format !== format.BACKUP_FORMAT) {
  console.error(`Unknown backup format: ${manifest.format}`)
  process.exit(1)
}

const tables = Object.fromEntries(TABLES.map((table) => [table, []]))
for (let part = 1; part <= manifest.parts; part++) {
  const key = format.partKey(manifest.date, part)
  const bytes = r2Get(target, BACKUP_BUCKET, key)
  if (!bytes) {
    console.error(`The backup is damaged: ${key} is missing.`)
    process.exit(1)
  }
  format.flattenBackupPart(JSON.parse(bytes.toString('utf8')), tables)
  if (part % 20 === 0) console.log(`${part} of ${manifest.parts} parts`)
}

// The manifest says how many rows the Worker wrote.
const wrong = TABLES.filter(
  (table) => tables[table].length !== (manifest.rows[table] ?? 0),
)
if (wrong.length > 0) {
  console.error(
    `The backup is damaged: ${wrong
      .map((t) => `${t} has ${tables[t].length} rows, not ${manifest.rows[t]}`)
      .join('; ')}.`,
  )
  process.exit(1)
}

const dir = join(process.cwd(), 'backups')
mkdirSync(dir, { recursive: true })
const file = join(dir, `spl1t-backup-${manifest.date}.json`)
writeFileSync(
  file,
  JSON.stringify({
    ok: true,
    format: format.RESTORE_FORMAT,
    exportedAt: manifest.finishedAt,
    startedAt: manifest.startedAt,
    unstable: manifest.unstable,
    tables,
  }),
)
console.log(
  `wrote ${file} (${target.slice(2)}, ${manifest.parts} parts)\n` +
    TABLES.map((t) => `${t}=${tables[t].length}`).join(' '),
)
if (manifest.unstable.length > 0) {
  console.log(
    `Copied while they changed, so rows of them may be missing: ${manifest.unstable.join(', ')}`,
  )
}
