import {
  groupRows,
  IMPORT_LIMIT,
  IMPORT_MAX_ACTIVITIES,
  IMPORT_MAX_EXPENSES,
  IMPORT_ROWS_PER_DAY,
  IMPORT_TOO_LARGE,
  importChunkRows,
} from '@/lib/daily-limits'
import { getRepository } from '@/lib/db'
import {
  copyDocumentToGroup,
  documentsConfigured,
  parseDocumentUrl,
  reserveReceiptWrite,
} from '@/lib/documents'
import { assertExportAccess } from '@/lib/group-access'
import { PENDING_CREATE_DELETED_AT } from '@/lib/group-lifecycle'
import {
  IMPORT_CHUNK_MAX_DOCUMENTS,
  IMPORT_CHUNK_MAX_WEIGHT,
  importExpenseWeight,
  type ImportChunkValues,
  type ImportStartValues,
} from '@/lib/import-chunks'
import { importRowsFit, reserveImportRows } from '@/lib/import-quota'
import { resolveCategoryId } from '@/lib/kv/categories'
import {
  SplitMode,
  type Activity,
  type Expense,
  type GroupDocument,
  type RecurrenceRule,
} from '@/lib/kv/types'
import { randomId } from '@/lib/randomId'
import { checkImportExpense, checkImportParticipants } from '@/lib/schemas'

/** A request the importing browser got wrong; the message is shown to it. */
export class ImportError extends Error {
  constructor(
    public code: 'BAD_REQUEST' | 'NOT_FOUND' | 'CONFLICT' | 'TOO_MANY_REQUESTS',
    message: string,
  ) {
    super(message)
  }
}

function toIsoDateOnly(date: Date): string {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  ).toISOString()
}

function firstIssue(
  check: (ctx: Parameters<typeof checkImportExpense>[3]) => void,
) {
  let found: string | null = null
  check({
    addIssue: ({ message, path }) => {
      found ??= `${path.join('.')}: ${message}`
    },
  })
  return found
}

/**
 * Step 1: create the group, invisible. It carries the "pending" mark of a
 * large create until it is finished, so nobody can open it, no chunk can be
 * added to any other group, and the cleanup purges it if the browser never
 * comes back. Returns the new participant ids, in the order they were sent.
 */
export async function startGroupImport(values: ImportStartValues) {
  const issue = firstIssue((ctx) =>
    checkImportParticipants(values.participants, ctx),
  )
  if (issue) throw new ImportError('BAD_REQUEST', issue)
  if (values.rows > IMPORT_ROWS_PER_DAY) {
    throw new ImportError('BAD_REQUEST', IMPORT_TOO_LARGE)
  }
  if (
    !(await importRowsFit(values.rows)) ||
    // The group itself; each chunk counts its own rows.
    !(await reserveImportRows(groupRows(values.participants.length)))
  ) {
    throw new ImportError('TOO_MANY_REQUESTS', IMPORT_LIMIT)
  }

  const groupId = randomId()
  const now = new Date().toISOString()
  const group: GroupDocument = {
    id: groupId,
    name: values.name,
    information: values.information ?? null,
    currency: values.currency,
    currencyCode: values.currencyCode || null,
    pinHash: null,
    defaultSplitMode:
      (values.defaultSplitMode as SplitMode | null | undefined) ??
      SplitMode.EVENLY,
    fixedExpenseDateGroups: false,
    version: 0,
    createdAt: now,
    lastActivityAt: now,
    lastSeenAt: now,
    deletedAt: PENDING_CREATE_DELETED_AT,
    participants: values.participants.map((participant) => ({
      id: randomId(),
      name: participant.name,
      groupId,
      paymentMethods: participant.paymentMethods ?? [],
    })),
    expenses: [],
    activities: [],
  }
  await getRepository().create(group)
  return {
    groupId,
    participantIds: group.participants.map((participant) => participant.id),
  }
}

