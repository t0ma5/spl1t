/**
 * @jest-environment node
 */
// What the free plan is about: the rows D1 says were written. Runs the API on
// a real D1 engine (Miniflare), because only that reports `rows_written`, with
// index entries and cascades. Two promises are checked for every write: it
// costs no more rows than were counted against the day, and a refused one
// costs none.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `rb${String(++n).padStart(19, '0')}` }
})
const mockDb = { current: null as unknown }
jest.mock('../lib/db/client', () => ({
  getD1: async () => mockDb.current,
  setD1Binding: () => undefined,
}))

import {
  DATABASE_LIMIT,
  GROUP_EDIT_LIMIT,
  GROUP_EDITS_PER_DAY,
  HOURLY_LIMIT,
  IMPORT_LIMIT,
  IMPORT_ROWS_PER_DAY,
  importRows,
  MAX_PEOPLE,
  RECURRING_ROWS_PER_DAY,
  SAVE_LIMIT,
  SAVE_ROWS_PER_ADDRESS,
  WRITE_ROWS_PER_DAY,
} from '@/lib/daily-limits'
import { d1Database } from '@/lib/db/sql'
import {
  parsedCsvGroupToImport,
  runGroupImport,
  type ImportApi,
} from '@/lib/import-client'
import { parseSplitwiseCsv } from '@/lib/splitwise-import'
import { mutate, query, trpcRaw } from '@/server/api-test-helper'
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import superjson from 'superjson'

let mf: Miniflare
let d1: D1Database
/** Rows written since the last reset, as D1 counts them for the free plan. */
let written = 0

type Counted = { inner: D1PreparedStatement }

/** The binding, with the rows of every statement added up. */
function counting(binding: D1Database): D1Database {
  const add = <T extends { meta: { rows_written: number } }>(result: T): T => {
    written += result.meta.rows_written
    return result
  }
  const wrap = (inner: D1PreparedStatement) => ({
    inner,
    bind: (...values: unknown[]) => wrap(inner.bind(...values)),
    all: async () => add(await inner.all()),
    run: async () => add(await inner.run()),
    // first() reports no rows, all() does.
    first: async () => add(await inner.all()).results[0] ?? null,
  })
  return {
    prepare: (sql: string) => wrap(binding.prepare(sql)),
    batch: async (statements: unknown[]) =>
      (await binding.batch(statements.map((s) => (s as Counted).inner))).map(
        add,
      ),
  } as unknown as D1Database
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
  mockDb.current = d1Database(counting(d1))
  const dir = join(process.cwd(), 'migrations')
  for (const name of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const statements = readFileSync(join(dir, name), 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .split(';')
      .map((statement) => statement.trim())
      .filter(Boolean)
    await d1.batch(statements.map((statement) => d1.prepare(statement)))
  }
}, 60_000)

afterAll(() => mf.dispose())

let log: jest.SpyInstance
beforeEach(async () => {
  log = jest.spyOn(console, 'error').mockImplementation(() => {})
  await d1.batch([
    d1.prepare('DELETE FROM pin_attempts'),
    d1.prepare('DELETE FROM app_state'),
  ])
})
afterEach(() => log.mockRestore())

const SHARES = ['write_rows', 'import_rows', 'recurring_rows'] as const

/** Rows counted against today, in all shares together. */
async function reserved() {
  const { results } = await d1
    .prepare(
      `SELECT value FROM app_state WHERE key IN (${SHARES.map((key) => `'${key}'`).join()})`,
    )
    .all<{ value: string }>()
  return results.reduce(
    (sum, row) => sum + (JSON.parse(row.value) as { rows: number }).rows,
    0,
  )
}

const fill = (key: (typeof SHARES)[number], rows: number) =>
  d1
    .prepare('INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)')
    .bind(
      key,
      JSON.stringify({ day: new Date().toISOString().slice(0, 10), rows }),
    )
    .run()

/** Rows a call wrote, and the rows it counted against the day. */
async function cost<T>(call: () => Promise<T>) {
  const before = await reserved()
  written = 0
  const value = await call()
  const rows = written
  return { value, rows, counted: (await reserved()) - before }
}

let address = 0
/** Each from an address of its own, so that no hourly limit is in the way. */
const elsewhere = () => ({
  headers: { 'cf-connecting-ip': `198.51.100.${++address % 250}` },
})

