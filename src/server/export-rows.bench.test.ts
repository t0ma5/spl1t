/**
 * @jest-environment node
 */
// Not a test of behaviour: a measurement, run by hand.
//
//   BENCH=1 npx jest src/server/export-rows.bench.test.ts
//
// What a request costs the Function for a page of the export, for "My
// groups" and for a receipt photo, without the time spent inside the
// database or the bucket, which on Workers is waiting, not CPU. "decode" is
// what the D1 binding adds on Workers: parsing the database's JSON answer
// (node:sqlite hands rows over inside the database time).
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `bx${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)
jest.mock('./r2-documents', () => ({
  documentStoreOf: (bucket: unknown) => bucket ?? null,
}))

import { db, migrate } from '@/server/api-test-helper'
import { handleDocumentUpload, handleDocumentView } from '@/server/documents'
import { handleApi, type ApiEvent } from '@/server/handler'
import { seedGroups } from '@/server/seed-test-db'
import { TEST_PIN_SECRET } from '@/server/test-request'
import { memoryDocumentStore } from '@/server/test-stores'
import { handleTrpc } from '@/server/trpc'
import superjson from 'superjson'

const bench = process.env.BENCH ? it : it.skip

const trpcPath = (name: string, input: unknown) =>
  `/api/trpc/${name}?input=${encodeURIComponent(
    JSON.stringify(superjson.serialize(input)),
  )}`

async function time(
  makeRequest: () => Request,
  options: {
    handler?: (event: ApiEvent) => Promise<Response>
    params?: Record<string, string>
    env?: Record<string, unknown>
  } = {},
) {
  const samples: number[] = []
  let bytes = 0
  let queries = 0
  let decode = 0
  const background: Promise<unknown>[] = []
  for (let run = 0; run < 60; run++) {
    const request = makeRequest()
    db.databaseMs = 0
    db.queries = 0
    const start = performance.now()
    const response = await handleApi(
      {
        request,
        env: { DB: {} as never, PIN_SECRET: TEST_PIN_SECRET, ...options.env },
        params: options.params ?? {},
        waitUntil: (promise) => void background.push(promise),
      },
      options.handler ?? handleTrpc,
    )
    const body = await response.arrayBuffer()
    const total = performance.now() - start
    expect(response.status).toBe(200)
    bytes = body.byteLength
    queries = db.queries
    // The first runs warm the JIT up.
    if (run >= 15) samples.push(total - db.databaseMs)
    await Promise.all(background.splice(0))
    if (run === 59 && response.headers.get('content-type')?.includes('json')) {
      // The answer is mostly the rows as the database sent them.
      const answer = JSON.stringify({
        columns: ['j'],
        rows: [[new TextDecoder().decode(body)]],
      })
      const started = performance.now()
      for (let i = 0; i < 20; i++) JSON.parse(answer)
      decode = (performance.now() - started) / 20
    }
  }
  samples.sort((a, b) => a - b)
  return (
    `${samples[Math.floor(samples.length / 2)].toFixed(2)} ms ` +
    `(worst ${samples[samples.length - 1].toFixed(2)}), decode ${decode.toFixed(2)} ms, ` +
    `${queries} D1 queries, ${(bytes / 1024).toFixed(0)} kB`
  )
}

describe('cost of the paged export, "My groups" and a receipt', () => {
  beforeEach(migrate)

  bench.each([
    [230, 3],
    [5000, 6],
  ])(
    'export of %i expenses',
    async (expenses, people) => {
      seedGroups(db.sqlite, [{ id: 'g', people, expenses }])
      const page = (part: string) =>
        time(
          () =>
            new Request(
              `http://spl1t.test${trpcPath('groups.export.rows', { groupId: 'g', part })}`,
            ),
        )
      console.log(
        `${expenses} expenses, ${people} people\n` +
          `  first page of expenses: ${await page('expenses')}\n` +
          `  first page of activities: ${await page('activities')}`,
      )
    },
    120_000,
  )

  bench.each([1, 17, 100])(
    'balances.forUser, %i groups',
    async (count) => {
      seedGroups(
        db.sqlite,
        Array.from({ length: count }, (_, i) => ({
          id: `g${i}`,
          expenses: 20,
        })),
      )
      const groups = Array.from({ length: count }, (_, i) => ({
        groupId: `g${i}`,
        participantId: `g${i}-p000`,
      }))
      console.log(
        `balances.forUser, ${count} groups: ${await time(
          () =>
            new Request(
              `http://spl1t.test${trpcPath('groups.balances.forUser', { groups })}`,
            ),
        )}`,
      )
    },
    120_000,
  )

  bench(
    'a receipt photo of 1 MB',
    async () => {
      seedGroups(db.sqlite, [{ id: 'g', expenses: 3 }])
      const memory = memoryDocumentStore()
      const env = { RECEIPTS: memory.store }
      const photo = new Uint8Array(1024 * 1024).fill(7)
      photo.set([0xff, 0xd8, 0xff, 0xe0])
      let n = 0
      const upload = await time(
        () =>
          new Request(
            'http://spl1t.test/api/groups/g/documents?width=1000&height=800',
            {
              method: 'POST',
              // Every upload from another address: the limit is 60 an hour.
              headers: {
                'content-length': String(photo.byteLength),
                'cf-connecting-ip': `203.0.113.${n++}`,
              },
              body: photo,
              duplex: 'half',
            } as RequestInit,
          ),
        { handler: handleDocumentUpload, params: { groupId: 'g' }, env },
      )
      const docId = Array.from(memory.objects.keys())[0].split('/')[2]
      const view = await time(
        () => new Request(`http://spl1t.test/api/groups/g/documents/${docId}`),
        {
          handler: handleDocumentView,
          params: { groupId: 'g', docId },
          env,
        },
      )
      // In Node the bytes pass through this process, which is most of the
      // time here; on Workers the runtime pumps the stream.
      console.log(`upload: ${upload}\nview: ${view}`)
    },
    120_000,
  )

  it('is measured with BENCH=1', () => {
    expect(true).toBe(true)
  })
})
