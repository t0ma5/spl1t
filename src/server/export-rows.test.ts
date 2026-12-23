/**
 * @jest-environment node
 */
// The export as the browser builds it, from small pages of rows, against
// the file the API used to build in one request; and "My groups", which
// reads the balances of many groups at once.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `ex${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)

import { getGroupForExport } from '@/lib/api'
import { buildExpensesCsv, type CsvExportGroup } from '@/lib/export-csv'
import {
  EXPORT_ACTIVITY_PAGE_SIZE,
  EXPORT_PAGE_SIZE,
  loadGroupExport,
} from '@/lib/export-rows'
import {
  parsedCsvGroupToImport,
  runGroupImport,
  type ImportApi,
} from '@/lib/import-client'
import { groupImportSchema } from '@/lib/schemas'
import {
  looksLikeSplitwiseCsv,
  parseSplitwiseCsv,
} from '@/lib/splitwise-import'
import {
  countQueries,
  createTestGroup,
  db,
  expenseForm,
  exportJson,
  migrate,
  mutate,
  query,
  setPin,
} from '@/server/api-test-helper'
import { seedGroups } from '@/server/seed-test-db'

beforeEach(() => migrate())

const importApi: ImportApi = (() => {
  const call = async <T>(name: string, input: unknown) => {
    const result = await mutate<T>(name, input)
    if (result.error) throw new Error(result.error.message)
    return result.data
  }
  return {
    start: (input) => call('groups.import.start', input),
    chunk: (input) => call('groups.import.chunk', input),
    finish: (input) => call('groups.import.finish', input),
  }
})()

/** Balance of every participant, by name. */
async function balancesByName(groupId: string) {
  const { data: group } = await query('groups.get', { groupId })
  const { data } = await query('groups.balances.list', { groupId })
  const balances = data.balances as Record<string, { total: number }>
  return Object.fromEntries(
    (group.group.participants as { id: string; name: string }[])
      .map((p): [string, number] => [p.name, balances[p.id]?.total ?? 0])
      .sort(),
  )
}

/**
 * A group with every kind of expense the export has to carry. `exact`:
 * amounts that split without a remainder. An import gives every expense a
 * new id, and the id decides who gets the odd cent of an uneven split, so
 * only exact splits come back with the very same balances.
 */
async function variedGroup({ exact = false, refund = true } = {}) {
  const group = await createTestGroup()
  const forms = [
    expenseForm(group, {
      title: 'Dinner, with "quotes"',
      amount: exact ? 1002 : 1001,
    }),
    expenseForm(group, {
      title: 'By shares',
      amount: 999,
      paidBy: [{ participant: group.bob, amount: 999 }],
      paidFor: [
        { participant: group.ada, shares: 1 },
        { participant: group.bob, shares: 2 },
      ],
      splitMode: 'BY_SHARES',
      expenseDate: new Date('2026-01-03'),
      notes: 'Line one\nLine two',
      tags: [{ name: 'food' }, { name: 'trip' }],
    }),
    expenseForm(group, {
      title: 'By amount',
      amount: 700,
      paidFor: [
        { participant: group.ada, shares: 150 },
        { participant: group.bob, shares: 550 },
      ],
      splitMode: 'BY_AMOUNT',
      expenseDate: new Date('2026-01-02'),
    }),
    ...(refund
      ? [
          expenseForm(group, {
            title: 'Refund',
            amount: 250,
            paidBy: [{ participant: group.bob, amount: 250 }],
            paidFor: [{ participant: group.ada, shares: 1 }],
            isReimbursement: true,
            expenseDate: new Date('2026-01-04'),
          }),
        ]
      : []),
    expenseForm(group, {
      title: 'Abroad',
      amount: 1234,
      originalAmount: 1500,
      originalCurrency: 'USD',
      conversionRate: 0.8226666666666667,
      expenseDate: new Date('2026-01-05'),
    }),
    // The same day and split as the first: only the order tells them apart.
    ...Array.from({ length: 7 }, (_, i) =>
      expenseForm(group, {
        title: `Same day ${i}`,
        amount: exact ? 102 + 2 * i : 101 + i,
      }),
    ),
  ]
  for (const form of forms) {
    // Whoever pays, pays the whole amount.
    const paidBy = (form.paidBy as { participant: string }[]).map((payer) => ({
      ...payer,
      amount: form.amount,
    }))
    const expenseFormValues = { ...form, paidBy }
    const created = await mutate('groups.expenses.create', {
      groupId: group.groupId,
      expenseFormValues,
    })
    expect([created.error?.message, created.status]).toEqual([undefined, 200])
  }
  return group
}

