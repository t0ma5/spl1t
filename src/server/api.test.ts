/**
 * @jest-environment node
 */
// The API as Pages Functions run it: handleApi + tRPC on the real D1 SQL.
// The real nanoid is ESM, which Jest does not load. Ids keep its shape.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `id${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)

import { encodeExpenseCursor } from '@/lib/db/list-cursor'
import { buildExpensesCsv, type CsvExportGroup } from '@/lib/export-csv'
import { exportJsonFilename } from '@/lib/export-rows'
import { hashGroupPinLegacy, hashGroupPinSpli7 } from '@/lib/group-pin'
import { API_MAX_BODY_BYTES } from '@/lib/import-chunks'
import {
  countQueries,
  createTestGroup,
  db,
  expenseForm,
  exportJson,
  groupForm,
  migrate,
  mutate,
  query,
  setPin,
  TEST_PIN,
  trpcRaw,
} from '@/server/api-test-helper'

function storedPinHash(groupId: string) {
  const row = db.sqlite
    .prepare('SELECT pin_hash FROM groups WHERE id = ?')
    .get(groupId) as { pin_hash: string | null }
  return row.pin_hash
}

function storePinHash(groupId: string, pinHash: string) {
  db.sqlite
    .prepare('UPDATE groups SET pin_hash = ? WHERE id = ?')
    .run(pinHash, groupId)
}

