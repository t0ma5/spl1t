// Run SQL on the spl1t D1 database and read or write its R2 buckets through
// wrangler. Shared by the backup, download, restore and receipt scripts.
// The target is the LOCAL database and buckets (.wrangler/state) unless
// --remote is on the command line, so a slip never reaches live data.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const DATABASE = 'spl1t'
export const BACKUP_BUCKET = 'spl1t-backups'
export const RECEIPT_BUCKET = 'spl1t-receipts'

// Same list and order as BACKUP_TABLES in src/lib/backup-format.ts
// (src/server/jobs.test.ts compares them).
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

// Through node, not the .cmd shim: no shell, so nothing needs quoting.
const wranglerPath = () =>
  join(process.cwd(), 'node_modules', 'wrangler', 'bin', 'wrangler.js')

// `npm run dev`, `preview` and the jobs Worker keep the local database and
// buckets in .wrangler/state. SPL1T_LOCAL_STATE names another folder, for a
// trial restore beside the database one works with.
const localState = (target) =>
  target === '--local'
    ? ['--persist-to', process.env.SPL1T_LOCAL_STATE ?? '.wrangler/state']
    : []

/**
 * `wrangler d1 execute` with --json: one entry per statement, each with its
 * `results` rows. Pass ['--command', sql] or ['--file', path].
 */
export function d1Execute(target, args) {
  const result = spawnSync(
    process.execPath,
    [
      wranglerPath(),
      'd1',
      'execute',
      DATABASE,
      target,
      ...localState(target),
      '--json',
      '--yes',
      ...args,
    ],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 },
  )
  if (result.status !== 0) {
    throw new Error(
      `wrangler d1 execute failed:\n${result.stdout}\n${result.stderr}`.trim(),
    )
  }
  return JSON.parse(result.stdout.slice(result.stdout.indexOf('[')))
}

/** One object of a bucket, or null when there is none with that key. */
export function r2Get(target, bucket, key) {
  const dir = mkdtempSync(join(tmpdir(), 'spl1t-r2-'))
  const file = join(dir, 'object')
  try {
    const result = spawnSync(
      process.execPath,
      [
        wranglerPath(),
        'r2',
        'object',
        'get',
        `${bucket}/${key}`,
        '--file',
        file,
        target,
        ...localState(target),
      ],
      { encoding: 'utf8' },
    )
    if (result.status !== 0) {
      const output = `${result.stdout}\n${result.stderr}`
      if (/does not exist|not found|NoSuchKey/i.test(output)) return null
      throw new Error(`wrangler r2 object get failed:\n${output}`.trim())
    }
    return readFileSync(file)
  } finally {
    // The file holds real people's data.
    rmSync(dir, { recursive: true, force: true })
  }
}

export function r2Put(target, bucket, key, file, contentType) {
  const result = spawnSync(
    process.execPath,
    [
      wranglerPath(),
      'r2',
      'object',
      'put',
      `${bucket}/${key}`,
      '--file',
      file,
      '--content-type',
      contentType,
      target,
      ...localState(target),
    ],
    { encoding: 'utf8' },
  )
  if (result.status !== 0) {
    throw new Error(
      `wrangler r2 object put failed:\n${result.stdout}\n${result.stderr}`.trim(),
    )
  }
}

/**
 * A module of the app (TypeScript, `@/` imports) for a script: the scripts
 * use the app's own code for the backup layout and for splitting an
 * expense, not a copy of it.
 */
export async function loadTs(entry) {
  const { build } = await import('esbuild')
  const outfile = join(mkdtempSync(join(tmpdir(), 'spl1t-ts-')), 'module.mjs')
  try {
    await build({
      entryPoints: [join(process.cwd(), entry)],
      bundle: true,
      format: 'esm',
      platform: 'node',
      outfile,
      logLevel: 'silent',
      tsconfig: join(process.cwd(), 'tsconfig.json'),
    })
    return await import(pathToFileURL(outfile).href)
  } finally {
    rmSync(dirname(outfile), { recursive: true, force: true })
  }
}
