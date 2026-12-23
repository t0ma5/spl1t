/**
 * @jest-environment node
 */
// The stats moved from the API to the browser (PORT.md step 3). These tests
// run the same group through what the API used to compute and through what
// the browser computes now, and expect the same figures.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `id${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)
// Small pages, so 1,300 expenses arrive in several.
jest.mock('../lib/stats-rows', () => ({
  ...jest.requireActual('../lib/stats-rows'),
  STATS_PAGE_SIZE: 256,
}))

import {
  createExpense,
  deleteExpense,
  getGroup,
  getGroupExpenses,
} from '@/lib/api'
import { getBalanceTimeline } from '@/lib/balance-timeline'
import { encodeExpenseCursor } from '@/lib/db/list-cursor'
import { RecurrenceRule } from '@/lib/kv/types'
import {
  getMonthlyCategorySpending,
  monthlySpendingGroupingOptions,
  monthlySpendingRangeOptions,
} from '@/lib/monthly-spending'
import type { ExpenseFormValues } from '@/lib/schemas'
import {
  loadGroupStats,
  STATS_PAGE_SIZE,
  type GroupStatsData,
} from '@/lib/stats-rows'
import {
  getStatsCategoryExpenses,
  getStatsCharts,
  getStatsMonthExpenses,
  getStatsOverview,
  getStatsTagExpenses,
} from '@/lib/stats-views'
import { getExpensesByTag, getSpendingByTag } from '@/lib/tags'
import {
  filterExpensesByDateRange,
  getExpensesByCategory,
  getExpensesByMonth,
  getRecurringSpending,
  getSpendingByCategory,
  getSpendingByParticipant,
  getSpendingOverTime,
  getSpendingSummary,
  getTotalActiveUserPaidFor,
  getTotalActiveUserShare,
  getTotalGroupSpending,
} from '@/lib/totals'
import {
  countQueries,
  createTestGroup,
  db,
  expenseForm,
  migrate,
  mutate,
  query,
  setPin,
} from '@/server/api-test-helper'

type Period = { from?: string; to?: string }

// What the removed procedures of src/trpc/routers/groups/stats answered.
const server = {
  async recurring(groupId: string) {
    const rows = db.sqlite
      .prepare(
        `SELECT e.amount, e.recurrence_rule, e.recurrence_interval, e.is_reimbursement
         FROM expenses e
         INNER JOIN recurring_expense_links r
           ON r.current_frame_expense_id = e.id
         WHERE e.group_id = ?
           AND e.is_reimbursement = 0
           AND r.next_expense_created_at IS NULL
           AND e.recurrence_rule IS NOT NULL
           AND e.recurrence_rule != 'NONE'
           AND (e.recurrence_end_date IS NULL OR e.recurrence_end_date >= ?)`,
      )
      .all(groupId, new Date().toISOString().slice(0, 10)) as {
      amount: number
      recurrence_rule: RecurrenceRule
      recurrence_interval: number
      is_reimbursement: number
    }[]
    return rows.map((row) => ({
      amount: row.amount,
      recurrenceRule: row.recurrence_rule,
      recurrenceInterval: row.recurrence_interval,
      isReimbursement: row.is_reimbursement === 1,
    }))
  },
  async overview(
    groupId: string,
    { participantId, from, to }: Period & { participantId?: string },
  ) {
    const [group, allExpenses] = await Promise.all([
      getGroup(groupId),
      getGroupExpenses(groupId),
    ])
    const expenses = filterExpensesByDateRange(allExpenses, from, to)
    return {
      totalGroupSpendings: getTotalGroupSpending(expenses),
      totalParticipantSpendings:
        participantId !== undefined
          ? getTotalActiveUserPaidFor(participantId, expenses)
          : undefined,
      totalParticipantShare:
        participantId !== undefined
          ? getTotalActiveUserShare(participantId, expenses)
          : undefined,
      summary: getSpendingSummary(expenses),
      months: getSpendingOverTime(expenses),
      participants: getSpendingByParticipant(
        group?.participants ?? [],
        expenses,
      ),
      categories: getSpendingByCategory(expenses),
      tags: getSpendingByTag(expenses),
      recurring: getRecurringSpending(await server.recurring(groupId)),
    }
  },
  async charts(
    groupId: string,
    options: {
      grouping: (typeof monthlySpendingGroupingOptions)[number]
      range: (typeof monthlySpendingRangeOptions)[number]
    },
  ) {
    const expenses = await getGroupExpenses(groupId)
    return {
      monthlyCategorySpending: getMonthlyCategorySpending(expenses, options),
      balanceTimeline: getBalanceTimeline(expenses, { range: options.range }),
    }
  },
  async list(
    groupId: string,
    { from, to }: Period,
    pick: (
      expenses: Awaited<ReturnType<typeof getGroupExpenses>>,
    ) => Awaited<ReturnType<typeof getGroupExpenses>>,
  ) {
    const expenses = filterExpensesByDateRange(
      await getGroupExpenses(groupId),
      from,
      to,
    )
    return pick(expenses).map((expense) => ({
      id: expense.id,
      title: expense.title,
      amount: expense.amount,
      expenseDate: expense.expenseDate,
      paidByName: expense.paidBy.map((payer) => payer.name).join(', '),
    }))
  },
}

