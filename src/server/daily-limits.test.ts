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
  DATABASE_LIMIT,
  GROUP_EDIT_LIMIT,
  GROUP_EDITS_PER_DAY,
  HOURLY_LIMIT,
  isDatabaseLimitError,
  nextDailyReset,
  SAVE_LIMIT,
  SAVES_PER_DAY,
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
        "SELECT fail_count AS n, window_start AS day FROM pin_attempts WHERE group_id = 'rate-limit-save-expense'",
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
    expect(used().n).toBe(1)
    db.sqlite.exec(`UPDATE pin_attempts SET fail_count = ${SAVES_PER_DAY}`)
    const refused = await remove(1, '203.0.113.9')
    expect(refused.error).toEqual({
      code: 'TOO_MANY_REQUESTS',
      message: SAVE_LIMIT,
    })
    // A refused save writes nothing, not even a higher count.
    expect(used().n).toBe(SAVES_PER_DAY)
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
      `UPDATE pin_attempts SET window_start = window_start - 86400000, fail_count = ${SAVES_PER_DAY}`,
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
