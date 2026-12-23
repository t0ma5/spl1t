import { IMPORT_MAX_ACTIVITIES, importRows } from '@/lib/daily-limits'
import {
  IMPORT_CHUNK_ACTIVITIES,
  IMPORT_CHUNK_MAX_DOCUMENTS,
  IMPORT_CHUNK_MAX_EXPENSES,
  IMPORT_CHUNK_WEIGHT,
  importExpenseWeight,
  type ImportChunkInput,
} from '@/lib/import-chunks'
import { randomId } from '@/lib/randomId'
import { groupImportSchema, type GroupImportValues } from '@/lib/schemas'
import type { ParsedTricountGroup } from '@/lib/tricount-import'
import type * as z from 'zod'

// Browser side of an import: the file is parsed and checked here, then sent
// to the API as start, chunks, finish (src/lib/import-chunks.ts).

// A receipt route of this app (src/lib/documents.ts, which is server code).
const OWN_RECEIPT =
  /^\/api\/groups\/[A-Za-z0-9_-]{1,64}\/documents\/[A-Za-z0-9_-]{21}$/

type ChunkExpense = NonNullable<ImportChunkInput['expenses']>[number]
type ChunkActivity = NonNullable<ImportChunkInput['activities']>[number]

/** The three API calls; the import button passes the tRPC client's. */
export type ImportApi = {
  start(input: {
    name: string
    information?: string | null
    currency: string
    currencyCode?: string | null
    defaultSplitMode?: GroupImportValues['defaultSplitMode']
    participants: { id: string; name: string; paymentMethods?: unknown }[]
    rows?: number
  }): Promise<{ groupId: string; participantIds: string[] }>
  chunk(input: ImportChunkInput): Promise<{ duplicate: boolean }>
  finish(input: {
    groupId: string
    chunks: number
  }): Promise<{ groupId: string; groupName: string }>
}

/**
 * A group parsed from a Tricount or Splitwise CSV, as the import file format,
 * checked by the same schema as a JSON import.
 */
export function parsedCsvGroupToImport(
  parsed: ParsedTricountGroup,
): z.ZodSafeParseResult<GroupImportValues> {
  return groupImportSchema.safeParse({
    name: parsed.name,
    currency: parsed.currency,
    currencyCode: parsed.currencyCode,
    participants: parsed.participants.map(({ id, name }) => ({ id, name })),
    expenses: parsed.expenses.map((expense) => ({
      id: expense.id,
      createdAt: expense.createdAt,
      expenseDate: expense.expenseDate,
      // The CSV formats have no title limit; this app's is 200.
      title: expense.title.slice(0, 200),
      category: { id: expense.categoryId },
      amount: expense.amount,
      originalAmount: expense.originalAmount,
      originalCurrency: expense.originalCurrency,
      conversionRate: expense.conversionRate,
      paidBy: (expense.paidBy ?? []).map(({ participantId, amount }) => ({
        participantId,
        amount,
      })),
      // By amount, a share of zero owes nothing.
      paidFor: expense.paidFor
        .filter(({ shares }) => shares !== 0)
        .map(({ participantId, shares }) => ({ participantId, shares })),
      isReimbursement: expense.isReimbursement,
      splitMode: expense.splitMode,
      recurrenceRule: expense.recurrenceRule,
      notes: expense.notes,
    })),
  })
}

/**
 * Cut a checked import into chunks. Participants get the ids the server made
 * at the start. Every expense gets a new id here, so that activities can
 * point at it and a file imported twice never reuses an id.
 */