/** The browser's read: every page through the API, as tRPC delivers it. */
function browserStats(
  groupId: string,
  options: { cookie?: string; onPage?: (page: number) => Promise<void> } = {},
) {
  let pages = 0
  const load = loadGroupStats(async (cursor) => {
    const answer = await query<string>(
      'groups.stats.rows',
      { groupId, cursor },
      { cookie: options.cookie },
    )
    if (answer.status !== 200) throw new Error(answer.body)
    pages++
    await options.onPage?.(pages)
    return answer.data
  })
  return load.then((stats) => ({ stats, pages }))
}

/** A page as it travels. */
function parsePage(text: string) {
  return JSON.parse(text) as {
    v: string
    m: number
    p?: unknown[]
    e: [
      id: string,
      expenseDate: string,
      createdAt: string,
      ...rest: unknown[],
    ][]
  }
}

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const TAGS = ['food', 'Trip 2025', 'été', '🏠 home', 'work', 'Z']

/** A group with every kind of expense the stats treat differently. */
async function seedVariedGroup(count: number) {
  const created = await mutate<{ groupId: string }>('groups.create', {
    groupFormValues: {
      name: 'Everything',
      currency: '€',
      currencyCode: 'EUR',
      participants: ['Ada', 'Bob', 'Cy', 'Dee', 'Émile'].map((name) => ({
        name,
      })),
    },
  })
  const groupId = created.data.groupId
  const people = (await getGroup(groupId))!.participants.map((p) => p.id)
  const next = random(7)
  const int = (max: number) => Math.floor(next() * max)
  const some = <T>(items: T[], min: number) => {
    const picked = items.filter(() => next() < 0.5)
    return picked.length >= min ? picked : items.slice(0, min)
  }

  for (let i = 0; i < count; i++) {
    const splitMode = (
      ['EVENLY', 'EVENLY', 'BY_SHARES', 'BY_PERCENTAGE', 'BY_AMOUNT'] as const
    )[int(5)]
    // Income (a negative amount) is split evenly or by shares only.
    const income = splitMode !== 'BY_AMOUNT' && next() < 0.08
    // Amounts that do not divide: 3 people share 1001, 7 share 100.
    const amount = (income ? -1 : 1) * (1 + int(20000) * (next() < 0.3 ? 7 : 1))
    const forWhom = some(people, 1)
    const paidFor = forWhom.map((participant, index) => {
      if (splitMode === 'BY_SHARES') return { participant, shares: 1 + int(5) }
      if (splitMode === 'BY_PERCENTAGE') {
        const each = Math.floor(10000 / forWhom.length)
        const rest = 10000 - each * forWhom.length
        return { participant, shares: each + (index === 0 ? rest : 0) }
      }
      if (splitMode === 'BY_AMOUNT') {
        const each = Math.floor(amount / forWhom.length)
        const rest = amount - each * forWhom.length
        return { participant, shares: Math.max(1, each + (index ? 0 : rest)) }
      }
      return { participant, shares: 1 }
    })
    // One payer, or several who paid different parts.
    const payers =
      next() < 0.25 ? some(people, 2).slice(0, 3) : [people[int(5)]]
    const part = Math.trunc(amount / payers.length)
    const paidBy = payers.map((participant, index) => ({
      participant,
      amount: index === 0 ? amount - part * (payers.length - 1) : part,
    }))
    // Around the ends of months and years, several a day.
    const expenseDate = new Date(Date.UTC(2024, 0, 28 + int(760)))
    await createExpense(
      {
        expenseDate,
        title: `Expense ${i} "quoted" \\ é 日本`,
        category: [0, 1, 8, 9, 18, 30, 42][int(7)],
        amount,
        paidBy,
        paidFor,
        splitMode,
        saveDefaultSplittingOptions: false,
        isReimbursement: next() < 0.1,
        documents: [],
        recurrenceRule: 'NONE',
        tags: some(TAGS, 0)
          .slice(0, int(4))
          .map((name) => ({ name })),
      } as ExpenseFormValues,
      groupId,
    )
  }
  return { groupId, people }
}

