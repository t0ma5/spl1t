/**
 * @jest-environment node
 */
import { createExpense, createGroup, getGroup, updateGroup } from '@/lib/api'
import { setRepositoryForTests } from '@/lib/db'
import { createMemoryRepository } from '@/lib/db/memory'
import { GROUP_CHANGED, groupSettingsKey } from '@/lib/group-settings-key'
import type { ExpenseFormValues, GroupFormValues } from '@/lib/schemas'

jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `gk${String(++n).padStart(19, '0')}` }
})

const values = (name: string, participants: { id?: string; name: string }[]) =>
  ({
    name,
    information: '',
    currency: '€',
    currencyCode: 'EUR',
    defaultSplitMode: 'EVENLY',
    fixedExpenseDateGroups: false,
    participants,
  }) as GroupFormValues

describe('saving group settings from an old copy', () => {
  beforeEach(() => setRepositoryForTests(createMemoryRepository()))
  afterEach(() => setRepositoryForTests(null))

  it('is refused when someone else changed the group', async () => {
    const { id } = await createGroup(values('Trip', [{ name: 'Ada' }]))
    const old = (await getGroup(id))!
    const key = await groupSettingsKey(old)
    await updateGroup(
      id,
      values('Trip', [...old.participants, { name: 'Dave' }]),
    )
    await expect(
      updateGroup(id, values('Renamed', old.participants), undefined, key),
    ).rejects.toThrow(GROUP_CHANGED)
    const now = (await getGroup(id))!
    expect(now.name).toBe('Trip')
    expect(now.participants.map((p) => p.name)).toEqual(['Ada', 'Dave'])
    // From the current copy it works.
    await updateGroup(
      id,
      values('Renamed', now.participants),
      undefined,
      await groupSettingsKey(now),
    )
    expect((await getGroup(id))!.name).toBe('Renamed')
  })

  it('goes on after a new expense', async () => {
    const { id } = await createGroup(values('Trip', [{ name: 'Ada' }]))
    const group = (await getGroup(id))!
    const key = await groupSettingsKey(group)
    const [{ id: ada }] = group.participants
    await createExpense(
      {
        expenseDate: new Date(),
        title: 'Lunch',
        category: 0,
        amount: 100,
        paidBy: [{ participant: ada, amount: 100 }],
        paidFor: [{ participant: ada, shares: 1 }],
        splitMode: 'EVENLY',
        isReimbursement: false,
        documents: [],
        recurrenceRule: 'NONE',
      } as unknown as ExpenseFormValues,
      id,
    )
    await updateGroup(id, values('New', group.participants), undefined, key)
    expect((await getGroup(id))!.name).toBe('New')
  })
})
