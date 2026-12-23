jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `doc${String(++n).padStart(18, '0')}` }
})

import {
  cleanupExpiredGroups,
  createExpense,
  createGroup,
  deleteExpense,
  getGroupForExport,
  softDeleteGroup,
  updateExpense,
} from '@/lib/api'
import { setRepositoryForTests } from '@/lib/db'
import { createMemoryRepository } from '@/lib/db/memory'
import {
  documentPathname,
  documentsConfigured,
  documentUrl,
  isGroupDocumentUrl,
  setDocumentStore,
  sniffImageType,
  type DocumentStore,
} from '@/lib/documents'
import { importGroupForTest } from '@/lib/import-test-helper'
import { groupImportSchema } from '@/lib/schemas'

/** What PORT.md step 5 will implement on R2. */
function memoryStore() {
  const objects = new Map<string, number>()
  const store: DocumentStore = {
    delete: async (pathnames) => {
      for (const pathname of pathnames) objects.delete(pathname)
    },
    deletePrefix: async (prefix) => {
      let removed = 0
      for (const pathname of Array.from(objects.keys())) {
        if (pathname.startsWith(prefix) && objects.delete(pathname)) removed++
      }
      return removed
    },
    copy: async (from, to) => {
      const size = objects.get(from)
      if (size === undefined) throw new Error('not found')
      objects.set(to, size)
    },
    sizes: async () => new Map(objects),
  }
  return { objects, store }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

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
  let objects: Map<string, number>
  beforeEach(() => {
    const memory = memoryStore()
    objects = memory.objects
    setDocumentStore(memory.store)
    setRepositoryForTests(createMemoryRepository())
  })
  afterEach(() => {
    setDocumentStore(null)
    setRepositoryForTests(null)
  })

  function upload(groupId: string, docId: string) {
    objects.set(documentPathname(groupId, docId), 3)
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
    expect(
      sniffImageType(new TextEncoder().encode('<svg onload=alert(1)>')),
    ).toBeNull()
  })

  it('only accepts this group’s own receipt routes', async () => {
    const { group, form } = await setup()
    const own = upload(group.id, 'A'.repeat(21))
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

  it('deletes the photo when it is removed or its expense is deleted', async () => {
    const { group, form } = await setup()
    const first = upload(group.id, 'C'.repeat(21))
    const second = upload(group.id, 'D'.repeat(21))
    const expense = await createExpense(form([first, second]), group.id)

    await updateExpense(group.id, expense.id, form([second]))
    await flush()
    expect(objects.has(documentPathname(group.id, first.id))).toBe(false)
    expect(objects.has(documentPathname(group.id, second.id))).toBe(true)

    await deleteExpense(group.id, expense.id)
    await flush()
    expect(objects.size).toBe(0)
  })

  it('purges a group’s photos when the group is hard-deleted', async () => {
    const { group, form } = await setup()
    await createExpense(form([upload(group.id, 'E'.repeat(21))]), group.id)
    await softDeleteGroup(group.id)
    const later = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000)
    await cleanupExpiredGroups(later)
    expect(objects.size).toBe(0)
  })

  it('does not copy receipts into an imported group yet', async () => {
    const { group, form } = await setup()
    await createExpense(form([upload(group.id, 'F'.repeat(21))]), group.id)
    const exported = JSON.parse(
      JSON.stringify(await getGroupForExport(group.id)),
    )

    // The file still validates with its documents; the copy is step 5.
    const { groupId } = await importGroupForTest(
      groupImportSchema.parse(exported),
    )
    const copy = await getGroupForExport(groupId)
    expect(copy?.expenses).toHaveLength(1)
    expect(copy?.expenses[0].documents).toEqual([])
    expect(objects.size).toBe(1)
  })
})

describe('without a document store', () => {
  let warn: jest.SpyInstance
  beforeEach(() => {
    setRepositoryForTests(createMemoryRepository())
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    setDocumentStore(null)
    setRepositoryForTests(null)
    warn.mockRestore()
  })

  it('keeps the rows of photos stored elsewhere and says what it left', async () => {
    const { group, form } = await setup()
    // As restored from a backup: the expense has a photo, this deployment
    // has nowhere to read or delete it.
    const { store } = memoryStore()
    setDocumentStore(store)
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
