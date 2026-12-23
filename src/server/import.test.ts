/**
 * @jest-environment node
 */
// A chunked import end to end: the browser side (src/lib/import-client.ts)
// against the API on the real D1 SQL.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `im${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)

import {
  IMPORT_LIMIT,
  IMPORT_MAX_ACTIVITIES,
  IMPORT_MAX_EXPENSES,
  IMPORT_ROWS_PER_DAY,
  IMPORT_TOO_LARGE,
} from '@/lib/daily-limits'
import { setRepositoryForTests } from '@/lib/db'
import { d1Repository } from '@/lib/db/d1'
import { appendGroupImportChunk } from '@/lib/group-import'
import {
  IMPORT_CHUNK_MAX_EXPENSES,
  IMPORT_CHUNK_WEIGHT,
  importExpenseWeight,
  type ImportChunkInput,
} from '@/lib/import-chunks'
import {
  parsedCsvGroupToImport,
  planImportChunks,
  runGroupImport,
  type ImportApi,
} from '@/lib/import-client'
import { cleanupExpiredGroups } from '@/lib/jobs/cleanup'
import { groupImportSchema } from '@/lib/schemas'
import { parseSplitwiseCsv } from '@/lib/splitwise-import'
import {
  countQueries,
  createTestGroup,
  db,
  exportJson,
  migrate,
  mutate,
  query,
  type CallOptions,
} from '@/server/api-test-helper'

/** What the tRPC client throws: the server's code and message. */
class ApiError extends Error {
  data: { code: string }
  constructor(code: string, message: string) {
    super(message)
    this.data = { code }
  }
}

async function call<T>(name: string, input: unknown, options: CallOptions) {
  const result = await mutate<T>(name, input, options)
  if (result.error) throw new ApiError(result.error.code, result.error.message)
  return result.data
}

function importApi(options: CallOptions = {}): ImportApi {
  return {
    start: (input) => call('groups.import.start', input, options),
    chunk: (input) => call('groups.import.chunk', input, options),
    finish: (input) => call('groups.import.finish', input, options),
  }
}

