/**
 * @jest-environment node
 */
// Guarded writes on a real D1 engine (Miniflare runs workerd, the runtime of
// the live database): the version check, rollback and error text are D1's
// own here, which the node:sqlite helper of the other d1 tests only imitates.
import { d1Database, type SqlDatabase } from '@/lib/db/sql'
import type { D1Database } from '@cloudflare/workers-types'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

let mf: Miniflare
let d1: D1Database
/** Statement count of every batch the repository ran. */
let batches: number[] = []

jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `id${++n}` }
})

jest.mock('./client', () => ({
  getD1: async (): Promise<SqlDatabase> => {
    const db = d1Database(d1)
    return {
      prepare: (query) => db.prepare(query),
      batch: (stmts) => {
        batches.push(stmts.length)
        return db.batch(stmts)
      },
    }
  },
}))

import { createExpense, getGroupBalances, getGroupExpenses } from '@/lib/api'
import { getBalances } from '@/lib/balances'
import { d1Repository } from '@/lib/db/d1'
import {
  ActivityType,
  type Expense,
  type GroupDocument,
  RecurrenceRule,
  SplitMode,
} from '@/lib/kv/types'
import { randomId } from '@/lib/randomId'
import type { ExpenseFormValues } from '@/lib/schemas'

// D1 runs one statement per call, so split the migration files.
function statementsOf(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean)
}

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response(null) } }',
      d1Databases: ['DB'],
    }),
  )
  d1 = (await mf.getD1Database('DB')) as unknown as D1Database
  const dir = join(process.cwd(), 'migrations')
  for (const name of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    await d1.batch(
      statementsOf(readFileSync(join(dir, name), 'utf8')).map((statement) =>
        d1.prepare(statement),
      ),
    )
  }
}, 60_000)

afterAll(async () => {
  await mf.dispose()
})

beforeEach(() => {
  batches = []
})

async function rows<T>(sql: string, ...binds: unknown[]): Promise<T[]> {
  const { results } = await d1
    .prepare(sql)
    .bind(...binds)
    .all<T>()
  return results
}

async function count(sql: string, ...binds: unknown[]): Promise<number> {
  const [row] = await rows<{ n: number }>(sql, ...binds)
  return row.n
}

async function versionOf(groupId: string): Promise<number> {
  const [row] = await rows<{ version: number }>(
    'SELECT version FROM groups WHERE id = ?',
    groupId,
  )
  return row.version
}

function makeGroup(participantCount = 3): GroupDocument {
  const id = randomId()
  return {
    id,
    name: 'Trip',
    information: null,
    currency: '$',
    currencyCode: 'USD',
    createdAt: '2026-01-01T00:00:00.000Z',
    version: 0,
    participants: Array.from({ length: participantCount }, (_, index) => ({
      id: randomId(),
      name: `P${index}`,
      groupId: id,
    })),
    expenses: [],
    activities: [],
  }
}

function makeExpense(
  group: GroupDocument,
  overrides: Partial<Expense> = {},
): Expense {
  const id = randomId()
  const [payer] = group.participants
  return {
    id,
    groupId: group.id,
    expenseDate: '2026-01-02T00:00:00.000Z',
    title: 'Dinner',
    categoryId: 0,
    amount: 900,
    originalAmount: null,
    originalCurrency: null,
    conversionRate: null,
    paidBy: [{ expenseId: id, participantId: payer.id, amount: 900 }],
    isReimbursement: false,
    splitMode: SplitMode.EVENLY,
    createdAt: '2026-01-02T10:00:00.000Z',
    notes: null,
    recurrenceRule: RecurrenceRule.NONE,
    paidFor: group.participants.map((participant) => ({
      expenseId: id,
      participantId: participant.id,
      shares: 1,
    })),
    documents: [],
    recurringExpenseLink: null,
    tags: [],
    ...overrides,
  }
}

function makeActivity(group: GroupDocument, expenseId: string) {
  return {
    id: randomId(),
    groupId: group.id,
    time: '2026-01-02T10:00:00.000Z',
    activityType: ActivityType.CREATE_EXPENSE,
    participantId: null,
    expenseId,
    data: 'Dinner',
  }
}

async function seedGroup(participantCount = 3) {
  const group = makeGroup(participantCount)
  await d1Repository.create(group)
  return group
}

