// Build the Pages output folder (pages_build_output_dir in wrangler.toml).
// For now it holds only what the API needs around it: _routes.json, so
// Functions run on the API routes and nothing else, and 404.html, so an unknown path
// is answered from static files. The UI is added by PORT.md step 4.
import { cpSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const from = join(process.cwd(), 'static')
const to = join(process.cwd(), 'dist')

mkdirSync(to, { recursive: true })
for (const name of readdirSync(from)) {
  cpSync(join(from, name), join(to, name), { recursive: true })
  console.log(`dist/${name}`)
}
