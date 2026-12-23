/**
 * The files Cloudflare Pages serves as they are: headers, the manifest, the
 * pages that are not the app, and the service worker.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP_NAME, DEFAULT_TITLE, pageTitle } from './app-name'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')

type WebManifest = {
  name: string
  short_name: string
  start_url: string
  id: string
  display: string
  icons: { src: string; purpose?: string }[]
}
const readManifest = () =>
  JSON.parse(read('public/manifest.webmanifest')) as WebManifest

describe('the name of the app', () => {
  it('is spl1t', () => {
    expect(APP_NAME).toBe('spl1t')
    expect(pageTitle('Expenses')).toBe('Expenses · spl1t')
    expect(pageTitle()).toBe(DEFAULT_TITLE)
    expect(pageTitle(null)).toBe('spl1t · Share Expenses with Friends & Family')
  })

  it('is what the static files say, which cannot import it', () => {
    const manifest = readManifest()
    expect(manifest.name).toBe(APP_NAME)
    expect(manifest.short_name).toBe(APP_NAME)
    expect(read('public/offline.html')).toContain(
      `<title>Offline · ${APP_NAME}</title>`,
    )
    expect(read('static/404.html')).toContain(`· ${APP_NAME}</title>`)
    for (const file of ['public/offline.html', 'static/404.html', 'index.html'])
      expect(read(file)).not.toMatch(/spli7/i)
  })

  it('is a placeholder in index.html, filled in by the build', () => {
    const html = read('index.html')
    expect(html).toContain('<title>%APP_NAME% ·')
    expect(html).toContain('content="%SITE_URL%/banner.png"')
    expect(html).not.toContain(APP_NAME)
  })

  it('is in the English messages', () => {
    const messages = read('messages/en-US.json')
    expect(messages).toContain(APP_NAME)
    expect(messages).not.toMatch(/spli7/)
  })
})

describe('public/manifest.webmanifest', () => {
  const manifest = readManifest()

  it('opens the installed app at the group list, as before', () => {
    expect(manifest.start_url).toBe('/groups')
    expect(manifest.id).toBe('/groups')
    expect(manifest.display).toBe('standalone')
  })

  it('names icons that exist, a maskable one among them', () => {
    for (const icon of manifest.icons)
      expect(() => readFileSync(join(root, 'public', icon.src))).not.toThrow()
    expect(
      manifest.icons.some(
        (icon: { purpose?: string }) => icon.purpose === 'maskable',
      ),
    ).toBe(true)
  })
})

describe('index.html', () => {
  const html = read('index.html')

  it('has no inline script and no inline event handler', () => {
    const scripts = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g) ?? []
    expect(scripts.length).toBe(2)
    for (const script of scripts) {
      expect(script).toMatch(/<script\b[^>]*\bsrc="/)
      expect(script.replace(/<script\b[^>]*>|<\/script>/g, '').trim()).toBe('')
    }
    expect(html).not.toMatch(/\son[a-z]+=/i)
  })

  it('links the manifest, the icons and the share image', () => {
    expect(html).toContain(
      '<link rel="manifest" href="/manifest.webmanifest" />',
    )
    expect(html).toContain('href="/favicon.ico"')
    expect(html).toContain('property="og:image"')
    expect(html).toContain('name="twitter:card" content="summary_large_image"')
  })

  it('is read by Tailwind, or the classes on <body> would have no CSS', () => {
    expect(read('tailwind.config.js')).toContain("'./index.html'")
    expect(html).toMatch(/<body[^>]*class="[^"]*min-h-/)
  })

  it('sets the theme before the app loads', () => {
    expect(html).toContain('<script src="/boot.js"></script>')
    expect(html.indexOf('/boot.js')).toBeLessThan(html.indexOf('/src/main.tsx'))
  })
})

describe('public/offline.html and static/404.html', () => {
  it('run no script at all, so the Content-Security-Policy cannot break them', () => {
    for (const file of ['public/offline.html', 'static/404.html']) {
      const html = read(file)
      expect(html).not.toMatch(/<script/i)
      expect(html).not.toMatch(/\son[a-z]+=/i)
    }
  })

  it('keep 404.html out of search engines', () => {
    expect(read('static/404.html')).toContain('name="robots" content="noindex"')
  })
})

describe('public/_headers', () => {
  const text = read('public/_headers')

  /** The headers of each path rule, comments left out. */
  function parse() {
    const rules = new Map<string, Map<string, string>>()
    let current: Map<string, string> | undefined
    for (const raw of text.split('\n')) {
      if (!raw.trim() || raw.trim().startsWith('#')) continue
      if (!/^\s/.test(raw)) {
        current = new Map()
        rules.set(raw.trim(), current)
        continue
      }
      const at = raw.indexOf(':')
      current!.set(
        raw.slice(0, at).trim().toLowerCase(),
        raw.slice(at + 1).trim(),
      )
    }
    return rules
  }
  const rules = parse()
  const everywhere = rules.get('/*')!
  const csp = new Map(
    everywhere
      .get('content-security-policy')!
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .map(([name, ...values]) => [name, values] as const),
  )

  it('carries over the security headers of the Next.js app', () => {
    expect(everywhere.get('x-frame-options')).toBe('DENY')
    expect(everywhere.get('x-content-type-options')).toBe('nosniff')
    expect(everywhere.get('permissions-policy')).toBe(
      'camera=(), microphone=(), geolocation=()',
    )
    for (const directive of [
      'default-src',
      'script-src',
      'style-src',
      'img-src',
      'font-src',
      'connect-src',
      'frame-ancestors',
      'base-uri',
      'form-action',
    ])
      expect(csp.has(directive)).toBe(true)
    expect(csp.get('frame-ancestors')).toEqual(["'none'"])
  })

  it('allows scripts from files of the site only: no eval, nothing inline', () => {
    expect(csp.get('script-src')).toEqual(["'self'"])
    expect(csp.get('default-src')).toEqual(["'self'"])
    expect(csp.get('connect-src')).toEqual(["'self'"])
    expect(everywhere.get('content-security-policy')).not.toContain(
      'unsafe-eval',
    )
    expect(csp.get('object-src')).toEqual(["'none'"])
  })

  it('never sends the address of a page to another site', () => {
    expect(['same-origin', 'no-referrer']).toContain(
      everywhere.get('referrer-policy'),
    )
  })

  it('caches hashed files for a year and nothing else for long', () => {
    expect(rules.get('/assets/*')!.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    )
    for (const [path, headers] of rules) {
      const cache = headers.get('cache-control')
      if (path !== '/assets/*' && cache) expect(cache).toBe('no-cache')
    }
    for (const path of ['/sw.js', '/manifest.webmanifest'])
      expect(rules.get(path)!.get('cache-control')).toBe('no-cache')
    // A rule for all paths with Cache-Control would be joined to these.
    expect(everywhere.has('cache-control')).toBe(false)
  })

  it('keeps group pages out of search engines', () => {
    for (const path of ['/groups', '/groups/*'])
      expect(rules.get(path)!.get('x-robots-tag')).toBe('noindex, nofollow')
  })
})

