import 'server-only'

import { d1Database, type SqlDatabase } from '@/lib/db/sql'
import type { D1Database } from '@cloudflare/workers-types'

export type { SqlDatabase, SqlStatement } from '@/lib/db/sql'

// On globalThis, not in a module variable: `next dev` loads this module once
// per bundle (instrumentation, routes), and all of them must see one binding.
const KEY = Symbol.for('spl1t.d1')
type Holder = { [KEY]?: { binding: D1Database; db: SqlDatabase } }

/**
 * Hand over the D1 binding of the runtime. A Pages Function calls this with
 * `context.env.DB` at the start of every request; `next dev` calls it once
 * from src/instrumentation.ts with wrangler's local D1.
 */
export function setD1Binding(binding: D1Database) {
  const holder = globalThis as Holder
  if (holder[KEY]?.binding === binding) return
  holder[KEY] = { binding, db: d1Database(binding) }
}

export async function getD1(): Promise<SqlDatabase> {
  const current = (globalThis as Holder)[KEY]
  if (!current) {
    throw new Error(
      'No D1 database: the DB binding was not passed to setD1Binding(). ' +
        'Check [[d1_databases]] in wrangler.toml; locally, start the app with npm run dev.',
    )
  }
  return current.db
}
