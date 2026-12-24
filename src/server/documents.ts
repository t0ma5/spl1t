import { SMALL_WRITE_ROWS, UPLOADS_PER_HOUR } from '@/lib/daily-limits'
import {
  documentsConfigured,
  documentUrl,
  MAX_DOCUMENT_BYTES,
  readDocument,
  reserveReceiptSpace,
  reserveReceiptWrite,
  SNIFF_BYTES,
  sniffImageType,
  storeDocument,
} from '@/lib/documents'
import {
  assertExportAccess,
  assertRateLimit,
  assertRowsLeft,
} from '@/lib/group-access'
import { readGroupMeta } from '@/lib/group-meta'
import { randomId } from '@/lib/randomId'
import { jsonResponse, type ApiEvent } from '@/server/handler'
import { TRPCError } from '@trpc/server'

const GROUP_ID = /^[A-Za-z0-9_-]{1,64}$/
const DOC_ID = /^[A-Za-z0-9_-]{21}$/

const error = (status: number, message: string) =>
  jsonResponse({ error: message }, status)

function dimension(value: string | null): number | null {
  const number = Number(value)
  return Number.isInteger(number) && number >= 1 && number <= 20_000
    ? number
    : null
}

/** 404 for a missing, deleted or half-imported group; 401 without the PIN. */
async function refuseGroup(groupId: string): Promise<Response | null> {
  if (!GROUP_ID.test(groupId)) return error(404, 'Invalid group ID')
  const group = await readGroupMeta(groupId)
  if (!group || group.deletedAt) return error(404, 'Invalid group ID')
  if (!(await assertExportAccess(groupId))) return error(401, 'Unauthorized')
  return null
}

/** The first bytes of a body; the rest stays unread in it. */
async function readHead(
  body: ReadableStream<Uint8Array>,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = body.getReader()
  let head = new Uint8Array()
  while (head.byteLength < SNIFF_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    const joined = new Uint8Array(head.byteLength + value.byteLength)
    joined.set(head)
    joined.set(value, head.byteLength)
    head = joined
  }
  reader.releaseLock()
  return head
}

// Of the Workers runtime: a pipe the runtime moves bytes through itself. R2
// only takes a stream whose length is known, and this one is; it fails when
// more or fewer bytes arrive.
declare const FixedLengthStream:
  (new (length: number) => TransformStream<Uint8Array, Uint8Array>) | undefined

/**
 * The whole body again: what `readHead` took, then the rest. The rest goes
 * from the request to the store by `pipeTo`, inside the runtime. A stream
 * that hands on each chunk in JavaScript cost 10 ms of CPU for a photo of
 * 1.5 MB on Cloudflare, all a request may use. One pipe only: the runtime
 * cannot pipe one of its own pipes into another.
 */
function joinHead(
  head: Uint8Array<ArrayBuffer>,
  body: ReadableStream<Uint8Array>,
  size: number,
): ReadableStream<Uint8Array> {
  const { readable, writable } =
    typeof FixedLengthStream === 'function'
      ? new FixedLengthStream(size)
      : new TransformStream<Uint8Array, Uint8Array>()
  const pump = async () => {
    const writer = writable.getWriter()
    await writer.write(head)
    writer.releaseLock()
    await body.pipeTo(writable)
  }
  // A failure reaches whoever reads `readable`.
  pump().catch(() => {})
  return readable
}

/**
 * Upload one receipt photo: the request body is the file itself, `width` and
 * `height` are in the address. The browser has resized it. The body goes to
 * the store as a stream; only its first bytes are looked at here, to tell
 * what it is. Answers the document to attach to the expense: nothing refers
 * to the object until the expense is saved.
 */
export async function handleDocumentUpload({
  request,
  params,
}: ApiEvent): Promise<Response> {
  if (request.method !== 'POST') return error(405, 'Method not allowed')
  if (!documentsConfigured()) {
    return error(404, 'Receipt uploads are not enabled')
  }
  // Only this site's own pages upload: another site cannot post a file with
  // a visitor's unlock cookie.
  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return error(403, 'Forbidden')

  const groupId = typeof params.groupId === 'string' ? params.groupId : ''
  const refused = await refuseGroup(groupId)
  if (refused) return refused

  const query = new URL(request.url).searchParams
  const width = dimension(query.get('width'))
  const height = dimension(query.get('height'))
  if (!width || !height) return error(400, 'Expected width and height')

  // The length comes first, so a file that is too large is never read.
  const length = request.headers.get('content-length')
  if (length === null || !/^\d+$/.test(length)) {
    return error(411, 'Content-Length required')
  }
  const size = Number(length)
  if (size === 0 || !request.body) return error(400, 'Expected a file')
  if (size > MAX_DOCUMENT_BYTES) return error(413, 'File too large')

  try {
    await assertRateLimit('upload-document', UPLOADS_PER_HOUR)
    await assertRowsLeft(SMALL_WRITE_ROWS)
  } catch (caught) {
    if (caught instanceof TRPCError && caught.code === 'TOO_MANY_REQUESTS') {
      return error(429, caught.message)
    }
    if (caught instanceof TRPCError && caught.code === 'SERVICE_UNAVAILABLE') {
      return error(503, caught.message)
    }
    throw caught
  }

  const head = await readHead(request.body)
  const contentType = sniffImageType(head)
  if (!contentType) {
    await request.body.cancel()
    return error(415, 'Only JPEG, PNG or WebP images')
  }

  const id = randomId()
  if (
    !(await reserveReceiptWrite(groupId)) ||
    !(await reserveReceiptSpace(groupId, id, size))
  ) {
    await request.body.cancel()
    return error(507, 'No room for more receipt photos')
  }
  // The store refuses a body that is not `size` bytes long.
  await storeDocument(groupId, id, joinHead(head, request.body, size), {
    size,
    contentType,
  })
  return jsonResponse({ id, url: documentUrl(groupId, id), width, height })
}

const EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

/**
 * What every answer with a photo carries. The type is the one the upload
 * found in the file's own bytes, and the browser may not guess another. The
 * policy lets the answer do nothing but show itself, even when it is opened
 * in a tab of its own. Private: the PIN cookie decides who may see it, so
 * only the browser that asked may keep it.
 */
function photoHeaders(docId: string, contentType: string, etag: string) {
  return {
    'content-type': EXTENSION[contentType]
      ? contentType
      : 'application/octet-stream',
    'content-disposition': `inline; filename="receipt-${docId}.${EXTENSION[contentType] ?? 'bin'}"`,
    'cache-control': 'private, max-age=3600',
    'content-security-policy':
      "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'",
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    etag,
  }
}

/** Stream one receipt photo to someone who can open the group. */
export async function handleDocumentView({
  request,
  params,
}: ApiEvent): Promise<Response> {
  if (request.method !== 'GET') return error(405, 'Method not allowed')
  const groupId = typeof params.groupId === 'string' ? params.groupId : ''
  const docId = typeof params.docId === 'string' ? params.docId : ''
  if (!documentsConfigured() || !DOC_ID.test(docId)) {
    return error(404, 'Not found')
  }
  const refused = await refuseGroup(groupId)
  if (refused) return refused

  // The key is made of the group that was just checked: a document id of
  // another group names an object that does not exist.
  const document = await readDocument(
    groupId,
    docId,
    request.headers.get('if-none-match'),
  )
  if (!document) return error(404, 'Not found')
  const headers = photoHeaders(docId, document.contentType, document.etag)
  if (!document.body) return new Response(null, { status: 304, headers })
  return new Response(document.body, {
    headers: { ...headers, 'content-length': String(document.size) },
  })
}