/** Every stats view, computed the old way and the new way. */
async function expectSameStats(groupId: string, stats: GroupStatsData) {
  const all = await getGroupExpenses(groupId)
  const participantIds = [
    undefined,
    ...(await getGroup(groupId))!.participants.map((p) => p.id),
    'nobody',
  ]
  const periods: Period[] = [
    {},
    { from: '2025-01-01' },
    { to: '2024-12-31' },
    // Month ends on both sides.
    { from: '2025-01-31', to: '2025-03-01' },
    { from: '2025-06-30', to: '2025-06-30' },
    { from: '2031-01-01' },
  ]
  for (const period of periods) {
    for (const participantId of participantIds) {
      expect(
        getStatsOverview(stats, { participantId, ...period }),
      ).toStrictEqual(
        await server.overview(groupId, { participantId, ...period }),
      )
    }
    const overview = getStatsOverview(stats, period)
    for (const { categoryId } of [...overview.categories, { categoryId: 5 }]) {
      expect(
        getStatsCategoryExpenses(stats, { categoryId, ...period }),
      ).toStrictEqual(
        await server.list(groupId, period, (expenses) =>
          getExpensesByCategory(expenses, categoryId),
        ),
      )
    }
    for (const { month } of [...overview.months, { month: '1999-01' }]) {
      expect(getStatsMonthExpenses(stats, { month, ...period })).toStrictEqual(
        await server.list(groupId, period, (expenses) =>
          getExpensesByMonth(expenses, month),
        ),
      )
    }
    for (const { tagId } of [...overview.tags, { tagId: 'no-such-tag' }]) {
      expect(getStatsTagExpenses(stats, { tagId, ...period })).toStrictEqual(
        await server.list(groupId, period, (expenses) =>
          getExpensesByTag(expenses, tagId),
        ),
      )
    }
  }
  for (const grouping of monthlySpendingGroupingOptions) {
    for (const range of monthlySpendingRangeOptions) {
      expect(getStatsCharts(stats, { grouping, range })).toStrictEqual(
        await server.charts(groupId, { grouping, range }),
      )
    }
  }
  // And the rows themselves, field by field.
  expect(stats.expenses).toHaveLength(all.length)
  expect(stats.expenses).toStrictEqual(
    all.map((expense) => ({
      id: expense.id,
      expenseDate: expense.expenseDate,
      createdAt: expense.createdAt,
      title: expense.title,
      category: expense.category,
      amount: expense.amount,
      isReimbursement: expense.isReimbursement,
      splitMode: expense.splitMode,
      paidBy: expense.paidBy,
      paidFor: expense.paidFor,
      tags: expense.tags,
    })),
  )
}

