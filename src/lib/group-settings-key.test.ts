/**
 * @jest-environment node
 */
import {
  createExpense,
  createGroup,
  getExpense,
  getGroup,
  updateExpense,
  updateGroup,
} from '@/lib/api'
import { setRepositoryForTests } from '@/lib/db'
import { createMemoryRepository } from '@/lib/db/memory'
import { EXPENSE_CHANGED } from '@/lib/expense-key'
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

describe('saving an expense from an old copy', () => {
  beforeEach(() => setRepositoryForTests(createMemoryRepository()))
  afterEach(() => setRepositoryForTests(null))

  it('is refused when someone else changed the expense', async () => {
    const { id } = await createGroup(values('Trip', [{ name: 'Ada' }]))
    const [{ id: ada }] = (await getGroup(id))!.participants
    const form = (title: string) =>
      ({
        expenseDate: new Date(),
        title,
        category: 0,
        amount: 100,
        paidBy: [{ participant: ada, amount: 100 }],
        paidFor: [{ participant: ada, shares: 1 }],
        splitMode: 'EVENLY',
        isReimbursement: false,
        documents: [],
        recurrenceRule: 'NONE',
      }) as unknown as ExpenseFormValues
    const { id: expenseId } = await createExpense(form('Lunch'), id)
    const opened = (await getExpense(id, expenseId))!
    // Another expense and an unchanged save are no reason to refuse.
    await createExpense(form('Coffee'), id)
    await updateExpense(id, expenseId, form('Lunch'), undefined, opened.key)

    await updateExpense(id, expenseId, form('Dinner'), undefined, opened.key)
    await expect(
      updateExpense(id, expenseId, form('Brunch'), undefined, opened.key),
    ).rejects.toThrow(EXPENSE_CHANGED)
    const now = (await getExpense(id, expenseId))!
    expect(now.title).toBe('Dinner')
    await updateExpense(id, expenseId, form('Brunch'), undefined, now.key)
    expect((await getExpense(id, expenseId))!.title).toBe('Brunch')
  })
})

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
