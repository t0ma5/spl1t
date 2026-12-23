/*
 * spl1t service worker.
 *
 * A lightweight, dependency-free service worker that caches the app's files
 * to save bandwidth and to open the app offline, while always serving fresh
 * data for API requests.
 *
 * The app is one HTML page (the shell, index.html) that Cloudflare Pages
 * serves at every address of the app, plus the files Vite built into /assets.
 *
 * Caching strategy:
 *  - Page navigations to an address of the app (/, /groups, /groups/...):
 *    network-first, so a new deploy is picked up at once. The answer is the
 *    shell whatever the address, so it is stored once and that one copy is
 *    the fallback for every address of the app when the network fails. The
 *    copy is only used if the files it names are cached too; otherwise, and
 *    for any other address, the offline page is shown.
 *  - Content-hashed files (/assets): cache-first. Their name changes with
 *    their content, so a cached copy is never stale. Only a real file is
 *    stored: after a deploy an old name answers 404, and the page then
 *    reloads once to get the new build (src/lib/chunk-reload.ts).
 *  - Other static files (/logo, icons, boot.js, the manifest): their URLs
 *    carry no hash, so stale-while-revalidate picks up a changed file on the
 *    next load.
 *  - Offline use: a page of a group posts WARM_APP while online, and the
 *    worker caches the shell and every file of the build listed in
 *    /asset-manifest.json (other languages left out), so the whole app opens
 *    offline later, not only the pages that happened to be visited.
 *  - API / tRPC requests and any non-GET request: never cached (always
 *    network), so expense data is never stale.
 *
 * The runtime cache is trimmed to a maximum number of entries (oldest
 * first), so the files of earlier deploys do not pile up forever.
 *
 * Bump CACHE_VERSION to invalidate all previously cached content on deploy.
 * The cache names keep the `spli7` prefix the first version of the app used.
 */

const CACHE_VERSION = 'v5'
const PRECACHE = `spli7-precache-${CACHE_VERSION}`
const RUNTIME = `spli7-runtime-${CACHE_VERSION}`

const OFFLINE_URL = '/offline.html'
// The key the shell is stored under, whatever address it was fetched for.
const SHELL_URL = '/index.html'
const ASSET_MANIFEST_URL = '/asset-manifest.json'

const MAX_ENTRIES = {
  [RUNTIME]: 300,
}

/** Deletes the oldest entries (Cache keys keep insertion order). */
async function trimCache(cacheName) {
  const max = MAX_ENTRIES[cacheName]
  if (!max) return
  const cache = await caches.open(cacheName)
  const keys = await cache.keys()
  const excess = keys.length - max
  if (excess <= 0) return
  await Promise.all(keys.slice(0, excess).map((key) => cache.delete(key)))
}

async function putAndTrim(cache, cacheName, request, response) {
  await cache.put(request, response)
  await trimCache(cacheName)
}

const PRECACHE_URLS = [
  OFFLINE_URL,
  '/boot.js',
  '/manifest.webmanifest',
  '/logo/128x128.png',
  '/logo/192x192.png',
  '/logo/512x512.png',
]

/**
 * Fetch a file past the HTTP cache and store it under its own address.
 * Cloudflare Pages redirects /offline.html to /offline, and a redirected
 * response cannot answer a navigation, so it is stored clean.
 */
async function precache(cache, url) {
  const response = await fetch(new Request(url, { cache: 'reload' }))
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  await cache.put(url, await cleanResponse(response))
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PRECACHE)
      await Promise.allSettled(PRECACHE_URLS.map((url) => precache(cache, url)))
      // Intentionally do NOT call skipWaiting() here. A new worker stays waiting
      // until the page posts SKIP_WAITING after the user chooses Reload.
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([PRECACHE, RUNTIME])
      const keys = await caches.keys()
      await Promise.all(
        keys.map((key) => (keep.has(key) ? undefined : caches.delete(key))),
      )
      await self.clients.claim()
    })(),
  )
})

/** The addresses index.html is served at (public/_redirects). */
function isAppRoute(pathname) {
  return (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/groups' ||
    pathname.startsWith('/groups/')
  )
}

function isHtml(response) {
  return (response.headers.get('content-type') || '').includes('text/html')
}

function isHashedAsset(url) {
  return url.pathname.startsWith('/assets/')
}