describe('API', () => {
  beforeEach(migrate)
  afterEach(() => db.sqlite.close())

  describe('responses', () => {
    it('are never cached or sniffed', async () => {
      const { response } = await query('groups.get', { groupId: 'nobody' })
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    })

    it('answer 404 for a procedure that does not exist', async () => {
      const { status } = await query('groups.nothing', {})
      expect(status).toBe(404)
    })

    it('refuse other methods and oversized bodies', async () => {
      expect(
        (await trpcRaw('/api/trpc/groups.get', { method: 'PUT' })).status,
      ).toBe(405)
      const big = await trpcRaw('/api/trpc/groups.create', {
        method: 'POST',
        body: 'x'.repeat(API_MAX_BODY_BYTES + 1),
      })
      expect(big.status).toBe(413)
      expect(db.queries).toBe(0)
    })

    it('carry no stack trace when the server fails', async () => {
      const group = await createTestGroup()
      const error = jest.spyOn(console, 'error').mockImplementation(() => {})
      db.sqlite.exec('DROP TABLE expense_tags')
      const failed = await mutate('groups.expenses.create', {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group, { tags: [{ name: 'food' }] }),
      })
      error.mockRestore()
      expect(failed.status).toBe(500)
      expect(failed.error?.code).toBe('INTERNAL_SERVER_ERROR')
      expect(failed.body).not.toContain('stack')
      expect(failed.body).not.toContain('.ts:')
    })

    it('fail closed, and say why, without PIN_SECRET', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {})
      for (const PIN_SECRET of [undefined, '', 'too-short']) {
        const { status, body, response } = await query(
          'groups.get',
          { groupId: 'x' },
          { env: { PIN_SECRET } },
        )
        expect(status).toBe(500)
        expect(body).toContain('PIN_SECRET')
        expect(response.headers.get('cache-control')).toBe('no-store')
      }
      error.mockRestore()
      expect(db.queries).toBe(0)
    })
  })

  describe('requests served at the same time', () => {
    it('each keep their own cookie, client address and response cookies', async () => {
      const groups: (Awaited<ReturnType<typeof createTestGroup>> & {
        cookie: string
      })[] = []
      for (let i = 0; i < 4; i++) {
        const group = await createTestGroup(`Group ${i}`)
        groups.push({ ...group, cookie: await setPin(group) })
      }
      db.yieldBetweenQueries = true

      // Every request unlocks or reads another group, all in flight at once.
      const results = await Promise.all(
        groups.flatMap((group, index) => [
          mutate('groups.verifyPin', {
            groupId: group.groupId,
            pin: TEST_PIN,
          }).then((unlock) => ({ kind: 'unlock' as const, group, unlock })),
          query(
            'groups.expenses.list',
            { groupId: group.groupId },
            // Half of them carry their cookie, half carry none.
            index % 2 === 0 ? { cookie: group.cookie } : {},
          ).then((list) => ({ kind: 'list' as const, group, index, list })),
          // A cookie of another group never opens this one.
          query(
            'groups.expenses.list',
            { groupId: group.groupId },
            { cookie: groups[(index + 1) % groups.length].cookie },
          ).then((list) => ({ kind: 'foreign' as const, group, list })),
        ]),
      )

      for (const result of results) {
        if (result.kind === 'unlock') {
          expect(result.unlock.cookies).toHaveLength(1)
          expect(result.unlock.cookies[0]).toContain(result.group.groupId)
        } else if (result.kind === 'list') {
          expect(result.list.cookies).toEqual([])
          expect(result.list.status).toBe(result.index % 2 === 0 ? 200 : 401)
        } else {
          expect(result.list.status).toBe(401)
        }
      }
    })

    it('count PIN attempts per address while interleaved', async () => {
      const group = await createTestGroup()
      await setPin(group)
      db.yieldBetweenQueries = true
      const from = (address: string) =>
        mutate(
          'groups.verifyPin',
          { groupId: group.groupId, pin: '000000' },
          { headers: { 'cf-connecting-ip': address } },
        )
      // 5 failures are allowed per address; the 6th is locked out.
      const attempts = await Promise.all([
        ...Array.from({ length: 6 }, () => from('203.0.113.1')),
        ...Array.from({ length: 3 }, () => from('203.0.113.2')),
      ])
      const codes = (start: number, end: number) =>
        attempts
          .slice(start, end)
          .map((attempt) => attempt.error?.code)
          .sort()
      expect(codes(0, 6)).toEqual([
        'TOO_MANY_REQUESTS',
        ...Array.from({ length: 5 }, () => 'UNAUTHORIZED'),
      ])
      expect(codes(6, 9)).toEqual(
        Array.from({ length: 3 }, () => 'UNAUTHORIZED'),
      )
    })
  })

  describe('client address', () => {
    it('ignores x-forwarded-for and x-real-ip', async () => {
      const group = await createTestGroup()
      await setPin(group)
      const guess = (headers: Record<string, string>) =>
        mutate(
          'groups.verifyPin',
          { groupId: group.groupId, pin: '000000' },
          { headers },
        )
      // A new forged address on every request buys no new attempts.
      for (let i = 0; i < 5; i++) {
        const attempt = await guess({
          'x-forwarded-for': `198.51.100.${i}`,
          'x-real-ip': `198.51.100.${i}`,
        })
        expect(attempt.error?.code).toBe('UNAUTHORIZED')
      }
      const locked = await guess({ 'x-forwarded-for': '198.51.100.99' })
      expect(locked.error?.code).toBe('TOO_MANY_REQUESTS')

      // The address Cloudflare saw is what counts.
      const other = await guess({
        'cf-connecting-ip': '203.0.113.7',
        'x-forwarded-for': '198.51.100.99',
      })
      expect(other.error?.code).toBe('UNAUTHORIZED')
    })
  })

  describe('PIN', () => {
    it('locks the group, refuses a wrong PIN and unlocks with the right one', async () => {
      const group = await createTestGroup()
      const cookie = await setPin(group)
      expect(storedPinHash(group.groupId)).toMatch(
        /^hmac1[$][0-9a-f]{32}[$][0-9a-f]{64}$/,
      )
      // Whoever set the PIN stays unlocked.
      expect(
        (
          await query(
            'groups.expenses.list',
            { groupId: group.groupId },
            { cookie },
          )
        ).status,
      ).toBe(200)

      const locked = await query('groups.get', { groupId: group.groupId })
      expect(locked.data.locked).toBe(true)
      expect(locked.data.group.participants).toEqual([])
      for (const name of ['groups.expenses.list', 'groups.balances.list']) {
        expect(
          (await query(name, { groupId: group.groupId })).error?.code,
        ).toBe('UNAUTHORIZED')
      }

      const wrong = await mutate('groups.verifyPin', {
        groupId: group.groupId,
        pin: '000000',
      })
      expect(wrong.error).toEqual({
        code: 'UNAUTHORIZED',
        message: 'Incorrect PIN',
      })
      expect(wrong.cookies).toEqual([])

      const right = await mutate('groups.verifyPin', {
        groupId: group.groupId,
        pin: TEST_PIN,
      })
      expect(right.status).toBe(200)
      const setCookie = right.response.headers.getSetCookie()[0]
      expect(setCookie).toContain('HttpOnly')
      expect(setCookie).toContain('SameSite=Lax')
      expect(setCookie).not.toContain('Secure')
      const open = await query(
        'groups.get',
        { groupId: group.groupId },
        { cookie: right.cookies[0] },
      )
      expect(open.data.locked).toBe(false)
      expect(open.data.group.participants).toHaveLength(2)
    })

    it('marks the cookie Secure when the request came over https', async () => {
      const group = await createTestGroup()
      await setPin(group)
      const right = await mutate(
        'groups.verifyPin',
        { groupId: group.groupId, pin: TEST_PIN },
        { https: true },
      )
      expect(right.response.headers.getSetCookie()[0]).toContain('; Secure')
    })

    it('ends a cookie signed with another secret', async () => {
      const group = await createTestGroup()
      const cookie = await setPin(group)
      const other = await query(
        'groups.expenses.list',
        { groupId: group.groupId },
        { cookie, env: { PIN_SECRET: 'another-secret-0123456789abcdef-0123' } },
      )
      expect(other.error?.code).toBe('UNAUTHORIZED')
    })

    it.each([
      ['PBKDF2 (a spli7 backup)', hashGroupPinSpli7],
      ['SHA-256 (the oldest)', hashGroupPinLegacy],
    ])(
      'verifies a %s hash and replaces it without locking out',
      async (_name, hashOld) => {
        const group = await createTestGroup()
        const oldCookie = await setPin(group)
        const oldHash = await hashOld(TEST_PIN, group.groupId)
        storePinHash(group.groupId, oldHash)
        // The cookie was bound to the hash that is gone.
        expect(
          (
            await query(
              'groups.expenses.list',
              { groupId: group.groupId },
              { cookie: oldCookie },
            )
          ).error?.code,
        ).toBe('UNAUTHORIZED')

        const wrong = await mutate('groups.verifyPin', {
          groupId: group.groupId,
          pin: '000000',
        })
        expect(wrong.error?.code).toBe('UNAUTHORIZED')
        expect(storedPinHash(group.groupId)).toBe(oldHash)

        const right = await mutate('groups.verifyPin', {
          groupId: group.groupId,
          pin: TEST_PIN,
        })
        expect(right.status).toBe(200)
        const upgraded = storedPinHash(group.groupId)
        expect(upgraded).toMatch(/^hmac1[$]/)

        // The cookie just issued is bound to the new hash: still unlocked.
        const list = await query(
          'groups.expenses.list',
          { groupId: group.groupId },
          { cookie: right.cookies[0] },
        )
        expect(list.status).toBe(200)

        // The next unlock checks the new hash and leaves it alone.
        const again = await mutate('groups.verifyPin', {
          groupId: group.groupId,
          pin: TEST_PIN,
        })
        expect(again.status).toBe(200)
        expect(storedPinHash(group.groupId)).toBe(upgraded)
      },
    )

    it('takes 10 wrong PINs a day from all addresses together', async () => {
      const group = await createTestGroup()
      const cookie = await setPin(group)
      const enter = (address: number, pin: string) =>
        mutate(
          'groups.verifyPin',
          { groupId: group.groupId, pin },
          { headers: { 'cf-connecting-ip': `203.0.113.${address}` } },
        )
      // Right ones do not count.
      for (let i = 0; i < 12; i++)
        expect((await enter(100 + i, TEST_PIN)).status).toBe(200)
      for (let i = 0; i < 9; i++)
        expect((await enter(i, '000000')).error?.code).toBe('UNAUTHORIZED')
      // Not even as the last try before the lock.
      expect((await enter(50, TEST_PIN)).status).toBe(200)
      expect((await enter(9, '000000')).error?.code).toBe('UNAUTHORIZED')
      expect((await enter(51, TEST_PIN)).error).toEqual({
        code: 'TOO_MANY_REQUESTS',
        message: 'pinGroupLocked',
      })

      // Someone already in sets a new PIN, which works at once.
      const changed = await mutate(
        'groups.update',
        {
          groupId: group.groupId,
          groupFormValues: groupForm(group, {
            currentPin: TEST_PIN,
            newPin: '135791',
          }),
        },
        { cookie },
      )
      expect(changed.error).toBeUndefined()
      expect((await enter(51, '135791')).status).toBe(200)
    })

    it('needs the current PIN to change or remove it', async () => {
      const group = await createTestGroup()
      const cookie = await setPin(group)
      const change = (values: Record<string, unknown>) =>
        mutate(
          'groups.update',
          { groupId: group.groupId, groupFormValues: groupForm(group, values) },
          { cookie },
        )
      expect((await change({ clearPin: true })).error?.code).toBe('BAD_REQUEST')
      expect(
        (await change({ clearPin: true, currentPin: '000000' })).error?.code,
      ).toBe('UNAUTHORIZED')
      expect(
        (await change({ clearPin: true, currentPin: TEST_PIN })).status,
      ).toBe(200)
      expect(storedPinHash(group.groupId)).toBeNull()
    })
  })

  describe('export', () => {
    it('needs the unlock cookie when the group has a PIN', async () => {
      const group = await createTestGroup()
      await mutate('groups.expenses.create', {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group),
      })
      const open = await exportJson(group.groupId)
      expect(open.status).toBe(200)
      expect(exportJsonFilename(new Date('2026-03-04T05:06:07Z'))).toBe(
        'Spliit Export - 2026-03-04.json',
      )
      expect(open.group().expenses).toHaveLength(1)

      const cookie = await setPin(group)
      const locked = await exportJson(group.groupId)
      expect(locked.status).toBe(401)
      expect(locked.body).not.toContain('Dinner')
      const other = await createTestGroup('Other')
      const otherCookie = await setPin(other)
      expect(
        (await exportJson(group.groupId, { cookie: otherCookie })).status,
      ).toBe(401)

      const unlocked = await exportJson(group.groupId, { cookie })
      expect(unlocked.status).toBe(200)
      expect(unlocked.group().expenses[0].title).toBe('Dinner')
    })

    it('answers 404 for an unknown or malformed group', async () => {
      expect((await exportJson('nobody')).status).toBe(404)
      expect((await exportJson('a b')).status).toBe(404)
    })

    it('gives the browser what the CSV is built from', async () => {
      const group = await createTestGroup()
      await mutate('groups.expenses.create', {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group, {
          title: '=SUM(A1), "quoted"',
          tags: [{ name: 'food' }],
        }),
      })
      await mutate('groups.expenses.create', {
        groupId: group.groupId,
        expenseFormValues: expenseForm(group, {
          title: 'Refund',
          expenseDate: new Date('2026-01-02'),
          amount: 250,
          paidBy: [{ participant: group.bob, amount: 250 }],
          paidFor: [{ participant: group.ada, shares: 1 }],
          isReimbursement: true,
        }),
      })
      const { body } = await exportJson(group.groupId)
      const csv = buildExpensesCsv(JSON.parse(body) as CsvExportGroup)
      expect(csv.split('\n')).toEqual([
        '\uFEFF"Date","Description","Category","Currency","Cost","Original cost","Original currency","Conversion rate","Split mode","Paid By","Tags","Ada","Bob"',
        '"2026-01-01","\'=SUM(A1), ""quoted""","General","EUR","10.00",,,,"Evenly","Ada","food",5,-5',
        // A reimbursement costs nothing; who paid whom is in the last columns.
        '"2026-01-02","Refund","General","EUR","0.00",,,,"Evenly","Bob","",-2.5,2.5',
      ])
    })
  })

  describe('D1 round trips', () => {
    it('stay small on the hot calls', async () => {
      const group = await createTestGroup()
      const cookie = await setPin(group)
      const options = { cookie }
      const groupId = group.groupId
      const counts: Record<string, number> = {}
      const measure = async <T>(name: string, call: () => Promise<T>) => {
        const { value, queries } = await countQueries(call)
        counts[name] = queries
        return value
      }

      const created = await measure('expenses.create', () =>
        mutate(
          'groups.expenses.create',
          { groupId, expenseFormValues: expenseForm(group) },
          options,
        ),
      )
      const expenseId = created.data.expenseId
      await measure('groups.get', () =>
        query('groups.get', { groupId }, options),
      )
      await measure('expenses.list', () =>
        query('groups.expenses.list', { groupId }, options),
      )
      await measure('balances.list', () =>
        query('groups.balances.list', { groupId }, options),
      )
      await measure('expenses.get', () =>
        query('groups.expenses.get', { groupId, expenseId }, options),
      )
      await measure('stats.rows', () =>
        query('groups.stats.rows', { groupId }, options),
      )
      await measure('stats.rows, a later page', () =>
        query(
          'groups.stats.rows',
          {
            groupId,
            cursor: encodeExpenseCursor({
              expenseDate: '2026-01-01T00:00:00.000Z',
              createdAt: '2026-01-01T00:00:00.000Z',
              id: expenseId,
            }),
          },
          options,
        ),
      )
      await measure('expenses.update', () =>
        mutate(
          'groups.expenses.update',
          {
            groupId,
            expenseId,
            expenseFormValues: expenseForm(group, { title: 'Lunch' }),
          },
          options,
        ),
      )
      await measure('expenses.delete', () =>
        mutate('groups.expenses.delete', { groupId, expenseId }, options),
      )
      await measure('verifyPin', () =>
        mutate('groups.verifyPin', { groupId, pin: TEST_PIN }),
      )

      expect(counts).toEqual({
        'expenses.create': 3,
        'groups.get': 1,
        'expenses.list': 4,
        'balances.list': 3,
        'expenses.get': 3,
        'stats.rows': 3,
        'stats.rows, a later page': 2,
        'expenses.update': 6,
        'expenses.delete': 5,
        verifyPin: 5,
      })
    })
  })
})
