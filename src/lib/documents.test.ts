/**
 * @jest-environment node
 */
// Receipt photos below the routes: what the app does with the store and the
// `receipt_files` table when expenses and groups change. On the real SQL.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `doc${String(++n).padStart(18, '0')}` }
})
jest.mock('./db/client', () =>
  jest.requireActual('../server/api-test-helper').testD1Client(),
)

import {
  createExpense,
  createGroup,
  deleteExpense,
  getGroupForExport,
  softDeleteGroup,
  updateExpense,
} from '@/lib/api'
import {
  copyDocumentToGroup,
  deleteGroupDocuments,
  documentPathname,
  documentsConfigured,
  documentUrl,
  isGroupDocumentUrl,
  MAX_GROUP_RECEIPT_BYTES,
  MAX_STORE_BYTES,
  parseDocumentPathname,
  parseDocumentUrl,
  reserveReceiptSpace,
  setDocumentStore,
  sniffImageType,
  storeDocument,
} from '@/lib/documents'
import { importGroupForTest } from '@/lib/import-test-helper'
import { cleanupExpiredGroups } from '@/lib/jobs/cleanup'
import { groupImportSchema } from '@/lib/schemas'
import { db, migrate } from '@/server/api-test-helper'
import { memoryDocumentStore } from '@/server/test-stores'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const body = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })

const rows = () =>
  db.sqlite
    .prepare(
      'SELECT group_id, doc_id, bytes FROM receipt_files ORDER BY doc_id',
    )
    .all() as { group_id: string; doc_id: string; bytes: number }[]
const total = () =>
  Number(
    (
      db.sqlite
        .prepare("SELECT value FROM app_state WHERE key = 'receipt_bytes'")
        .get() as { value: string }
    ).value,
  )

async function setup() {
  const group = await createGroup({
    name: 'Receipts',
    currency: '€',
    currencyCode: 'EUR',
    defaultSplitMode: 'EVENLY',
    fixedExpenseDateGroups: false,
    participants: [{ name: 'Ada' }],
  })
  const ada = group.participants[0].id
  const form = (documents: { id: string; url: string }[]) => ({
    expenseDate: new Date('2026-01-01'),
    title: 'Dinner',
    category: 0,
    amount: 100,
    paidBy: [{ participant: ada, amount: 100 }],
    paidFor: [{ participant: ada, shares: 1 }],
    splitMode: 'EVENLY' as const,
    saveDefaultSplittingOptions: false,
    isReimbursement: false,
    documents: documents.map((d) => ({ ...d, width: 10, height: 10 })),
    recurrenceRule: 'NONE' as const,
  })
  return { group, form }
}

