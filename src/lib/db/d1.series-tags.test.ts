/**
 * @jest-environment node
 */
// Recurring series (migration 0007 backfill, stop) and expense tags, run on
// the real Turso SQL through node:sqlite.
import type { SqlDatabase, SqlStatement } from '@/lib/db/sql'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// node:sqlite ships with Node 22+; @types/node here predates it.
type DatabaseSync = {
  readonly isTransaction: boolean
  exec(sql: string): void
  prepare(sql: string): {
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
    run(...args: unknown[]): { changes: number | bigint }
  }
  close(): void
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => DatabaseSync
}

let sqlite: DatabaseSync

function sqliteDatabase(): SqlDatabase {
  const statement = (sql: string, args: unknown[] = []): SqlStatement => {
    const values = args.map((value) => (value === undefined ? null : value))
    const prepared = () => sqlite.prepare(sql)
    return {
      sql,
      args: values as SqlStatement['args'],
      bind: (...next) => statement(sql, next),
      first: async <T>() => (prepared().get(...values) as T) ?? null,
      all: async <T>() => ({ results: prepared().all(...values) as T[] }),
      run: async () => ({
        meta: { changes: Number(prepared().run(...values).changes) },
      }),
    }
  }
  const atomically = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (sqlite.isTransaction) return fn()
    sqlite.exec('BEGIN')
    try {
      const result = await fn()
      sqlite.exec('COMMIT')
      return result
    } catch (error) {
      sqlite.exec('ROLLBACK')
      throw error
    }
  }
  const db: SqlDatabase = {
    prepare: (sql) => statement(sql),
    batch: (stmts) =>
      atomically(async () => {
        for (const stmt of stmts) await stmt.run()
        return []
      }),
    transaction: (fn) => atomically(() => fn(db)),
  }
  return db
}

jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `id${++n}` }
})

jest.mock('./client', () => ({
  getD1: async () => sqliteDatabase(),
}))

import {
  createExpense,
  createGroup,
  deleteGroupTag,
  getGroupExpenses,
  getGroupTags,
  getRecurringExpenseSeries,
  getRecurringExpenseSeriesDetail,
  RecurringExpenseNotActiveError,
  stopRecurringExpense,
  updateExpense,
} from '@/lib/api'
import { d1Repository } from '@/lib/db/d1'
import type { ExpenseFormValues } from '@/lib/schemas'

function migrationFiles() {
  const dir = join(process.cwd(), 'migrations')
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(dir, name), 'utf8') }))
}

function migrate(stopBefore?: string) {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON')
  for (const { name, sql } of migrationFiles()) {
    if (stopBefore && name >= stopBefore) break
    sqlite.exec(sql)
  }
}

function runMigration(name: string) {
  const file = migrationFiles().find((f) => f.name === name)
  if (!file) throw new Error(`missing ${name}`)
  sqlite.exec(file.sql)
}

function expenseForm(
  overrides: Partial<ExpenseFormValues> &
    Pick<ExpenseFormValues, 'paidBy' | 'paidFor'>,
): ExpenseFormValues {
  return {
    expenseDate: new Date('2026-01-01'),
    title: 'Expense',
    category: 0,
    amount: 1000,
    splitMode: 'EVENLY',
    saveDefaultSplittingOptions: false,
    isReimbursement: false,
    documents: [],
    recurrenceRule: 'NONE',
    ...overrides,
  } as ExpenseFormValues
}

async function seedGroup() {
  const group = await createGroup({
    name: 'Flat',
    currency: '$',
    currencyCode: 'USD',
    defaultSplitMode: 'EVENLY',
    fixedExpenseDateGroups: false,
    participants: [{ name: 'Ada' }, { name: 'Bob' }],
  })
  const [ada, bob] = group.participants.map((p) => p.id)
  const split = {
    paidBy: [{ participant: ada, amount: 1000 }],
    paidFor: [
      { participant: ada, shares: 1 },
      { participant: bob, shares: 1 },
    ],
  }
  return { groupId: group.id, split }
}

