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
  isDatabaseLimitError,
  nextDailyReset,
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

it('keeps a queued expense waiting, not failed', () => {
  expect(classifyError(new Error(DATABASE_LIMIT))).toBe('network')
  expect(classifyError(new Error('something else'))).toBe('server')
})

it('knows the next 00:00 UTC, also over a new year', () => {
  expect(nextDailyReset(new Date('2026-12-31T23:59:00Z')).toISOString()).toBe(
    '2027-01-01T00:00:00.000Z',
  )
})
