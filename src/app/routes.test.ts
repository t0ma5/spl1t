/**
 * The addresses of the app, and the three files that decide what Cloudflare
 * Pages does with a request before any code of the app runs:
 * public/_redirects (which addresses get index.html), static/_routes.json
 * (which addresses start a Function) and static/404.html.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { resolveRoute, routes } from './routes'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')

type Rule = { from: string; to: string; status: number }

function parseRedirects(text: string): Rule[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const [from, to, status] = line.split(/\s+/)
      return { from, to, status: Number(status ?? 302) }
    })
}

/** How Pages matches a `_redirects` source: exact, or a `*` for any rest. */
function ruleMatches(rule: Rule, pathname: string): boolean {
  if (rule.from.endsWith('/*'))
    return pathname.startsWith(rule.from.slice(0, -1))
  return rule.from === pathname
}

/**
 * How Pages matches a `_routes.json` pattern: the whole path, with a `*`
 * anywhere standing for any text, slashes included.
 */
function routeMatches(pattern: string, pathname: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${source}$`).test(pathname)
}

const rules = parseRedirects(read('public/_redirects'))
const functionRoutes = JSON.parse(read('static/_routes.json')) as {
  version: number
  include: string[]
  exclude: string[]
}
const rewritten = (pathname: string) =>
  rules.some((rule) => ruleMatches(rule, pathname))
const runsFunction = (pathname: string) =>
  functionRoutes.include.some((pattern) => routeMatches(pattern, pathname)) &&
  !functionRoutes.exclude.some((pattern) => routeMatches(pattern, pathname))

/** A real address for a route pattern. */
const example = (path: string) =>
  path.replace(/:groupId/, 'Xy_z-123').replace(/:\w+/g, 'abc')

describe('the route table', () => {
  it('keeps every address the Next.js app had', () => {
    expect(routes.map((route) => route.path)).toEqual([
      '/',
      '/groups',
      '/groups/create',
      '/groups/:groupId',
      '/groups/:groupId/expenses',
      '/groups/:groupId/expenses/create',
      '/groups/:groupId/expenses/:expenseId/edit',
      '/groups/:groupId/balances',
      '/groups/:groupId/activity',
      '/groups/:groupId/information',
      '/groups/:groupId/stats',
      '/groups/:groupId/recurring',
      '/groups/:groupId/recurring/:seriesId',
      '/groups/:groupId/edit',
    ])
  })

  it('resolves each address to its own route, with its parameters', () => {
    for (const route of routes) {
      if ('redirect' in route) continue
      const { match, redirectTo } = resolveRoute(example(route.path))
      expect(match?.route).toBe(route)
      expect(redirectTo).toBeUndefined()
    }
    expect(resolveRoute('/groups/g1/expenses/e2/edit').match?.params).toEqual({
      groupId: 'g1',
      expenseId: 'e2',
    })
    expect(resolveRoute('/groups/g1/recurring/s3').match?.params).toEqual({
      groupId: 'g1',
      seriesId: 's3',
    })
  })

  it('does not take "create" for a group', () => {
    expect(resolveRoute('/groups/create').match?.route.path).toBe(
      '/groups/create',
    )
  })

  it('opens a group at its expenses, and says so', () => {
    const { match, redirectTo } = resolveRoute('/groups/g1')
    expect(redirectTo).toBe('/groups/g1/expenses')
    expect(match?.route.path).toBe('/groups/:groupId/expenses')
    expect(match?.params).toEqual({ groupId: 'g1' })
  })

  it('has no route for an unknown address', () => {
    expect(resolveRoute('/groups/g1/nope').match).toBeNull()
    expect(resolveRoute('/groups/g1/expenses/e2').match).toBeNull()
    expect(resolveRoute('/nope').match).toBeNull()
  })

  it('gives every page of a group the group layout, and a title', () => {
    for (const route of routes) {
      if (route.path.startsWith('/groups/:groupId'))
        expect(route.layout).toBe('group')
      if (route.path !== '/' && !('redirect' in route))
        expect(route.title).toMatch(/^[A-Za-z]+(\.[A-Za-z]+)+$/)
    }
  })

  it('names titles that exist in the messages', () => {
    const messages = JSON.parse(read('messages/en-US.json')) as Record<
      string,
      any
    >
    for (const route of routes) {
      if (!route.title) continue
      const text = route.title
        .split('.')
        .reduce((node, key) => node?.[key], messages)
      expect(typeof text).toBe('string')
    }
  })
})

describe('public/_redirects', () => {
  it('serves index.html, by its address `/`, with status 200', () => {
    // `/index.html` as the target would be redirected to `/` by Pages.
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) {
      expect(rule.to).toBe('/')
      expect(rule.status).toBe(200)
    }
  })

  it('covers every address of the app', () => {
    for (const route of routes) {
      const pathname = example(route.path)
      // `/` is index.html itself and needs no rule.
      if (pathname === '/') continue
      expect([pathname, rewritten(pathname)]).toEqual([pathname, true])
    }
    expect(rewritten('/groups/Xy_z-123/expenses/create')).toBe(true)
  })

  it('leaves every other address alone, so it gets a real 404', () => {
    for (const pathname of [
      '/nope',
      '/group',
      '/groupsx',
      '/wp-login.php',
      '/.env',
      '/api/nope',
      '/api/trpc/groups.get',
      '/assets/index-abc123.js',
      '/sw.js',
      '/manifest.webmanifest',
      '/logo/128x128.png',
    ])
      expect([pathname, rewritten(pathname)]).toEqual([pathname, false])
  })

  it('never rewrites an address that is a file of the build', () => {
    const publicFiles = readdirSync(join(root, 'public'))
    for (const name of publicFiles) expect(rewritten(`/${name}`)).toBe(false)
    expect(publicFiles).not.toContain('groups')
  })
})

describe('static/_routes.json', () => {
  it('starts a Function for the API and for nothing else', () => {
    expect(functionRoutes.version).toBe(1)
    for (const pattern of functionRoutes.include)
      expect(pattern.startsWith('/api/')).toBe(true)
    expect(functionRoutes.include).not.toContain('/*')
    expect(functionRoutes.include).not.toContain('/api/*')
  })

  it('runs no Function for any page of the app', () => {
    for (const route of routes)
      expect([route.path, runsFunction(example(route.path))]).toEqual([
        route.path,
        false,
      ])
    for (const pathname of [
      '/',
      '/nope',
      '/assets/x.js',
      '/sw.js',
      '/api/nope',
    ])
      expect([pathname, runsFunction(pathname)]).toEqual([pathname, false])
  })

  it('lists every Function there is', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else files.push(path)
      }
    }
    walk(join(root, 'functions'))
    for (const file of files) {
      const pathname =
        '/' +
        file
          .slice(join(root, 'functions').length + 1)
          .replace(/\\/g, '/')
          .replace(/\.ts$/, '')
          .replace(/\/index$/, '')
          .replace(/\[\w+\]/g, 'abc')
      expect([pathname, runsFunction(pathname)]).toEqual([pathname, true])
    }
  })

  it('starts one for a receipt photo, and for nothing else of a group', () => {
    expect(runsFunction('/api/groups/Xy_z-123/documents')).toBe(true)
    expect(runsFunction('/api/groups/Xy_z-123/documents/abc')).toBe(true)
    for (const pathname of [
      '/api/groups',
      '/api/groups/Xy_z-123',
      '/api/groups/Xy_z-123/export/json',
      '/api/groups/Xy_z-123/documentsx',
      '/groups/Xy_z-123/documents',
    ])
      expect([pathname, runsFunction(pathname)]).toEqual([pathname, false])
  })

  it('has no middleware and no catch-all Function', () => {
    const names: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        names.push(name)
        if (statSync(join(dir, name)).isDirectory()) walk(join(dir, name))
      }
    }
    walk(join(root, 'functions'))
    for (const name of names) {
      expect(name.startsWith('_middleware')).toBe(false)
      expect(name.includes('[[')).toBe(false)
    }
  })
})

describe('public/sw.js', () => {
  // The service worker answers a navigation to an app address with the
  // cached index.html. If it took more addresses for the app than
  // `_redirects` does, an address that is a 404 online would open the app
  // offline; if fewer, a page of the app would not open offline.
  const source = /function isAppRoute\(pathname\) \{[\s\S]*?\n\}/.exec(
    read('public/sw.js'),
  )?.[0]
  const isAppRoute = new Function(`${source}; return isAppRoute`)() as (
    pathname: string,
  ) => boolean

  it('takes the same addresses for the app as _redirects', () => {
    expect(source).toBeDefined()
    const served = (pathname: string) =>
      // index.html itself needs no rule.
      pathname === '/' || pathname === '/index.html' || rewritten(pathname)
    const pathnames = [
      ...routes.map((route) => example(route.path)),
      '/',
      '/index.html',
      '/groups',
      '/groups/',
      '/groups/Xy_z-123/nope',
      '/groupsx',
      '/group',
      '/nope',
      '/api/trpc/groups.get',
      '/api/groups/Xy_z-123/documents/abc',
      '/assets/index-abc123.js',
      '/sw.js',
      '/404.html',
      '/manifest.webmanifest',
      '/logo/128x128.png',
      ...readdirSync(join(root, 'public')).map((name) => `/${name}`),
    ]
    for (const pathname of pathnames)
      expect([pathname, isAppRoute(pathname)]).toEqual([
        pathname,
        served(pathname),
      ])
  })
})

describe('static/404.html', () => {
  it('exists: without it Pages would answer unknown addresses with index.html', () => {
    expect(existsSync(join(root, 'static/404.html'))).toBe(true)
  })
})
