// npm run dev: the API and the UI together, on one origin.
//   API  wrangler pages dev   http://127.0.0.1:8788  Pages Functions + local D1
//   UI   vite                 http://localhost:3000  hot reload; proxies /api/* to the API
// Open http://localhost:3000. Cookies work because the browser only ever
// talks to that one origin. Nothing here reaches the real database.
//
// To try the built app as Cloudflare Pages serves it (headers, redirects,
// 404, service worker), use `npm run preview` instead.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const node = process.execPath
// Through node, not the .cmd shims: no shell, and the children can be stopped.
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
const vite = join(root, 'node_modules', 'vite', 'bin', 'vite.js')
const apiPort = process.env.SPL1T_API_PORT ?? '8788'

function run(script, args) {
  const result = spawnSync(node, [script, ...args], { stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

if (!existsSync(join(root, '.dev.vars'))) {
  copyFileSync(join(root, '.dev.vars.example'), join(root, '.dev.vars'))
  console.log('Created .dev.vars from .dev.vars.example (local secrets).')
}
run(wrangler, ['d1', 'migrations', 'apply', 'spl1t', '--local'])

// wrangler needs the output folder and its _routes.json, so Functions run on
// the API routes only. A build (`npm run build`) puts the whole app there;
// without one, the two static files are enough for the API.
const dist = join(root, 'dist')
if (!existsSync(join(dist, '_routes.json'))) {
  mkdirSync(dist, { recursive: true })
  cpSync(join(root, 'static'), dist, { recursive: true })
}

const children = [
  spawn(
    node,
    [
      wrangler,
      'pages',
      'dev',
      'dist',
      '--ip',
      '127.0.0.1',
      '--port',
      apiPort,
      '--show-interactive-dev-session=false',
    ],
    { stdio: 'inherit' },
  ),
  spawn(node, [vite], {
    stdio: 'inherit',
    env: { ...process.env, SPL1T_API_PORT: apiPort },
  }),
]

let stopping = false
function stop(code = 0) {
  if (stopping) return
  stopping = true
  for (const child of children) {
    if (child.exitCode !== null || child.pid === undefined) continue
    if (process.platform === 'win32') {
      // wrangler starts workerd as a child of its own: stop the whole tree.
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
      })
    } else {
      child.kill('SIGTERM')
    }
  }
  process.exit(code)
}

// One without the other is no use: when either stops, stop both.
for (const child of children) child.on('exit', (code) => stop(code ?? 1))
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
