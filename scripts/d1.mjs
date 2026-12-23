// Run SQL on the spl1t D1 database through wrangler. Shared by backup-db.mjs
// and restore-db.mjs. The target is the LOCAL database (.wrangler/state)
// unless --remote is on the command line, so a slip never reaches live data.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

export const DATABASE = 'spl1t'

// Same list and order as BACKUP_TABLES in src/lib/backups.ts.
export const TABLES = [
  'groups',
  'participants',
  'expenses',
  'expense_paid_by',
  'expense_paid_for',
  'expense_documents',
  'tags',
  'expense_tags',
  'recurring_expense_links',
  'activities',
]

/** `--remote` only when asked for in so many words. */
export function targetFlag(argv = process.argv.slice(2)) {
  return argv.includes('--remote') ? '--remote' : '--local'
}

/**
 * `wrangler d1 execute` with --json: one entry per statement, each with its
 * `results` rows. Pass ['--command', sql] or ['--file', path].
 */
export function d1Execute(target, args) {
  // Through node, not the .cmd shim: no shell, so the SQL needs no quoting.
  const wrangler = join(
    process.cwd(),
    'node_modules',
    'wrangler',
    'bin',
    'wrangler.js',
  )
  const result = spawnSync(
    process.execPath,
    [wrangler, 'd1', 'execute', DATABASE, target, '--json', '--yes', ...args],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 },
  )
  if (result.status !== 0) {
    throw new Error(
      `wrangler d1 execute failed:\n${result.stdout}\n${result.stderr}`.trim(),
    )
  }
  return JSON.parse(result.stdout.slice(result.stdout.indexOf('[')))
}
