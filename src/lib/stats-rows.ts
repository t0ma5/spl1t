// The rows the browser computes a group's statistics from, and how they
// travel. The API only reads and passes them on: with 300 expenses the
// statistics cost a Function 11 ms of CPU (22 at worst), and 10 are allowed.
//
// A page is one JSON text:
//   {"v":mark,"m":more,"p":[[ref,id,name]],"t":[[ref,id,name]],
//    "r":[[amount,rule,interval]],"e":[expense, ...]}
// "p" (participants, in group order), "t" (tags) and "r" (active recurring
// expenses) come with the first page only. An expense is
//   [id, expenseDate, createdAt, title, categoryId, amount, isReimbursement,
//    splitMode, [[participant, amount]], [[participant, shares]], [tag]]
// where a participant or tag is its `ref` in the header, and a participant
// that is not in the group its id as text. The database builds the text of
// every expense itself (json_array), so the Function neither loads the
// children of an expense nor walks them to serialize the answer.
import { encodeExpenseCursor } from '@/lib/db/list-cursor'
import { getCategoryById } from '@/lib/kv/categories'
import { RecurrenceRule, SplitMode } from '@/lib/kv/types'
import type { StatsExpense } from '@/lib/totals'

/**
 * Expenses per page. Measured with src/server/stats-rows.bench.test.ts: a
 * page costs the Function about 0.5 ms plus 1.3 ms per 1,000 expenses (half
 * of it reading the database's answer), so 1.7 ms here, 2.5 ms when every
 * expense has a long title. 2,000 a page measured 3.2 ms and 5,000 7.2 ms,
 * too close to the 10 ms a request may use, also because a tRPC batch can
 * put a second call in the same request. The largest group (10,000 expenses)
 * is 10 requests, one after the other.
 */
export const STATS_PAGE_SIZE = 1000

/** Split modes by their number on the wire. */
export const STATS_SPLIT_MODES: SplitMode[] = [
  SplitMode.EVENLY,
  SplitMode.BY_SHARES,
  SplitMode.BY_PERCENTAGE,
  SplitMode.BY_AMOUNT,
]

type Ref = number | string

export type StatsWireExpense = [
  id: string,
  expenseDate: string,
  createdAt: string,
  title: string,
  categoryId: number,
  amount: number,
  isReimbursement: number,
  splitMode: number | string,
  paidBy: [participant: Ref, amount: number][],
  paidFor: [participant: Ref, shares: number][],
  tags: number[],
]

export type StatsWireHeader = {
  participants: [ref: number, id: string, name: string][]
  tags: [ref: number, id: string, name: string][]
  recurring: [amount: number, rule: string, interval: number][]
}

/** What a repository reads for one page. */
export type StatsRowsPage = {
  /**
   * Changes with every write to the group that changes its statistics. Pages
   * with the same mark are parts of one state of the group.
   */
  mark: string
  /** The JSON text of one `StatsWireExpense` each, newest first. */
  expenses: string[]
  header?: StatsWireHeader
}

type StatsWirePage = {
  v: string
  m: number
  p?: StatsWireHeader['participants']
  t?: StatsWireHeader['tags']
  r?: StatsWireHeader['recurring']
  e: StatsWireExpense[]
}

/** The answer of the API for a page; `null` is a missing or deleted group. */
export function encodeStatsPage(
  page: StatsRowsPage | null,
  pageSize: number,
): string {
  if (!page) return '{"v":"","m":0,"p":[],"t":[],"r":[],"e":[]}'
  const { header } = page
  const head = header
    ? `"p":${JSON.stringify(header.participants)},"t":${JSON.stringify(
        header.tags,
      )},"r":${JSON.stringify(header.recurring)},`
    : ''
  const more = page.expenses.length >= pageSize ? 1 : 0
  // The expenses are JSON already: joined, never parsed here.
  return `{"v":${JSON.stringify(page.mark)},"m":${more},${head}"e":[${page.expenses.join(',')}]}`
}

export type GroupStatsData = {
  /** In the order of the group. */
  participants: { id: string; name: string }[]
  /** Every expense of the group, newest first. */
  expenses: StatsExpense[]
  /** The current occurrence of every active recurring series. */
  recurring: {
    amount: number
    recurrenceRule: RecurrenceRule
    recurrenceInterval: number
    isReimbursement: boolean
  }[]
}

const byId = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0

function decodeStats(
  first: StatsWirePage,
  rows: StatsWireExpense[],
): GroupStatsData {
  const participants = new Map(
    (first.p ?? []).map(([ref, id, name]) => [ref, { id, name }]),
  )
  const tags = new Map(
    (first.t ?? []).map(([ref, id, name]) => [ref, { id, name }]),
  )
  const participant = (ref: Ref) =>
    (typeof ref === 'number' ? participants.get(ref) : undefined) ?? {
      id: String(ref),
      name: 'Unknown',
    }

  return {
    participants: Array.from(participants.values()),
    expenses: rows.map((row) => ({
      id: row[0],
      expenseDate: new Date(row[1]),
      createdAt: new Date(row[2]),
      title: row[3],
      category: getCategoryById(row[4]) ?? null,
      amount: row[5],
      isReimbursement: row[6] === 1,
      splitMode:
        typeof row[7] === 'number'
          ? (STATS_SPLIT_MODES[row[7]] ?? SplitMode.EVENLY)
          : (row[7] as SplitMode),
      // By participant id: the order the server used to hand them out in.
      paidBy: row[8]
        .map(([ref, amount]) => ({ ...participant(ref), amount }))
        .sort(byId),
      paidFor: row[9]
        .map(([ref, shares]) => ({ shares, participant: participant(ref) }))
        .sort((a, b) => byId(a.participant, b.participant)),
      tags: row[10]
        .flatMap((ref) => {
          const tag = tags.get(ref)
          return tag ? [tag] : []
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    })),
    recurring: (first.r ?? []).map(([amount, rule, interval]) => ({
      amount,
      recurrenceRule: rule as RecurrenceRule,
      recurrenceInterval: interval,
      isReimbursement: false,
    })),
  }
}

/** Reads to start over this often when the group changes between pages. */
const STATS_LOAD_ATTEMPTS = 5

/**
 * Every page of a group, decoded. Totals over pages read before and after a
 * change would be wrong (an expense moved to another date counts twice or
 * not at all), so a page with another mark starts the read again. Nothing is
 * returned before the last page is in.
 */
export async function loadGroupStats(
  fetchPage: (cursor?: string) => Promise<string>,
): Promise<GroupStatsData> {
  for (let attempt = 0; attempt < STATS_LOAD_ATTEMPTS; attempt++) {
    const first = JSON.parse(await fetchPage()) as StatsWirePage
    const rows = first.e
    let page = first
    while (page.m) {
      const last = rows[rows.length - 1]
      page = JSON.parse(
        await fetchPage(
          encodeExpenseCursor({
            expenseDate: last[1],
            createdAt: last[2],
            id: last[0],
          }),
        ),
      ) as StatsWirePage
      if (page.v !== first.v) break
      for (const row of page.e) rows.push(row)
    }
    if (page.v === first.v) return decodeStats(first, rows)
  }
  throw new Error('The group kept changing while its statistics were read.')
}
