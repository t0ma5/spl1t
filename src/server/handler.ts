import { DATABASE_LIMIT, isDatabaseLimitError } from '@/lib/daily-limits'
import { setD1Binding } from '@/lib/db/client'
import { setDocumentStore } from '@/lib/documents'
import { documentStoreOf } from '@/server/r2-documents'
import {
  clientKeyFromHeaders,
  runInRequest,
  type RequestContext,
  type ServerConfig,
} from '@/server/request-context'
import type { D1Database, R2Bucket } from '@cloudflare/workers-types'

/** Bindings and variables of the Pages project (wrangler.toml, .dev.vars). */
export type ApiEnv = {
  DB?: D1Database
  /** The private bucket of receipt photos. Without it they are off. */
  RECEIPTS?: R2Bucket
  PIN_SECRET?: string
}

/** The part of a Pages Function's context the API uses. */
export type ApiEvent = {
  request: Request
  env: ApiEnv
  params: Record<string, string | string[]>
  waitUntil(promise: Promise<unknown>): void
}

/** The deployment is set up wrong. The message is safe to show. */
export class ConfigError extends Error {}

const PIN_SECRET_MIN_LENGTH = 32

/**
 * Settings come from the Function's `env` on every request, not from the
 * build. There is no default secret: a deployment without PIN_SECRET would
 * sign unlock cookies with a key anyone can read in the source, so the API
 * refuses to work instead.
 */
export function readServerConfig(env: ApiEnv, request: Request): ServerConfig {
  const secret = env.PIN_SECRET
  if (typeof secret !== 'string' || secret.length < PIN_SECRET_MIN_LENGTH) {
    throw new ConfigError(
      `PIN_SECRET is not set, or is shorter than ${PIN_SECRET_MIN_LENGTH} characters. ` +
        'Set it with "wrangler pages secret put PIN_SECRET"; locally, copy .dev.vars.example to .dev.vars.',
    )
  }
  return {
    pinSecret: secret,
    secureCookies: new URL(request.url).protocol === 'https:',
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** Headers of every API response; `Set-Cookie` only for this request's own. */
function finish(response: Response, setCookies: string[] = []): Response {
  const headers = new Headers(response.headers)
  // Answers depend on the PIN cookie and change with every write.
  if (!headers.has('cache-control')) headers.set('cache-control', 'no-store')
  headers.set('x-content-type-options', 'nosniff')
  for (const cookie of setCookies) headers.append('set-cookie', cookie)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/**
 * Run one API request: check the configuration, hand over the D1 binding and
 * give the handler a context of its own. Errors answer JSON without a stack.
 */
export async function handleApi(
  event: ApiEvent,
  handler: (event: ApiEvent) => Promise<Response>,
): Promise<Response> {
  const setCookies: string[] = []
  // Every deployment keeps an address of its own under pages.dev, with the
  // live database, past the firewall rule, for ever. Only the real domain may
  // use the API.
  if (new URL(event.request.url).hostname.endsWith('.pages.dev')) {
    return finish(jsonResponse({ error: 'Not available here' }, 403))
  }
  try {
    if (!event.env.DB) {
      throw new ConfigError(
        'No D1 binding named DB. Check [[d1_databases]] in wrangler.toml.',
      )
    }
    const context: RequestContext = {
      config: readServerConfig(event.env, event.request),
      cookieHeader: event.request.headers.get('cookie') ?? '',
      clientKey: await clientKeyFromHeaders(event.request.headers),
      setCookies,
      waitUntil: (promise) => event.waitUntil(promise),
      memo: new Map(),
    }
    setD1Binding(event.env.DB)
    setDocumentStore(documentStoreOf(event.env.RECEIPTS))
    const response = await runInRequest(context, () => handler(event))
    return finish(response, setCookies)
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error('configuration error:', error.message)
      return finish(
        jsonResponse({ error: `Server misconfigured: ${error.message}` }, 500),
      )
    }
    if (isDatabaseLimitError(error)) {
      console.error('D1 daily write limit reached')
      return finish(jsonResponse({ error: DATABASE_LIMIT }, 503))
    }
    console.error('api request failed', error)
    return finish(jsonResponse({ error: 'Internal error' }, 500))
  }
}

/**
 * Health checks answer even when the configuration is wrong, and say what is
 * wrong. Liveness: the Function runs. Readiness: it can serve requests.
 */
export async function handleHealth(
  event: ApiEvent,
  kind: 'liveness' | 'readiness',
): Promise<Response> {
  if (kind === 'liveness') return finish(jsonResponse({ status: 'healthy' }))

  let config: { status: 'healthy' | 'unhealthy'; error?: string } = {
    status: 'healthy',
  }
  try {
    readServerConfig(event.env, event.request)
  } catch (error) {
    config = {
      status: 'unhealthy',
      error: error instanceof Error ? error.message : 'Invalid configuration',
    }
  }

  let database: { status: 'healthy' | 'unhealthy'; error?: string }
  try {
    if (!event.env.DB) throw new Error('No D1 binding named DB')
    const row = await event.env.DB.prepare('SELECT 1 AS ok').first<{
      ok: number
    }>()
    database =
      row?.ok === 1
        ? { status: 'healthy' }
        : { status: 'unhealthy', error: 'Database probe failed' }
  } catch {
    database = { status: 'unhealthy', error: 'Database connection failed' }
  }

  // Reported, not judged: a late backup does not stop the API from serving.
  let backup: { lastComplete: string | null; ageHours: number | null } | null =
    null
  if (database.status === 'healthy') {
    try {
      const row = await event.env
        .DB!.prepare("SELECT value FROM app_state WHERE key = 'backup'")
        .first<{ value: string }>()
      const finishedAt = row
        ? (JSON.parse(row.value) as { finishedAt?: string }).finishedAt
        : undefined
      backup = {
        lastComplete: finishedAt ?? null,
        ageHours: finishedAt
          ? Math.round((Date.now() - Date.parse(finishedAt)) / 360_000) / 10
          : null,
      }
    } catch {
      // Before migration 0010 there is no such table.
    }
  }

  const healthy = config.status === 'healthy' && database.status === 'healthy'
  return finish(
    jsonResponse(
      {
        status: healthy ? 'healthy' : 'unhealthy',
        services: {
          database,
          config,
          receipts: { enabled: Boolean(event.env.RECEIPTS) },
          ...(backup ? { backup } : {}),
        },
      },
      healthy ? 200 : 503,
    ),
  )
}