describe('receipt photos', () => {
  let memory: ReturnType<typeof memoryDocumentStore>
  beforeEach(() => {
    migrate()
    memory = memoryDocumentStore()
    setDocumentStore(memory.store)
  })
  afterEach(() => setDocumentStore(null))

  /** As the upload route does it: book the room, then store. */
  async function upload(groupId: string, docId: string, bytes = JPEG) {
    expect(await reserveReceiptSpace(groupId, docId, bytes.byteLength)).toBe(
      true,
    )
    await storeDocument(groupId, docId, body(bytes), {
      size: bytes.byteLength,
      contentType: 'image/jpeg',
    })
    return { id: docId, url: documentUrl(groupId, docId) }
  }

  it('tells images apart by their first bytes', () => {
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(
      'image/jpeg',
    )
    expect(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(
      'image/png',
    )
    expect(
      sniffImageType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')),
    ).toBe('image/webp')
    for (const other of ['<svg onload=alert(1)>', '%PDF-1.7', 'GIF89a', ''])
      expect(sniffImageType(new TextEncoder().encode(other))).toBeNull()
  })

  it('names an object by its group and document, and nothing else', () => {
    const id = 'A'.repeat(21)
    expect(documentPathname('g1', id)).toBe(`receipts/g1/${id}`)
    expect(parseDocumentPathname(`receipts/g1/${id}`)).toEqual({
      groupId: 'g1',
      docId: id,
    })
    expect(parseDocumentUrl(documentUrl('g1', id))).toEqual({
      groupId: 'g1',
      docId: id,
    })
    // No way from one group's folder into another's, or out of the folder.
    for (const [group, doc] of [
      ['g1/../g2', id],
      ['..', id],
      ['g1', '../'.repeat(7)],
      ['g1', `${'A'.repeat(18)}/..`],
      ['', id],
    ])
      expect(() => documentPathname(group, doc)).toThrow(
        'Invalid document reference',
      )
    for (const pathname of [
      `backups/g1/${id}`,
      `receipts/g1/${id}/x`,
      `receipts/g1/short`,
      `receipts//${id}`,
    ])
      expect(parseDocumentPathname(pathname)).toBeNull()
    expect(parseDocumentUrl(`/api/groups/g1/documents/${id}?x=1`)).toBeNull()
    expect(
      parseDocumentUrl(`https://evil.test/api/groups/g1/documents/${id}`),
    ).toBeNull()
  })

  it('only accepts this group’s own receipt routes', async () => {
    const { group, form } = await setup()
    const own = await upload(group.id, 'A'.repeat(21))
    await expect(createExpense(form([own]), group.id)).resolves.toBeTruthy()

    for (const url of [
      documentUrl('another-group', 'B'.repeat(21)),
      'https://evil.test/pixel.png',
    ]) {
      await expect(
        createExpense(form([{ id: 'x', url }]), group.id),
      ).rejects.toThrow('Invalid document URL')
    }
    expect(isGroupDocumentUrl(own.url, group.id)).toBe(true)
  })

  it('keeps count of every photo and of the bytes of all', async () => {
    const { group } = await setup()
    await upload(group.id, 'A'.repeat(21))
    await upload(group.id, 'B'.repeat(21), new Uint8Array(100).fill(1))
    expect(rows()).toEqual([
      { group_id: group.id, doc_id: 'A'.repeat(21), bytes: 12 },
      { group_id: group.id, doc_id: 'B'.repeat(21), bytes: 100 },
    ])
    expect(total()).toBe(112)
  })

  it('gives the room back when the store refuses the photo', async () => {
    const { group } = await setup()
    expect(await reserveReceiptSpace(group.id, 'A'.repeat(21), 12)).toBe(true)
    memory.counters.failPut = true
    await expect(
      storeDocument(group.id, 'A'.repeat(21), body(JPEG), {
        size: 12,
        contentType: 'image/jpeg',
      }),
    ).rejects.toThrow('put failed')
    expect(rows()).toEqual([])
    expect(total()).toBe(0)
  })

  it('stops a group at its share of the storage, and all at the total', async () => {
    const { group } = await setup()
    const big = MAX_GROUP_RECEIPT_BYTES - 10
    expect(await reserveReceiptSpace(group.id, 'A'.repeat(21), big)).toBe(true)
    expect(await reserveReceiptSpace(group.id, 'B'.repeat(21), 11)).toBe(false)
    expect(await reserveReceiptSpace(group.id, 'B'.repeat(21), 10)).toBe(true)
    // Another group still has its own share.
    expect(await reserveReceiptSpace('other', 'C'.repeat(21), 10)).toBe(true)
    expect(total()).toBe(big + 20)

    // The whole store is full: nobody gets more, however empty their group.
    db.sqlite
      .prepare("UPDATE app_state SET value = ? WHERE key = 'receipt_bytes'")
      .run(String(MAX_STORE_BYTES - 5))
    expect(await reserveReceiptSpace('third', 'D'.repeat(21), 6)).toBe(false)
    expect(await reserveReceiptSpace('third', 'D'.repeat(21), 5)).toBe(true)
    expect(rows()).toHaveLength(4)
  })

  it('books room with one query: two uploads cannot both take the last', async () => {
    const { group } = await setup()
    const before = db.queries
    const taken = await Promise.all([
      reserveReceiptSpace(group.id, 'A'.repeat(21), MAX_GROUP_RECEIPT_BYTES),
      reserveReceiptSpace(group.id, 'B'.repeat(21), MAX_GROUP_RECEIPT_BYTES),
    ])
    expect(taken.filter(Boolean)).toHaveLength(1)
    expect(db.queries - before).toBe(2)
  })

  it('deletes the photo when it is removed or its expense is deleted', async () => {
    const { group, form } = await setup()
    const first = await upload(group.id, 'C'.repeat(21))
    const second = await upload(group.id, 'D'.repeat(21))
    const expense = await createExpense(form([first, second]), group.id)

    await updateExpense(group.id, expense.id, form([second]))
    await flush()
    expect(memory.objects.has(documentPathname(group.id, first.id))).toBe(false)
    expect(memory.objects.has(documentPathname(group.id, second.id))).toBe(true)
    expect(rows().map((row) => row.doc_id)).toEqual([second.id])
    expect(total()).toBe(12)

    await deleteExpense(group.id, expense.id)
    await flush()
    expect(memory.objects.size).toBe(0)
    expect(rows()).toEqual([])
    expect(total()).toBe(0)
  })

  it('deletes a group’s photos in slices', async () => {
    const { group } = await setup()
    for (const letter of ['A', 'B', 'C', 'D', 'E'])
      await upload(group.id, letter.repeat(21))
    await upload('other', 'Z'.repeat(21))
    expect(await deleteGroupDocuments(group.id, 2)).toEqual({
      removed: 2,
      more: true,
    })
    expect(await deleteGroupDocuments(group.id, 2)).toEqual({
      removed: 2,
      more: true,
    })
    expect(await deleteGroupDocuments(group.id, 2)).toEqual({
      removed: 1,
      more: false,
    })
    expect(Array.from(memory.objects.keys())).toEqual([
      `receipts/other/${'Z'.repeat(21)}`,
    ])
    expect(total()).toBe(12)
  })

  it('purges a group’s photos when the group is hard-deleted', async () => {
    const { group, form } = await setup()
    await createExpense(
      form([await upload(group.id, 'E'.repeat(21))]),
      group.id,
    )
    // One that was uploaded and never saved goes with the group too.
    await upload(group.id, 'F'.repeat(21))
    await softDeleteGroup(group.id)
    const later = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000)
    const result = await cleanupExpiredGroups(later)
    expect(result.hardDeleted).toBe(1)
    expect(memory.objects.size).toBe(0)
    expect(rows()).toEqual([])
    expect(total()).toBe(0)
  })

  it('copies the receipts into an imported group', async () => {
    const { group, form } = await setup()
    const photo = await upload(group.id, 'F'.repeat(21))
    await createExpense(form([photo]), group.id)
    const exported = JSON.parse(
      JSON.stringify(await getGroupForExport(group.id)),
    ) as { expenses: { documents: unknown[] }[] }
    // An upstream link in an old export file is dropped, not copied.
    exported.expenses[0].documents.push({
      id: 'old',
      url: 'https://s3.example.test/receipt.jpg',
      width: 1,
      height: 1,
    })

    const { groupId } = await importGroupForTest(
      groupImportSchema.parse(exported),
    )
    const copy = await getGroupForExport(groupId)
    expect(copy?.expenses).toHaveLength(1)
    const [document] = copy!.expenses[0].documents
    expect(copy!.expenses[0].documents).toHaveLength(1)
    // A photo of its own: deleting the first group must not take it away.
    expect(document.url).not.toBe(photo.url)
    expect(isGroupDocumentUrl(document.url, groupId)).toBe(true)
    expect(document).toMatchObject({ width: 10, height: 10 })
    const copied = parseDocumentUrl(document.url)!
    expect(
      memory.objects.get(documentPathname(groupId, copied.docId))?.bytes,
    ).toEqual(JPEG)
    expect(memory.objects.size).toBe(2)
    expect(total()).toBe(24)
  })

  it('does not copy a photo there is no room for, or that is not there', async () => {
    const { group } = await setup()
    const photo = await upload(group.id, 'G'.repeat(21))
    db.sqlite
      .prepare("UPDATE app_state SET value = ? WHERE key = 'receipt_bytes'")
      .run(String(MAX_STORE_BYTES))
    expect(
      await copyDocumentToGroup(photo.url, 'target', 'H'.repeat(21)),
    ).toBeNull()
    expect(
      await copyDocumentToGroup(
        documentUrl(group.id, 'X'.repeat(21)),
        'target',
        'H'.repeat(21),
      ),
    ).toBeNull()
    expect(memory.objects.size).toBe(1)
  })
})

