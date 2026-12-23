import { d1Database, type SqlDatabase } from '@/lib/db/sql'
import type { D1Database } from '@cloudflare/workers-types'

export type { SqlDatabase, SqlStatement } from '@/lib/db/sql'

// The one thing shared by every request of an isolate: the binding is the
// same object for all of them. Everything that belongs to a single request
// (cookies, client address) lives in src/server/request-context.ts.
let current: { binding: D1Database; db: SqlDatabase } | undefined

/**
 * Hand over the D1 binding of the runtime. A Pages Function calls this with
 * `context.env.DB` at the start of every request.
 */
export function setD1Binding(binding: D1Database) {
  if (current?.binding === binding) return
  current = { binding, db: d1Database(binding) }
}

export async function getD1(): Promise<SqlDatabase> {
  if (!current) {
    throw new Error(
      'No D1 database: the DB binding was not passed to setD1Binding(). ' +
        'Check [[d1_databases]] in wrangler.toml; locally, start the app with npm run dev.',
    )
  }
  return current.db
}
