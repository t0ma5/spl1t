// The jobs Worker: its cron calls `scheduled`, which does one small slice of
// the daily jobs (src/lib/jobs/run.ts). No `fetch` handler: it serves no
// requests.
import { setD1Binding } from '@/lib/db/client'
import { setDocumentStore } from '@/lib/documents'
import type { BackupStore } from '@/lib/jobs/backup'
import { runJobs } from '@/lib/jobs/run'
import { documentStoreOf } from '@/server/r2-documents'
import type { D1Database, R2Bucket } from '@cloudflare/workers-types'

type Env = {
  DB: D1Database
  RECEIPTS?: R2Bucket
  BACKUPS?: R2Bucket
}

/** The private bucket of the backups. */
function backupStore(bucket: R2Bucket): BackupStore {
  return {
    async put(key, text) {
      await bucket.put(key, text, {
        httpMetadata: { contentType: 'application/json' },
      })
    },
    async delete(keys) {
      await bucket.delete(keys)
    },
    async list({ prefix, delimiter, cursor, limit }) {
      const page = await bucket.list({ prefix, delimiter, cursor, limit })
      return {
        keys: page.objects.map((object) => object.key),
        prefixes: page.delimitedPrefixes,
        cursor: page.truncated ? page.cursor : undefined,
      }
    },
  }
}

const jobsWorker = {
  async scheduled(
    _controller: unknown,
    env: Env,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ) {
    setD1Binding(env.DB)
    setDocumentStore(documentStoreOf(env.RECEIPTS))
    const run = runJobs({
      backups: env.BACKUPS ? backupStore(env.BACKUPS) : null,
    }).then((result) => console.log('jobs', JSON.stringify(result)))
    ctx.waitUntil(run)
    await run
  },
}

export default jobsWorker
