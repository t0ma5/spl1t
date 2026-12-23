import { jsonResponse, type ApiEvent } from '@/server/handler'
import { afterResponse } from '@/server/request-context'

const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/
const CURRENCY = /^[A-Z]{3}$/

/** Seconds a rate is kept, at the edge and in the browser. */
const RATE_MAX_AGE = 3600

type EdgeCache = {
  match(request: Request): Promise<Response | undefined>
  put(request: Request, response: Response): Promise<void>
}

/** The edge cache of the Workers runtime; absent in tests. */
function edgeCache(): EdgeCache | undefined {
  return (globalThis as { caches?: { default?: EdgeCache } }).caches?.default
}

function rateResponse(body: string): Response {
  return new Response(body, {
    headers: {
      'content-type': 'application/json',
      // Public data, the same for everyone: the only API answer that may be
      // cached.
      'cache-control': `public, max-age=${RATE_MAX_AGE}`,
    },
  })
}

/**
 * Proxy to the Frankfurter v2 API so that browsers never contact a third
 * party (the CSP only allows connect-src 'self'). Answers are kept in the
 * Cache API for an hour, keyed by the upstream URL, so extra query
 * parameters cannot be used to get past the cache.
 */
export async function handleExchangeRates({
  request,
}: ApiEvent): Promise<Response> {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405)
  }
  const { searchParams } = new URL(request.url)
  const date = searchParams.get('date') ?? ''
  const base = searchParams.get('base') ?? ''
  const quote = searchParams.get('quote') ?? ''
  if (!DATE.test(date) || !CURRENCY.test(base) || !CURRENCY.test(quote)) {
    return jsonResponse({ error: 'Invalid parameters' }, 400)
  }

  const upstream = new Request(
    `https://api.frankfurter.dev/v2/rates?${new URLSearchParams({
      date,
      base,
      quotes: quote,
    })}`,
  )
  const cache = edgeCache()
  try {
    const cached = await cache?.match(upstream)
    if (cached) return rateResponse(await cached.text())

    const res = await fetch(upstream)
    if (!res.ok) {
      return jsonResponse({ error: 'Unsuccessful response from API' }, 502)
    }
    const body = JSON.stringify(await res.json())
    if (cache) afterResponse(() => cache.put(upstream, rateResponse(body)))
    return rateResponse(body)
  } catch {
    return jsonResponse({ error: 'Exchange rate API unreachable' }, 502)
  }
}
