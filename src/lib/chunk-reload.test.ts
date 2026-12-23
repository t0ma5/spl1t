import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CHUNK_RELOAD_KEY,
  CHUNK_RELOAD_WINDOW,
  importChunk,
  isChunkLoadError,
  reloadOnceForChunkError,
} from './chunk-reload'

function environment(
  overrides: Partial<{ online: boolean; now: number }> = {},
) {
  const state = {
    now: overrides.now ?? 1_000_000,
    online: overrides.online ?? true,
    stored: null as string | null,
    reloads: 0,
    failWrites: false,
  }
  return {
    state,
    env: {
      now: () => state.now,
      online: () => state.online,
      read: () => state.stored,
      write: (value: string) => {
        if (state.failWrites) throw new Error('storage is blocked')
        state.stored = value
      },
      reload: () => {
        state.reloads++
      },
    },
  }
}

const missingChunk = () =>
  new TypeError(
    'Failed to fetch dynamically imported module: https://x.example/assets/page-abc.js',
  )

describe('isChunkLoadError', () => {
  it('knows what each browser says about a file it could not import', () => {
    expect(isChunkLoadError(missingChunk())).toBe(true)
    expect(
      isChunkLoadError(
        new TypeError('error loading dynamically imported module'),
      ),
    ).toBe(true)
    expect(
      isChunkLoadError(new TypeError('Importing a module script failed.')),
    ).toBe(true)
    expect(
      isChunkLoadError(new Error('Unable to preload CSS for /assets/a-1.css')),
    ).toBe(true)
  })

  it('does not take other errors for it', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch'))).toBe(false)
    expect(isChunkLoadError(new Error('x is not a function'))).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
    expect(isChunkLoadError({ message: 'dynamically imported module' })).toBe(
      false,
    )
  })
})

describe('reloadOnceForChunkError', () => {
  it('reloads the first time and remembers when', () => {
    const { env, state } = environment()
    expect(reloadOnceForChunkError(env)).toBe(true)
    expect(state.reloads).toBe(1)
    expect(state.stored).toBe(String(state.now))
  })

  it('does not reload a second time: no loop', () => {
    const { env, state } = environment()
    reloadOnceForChunkError(env)
    // The page came back and the file is still missing.
    state.now += 2_000
    expect(reloadOnceForChunkError(env)).toBe(false)
    state.now += CHUNK_RELOAD_WINDOW - 3_000
    expect(reloadOnceForChunkError(env)).toBe(false)
    expect(state.reloads).toBe(1)
  })

  it('reloads again for a later deploy, after the window', () => {
    const { env, state } = environment()
    reloadOnceForChunkError(env)
    state.now += CHUNK_RELOAD_WINDOW + 1
    expect(reloadOnceForChunkError(env)).toBe(true)
    expect(state.reloads).toBe(2)
  })

  it('does not reload offline: the reload would fail the same way', () => {
    const { env, state } = environment({ online: false })
    expect(reloadOnceForChunkError(env)).toBe(false)
    expect(state.reloads).toBe(0)
    expect(state.stored).toBeNull()
  })

  it('does not reload when it cannot remember having done so', () => {
    const { env, state } = environment()
    state.failWrites = true
    expect(reloadOnceForChunkError(env)).toBe(false)
    expect(state.reloads).toBe(0)
  })
})

describe('importChunk', () => {
  it('hands on what was loaded', async () => {
    const { env, state } = environment()
    await expect(
      importChunk(async () => ({ answer: 42 }), env),
    ).resolves.toEqual({ answer: 42 })
    expect(state.reloads).toBe(0)
  })

  it('reloads for a missing file and shows no error meanwhile', async () => {
    const { env, state } = environment()
    const settled = jest.fn()
    importChunk(() => Promise.reject(missingChunk()), env).then(
      settled,
      settled,
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(state.reloads).toBe(1)
    // Still pending: the page is on its way out.
    expect(settled).not.toHaveBeenCalled()
  })

  it('fails with the error when the reload was already tried', async () => {
    const { env, state } = environment()
    reloadOnceForChunkError(env)
    const error = missingChunk()
    await expect(importChunk(() => Promise.reject(error), env)).rejects.toBe(
      error,
    )
    expect(state.reloads).toBe(1)
  })

  it('never reloads for an error of the loaded code itself', async () => {
    const { env, state } = environment()
    const error = new Error('boom')
    await expect(importChunk(() => Promise.reject(error), env)).rejects.toBe(
      error,
    )
    expect(state.reloads).toBe(0)
  })
})

describe('public/boot.js', () => {
  // The same guard for the files index.html names itself; it runs before any
  // module and so cannot import this one.
  const source = readFileSync(join(process.cwd(), 'public/boot.js'), 'utf8')

  function run(options: { online?: boolean } = {}) {
    const listeners: ((event: { target: unknown }) => void)[] = []
    const storage = new Map<string, string>()
    const location = { reload: jest.fn() }
    const fakeWindow = {
      addEventListener: (
        type: string,
        listener: (event: { target: unknown }) => void,
      ) => {
        if (type === 'error') listeners.push(listener)
      },
      matchMedia: () => ({ matches: false }),
      location,
    }
    const root = document.createElement('html')
    new Function(
      'window',
      'document',
      'navigator',
      'localStorage',
      'sessionStorage',
      source,
    )(
      fakeWindow,
      { documentElement: root },
      { onLine: options.online ?? true },
      { getItem: () => null },
      {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
      },
    )
    const fail = (target: unknown) =>
      listeners.forEach((listener) => listener({ target }))
    return { fail, location, storage, root }
  }

  it('uses the same key and window as the module', () => {
    expect(source).toContain(`'${CHUNK_RELOAD_KEY}'`)
    expect(source).toContain('var WINDOW = 10 * 60 * 1000')
    expect(CHUNK_RELOAD_WINDOW).toBe(10 * 60 * 1000)
  })

  it('reloads once when a script of the build is missing', () => {
    const { fail, location, storage } = run()
    const script = {
      tagName: 'SCRIPT',
      src: 'https://x.example/assets/index-1.js',
    }
    fail(script)
    fail(script)
    expect(location.reload).toHaveBeenCalledTimes(1)
    expect(storage.has(CHUNK_RELOAD_KEY)).toBe(true)
  })

  it('reloads for a missing stylesheet of the build too', () => {
    const { fail, location } = run()
    fail({ tagName: 'LINK', href: 'https://x.example/assets/index-1.css' })
    expect(location.reload).toHaveBeenCalledTimes(1)
  })

  it('ignores images, other files and being offline', () => {
    const { fail, location } = run()
    fail({ tagName: 'IMG', src: 'https://x.example/assets/flag.svg' })
    fail({ tagName: 'SCRIPT', src: 'https://x.example/boot.js' })
    expect(location.reload).not.toHaveBeenCalled()

    const offline = run({ online: false })
    offline.fail({ tagName: 'SCRIPT', src: 'https://x.example/assets/a.js' })
    expect(offline.location.reload).not.toHaveBeenCalled()
  })

  it('sets the light theme when nothing is stored and the system is light', () => {
    const { root } = run()
    expect(root.classList.contains('light')).toBe(true)
    expect(root.classList.contains('dark')).toBe(false)
    expect(root.style.colorScheme).toBe('light')
  })
})