const settings = (people: { id?: string; name: string }[], more = {}) => ({
  name: 'Trip',
  information: '',
  currency: '€',
  currencyCode: 'EUR',
  participants: people,
  ...more,
})

async function newGroup(people: number) {
  const created = await mutate<{ groupId: string }>(
    'groups.create',
    {
      groupFormValues: settings(
        Array.from({ length: people }, (_, i) => ({ name: `Person ${i}` })),
      ),
    },
    elsewhere(),
  )
  const { groupId } = created.data
  const { data } = await query('groups.get', { groupId })
  return {
    groupId,
    people: data.group.participants as { id: string; name: string }[],
  }
}
type Group = Awaited<ReturnType<typeof newGroup>>

const expense = ({ people }: Group, more = {}) => ({
  expenseDate: new Date(),
  title: 'Dinner',
  category: 0,
  amount: 1000,
  paidBy: [{ participant: people[0].id, amount: 1000 }],
  paidFor: people.map(({ id }) => ({ participant: id, shares: 1 })),
  splitMode: 'EVENLY',
  saveDefaultSplittingOptions: false,
  isReimbursement: false,
  documents: [],
  recurrenceRule: 'NONE',
  ...more,
})

async function save(group: Group, more = {}) {
  const saved = await mutate<{ expenseId: string }>(
    'groups.expenses.create',
    { groupId: group.groupId, expenseFormValues: expense(group, more) },
    elsewhere(),
  )
  if (saved.error) throw new Error(saved.error.message)
  return saved.data.expenseId
}

const tags = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ name: `tag ${i}` }))

const importApi = (): ImportApi => {
  const call = async <T>(name: string, input: unknown) => {
    const result = await mutate<T>(name, input, elsewhere())
    if (result.error) throw new Error(result.error.message)
    return result.data
  }
  return {
    start: (input) => call('groups.import.start', input),
    chunk: (input) => call('groups.import.chunk', input),
    finish: (input) => call('groups.import.finish', input),
  }
}

