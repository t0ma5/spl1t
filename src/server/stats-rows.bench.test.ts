/**
 * @jest-environment node
 */
// Not a test of behaviour: a measurement, run by hand to choose
// STATS_PAGE_SIZE in src/lib/stats-rows.ts.
//
//   BENCH=1 npx jest src/server/stats-rows.bench.test.ts
//
// It times the Function's side of a stats page (PIN check, tRPC, joining the
// rows, the response) without the time spent inside the database, which on
// Workers is waiting, not CPU. node:sqlite hands rows over as objects inside
// that database time; on Workers the D1 binding parses the database's JSON
// answer in the Function. That part is timed apart ("decode"), on an answer
// shaped like D1's. The old way (load every expense, compute, superjson) is
// timed the same way for comparison: on Cloudflare it took 11 ms for 300
// expenses.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `bn${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)
const pageSize = { value: 2000 }
jest.mock('../lib/stats-rows', () => {
  const actual = jest.requireActual('../lib/stats-rows')
  return {
    ...actual,
    get STATS_PAGE_SIZE() {
      return pageSize.value
    },
  }
})

import { getGroup, getGroupExpenses } from '@/lib/api'
import { getSpendingByTag } from '@/lib/tags'
import {
  getSpendingByCategory,
  getSpendingByParticipant,
  getSpendingOverTime,
  getSpendingSummary,
  getTotalGroupSpending,
} from '@/lib/totals'
import { db, migrate } from '@/server/api-test-helper'
import { handleApi } from '@/server/handler'
import { TEST_PIN_SECRET } from '@/server/test-request'
import { handleTrpc } from '@/server/trpc'
import superjson from 'superjson'

const bench = process.env.BENCH ? it : it.skip

const PEOPLE = 6

/** Rows written straight to the tables: 10,000 through the API take minutes. */
function seed(expenses: number, paidFor: number, titleLength = 18) {
  db.sqlite.exec('BEGIN')
  const run = (sql: string, ...args: unknown[]) =>
    db.sqlite.prepare(sql).run(...args)
  run(
    `INSERT INTO groups (id, name, created_at, last_seen_at) VALUES ('g', 'Bench', ?, ?)`,
    new Date().toISOString(),
    new Date().toISOString(),
  )
  for (let p = 0; p < PEOPLE; p++) {
    run(
      `INSERT INTO participants (id, group_id, name, sort_order) VALUES (?, 'g', ?, ?)`,
      `participant${String(p).padStart(10, '0')}`,
      `Person ${p}`,
      p,
    )
  }
  for (let t = 0; t < 5; t++) {
    run(
      `INSERT INTO tags (id, group_id, name, normalized_name) VALUES (?, 'g', ?, ?)`,
      `tag${t}`,
      `tag ${t}`,
      `tag ${t}`,
    )
  }
  const expense = db.sqlite.prepare(
    `INSERT INTO expenses (id, group_id, expense_date, title, category_id, amount, split_mode, created_at, notes)
     VALUES (?, 'g', ?, ?, ?, ?, 'EVENLY', ?, 'A note of ordinary length, as people write them.')`,
  )
  const paidBy = db.sqlite.prepare(
    'INSERT INTO expense_paid_by (expense_id, participant_id, amount) VALUES (?, ?, ?)',
  )
  const share = db.sqlite.prepare(
    'INSERT INTO expense_paid_for (expense_id, participant_id, shares) VALUES (?, ?, 1)',
  )
  const tag = db.sqlite.prepare(
    'INSERT INTO expense_tags (expense_id, tag_id) VALUES (?, ?)',
  )
  for (let i = 0; i < expenses; i++) {
    const id = `expense${String(i).padStart(14, '0')}`
    const date = new Date(Date.UTC(2020, 0, 1 + (i % 2000))).toISOString()
    expense.run(
      id,
      date,
      `Expense ${i} `.padEnd(titleLength, 'x'),
      i % 40,
      1000 + i,
      date,
    )
    paidBy.run(
      id,
      `participant${String(i % PEOPLE).padStart(10, '0')}`,
      1000 + i,
    )
    for (let p = 0; p < paidFor; p++) {
      share.run(id, `participant${String(p).padStart(10, '0')}`)
    }
    if (i % 2 === 0) tag.run(id, `tag${i % 5}`)
  }
  db.sqlite.exec('COMMIT')
}