/** An export file with `count` expenses, each with a tag and an activity. */
function exportFile(count: number) {
  return {
    name: 'Imported',
    currency: '€',
    currencyCode: 'EUR',
    participants: [
      { id: 'a', name: 'Ada' },
      { id: 'b', name: 'Bob' },
      { id: 'c', name: 'Cy' },
    ],
    expenses: Array.from({ length: count }, (_, i) => ({
      id: `old-${i}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      expenseDate: '2026-01-01T00:00:00.000Z',
      title: `Expense ${i}`,
      category: { id: 0 },
      amount: 300 + i,
      paidBy: [{ participantId: 'abc'[i % 3], amount: 300 + i }],
      paidFor: [
        { participantId: 'a', shares: 1 },
        { participantId: 'b', shares: 1 },
        { participantId: 'c', shares: 1 },
      ],
      isReimbursement: false,
      splitMode: 'EVENLY',
      tags: [`tag-${i % 4}`],
    })),
    activities: Array.from({ length: count }, (_, i) => ({
      time: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      activityType: 'CREATE_EXPENSE',
      participantId: 'a',
      expenseId: `old-${i}`,
      data: `Expense ${i}`,
    })),
  }
}

function rows(table: string, groupId: string) {
  const { n } = db.sqlite
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE group_id = ?`)
    .get(groupId) as { n: number }
  return n
}

/** Start an import by hand; the chunks it would send. */
async function begin(count: number, options: CallOptions = {}) {
  const values = groupImportSchema.parse(exportFile(count))
  const { groupId, participantIds } = await importApi(options).start({
    name: values.name,
    currency: values.currency,
    currencyCode: values.currencyCode,
    participants: values.participants,
  })
  return { groupId, chunks: planImportChunks(values, groupId, participantIds) }
}

describe('chunked import', () => {
  beforeEach(migrate)
  afterEach(() => db.sqlite.close())

  it('imports 300 expenses in small requests', async () => {
    const values = groupImportSchema.parse(exportFile(300))
    const progress: number[] = []
    const perRequest: number[] = []
    const api = importApi()
    const { groupId, groupName } = await runGroupImport(
      values,
      {
        ...api,
        chunk: async (input) => {
          const { value, queries } = await countQueries(() => api.chunk(input))
          perRequest.push(queries)
          return value
        },
      },
      { onProgress: (sent) => progress.push(sent) },
    )
    expect(groupName).toBe('Imported')
    // 300 expenses of weight 7, as many as fit a chunk, then 300 activities
    // in chunks of 100.
    const perChunk = Math.floor(IMPORT_CHUNK_WEIGHT / 7)
    expect(progress.length).toBe(Math.ceil(300 / perChunk) + 3)
    // Per chunk one read, one count of the day's rows and one write,
    // however large the import.
    expect(new Set(perRequest)).toEqual(new Set([3]))

    const exported = (await exportJson(groupId)).group()
    expect(exported.expenses).toHaveLength(300)
    expect(exported.activities).toHaveLength(300)
    expect(exported.expenses[7]).toMatchObject({
      title: 'Expense 7',
      amount: 307,
      tags: ['tag-3'],
    })
    // Participants and expenses got new ids; the links between them hold.
    const ids = new Set(exported.participants.map((p) => p.id))
    expect(ids.has('a')).toBe(false)
    expect(ids.has(exported.expenses[7].paidBy[0].participantId)).toBe(true)
    const expenseIds = new Set(exported.expenses.map((e) => e.id))
    expect(
      exported.activities.every(
        (activity) =>
          expenseIds.has(activity.expenseId ?? '') &&
          ids.has(activity.participantId ?? ''),
      ),
    ).toBe(true)

    // The ledger is built at the end: balances are there and add up to zero.
    const balances = await query('groups.balances.list', { groupId })
    const totals = Object.values(
      balances.data.balances as Record<string, { total: number }>,
    ).map((balance) => balance.total)
    expect(totals).toEqual([-105, 105])
    expect(totals.reduce((sum, total) => sum + total, 0)).toBe(0)
  })

  it('keeps every chunk within the planned size', () => {
    const values = groupImportSchema.parse(exportFile(120))
    const chunks = planImportChunks(values, 'g', ['p1', 'p2', 'p3'])
    expect(chunks.map((chunk) => chunk.index)).toEqual(
      chunks.map((_, index) => index),
    )
    for (const chunk of chunks) {
      const expenses = chunk.expenses ?? []
      expect(expenses.length).toBeLessThanOrEqual(IMPORT_CHUNK_MAX_EXPENSES)
      expect(
        expenses.reduce(
          (sum, expense) => sum + importExpenseWeight(expense),
          0,
        ),
      ).toBeLessThanOrEqual(IMPORT_CHUNK_WEIGHT)
    }
  })

  it('shows nothing of the group until it is finished', async () => {
    const { groupId, chunks } = await begin(30)
    await importApi().chunk(chunks[0])

    expect((await query('groups.get', { groupId })).data.group).toBeNull()
    expect((await query('groups.expenses.list', { groupId })).error?.code).toBe(
      'NOT_FOUND',
    )
    expect((await exportJson(groupId)).status).toBe(404)
    expect(
      (await query('groups.list', { groupIds: [groupId] })).data.groups,
    ).toEqual([])

    for (const chunk of chunks.slice(1)) await importApi().chunk(chunk)
    await importApi().finish({ groupId, chunks: chunks.length })
    expect((await query('groups.get', { groupId })).data.group.name).toBe(
      'Imported',
    )
  })

  it('writes a retried chunk once', async () => {
    const { groupId, chunks } = await begin(40)
    expect(await importApi().chunk(chunks[0])).toEqual({ duplicate: false })
    const written = rows('expenses', groupId)
    // The response was lost and the browser sends the chunk again.
    expect(await importApi().chunk(chunks[0])).toEqual({ duplicate: true })
    expect(rows('expenses', groupId)).toBe(written)

    // Sent twice at the same moment: one of them writes.
    db.yieldBetweenQueries = true
    const both = await Promise.all([
      importApi().chunk(chunks[1]),
      importApi().chunk(chunks[1]),
    ])
    db.yieldBetweenQueries = false
    expect(both.map((result) => result.duplicate).sort()).toEqual([false, true])
    expect(rows('expenses', groupId)).toBe(
      written + (chunks[1].expenses ?? []).length,
    )
  })

  it('retries a lost request and gives up on a refusal', async () => {
    const values = groupImportSchema.parse(exportFile(30))
    const api = importApi()
    let lost = 0
    const { groupId } = await runGroupImport(
      values,
      {
        ...api,
        // The chunk is written, then the answer is lost.
        chunk: async (input) => {
          const answer = await api.chunk(input)
          if (input.index === 1 && lost++ === 0) throw new Error('fetch failed')
          return answer
        },
      },
      { retryDelaysMs: [0, 0] },
    )
    expect(lost).toBe(2)
    expect(rows('expenses', groupId)).toBe(30)

    let attempts = 0
    await expect(
      runGroupImport(
        values,
        {
          ...api,
          chunk: async () => {
            attempts++
            throw new ApiError('BAD_REQUEST', 'no')
          },
        },
        { retryDelaysMs: [0, 0] },
      ),
    ).rejects.toThrow('no')
    expect(attempts).toBe(1)
  })

  it('takes chunks in order, and only for an import that is pending', async () => {
    const { groupId, chunks } = await begin(60)
    await expect(importApi().chunk(chunks[1])).rejects.toMatchObject({
      data: { code: 'CONFLICT' },
    })
    await expect(
      importApi().chunk({ ...chunks[0], groupId: 'nobody' }),
    ).rejects.toMatchObject({ data: { code: 'NOT_FOUND' } })

    // A group that people use is no import: nothing can be added to it.
    const live = await createTestGroup()
    await expect(
      importApi().chunk({ ...chunks[0], groupId: live.groupId }),
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } })
    expect(rows('expenses', live.groupId)).toBe(0)

    // Finishing early leaves it invisible.
    await importApi().chunk(chunks[0])
    await expect(
      importApi().finish({ groupId, chunks: chunks.length }),
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } })
    expect((await query('groups.get', { groupId })).data.group).toBeNull()

    for (const chunk of chunks.slice(1)) await importApi().chunk(chunk)
    const done = await importApi().finish({ groupId, chunks: chunks.length })
    // A retried finish answers the same; a late chunk is refused.
    expect(
      await importApi().finish({ groupId, chunks: chunks.length }),
    ).toEqual(done)
    await expect(
      importApi().chunk({ ...chunks[0], index: chunks.length }),
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } })
  })

  it('checks every chunk as strictly as a whole file', async () => {
    const { groupId, chunks } = await begin(60)
    const first = chunks[0]
    const expense = first.expenses![0]
    const refused = async (chunk: ImportChunkInput) => {
      await expect(importApi().chunk(chunk)).rejects.toMatchObject({
        data: { code: 'BAD_REQUEST' },
      })
    }

    // A participant of another group.
    await refused({
      ...first,
      expenses: [
        { ...expense, paidFor: [{ participantId: 'stranger', shares: 1 }] },
      ],
    })
    // Payers that do not add up to the amount.
    await refused({
      ...first,
      expenses: [
        {
          ...expense,
          paidBy: [{ ...expense.paidBy![0], amount: expense.amount - 1 }],
        },
      ],
    })
    // An id that is not one the browser mints.
    await refused({ ...first, expenses: [{ ...expense, id: 'short' }] })
    // The same id twice in a chunk.
    await refused({ ...first, expenses: [expense, expense] })
    // More expenses than a chunk may hold.
    await refused({
      ...first,
      expenses: Array.from(
        { length: IMPORT_CHUNK_MAX_EXPENSES + 1 },
        () => expense,
      ),
    })
    // An expense id that already exists, here or in any group.
    await importApi().chunk(first)
    await refused({ ...chunks[1], expenses: [expense] })

    expect(rows('expenses', groupId)).toBe(first.expenses!.length)
  })

  it('refuses rows past the size limit of an import', async () => {
    const { groupId, chunks } = await begin(30)
    // As if almost all the allowed expenses had arrived.
    setRepositoryForTests({
      ...d1Repository,
      getImportState: async (...args) => {
        const state = await d1Repository.getImportState(...args)
        return state && { ...state, expenseCount: IMPORT_MAX_EXPENSES - 1 }
      },
    })
    try {
      await expect(
        appendGroupImportChunk({
          groupId,
          index: 0,
          expenses: [],
          activities: [],
          ...(chunks[0] as object),
        } as Parameters<typeof appendGroupImportChunk>[0]),
      ).rejects.toThrow(IMPORT_TOO_LARGE)
    } finally {
      setRepositoryForTests(null)
    }
    expect(rows('expenses', groupId)).toBe(0)
  })

  const importRows = () =>
    JSON.parse(
      (
        db.sqlite
          .prepare("SELECT value FROM app_state WHERE key = 'import_rows'")
          .get() as { value: string }
      ).value,
    ) as { day: string; rows: number }
  const setImportRows = (day: string, rows: number) =>
    db.sqlite
      .prepare(
        `INSERT INTO app_state (key, value) VALUES ('import_rows', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(JSON.stringify({ day, rows }))
  const today = () => new Date().toISOString().slice(0, 10)

  it('has room in a day for one full import of a group of three', async () => {
    const file = exportFile(IMPORT_MAX_EXPENSES)
    for (const expense of file.expenses) expense.tags = []
    const values = groupImportSchema.parse(file)
    const { groupId } = await runGroupImport(values, importApi())
    expect(rows('expenses', groupId)).toBe(IMPORT_MAX_EXPENSES)
    // The newest history, not all of it.
    expect(rows('activities', groupId)).toBe(IMPORT_MAX_ACTIVITIES)
    const oldest = db.sqlite
      .prepare('SELECT MIN(time) AS t FROM activities WHERE group_id = ?')
      .get(groupId) as { t: string }
    expect(oldest.t).toBe(
      file.activities[IMPORT_MAX_EXPENSES - IMPORT_MAX_ACTIVITIES].time,
    )
    expect(importRows().rows).toBeLessThanOrEqual(IMPORT_ROWS_PER_DAY)
    // A second one the same day is refused before it writes a group.
    const groups = () =>
      (
        db.sqlite.prepare('SELECT COUNT(*) AS n FROM groups').get() as {
          n: number
        }
      ).n
    const before = groups()
    await expect(runGroupImport(values, importApi())).rejects.toMatchObject({
      message: IMPORT_LIMIT,
      data: { code: 'TOO_MANY_REQUESTS' },
    })
    expect(groups()).toBe(before)
  }, 60_000)

  it('counts what the chunks write, whatever the start said', async () => {
    const { groupId, chunks } = await begin(30)
    setImportRows(today(), IMPORT_ROWS_PER_DAY - 10)
    await expect(importApi().chunk(chunks[0])).rejects.toMatchObject({
      message: IMPORT_LIMIT,
    })
    expect(rows('expenses', groupId)).toBe(0)
    expect(importRows().rows).toBe(IMPORT_ROWS_PER_DAY - 10)
    // A new day starts at zero.
    setImportRows('2026-01-01', IMPORT_ROWS_PER_DAY)
    await importApi().chunk(chunks[0])
    expect(importRows().day).toBe(today())
    expect(importRows().rows).toBeLessThan(1000)
    // The same chunk again writes nothing and counts nothing.
    const counted = importRows().rows
    await importApi().chunk(chunks[0])
    expect(importRows().rows).toBe(counted)
  })

  it('refuses a file that could never fit into a day', async () => {
    const values = groupImportSchema.parse(exportFile(1))
    await expect(
      importApi().start({
        name: values.name,
        currency: values.currency,
        participants: values.participants,
        rows: IMPORT_ROWS_PER_DAY + 1,
      }),
    ).rejects.toMatchObject({ message: IMPORT_TOO_LARGE })
    expect(
      groupImportSchema.safeParse(exportFile(IMPORT_MAX_EXPENSES + 1)).success,
    ).toBe(false)
  })

  it('limits how many imports one address starts', async () => {
    const options = { headers: { 'cf-connecting-ip': '203.0.113.9' } }
    for (let i = 0; i < 10; i++) await begin(1, options)
    await expect(begin(1, options)).rejects.toMatchObject({
      data: { code: 'TOO_MANY_REQUESTS' },
    })
    // Another address is not affected.
    await begin(1, { headers: { 'cf-connecting-ip': '203.0.113.10' } })
  })

  it('purges an abandoned import, not one that is still running', async () => {
    const { groupId, chunks } = await begin(60)
    await importApi().chunk(chunks[0])
    const minutes = (n: number) => new Date(Date.now() + n * 60 * 1000)

    await cleanupExpiredGroups(minutes(30))
    expect(rows('expenses', groupId)).toBe(chunks[0].expenses!.length)
    await importApi().chunk(chunks[1])

    // Nothing arrived for more than an hour: the browser is gone.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await cleanupExpiredGroups(minutes(90))
    warn.mockRestore()
    expect(result.hardDeleted).toBe(1)
    expect(rows('expenses', groupId)).toBe(0)
    expect(rows('participants', groupId)).toBe(0)
    await expect(importApi().chunk(chunks[2])).rejects.toMatchObject({
      data: { code: 'NOT_FOUND' },
    })
  })

  it('imports a Splitwise CSV parsed in the browser', async () => {
    const parsed = parseSplitwiseCsv(
      [
        'Date,Description,Category,Cost,Currency,Ada,Bob',
        '2026-01-05,Dinner,Food,30.00,EUR,15.00,-15.00',
        '2026-01-06,Taxi,Transport,10.00,EUR,-5.00,5.00',
      ].join('\n'),
    )
    const validated = parsedCsvGroupToImport(parsed)
    expect(validated.success).toBe(true)
    const { groupId } = await runGroupImport(validated.data!, importApi())
    const exported = (await exportJson(groupId)).group()
    expect(
      exported.expenses.map((expense) => [expense.title, expense.amount]),
    ).toEqual([
      ['Dinner', 3000],
      ['Taxi', 1000],
    ])
  })
})
