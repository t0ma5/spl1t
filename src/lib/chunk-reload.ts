/**
 * After a deploy the files of the previous build are gone. A tab that was
 * open before it still asks for them when it opens a page it has not loaded
 * yet, and gets a 404. The fix is a reload, which fetches the new build: once,
 * automatically. A second failure soon after is not a deploy but a real
 * problem (offline, a broken build), and reloading again would loop, so the
 * error is shown instead.
 *
 * public/boot.js does the same for the files index.html itself names, with
 * the same key and window.
 */
export const CHUNK_RELOAD_KEY = 'spl1t-chunk-reload'
export const CHUNK_RELOAD_WINDOW = 10 * 60 * 1000

type Environment = {
  now: () => number
  online: () => boolean
  read: () => string | null
  write: (value: string) => void
  reload: () => void
}

const browser: Environment = {
  now: () => Date.now(),
  online: () => navigator.onLine,
  read: () => {
    try {
      return sessionStorage.getItem(CHUNK_RELOAD_KEY)
    } catch {
      return null
    }
  },
  write: (value) => sessionStorage.setItem(CHUNK_RELOAD_KEY, value),
  reload: () => window.location.reload(),
}

/** What browsers say when `import()` cannot fetch a file. */
export function isChunkLoadError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : ''
  return (
    /dynamically imported module/i.test(message) || // Chrome, Firefox
    /importing a module script failed/i.test(message) || // Safari
    /unable to preload css/i.test(message) || // Vite, for a chunk's stylesheet
    /is not a valid javascript mime type/i.test(message)
  )
}

/**
 * Reload for a missing file, unless that was already tried within the
 * window or the browser is offline. True when the page is reloading.
 */
export function reloadOnceForChunkError(env: Environment = browser): boolean {
  if (!env.online()) return false
  const last = Number(env.read())
  const now = env.now()
  if (last && now - last < CHUNK_RELOAD_WINDOW) return false
  try {
    env.write(String(now))
  } catch {
    // Without storage there is no telling whether a reload was tried
    // already, so none is done: an error screen is better than a loop.
    return false
  }
  env.reload()
  return true
}

/**
 * `import()` with the reload guard: use it for every file loaded on demand.
 * While the page reloads the promise stays pending, so no error flashes up.
 */
export function importChunk<T>(
  load: () => Promise<T>,
  env: Environment = browser,
): Promise<T> {
  return load().catch((error: unknown) => {
    if (isChunkLoadError(error) && reloadOnceForChunkError(env)) {
      return new Promise<T>(() => {})
    }
    throw error
  })
}
