import {
  createExpense,
  createGroup,
  getExpense,
  updateExpense,
} from '@/lib/api'
import { useCurrencyRate } from '@/lib/currency-rate'
import { setRepositoryForTests } from '@/lib/db'
import { createMemoryRepository } from '@/lib/db/memory'
import {
  expenseFormSchema,
  expenseFormSchemaFor,
  expenseUpdateSchema,
} from '@/lib/schemas'
import { sharesAsFormValue } from '@/lib/utils'
import { renderHook, waitFor } from '@testing-library/react'

jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `rule${String(++n).padStart(17, '0')}` }
})

function form(overrides: Record<string, unknown> = {}) {
  return {
    expenseDate: '2026-01-01',
    title: 'Dinner',
    category: 0,
    paidBy: [{ participant: 'ada', amount: 10000 }],
    paidFor: [
      { participant: 'ada', shares: '30' },
      { participant: 'bob', shares: '70' },
    ],
    splitMode: 'EVENLY',
    saveDefaultSplittingOptions: false,
    isReimbursement: false,
    documents: [],
    recurrenceRule: 'NONE',
    ...overrides,
  }
}

const issues = (
  schema: { safeParse: typeof expenseFormSchema.safeParse },
  overrides: Record<string, unknown>,
) => {
  const result = schema.safeParse(form(overrides))
  return result.success ? [] : result.error.issues.map((i) => i.message)
}

describe('expense date limits', () => {
  it('refuses far dates on a new expense', () => {
    expect(issues(expenseFormSchema, { expenseDate: '2009-05-01' })).toEqual([
      'expenseDateTooOld',
    ])
    expect(issues(expenseFormSchema, { expenseDate: '2999-05-01' })).toEqual([
      'expenseDateTooFar',
    ])
  })

  it('accepts the date an edited expense already has, and no other old one', () => {
    const schema = expenseFormSchemaFor('2009-05-01')
    expect(issues(schema, { expenseDate: '2009-05-01' })).toEqual([])
    expect(issues(schema, { expenseDate: '2009-05-02' })).toEqual([
      'expenseDateTooOld',
    ])
  })

  it('is enforced by the server on updates too', async () => {
    setRepositoryForTests(createMemoryRepository())
    const group = await createGroup({
      name: 'Old',
      currency: '€',
      currencyCode: 'EUR',
      defaultSplitMode: 'EVENLY',
      fixedExpenseDateGroups: false,
      participants: [{ name: 'Ada' }, { name: 'Bob' }],
    })
    const [ada, bob] = group.participants.map(({ id }) => id)
    const values = (expenseDate: string, title: string) =>
      expenseUpdateSchema.parse(
        form({
          expenseDate,
          title,
          paidBy: [{ participant: ada, amount: 10000 }],
          paidFor: [{ participant: bob, shares: '1' }],
        }),
      )
    const { id } = await createExpense(values('2009-05-01', 'Old'), group.id)

    await updateExpense(group.id, id, values('2009-05-01', 'Renamed'))
    expect((await getExpense(group.id, id))?.title).toBe('Renamed')
    await expect(
      updateExpense(group.id, id, values('2010-05-01', 'Moved')),
    ).rejects.toThrow('Expense date out of range')
    setRepositoryForTests(null)
  })
})

describe('a "by amount" refund', () => {
  const refund = {
    splitMode: 'BY_AMOUNT',
    paidBy: [{ participant: 'ada', amount: -100 }],
  }

  it('is accepted when the positive shares add up to the refund', () => {
    expect(issues(expenseFormSchema, refund)).toEqual([])
  })

  it('is still refused when they do not', () => {
    expect(
      issues(expenseFormSchema, {
        ...refund,
        paidBy: [{ participant: 'ada', amount: -90 }],
      }),
    ).toEqual(['amountSum'])
  })

  it('loads shares that an old import stored as negative as positive', () => {
    const EUR = { decimal_digits: 2 } as Parameters<typeof sharesAsFormValue>[2]
    expect(sharesAsFormValue(-3000, 'BY_AMOUNT', EUR)).toBe('30.00')
  })
})

describe('useCurrencyRate', () => {
  it('asks for the expense’s own day west of UTC', async () => {
    // The suite runs in Los Angeles, where UTC midnight is still the day before.
    const fetchMock = jest.fn(
      async (_url: string) => new Response('[]', { status: 200 }),
    )
    const original = global.fetch
    global.fetch = fetchMock as unknown as typeof fetch
    try {
      renderHook(() =>
        useCurrencyRate(new Date('2026-03-10T00:00:00.000Z'), 'USD', 'EUR'),
      )
      await waitFor(() => expect(fetchMock).toHaveBeenCalled())
      expect(fetchMock.mock.calls[0][0]).toContain('date=2026-03-10')
    } finally {
      global.fetch = original
    }
  })
})