describe('migration 0007 series backfill', () => {
  afterEach(() => sqlite.close())

  it('links each copy to the first occurrence by created_at and title', () => {
    migrate('0007')
    const insert = (id: string, title: string, createdAt: string) =>
      sqlite
        .prepare(
          `INSERT INTO expenses (id, group_id, expense_date, title, amount, created_at, recurrence_rule)
           VALUES (?, 'g', '2026-01-01', ?, 100, ?, 'MONTHLY')`,
        )
        .run(id, title, createdAt)
    const link = (
      id: string,
      expenseId: string,
      nextCreatedAt: string | null,
    ) =>
      sqlite
        .prepare(
          `INSERT INTO recurring_expense_links (id, group_id, current_frame_expense_id, next_expense_created_at, next_expense_date)
           VALUES (?, 'g', ?, ?, '2026-02-01T00:00:00.000Z')`,
        )
        .run(id, expenseId, nextCreatedAt)
    sqlite
      .prepare(
        `INSERT INTO groups (id, name, created_at) VALUES ('g', 'G', '2026-01-01')`,
      )
      .run()
    // Rent: a -> b -> c. Gym was copied in the same millisecond as Rent's b.
    insert('a', 'Rent', 't0')
    insert('b', 'Rent', 't1')
    insert('c', 'Rent', 't2')
    insert('gym1', 'Gym', 't0b')
    insert('gym2', 'Gym', 't1')
    insert('once', 'One-off', 't1')
    sqlite
      .prepare(`UPDATE expenses SET recurrence_rule = 'NONE' WHERE id = 'once'`)
      .run()
    link('la', 'a', 't1')
    link('lb', 'b', 't2')
    link('lc', 'c', null)
    link('lg1', 'gym1', 't1')
    link('lg2', 'gym2', null)

    runMigration('0007_recurring_series_and_tags.sql')

    const rows = sqlite
      .prepare('SELECT id, recurring_series_id FROM expenses ORDER BY id')
      .all() as { id: string; recurring_series_id: string | null }[]
    expect(
      Object.fromEntries(rows.map((row) => [row.id, row.recurring_series_id])),
    ).toEqual({
      a: 'a',
      b: 'a',
      c: 'a',
      gym1: 'gym1',
      gym2: 'gym1',
      once: null,
    })
  })
})

describe('recurring series on the Turso schema', () => {
  beforeEach(() => migrate())
  afterEach(() => sqlite.close())

  it('lists, details and stops a series, keeping its occurrences', async () => {
    const { groupId, split } = await seedGroup()
    const start = new Date()
    start.setUTCMonth(start.getUTCMonth() - 3, 15)
    start.setUTCHours(0, 0, 0, 0)
    const first = await createExpense(
      expenseForm({
        ...split,
        title: 'Rent',
        expenseDate: start,
        recurrenceRule: 'MONTHLY',
        tags: [{ name: 'Home' }],
      }),
      groupId,
    )

    const all = await getGroupExpenses(groupId)
    expect(all.length).toBeGreaterThanOrEqual(3)
    // Copies keep the tags of the occurrence they were made from.
    expect(all.map((e) => e.tags.map((t) => t.name).join())).toEqual(
      all.map(() => 'Home'),
    )

    const series = await getRecurringExpenseSeries(groupId)
    expect(series).toHaveLength(1)
    expect(series[0].seriesId).toBe(first.id)
    expect(series[0].paidByNames).toBe('Ada')

    const detail = await getRecurringExpenseSeriesDetail(groupId, first.id)
    expect(detail.occurrences).toHaveLength(all.length)
    expect(detail.current?.id).toBe(series[0].id)

    await stopRecurringExpense(groupId, series[0].id)
    expect(await getRecurringExpenseSeries(groupId)).toEqual([])
    expect(await getGroupExpenses(groupId)).toHaveLength(all.length)
    const stopped = await getRecurringExpenseSeriesDetail(groupId, first.id)
    expect(stopped.current).toBeNull()
    expect(stopped.occurrences).toHaveLength(all.length)

    await expect(
      stopRecurringExpense(groupId, series[0].id),
    ).rejects.toBeInstanceOf(RecurringExpenseNotActiveError)
  })

  it('keeps the series id when recurrence is turned off and on again', async () => {
    const { groupId, split } = await seedGroup()
    const created = await createExpense(
      expenseForm({ ...split, title: 'Gym', recurrenceRule: 'NONE' }),
      groupId,
    )
    expect(created.recurringSeriesId).toBeNull()

    const nextWeek = new Date(Date.now() + 7 * 86_400_000)
    const on = await updateExpense(
      groupId,
      created.id,
      expenseForm({
        ...split,
        title: 'Gym',
        expenseDate: nextWeek,
        recurrenceRule: 'WEEKLY',
      }),
    )
    expect(on.recurringSeriesId).toBe(created.id)

    const off = await updateExpense(
      groupId,
      created.id,
      expenseForm({ ...split, title: 'Gym', expenseDate: nextWeek }),
    )
    expect(off.recurringSeriesId).toBe(created.id)
  })
})

