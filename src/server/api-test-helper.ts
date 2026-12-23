// Test helper: the API as a Pages Function would run it, on the real D1 SQL
// (migrations + d1 repository) in node:sqlite. The test file mocks
// '@/lib/db/client' with `testD1Client()`.
import type { SqlDatabase } from '@/lib/db/sql'
import {
  DatabaseSync,
  sqliteDatabase,
  type DatabaseSync as Sqlite,
} from '@/lib/db/sqlite-test-db'
import { ExportNotFoundError, loadGroupExport } from '@/lib/export-rows'
import { handleApi, type ApiEnv, type ApiEvent } from '@/server/handler'
import { TEST_PIN_SECRET } from '@/server/test-request'
import { handleTrpc } from '@/server/trpc'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import superjson from 'superjson'

export const db = {
  sqlite: undefined as unknown as Sqlite,
  /** Round trips to D1: a batch counts as one, like on Workers. */
  queries: 0,
  /** Let other requests run between the queries of one. */
  yieldBetweenQueries: false,
  /** Answer every write as D1 does once the day's rows are used up. */
  refuseWrites: false,
  /** Time spent inside the database, which is not CPU of the Function. */
  databaseMs: 0,
}

function timed<T>(run: () => T): T {
  const start = performance.now()
  const done = () => {
    db.databaseMs += performance.now() - start
  }
  const value = run()
  if (value instanceof Promise) return value.finally(done) as T
  done()
  return value
}

export function migrate() {
  db.sqlite = new DatabaseSync(':memory:')
  db.sqlite.exec('PRAGMA foreign_keys = ON')
  const dir = join(process.cwd(), 'migrations')
  for (const name of readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()) {
    db.sqlite.exec(readFileSync(join(dir, name), 'utf8'))
  }
  db.queries = 0
  db.yieldBetweenQueries = false
  db.refuseWrites = false
}

async function roundTrip(sql = 'batch') {
  db.queries++
  if (process.env.LOG_SQL)
    console.log(sql.replace(/[ \n]+/g, ' ').slice(0, 400))
  if (db.refuseWrites && /INSERT|UPDATE|DELETE/.test(sql)) {
    throw new Error(
      "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC).",
    )
  }
  if (db.yieldBetweenQueries) {
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 3))
  }
}

/** The module '@/lib/db/client' for a test: counts every round trip. */
export function testD1Client() {
  const inner = sqliteDatabase(() => db.sqlite)
  const counted = (
    statement: ReturnType<SqlDatabase['prepare']>,
    sql: string,
  ): ReturnType<SqlDatabase['prepare']> =>
    // A batch calls execute() of the helper's own statement: keep the object
    // and replace only what leaves for the database on its own.
    Object.assign(Object.create(statement), {
      sql,
      bind: (...values: unknown[]) => counted(statement.bind(...values), sql),
      first: async () => (await roundTrip(sql), timed(() => statement.first())),
      all: async () => (await roundTrip(sql), timed(() => statement.all())),
      run: async () => (await roundTrip(sql), timed(() => statement.run())),
    })
  const database: SqlDatabase = {
    prepare: (query) => counted(inner.prepare(query), query),
    batch: async (statements) => (
      await roundTrip(
        `batch: ${statements
          .map((statement) =>
            (statement as { sql?: string }).sql?.trim().slice(0, 40),
          )
          .join(' | ')}`,
      ),
      timed(() => inner.batch(statements))
    ),
  }
  return {
    getD1: async () => database,
    setD1Binding: () => undefined,
  }
}

export type CallOptions = {
  cookie?: string
  headers?: Record<string, string>
  https?: boolean
  env?: Partial<ApiEnv>
}

export type ApiResult<T = unknown> = {
  status: number
  response: Response
  /** The procedure's result. */
  data: T
  /** tRPC error code and message, when it failed. */
  error?: { code: string; message: string }
  /** `name=value` of every cookie the response set. */
  cookies: string[]
  body: string
}

const pending: Promise<unknown>[] = []

function event(request: Request, options: CallOptions): ApiEvent {
  return {
    request,
    env: { DB: {} as never, PIN_SECRET: TEST_PIN_SECRET, ...options.env },
    params: {},
    waitUntil: (promise) => {
      pending.push(promise)
    },
  }
}

function request(path: string, init: RequestInit, options: CallOptions) {
  const headers = new Headers(options.headers)
  if (options.cookie) headers.set('cookie', options.cookie)
  if (init.body) headers.set('content-type', 'application/json')
  return new Request(
    `${options.https ? 'https' : 'http'}://spl1t.test${path}`,
    { ...init, headers },
  )
}

async function result<T>(response: Response): Promise<ApiResult<T>> {
  // Work started with waitUntil is part of the request for a test.
  await Promise.all(pending.splice(0))
  const body = await response.clone().text()
  let data: unknown
  let error: ApiResult['error']
  try {
    const parsed = JSON.parse(body) as {
      result?: { data?: Parameters<typeof superjson.deserialize>[0] }
      error?: { json?: { message: string; data?: { code: string } } }
    }
    if (parsed?.result?.data) data = superjson.deserialize(parsed.result.data)
    if (parsed?.error?.json) {
      error = {
        code: parsed.error.json.data?.code ?? '',
        message: parsed.error.json.message,
      }
    }
  } catch {
    // Not JSON: the caller reads `body`.
  }
  return {
    status: response.status,
    response,
    data: data as T,
    error,
    cookies: response.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0]),
    body,
  }
}

