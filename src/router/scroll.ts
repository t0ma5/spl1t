/**
 * Scroll positions per history entry, so Back and Forward (and a reload)
 * return to where the user was. The browser's own restoration is off: it
 * runs before the page has rendered its data and lands at the top.
 */
const STORAGE_KEY = 'spl1t-scroll'
const MAX_ENTRIES = 50
// How long a restore waits for the page to grow tall enough (data that is
// still loading) before it settles for the nearest position.
const RESTORE_TIMEOUT = 3000

type Position = { x: number; y: number }

let positions: Map<string, Position> | undefined

function load(): Map<string, Position> {
  if (positions) return positions
  positions = new Map()
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]')
    if (Array.isArray(stored))
      positions = new Map(stored as [string, Position][])
  } catch {
    // Storage blocked or corrupt: positions live for this page load only.
  }
  return positions
}

export function saveScrollPosition(key: string) {
  const all = load()
  // Re-insert, so the map stays ordered by last use and the oldest go first.
  all.delete(key)
  all.set(key, { x: window.scrollX, y: window.scrollY })
  while (all.size > MAX_ENTRIES) all.delete(all.keys().next().value as string)
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...all]))
  } catch {
    // See load().
  }
}

export function getScrollPosition(key: string): Position | undefined {
  return load().get(key)
}

let cancelRestore: (() => void) | undefined

/** Stop a restore that is still waiting: a new navigation took over. */
export function cancelScrollRestore() {
  cancelRestore?.()
}

/**
 * Scroll to a saved position. When the page is not tall enough yet, keep
 * trying while it renders; the user scrolling or typing ends the wait.
 */
export function restoreScrollPosition(position: Position) {
  cancelScrollRestore()
  const started = Date.now()
  let frame = 0
  const stop = () => {
    cancelAnimationFrame(frame)
    for (const type of userEvents) window.removeEventListener(type, stop)
    if (cancelRestore === stop) cancelRestore = undefined
  }
  const userEvents = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
  const attempt = () => {
    const root = document.documentElement
    const reachable = root.scrollHeight - window.innerHeight
    const expired = Date.now() - started > RESTORE_TIMEOUT
    if (reachable >= position.y || expired) {
      window.scrollTo(position.x, position.y)
      stop()
      return
    }
    frame = requestAnimationFrame(attempt)
  }
  for (const type of userEvents)
    window.addEventListener(type, stop, { passive: true })
  cancelRestore = stop
  attempt()
}

/** A new page starts at the top, or at the element its `#hash` names. */
export function scrollToTopOrHash(hash: string) {
  cancelScrollRestore()
  if (hash.length > 1) {
    let id = hash.slice(1)
    try {
      id = decodeURIComponent(id)
    } catch {
      // Keep the raw id.
    }
    const target = document.getElementById(id)
    if (target) {
      target.scrollIntoView()
      return
    }
  }
  window.scrollTo(0, 0)
}

/** For tests: forget what was read from storage. */
export function resetScrollPositions() {
  cancelScrollRestore()
  positions = undefined
}
