import { getRepository } from '@/lib/db'
import { getD1 } from '@/lib/db/client'

/**
 * Receipt photos live in a private R2 bucket under
 * `receipts/{groupId}/{docId}`. Pages never see the bucket: an expense
 * stores the app route below, which checks group access (PIN) before
 * streaming. Every object has a row in `receipt_files`, written before the
 * object and removed after it: the caps and the cleanup read that table and
 * never list the bucket.
 */
const DOC_ID = /^[A-Za-z0-9_-]{21}$/
const GROUP_ID = /^[A-Za-z0-9_-]{1,64}$/
const DOCUMENT_URL =
  /^\/api\/groups\/([A-Za-z0-9_-]{1,64})\/documents\/([A-Za-z0-9_-]{21})$/

export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024

/**
 * R2's free plan has 10 GB and a million writes a month for the whole
 * account, the backups bucket and every other project included. Past it the
 * account is billed or blocked, so receipts stop well before.
 */
export const MAX_GROUP_RECEIPT_BYTES = 100 * 1024 * 1024
export const MAX_STORE_BYTES = 8 * 1024 * 1024 * 1024
const WRITE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
/** As long as the window: a shorter lock would start the count again. */
const WRITE_LOCK_MS = WRITE_WINDOW_MS
/** New receipts per group in 30 days. */
export const MAX_GROUP_RECEIPT_WRITES = 200
/** New receipts in 30 days, all groups. An upload is one write. */
export const MAX_STORE_RECEIPT_WRITES = 20_000

export const DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export type DocumentType = (typeof DOCUMENT_TYPES)[number]

export type StoredDocument = {
  /** Null when the caller's copy is still good (`ifNoneMatch`). */
  body: ReadableStream<Uint8Array> | null
  size: number
  contentType: string
  /** With its quotes, as an `ETag` header has it. */
  etag: string
}

/**
 * Where receipt photos are stored. This is the one place the API touches
 * object storage, so the logic runs on a plain map in tests. Bodies are
 * streams on both sides: a photo is never held in memory.
 */
export type DocumentStore = {
  put(
    pathname: string,
    body: ReadableStream<Uint8Array>,
    options: { size: number; contentType: string },
  ): Promise<void>
  /** Null when there is no such object. */
  get(
    pathname: string,
    options?: { ifNoneMatch?: string | null },
  ): Promise<StoredDocument | null>
  delete(pathnames: string[]): Promise<void>
  /** One page of the objects under `receipts/`, in the store's own order. */
  list(options: { cursor?: string; limit: number }): Promise<{
    objects: { pathname: string; size: number; uploadedAt: string }[]
    cursor?: string
  }>
}

// Like the D1 binding, a store is the same for every request of the isolate.
let documentStore: DocumentStore | null = null

export function setDocumentStore(store: DocumentStore | null) {
  documentStore = store
}

export function getDocumentStore(): DocumentStore | null {
  return documentStore
}

/** False without a store: no uploads, and stored photos stay where they are. */
export function documentsConfigured(): boolean {
  return documentStore !== null
}

export function documentPathname(groupId: string, docId: string): string {
  if (!GROUP_ID.test(groupId) || !DOC_ID.test(docId)) {
    throw new Error('Invalid document reference')
  }
  return `receipts/${groupId}/${docId}`
}

/** The group and document of an object in the store; null for anything else. */
export function parseDocumentPathname(
  pathname: string,
): { groupId: string; docId: string } | null {
  const [folder, groupId, docId, ...rest] = pathname.split('/')
  return folder === 'receipts' &&
    rest.length === 0 &&
    GROUP_ID.test(groupId ?? '') &&
    DOC_ID.test(docId ?? '')
    ? { groupId, docId }
    : null
}

export function documentUrl(groupId: string, docId: string): string {
  return `/api/groups/${groupId}/documents/${docId}`
}

export function parseDocumentUrl(
  url: string,
): { groupId: string; docId: string } | null {
  const match = DOCUMENT_URL.exec(url)
  return match ? { groupId: match[1], docId: match[2] } : null
}

/** True when `url` is one of this group's own receipt routes. */
export function isGroupDocumentUrl(url: string, groupId: string): boolean {
  return parseDocumentUrl(url)?.groupId === groupId
}

/** Bytes of a file that `sniffImageType` needs to see. */
export const SNIFF_BYTES = 12

/** Image type from the first bytes, so a renamed file cannot pass as a photo. */
export function sniffImageType(bytes: Uint8Array): DocumentType | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png'
  }
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...Array.from(bytes.subarray(from, to)))
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  return null
}

/**
 * Counts one new receipt against the monthly caps. False when a cap is used
 * up. The group goes first, so a group over its own cap stops costing others.
 */
export async function reserveReceiptWrite(groupId: string): Promise<boolean> {
  const reserve = async (key: string, max: number) => {
    const { failCount } = await getRepository().reservePinAttempt(
      'rate-limit-receipt-writes',
      key,
      Date.now(),
      {
        windowMs: WRITE_WINDOW_MS,
        // The count past the maximum is the one refused, and starts the lock.
        maxFailures: max + 1,
        lockMs: WRITE_LOCK_MS,
      },
    )
    return failCount <= max
  }
  return (
    (await reserve(`group:${groupId}`, MAX_GROUP_RECEIPT_WRITES)) &&
    (await reserve('store', MAX_STORE_RECEIPT_WRITES))
  )
}

export type DocumentRef = { groupId: string; docId: string }

const refsJson = (refs: DocumentRef[]) =>
  JSON.stringify(refs.map(({ groupId, docId }) => [groupId, docId]))

/**
 * Book `bytes` for a new receipt, if the group and the store have room. One
 * statement decides and writes, so two uploads at once cannot both take the
 * last room. Photos that were uploaded and never saved on an expense count
 * until the cleanup removes them.
 */