export async function trpcRaw(
  path: string,
  init: RequestInit,
  options: CallOptions = {},
) {
  return result(
    await handleApi(event(request(path, init, options), options), handleTrpc),
  )
}

export async function query<T = any>(
  name: string,
  input: unknown,
  options: CallOptions = {},
): Promise<ApiResult<T>> {
  const encoded = encodeURIComponent(JSON.stringify(superjson.serialize(input)))
  return (await trpcRaw(
    `/api/trpc/${name}?input=${encoded}`,
    { method: 'GET' },
    options,
  )) as ApiResult<T>
}

export async function mutate<T = any>(
  name: string,
  input: unknown,
  options: CallOptions = {},
): Promise<ApiResult<T>> {
  return (await trpcRaw(
    `/api/trpc/${name}`,
    { method: 'POST', body: JSON.stringify(superjson.serialize(input)) },
    options,
  )) as ApiResult<T>
}

/** A route that is not tRPC (the receipt photos), with its path parameters. */
export async function callRoute(
  handler: (event: ApiEvent) => Promise<Response>,
  request: Request,
  params: Record<string, string>,
  options: CallOptions = {},
) {
  return result(
    await handleApi({ ...event(request, options), params }, handler),
  )
}

/** The export file of a group, as the browser gets it. */
export type ExportedGroup = {
  participants: { id: string; name: string }[]
  expenses: {
    id: string
    title: string
    amount: number
    tags: string[]
    paidBy: { participantId: string; amount: number }[]
  }[]
  activities: { expenseId: string | null; participantId: string | null }[]
}

/**
 * The export file as the browser builds it: every page of rows through the
 * API, put together by `loadGroupExport`. `status` is 200, or the status of
 * the page that was refused.
 */
export async function exportJson(groupId: string, options: CallOptions = {}) {
  let refused: ApiResult | undefined
  let requests = 0
  let body = ''
  try {
    body = JSON.stringify(
      await loadGroupExport(async (part, cursor) => {
        requests += 1
        const page = await query<string>(
          'groups.export.rows',
          { groupId, part, cursor },
          options,
        )
        if (page.status !== 200) {
          refused = page
          throw new Error(page.error?.message)
        }
        return page.data
      }),
    )
  } catch (error) {
    if (!refused && !(error instanceof ExportNotFoundError)) throw error
  }
  return {
    status: refused ? refused.status : body ? 200 : 404,
    body: refused ? refused.body : body,
    /** API calls the file took. */
    requests,
    /** The parsed file; only when the status is 200. */
    group: () => JSON.parse(body) as ExportedGroup,
  }
}

/** D1 round trips of one call. */
export async function countQueries<T>(call: () => Promise<T>) {
  const before = db.queries
  const value = await call()
  return { value, queries: db.queries - before }
}

export async function createTestGroup(
  name = 'Trip',
  options: CallOptions = {},
) {
  const created = await mutate<{ groupId: string }>(
    'groups.create',
    {
      groupFormValues: {
        name,
        currency: '€',
        currencyCode: 'EUR',
        participants: [{ name: 'Ada' }, { name: 'Bob' }],
      },
    },
    options,
  )
  const groupId = created.data.groupId
  const { data } = await query('groups.get', { groupId }, options)
  const participants = data.group.participants as { id: string; name: string }[]
  return { groupId, ada: participants[0].id, bob: participants[1].id }
}

export function groupForm(
  group: { ada: string; bob: string },
  overrides: Record<string, unknown> = {},
) {
  return {
    name: 'Trip',
    currency: '€',
    currencyCode: 'EUR',
    participants: [
      { id: group.ada, name: 'Ada' },
      { id: group.bob, name: 'Bob' },
    ],
    ...overrides,
  }
}

export function expenseForm(
  group: { ada: string; bob: string },
  overrides: Record<string, unknown> = {},
) {
  return {
    expenseDate: new Date('2026-01-01'),
    title: 'Dinner',
    category: 0,
    amount: 1000,
    paidBy: [{ participant: group.ada, amount: 1000 }],
    paidFor: [
      { participant: group.ada, shares: 1 },
      { participant: group.bob, shares: 1 },
    ],
    splitMode: 'EVENLY',
    saveDefaultSplittingOptions: false,
    isReimbursement: false,
    documents: [],
    recurrenceRule: 'NONE',
    ...overrides,
  }
}

export const TEST_PIN = '246810'

/** Set a PIN on a group that has none; the cookie that unlocks it. */
export async function setPin(group: {
  groupId: string
  ada: string
  bob: string
}) {
  const updated = await mutate('groups.update', {
    groupId: group.groupId,
    groupFormValues: groupForm(group, { newPin: TEST_PIN }),
  })
  if (updated.status !== 200) throw new Error(`setPin: ${updated.body}`)
  return updated.cookies[0]
}