describe('without a document store', () => {
  let warn: jest.SpyInstance
  beforeEach(() => {
    migrate()
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    setDocumentStore(null)
    warn.mockRestore()
  })

  it('keeps the rows of photos stored elsewhere and says what it left', async () => {
    const { group, form } = await setup()
    // As restored from a backup: the expense has a photo, this deployment
    // has nowhere to read or delete it.
    setDocumentStore(memoryDocumentStore().store)
    const photo = {
      id: 'G'.repeat(21),
      url: documentUrl(group.id, 'G'.repeat(21)),
    }
    const expense = await createExpense(form([photo]), group.id)
    setDocumentStore(null)
    expect(documentsConfigured()).toBe(false)

    // An edit that sends no documents does not drop the row.
    await updateExpense(group.id, expense.id, {
      ...form([]),
      title: 'Lunch',
    })
    const exported = await getGroupForExport(group.id)
    expect(exported?.expenses[0].title).toBe('Lunch')
    expect(exported?.expenses[0].documents).toHaveLength(1)
    expect(warn).not.toHaveBeenCalled()

    // New photos cannot be attached.
    await expect(createExpense(form([photo]), group.id)).rejects.toThrow(
      'Receipt photos are not available',
    )

    // Deleting the expense is logged with the photo it leaves behind.
    await deleteExpense(group.id, expense.id)
    await flush()
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('no store configured'),
      documentPathname(group.id, photo.id),
    )
  })
})