function median(samples: number[]) {
  return [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]
}

/**
 * What the D1 binding does with the database's answer: parse the JSON, then
 * build an object per row from the column names.
 */
function decodeLikeD1(answer: string) {
  const { columns, rows } = JSON.parse(answer) as {
    columns: string[]
    rows: unknown[][]
  }
  return rows.map((row) =>
    Object.fromEntries(columns.map((column, index) => [column, row[index]])),
  )
}

function d1Answer(sql: string, ...args: unknown[]) {
  const rows = db.sqlite.prepare(sql).all(...args) as Record<string, unknown>[]
  const columns = Object.keys(rows[0] ?? {})
  return JSON.stringify({
    columns,
    rows: rows.map((row) => columns.map((column) => row[column])),
  })
}

function timeDecode(answers: string[]) {
  const samples: number[] = []
  for (let run = 0; run < 30; run++) {
    const start = performance.now()
    for (const answer of answers) decodeLikeD1(answer)
    samples.push(performance.now() - start)
  }
  return median(samples.slice(10))
}

async function timeRequest(
  path: string,
  options: {
    before?: () => void
    handler?: typeof handleTrpc
    params?: Record<string, string>
  } = {},
) {
  const samples: number[] = []
  let bytes = 0
  let databaseMs = 0
  let queries = 0
  const background: Promise<unknown>[] = []
  for (let run = 0; run < 40; run++) {
    options.before?.()
    const request = new Request(`http://spl1t.test${path}`)
    db.databaseMs = 0
    db.queries = 0
    const start = performance.now()
    const response = await handleApi(
      {
        request,
        env: { DB: {} as never, PIN_SECRET: TEST_PIN_SECRET },
        params: options.params ?? {},
        waitUntil: (promise) => void background.push(promise),
      },
      options.handler ?? handleTrpc,
    )
    const body = await response.text()
    const total = performance.now() - start
    expect(response.status).toBe(200)
    bytes = body.length
    databaseMs = db.databaseMs
    queries = db.queries
    // The first runs warm the JIT up.
    if (run >= 10) samples.push(total - db.databaseMs)
    // Work after the response is not part of this sample or the next.
    await Promise.all(background.splice(0))
  }
  samples.sort((a, b) => a - b)
  return {
    median: samples[Math.floor(samples.length / 2)],
    worst: samples[samples.length - 1],
    bytes,
    databaseMs,
    queries,
  }
}

const trpcPath = (name: string, input: unknown) =>
  `/api/trpc/${name}?input=${encodeURIComponent(
    JSON.stringify(superjson.serialize(input)),
  )}`

const statsPath = trpcPath('groups.stats.rows', { groupId: 'g' })

