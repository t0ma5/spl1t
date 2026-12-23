/**
 * @jest-environment node
 */
// Not a test of behaviour: a measurement, run by hand to choose the chunk
// size in src/lib/import-chunks.ts.
//
//   BENCH=1 npx jest src/server/import-chunk.bench.test.ts
//
// It times the Function's side of a chunk request (reading the body, tRPC,
// validation, building the SQL statements, the response) and takes off the
// time spent inside the database, which on Workers is waiting, not CPU.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `bn${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)

import { importExpenseWeight } from '@/lib/import-chunks'
import { db, migrate, mutate } from '@/server/api-test-helper'
import { handleApi } from '@/server/handler'
import { TEST_PIN_SECRET } from '@/server/test-request'
import { handleTrpc } from '@/server/trpc'
import superjson from 'superjson'
import * as z from 'zod'

// Workers forbid `new Function`, so zod cannot compile its parsers there.
z.config({ jitless: true })

const bench = process.env.BENCH ? it : it.skip

function expense(index: number, participants: string[], shares: number) {
  return {
    id: `bench${String(index).padStart(16, '0')}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    expenseDate: '2026-01-01T00:00:00.000Z',
    title: `Expense ${index}`,
    category: { id: 0 },
    amount: 1000,
    paidBy: [{ participantId: participants[0], amount: 1000 }],
    paidFor: participants
      .slice(0, shares)
      .map((participantId) => ({ participantId, shares: 1 })),
    isReimbursement: false,
    splitMode: 'EVENLY',
    notes: 'A note of ordinary length, as people write them.',
    tags: ['food'],
  }
}

describe('cost of an import chunk', () => {
  beforeEach(migrate)
  afterEach(() => db.sqlite.close())

  bench.each([
    ['one expense', 3, 7],
    ['many small expenses', 3, 100],
    ['few wide expenses', 28, 100],
    ['the largest chunk the server accepts', 3, 250],
  ])('%s', async (_name, shares, weight) => {
    const runs = 40
    const samples: number[] = []
    let rowWeight = 0
    for (let run = 0; run < runs; run++) {
      const started = await mutate(
        'groups.import.start',
        {
          name: 'Bench',
          currency: '€',
          participants: Array.from({ length: 30 }, (_, i) => ({
            id: `p${i}`,
            name: `Person ${i}`,
          })),
        },
        // An address per run: starting an import is rate limited.
        { headers: { 'cf-connecting-ip': `203.0.113.${run}` } },
      )
      const { groupId, participantIds } = started.data
      const expenses = []
      rowWeight = 0
      for (let i = 0; rowWeight < weight && expenses.length < 50; i++) {
        const next = expense(run * 1000 + i, participantIds, shares)
        if (rowWeight + importExpenseWeight(next) > weight) break
        expenses.push(next)
        rowWeight += importExpenseWeight(next)
      }
      // Built before the clock starts: this part is the browser's work.
      const request = new Request(
        'http://spl1t.test/api/trpc/groups.import.chunk',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(
            superjson.serialize({ groupId, index: 0, expenses }),
          ),
        },
      )
      db.databaseMs = 0
      const start = performance.now()
      const response = await handleApi(
        {
          request,
          env: { DB: {} as never, PIN_SECRET: TEST_PIN_SECRET },
          params: {},
          waitUntil: () => undefined,
        },
        handleTrpc,
      )
      await response.text()
      const total = performance.now() - start
      expect(response.status).toBe(200)
      // The first runs warm the JIT up.
      if (run >= 10) samples.push(total - db.databaseMs)
    }
    samples.sort((a, b) => a - b)
    const median = samples[Math.floor(samples.length / 2)]
    const worst = samples[samples.length - 1]
    console.log(
      `weight ${rowWeight}: median ${median.toFixed(2)} ms, worst ${worst.toFixed(2)} ms outside the database`,
    )
  })

  it('is measured with BENCH=1', () => {
    expect(true).toBe(true)
  })
})