function chunkExpenses(
  groupId: string,
  chunk: ImportChunkValues,
  participantIds: ReadonlySet<string>,
): Expense[] {
  const seen = new Set<string>()
  let weight = 0
  return chunk.expenses.map((expense, index) => {
    if (seen.has(expense.id)) {
      throw new ImportError('BAD_REQUEST', `expenses.${index}.id: duplicate`)
    }
    seen.add(expense.id)
    weight += importExpenseWeight(expense)
    if (weight > IMPORT_CHUNK_MAX_WEIGHT) {
      throw new ImportError('BAD_REQUEST', 'Chunk too large')
    }
    const issue = firstIssue((ctx) =>
      checkImportExpense(expense, index, participantIds, ctx),
    )
    if (issue) throw new ImportError('BAD_REQUEST', issue)

    const paidBy =
      expense.paidBy && expense.paidBy.length > 0
        ? expense.paidBy
        : [{ participantId: expense.paidById!, amount: expense.amount }]
    return {
      id: expense.id,
      groupId,
      expenseDate: toIsoDateOnly(expense.expenseDate),
      title: expense.title,
      categoryId: resolveCategoryId(expense.category),
      amount: expense.amount,
      originalAmount: expense.originalAmount ?? null,
      originalCurrency: expense.originalCurrency ?? null,
      conversionRate: expense.conversionRate ?? null,
      paidBy: paidBy.map(({ participantId, amount }) => ({
        expenseId: expense.id,
        participantId,
        amount,
      })),
      isReimbursement: expense.isReimbursement,
      splitMode: expense.splitMode as SplitMode,
      createdAt: expense.createdAt.toISOString(),
      notes: expense.notes ?? null,
      tags: expense.tags,
      recurrenceInterval: expense.recurrenceInterval,
      recurrenceEndDate: expense.recurrenceEndDate ?? null,
      recurrenceRule: (expense.recurrenceRule as RecurrenceRule | null) ?? null,
      paidFor: expense.paidFor.map(({ participantId, shares }) => ({
        expenseId: expense.id,
        participantId,
        shares,
      })),
      // Filled in by copyChunkDocuments: receipts are copied, not shared.
      documents: [],
      // An imported series does not keep recurring, as before.
      recurringExpenseLink: null,
    }
  })
}

/**
 * Copy the receipt photos of a chunk into the new group. Only photos of this
 * app are copied, and only out of a group this request may read: an export
 * file names the photos of its group, and a made-up file could name those
 * of any other. Anything else (old S3 links, a deleted group, no room left)
 * is dropped: the expenses matter more than their photos.
 */
async function copyChunkDocuments(
  chunk: ImportChunkValues,
  expenses: Expense[],
) {
  if (!documentsConfigured()) return
  let budget = IMPORT_CHUNK_MAX_DOCUMENTS
  const readable = new Map<string, boolean>()
  for (let index = 0; index < chunk.expenses.length; index++) {
    for (const document of chunk.expenses[index].documents) {
      if (budget <= 0) return
      const source = parseDocumentUrl(document.url)
      if (!source) continue
      let allowed = readable.get(source.groupId)
      if (allowed === undefined) {
        allowed = await assertExportAccess(source.groupId)
        readable.set(source.groupId, allowed)
      }
      if (!allowed) continue
      budget -= 1
      if (!(await reserveReceiptWrite(chunk.groupId))) return
      const id = randomId()
      const url = await copyDocumentToGroup(document.url, chunk.groupId, id)
      if (!url) continue
      expenses[index].documents.push({
        id,
        url,
        width: document.width,
        height: document.height,
        expenseId: expenses[index].id,
      })
    }
  }
}

/**
 * Step 2, repeated: add rows to a pending import. The group version counts
 * the chunks, so chunk `index` is written exactly once however often it is
 * sent: a retry after a lost response finds the version already past it.
 */