describe('the export, built from pages', () => {
  it('is the file the API built in one request, byte for byte', async () => {
    const group = await variedGroup()
    const whole = JSON.stringify(await getGroupForExport(group.groupId))
    const paged = await exportJson(group.groupId)
    expect(paged.status).toBe(200)
    expect(paged.body).toBe(whole)
    // One page of expenses, one of activities.
    expect(paged.requests).toBe(2)
  })

  it('reads a large group in pages, each a few queries', async () => {
    seedGroups(db.sqlite, [
      {
        id: 'big',
        people: 5,
        expenses: EXPORT_PAGE_SIZE * 2 + 203,
        activities: EXPORT_ACTIVITY_PAGE_SIZE * 2 + 17,
        documentEvery: 7,
        recurring: 2,
      },
    ])
    const whole = JSON.stringify(await getGroupForExport('big'))
    const { value: paged, queries } = await countQueries(() =>
      exportJson('big'),
    )
    expect(paged.requests).toBe(3 + 3)
    expect(paged.body).toBe(whole)
    expect(queries / paged.requests).toBeLessThanOrEqual(3)
    expect(
      (JSON.parse(paged.body) as { expenses: unknown[] }).expenses,
    ).toHaveLength(EXPORT_PAGE_SIZE * 2 + 205)
  })

  it('starts over when the group changes between two pages', async () => {
    seedGroups(db.sqlite, [
      { id: 'big', expenses: EXPORT_PAGE_SIZE + 50, activities: 10 },
    ])
    let calls = 0
    const exported = await loadGroupExport(async (part, cursor) => {
      calls += 1
      // After the first page, once: someone renames an expense.
      if (calls === 2) {
        db.sqlite.exec(
          "UPDATE expenses SET title = 'Renamed' WHERE id = 'big-e000000'; UPDATE groups SET version = version + 1 WHERE id = 'big'",
        )
      }
      const page = await query<string>('groups.export.rows', {
        groupId: 'big',
        part,
        cursor,
      })
      return page.data
    })
    // Two pages thrown away, then the whole read again.
    expect(calls).toBe(2 + 3)
    expect(JSON.stringify(exported)).toBe(
      JSON.stringify(await getGroupForExport('big')),
    )
    expect(
      exported.expenses.filter((expense) => expense.title === 'Renamed'),
    ).toHaveLength(1)
  })

  it('needs the PIN for every page', async () => {
    const group = await variedGroup()
    const cookie = await setPin(group)
    for (const part of ['expenses', 'activities']) {
      const input = { groupId: group.groupId, part }
      expect((await query('groups.export.rows', input)).status).toBe(401)
      expect(
        (await query('groups.export.rows', input, { cookie })).status,
      ).toBe(200)
    }
    expect(
      (
        await query('groups.export.rows', {
          groupId: group.groupId,
          part: 'expenses',
          cursor: 'not a cursor',
        })
      ).status,
    ).not.toBe(200)
  })

  it('imports again as JSON, with the same balances', async () => {
    const group = await variedGroup({ exact: true })
    const { body } = await exportJson(group.groupId)
    const { groupId } = await runGroupImport(
      groupImportSchema.parse(JSON.parse(body)),
      importApi,
    )
    expect(await balancesByName(groupId)).toEqual(
      await balancesByName(group.groupId),
    )
    // And exports again to the same file, but for the ids and the times.
    const strip = (text: string) => {
      const file = JSON.parse(text) as {
        participants: { name: string }[]
        expenses: Record<string, unknown>[]
      }
      return {
        participants: file.participants.map((p) => p.name),
        expenses: file.expenses.map((expense) => ({
          title: expense.title,
          amount: expense.amount,
          expenseDate: expense.expenseDate,
          splitMode: expense.splitMode,
          isReimbursement: expense.isReimbursement,
          conversionRate: expense.conversionRate,
          notes: expense.notes,
          tags: expense.tags,
        })),
      }
    }
    expect(strip((await exportJson(groupId)).body)).toEqual(strip(body))
  })

  it('imports again as CSV, with the same balances', async () => {
    // Without a refund. The CSV is the file it always was: a refund has a
    // cost of 0.00, which the CSV import takes for a missing amount.
    const group = await variedGroup({ exact: true, refund: false })
    const { body } = await exportJson(group.groupId)
    const csv = buildExpensesCsv(JSON.parse(body) as CsvExportGroup)
    expect(looksLikeSplitwiseCsv(csv.replace(/^\uFEFF/, ''))).toBe(true)
    const parsed = parsedCsvGroupToImport(parseSplitwiseCsv(csv))
    expect(parsed.success).toBe(true)
    const { groupId } = await runGroupImport(parsed.data!, importApi)
    expect(await balancesByName(groupId)).toEqual(
      await balancesByName(group.groupId),
    )
  })
})