describe('guarded writes on D1', () => {
  it('saves an expense and bumps the version in one batch', async () => {
    const group = await seedGroup()
    const expense = makeExpense(group)
    batches = []

    expect(
      await d1Repository.mutateExpenses(group.id, 0, {
        insertExpenses: [expense],
        insertActivities: [makeActivity(group, expense.id)],
      }),
    ).toBe('ok')

    expect(batches).toHaveLength(1)
    expect(await versionOf(group.id)).toBe(1)
    expect(await d1Repository.getExpense(group.id, expense.id)).toMatchObject({
      id: expense.id,
      amount: 900,
      paidFor: expect.arrayContaining([
        expect.objectContaining({ participantId: group.participants[2].id }),
      ]),
    })
    // The guard table never keeps a row.
    expect(await count('SELECT COUNT(*) AS n FROM version_conflict')).toBe(0)
  })

  it('changes nothing and returns conflict for a stale version', async () => {
    const group = await seedGroup()
    const first = makeExpense(group)
    await d1Repository.mutateExpenses(group.id, 0, { insertExpenses: [first] })
    const before = await rows('SELECT * FROM groups WHERE id = ?', group.id)

    const late = makeExpense(group, { title: 'Late' })
    expect(
      await d1Repository.mutateExpenses(group.id, 0, {
        insertExpenses: [late],
        deleteExpenseIds: [first.id],
        insertActivities: [makeActivity(group, late.id)],
      }),
    ).toBe('conflict')

    expect(await rows('SELECT * FROM groups WHERE id = ?', group.id)).toEqual(
      before,
    )
    expect(
      await rows('SELECT id FROM expenses WHERE group_id = ?', group.id),
    ).toEqual([{ id: first.id }])
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM activities WHERE group_id = ?',
        group.id,
      ),
    ).toBe(0)
  })

  it('returns conflict from save for a stale version, and for a deleted group from mutateExpenses', async () => {
    const group = await seedGroup()
    const previous = structuredClone(group)
    group.name = 'Renamed'
    group.participants.push({ id: randomId(), name: 'New', groupId: group.id })

    expect(await d1Repository.save(group, 5, previous)).toBe('conflict')
    expect(group.version).toBe(0)
    expect(
      await rows('SELECT name, version FROM groups WHERE id = ?', group.id),
    ).toEqual([{ name: 'Trip', version: 0 }])
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM participants WHERE group_id = ?',
        group.id,
      ),
    ).toBe(3)

    expect(await d1Repository.save(group, 0, previous)).toBe('ok')
    expect(group.version).toBe(1)
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM participants WHERE group_id = ?',
        group.id,
      ),
    ).toBe(4)

    await d1
      .prepare('UPDATE groups SET deleted_at = ? WHERE id = ?')
      .bind('2026-02-01T00:00:00.000Z', group.id)
      .run()
    expect(
      await d1Repository.mutateExpenses(group.id, 1, {
        insertExpenses: [makeExpense(group)],
      }),
    ).toBe('conflict')
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM expenses WHERE group_id = ?',
        group.id,
      ),
    ).toBe(0)
  })

  it('rolls back everything when a statement fails midway', async () => {
    const group = await seedGroup()
    const good = makeExpense(group)
    const bad = makeExpense(group)
    // The expense rows and the paid-by rows are written before this fails.
    bad.paidFor.push({ expenseId: bad.id, participantId: 'nobody', shares: 1 })
    batches = []

    await expect(
      d1Repository.mutateExpenses(group.id, 0, {
        insertExpenses: [good, bad],
        insertActivities: [makeActivity(group, good.id)],
      }),
    ).rejects.toThrow(/FOREIGN KEY/)

    expect(batches).toHaveLength(1)
    expect(await versionOf(group.id)).toBe(0)
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM expenses WHERE group_id = ?',
        group.id,
      ),
    ).toBe(0)
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM expense_paid_by WHERE expense_id IN (?, ?)',
        good.id,
        bad.id,
      ),
    ).toBe(0)
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM activities WHERE group_id = ?',
        group.id,
      ),
    ).toBe(0)
    // The same version still works afterwards.
    expect(
      await d1Repository.mutateExpenses(group.id, 0, {
        insertExpenses: [good],
      }),
    ).toBe('ok')
  })

  it('does not report a genuine constraint error as a conflict', async () => {
    const group = await seedGroup()
    const expense = makeExpense(group)
    await d1Repository.mutateExpenses(group.id, 0, {
      insertExpenses: [expense],
    })

    // The id is taken: UNIQUE, with the right version.
    await expect(
      d1Repository.mutateExpenses(group.id, 1, { insertExpenses: [expense] }),
    ).rejects.toThrow(/UNIQUE constraint failed: expenses\.id/)

    // NOT NULL on another table.
    await expect(
      d1Repository.mutateExpenses(group.id, 1, {
        insertExpenses: [
          makeExpense(group, { title: null as unknown as string }),
        ],
      }),
    ).rejects.toThrow(/NOT NULL constraint failed: expenses\.title/)

    // NOT NULL on the groups row itself, raised by the claim statement.
    const previous = structuredClone({ ...group, version: 1 })
    await expect(
      d1Repository.save(
        { ...previous, name: null as unknown as string },
        1,
        previous,
      ),
    ).rejects.toThrow(/NOT NULL constraint failed: groups\.name/)

    expect(await versionOf(group.id)).toBe(1)
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM expenses WHERE group_id = ?',
        group.id,
      ),
    ).toBe(1)
  })

  it('lets exactly one of many writers with the same version win', async () => {
    const group = await seedGroup()
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        d1Repository.mutateExpenses(group.id, 0, {
          insertExpenses: [makeExpense(group)],
        }),
      ),
    )

    expect(results.filter((result) => result === 'ok')).toHaveLength(1)
    expect(results.filter((result) => result === 'conflict')).toHaveLength(11)
    expect(await versionOf(group.id)).toBe(1)
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM expenses WHERE group_id = ?',
        group.id,
      ),
    ).toBe(1)
  })

  it('loses nothing when edits arrive in parallel', async () => {
    const group = await seedGroup()
    const [a, b, c] = group.participants.map((participant) => participant.id)
    // Fewer writers than WRITE_RETRIES: every round one of them wins.
    const amounts = [100, 250, 333, 404, 555, 1001]
    await Promise.all(
      amounts.map((amount, index) =>
        createExpense(
          {
            expenseDate: new Date('2026-01-01'),
            title: `Expense ${index}`,
            category: 0,
            amount,
            splitMode: 'EVENLY',
            saveDefaultSplittingOptions: false,
            isReimbursement: false,
            documents: [],
            recurrenceRule: 'NONE',
            paidBy: [{ participant: [a, b, c][index % 3], amount }],
            paidFor: [
              { participant: a, shares: 1 },
              { participant: b, shares: 1 },
              { participant: c, shares: 1 },
            ],
          } as ExpenseFormValues,
          group.id,
        ),
      ),
    )

    const expenses = await getGroupExpenses(group.id)
    expect(expenses.map((expense) => expense.amount).sort()).toEqual(
      [...amounts].sort(),
    )
    expect(await versionOf(group.id)).toBe(amounts.length)
    // The ledger was rebuilt by the last writer from all six expenses.
    expect(await getGroupBalances(group.id)).toEqual(getBalances(expenses))
    const [paid] = await rows<{ total: number }>(
      'SELECT SUM(paid) AS total FROM participant_balances WHERE group_id = ?',
      group.id,
    )
    expect(paid.total).toBe(amounts.reduce((sum, amount) => sum + amount, 0))
  })

  it('saves an expense with many participants in one batch', async () => {
    const group = await seedGroup(60)
    const expense = makeExpense(group, { amount: 6000 })
    expense.paidBy = [
      {
        expenseId: expense.id,
        participantId: group.participants[0].id,
        amount: 6000,
      },
    ]
    await d1Repository.mutateExpenses(group.id, 0, {
      insertExpenses: [expense],
    })
    batches = []

    // An edit: delete the old child rows, then write all 60 shares again.
    expect(
      await d1Repository.mutateExpenses(group.id, 1, {
        upsertExpenses: [{ ...expense, title: 'Edited' }],
        insertActivities: [makeActivity(group, expense.id)],
      }),
    ).toBe('ok')
    expect(batches).toHaveLength(1)

    const shares = await rows<{ owed: number }>(
      'SELECT owed FROM expense_paid_for WHERE expense_id = ?',
      expense.id,
    )
    expect(shares).toHaveLength(60)
    expect(shares.every((share) => share.owed === 100)).toBe(true)
    const balances = await d1Repository.getBalances(group.id)
    expect(balances).toHaveLength(60)
    expect(balances?.reduce((sum, row) => sum + row.paid - row.owed, 0)).toBe(0)
  })

  it('keeps a write of several hundred statements in one batch', async () => {
    const group = await seedGroup()
    // Tags are one statement each, so this is far over one hundred.
    const expenses = Array.from({ length: 45 }, (_, index) =>
      makeExpense(group, {
        title: `Expense ${index}`,
        tags: [{ name: `tag ${index}` }, { name: `other ${index}` }],
      }),
    )

    expect(
      await d1Repository.mutateExpenses(group.id, 3, {
        insertExpenses: expenses,
      }),
    ).toBe('conflict')
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM expenses WHERE group_id = ?',
        group.id,
      ),
    ).toBe(0)
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM tags WHERE group_id = ?',
        group.id,
      ),
    ).toBe(0)

    batches = []
    expect(
      await d1Repository.mutateExpenses(group.id, 0, {
        insertExpenses: expenses,
      }),
    ).toBe('ok')
    expect(batches).toHaveLength(1)
    expect(batches[0]).toBeGreaterThan(100)
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM expenses WHERE group_id = ?',
        group.id,
      ),
    ).toBe(45)
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM tags WHERE group_id = ?',
        group.id,
      ),
    ).toBe(90)
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM expense_tags WHERE expense_id IN (
           SELECT id FROM expenses WHERE group_id = ?
         )`,
        group.id,
      ),
    ).toBe(90)
  })

  it('publishes a large create only when all of it is stored', async () => {
    const group = makeGroup()
    group.expenses = Array.from({ length: 600 }, (_, index) =>
      makeExpense(group, { title: `Expense ${index}` }),
    )
    await d1Repository.create(group)

    // Several batches, but far fewer than one per expense.
    expect(batches.length).toBeGreaterThan(1)
    expect(batches.length).toBeLessThan(10)
    const stored = await d1Repository.get(group.id)
    expect(stored?.deletedAt ?? null).toBeNull()
    expect(stored?.expenses).toHaveLength(600)
    expect(await getGroupBalances(group.id)).toEqual(
      getBalances(await getGroupExpenses(group.id)),
    )
  })
})

describe('fillBalances on D1', () => {
  async function seedUnfilled() {
    const group = makeGroup()
    // 60 paid-for rows: more than one statement of 33.
    group.expenses = Array.from({ length: 20 }, () => makeExpense(group))
    await d1Repository.create(group)
    const filled = await rows<{ expense_id: string; participant_id: string }>(
      `SELECT expense_id, participant_id FROM expense_paid_for
       WHERE expense_id IN (SELECT id FROM expenses WHERE group_id = ?)`,
      group.id,
    )
    await d1.batch([
      d1
        .prepare(
          `UPDATE expense_paid_for SET owed = NULL WHERE expense_id IN (
             SELECT id FROM expenses WHERE group_id = ?
           )`,
        )
        .bind(group.id),
      d1
        .prepare('DELETE FROM participant_balances WHERE group_id = ?')
        .bind(group.id),
      d1
        .prepare('UPDATE groups SET balances_ready = 0 WHERE id = ?')
        .bind(group.id),
    ])
    const owed = filled.map((row) => ({
      expenseId: row.expense_id,
      participantId: row.participant_id,
      owed: 300,
    }))
    const unfilled = () =>
      count(
        `SELECT COUNT(*) AS n FROM expense_paid_for WHERE owed IS NULL
           AND expense_id IN (SELECT id FROM expenses WHERE group_id = ?)`,
        group.id,
      )
    return { group, owed, unfilled }
  }

  it('writes nothing and returns false for a stale version', async () => {
    const { group, owed, unfilled } = await seedUnfilled()

    expect(await d1Repository.fillBalances(group.id, 7, owed)).toBe(false)
    expect(await d1Repository.fillBalances('missing', 0, owed)).toBe(false)

    expect(await unfilled()).toBe(60)
    expect(await d1Repository.getBalances(group.id)).toBeNull()
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM participant_balances WHERE group_id = ?',
        group.id,
      ),
    ).toBe(0)
  })

  it('fills the ledger in one batch without bumping the version', async () => {
    const { group, owed, unfilled } = await seedUnfilled()
    batches = []

    expect(await d1Repository.fillBalances(group.id, 0, owed)).toBe(true)

    expect(batches).toHaveLength(1)
    expect(await unfilled()).toBe(0)
    expect(await versionOf(group.id)).toBe(0)
    const balances = await d1Repository.getBalances(group.id)
    expect(balances).toHaveLength(3)
    expect(balances?.reduce((sum, row) => sum + row.owed, 0)).toBe(60 * 300)
  })
})

describe('deleteTag on D1', () => {
  async function seedTagged() {
    const group = await seedGroup()
    const expense = makeExpense(group, { tags: [{ name: 'Food' }] })
    await d1Repository.mutateExpenses(group.id, 0, {
      insertExpenses: [expense],
    })
    const [tag] = await d1Repository.listTags(group.id)
    return { group, expense, tag }
  }

  it('returns true and unlinks the tag', async () => {
    const { group, expense, tag } = await seedTagged()
    batches = []

    expect(await d1Repository.deleteTag(group.id, tag.id)).toBe(true)

    expect(batches).toEqual([2])
    expect(await d1Repository.listTags(group.id)).toEqual([])
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM expense_tags WHERE expense_id = ?',
        expense.id,
      ),
    ).toBe(0)
    // Gone now, so a second delete reports nothing removed.
    expect(await d1Repository.deleteTag(group.id, tag.id)).toBe(false)
  })

  it('returns false for an unknown tag, another group and a deleted group', async () => {
    const { group, expense, tag } = await seedTagged()
    const other = await seedGroup()

    expect(await d1Repository.deleteTag(group.id, 'unknown')).toBe(false)
    expect(await d1Repository.deleteTag(other.id, tag.id)).toBe(false)

    await d1
      .prepare('UPDATE groups SET deleted_at = ? WHERE id = ?')
      .bind('2026-02-01T00:00:00.000Z', group.id)
      .run()
    expect(await d1Repository.deleteTag(group.id, tag.id)).toBe(false)

    expect(
      await count(
        'SELECT COUNT(*) AS n FROM expense_tags WHERE expense_id = ? AND tag_id = ?',
        expense.id,
        tag.id,
      ),
    ).toBe(1)
  })
})

describe('listStatsRows on D1', () => {
  it('reads a page as JSON texts, with the header and the mark, in one batch', async () => {
    // An earlier group, so this one's row numbers do not start at 1.
    await seedGroup()
    const group = await seedGroup()
    const [p0, p1, p2] = group.participants
    const first = makeExpense(group, {
      title: 'Quote " and \u00e9',
      tags: [{ name: 'Food' }],
    })
    const second = makeExpense(group, {
      expenseDate: '2026-01-03T00:00:00.000Z',
      amount: -1001,
      splitMode: SplitMode.BY_SHARES,
      isReimbursement: true,
      paidBy: [
        { expenseId: '', participantId: p2.id, amount: -1 },
        { expenseId: '', participantId: p1.id, amount: -1000 },
      ],
      paidFor: [{ expenseId: '', participantId: p1.id, shares: 3 }],
    })
    await d1Repository.mutateExpenses(group.id, 0, {
      insertExpenses: [first, second],
    })
    const [tag] = await d1Repository.listTags(group.id)
    batches = []

    const page = await d1Repository.listStatsRows(group.id, {
      length: 1,
      header: true,
    })

    expect(batches).toEqual([5])
    expect(page?.mark).toBe('1:1')
    expect(page?.header).toEqual({
      participants: [
        [0, p0.id, 'P0'],
        [1, p1.id, 'P1'],
        [2, p2.id, 'P2'],
      ],
      tags: [[0, tag.id, 'Food']],
      recurring: [],
    })
    const sorted = (pairs: [number, number][]) =>
      [...pairs].sort((a, b) => a[0] - b[0])
    const [newest] = page!.expenses.map((text) => JSON.parse(text) as any[])
    expect(page?.expenses).toHaveLength(1)
    expect(newest.slice(0, 8)).toEqual([
      second.id,
      '2026-01-03T00:00:00.000Z',
      second.createdAt,
      'Dinner',
      0,
      -1001,
      1,
      1,
    ])
    expect(sorted(newest[8])).toEqual([
      [1, -1000],
      [2, -1],
    ])
    expect(newest.slice(9)).toEqual([[[1, 3]], []])

    batches = []
    const next = await d1Repository.listStatsRows(group.id, {
      length: 5,
      header: false,
      after: {
        expenseDate: newest[1],
        createdAt: newest[2],
        id: newest[0],
      },
    })
    expect(batches).toEqual([2])
    expect(next?.header).toBeUndefined()
    const [oldest] = next!.expenses.map((text) => JSON.parse(text) as any[])
    expect(next?.expenses).toHaveLength(1)
    expect([oldest[0], oldest[3], oldest[7], oldest[10]]).toEqual([
      first.id,
      first.title,
      0,
      [0],
    ])
    expect(sorted(oldest[9])).toEqual([
      [0, 1],
      [1, 1],
      [2, 1],
    ])
  })

  it('is null for an unknown or deleted group', async () => {
    const group = await seedGroup()
    const options = { length: 10, header: true }
    expect(await d1Repository.listStatsRows('nobody', options)).toBeNull()
    await d1
      .prepare('UPDATE groups SET deleted_at = ? WHERE id = ?')
      .bind('2026-02-01T00:00:00.000Z', group.id)
      .run()
    expect(await d1Repository.listStatsRows(group.id, options)).toBeNull()
  })
})