export async function appendGroupImportChunk(chunk: ImportChunkValues) {
  const repository = getRepository()
  const inChunk = new Set(chunk.expenses.map((expense) => expense.id))
  // An activity may point at an expense of an earlier chunk.
  const earlierExpenseIds = Array.from(
    new Set(
      chunk.activities.flatMap(({ expenseId }) =>
        expenseId && !inChunk.has(expenseId) ? [expenseId] : [],
      ),
    ),
  )
  const state = await repository.getImportState(
    chunk.groupId,
    earlierExpenseIds,
  )
  if (!state) {
    throw new ImportError(
      'NOT_FOUND',
      'Import not found. It may have been idle for too long; start again.',
    )
  }
  if (state.deletedAt !== PENDING_CREATE_DELETED_AT) {
    throw new ImportError('CONFLICT', 'This import is already finished.')
  }
  if (chunk.index < state.version) return { duplicate: true }
  if (chunk.index > state.version) {
    throw new ImportError(
      'CONFLICT',
      `Chunk ${chunk.index} came before chunk ${state.version}.`,
    )
  }
  if (
    state.expenseCount + chunk.expenses.length > IMPORT_MAX_EXPENSES ||
    state.activityCount + chunk.activities.length > IMPORT_MAX_ACTIVITIES
  ) {
    throw new ImportError('BAD_REQUEST', IMPORT_TOO_LARGE)
  }

  const participantIds = new Set(state.participantIds)
  const expenses = chunkExpenses(chunk.groupId, chunk, participantIds)
  // Counted here, not at the start: this is what is really written.
  if (!(await reserveImportRows(importChunkRows(chunk)))) {
    throw new ImportError('TOO_MANY_REQUESTS', IMPORT_LIMIT)
  }
  await copyChunkDocuments(chunk, expenses)
  const knownExpenseIds = new Set(state.knownExpenseIds)
  inChunk.forEach((id) => knownExpenseIds.add(id))
  const activities: Activity[] = chunk.activities.map((activity) => ({
    id: randomId(),
    groupId: chunk.groupId,
    time: activity.time.toISOString(),
    activityType: activity.activityType,
    // Ids from outside this import are dropped, as before.
    participantId:
      activity.participantId && participantIds.has(activity.participantId)
        ? activity.participantId
        : null,
    expenseId:
      activity.expenseId && knownExpenseIds.has(activity.expenseId)
        ? activity.expenseId
        : null,
    data: activity.data ?? null,
  }))

  const result = await repository.appendImportChunk(
    chunk.groupId,
    chunk.index,
    { expenses, activities, at: new Date().toISOString() },
  )
  if (result === 'ok') return { duplicate: false }

  // Lost the version: the same chunk sent twice at once, or the import was
  // finished or purged meanwhile.
  const after = await repository.getImportState(chunk.groupId)
  if (
    after?.deletedAt === PENDING_CREATE_DELETED_AT &&
    after.version > chunk.index
  ) {
    return { duplicate: true }
  }
  throw new ImportError('CONFLICT', 'The import changed. Start again.')
}

/**
 * Step 3: publish. `chunks` is how many were sent; with fewer written the
 * import is incomplete and stays invisible.
 */
export async function finishGroupImport(groupId: string, chunks: number) {
  const repository = getRepository()
  const result = await repository.publishImport(
    groupId,
    chunks,
    new Date().toISOString(),
  )
  const meta = await repository.getMeta(groupId)
  if (!meta) {
    throw new ImportError(
      'NOT_FOUND',
      'Import not found. It may have been idle for too long; start again.',
    )
  }
  if (result === 'conflict' && meta.deletedAt === PENDING_CREATE_DELETED_AT) {
    throw new ImportError(
      'CONFLICT',
      `The import is incomplete: ${meta.version ?? 0} of ${chunks} chunks arrived.`,
    )
  }
  // A conflict with the group visible is a retry of a finish that worked.
  // It tells no more about the group than groups.get does.
  return { groupId, groupName: meta.name }
}