/**
 * public/sw.js, run against a fake cache and network.
 */
describe('public/sw.js', () => {
  const source = read('public/sw.js')
  const origin = 'https://split.example'

  type Handler = (event: any) => void

  function startWorker() {
    const handlers = new Map<string, Handler>()
    const stores = new Map<string, Map<string, Response>>()
    const network = new Map<string, () => Response>()
    let online = true
    const requested: string[] = []

    const keyOf = (request: Request | string) =>
      new URL(typeof request === 'string' ? request : request.url, origin)
        .pathname

    const open = async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map())
      const store = stores.get(name)!
      return {
        match: async (request: Request | string) =>
          store.get(keyOf(request))?.clone(),
        put: async (request: Request | string, response: Response) => {
          store.delete(keyOf(request))
          store.set(keyOf(request), response)
        },
        add: async (request: Request | string) => {
          store.set(keyOf(request), await fetchFake(request))
        },
        keys: async () => [...store.keys()].map((path) => origin + path),
        delete: async (request: Request | string) =>
          store.delete(keyOf(request)),
      }
    }
    const caches = {
      open,
      match: async (request: Request | string) => {
        for (const store of stores.values()) {
          const hit = store.get(keyOf(request))
          if (hit) return hit.clone()
        }
        return undefined
      },
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
    }

    async function fetchFake(request: Request | string) {
      const path = keyOf(request)
      requested.push(path)
      if (!online) throw new TypeError('Failed to fetch')
      const answer = network.get(path)
      return answer
        ? answer()
        : new Response('not found', {
            status: 404,
            headers: { 'content-type': 'text/html' },
          })
    }

    const self = {
      addEventListener: (type: string, handler: Handler) =>
        handlers.set(type, handler),
      location: { origin },
      clients: { claim: async () => {} },
      skipWaiting: jest.fn(),
    }
    // A worker resolves a path against its own address; Node's Request
    // cannot.
    class WorkerRequest {
      url: string
      constructor(url: string) {
        this.url = new URL(url, origin).href
      }
    }
    new Function('self', 'caches', 'fetch', 'Request', source)(
      self,
      caches,
      fetchFake,
      WorkerRequest,
    )

    /** Send a request through the worker; undefined when it does not answer. */
    async function request(
      path: string,
      init: { method?: string; mode?: string } = {},
    ): Promise<Response | undefined> {
      let answer: Promise<Response> | undefined
      handlers.get('fetch')!({
        request: {
          url: origin + path,
          method: init.method ?? 'GET',
          mode: init.mode ?? 'cors',
        },
        respondWith: (response: Promise<Response>) => {
          answer = response
        },
      })
      const response = await answer
      // Let the worker finish storing what it fetched.
      await new Promise((resolve) => setTimeout(resolve, 0))
      return response
    }

    async function message(data: unknown) {
      let work: Promise<unknown> | undefined
      handlers.get('message')!({
        data,
        waitUntil: (promise: Promise<unknown>) => {
          work = promise
        },
      })
      await work
    }

    /** The install step: the offline page and the icons are stored. */
    async function install() {
      let work: Promise<unknown> | undefined
      handlers.get('install')!({
        waitUntil: (promise: Promise<unknown>) => {
          work = promise
        },
      })
      await work
    }

    const cached = (path: string) =>
      [...stores.values()].some((store) => store.has(path))

    return {
      request,
      message,
      install,
      cached,
      network,
      requested,
      self,
      setOnline: (value: boolean) => {
        online = value
      },
    }
  }

  const html = (body: string) => () =>
    new Response(body, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  const script = (body: string) => () =>
    new Response(body, { headers: { 'content-type': 'text/javascript' } })
  const json = (value: unknown) => () =>
    new Response(JSON.stringify(value), {
      headers: { 'content-type': 'application/json' },
    })

  const shell =
    '<html><head><link rel="stylesheet" href="/assets/index-aaa.css"><script type="module" src="/assets/index-bbb.js"></script></head></html>'

  function build(worker: ReturnType<typeof startWorker>) {
    worker.network.set('/', html(shell))
    worker.network.set('/groups', html(shell))
    worker.network.set('/groups/g1/expenses', html(shell))
    worker.network.set(
      '/assets/index-aaa.css',
      () => new Response('body{}', { headers: { 'content-type': 'text/css' } }),
    )
    worker.network.set('/assets/index-bbb.js', script('entry'))
    worker.network.set('/assets/page-ccc.js', script('page'))
    worker.network.set('/assets/de-DE-ddd.js', script('german'))
    worker.network.set('/assets/fr-FR-eee.js', script('french'))
    worker.network.set(
      '/asset-manifest.json',
      json({
        app: [
          '/assets/index-aaa.css',
          '/assets/index-bbb.js',
          '/assets/page-ccc.js',
        ],
        locales: {
          'de-DE': ['/assets/de-DE-ddd.js'],
          'fr-FR': ['/assets/fr-FR-eee.js'],
        },
      }),
    )
    worker.network.set('/offline.html', html('offline page'))
  }

  it('never answers, and so never caches, an API request', async () => {
    const worker = startWorker()
    expect(await worker.request('/api/trpc/groups.get')).toBeUndefined()
    expect(await worker.request('/api/groups/g1/export/json')).toBeUndefined()
    expect(
      await worker.request('/api/health', { mode: 'navigate' }),
    ).toBeUndefined()
    expect(worker.requested).toEqual([])
    expect(source).toContain("url.pathname.startsWith('/api/')")
  })

  it('leaves everything that is not a GET to the network', async () => {
    const worker = startWorker()
    expect(
      await worker.request('/assets/index-bbb.js', { method: 'POST' }),
    ).toBeUndefined()
  })

  it('serves a hashed file from the cache after the first load', async () => {
    const worker = startWorker()
    build(worker)
    expect(await (await worker.request('/assets/index-bbb.js'))!.text()).toBe(
      'entry',
    )
    expect(worker.cached('/assets/index-bbb.js')).toBe(true)
    worker.setOnline(false)
    expect(await (await worker.request('/assets/index-bbb.js'))!.text()).toBe(
      'entry',
    )
  })

  it('does not store the 404 of a file that a deploy removed', async () => {
    const worker = startWorker()
    build(worker)
    const response = await worker.request('/assets/page-old.js')
    expect(response!.status).toBe(404)
    expect(worker.cached('/assets/page-old.js')).toBe(false)
  })

  it('does not store HTML under the name of a script', async () => {
    const worker = startWorker()
    build(worker)
    worker.network.set('/assets/page-xyz.js', html(shell))
    await worker.request('/assets/page-xyz.js')
    expect(worker.cached('/assets/page-xyz.js')).toBe(false)
  })

  it('fetches a page of the app from the network first, so a deploy shows', async () => {
    const worker = startWorker()
    build(worker)
    await worker.request('/groups', { mode: 'navigate' })
    worker.network.set('/groups', html('new build'))
    const response = await worker.request('/groups', { mode: 'navigate' })
    expect(await response!.text()).toBe('new build')
  })

  it('opens any page of the app offline once the app was cached', async () => {
    const worker = startWorker()
    build(worker)
    await worker.request('/groups/g1/expenses', { mode: 'navigate' })
    await worker.message({ type: 'WARM_APP', locale: 'de-DE' })
    worker.setOnline(false)

    // A page of the group that was never visited: the shell is the same.
    const response = await worker.request(
      '/groups/g1/expenses/create?amount=5',
      {
        mode: 'navigate',
      },
    )
    expect(await response!.text()).toBe(shell)
    expect((await worker.request('/assets/page-ccc.js'))!.ok).toBe(true)
  })

  it('caches the files of the active language and not of the others', async () => {
    const worker = startWorker()
    build(worker)
    await worker.message({ type: 'WARM_APP', locale: 'de-DE' })
    expect(worker.cached('/assets/index-bbb.js')).toBe(true)
    expect(worker.cached('/assets/page-ccc.js')).toBe(true)
    expect(worker.cached('/assets/de-DE-ddd.js')).toBe(true)
    expect(worker.cached('/assets/fr-FR-eee.js')).toBe(false)
    expect(worker.cached('/index.html')).toBe(true)
  })

  it('shows the offline page instead of a shell whose files are missing', async () => {
    const worker = startWorker()
    build(worker)
    // The worker installed (offline page stored) and one page was visited,
    // but the scripts were loaded before the worker took over.
    await worker.install()
    await worker.request('/groups', { mode: 'navigate' })
    worker.setOnline(false)
    const response = await worker.request('/groups', { mode: 'navigate' })
    expect(await response!.text()).toBe('offline page')
  })

  it('shows the offline page for an address that is not the app', async () => {
    const worker = startWorker()
    build(worker)
    await worker.install()
    await worker.request('/groups', { mode: 'navigate' })
    await worker.message({ type: 'WARM_APP', locale: 'en-US' })
    worker.setOnline(false)
    const response = await worker.request('/nope', { mode: 'navigate' })
    expect(await response!.text()).toBe('offline page')
  })

  it('passes the 404 of an unknown address through and stores nothing', async () => {
    const worker = startWorker()
    build(worker)
    const response = await worker.request('/nope', { mode: 'navigate' })
    expect(response!.status).toBe(404)
    expect(worker.cached('/nope')).toBe(false)
    expect(worker.cached('/index.html')).toBe(false)
  })

  it('waits for the user before a new version takes over', async () => {
    const worker = startWorker()
    await worker.install()
    expect(worker.self.skipWaiting).not.toHaveBeenCalled()
    await worker.message('SKIP_WAITING')
    expect(worker.self.skipWaiting).toHaveBeenCalledTimes(1)
  })
})