describe('cost of a stats page', () => {
  beforeEach(migrate)
  afterEach(() => db.sqlite.close())

  bench.each([
    ['100 expenses', 100, 100, 4, 18],
    ['300 expenses', 300, 300, 4, 18],
    ['a page of 1,000', 10000, 1000, 4, 18],
    ['a page of 2,000', 10000, 2000, 4, 18],
    ['a page of 5,000', 10000, 5000, 4, 18],
    ['all 10,000 at once', 10000, 10000, 4, 18],
    ['2,000 of the widest: 6 people, long titles', 2000, 2000, 6, 200],
  ])('%s', async (_name, expenses, size, paidFor, titleLength) => {
    seed(expenses, paidFor, titleLength)
    pageSize.value = size
    const request = await timeRequest(statsPath)
    const decode = timeDecode([
      d1Answer(
        `SELECT json_array(id, expense_date, created_at, title, category_id, amount, 0, 0,
           json('[[0,1000]]'), json(?), json('[1]')) AS j
         FROM expenses WHERE group_id = 'g' LIMIT ?`,
        JSON.stringify(Array.from({ length: paidFor }, (_, p) => [p, 1])),
        size,
      ),
    ])
    console.log(
      `${size} rows, ${(request.bytes / 1024).toFixed(0)} kB: ` +
        `request ${request.median.toFixed(2)} ms (worst ${request.worst.toFixed(2)}), ` +
        `decode ${decode.toFixed(2)} ms, database ${request.databaseMs.toFixed(1)} ms`,
    )
  })

  bench.each([
    ['300 expenses', 300],
    ['1,000 expenses', 1000],
  ])('the old way, %s', async (_name, expenses) => {
    seed(expenses, 4)
    const samples: number[] = []
    for (let run = 0; run < 40; run++) {
      db.databaseMs = 0
      const start = performance.now()
      const [group, all] = await Promise.all([
        getGroup('g'),
        getGroupExpenses('g'),
      ])
      const answer = JSON.stringify(
        superjson.serialize({
          totalGroupSpendings: getTotalGroupSpending(all),
          summary: getSpendingSummary(all),
          months: getSpendingOverTime(all),
          participants: getSpendingByParticipant(group!.participants, all),
          categories: getSpendingByCategory(all),
          tags: getSpendingByTag(all),
        }),
      )
      expect(answer.length).toBeGreaterThan(100)
      if (run >= 10) samples.push(performance.now() - start - db.databaseMs)
    }
    const decode = timeDecode([
      d1Answer(`SELECT * FROM expenses WHERE group_id = 'g'`),
      d1Answer(
        'SELECT expense_id, participant_id, amount FROM expense_paid_by',
      ),
      d1Answer(
        'SELECT expense_id, participant_id, shares FROM expense_paid_for',
      ),
      d1Answer(
        `SELECT et.expense_id, t.id, t.name FROM expense_tags et
         INNER JOIN tags t ON t.id = et.tag_id`,
      ),
    ])
    console.log(
      `old way, ${expenses} expenses: compute ${median(samples).toFixed(2)} ms, ` +
        `decode ${decode.toFixed(2)} ms (without tRPC and the PIN check)`,
    )
  })

  // Other reads that could grow with the number of expenses. As above the
  // time is the Function's, without the database and without reading the
  // database's answer, which the old-way lines show is another fifth or so.
  const participantId = 'participant0000000000'
  const unfilled = () => db.sqlite.exec('UPDATE groups SET balances_ready = 0')
  bench.each([300, 1000, 5000])(
    'other calls, %i expenses',
    async (expenses) => {
      seed(expenses, 4)
      const g = { groupId: 'g' }
      const calls: [string, Parameters<typeof timeRequest>][] = [
        ['expenses.list', [trpcPath('groups.expenses.list', g)]],
        ['balances.list', [trpcPath('groups.balances.list', g)]],
        [
          'balances.list, ledger not filled (after a restore)',
          [trpcPath('groups.balances.list', g), { before: unfilled }],
        ],
        [
          'balances.forUser, one group',
          [
            trpcPath('groups.balances.forUser', {
              groups: [{ ...g, participantId }],
            }),
          ],
        ],
        ['getDetails', [trpcPath('groups.getDetails', g)]],
        [
          'expenses.recurring.list',
          [trpcPath('groups.expenses.recurring.list', g)],
        ],
        // expenses.recurring.get loads the same rows as the list.
        ['activities.list', [trpcPath('groups.activities.list', g)]],
        [
          'export, first page of expenses',
          [trpcPath('groups.export.rows', { ...g, part: 'expenses' })],
        ],
        [
          'export, first page of activities',
          [trpcPath('groups.export.rows', { ...g, part: 'activities' })],
        ],
      ]
      const lines = []
      for (const [name, args] of calls) {
        const cost = await timeRequest(...args)
        lines.push(
          `${name}: ${cost.median.toFixed(2)} ms (worst ${cost.worst.toFixed(2)}), ` +
            `${cost.queries} D1 queries, ${(cost.bytes / 1024).toFixed(0)} kB`,
        )
      }
      console.log(`${expenses} expenses\n  ${lines.join('\n  ')}`)
    },
    120_000,
  )

  it('is measured with BENCH=1', () => {
    expect(true).toBe(true)
  })
})
