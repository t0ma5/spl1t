import { MAX_BATCH_CALLS } from '@/lib/daily-limits'
import { API_MAX_BODY_BYTES } from '@/lib/import-chunks'
import { jsonResponse, type ApiEvent } from '@/server/handler'
import { appRouter } from '@/trpc/routers/_app'
import { fetchRequestHandler } from '@trpc/server/adapters/fetch'

/**
 * The body, or null when it is larger than `maxBytes`. Stops reading there,
 * so an oversized request costs no parsing.
 */
async function readBodyLimited(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (Number(request.headers.get('content-length')) > maxBytes) return null
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return null
    }
    parts.push(value)
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    body.set(part, offset)
    offset += part.byteLength
  }
  return body
}

export async function handleTrpc({ request }: ApiEvent): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405)
  }
  let req = request
  if (request.method === 'POST') {
    const body = await readBodyLimited(request, API_MAX_BODY_BYTES)
    if (!body) return jsonResponse({ error: 'Request too large' }, 413)
    req = new Request(request.url, {
      method: 'POST',
      headers: request.headers,
      body: body.buffer as ArrayBuffer,
    })
  }
  return fetchRequestHandler({
    endpoint: '/api/trpc',
    req,
    router: appRouter,
    // What the browser sends at most (src/trpc/client.tsx). Without a limit
    // one request could carry any number of calls.
    maxBatchSize: MAX_BATCH_CALLS,
    // What belongs to the request travels in src/server/request-context.ts.
    createContext: () => ({}),
    onError({ error, path }) {
      if (error.code === 'INTERNAL_SERVER_ERROR') {
        console.error(`trpc ${path ?? ''} failed`, error)
      }
    },
  })
}
