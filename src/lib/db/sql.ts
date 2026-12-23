import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'

export type SqlStatement = {
  bind(...values: unknown[]): SqlStatement
  first<T>(): Promise<T | null>
  all<T>(): Promise<{ results: T[] }>
  run(): Promise<{ meta: { changes: number } }>
}

export type SqlBatchResult = {
  results: unknown[]
  /** `rowsWritten` is what D1 counts, index entries and cascades included. */
  meta: { changes: number; rowsWritten?: number }
}

/**
 * The part of D1 the app uses. There is no interactive transaction on
 * purpose: D1 has none. A write that must be atomic is ONE `batch`, which D1
 * runs as one transaction (any failing statement rolls back all of it).
 */
export type SqlDatabase = {
  prepare(query: string): SqlStatement
  batch(stmts: SqlStatement[]): Promise<SqlBatchResult[]>
}

// D1 rejects `undefined`; the app passes it for optional columns.
function asValues(values: unknown[]): unknown[] {
  return values.map((value) => {
    if (
      value === null ||
      value === undefined ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value instanceof ArrayBuffer ||
      ArrayBuffer.isView(value)
    ) {
      return value ?? null
    }
    throw new Error(`Unsupported SQL bind value: ${typeof value}`)
  })
}

class D1Statement implements SqlStatement {
  constructor(readonly statement: D1PreparedStatement) {}

  bind(...values: unknown[]): SqlStatement {
    return new D1Statement(this.statement.bind(...asValues(values)))
  }

  first<T>(): Promise<T | null> {
    return this.statement.first<T>()
  }

  async all<T>(): Promise<{ results: T[] }> {
    const { results } = await this.statement.all<T>()
    return { results }
  }

  async run(): Promise<{ meta: { changes: number } }> {
    const { meta } = await this.statement.run()
    return { meta: { changes: meta.changes } }
  }
}

/** Wrap a D1 binding (`env.DB`). */
export function d1Database(binding: D1Database): SqlDatabase {
  return {
    prepare: (query) => new D1Statement(binding.prepare(query)),
    async batch(stmts) {
      if (stmts.length === 0) return []
      const results = await binding.batch(
        stmts.map((stmt) => (stmt as D1Statement).statement),
      )
      return results.map(({ results, meta }) => ({
        results: results ?? [],
        meta: { changes: meta.changes, rowsWritten: meta.rows_written },
      }))
    },
  }
}
