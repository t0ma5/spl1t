/**
 * @jest-environment node
 */
// The day D1 takes no more writes: reading goes on, and a write says why.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `dl${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)

import {
  createExpenseRows,
  DATABASE_LIMIT,
  GROUP_EDIT_LIMIT,
  GROUP_EDITS_PER_DAY,
  HOURLY_LIMIT,
  isDatabaseLimitError,
  MAX_PEOPLE,
  nextDailyReset,
  RECURRING_ROWS_PER_DAY,
  SAVE_LIMIT,
  SAVE_ROWS_PER_ADDRESS,
  updateExpenseRows,
  WRITE_ROWS_PER_DAY,
} from '@/lib/daily-limits'
import { classifyError } from '@/lib/offline-queue'
import {
  createTestGroup,
  db,
  migrate,
  mutate,
  query,
} from '@/server/api-test-helper'
import { seedGroups } from '@/server/seed-test-db'

let log: jest.SpyInstance
beforeEach(() => {
  migrate()
  log = jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => log.mockRestore())

describe('when D1 has used up the rows of the day', () => {
  it('says so instead of an unknown error', async () => {
    db.refuseWrites = true
    const created = await mutate('groups.create', {
      groupFormValues: {
        name: 'Trip',
        information: '',
        currency: '€',
        currencyCode: 'EUR',
        participants: [{ name: 'Ada' }, { name: 'Bob' }],
      },
    })
    expect(created.status).toBe(503)
    expect(created.error).toEqual({
      code: 'SERVICE_UNAVAILABLE',
      message: DATABASE_LIMIT,
    })
  })

  it('still opens a group that has a recurring expense due', async () => {
    const since = new Date()
    since.setUTCMonth(since.getUTCMonth() - 2, 1)
    seedGroups(db.sqlite, [
      {
        id: 'rent',
        expenses: 1,
        recurring: 1,
        recurringSince: since.toISOString(),
      },
    ])
    db.refuseWrites = true
    for (const name of ['groups.get', 'groups.balances.list']) {
      const read = await query(name, { groupId: 'rent' })
      expect([name, read.status]).toEqual([name, 200])
    }
    const list = await query<{ expenses: unknown[] }>('groups.expenses.list', {
      groupId: 'rent',
      limit: 20,
    })
    expect(list.status).toBe(200)
    expect(list.data.expenses).toHaveLength(2)
    // Nothing is lost: the next read that can write creates them.
    db.refuseWrites = false
    const later = await query<{ expenses: unknown[] }>('groups.expenses.list', {
      groupId: 'rent',
      limit: 20,
    })
    expect(later.data.expenses.length).toBeGreaterThan(2)
  })

  it('leaves other errors alone', async () => {
    const group = await createTestGroup()
    expect(group).toBeTruthy()
    expect(isDatabaseLimitError(new Error('D1_ERROR: no such table'))).toBe(
      false,
    )
    const cause = new Error(
      "D1_ERROR: Your account has exceeded D1's free tier daily row write limit.",
    )
    expect(isDatabaseLimitError(new Error('failed', { cause }))).toBe(true)
  })
})

describe('the limits of one address', () => {
  const from = (ip: string) => ({ headers: { 'cf-connecting-ip': ip } })
  const used = () =>
    db.sqlite
      .prepare(
        "SELECT fail_count AS n, window_start AS day FROM pin_attempts WHERE group_id = 'rate-limit-save-rows'",
      )
      .get() as { n: number; day: number }

  it('stops saves, edits and deletes for the rest of the day', async () => {
    seedGroups(db.sqlite, [{ id: 'g', expenses: 3 }])
    const remove = (n: number, ip: string) =>
      mutate(
        'groups.expenses.delete',
        { groupId: 'g', expenseId: `g-e00000${n}` },
        from(ip),
      )
    expect((await remove(0, '203.0.113.9')).status).toBe(200)
    // Counted in rows: a delete in a small group is some 30.
    expect(used().n).toBeGreaterThan(20)
    expect(used().n).toBeLessThan(60)
    db.sqlite.exec(
      `UPDATE pin_attempts SET fail_count = ${SAVE_ROWS_PER_ADDRESS}`,
    )
    const refused = await remove(1, '203.0.113.9')
    expect(refused.error).toEqual({
      code: 'TOO_MANY_REQUESTS',
      message: SAVE_LIMIT,
    })
    // A refused save writes nothing, not even a higher count.
    expect(used().n).toBe(SAVE_ROWS_PER_ADDRESS)
    // Reading goes on, and so does another address.
    const read = await query(
      'groups.expenses.list',
      { groupId: 'g', limit: 5 },
      from('203.0.113.9'),
    )
    expect(read.status).toBe(200)
    expect((await remove(1, '203.0.113.10')).status).toBe(200)
    // The next UTC day starts at zero.
    db.sqlite.exec(
      `UPDATE pin_attempts SET window_start = window_start - 86400000, fail_count = ${SAVE_ROWS_PER_ADDRESS}`,
    )
    expect((await remove(2, '203.0.113.9')).status).toBe(200)
  })

  it('stops edits of groups for the rest of the day, not saves', async () => {
    seedGroups(db.sqlite, [{ id: 'g', expenses: 3 }])
    const at = from('203.0.113.9')
    const g = { groupId: 'g' }
    expect((await mutate('groups.softDelete', g, at)).status).toBe(200)
    expect((await mutate('groups.restore', g, at)).status).toBe(200)
    const count = () =>
      (
        db.sqlite
          .prepare(
            "SELECT fail_count AS n FROM pin_attempts WHERE group_id = 'rate-limit-edit-group'",
          )
          .get() as { n: number }
      ).n
    expect(count()).toBe(2)
    db.sqlite.exec(
      `UPDATE pin_attempts SET fail_count = ${GROUP_EDITS_PER_DAY}`,
    )
    const refused = {
      code: 'TOO_MANY_REQUESTS',
      message: GROUP_EDIT_LIMIT,
    }
    const groupFormValues = {
      name: 'Renamed',
      information: '',
      currency: '€',
      currencyCode: 'EUR',
      participants: [{ name: 'Ada' }, { name: 'Bob' }],
    }
    for (const [name, input] of [
      ['groups.update', { ...g, groupFormValues }],
      ['groups.softDelete', g],
      ['groups.restore', g],
      ['groups.deleteTag', { ...g, tagId: 'g-t0' }],
    ] as const) {
      const result = await mutate(name, input, at)
      expect([name, result.error]).toEqual([name, refused])
    }
    expect(count()).toBe(GROUP_EDITS_PER_DAY)
    // Expenses have a count of their own.
    const saved = await mutate(
      'groups.expenses.delete',
      { ...g, expenseId: 'g-e000000' },
      at,
    )
    expect(saved.status).toBe(200)
  })

  it('stops new groups after five in an hour', async () => {
    const create = (ip: string) =>
      mutate(
        'groups.create',
        {
          groupFormValues: {
            name: 'Trip',
            information: '',
            currency: '€',
            currencyCode: 'EUR',
            participants: [{ name: 'Ada' }, { name: 'Bob' }],
          },
        },
        from(ip),
      )
    for (let i = 0; i < 5; i++)
      expect((await create('203.0.113.9')).status).toBe(200)
    expect((await create('203.0.113.9')).error).toEqual({
      code: 'TOO_MANY_REQUESTS',
      message: HOURLY_LIMIT,
    })
    expect((await create('203.0.113.10')).status).toBe(200)
  })
})

describe('the rows all addresses write together', () => {
  const today = () => new Date().toISOString().slice(0, 10)
  const share = (key: string): number => {
    const row = db.sqlite
      .prepare('SELECT value FROM app_state WHERE key = ?')
      .get(key) as { value: string }
    return (JSON.parse(row.value) as { rows: number }).rows
  }
  const fill = (key: string, rows: number) =>
    db.sqlite
      .prepare('INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)')
      .run(key, JSON.stringify({ day: today(), rows }))
  /** Every row of the tables a refused request could touch. */
  const written = () =>
    ['pin_attempts', 'app_state', 'groups', 'expenses', 'activities'].map(
      (table) => db.sqlite.prepare(`SELECT * FROM ${table}`).all(),
    )
  const remove = (n: number) =>
    mutate('groups.expenses.delete', {
      groupId: 'g',
      expenseId: `g-e00000${n}`,
    })

  it('stops saves and new groups when the share is used up', async () => {
    seedGroups(db.sqlite, [{ id: 'g', expenses: 3 }])
    expect((await remove(0)).status).toBe(200)
    expect(share('write_rows')).toBeGreaterThan(20)
    fill('write_rows', WRITE_ROWS_PER_DAY)
    const before = written()
    expect((await remove(1)).error).toEqual({
      code: 'SERVICE_UNAVAILABLE',
      message: DATABASE_LIMIT,
    })
    expect(written()).toEqual(before)
    const created = await mutate('groups.create', {
      groupFormValues: {
        name: 'Trip',
        information: '',
        currency: '€',
        currencyCode: 'EUR',
        participants: [{ name: 'Ada' }],
      },
    })
    expect(created.error?.message).toBe(DATABASE_LIMIT)
    // Yesterday's count does not matter.
    db.sqlite
      .prepare("UPDATE app_state SET value = ? WHERE key = 'write_rows'")
      .run(JSON.stringify({ day: '2026-01-01', rows: WRITE_ROWS_PER_DAY }))
    expect((await remove(1)).status).toBe(200)
  })

  it('creates occurrences on a read only while their share lasts', async () => {
    const since = new Date(Date.now() - 60 * 86400000)
    seedGroups(db.sqlite, [
      {
        id: 'rent',
        expenses: 1,
        recurring: 1,
        recurringSince: since.toISOString(),
      },
    ])
    const count = () =>
      (
        db.sqlite.prepare('SELECT COUNT(*) AS n FROM expenses').get() as {
          n: number
        }
      ).n
    const read = () =>
      query('groups.expenses.list', { groupId: 'rent', limit: 5 })
    fill('recurring_rows', RECURRING_ROWS_PER_DAY)
    const start = count()
    expect((await read()).status).toBe(200)
    expect(count()).toBe(start)
    fill('recurring_rows', 0)
    await read()
    expect(count()).toBeGreaterThan(start)
    expect(share('recurring_rows')).toBeGreaterThan(0)
  })

  it('writes nothing for a PIN try on a group without one', async () => {
    seedGroups(db.sqlite, [{ id: 'g', expenses: 1 }])
    const before = written()
    for (const groupId of ['nope', 'g'])
      await mutate('groups.verifyPin', { groupId, pin: '123456' })
    expect(written()).toEqual(before)
  })

  it('writes nothing for a refused new group', async () => {
    const create = () =>
      mutate('groups.create', {
        groupFormValues: {
          name: 'Trip',
          information: '',
          currency: '€',
          currencyCode: 'EUR',
          participants: [{ name: 'Ada' }],
        },
      })
    for (let i = 0; i < 5; i++) await create()
    const before = written()
    expect((await create()).error?.message).toBe(HOURLY_LIMIT)
    expect(written()).toEqual(before)
  })
})

it('takes some fifty saves from one address in a day', () => {
  const people = Array(3).fill({})
  const save = createExpenseRows({ paidFor: people })
  const edit = updateExpenseRows({ paidFor: people }, 3)
  expect(Math.floor(SAVE_ROWS_PER_ADDRESS / save)).toBeGreaterThanOrEqual(50)
  expect(Math.floor(SAVE_ROWS_PER_ADDRESS / save)).toBeLessThan(65)
  expect(Math.floor(SAVE_ROWS_PER_ADDRESS / edit)).toBeGreaterThanOrEqual(45)
})

it('refuses a group of more than ten people', async () => {
  const create = (people: number) =>
    mutate('groups.create', {
      groupFormValues: {
        name: 'Trip',
        information: '',
        currency: '€',
        currencyCode: 'EUR',
        participants: Array.from({ length: people }, (_, i) => ({
          name: `Person ${i}`,
        })),
      },
    })
  expect((await create(MAX_PEOPLE + 1)).status).toBe(400)
  expect((await create(MAX_PEOPLE)).status).toBe(200)
})

it('refuses the API on a pages.dev address', async () => {
  const { handleApi } = await import('@/server/handler')
  let called = false
  const response = await handleApi(
    {
      request: new Request('https://abc.spl1t.pages.dev/api/trpc/x'),
      env: {},
      params: {},
      waitUntil: () => undefined,
    },
    async () => {
      called = true
      return new Response()
    },
  )
  expect(response.status).toBe(403)
  expect(called).toBe(false)
})

it('refuses a request with more calls than the browser sends', async () => {
  const { handleTrpc } = await import('@/server/trpc')
  const names = Array(3).fill('categories.list').join(',')
  const response = await handleTrpc({
    request: new Request(`https://x.test/api/trpc/${names}?batch=1&input={}`),
    env: {},
    params: {},
    waitUntil: () => undefined,
  })
  expect(response.status).toBe(400)
})

it('keeps a queued expense waiting, not failed', () => {
  expect(classifyError(new Error(SAVE_LIMIT))).toBe('network')
  expect(classifyError(new Error(DATABASE_LIMIT))).toBe('network')
  expect(classifyError(new Error('something else'))).toBe('server')
})

it('knows the next 00:00 UTC, also over a new year', () => {
  expect(nextDailyReset(new Date('2026-12-31T23:59:00Z')).toISOString()).toBe(
    '2027-01-01T00:00:00.000Z',
  )
})