export async function reserveReceiptSpace(
  groupId: string,
  docId: string,
  bytes: number,
): Promise<boolean> {
  const db = await getD1()
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO receipt_files (group_id, doc_id, bytes, created_at)
         SELECT ?1, ?2, ?3, ?4
         WHERE (SELECT IFNULL(SUM(bytes), 0) FROM receipt_files
                WHERE group_id = ?1) + ?3 <= ?5
           AND (SELECT CAST(value AS INTEGER) FROM app_state
                WHERE key = 'receipt_bytes') + ?3 <= ?6`,
      )
      .bind(
        groupId,
        docId,
        bytes,
        new Date().toISOString(),
        MAX_GROUP_RECEIPT_BYTES,
        MAX_STORE_BYTES,
      ),
    // changes() is the insert's: the total moves only when a row was added.
    db
      .prepare(
        `UPDATE app_state SET value = CAST(value AS INTEGER) + ?1
         WHERE key = 'receipt_bytes' AND changes() > 0`,
      )
      .bind(bytes),
  ])
  return inserted.meta.changes === 1
}

/** Forget rows of `receipt_files`, and take their bytes off the total. */
export async function releaseReceiptFiles(refs: DocumentRef[]): Promise<void> {
  if (refs.length === 0) return
  const db = await getD1()
  const json = refsJson(refs)
  const match = `SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
                 FROM json_each(?1)`
  await db.batch([
    db
      .prepare(
        `UPDATE app_state SET value = MAX(0, CAST(value AS INTEGER) - (
           SELECT IFNULL(SUM(bytes), 0) FROM receipt_files
           WHERE (group_id, doc_id) IN (${match})))
         WHERE key = 'receipt_bytes'`,
      )
      .bind(json),
    db
      .prepare(
        `DELETE FROM receipt_files WHERE (group_id, doc_id) IN (${match})`,
      )
      .bind(json),
  ])
}

/** Delete objects, then their rows: a row without an object is found again. */
export async function deleteDocuments(refs: DocumentRef[]): Promise<void> {
  if (refs.length === 0 || !documentStore) return
  await documentStore.delete(
    refs.map(({ groupId, docId }) => documentPathname(groupId, docId)),
  )
  await releaseReceiptFiles(refs)
}

/**
 * Store a receipt whose room is booked (`reserveReceiptSpace`). If the store
 * fails the booking is given back.
 */
export async function storeDocument(
  groupId: string,
  docId: string,
  body: ReadableStream<Uint8Array>,
  options: { size: number; contentType: string },
): Promise<void> {
  if (!documentStore) throw new Error('No document store')
  try {
    await documentStore.put(documentPathname(groupId, docId), body, options)
  } catch (error) {
    await releaseReceiptFiles([{ groupId, docId }]).catch(() => {})
    throw error
  }
}

export async function readDocument(
  groupId: string,
  docId: string,
  ifNoneMatch?: string | null,
): Promise<StoredDocument | null> {
  if (!documentStore || !GROUP_ID.test(groupId) || !DOC_ID.test(docId)) {
    return null
  }
  return documentStore.get(documentPathname(groupId, docId), { ifNoneMatch })
}

/**
 * Best effort: a leftover object costs storage, never correctness. Without a
 * store the photos stay, and the log says so: it is not a silent drop.
 */
export async function deleteDocumentBlobs(urls: string[]): Promise<void> {
  const refs = urls.flatMap((url) => {
    const parsed = parseDocumentUrl(url)
    return parsed ? [parsed] : []
  })
  if (refs.length === 0) return
  if (!documentStore) {
    console.warn(
      `documents: no store configured, ${refs.length} receipt photo(s) not deleted:`,
      refs.map((ref) => documentPathname(ref.groupId, ref.docId)).join(', '),
    )
    return
  }
  try {
    await deleteDocuments(refs)
  } catch (error) {
    console.error('documents: delete failed', error)
  }
}

/**
 * Delete up to `limit` receipts of a group. `more` says whether some are
 * left: a group with many photos takes several calls.
 */
export async function deleteGroupDocuments(
  groupId: string,
  limit = 500,
): Promise<{ removed: number; more: boolean }> {
  // Without a store there is nothing this deployment could have stored.
  if (!GROUP_ID.test(groupId) || !documentStore) {
    return { removed: 0, more: false }
  }
  const db = await getD1()
  const { results } = await db
    .prepare('SELECT doc_id FROM receipt_files WHERE group_id = ? LIMIT ?')
    .bind(groupId, limit + 1)
    .all<{ doc_id: string }>()
  const refs = results
    .slice(0, limit)
    .map((row) => ({ groupId, docId: row.doc_id }))
  await deleteDocuments(refs)
  return { removed: refs.length, more: results.length > limit }
}

/**
 * Copy a receipt into another group (JSON import). Returns the new route
 * URL, or null when the source is not one of our receipts, cannot be read,
 * or the target has no room.
 */
export async function copyDocumentToGroup(
  url: string,
  toGroupId: string,
  newDocId: string,
): Promise<string | null> {
  const parsed = parseDocumentUrl(url)
  if (!parsed || !documentStore) return null
  try {
    const source = await documentStore.get(
      documentPathname(parsed.groupId, parsed.docId),
    )
    if (!source?.body) return null
    if (!(await reserveReceiptSpace(toGroupId, newDocId, source.size))) {
      await source.body.cancel()
      return null
    }
    await storeDocument(toGroupId, newDocId, source.body, {
      size: source.size,
      contentType: source.contentType,
    })
    return documentUrl(toGroupId, newDocId)
  } catch (error) {
    // The import goes on without the photo; the log says why.
    console.error('documents: copy failed', error)
    return null
  }
}