describe('a write costs no more rows than it counts', () => {
  it.each([1, 3, MAX_PEOPLE])('in a group of %i', async (size) => {
    const table: Record<string, [rows: number, counted: number]> = {}
    const measure = async <T>(name: string, call: () => Promise<T>) => {
      const { value, rows, counted } = await cost(call)
      table[name] = [rows, counted]
      return value
    }
    const send = async (name: string, input: unknown) => {
      const result = await mutate(name, input, elsewhere())
      if (result.error) throw new Error(`${name}: ${result.error.message}`)
      return result
    }

    await measure('new group', () =>
      send('groups.create', {
        groupFormValues: settings(
          Array.from({ length: size }, (_, i) => ({ name: `Person ${i}` })),
        ),
      }),
    )
    const group = await newGroup(size)
    const { groupId, people } = group
    const everyonePays = {
      amount: 100 * size,
      paidBy: people.map(({ id }) => ({ participant: id, amount: 100 })),
    }

    const plain = await measure('save', () => save(group))
    await measure('save, everyone pays, 10 tags', () =>
      save(group, { ...everyonePays, tags: tags(10) }),
    )
    const update = (expenseId: string, more = {}) =>
      send('groups.expenses.update', {
        groupId,
        expenseId,
        expenseFormValues: expense(group, more),
      })
    await measure('edit the title', () => update(plain, { title: 'Lunch' }))
    await measure('edit everything', () =>
      update(plain, { ...everyonePays, title: 'All', tags: tags(10) }),
    )
    await measure('edit the title, tags stay', async () =>
      update(plain, {
        ...everyonePays,
        title: 'Same',
        tags: (await query('groups.tags', { groupId })).data.tags,
      }),
    )
    await measure('edit everything back', () => update(plain))
    await measure('delete', () =>
      send('groups.expenses.delete', { groupId, expenseId: plain }),
    )
    const rich = await save(group, { ...everyonePays, tags: tags(10) })
    await measure('delete, everyone pays, 10 tags', () =>
      send('groups.expenses.delete', { groupId, expenseId: rich }),
    )
    const rent = await measure('save, repeating', () =>
      save(group, { recurrenceRule: 'MONTHLY' }),
    )
    await measure('stop repeating', () =>
      send('groups.expenses.recurring.stop', { groupId, expenseId: rent }),
    )

    const { data } = await query('groups.tags', { groupId })
    await measure('delete a tag', () =>
      send('groups.deleteTag', { groupId, tagId: data.tags[0].id }),
    )
    await measure('rename everyone', () =>
      send('groups.update', {
        groupId,
        groupFormValues: settings(
          people.map(({ id }, i) => ({ id, name: `Renamed ${i}` })),
          { name: 'Renamed' },
        ),
      }),
    )
    await measure('delete the group', () =>
      send('groups.softDelete', { groupId }),
    )
    await measure('restore the group', () =>
      send('groups.restore', { groupId }),
    )
    await measure('set a PIN', () =>
      send('groups.update', {
        groupId,
        groupFormValues: settings(
          people.map(({ id }, i) => ({ id, name: `Renamed ${i}` })),
          { name: 'Renamed', newPin: '246810' },
        ),
      }),
    )
    if (process.env.SHOW_ROWS) console.table(table)

    for (const [name, [rows, counted]] of Object.entries(table)) {
      expect([name, rows > 0]).toEqual([name, true])
      expect([name, rows, rows <= counted]).toEqual([name, rows, true])
    }
  })

  it('also when a tag is on many expenses', async () => {
    const group = await newGroup(3)
    for (let i = 0; i < 30; i++) await save(group, { tags: tags(1) })
    const { data } = await query('groups.tags', { groupId: group.groupId })
    const { rows, counted } = await cost(() =>
      mutate('groups.deleteTag', {
        groupId: group.groupId,
        tagId: data.tags[0].id,
      }),
    )
    if (process.env.SHOW_ROWS) console.log('tag on 30 expenses', rows, counted)
    expect(rows).toBeLessThanOrEqual(counted)
  })

  it('when a file is imported', async () => {
    const lines = Array.from(
      { length: 120 },
      (_, i) => `2026-01-01,Dinner ${i},General,30.00,EUR,20.00,-10.00,-10.00`,
    )
    const values = parsedCsvGroupToImport(
      parseSplitwiseCsv(
        ['Date,Description,Category,Cost,Currency,Ada,Bob,Cy', ...lines].join(
          '\n',
        ),
      ),
    ).data!
    // Tags of their own on every third expense.
    values.expenses.forEach((expense, i) => {
      if (i % 3 === 0)
        expense.tags = tags(10).map((t) => ({ name: `${t.name} of ${i}` }))
    })
    const { rows, counted } = await cost(() =>
      runGroupImport(values, importApi()),
    )
    if (process.env.SHOW_ROWS)
      console.log('import of 120', rows, counted, importRows(values))
    expect(rows).toBeGreaterThan(120)
    expect(rows).toBeLessThanOrEqual(counted)
  })

  it.each([2, 5, 20])('when a read creates %i copies', async (days) => {
    const group = await newGroup(3)
    await save(group, {
      recurrenceRule: 'DAILY',
      expenseDate: new Date(Date.now() - days * 86_400_000),
    })
    const { rows, counted } = await cost(() =>
      query('groups.expenses.list', { groupId: group.groupId, limit: 5 }),
    )
    if (process.env.SHOW_ROWS) console.log(`${days} copies`, rows, counted)
    expect(rows).toBeGreaterThan(5 * days)
    expect(rows).toBeLessThanOrEqual(counted)
  })
})

