// What a first visit downloads, per page. Run by `npm run build` after Vite,
// from the manifest Vite wrote (dist/.vite), which is then removed: it is a
// map of the source tree and of no use to a browser.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const dist = join(process.cwd(), 'dist')
const manifestDir = join(dist, '.vite')
const manifestFile = join(manifestDir, 'manifest.json')
if (!existsSync(manifestFile)) {
  console.error('No dist/.vite/manifest.json: run `vite build` first.')
  process.exit(1)
}
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
rmSync(manifestDir, { recursive: true, force: true })

// A page needs the entry, its own code and the messages of one language;
// a page of a group also the group layout (header, tabs, PIN gate).
const ENTRY = 'index.html'
const MESSAGES = 'messages/en-US.json'
const GROUP = 'src/app/groups/[groupId]/layout.client.tsx'
const group = (page) => [GROUP, `src/app/groups/[groupId]/${page}`]
const pages = {
  '/': ['src/app/page.tsx'],
  '/groups': ['src/app/groups/recent-group-list.tsx'],
  '/groups/:id/expenses': group('expenses/page.client.tsx'),
  '/groups/:id/expenses/create': group('expenses/create-expense-form.tsx'),
  '/groups/:id/balances': group('balances/balances-and-reimbursements.tsx'),
  '/groups/:id/stats': group('stats/page.client.tsx'),
  '/groups/:id/edit': group('edit/edit-group.tsx'),
}

/** A chunk and everything it imports statically. */
function closure(key, seen = new Set()) {
  const chunk = manifest[key]
  if (!chunk || seen.has(key)) return seen
  seen.add(key)
  for (const imported of chunk.imports ?? []) closure(imported, seen)
  return seen
}

const sizes = new Map()
function gzipped(file) {
  if (!sizes.has(file))
    sizes.set(
      file,
      gzipSync(readFileSync(join(dist, file)), { level: 9 }).length,
    )
  return sizes.get(file)
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} kB`.padStart(9)

console.log('\nFirst-load JS per page (gzip), CSS beside it:')
for (const [page, keys] of Object.entries(pages)) {
  const chunks = new Set()
  for (const key of [ENTRY, MESSAGES, ...keys]) {
    if (!manifest[key]) {
      console.error(`ui-report: ${key} is not in the build`)
      process.exit(1)
    }
    closure(key, chunks)
  }
  const js = new Set()
  const css = new Set()
  for (const key of chunks) {
    const chunk = manifest[key]
    if (chunk.file.endsWith('.js')) js.add(chunk.file)
    for (const file of chunk.css ?? []) css.add(file)
  }
  const total = (files) => [...files].reduce((sum, f) => sum + gzipped(f), 0)
  console.log(
    `${kb(total(js))} js in ${String(js.size).padStart(2)} files, ${kb(total(css))} css  ${page}`,
  )
}
