// Test helper: the D1 interface on node:sqlite, for tests that read and
// change the database synchronously between calls. d1.batch.test.ts runs the
// same repository on Miniflare's real D1.
import type { SqlBatchResult, SqlDatabase, SqlStatement } from '@/lib/db/sql'

// node:sqlite ships with Node 22+; @types/node here predates it.
export type DatabaseSync = {
  exec(sql: string): void
  prepare(sql: string): {
    get(...args: unknown[]): unknown
    all(...args: unknown[]): unknown[]
    run(...args: unknown[]): { changes: number | bigint }
  }
  close(): void
}
export const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => DatabaseSync
}

type SyncStatement = SqlStatement & { execute(): SqlBatchResult }

export function sqliteDatabase(current: () => DatabaseSync): SqlDatabase {
  const statement = (sql: string, args: unknown[] = []): SyncStatement => {
    const values = args.map((value) => (value === undefined ? null : value))
    const prepared = () => current().prepare(sql)
    return {
      bind: (...next) => statement(sql, next),
      first: async <T>() => (prepared().get(...values) as T) ?? null,
      all: async <T>() => ({ results: prepared().all(...values) as T[] }),
      run: async () => ({
        meta: { changes: Number(prepared().run(...values).changes) },
      }),
      execute: () => {
        const results = prepared().all(...values)
        const { n } = current().prepare('SELECT changes() AS n').get() as {
          n: number
        }
        return { results, meta: { changes: n } }
      },
    }
  }
  return {
    prepare: (sql) => statement(sql),
    // Like a D1 batch: one transaction, and a failing statement rolls back
    // all of it. No await inside, so two batches never interleave.
    batch: async (stmts) => {
      const sqlite = current()
      sqlite.exec('BEGIN')
      try {
        const results = stmts.map((stmt) => (stmt as SyncStatement).execute())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
}
