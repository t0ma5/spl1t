/**
 * @jest-environment node
 */
// Not a test of behaviour: a measurement, run by hand to choose
// BACKUP_SLICE_ROWS, RUN_STEPS and the sizes of the other jobs' steps.
//
//   BENCH=1 npx jest src/server/jobs.bench.test.ts
//
// It runs the nightly jobs over a database of several thousand expenses, a
// cron tick at a time, and times each run of the Worker without the time
// spent inside the database, which on Workers is waiting, not CPU. The
// buckets are in memory. "decode" is what the D1 binding adds on Workers:
// parsing the database's JSON answer, measured here on the parts a run
// wrote, which are that answer's rows.
jest.mock('nanoid', () => {
  let n = 0
  return { nanoid: () => `bj${String(++n).padStart(19, '0')}` }
})
jest.mock('../lib/db/client', () =>
  jest.requireActual('./api-test-helper').testD1Client(),
)

import { setDocumentStore } from '@/lib/documents'
import { runJobs } from '@/lib/jobs/run'
import { db, migrate } from '@/server/api-test-helper'
import { seedDocId, seedGroups } from '@/server/seed-test-db'
import { memoryBackupStore, memoryDocumentStore } from '@/server/test-stores'

const bench = process.env.BENCH ? it : it.skip

describe('cost of a run of the jobs Worker', () => {
  beforeEach(migrate)
  afterEach(() => setDocumentStore(null))

  bench(
    'a night over 9,000 expenses',
    async () => {
      const since = new Date()
      since.setUTCMonth(since.getUTCMonth() - 2, 1)
      since.setUTCHours(0, 0, 0, 0)
      seedGroups(db.sqlite, [
        { id: 'big', people: 6, expenses: 5000, documentEvery: 50 },
        { id: 'wide', people: 20, expenses: 600 },
        {
          id: 'gone',
          people: 4,
          expenses: 1500,
          documentEvery: 30,
          deletedAt: '2026-01-01T00:00:00.000Z',
        },
        ...Array.from({ length: 150 }, (_, i) => ({
          id: `g${String(i).padStart(3, '0')}`,
          expenses: 12,
          recurring: i % 5 === 0 ? 1 : 0,
          recurringSince: since.toISOString(),
        })),
      ])
      const receipts = memoryDocumentStore()
      const backups = memoryBackupStore()
      setDocumentStore(receipts.store)
      const old = '2026-01-01T00:00:00.000Z'
      for (const [group, count, every] of [
        ['big', 5000, 50],
        ['gone', 1500, 30],
      ] as const)
        for (let n = 0; n < count; n += every) {
          const docId = seedDocId(group, n)
          db.sqlite
            .prepare(
              'INSERT INTO receipt_files (group_id, doc_id, bytes, created_at) VALUES (?, ?, 1000, ?)',
            )
            .run(group, docId, old)
          receipts.objects.set(`receipts/${group}/${docId}`, {
            bytes: new Uint8Array(10),
            contentType: 'image/jpeg',
            uploadedAt: old,
          })
        }
      // Photos nothing refers to, for the orphan job.
      for (let n = 0; n < 700; n++) {
        const docId = seedDocId('orphan', n)
        db.sqlite
          .prepare(
            "INSERT INTO receipt_files (group_id, doc_id, bytes, created_at) VALUES ('big', ?, 1000, ?)",
          )
          .run(docId, old)
        receipts.objects.set(`receipts/big/${docId}`, {
          bytes: new Uint8Array(10),
          contentType: 'image/jpeg',
          uploadedAt: old,
        })
      }

      const now = new Date()
      const runs: {
        cpu: number
        ops: number
        decode: number
        steps: string
      }[] = []
      let nights = 0
      for (let tick = 0; tick < 3000; tick++) {
        const at = new Date(now.getTime() + tick * 5 * 60 * 1000)
        const puts = backups.counters.puts.length
        db.databaseMs = 0
        const before =
          db.queries + backups.counters.calls + receipts.counters.calls
        const start = performance.now()
        const result = await runJobs({ now: at, backups: backups.store })
        const cpu = performance.now() - start - db.databaseMs
        const ops =
          db.queries + backups.counters.calls + receipts.counters.calls - before
        // What this run got from the database for its backup slices.
        const answer = JSON.stringify({
          columns: ['j'],
          rows: backups.counters.puts
            .slice(puts)
            .map((key) => [backups.objects.get(key) ?? '']),
        })
        const started = performance.now()
        JSON.parse(answer)
        runs.push({
          cpu,
          ops,
          decode: performance.now() - started,
          steps: result.ran ? JSON.stringify(result.steps) : '',
        })
        if (result.ran && result.idle) {
          // The purge of a large group goes on the next night.
          nights += 1
          const left = (
            db.sqlite
              .prepare(
                "SELECT COUNT(*) AS n FROM expenses WHERE group_id = 'gone'",
              )
              .get() as { n: number }
          ).n
          if (left === 0 || nights > 30) break
          tick += 288
        }
      }
      // The first runs warm the JIT up.
      const warm = runs.slice(5)
      const sorted = (key: 'cpu' | 'ops' | 'decode') =>
        warm.map((run) => run[key]).sort((a, b) => a - b)
      const stats = (key: 'cpu' | 'ops' | 'decode', digits = 2) => {
        const values = sorted(key)
        return (
          `median ${values[Math.floor(values.length / 2)].toFixed(digits)}, ` +
          `p95 ${values[Math.floor(values.length * 0.95)].toFixed(digits)}, ` +
          `worst ${values[values.length - 1].toFixed(digits)}`
        )
      }
      const manifests = Array.from(backups.objects.keys()).filter((key) =>
        key.startsWith('manifests/'),
      )
      const first = JSON.parse(backups.objects.get(manifests[0])!) as {
        parts: number
        rows: Record<string, number>
      }
      const partSizes = Array.from(backups.objects.entries())
        .filter(([key]) => key.startsWith('parts/'))
        .map(([, text]) => text.length)
      console.log(
        `${runs.length} runs over ${nights} nights, ${manifests.length} backups\n` +
          `  CPU per run, ms: ${stats('cpu')}; the five worst ${sorted('cpu')
            .slice(-5)
            .map((ms) => ms.toFixed(2))
            .join(', ')}\n` +
          `  the worst run did ${
            warm.reduce((a, b) => (b.cpu > a.cpu ? b : a)).steps
          }\n` +
          `  decode per run, ms: ${stats('decode')}\n` +
          `  calls to D1 and R2 per run: ${stats('ops', 0)}\n` +
          `  first backup: ${first.parts} parts, largest ${(Math.max(...partSizes) / 1024).toFixed(0)} kB, ` +
          `rows ${JSON.stringify(first.rows)}`,
      )
      expect(Math.max(...runs.map((run) => run.ops))).toBeLessThan(50)
    },
    600_000,
  )

  it('is measured with BENCH=1', () => {
    expect(true).toBe(true)
  })
})
