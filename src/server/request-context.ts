import { addressForLimits } from '@/lib/client-address'
import { AsyncLocalStorage } from 'node:async_hooks'

/** Settings read from the Function's `env`, never from the build. */
export type ServerConfig = {
  /** Key of PIN hashes and unlock cookies. */
  pinSecret: string
  /** True when the request came over https: cookies get `Secure`. */
  secureCookies: boolean
}

/**
 * Everything that belongs to ONE request. An isolate serves several requests
 * at once, so none of this may live in a global or a module variable: it
 * travels with the request's own async calls (AsyncLocalStorage).
 */
export type RequestContext = {
  config: ServerConfig
  /** The request's `Cookie` header. */
  cookieHeader: string
  /** Hashed client address: the key of the per-address limits. */
  clientKey: string
  /** `Set-Cookie` values for the response of this request. */
  setCookies: string[]
  /** Keep the Function alive for work that runs after the response. */
  waitUntil(promise: Promise<unknown>): void
  /** Reads shared by the calls of one request (a tRPC batch). */
  memo: Map<string, Promise<unknown>>
}

const storage = new AsyncLocalStorage<RequestContext>()

export function runInRequest<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn)
}

/** The current request, or undefined in tests, scripts and scheduled jobs. */
export function currentRequest(): RequestContext | undefined {
  return storage.getStore()
}

export function requireRequest(): RequestContext {
  const context = storage.getStore()
  if (!context) {
    throw new Error('No request context: call this inside runInRequest()')
  }
  return context
}

/**
 * One result per request for `key`. Outside a request nothing is shared. A
 * failed read is forgotten, so it does not fail every later call.
 */
export function memoInRequest<T>(key: string, load: () => Promise<T>) {
  const memo = storage.getStore()?.memo
  if (!memo) return load()
  const cached = memo.get(key)
  if (cached) return cached as Promise<T>
  const pending = load()
  memo.set(key, pending)
  pending.catch(() => {
    if (memo.get(key) === pending) memo.delete(key)
  })
  return pending
}

export function forgetInRequest(key: string) {
  storage.getStore()?.memo.delete(key)
}

/**
 * Run a task without delaying the response. `waitUntil` keeps the Function
 * alive for it; a bare un-awaited promise can be dropped once the response is
 * sent. Outside a request (tests, scripts) it just runs.
 */
export function afterResponse(task: () => Promise<unknown>) {
  const run = task().catch((error) => {
    console.error('after-response task failed', error)
  })
  storage.getStore()?.waitUntil(run)
}

export function readCookie(
  cookieHeader: string,
  name: string,
): string | undefined {
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()
    if (!trimmed.startsWith(`${name}=`)) continue
    const raw = trimmed.slice(name.length + 1)
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }
  return undefined
}

export function serializeCookie(
  name: string,
  value: string,
  options: { maxAge: number; secure: boolean },
): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${options.maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(options.secure ? ['Secure'] : []),
  ].join('; ')
}

/** Without a client address every caller shares one bucket of the limits. */
export const SHARED_CLIENT_ADDRESS = 'unknown'

/**
 * The address Cloudflare saw. `x-forwarded-for` and `x-real-ip` are sent by
 * the client and would let it pick a new rate-limit bucket for every request.
 */
export async function clientKeyFromHeaders(headers: Headers): Promise<string> {
  const address = addressForLimits(
    headers.get('cf-connecting-ip')?.trim() || SHARED_CLIENT_ADDRESS,
  )
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(address),
  )
  return Array.from(new Uint8Array(digest))
    .slice(0, 16)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** A result already loaded in this request, without loading it. */
export function peekInRequest<T>(key: string): Promise<T> | undefined {
  return storage.getStore()?.memo.get(key) as Promise<T> | undefined
}

/**
 * The key of PIN hashes and unlock cookies. There is no built-in fallback:
 * without the secret nothing that depends on a PIN may run.
 */
export function pinSecret(): string {
  const secret = storage.getStore()?.config.pinSecret
  if (!secret) throw new Error('PIN_SECRET is not configured')
  return secret
}