describe('the balances of "My groups"', () => {
  const forUser = async (
    groups: { groupId: string; participantId: string }[],
    cookie?: string,
  ) => {
    const answer = await query<{ balances: string }>(
      'groups.balances.forUser',
      { groups },
      { cookie },
    )
    return {
      status: answer.status,
      // The rows travel as JSON text.
      data: {
        balances: (answer.data ? JSON.parse(answer.data.balances) : []) as {
          groupId: string
          participantName: string
          amount: number
        }[],
      },
    }
  }

  it('are read with one query, for one group or a hundred', async () => {
    seedGroups(
      db.sqlite,
      Array.from({ length: 100 }, (_, i) => ({
        id: `g${String(i).padStart(3, '0')}`,
        expenses: 3 + (i % 4),
      })),
    )
    const pairs = Array.from({ length: 100 }, (_, i) => {
      const id = `g${String(i).padStart(3, '0')}`
      return { groupId: id, participantId: `${id}-p00${i % 3}` }
    })
    const one = await countQueries(() => forUser(pairs.slice(0, 1)))
    const all = await countQueries(() => forUser(pairs))
    expect(one.value.status).toBe(200)
    expect(all.value.data.balances).toHaveLength(100)
    // The read, and one write for when the groups were last seen.
    expect(one.queries).toBe(2)
    expect(all.queries).toBe(2)
    // Seen a moment ago: the write is left out.
    expect((await countQueries(() => forUser(pairs))).queries).toBe(1)

    // The same numbers as the balance page of each group.
    for (const index of [0, 37, 99]) {
      const { groupId, participantId } = pairs[index]
      const { data } = await query('groups.balances.list', { groupId })
      expect(all.value.data.balances[index]).toMatchObject({
        groupId,
        participantName: `Person ${index % 3}`,
        amount: (data.balances as Record<string, { total: number }>)[
          participantId
        ].total,
      })
    }
  })

  it('leave out groups that are locked, deleted or unknown', async () => {
    const open = await createTestGroup('Open')
    const locked = await createTestGroup('Locked')
    const other = await createTestGroup('Other')
    const deleted = await createTestGroup('Deleted')
    for (const group of [open, locked, other, deleted])
      await mutate('groups.expenses.create', {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group),
      })
    const cookie = await setPin(locked)
    const otherCookie = await setPin(other)
    await mutate('groups.softDelete', { groupId: deleted.groupId })
    const pairs = [
      ...[open, locked, other, deleted].map((group) => ({
        groupId: group.groupId,
        participantId: group.ada,
      })),
      { groupId: 'nobody', participantId: 'x' },
      // Not a participant of that group.
      { groupId: open.groupId, participantId: other.ada },
    ]
    const names = async (cookieHeader?: string) =>
      (await forUser(pairs, cookieHeader)).data.balances.map(
        (balance) => balance.groupId,
      )
    expect(await names()).toEqual([open.groupId])
    expect(await names(cookie)).toEqual([open.groupId, locked.groupId])
    expect(await names(`${cookie}; ${otherCookie}`)).toEqual([
      open.groupId,
      locked.groupId,
      other.groupId,
    ])
    const { data } = await forUser(pairs, cookie)
    expect(data.balances[0].amount).toBe(500)
    expect(JSON.stringify(data)).not.toContain('Other')
  })

  it('fill a ledger that is missing for a few groups, never for all', async () => {
    seedGroups(
      db.sqlite,
      Array.from({ length: 10 }, (_, i) => ({ id: `g${i}`, expenses: 4 })),
    )
    const ledger = () =>
      db.sqlite
        .prepare(
          'SELECT group_id, participant_id, paid FROM participant_balances ORDER BY 1, 2',
        )
        .all()
    const before = ledger()
    // As a database restored by an older script: nothing filled.
    db.sqlite.exec(
      'UPDATE groups SET balances_ready = 0; DELETE FROM participant_balances; UPDATE expense_paid_for SET owed = NULL',
    )
    const pairs = Array.from({ length: 10 }, (_, i) => ({
      groupId: `g${i}`,
      participantId: `g${i}-p000`,
    }))
    const first = await countQueries(() => forUser(pairs))
    expect(first.value.data.balances).toHaveLength(3)
    expect(first.queries).toBeLessThan(30)
    // Each call fills three more.
    for (let call = 0; call < 3; call++) await forUser(pairs)
    const filled = await countQueries(() => forUser(pairs))
    expect(filled.value.data.balances).toHaveLength(10)
    expect(filled.queries).toBe(1)
    expect(
      db.sqlite
        .prepare('SELECT COUNT(*) AS n FROM groups WHERE balances_ready = 1')
        .get(),
    ).toEqual({ n: 10 })
    expect(ledger()).toEqual(before)
  })

  it('refuse more than 100 groups', async () => {
    const pairs = Array.from({ length: 101 }, (_, i) => ({
      groupId: `g${i}`,
      participantId: 'p',
    }))
    expect((await forUser(pairs)).status).toBe(400)
  })
})
