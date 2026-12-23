// The export file (JSON, and the CSV made from it) is built in the browser
// from pages of rows, like the statistics (src/lib/stats-rows.ts). The API
// loaded the whole group for it before: 11 ms of CPU for 230 expenses on
// Cloudflare, 119 ms for 5,000 in Node, and 10 are allowed.
//
// A page is one JSON text: {"v":mark,"m":more,"h":head,"r":[row, ...]}
// "h" (the group and its participants, as the file has them) comes with the
// first page of expenses only. An expense row is
//   [id, createdAt, expenseDate, title, categoryId, amount, originalAmount,
//    originalCurrency, conversionRate, isReimbursement, splitMode,
//    recurrenceRule, recurrenceInterval, recurrenceEndDate, notes,
//    [[participantId, amount]], [[participantId, shares]], [tagName],
//    [[id, url, width, height]]]
// and an activity row [id, time, activityType, participantId, expenseId,
// data]. The database writes the text of every row (json_array), children
// included; the Function joins the texts and never parses them.
import { encodeActivityCursor, encodeExpenseCursor } from '@/lib/db/list-cursor'
import { getCategoryById } from '@/lib/kv/categories'

/**
 * Rows per page. Measured with src/server/export-rows.bench.test.ts: a page
 * of 500 expenses of six people costs the Function about 2 ms, parsing the
 * database's answer included. An export row is three times a stats row
 * (notes, every id in full), so the page is short. A group of 10,000
 * expenses is 20 requests, one after the other.
 */
export const EXPORT_PAGE_SIZE = 500
/** Activities are one short row each. */
export const EXPORT_ACTIVITY_PAGE_SIZE = 1000

export type ExportPart = 'expenses' | 'activities'

export type ExportWireExpense = [
  id: string,
  createdAt: string,
  expenseDate: string,
  title: string,
  categoryId: number,
  amount: number,
  originalAmount: number | null,
  originalCurrency: string | null,
  /** As text with 17 digits: SQLite's JSON keeps only 15 of a number. */
  conversionRate: string | number | null,
  isReimbursement: number,
  splitMode: 'EVENLY' | 'BY_SHARES' | 'BY_PERCENTAGE' | 'BY_AMOUNT',
  recurrenceRule: string | null,
  recurrenceInterval: number | null,
  recurrenceEndDate: string | null,
  notes: string | null,
  paidBy: [participantId: string, amount: number][],
  paidFor: [participantId: string, shares: number][],
  tags: string[],
  documents: [id: string, url: string, width: number, height: number][],
]

export type ExportWireActivity = [
  id: string,
  time: string,
  activityType: string,
  participantId: string | null,
  expenseId: string | null,
  data: string | null,
]

/** The group's own fields of the export file, in the file's order. */
export type ExportHead = {
  exportVersion: 6
  id: string
  name: string
  information: string | null
  currency: string
  currencyCode: string | null
  defaultSplitMode: string
  fixedExpenseDateGroups: boolean
  participants: { id: string; name: string; paymentMethods: unknown[] }[]
}

/** What a repository reads for one page. */
export type ExportRowsPage = {
  /** As in the stats rows: pages with one mark are one state of the group. */
  mark: string
  /** The JSON text of one row each, newest first. */
  rows: string[]
}

type ExportWirePage<Row> = { v: string; m: number; h?: ExportHead; r: Row[] }

/** The answer of the API for a page; `null` is a missing or deleted group. */
export function encodeExportPage(
  page: ExportRowsPage | null,
  pageSize: number,
  head?: ExportHead,
): string {
  if (!page) return '{"v":"","m":0,"r":[]}'
  const more = page.rows.length >= pageSize ? 1 : 0
  const h = head ? `"h":${JSON.stringify(head)},` : ''
  // The rows are JSON already: joined, never parsed here.
  return `{"v":${JSON.stringify(page.mark)},"m":${more},${h}"r":[${page.rows.join(',')}]}`
}