describe('a refused write costs no rows', () => {
  const here = { headers: { 'cf-connecting-ip': '203.0.113.9' } }

  /** Every write of the API, with input that would work. */
  async function everyWrite() {
    const group = await newGroup(2)
    const { groupId, people } = group
    const expenseId = await save(group, {
      recurrenceRule: 'MONTHLY',
      tags: tags(1),
    })
    const { data } = await query('groups.tags', { groupId })
    const saves: [string, unknown][] = [
      [
        'groups.expenses.create',
        { groupId, expenseFormValues: expense(group) },
      ],
      [
        'groups.expenses.update',
        { groupId, expenseId, expenseFormValues: expense(group) },
      ],
      ['groups.expenses.delete', { groupId, expenseId }],
      ['groups.expenses.recurring.stop', { groupId, expenseId }],
    ]
    const edits: [string, unknown][] = [
      ['groups.update', { groupId, groupFormValues: settings(people) }],
      ['groups.deleteTag', { groupId, tagId: data.tags[0].id }],
      ['groups.softDelete', { groupId }],
      ['groups.restore', { groupId }],
    ]
    const create: [string, unknown] = [
      'groups.create',
      { groupFormValues: settings([{ name: 'Ada' }]) },
    ]
    return { saves, edits, create }
  }

  async function expectRefused(
    calls: [string, unknown][],
    message: string,
    options = here,
  ) {
    for (const [name, input] of calls) {
      const { value, rows } = await cost(() => mutate(name, input, options))
      expect([name, value.error?.message, rows]).toEqual([name, message, 0])
    }
  }

  const useUp = async (count: number) => {
    await d1.prepare('UPDATE pin_attempts SET fail_count = ?').bind(count).run()
  }

  it('past the limits of the address', async () => {
    const { saves, edits, create } = await everyWrite()
    await mutate(
      'groups.expenses.delete',
      { ...(saves[2][1] as object), expenseId: 'nope' },
      here,
    )
    await useUp(SAVE_ROWS_PER_ADDRESS)
    await expectRefused(saves, SAVE_LIMIT)

    await mutate(...edits[3], here)
    await useUp(GROUP_EDITS_PER_DAY)
    await expectRefused(edits, GROUP_EDIT_LIMIT)

    // The first refused try starts the lock, the ones after it cost nothing.
    for (let i = 0; i < 6; i++) await mutate(...create, here)
    await expectRefused([create], HOURLY_LIMIT)
  })

  it('past the share of the day, whatever the address', async () => {
    const { saves, edits } = await everyWrite()
    await fill('write_rows', WRITE_ROWS_PER_DAY)
    for (const call of [...saves, ...edits])
      await expectRefused([call], DATABASE_LIMIT, elsewhere())
  })

  it('for the parts of an import past its share', async () => {
    const values = parsedCsvGroupToImport(
      parseSplitwiseCsv(
        'Date,Description,Category,Cost,Currency,Ada,Bob\n2026-01-01,Dinner,General,30.00,EUR,15.00,-15.00',
      ),
    ).data!
    const api = importApi()
    let rows = -1
    const running = runGroupImport(values, {
      ...api,
      chunk: async (input) => {
        await fill('import_rows', IMPORT_ROWS_PER_DAY)
        const sent = await cost(() =>
          mutate('groups.import.chunk', input, elsewhere()),
        )
        rows = sent.rows
        throw new Error(sent.value.error?.message)
      },
    })
    await expect(running).rejects.toThrow(IMPORT_LIMIT)
    expect(rows).toBe(0)
  })

  it('for copies past their share', async () => {
    const group = await newGroup(2)
    await save(group, {
      recurrenceRule: 'DAILY',
      expenseDate: new Date(Date.now() - 5 * 86_400_000),
    })
    await query('groups.get', { groupId: group.groupId })
    await fill('recurring_rows', RECURRING_ROWS_PER_DAY)
    const count = async () =>
      (await d1
        .prepare('SELECT COUNT(*) AS n FROM expenses')
        .first<{ n: number }>())!.n
    const before = await count()
    const read = () =>
      query('groups.expenses.list', { groupId: group.groupId, limit: 5 })
    // The first read may note that the group was seen.
    await read()
    expect((await cost(read)).rows).toBe(0)
    expect(await count()).toBe(before)
  })

  it('for PINs tried from a locked address', async () => {
    const { groupId, people } = await newGroup(1)
    await mutate('groups.update', {
      groupId,
      groupFormValues: settings(people, { newPin: '246810' }),
    })
    const guess = () =>
      mutate('groups.verifyPin', { groupId, pin: '000000' }, here)
    for (let i = 0; i < 6; i++) await guess()
    const { value, rows } = await cost(guess)
    expect(value.error?.code).toBe('TOO_MANY_REQUESTS')
    expect(rows).toBe(0)
  })

  it('for a request with too many calls', async () => {
    const { groupId } = await newGroup(1)
    const names = Array(3).fill('groups.softDelete').join()
    const input = superjson.serialize({ groupId })
    const { value, rows } = await cost(() =>
      trpcRaw(`/api/trpc/${names}?batch=1`, {
        method: 'POST',
        body: JSON.stringify({ 0: input, 1: input, 2: input }),
      }),
    )
    expect(value.status).toBe(400)
    expect(rows).toBe(0)
  })
})