describe('repeat interval and end date on the Turso schema', () => {
  beforeEach(() => migrate())
  afterEach(() => sqlite.close())

  const monthsAgo = (months: number) => {
    const date = new Date()
    date.setUTCMonth(date.getUTCMonth() - months, 15)
    date.setUTCHours(0, 0, 0, 0)
    return date
  }
  const iso = (date: Date) => date.toISOString().slice(0, 10)
  const dates = async (groupId: string) =>
    (await getGroupExpenses(groupId)).map((e) => iso(e.expenseDate)).sort()

  it('repeats every N months', async () => {
    const { groupId, split } = await seedGroup()
    await createExpense(
      expenseForm({
        ...split,
        expenseDate: monthsAgo(7),
        recurrenceRule: 'MONTHLY',
        recurrenceInterval: 3,
      }),
      groupId,
    )
    expect(await dates(groupId)).toEqual(
      [monthsAgo(7), monthsAgo(4), monthsAgo(1)].map(iso),
    )
    const [series] = await getRecurringExpenseSeries(groupId)
    expect(series.recurrenceInterval).toBe(3)
    expect(series.finished).toBe(false)
  })

  it('stops at the end date, is never due again, and resumes when extended', async () => {
    const { groupId, split } = await seedGroup()
    const values = {
      ...split,
      expenseDate: monthsAgo(5),
      recurrenceRule: 'MONTHLY' as const,
      // The last day itself still counts.
      recurrenceEndDate: iso(monthsAgo(4)),
    }
    await createExpense(expenseForm(values), groupId)
    expect(await dates(groupId)).toEqual([monthsAgo(5), monthsAgo(4)].map(iso))

    const now = new Date().toISOString()
    expect(await d1Repository.hasDueRecurring(groupId, now)).toBe(false)
    expect(await d1Repository.listGroupIdsWithDueRecurring(now)).toEqual([])
    expect(await d1Repository.listActiveRecurring(groupId)).toEqual([])

    const [series] = await getRecurringExpenseSeries(groupId)
    expect(series.finished).toBe(true)

    await updateExpense(
      groupId,
      series.id,
      expenseForm({
        ...values,
        expenseDate: monthsAgo(4),
        recurrenceEndDate: iso(monthsAgo(2)),
      }),
    )
    expect(await dates(groupId)).toEqual(
      [monthsAgo(5), monthsAgo(4), monthsAgo(3), monthsAgo(2)].map(iso),
    )
  })

  it('keeps the day-of-month anchor when only the interval changes', async () => {
    const { groupId, split } = await seedGroup()
    const year = new Date().getUTCFullYear() + 1
    // A series on the 31st whose current occurrence sits on 28 February.
    const created = await createExpense(
      expenseForm({
        ...split,
        expenseDate: new Date(Date.UTC(year, 1, 28)),
        recurrenceRule: 'MONTHLY',
      }),
      groupId,
    )
    sqlite.prepare('UPDATE recurring_expense_links SET anchor_day = 31').run()
    const updated = await updateExpense(
      groupId,
      created.id,
      expenseForm({
        ...split,
        expenseDate: new Date(Date.UTC(year, 1, 28)),
        recurrenceRule: 'MONTHLY',
        recurrenceInterval: 2,
      }),
    )
    expect(updated.recurringExpenseLink?.anchorDay).toBe(31)
    expect(updated.recurringExpenseLink?.nextExpenseDate.slice(5, 10)).toBe(
      '04-30',
    )

    // An older client sends neither field: both stay as stored.
    const again = await updateExpense(
      groupId,
      created.id,
      expenseForm({
        ...split,
        expenseDate: new Date(Date.UTC(year, 1, 28)),
        recurrenceRule: 'MONTHLY',
      }),
    )
    expect(again.recurrenceInterval).toBe(2)
  })
})