function isStaticAsset(url) {
  return (
    url.pathname.startsWith('/logo/') ||
    /\.(?:js|css|woff2?|ttf|otf|eot|png|svg|ico|webp|gif|jpg|jpeg|webmanifest)$/.test(
      url.pathname,
    )
  )
}

/**
 * A missing file must never be stored as if it were the file: an old name
 * answers 404 after a deploy, and an HTML answer is no script or stylesheet.
 */
function isCacheableAsset(response) {
  return Boolean(response && response.ok && !isHtml(response))
}

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request)
  if (cached) return cached
  const cache = await caches.open(cacheName)
  const response = await fetch(request)
  if (isCacheableAsset(response))
    putAndTrim(cache, cacheName, request, response.clone()).catch(() => {})
  return response
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName)
  // Any cache: the icons and the manifest are stored at install.
  const cached = await caches.match(request)
  const network = fetch(request)
    .then((response) => {
      if (isCacheableAsset(response))
        putAndTrim(cache, cacheName, request, response.clone()).catch(() => {})
      return response
    })
    .catch(() => undefined)
  return cached || (await network) || Response.error()
}

/**
 * A copy of `response` without the `redirected` flag: a navigation refuses a
 * redirected response, so the shell is stored clean.
 */
async function cleanResponse(response) {
  const body = await response.blob()
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

async function storeShell(response) {
  const cache = await caches.open(RUNTIME)
  await putAndTrim(cache, RUNTIME, SHELL_URL, await cleanResponse(response))
}

const ASSET_REF = /\/assets\/[A-Za-z0-9_\-.~%@/]+?\.(?:js|css)/g

/**
 * The stored shell, if every script and stylesheet it names is cached too.
 * A shell without its files would be a blank page.
 */
async function usableShell() {
  const cache = await caches.open(RUNTIME)
  const shell = await cache.match(SHELL_URL)
  if (!shell) return undefined
  const html = await shell.clone().text()
  const refs = [...new Set(html.match(ASSET_REF) || [])]
  for (const ref of refs) {
    if (!(await caches.match(ref))) return undefined
  }
  return shell
}

async function offlinePage() {
  return (await caches.match(OFFLINE_URL)) || Response.error()
}

/** A navigation to an address of the app. */
async function appPage(request) {
  try {
    const response = await fetch(request)
    if (response.ok && isHtml(response))
      storeShell(response.clone()).catch(() => {})
    return response
  } catch {
    return (await usableShell()) || offlinePage()
  }
}

/** Any other navigation: nothing of it is cached. */
async function otherPage(request) {
  try {
    return await fetch(request)
  } catch {
    return offlinePage()
  }
}

const WARM_INTERVAL = 10 * 60 * 1000
let lastWarm = 0

/**
 * Cache the shell and the files of the current build. The manifest lists
 * the files every language needs under `app` and the rest per language.
 */
async function warmApp(locale) {
  const now = Date.now()
  if (now - lastWarm < WARM_INTERVAL) return
  lastWarm = now
  try {
    const shell = await fetch('/', { credentials: 'same-origin' })
    if (!shell.ok || !isHtml(shell)) throw new Error('No shell')
    await storeShell(shell)

    const response = await fetch(ASSET_MANIFEST_URL, { cache: 'no-cache' })
    if (!response.ok) throw new Error('No asset manifest')
    const manifest = await response.json()
    const files = [
      ...(manifest.app || []),
      ...((manifest.locales || {})[locale] || []),
    ].filter((file) => typeof file === 'string' && file.startsWith('/assets/'))

    const cache = await caches.open(RUNTIME)
    for (const file of files) {
      if (await caches.match(file)) continue
      try {
        const asset = await fetch(file)
        if (isCacheableAsset(asset)) await cache.put(file, asset)
      } catch {
        // Best effort: a missing file only matters offline.
      }
    }
    await trimCache(RUNTIME)
  } catch {
    lastWarm = 0
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)

  if (request.method !== 'GET' || url.origin !== self.location.origin) return

  if (url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    event.respondWith(
      isAppRoute(url.pathname) ? appPage(request) : otherPage(request),
    )
    return
  }

  if (isHashedAsset(url)) {
    event.respondWith(cacheFirst(request, RUNTIME))
    return
  }

  if (isStaticAsset(url)) {
    event.respondWith(staleWhileRevalidate(request, RUNTIME))
    return
  }
})

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting()
  const data = event.data
  if (data && data.type === 'WARM_APP' && typeof data.locale === 'string')
    event.waitUntil(warmApp(data.locale))
})
