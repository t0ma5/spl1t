/**
 * @jest-environment node
 */
import { handleExchangeRates } from '@/server/exchange-rates'
import { handleApi, type ApiEvent } from '@/server/handler'
import { TEST_PIN_SECRET } from '@/server/test-request'

type Globals = { caches?: unknown; fetch: typeof fetch }
const globals = globalThis as unknown as Globals

async function rates(search: string, method = 'GET') {
  const pending: Promise<unknown>[] = []
  const event: ApiEvent = {
    request: new Request(`https://spl1t.test/api/exchange-rates${search}`, {
      method,
    }),
    env: { DB: {} as never, PIN_SECRET: TEST_PIN_SECRET },
    params: {},
    waitUntil: (promise) => {
      pending.push(promise)
    },
  }
  const response = await handleApi(event, handleExchangeRates)
  await Promise.all(pending)
  return response
}

describe('exchange rates', () => {
  const realFetch = globals.fetch
  let upstream: jest.Mock
  let stored: Map<string, string>

  beforeEach(() => {
    stored = new Map()
    globals.caches = {
      default: {
        match: async (request: Request) => {
          const body = stored.get(request.url)
          return body === undefined ? undefined : new Response(body)
        },
        put: async (request: Request, response: Response) => {
          stored.set(request.url, await response.text())
        },
      },
    }
    upstream = jest.fn(
      async () =>
        new Response(
          JSON.stringify([{ base: 'EUR', quote: 'USD', rate: 1.1 }]),
        ),
    )
    globals.fetch = upstream as unknown as typeof fetch
  })
  afterEach(() => {
    globals.fetch = realFetch
    delete globals.caches
  })

  it('proxies a rate and lets it be cached', async () => {
    const response = await rates('?date=2026-01-05&base=EUR&quote=USD')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([
      { base: 'EUR', quote: 'USD', rate: 1.1 },
    ])
    // Public data: the one API answer that is not no-store.
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect((upstream.mock.calls[0][0] as Request).url).toBe(
      'https://api.frankfurter.dev/v2/rates?date=2026-01-05&base=EUR&quotes=USD',
    )
  })

  it('asks the rate service once per day and pair', async () => {
    await rates('?date=2026-01-05&base=EUR&quote=USD')
    // Extra parameters and another order do not get past the cache.
    await rates('?quote=USD&base=EUR&date=2026-01-05&nonce=1')
    await rates('?date=2026-01-05&base=EUR&quote=USD&nonce=2')
    expect(upstream).toHaveBeenCalledTimes(1)

    await rates('?date=2026-01-06&base=EUR&quote=USD')
    expect(upstream).toHaveBeenCalledTimes(2)
  })

  it('refuses anything that is not a date and two currency codes', async () => {
    for (const search of [
      '',
      '?date=2026-01-05&base=EUR',
      '?date=5.1.2026&base=EUR&quote=USD',
      '?date=2026-01-05&base=eur&quote=USD',
      '?date=2026-01-05&base=EUR&quote=USD%26base%3DGBP',
      '?date=2026-01-05/../x&base=EUR&quote=USD',
    ]) {
      expect((await rates(search)).status).toBe(400)
    }
    expect(
      (await rates('?date=2026-01-05&base=EUR&quote=USD', 'POST')).status,
    ).toBe(405)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('answers 502, and caches nothing, when the rate service fails', async () => {
    upstream.mockResolvedValueOnce(new Response('down', { status: 503 }))
    const failed = await rates('?date=2026-01-05&base=EUR&quote=USD')
    expect(failed.status).toBe(502)
    expect(failed.headers.get('cache-control')).toBe('no-store')
    expect(stored.size).toBe(0)

    upstream.mockRejectedValueOnce(new Error('network'))
    expect((await rates('?date=2026-01-05&base=EUR&quote=USD')).status).toBe(
      502,
    )
  })
})