function exportExpense(row: ExportWireExpense) {
  return {
    id: row[0],
    createdAt: new Date(row[1]),
    expenseDate: new Date(row[2]),
    title: row[3],
    category: getCategoryById(row[4]) ?? null,
    amount: row[5],
    originalAmount: row[6],
    originalCurrency: row[7],
    conversionRate: row[8] === null ? null : Number(row[8]),
    paidBy: row[15].map(([participantId, amount]) => ({
      participantId,
      amount,
    })),
    paidFor: row[16].map(([participantId, shares]) => ({
      participantId,
      shares,
    })),
    isReimbursement: row[9] === 1,
    splitMode: row[10],
    recurrenceRule: row[11] ?? 'NONE',
    recurrenceInterval: row[12] ?? 1,
    recurrenceEndDate: row[13] ?? null,
    notes: row[14],
    tags: row[17].slice().sort(),
    documents: row[18].map(([id, url, width, height]) => ({
      id,
      url,
      width,
      height,
    })),
  }
}

function exportActivity(row: ExportWireActivity) {
  return {
    time: new Date(row[1]),
    activityType: row[2],
    participantId: row[3],
    expenseId: row[4],
    data: row[5],
  }
}

export type GroupExport = ExportHead & {
  expenses: ReturnType<typeof exportExpense>[]
  activities: ReturnType<typeof exportActivity>[]
}

/** The group is deleted, or does not exist. */
export class ExportNotFoundError extends Error {}

/** Reads to start over this often when the group changes between pages. */
const EXPORT_LOAD_ATTEMPTS = 5

async function loadRows<Row>(
  fetchPage: (cursor?: string) => Promise<string>,
  cursorOf: (last: Row) => string,
  first: ExportWirePage<Row>,
): Promise<Row[] | null> {
  const rows = first.r
  let page = first
  while (page.m) {
    page = JSON.parse(
      await fetchPage(cursorOf(rows[rows.length - 1])),
    ) as ExportWirePage<Row>
    if (page.v !== first.v) return null
    for (const row of page.r) rows.push(row)
  }
  return rows
}

/**
 * The export file of a group, from every page of its rows. A file made of
 * pages read before and after a change could hold an expense twice or not at
 * all, so a page with another mark starts the read again. `JSON.stringify`
 * of the result is the file.
 */
export async function loadGroupExport(
  fetchPage: (part: ExportPart, cursor?: string) => Promise<string>,
): Promise<GroupExport> {
  for (let attempt = 0; attempt < EXPORT_LOAD_ATTEMPTS; attempt++) {
    const first = JSON.parse(
      await fetchPage('expenses'),
    ) as ExportWirePage<ExportWireExpense>
    if (!first.h) throw new ExportNotFoundError('Group not found')
    const expenses = await loadRows(
      (cursor) => fetchPage('expenses', cursor),
      (last) =>
        encodeExpenseCursor({
          expenseDate: last[2],
          createdAt: last[1],
          id: last[0],
        }),
      first,
    )
    if (!expenses) continue
    const firstActivities = JSON.parse(
      await fetchPage('activities'),
    ) as ExportWirePage<ExportWireActivity>
    if (firstActivities.v !== first.v) continue
    const activities = await loadRows(
      (cursor) => fetchPage('activities', cursor),
      (last) => encodeActivityCursor({ time: last[1], id: last[0] }),
      firstActivities,
    )
    if (!activities) continue

    const time = (date: Date) => date.getTime()
    return {
      ...first.h,
      // Oldest first, as the file always was. The sort is stable and the
      // pages come newest first, so equal dates keep the order they had.
      expenses: expenses
        .map(exportExpense)
        .sort(
          (a, b) =>
            time(a.expenseDate) - time(b.expenseDate) ||
            time(a.createdAt) - time(b.createdAt),
        ),
      activities: activities
        .map(exportActivity)
        .sort((a, b) => time(a.time) - time(b.time)),
    }
  }
  throw new Error('The group kept changing while it was exported.')
}

export function exportJsonFilename(now = new Date()) {
  return `Spliit Export - ${now.toISOString().split('T')[0]}.json`
}
