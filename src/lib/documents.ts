import 'server-only'

import { getRepository } from '@/lib/db'
import { copy, del, list } from '@vercel/blob'

/**
 * Receipt photos live in a private Vercel Blob store under
 * `receipts/{groupId}/{docId}`. Pages never see Blob URLs: an expense stores
 * the app route below, which checks group access (PIN) before streaming.
 */
const DOC_ID = /^[A-Za-z0-9_-]{21}$/
const GROUP_ID = /^[A-Za-z0-9_-]{1,64}$/
const DOCUMENT_URL =
  /^\/api\/groups\/([A-Za-z0-9_-]{1,64})\/documents\/([A-Za-z0-9_-]{21})$/

export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024

/**
 * Receipts share one Blob store with the daily database backups. Vercel Hobby
 * includes 1 GB and 2,000 advanced operations (upload, copy, list) a month,
 * and going over either one blocks the whole store for 30 days, backups
 * included. These caps stop receipts well before that.
 */
export const MAX_GROUP_RECEIPT_BYTES = 100 * 1024 * 1024
export const MAX_STORE_BYTES = 850 * 1024 * 1024
const WRITE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const WRITE_LOCK_MS = 24 * 60 * 60 * 1000
/** New receipts per group in 30 days. */
export const MAX_GROUP_RECEIPT_WRITES = 200
/** New receipts in 30 days, all groups. An upload costs two operations. */
export const MAX_STORE_RECEIPT_WRITES = 700

export const DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

/**
 * A connected Blob store gives either a long-lived read-write token or, the
 * newer default, a store id that @vercel/blob pairs with the deployment's
 * short-lived OIDC token.
 */
export function documentsConfigured(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID)
}

export function documentPathname(groupId: string, docId: string): string {
  if (!GROUP_ID.test(groupId) || !DOC_ID.test(docId)) {
    throw new Error('Invalid document reference')
  }
  return `receipts/${groupId}/${docId}`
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

/** Image type from the first bytes, so a renamed file cannot pass as a photo. */
export function sniffImageType(
  bytes: Uint8Array,
): (typeof DOCUMENT_TYPES)[number] | null {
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

/** Size of every blob in the store, by pathname. One operation per 1,000. */
export async function readBlobSizes(): Promise<Map<string, number>> {
  const sizes = new Map<string, number>()
  let cursor: string | undefined
  do {
    const page = await list({ cursor })
    for (const { pathname, size } of page.blobs) sizes.set(pathname, size)
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  return sizes
}

/**
 * Bytes a group may still add. Counts what is in the store, so photos that
 * were uploaded but never saved on an expense count too.
 */
export function receiptSpaceLeft(
  sizes: Map<string, number>,
  groupId: string,
): number {
  let total = 0
  let group = 0
  sizes.forEach((size, pathname) => {
    total += size
    if (pathname.startsWith(`receipts/${groupId}/`)) group += size
  })
  return Math.max(
    0,
    Math.min(MAX_GROUP_RECEIPT_BYTES - group, MAX_STORE_BYTES - total),
  )
}

/** Best effort: a leftover blob costs storage, never correctness. */
export async function deleteDocumentBlobs(urls: string[]): Promise<void> {
  if (!documentsConfigured()) return
  const pathnames = urls.flatMap((url) => {
    const parsed = parseDocumentUrl(url)
    return parsed ? [documentPathname(parsed.groupId, parsed.docId)] : []
  })
  if (pathnames.length === 0) return
  try {
    await del(pathnames)
  } catch (error) {
    console.error('documents: delete failed', error)
  }
}

export async function deleteGroupDocuments(groupId: string): Promise<number> {
  if (!documentsConfigured() || !GROUP_ID.test(groupId)) return 0
  let removed = 0
  let cursor: string | undefined
  do {
    const page = await list({ prefix: `receipts/${groupId}/`, cursor })
    if (page.blobs.length > 0) {
      await del(page.blobs.map((blob) => blob.pathname))
      removed += page.blobs.length
    }
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  return removed
}

/**
 * Copy a receipt into another group (JSON import). Returns the new route URL,
 * or null when the source is not one of our receipts or cannot be read.
 */
export async function copyDocumentToGroup(
  url: string,
  toGroupId: string,
  newDocId: string,
): Promise<string | null> {
  const parsed = parseDocumentUrl(url)
  if (!parsed || !documentsConfigured()) return null
  try {
    await copy(
      documentPathname(parsed.groupId, parsed.docId),
      documentPathname(toGroupId, newDocId),
      { access: 'private', addRandomSuffix: false },
    )
    return documentUrl(toGroupId, newDocId)
  } catch {
    return null
  }
}
