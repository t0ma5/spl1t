/**
 * @jest-environment node
 */
import { getD1, setD1Binding } from '@/lib/db/client'

type Binding = Parameters<typeof setD1Binding>[0]

function fakeBinding() {
  const bound: unknown[][] = []
  const statement = {
    bind: (...values: unknown[]) => {
      bound.push(values)
      return statement
    },
    first: async () => ({ ok: 1 }),
    all: async () => ({ results: [{ ok: 1 }], meta: { changes: 0 } }),
    run: async () => ({ results: [], meta: { changes: 2 } }),
  }
  const binding = {
    prepare: () => statement,
    batch: async (stmts: unknown[]) =>
      stmts.map(() => ({ results: undefined, meta: { changes: 1 } })),
  }
  return { binding: binding as unknown as Binding, bound }
}

describe('getD1', () => {
  it('says what is missing when no binding was passed', async () => {
    await expect(getD1()).rejects.toThrow(/No D1 database.*setD1Binding/)
  })

  it('runs on the binding it was given', async () => {
    const { binding, bound } = fakeBinding()
    setD1Binding(binding)
    const db = await getD1()

    // D1 rejects undefined, so it is bound as NULL.
    const statement = db.prepare('SELECT ?').bind('a', undefined, 3)
    expect(bound).toEqual([['a', null, 3]])
    expect(await statement.first()).toEqual({ ok: 1 })
    expect(await statement.run()).toEqual({ meta: { changes: 2 } })
    expect(await db.batch([statement, statement])).toEqual([
      { results: [], meta: { changes: 1 } },
      { results: [], meta: { changes: 1 } },
    ])
    expect(() => db.prepare('SELECT ?').bind({})).toThrow(
      /Unsupported SQL bind value/,
    )

    // The same binding again keeps the wrapper; a new one replaces it.
    setD1Binding(binding)
    expect(await getD1()).toBe(db)
    setD1Binding(fakeBinding().binding)
    expect(await getD1()).not.toBe(db)
  })
})
