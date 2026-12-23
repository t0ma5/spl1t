// What the API bundle is made of. Run `npm run build:api` first; it writes
// the bundle and esbuild's metafile to .wrangler/functions-build.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const dir = join(process.cwd(), '.wrangler', 'functions-build')
const bundle = readFileSync(join(dir, 'index.js'))
const meta = JSON.parse(readFileSync(join(dir, 'bundle-meta.json'), 'utf8'))

/** `node_modules/<package>` or the first two folders of a source path. */
function owner(path) {
  const normalized = path.replace(/\\/g, '/')
  const marker = 'node_modules/'
  const at = normalized.lastIndexOf(marker)
  if (at >= 0) {
    const parts = normalized.slice(at + marker.length).split('/')
    return parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]
  }
  return normalized
    .replace(/^(\.\.\/)+/, '')
    .split('/')
    .slice(0, 2)
    .join('/')
}

const sizes = new Map()
for (const output of Object.values(meta.outputs)) {
  for (const [path, { bytesInOutput }] of Object.entries(output.inputs ?? {})) {
    const key = owner(path)
    sizes.set(key, (sizes.get(key) ?? 0) + bytesInOutput)
  }
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} kB`
console.log(`bundle   ${kb(bundle.byteLength)}`)
console.log(`gzipped  ${kb(gzipSync(bundle).byteLength)}`)
console.log('')
for (const [name, bytes] of [...sizes]
  .sort((a, b) => b[1] - a[1])
  .slice(0, 15)) {
  console.log(`${kb(bytes).padStart(10)}  ${name}`)
}