export function planImportChunks(
  values: GroupImportValues,
  groupId: string,
  participantIds: string[],
): ImportChunkInput[] {
  const participantId = new Map(
    values.participants.map((participant, index) => [
      participant.id,
      participantIds[index],
    ]),
  )
  const mapParticipant = (id: string) => {
    const mapped = participantId.get(id)
    if (!mapped) throw new Error(`Unknown participant: ${id}`)
    return mapped
  }

  const expenseId = new Map<string, string>()
  const expenses: ChunkExpense[] = values.expenses.map((expense) => {
    const id = randomId()
    if (expense.id) expenseId.set(expense.id, id)
    const paidBy =
      expense.paidBy && expense.paidBy.length > 0
        ? expense.paidBy
        : expense.paidById
          ? [{ participantId: expense.paidById, amount: expense.amount }]
          : []
    return {
      id,
      createdAt: expense.createdAt,
      expenseDate: expense.expenseDate,
      title: expense.title,
      category: expense.category,
      amount: expense.amount,
      originalAmount: expense.originalAmount,
      originalCurrency: expense.originalCurrency,
      conversionRate: expense.conversionRate,
      paidBy: paidBy.map(({ participantId, amount }) => ({
        participantId: mapParticipant(participantId),
        amount,
      })),
      paidFor: expense.paidFor.map(({ participantId, shares }) => ({
        participantId: mapParticipant(participantId),
        shares,
      })),
      isReimbursement: expense.isReimbursement,
      splitMode: expense.splitMode,
      recurrenceRule: expense.recurrenceRule,
      recurrenceInterval: expense.recurrenceInterval,
      recurrenceEndDate: expense.recurrenceEndDate,
      notes: expense.notes,
      // The wire format carries names, like the export file.
      tags: expense.tags.map((tag) => tag.name),
      // Only this app's own receipts can be copied; the server checks that
      // this browser may read the group they are in.
      documents: expense.documents
        .filter((document) => OWN_RECEIPT.test(document.url))
        .slice(0, IMPORT_CHUNK_MAX_DOCUMENTS),
    }
  })

  // The newest entries, in the order of the file.
  const oldestKept = values.activities
    .map((activity) => activity.time.getTime())
    .sort((a, b) => b - a)[IMPORT_MAX_ACTIVITIES - 1]
  const keptActivities =
    oldestKept === undefined
      ? values.activities
      : values.activities
          .filter((activity) => activity.time.getTime() >= oldestKept)
          .slice(0, IMPORT_MAX_ACTIVITIES)
  const activities: ChunkActivity[] = keptActivities.map((activity) => ({
    time: activity.time,
    activityType: activity.activityType,
    participantId: activity.participantId
      ? (participantId.get(activity.participantId) ?? null)
      : null,
    expenseId: activity.expenseId
      ? (expenseId.get(activity.expenseId) ?? null)
      : null,
    data: activity.data,
  }))

  const chunks: ImportChunkInput[] = []
  let current: ChunkExpense[] = []
  let weight = 0
  const flush = () => {
    if (current.length === 0) return
    chunks.push({ groupId, index: chunks.length, expenses: current })
    current = []
    weight = 0
  }
  for (const expense of expenses) {
    const expenseWeight = importExpenseWeight(expense)
    if (
      current.length >= IMPORT_CHUNK_MAX_EXPENSES ||
      (current.length > 0 && weight + expenseWeight > IMPORT_CHUNK_WEIGHT)
    ) {
      flush()
    }
    current.push(expense)
    weight += expenseWeight
  }
  flush()
  // After the expenses, so the server can check the ids they point at.
  for (let i = 0; i < activities.length; i += IMPORT_CHUNK_ACTIVITIES) {
    chunks.push({
      groupId,
      index: chunks.length,
      activities: activities.slice(i, i + IMPORT_CHUNK_ACTIVITIES),
    })
  }
  return chunks
}

/** A tRPC error the server answered with: sending it again would not help. */
function isServerRefusal(error: unknown): boolean {
  const code = (error as { data?: { code?: string } } | null)?.data?.code
  return typeof code === 'string' && code !== 'INTERNAL_SERVER_ERROR'
}

const RETRY_DELAYS_MS = [500, 2000]

/**
 * A lost response is not a lost write: the server writes a chunk index once,
 * so every call of an import can be sent again.
 */
async function withRetry<T>(
  call: () => Promise<T>,
  delaysMs: number[],
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call()
    } catch (error) {
      if (isServerRefusal(error) || attempt >= delaysMs.length) throw error
      await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]))
    }
  }
}

/**
 * Send a checked import to the API. The group stays invisible until the last
 * call; if this stops half way, the server purges what arrived.
 */
export async function runGroupImport(
  values: GroupImportValues,
  api: ImportApi,
  options: {
    retryDelaysMs?: number[]
    onProgress?: (sent: number, total: number) => void
  } = {},
): Promise<{ groupId: string; groupName: string }> {
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS
  // Not retried: a second start would create a second group and count twice
  // against the import limit.
  const { groupId, participantIds } = await api.start({
    rows: importRows(values),
    name: values.name,
    information: values.information,
    currency: values.currency,
    currencyCode: values.currencyCode,
    defaultSplitMode: values.defaultSplitMode,
    participants: values.participants.map(({ id, name, paymentMethods }) => ({
      id,
      name,
      paymentMethods,
    })),
  })
  const chunks = planImportChunks(values, groupId, participantIds)
  for (const chunk of chunks) {
    await withRetry(() => api.chunk(chunk), delays)
    options.onProgress?.(chunk.index + 1, chunks.length)
  }
  return withRetry(() => api.finish({ groupId, chunks: chunks.length }), delays)
}
