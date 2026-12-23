jest.mock('nanoid', () => ({ nanoid: () => 'unused' }))

import { setRepositoryForTests } from '@/lib/db'
import { createMemoryRepository } from '@/lib/db/memory'
import {
  MAX_GROUP_RECEIPT_BYTES,
  MAX_GROUP_RECEIPT_WRITES,
  MAX_STORE_BYTES,
  MAX_STORE_RECEIPT_WRITES,
  receiptSpaceLeft,
  reserveReceiptWrite,
} from '@/lib/documents'

const MB = 1024 * 1024

describe('receipt space', () => {
  it('is what the group has left', () => {
    const sizes = new Map([
      ['receipts/g1/a', 60 * MB],
      ['receipts/g10/b', 30 * MB],
    ])
    expect(receiptSpaceLeft(sizes, 'g1')).toBe(
      MAX_GROUP_RECEIPT_BYTES - 60 * MB,
    )
    expect(receiptSpaceLeft(sizes, 'new')).toBe(MAX_GROUP_RECEIPT_BYTES)
  })

  it('ends for every group when the store is full, backups included', () => {
    const sizes = new Map([['backups/x.json.gz', MAX_STORE_BYTES - 5 * MB]])
    expect(receiptSpaceLeft(sizes, 'g1')).toBe(5 * MB)
    sizes.set('receipts/g2/a', 10 * MB)
    expect(receiptSpaceLeft(sizes, 'g1')).toBe(0)
  })
})

describe('receipt uploads per month', () => {
  beforeEach(() => setRepositoryForTests(createMemoryRepository()))
  afterEach(() => setRepositoryForTests(null))

  async function reserve(groupId: string, times: number) {
    let accepted = 0
    for (let i = 0; i < times; i++)
      if (await reserveReceiptWrite(groupId)) accepted++
    return accepted
  }

  it('stops one group at its cap without using up the others’ share', async () => {
    expect(await reserve('g1', MAX_GROUP_RECEIPT_WRITES + 1000)).toBe(
      MAX_GROUP_RECEIPT_WRITES,
    )
    expect(await reserve('g2', 1)).toBe(1)
  })

  it('stops the whole store at its cap', async () => {
    let accepted = 0
    for (let group = 0; group < 6; group++)
      accepted += await reserve(`g${group}`, MAX_GROUP_RECEIPT_WRITES)
    expect(accepted).toBe(MAX_STORE_RECEIPT_WRITES)
  })
})