describe('stats rows', () => {
  beforeEach(migrate)
  afterEach(() => db.sqlite.close())

  it('gives the browser the figures the API used to compute', async () => {
    const { groupId, people } = await seedVariedGroup(1300)
    // A subscription and a quarterly bill, still running.
    for (const [recurrenceRule, recurrenceInterval] of [
      ['MONTHLY', 1],
      ['MONTHLY', 3],
      ['YEARLY', 1],
    ] as const) {
      await createExpense(
        {
          ...expenseForm({ ada: people[0], bob: people[1] }),
          expenseDate: new Date(),
          title: 'Rent',
          amount: 90001,
          paidBy: [{ participant: people[0], amount: 90001 }],
          recurrenceRule,
          recurrenceInterval,
        } as ExpenseFormValues,
        groupId,
      )
    }
    // Rows no form writes: a category that no longer exists, a split mode
    // from elsewhere, a date with a time, a payer of another group, and
    // expenses created in the same millisecond.
    const other = await createTestGroup('Other')
    const [first, second, third] = db.sqlite
      .prepare('SELECT id FROM expenses WHERE group_id = ? ORDER BY id LIMIT 3')
      .all(groupId) as { id: string }[]
    db.sqlite
      .prepare('UPDATE expenses SET category_id = 999 WHERE id = ?')
      .run(first.id)
    db.sqlite
      .prepare(
        `UPDATE expenses SET expense_date = '2025-03-31T23:30:00.000Z' WHERE id = ?`,
      )
      .run(second.id)
    db.sqlite
      .prepare(
        'UPDATE expense_paid_by SET participant_id = ? WHERE expense_id = ?',
      )
      .run(other.ada, third.id)
    db.sqlite
      .prepare(
        `UPDATE expenses SET created_at = '2025-01-01T00:00:00.000Z',
           expense_date = '2025-02-28T00:00:00.000Z'
         WHERE group_id = ? AND id LIKE '%7'`,
      )
      .run(groupId)

    const { stats, pages } = await browserStats(groupId)
    expect(pages).toBe(Math.floor(1303 / STATS_PAGE_SIZE) + 1)
    expect(
      stats.expenses.filter((e) => e.isReimbursement).length,
    ).toBeGreaterThan(50)
    expect(stats.expenses.filter((e) => e.amount < 0).length).toBeGreaterThan(
      50,
    )
    expect(
      stats.expenses.filter((e) => e.paidBy.length > 1).length,
    ).toBeGreaterThan(100)
    expect(stats.recurring).toHaveLength(3)
    await expectSameStats(groupId, stats)
  }, 120_000)

  it('is empty for a group without expenses, and for a deleted one', async () => {
    const group = await createTestGroup()
    const { stats } = await browserStats(group.groupId)
    expect(stats.expenses).toEqual([])
    expect(stats.participants.map((p) => p.name)).toEqual(['Ada', 'Bob'])
    await expectSameStats(group.groupId, stats)

    await mutate('groups.expenses.create', {
      groupId: group.groupId,
      expenseFormValues: expenseForm(group),
    })
    await mutate('groups.softDelete', { groupId: group.groupId })
    const deleted = await browserStats(group.groupId)
    expect(deleted.stats).toEqual({
      participants: [],
      expenses: [],
      recurring: [],
    })
    expect(getStatsOverview(deleted.stats, {})).toStrictEqual(
      await server.overview(group.groupId, {}),
    )
  })

  it('travels as one short JSON text per page', async () => {
    const group = await createTestGroup()
    const created = await mutate('groups.expenses.create', {
      groupId: group.groupId,
      expenseFormValues: expenseForm(group, {
        amount: 1001,
        paidBy: [{ participant: group.bob, amount: 1001 }],
        tags: [{ name: 'food' }],
      }),
    })
    const { data } = await query<string>('groups.stats.rows', {
      groupId: group.groupId,
    })
    const createdAt = (
      db.sqlite.prepare('SELECT created_at FROM expenses').get() as {
        created_at: string
      }
    ).created_at
    expect(parsePage(data)).toEqual({
      v: '1:1',
      m: 0,
      p: [
        [0, group.ada, 'Ada'],
        [1, group.bob, 'Bob'],
      ],
      t: [[0, expect.any(String), 'food']],
      r: [],
      e: [
        [
          created.data.expenseId,
          '2026-01-01T00:00:00.000Z',
          createdAt,
          'Dinner',
          0,
          1001,
          0,
          0,
          [[1, 1001]],
          [
            [0, 1],
            [1, 1],
          ],
          [0],
        ],
      ],
    })
  })

  describe('pages', () => {
    async function seed(count: number) {
      const group = await createTestGroup()
      for (let i = 0; i < count; i++) {
        await createExpense(
          {
            ...expenseForm(group),
            title: `Expense ${i}`,
            amount: 100 + i,
            paidBy: [{ participant: group.ada, amount: 100 + i }],
            expenseDate: new Date(Date.UTC(2026, 0, 1 + (i % 40))),
          } as ExpenseFormValues,
          group.groupId,
        )
      }
      return group
    }

    it('follow the keyset: no expense twice, none left out', async () => {
      const group = await seed(600)
      const ids: string[] = []
      let cursor: string | undefined
      let pages = 0
      for (;;) {
        const { data } = await query<string>('groups.stats.rows', {
          groupId: group.groupId,
          cursor,
        })
        const page = parsePage(data)
        pages++
        // The header comes once.
        expect('p' in page).toBe(pages === 1)
        for (const row of page.e) ids.push(row[0])
        if (!page.m) break
        expect(page.e).toHaveLength(STATS_PAGE_SIZE)
        const last = page.e.at(-1)!
        cursor = encodeExpenseCursor({
          expenseDate: last[1],
          createdAt: last[2],
          id: last[0],
        })
      }
      expect(pages).toBe(3)
      const sorted = (
        db.sqlite
          .prepare(
            'SELECT id FROM expenses ORDER BY expense_date DESC, created_at DESC, id DESC',
          )
          .all() as { id: string }[]
      ).map((row) => row.id)
      expect(ids).toEqual(sorted)
    })

    it('start again when an expense is added, edited or deleted in between', async () => {
      const group = await seed(600)
      const changes: Record<number, () => Promise<unknown>> = {
        // After page 1: an expense newer than everything read so far.
        1: () =>
          createExpense(
            {
              ...expenseForm(group),
              title: 'Added',
              amount: 7,
              paidBy: [{ participant: group.ada, amount: 7 }],
              expenseDate: new Date(Date.UTC(2027, 0, 1)),
            } as ExpenseFormValues,
            group.groupId,
          ),
        // In the second read, after its page 2: the newest one goes.
        4: async () => {
          const [newest] = await getGroupExpenses(group.groupId, { length: 1 })
          await deleteExpense(group.groupId, newest.id)
        },
      }
      const { stats, pages } = await browserStats(group.groupId, {
        onPage: async (page) => {
          await changes[page]?.()
        },
      })
      // 2 pages, then 3 more, then the 3 of the read that saw no change.
      expect(pages).toBe(8)
      expect(stats.expenses).toHaveLength(600)
      expect(new Set(stats.expenses.map((e) => e.id)).size).toBe(600)
      await expectSameStats(group.groupId, stats)
    })

    it('start again when a tag is deleted in between', async () => {
      const group = await seed(300)
      const tagged = await mutate('groups.expenses.create', {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group, { tags: [{ name: 'food' }] }),
      })
      expect(tagged.status).toBe(200)
      const { data } = await query('groups.tags', { groupId: group.groupId })
      const { stats, pages } = await browserStats(group.groupId, {
        onPage: async (page) => {
          if (page !== 1) return
          await mutate('groups.deleteTag', {
            groupId: group.groupId,
            tagId: data.tags[0].id,
          })
        },
      })
      expect(pages).toBe(4)
      expect(getStatsOverview(stats, {}).tags).toEqual([
        { tagId: null, name: '', total: expect.any(Number) },
      ])
      await expectSameStats(group.groupId, stats)
    })

    it('give up, rather than show wrong totals, when the group never rests', async () => {
      const group = await seed(300)
      let n = 0
      await expect(
        browserStats(group.groupId, {
          onPage: async () => {
            await createExpense(
              {
                ...expenseForm(group),
                title: `Busy ${n++}`,
              } as ExpenseFormValues,
              group.groupId,
            )
          },
        }),
      ).rejects.toThrow('kept changing')
    })
  })

  describe('access', () => {
    it('needs the unlock cookie when the group has a PIN', async () => {
      const group = await createTestGroup()
      await mutate('groups.expenses.create', {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group),
      })
      const cookie = await setPin(group)
      const input = { groupId: group.groupId }

      const locked = await query('groups.stats.rows', input)
      expect(locked.status).toBe(401)
      expect(locked.error?.code).toBe('UNAUTHORIZED')
      expect(locked.body).not.toContain('Dinner')
      // A later page is checked like the first.
      const cursor = encodeExpenseCursor({
        expenseDate: '2030-01-01T00:00:00.000Z',
        createdAt: '2030-01-01T00:00:00.000Z',
        id: 'x',
      })
      const lockedPage = await query('groups.stats.rows', { ...input, cursor })
      expect(lockedPage.status).toBe(401)
      expect(lockedPage.body).not.toContain('Dinner')
      const forged = await query('groups.stats.rows', input, {
        cookie: cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')),
      })
      expect(forged.status).toBe(401)

      const open = await query<string>('groups.stats.rows', input, { cookie })
      expect(open.status).toBe(200)
      expect(parsePage(open.data).e).toHaveLength(1)
      const page = await query<string>(
        'groups.stats.rows',
        { ...input, cursor },
        { cookie },
      )
      expect(parsePage(page.data).e).toHaveLength(1)
    })

    it('refuses an unknown group and a broken cursor', async () => {
      const missing = await query('groups.stats.rows', { groupId: 'nobody' })
      expect(missing.status).toBe(404)
      const group = await createTestGroup()
      const broken = await query('groups.stats.rows', {
        groupId: group.groupId,
        cursor: 'not a cursor',
      })
      expect(broken.status).toBe(400)
    })

    it('never gives the rows of another group', async () => {
      const mine = await createTestGroup('Mine')
      const theirs = await createTestGroup('Theirs')
      await mutate('groups.expenses.create', {
        groupId: theirs.groupId,
        expenseFormValues: expenseForm(theirs, { title: 'Secret' }),
      })
      const { data } = await query<string>('groups.stats.rows', {
        groupId: mine.groupId,
      })
      expect(data).not.toContain('Secret')
      expect(parsePage(data).e).toEqual([])
    })
  })

  it('costs a few D1 queries a page, whatever the size of the group', async () => {
    const group = await createTestGroup()
    for (let i = 0; i < 300; i++) {
      await createExpense(
        expenseForm(group) as ExpenseFormValues,
        group.groupId,
      )
    }
    const first = await countQueries(() =>
      query<string>('groups.stats.rows', { groupId: group.groupId }),
    )
    const page = parsePage(first.value.data)
    expect(page.e).toHaveLength(STATS_PAGE_SIZE)
    const last = page.e.at(-1)!
    const second = await countQueries(() =>
      query<string>('groups.stats.rows', {
        groupId: group.groupId,
        cursor: encodeExpenseCursor({
          expenseDate: last[1],
          createdAt: last[2],
          id: last[0],
        }),
      }),
    )
    expect(parsePage(second.value.data).e).toHaveLength(300 - STATS_PAGE_SIZE)
    // The PIN check, the check for due recurring expenses, the page.
    expect(first.queries).toBe(3)
    expect(second.queries).toBe(2)
  })
})
