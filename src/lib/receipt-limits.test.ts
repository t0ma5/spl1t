jest.mock('nanoid', () => ({ nanoid: () => 'unused' }))

import { setRepositoryForTests } from '@/lib/db'
import { createMemoryRepository } from '@/lib/db/memory'
import {
  MAX_GROUP_RECEIPT_WRITES,
  MAX_STORE_RECEIPT_WRITES,
  reserveReceiptWrite,
} from '@/lib/documents'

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
    const groups = MAX_STORE_RECEIPT_WRITES / MAX_GROUP_RECEIPT_WRITES + 1
    for (let group = 0; group < groups; group++)
      accepted += await reserve(`g${group}`, MAX_GROUP_RECEIPT_WRITES)
    expect(accepted).toBe(MAX_STORE_RECEIPT_WRITES)
  })
})
