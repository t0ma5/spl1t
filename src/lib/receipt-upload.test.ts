/**
 * @jest-environment node
 */
import { POST } from '@/app/api/groups/[groupId]/documents/route'
import { createGroup } from '@/lib/api'
import { setRepositoryForTests } from '@/lib/db'
import { createMemoryRepository } from '@/lib/db/memory'
import { MAX_GROUP_RECEIPT_WRITES, reserveReceiptWrite } from '@/lib/documents'
import * as blob from '@vercel/blob'

jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `up${String(++n).padStart(19, '0')}` }
})
jest.mock('./env', () => ({
  env: { NEXT_PUBLIC_ENABLE_EXPENSE_DOCUMENTS: true },
}))
// Both read the request's cookies and headers, which need a Next server.
jest.mock('./group-access', () => ({
  assertExportAccess: async () => true,
  assertRateLimit: async () => undefined,
}))

const { __store } =
  blob as unknown as typeof import('../../__mocks__/@vercel/blob')

async function upload(groupId: string) {
  const body = new FormData()
  body.set('file', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'r'))
  body.set('width', '10')
  body.set('height', '10')
  return POST(new Request('http://test/', { method: 'POST', body }), {
    params: Promise.resolve({ groupId }),
  })
}

describe('receipt upload route', () => {
  const token = process.env.BLOB_READ_WRITE_TOKEN
  let groupId: string
  beforeEach(async () => {
    process.env.BLOB_READ_WRITE_TOKEN = 'test'
    __store.clear()
    setRepositoryForTests(createMemoryRepository())
    const group = await createGroup({
      name: 'Receipts',
      currency: '€',
      currencyCode: 'EUR',
      defaultSplitMode: 'EVENLY',
      fixedExpenseDateGroups: false,
      participants: [{ name: 'Ada' }],
    })
    groupId = group.id
  })
  afterEach(() => {
    process.env.BLOB_READ_WRITE_TOKEN = token
    setRepositoryForTests(null)
  })

  it('stores a photo while there is room', async () => {
    expect((await upload(groupId)).status).toBe(200)
    expect(__store.size).toBe(1)
  })

  it('answers 507 and stores nothing when the group used up its uploads', async () => {
    for (let i = 0; i < MAX_GROUP_RECEIPT_WRITES; i++)
      await reserveReceiptWrite(groupId)
    expect((await upload(groupId)).status).toBe(507)
    expect(__store.size).toBe(0)
  })
})