describe('expense tags on the Turso schema', () => {
  beforeEach(() => migrate())
  afterEach(() => sqlite.close())

  it('reuses tags by normalized name, filters and searches by them', async () => {
    const { groupId, split } = await seedGroup()
    const dinner = await createExpense(
      expenseForm({
        ...split,
        title: 'Dinner',
        tags: [{ name: 'Food' }, { name: ' food ' }, { name: 'Trip' }],
      }),
      groupId,
    )
    await createExpense(
      expenseForm({ ...split, title: 'Lunch', tags: [{ name: 'FOOD' }] }),
      groupId,
    )
    await createExpense(expenseForm({ ...split, title: 'Taxi' }), groupId)

    const tags = await getGroupTags(groupId)
    expect(tags.map((t) => t.name)).toEqual(['Food', 'Trip'])
    const food = tags.find((t) => t.name === 'Food')!

    const titles = async (options: Parameters<typeof getGroupExpenses>[1]) =>
      (await getGroupExpenses(groupId, { length: 50, ...options }))
        .map((e) => e.title)
        .sort()
    expect(await titles({ tagIds: [food.id] })).toEqual(['Dinner', 'Lunch'])
    expect(await titles({ untagged: true })).toEqual(['Taxi'])
    expect(await titles({ tagIds: [food.id], untagged: true })).toEqual([
      'Dinner',
      'Lunch',
      'Taxi',
    ])
    // A search matches tag names as well as titles and notes.
    expect(await titles({ filter: 'tri' })).toEqual(['Dinner'])
    expect(await titles({ filter: 'foo', tagIds: [food.id] })).toEqual([
      'Dinner',
      'Lunch',
    ])

    const [stored] = await getGroupExpenses(groupId, {
      length: 50,
      filter: 'dinner',
    })
    expect(stored.tags.map((t) => t.name)).toEqual(['Food', 'Trip'])

    // Deleting a tag unlinks it; a stale selection holding its id does not
    // bring it back.
    expect(await deleteGroupTag(groupId, food.id)).toBe(true)
    expect((await getGroupTags(groupId)).map((t) => t.name)).toEqual(['Trip'])
    await updateExpense(
      groupId,
      dinner.id,
      expenseForm({
        ...split,
        title: 'Dinner',
        tags: [{ id: food.id, name: 'Food' }],
      }),
    )
    expect((await getGroupTags(groupId)).map((t) => t.name)).toEqual(['Trip'])
    // The save held only the deleted tag, so Dinner ends up untagged.
    expect(await titles({ untagged: true })).toEqual([
      'Dinner',
      'Lunch',
      'Taxi',
    ])
  })

  it('keeps stored tags when an older client omits the field', async () => {
    const { groupId, split } = await seedGroup()
    const created = await createExpense(
      expenseForm({ ...split, title: 'Bus', tags: [{ name: 'Travel' }] }),
      groupId,
    )
    await updateExpense(
      groupId,
      created.id,
      expenseForm({ ...split, title: 'Bus ride' }),
    )
    const [bus] = await getGroupExpenses(groupId, { length: 10 })
    expect(bus.tags.map((t) => t.name)).toEqual(['Travel'])
  })
})
