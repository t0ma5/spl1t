import { getD1 } from '@/lib/db/client'
import {
  deleteDocuments,
  getDocumentStore,
  parseDocumentPathname,
  type DocumentRef,
} from '@/lib/documents'
import type { ReceiptsState } from '@/lib/jobs/state'

/**
 * A photo that is on no expense is deleted after this many days. The form
 * uploads a photo before the expense is saved, and an expense waiting in the
 * offline queue may be saved days later.
 */
export const ORPHAN_AFTER_DAYS = 7
/** Rows of receipt_files checked by one step. */
const ROWS_PER_STEP = 300
/** Objects of the bucket checked by one step. */
const OBJECTS_PER_STEP = 500

/** D1 queries and store calls one step makes at most. */
export const RECEIPTS_STEP_OPS = 6

/** The receipt route of a row, as expense_documents.url stores it. */
const URL_SQL = (groupId: string, docId: string) =>
  `'/api/groups/' || ${groupId} || '/documents/' || ${docId}`

/**
 * Receipt photos nothing refers to, in two walks, a page a step:
 *
 * 1. The rows of `receipt_files`: one that is on no expense and older than
 *    the grace period was uploaded and never saved, or belonged to an
 *    expense that is gone. Its object and the row are deleted.
 * 2. The bucket itself, for what the table does not know: an object of an
 *    expense without a row is given one (files copied in from spli7, or a
 *    database restored from a backup), and an old object of no expense is
 *    deleted. At the end the stored total is set to the sum of the rows.
 */
export async function receiptsStep(state: ReceiptsState, now: Date) {
  const store = getDocumentStore()
  if (!store) {
    state.done = true
    return
  }
  const db = await getD1()
  // A database that knows of no photo at all is most likely one being
  // restored: every object would look unused, and the bucket is their only
  // copy. Real strays wait until an expense has a photo again.
  const { results: known } = await db
    .prepare('SELECT 1 FROM expense_documents LIMIT 1')
    .all()
  if (known.length === 0) {
    state.done = true
    return
  }
  const cutoff = new Date(
    now.getTime() - ORPHAN_AFTER_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString()

  if (!state.rowsDone) {
    const page = `SELECT group_id, doc_id, created_at FROM receipt_files
                  WHERE (group_id, doc_id) > (?1, ?2)
                  ORDER BY group_id, doc_id LIMIT ?3`
    const binds = [state.afterGroup, state.afterDoc, ROWS_PER_STEP]
    const [last, orphans] = await db.batch([
      db
        .prepare(
          `SELECT group_id, doc_id, COUNT(*) OVER () AS n FROM (${page})
           ORDER BY group_id DESC, doc_id DESC LIMIT 1`,
        )
        .bind(...binds),
      db
        .prepare(
          `SELECT f.group_id, f.doc_id FROM (${page}) f
           WHERE f.created_at < ?4 AND NOT EXISTS (
             SELECT 1 FROM expense_documents d
             WHERE d.url = ${URL_SQL('f.group_id', 'f.doc_id')})`,
        )
        .bind(...binds, cutoff),
    ])
    const refs = (
      orphans.results as { group_id: string; doc_id: string }[]
    ).map((row): DocumentRef => ({ groupId: row.group_id, docId: row.doc_id }))
    await deleteDocuments(refs)
    state.removedRows += refs.length
    const end = (
      last.results as { group_id: string; doc_id: string; n: number }[]
    )[0]
    if (end) {
      state.afterGroup = end.group_id
      state.afterDoc = end.doc_id
    }
    state.rowsDone = !end || end.n < ROWS_PER_STEP
    return
  }

  const listed = await store.list({
    cursor: state.cursor ?? undefined,
    limit: OBJECTS_PER_STEP,
  })
  const objects = listed.objects.flatMap((object) => {
    const ref = parseDocumentPathname(object.pathname)
    return ref ? [{ ...object, ...ref }] : []
  })
  if (objects.length > 0) {
    // One bound value for the whole page: [group, doc, bytes, uploaded].
    const json = JSON.stringify(
      objects.map((o) => [o.groupId, o.docId, o.size, o.uploadedAt]),
    )
    const group = "json_extract(j.value, '$[0]')"
    const doc = "json_extract(j.value, '$[1]')"
    const used = `EXISTS (SELECT 1 FROM expense_documents d
                          WHERE d.url = ${URL_SQL(group, doc)})`
    const unknown = `NOT EXISTS (SELECT 1 FROM receipt_files f
                       WHERE f.group_id = ${group} AND f.doc_id = ${doc})`
    const [adopted, unused] = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO receipt_files (group_id, doc_id, bytes, created_at)
           SELECT ${group}, ${doc}, json_extract(j.value, '$[2]'),
                  json_extract(j.value, '$[3]')
           FROM json_each(?1) j WHERE ${unknown} AND ${used}`,
        )
        .bind(json),
      db
        .prepare(
          `SELECT j.key AS i FROM json_each(?1) j
           WHERE ${unknown} AND NOT ${used}
             AND json_extract(j.value, '$[3]') < ?2`,
        )
        .bind(json, cutoff),
    ])
    state.adopted += adopted.meta.changes
    const stale = (unused.results as { i: number }[]).map(
      (row) => objects[row.i].pathname,
    )
    if (stale.length > 0) await store.delete(stale)
    state.removedObjects += stale.length
  }
  state.cursor = listed.cursor ?? null
  if (!listed.cursor) {
    // The adopted rows are in the total from here on.
    await db
      .prepare(
        `UPDATE app_state SET value = (
           SELECT IFNULL(SUM(bytes), 0) FROM receipt_files)
         WHERE key = 'receipt_bytes'`,
      )
      .run()
    state.done = true
  }
}

export function resetReceipts(day: string): ReceiptsState {
  return {
    day,
    done: false,
    afterGroup: '',
    afterDoc: '',
    rowsDone: false,
    cursor: null,
    removedRows: 0,
    removedObjects: 0,
    adopted: 0,
  }
}
