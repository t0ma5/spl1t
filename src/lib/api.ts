import 'server-only'

import {
  balancesFromRows,
  expenseOwedAmounts,
  sumExpenseBalances,
} from '@/lib/balance-ledger'
import type { Balances } from '@/lib/balances'
import { getRepository } from '@/lib/db'
import { encodeActivityCursor, encodeExpenseCursor } from '@/lib/db/list-cursor'
import {
  WRITE_RETRIES,
  type ActivityListCursor,
  type ExpenseListCursor,
  type GroupExpenseMutation,
  type GroupMeta,
} from '@/lib/db/repository'
import {
  copyDocumentToGroup,
  deleteDocumentBlobs,
  deleteGroupDocuments,
  documentPathname,
  documentsConfigured,
  isGroupDocumentUrl,
  parseDocumentUrl,
  readBlobSizes,
  receiptSpaceLeft,
  reserveReceiptWrite,
} from '@/lib/documents'
import {
  INACTIVITY_MONTHS,
  isInactive,
  isPastRecurrenceEnd,
  isSoftDeleteExpired,
  MAX_RECURRING_GENERATIONS_PER_RUN,
  monthsAgo,
  nextRecurringDate,
  PENDING_CREATE_DELETED_AT,
  SOFT_DELETE_GRACE_DAYS,
  usesAnchorDay,
} from '@/lib/group-lifecycle'
import { hashGroupPin, isLegacyPinHash, pinMatchesHash } from '@/lib/group-pin'
import {
  getCategoryById,
  resolveCategoryId,
  SEEDED_CATEGORIES,
} from '@/lib/kv/categories'
import {
  ActivityType,
  Expense,
  getExpensePaidBy,
  Group,
  GroupDocument,
  Participant,
  RecurrenceRule,
  RecurringExpenseLink,
  SplitMode,
  type Activity,
} from '@/lib/kv/types'
import { randomId } from '@/lib/randomId'
import {
  expenseDateIssue,
  ExpenseFormValues,
  GroupFormValues,
  GroupImportValues,
} from '@/lib/schemas'
import { parseSplitwiseCsv } from '@/lib/splitwise-import'
import { getExportTagNames } from '@/lib/tags'
import { parseTricountCsv } from '@/lib/tricount-import'
import { after } from 'next/server'

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value)
}

function toIsoDateOnly(date: Date): string {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  ).toISOString()
}

function participantById(
  participants: Participant[],
  participantId: string,
): Participant | undefined {
  return participants.find((p) => p.id === participantId)
}

function mapGroup(group: GroupMeta): Group {
  return {
    id: group.id,
    name: group.name,
    information: group.information,
    currency: group.currency,
    currencyCode: group.currencyCode,
    hasPin: Boolean(group.pinHash),
    defaultSplitMode: group.defaultSplitMode ?? null,
    fixedExpenseDateGroups: group.fixedExpenseDateGroups ?? false,
    createdAt: toDate(group.createdAt),
    lastActivityAt: group.lastActivityAt
      ? toDate(group.lastActivityAt)
      : toDate(group.createdAt),
    deletedAt: group.deletedAt ? toDate(group.deletedAt) : null,
    participants: group.participants,
  }
}

async function getGroupDocument(
  groupId: string,
): Promise<GroupDocument | null> {
  return getRepository().get(groupId)
}

async function persistGroup(
  group: GroupDocument,
  previous: GroupDocument,
  touchActivity = true,
) {
  if (touchActivity) {
    group.lastActivityAt = new Date().toISOString()
  }
  const expected = group.version ?? 0
  const result = await getRepository().save(group, expected, previous)
  if (result === 'conflict') {
    throw new ConflictError()
  }
}

class ConflictError extends Error {
  constructor() {
    super('This group was updated by someone else. Please retry.')
    this.name = 'ConflictError'
  }
}

/**
 * A group with its participants but no expenses or activities. Saving it with
 * itself as `previous` writes only meta, participant and new activity rows,
 * because the empty child lists diff to no change.
 */
async function getGroupMetaDocument(
  groupId: string,
): Promise<GroupDocument | null> {
  const meta = await getRepository().getMeta(groupId)
  return meta ? { ...meta, expenses: [], activities: [] } : null
}

async function withGroupWrite<T>(
  groupId: string,
  fn: (group: GroupDocument) => T | Promise<T>,
  options?: {
    touchActivity?: boolean
    allowDeleted?: boolean
    /** 'meta' skips loading expenses and activities. Default 'full'. */
    load?: 'meta' | 'full'
    /** Skip the write (and the version bump) when this returns false. */
    commit?: (value: T) => boolean
  },
): Promise<T> {
  const touchActivity = options?.touchActivity ?? true
  const allowDeleted = options?.allowDeleted ?? false
  const load = options?.load ?? 'full'
  let lastError: unknown
  for (let attempt = 0; attempt < WRITE_RETRIES; attempt++) {
    const group =
      load === 'meta'
        ? await getGroupMetaDocument(groupId)
        : await getGroupDocument(groupId)
    if (!group || group.deletedAt === PENDING_CREATE_DELETED_AT) {
      throw new Error(`Invalid group ID: ${groupId}`)
    }
    if (group.deletedAt && !allowDeleted) {
      throw new Error(`Invalid group ID: ${groupId}`)
    }
    try {
      const previous = structuredClone(group)
      const value = await fn(group)
      if (options?.commit && !options.commit(value)) return value
      await persistGroup(group, previous, touchActivity)
      return value
    } catch (error) {
      lastError = error
      if (!(error instanceof ConflictError)) throw error
    }
  }
  throw lastError instanceof Error ? lastError : new ConflictError()
}

async function withExpenseWrite<T>(
  groupId: string,
  fn: (
    meta: GroupMeta,
  ) =>
    | { value: T; mutation: GroupExpenseMutation }
    | Promise<{ value: T; mutation: GroupExpenseMutation }>,
): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < WRITE_RETRIES; attempt++) {
    const meta = await getRepository().getMeta(groupId)
    if (!meta || meta.deletedAt) {
      throw new Error(`Invalid group ID: ${groupId}`)
    }
    try {
      const { value, mutation } = await fn(meta)
      const result = await getRepository().mutateExpenses(
        groupId,
        meta.version ?? 0,
        {
          ...mutation,
          lastActivityAt: mutation.lastActivityAt ?? new Date().toISOString(),
        },
      )
      if (result === 'conflict') throw new ConflictError()
      return value
    } catch (error) {
      lastError = error
      if (!(error instanceof ConflictError)) throw error
    }
  }
  throw lastError instanceof Error ? lastError : new ConflictError()
}

/**
 * Record a read without delaying the response. A bare un-awaited promise can
 * be dropped once a serverless response is sent; `after` keeps the function
 * alive for it. Outside a request (tests, scripts) it just runs.
 */
function afterResponse(task: () => Promise<unknown>) {
  const run = () =>
    task().catch((error) => {
      console.error('after-response task failed', error)
    })
  try {
    after(run)
  } catch {
    void run()
  }
}

function touchLastSeen(groupId: string) {
  // Best effort: a missed bump only delays expiry bookkeeping.
  afterResponse(() =>
    getRepository().bumpLastSeen(groupId, new Date().toISOString()),
  )
}

function makeActivity(
  groupId: string,
  activityType: ActivityType,
  extra?: { participantId?: string; expenseId?: string; data?: string },
): Activity {
  return {
    id: randomId(),
    groupId,
    time: new Date().toISOString(),
    activityType,
    participantId: extra?.participantId ?? null,
    expenseId: extra?.expenseId ?? null,
    data: extra?.data ?? null,
  }
}

function assertParticipantsInGroup(
  participants: Participant[],
  expenseFormValues: ExpenseFormValues,
) {
  for (const participant of [
    ...expenseFormValues.paidBy.map((p) => p.participant),
    ...expenseFormValues.paidFor.map((p) => p.participant),
  ]) {
    if (!participants.some((item) => item.id === participant)) {
      throw new Error(`Invalid participant ID: ${participant}`)
    }
  }
}

/**
 * The acting participant is only a label on the activity row, sent by the
 * client. Keep it only if it belongs to the group.
 */
function actingParticipant(
  participants: Participant[],
  participantId: string | undefined,
): string | undefined {
  return participantId && participants.some((p) => p.id === participantId)
    ? participantId
    : undefined
}

function assertValidShares(expenseFormValues: ExpenseFormValues) {
  for (const { shares } of expenseFormValues.paidFor) {
    const value = Number(shares)
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error('Shares must be positive numbers')
    }
    // By-amount shares are minor units, like every other stored amount.
    if (expenseFormValues.splitMode === 'BY_AMOUNT') {
      assertIntegerMinorUnits(value, 'paidFor.shares')
    }
  }
}

function assertIntegerMinorUnits(amount: number, label: string) {
  if (!Number.isInteger(amount)) {
    throw new Error(`${label} must be an integer number of minor units`)
  }
}

function integerOriginalAmount(
  amount: number | null | undefined,
): number | null {
  if (amount == null) return null
  assertIntegerMinorUnits(amount, 'originalAmount')
  return amount
}

function appendActivity(
  group: GroupDocument,
  activityType: ActivityType,
  extra?: { participantId?: string; expenseId?: string; data?: string },
) {
  group.activities.unshift({
    id: randomId(),
    groupId: group.id,
    time: new Date().toISOString(),
    activityType,
    participantId: extra?.participantId ?? null,
    expenseId: extra?.expenseId ?? null,
    data: extra?.data ?? null,
  })
}

function buildExpenseFromForm(
  expenseFormValues: ExpenseFormValues,
  groupId: string,
  expenseId: string,
  existing?: Expense,
): Expense {
  const isCreateRecurrence =
    expenseFormValues.recurrenceRule !== RecurrenceRule.NONE

  let recurringExpenseLink: RecurringExpenseLink | null =
    existing?.recurringExpenseLink ?? null
  const formDate = toDate(expenseFormValues.expenseDate)
  const activeLink =
    existing?.recurringExpenseLink?.nextExpenseCreatedAt === null
      ? existing.recurringExpenseLink
      : null
  const dateChanged =
    existing != null &&
    toIsoDateOnly(formDate) !== toIsoDateOnly(toDate(existing.expenseDate))
  const ruleChanged =
    existing != null &&
    existing.recurrenceRule !== expenseFormValues.recurrenceRule
  // Omitted by an older client: keep what is stored.
  const recurrenceInterval = isCreateRecurrence
    ? (expenseFormValues.recurrenceInterval ??
      existing?.recurrenceInterval ??
      1)
    : 1
  const recurrenceEndDate = !isCreateRecurrence
    ? null
    : expenseFormValues.recurrenceEndDate === undefined
      ? (existing?.recurrenceEndDate ?? null)
      : expenseFormValues.recurrenceEndDate
  const intervalChanged =
    existing != null &&
    (existing.recurrenceInterval ?? 1) !== recurrenceInterval

  if (
    existing &&
    existing.recurrenceRule !== RecurrenceRule.NONE &&
    expenseFormValues.recurrenceRule === RecurrenceRule.NONE &&
    activeLink
  ) {
    recurringExpenseLink = null
  } else if (
    existing &&
    activeLink &&
    expenseFormValues.recurrenceRule !== RecurrenceRule.NONE &&
    (ruleChanged || dateChanged || intervalChanged)
  ) {
    const rule = expenseFormValues.recurrenceRule as RecurrenceRule
    // A new interval alone keeps the anchor: a series on the 31st may
    // currently sit on 28 February.
    const anchorDay = !usesAnchorDay(rule)
      ? null
      : ruleChanged || dateChanged
        ? formDate.getUTCDate()
        : (activeLink.anchorDay ?? formDate.getUTCDate())
    recurringExpenseLink = {
      ...activeLink,
      anchorDay,
      nextExpenseDate: nextRecurringDate(
        rule,
        formDate,
        anchorDay,
        recurrenceInterval,
      ).toISOString(),
    }
  } else if (
    (!existing || existing.recurrenceRule === RecurrenceRule.NONE) &&
    isCreateRecurrence &&
    !recurringExpenseLink
  ) {
    recurringExpenseLink = createPayloadForNewRecurringExpenseLink(
      expenseFormValues.recurrenceRule as RecurrenceRule,
      expenseFormValues.expenseDate,
      groupId,
      expenseId,
      recurrenceInterval,
    )
  }

  return {
    id: expenseId,
    groupId,
    expenseDate: toIsoDateOnly(expenseFormValues.expenseDate),
    title: expenseFormValues.title,
    categoryId: expenseFormValues.category,
    amount: expenseFormValues.amount,
    originalAmount: integerOriginalAmount(expenseFormValues.originalAmount),
    originalCurrency: expenseFormValues.originalCurrency || null,
    conversionRate: expenseFormValues.conversionRate ?? null,
    paidBy: expenseFormValues.paidBy.map((paidBy) => {
      const amount = Number(paidBy.amount)
      assertIntegerMinorUnits(amount, 'paidBy.amount')
      return {
        expenseId,
        participantId: paidBy.participant,
        amount,
      }
    }),
    isReimbursement: expenseFormValues.isReimbursement,
    splitMode: expenseFormValues.splitMode as SplitMode,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    notes: expenseFormValues.notes ?? null,
    recurrenceRule:
      (expenseFormValues.recurrenceRule as RecurrenceRule) ??
      RecurrenceRule.NONE,
    paidFor: expenseFormValues.paidFor.map((paidFor) => ({
      expenseId,
      participantId: paidFor.participant,
      shares: Number(paidFor.shares),
    })),
    documents: expenseFormValues.documents.map((document) => {
      // Only this group's own receipt routes: anything else would let a
      // client attach (and later delete) another group's photo, or embed an
      // outside URL.
      if (!isGroupDocumentUrl(document.url, groupId)) {
        throw new Error('Invalid document URL')
      }
      return {
        id: document.id,
        url: document.url,
        width: document.width,
        height: document.height,
        expenseId,
      }
    }),
    recurringExpenseLink,
    recurrenceInterval,
    recurrenceEndDate,
    // A series starts when an expense first recurs and keeps its id when
    // recurrence is turned off and on again (upstream #700).
    recurringSeriesId: isCreateRecurrence
      ? (existing?.recurringSeriesId ?? expenseId)
      : (existing?.recurringSeriesId ?? null),
    // Omitted by an older client: keep what is stored.
    tags:
      expenseFormValues.tags === undefined
        ? (existing?.tags ?? [])
        : expenseFormValues.tags.map(({ id, name }) => ({ id, name })),
  }
}

export async function createGroup(groupFormValues: GroupFormValues) {
  const id = randomId()
  const group: GroupDocument = {
    id,
    name: groupFormValues.name,
    information: groupFormValues.information ?? null,
    currency: groupFormValues.currency,
    currencyCode: groupFormValues.currencyCode || null,
    pinHash:
      groupFormValues.newPin && groupFormValues.newPin.length > 0
        ? await hashGroupPin(groupFormValues.newPin, id)
        : null,
    defaultSplitMode: groupFormValues.defaultSplitMode ?? SplitMode.EVENLY,
    fixedExpenseDateGroups: groupFormValues.fixedExpenseDateGroups ?? false,
    version: 0,
    createdAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    deletedAt: null,
    participants: groupFormValues.participants.map(
      ({ name, paymentMethods }) => ({
        id: randomId(),
        name,
        groupId: id,
        paymentMethods: paymentMethods ?? [],
      }),
    ),
    expenses: [],
    activities: [],
  }
  await getRepository().create(group)
  return mapGroup(group)
}

/** Create a new group from a Spliit JSON export (new IDs). */
export async function createGroupFromImport(importValues: GroupImportValues) {
  const groupId = randomId()
  const participantIdMap = new Map<string, string>()
  const expenseIdMap = new Map<string, string>()

  const participants = importValues.participants.map((participant) => {
    const newId = randomId()
    participantIdMap.set(participant.id, newId)
    return {
      id: newId,
      name: participant.name,
      groupId,
      paymentMethods: participant.paymentMethods ?? [],
    }
  })

  const expenses: Expense[] = importValues.expenses.map((expense) => {
    const expenseId = randomId()
    if (expense.id) expenseIdMap.set(expense.id, expenseId)

    const legacyPaidBy =
      expense.paidBy && expense.paidBy.length > 0
        ? expense.paidBy
        : expense.paidById
          ? [{ participantId: expense.paidById, amount: expense.amount }]
          : []

    const paidBy = legacyPaidBy.map(({ participantId, amount }) => {
      const mappedId = participantIdMap.get(participantId)
      if (!mappedId) {
        throw new Error(`Invalid paidBy participantId: ${participantId}`)
      }
      return {
        expenseId,
        participantId: mappedId,
        amount,
      }
    })
    if (paidBy.length === 0) {
      throw new Error('Expense is missing paidBy')
    }

    const categoryId = resolveCategoryId(expense.category)

    return {
      id: expenseId,
      groupId,
      expenseDate: toIsoDateOnly(expense.expenseDate),
      title: expense.title,
      categoryId,
      amount: expense.amount,
      originalAmount: expense.originalAmount ?? null,
      originalCurrency: expense.originalCurrency ?? null,
      conversionRate: expense.conversionRate ?? null,
      paidBy,
      isReimbursement: expense.isReimbursement,
      splitMode: expense.splitMode as SplitMode,
      createdAt: expense.createdAt.toISOString(),
      notes: expense.notes ?? null,
      tags: expense.tags,
      recurrenceInterval: expense.recurrenceInterval,
      recurrenceEndDate: expense.recurrenceEndDate ?? null,
      recurrenceRule: (expense.recurrenceRule as RecurrenceRule | null) ?? null,
      paidFor: expense.paidFor.map(({ participantId, shares }) => {
        const mappedId = participantIdMap.get(participantId)
        if (!mappedId) {
          throw new Error(`Invalid paidFor participantId: ${participantId}`)
        }
        return {
          expenseId,
          participantId: mappedId,
          shares,
        }
      }),
      // Filled in below: receipts are copied into the new group.
      documents: [],
      recurringExpenseLink: null,
    }
  })

  // Receipts from this app are copied into the new group's folder. Anything
  // else (old S3 links from upstream exports) cannot be shown under the CSP
  // and is dropped. Copies past the storage caps are dropped too: the
  // expenses matter more than their photos.
  const hasReceipts =
    documentsConfigured() &&
    importValues.expenses.some(({ documents }) =>
      documents?.some(({ url }) => parseDocumentUrl(url)),
    )
  const blobSizes = hasReceipts
    ? await readBlobSizes().catch(() => new Map<string, number>())
    : new Map<string, number>()
  let spaceLeft = receiptSpaceLeft(blobSizes, groupId)
  let documentBudget = MAX_IMPORTED_DOCUMENTS
  for (let index = 0; index < importValues.expenses.length; index++) {
    for (const document of importValues.expenses[index].documents ?? []) {
      if (documentBudget <= 0) break
      const source = parseDocumentUrl(document.url)
      const size =
        source && blobSizes.get(documentPathname(source.groupId, source.docId))
      if (size == null || size > spaceLeft) continue
      if (!(await reserveReceiptWrite(groupId))) {
        documentBudget = 0
        break
      }
      const id = randomId()
      const url = await copyDocumentToGroup(document.url, groupId, id)
      if (!url) continue
      documentBudget -= 1
      spaceLeft -= size
      expenses[index].documents.push({
        id,
        url,
        width: document.width,
        height: document.height,
        expenseId: expenses[index].id,
      })
    }
  }

  const activities = (importValues.activities ?? []).map((activity) => {
    const mappedParticipantId = activity.participantId
      ? (participantIdMap.get(activity.participantId) ?? null)
      : null
    const mappedExpenseId = activity.expenseId
      ? (expenseIdMap.get(activity.expenseId) ?? null)
      : null

    return {
      id: randomId(),
      groupId,
      time: activity.time.toISOString(),
      activityType:
        activity.activityType as (typeof ActivityType)[keyof typeof ActivityType],
      participantId: mappedParticipantId,
      expenseId: mappedExpenseId,
      data: activity.data ?? null,
    }
  })

  const group: GroupDocument = {
    id: groupId,
    name: importValues.name,
    information: importValues.information ?? null,
    currency: importValues.currency,
    currencyCode: importValues.currencyCode || null,
    pinHash: null,
    defaultSplitMode:
      (importValues.defaultSplitMode as SplitMode | null | undefined) ??
      SplitMode.EVENLY,
    fixedExpenseDateGroups: false,
    version: 0,
    createdAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    deletedAt: null,
    participants,
    expenses,
    activities,
  }

  await getRepository().create(group)
  return mapGroup(group)
}

/** Create a new group from a Tricount GDPR CSV export (new IDs). */
export async function createGroupFromTricountCsv(
  csvText: string,
  targetCurrencyCode?: string,
) {
  const parsed = await parseTricountCsv(csvText, targetCurrencyCode)
  const now = new Date().toISOString()
  const group: GroupDocument = {
    id: parsed.participants[0]?.groupId ?? randomId(),
    name: parsed.name,
    information: null,
    currency: parsed.currency,
    currencyCode: parsed.currencyCode,
    pinHash: null,
    defaultSplitMode: SplitMode.EVENLY,
    fixedExpenseDateGroups: false,
    version: 0,
    createdAt: now,
    lastActivityAt: now,
    lastSeenAt: now,
    deletedAt: null,
    participants: parsed.participants,
    expenses: parsed.expenses,
    activities: [],
  }

  // Keep participant/expense groupIds aligned if randomId above was used
  const groupId = group.id
  for (const participant of group.participants) {
    participant.groupId = groupId
  }
  for (const expense of group.expenses) {
    expense.groupId = groupId
  }

  await getRepository().create(group)
  return mapGroup(group)
}

/** Create a new group from a Splitwise CSV export (new IDs). */
export async function createGroupFromSplitwiseCsv(csvText: string) {
  const parsed = parseSplitwiseCsv(csvText)
  const now = new Date().toISOString()
  const group: GroupDocument = {
    id: parsed.participants[0]?.groupId ?? randomId(),
    name: parsed.name,
    information: null,
    currency: parsed.currency,
    currencyCode: parsed.currencyCode,
    pinHash: null,
    defaultSplitMode: SplitMode.EVENLY,
    fixedExpenseDateGroups: false,
    version: 0,
    createdAt: now,
    lastActivityAt: now,
    lastSeenAt: now,
    deletedAt: null,
    participants: parsed.participants,
    expenses: parsed.expenses,
    activities: [],
  }

  const groupId = group.id
  for (const participant of group.participants) {
    participant.groupId = groupId
  }
  for (const expense of group.expenses) {
    expense.groupId = groupId
  }

  await getRepository().create(group)
  return mapGroup(group)
}

const CLIENT_EXPENSE_ID = /^[A-Za-z0-9_-]{21}$/

/** Receipt copies per JSON import, so one import cannot run for minutes. */
const MAX_IMPORTED_DOCUMENTS = 200

export async function createExpense(
  expenseFormValues: ExpenseFormValues,
  groupId: string,
  participantId?: string,
  // The expense form mints this so the split it previews is the one saved
  // (the id seeds who takes the leftover minor unit). Omitted → server mint.
  expenseId?: string,
): Promise<Expense> {
  const id = expenseId ?? randomId()
  if (expenseId !== undefined && !CLIENT_EXPENSE_ID.test(expenseId)) {
    throw new Error('Invalid expense id')
  }
  // Inserts upsert on the global primary key. A reused id would overwrite
  // the existing row, including one in another group.
  if (await getRepository().expenseIdExists(id)) {
    throw new Error('Expense id already exists')
  }
  return withExpenseWrite(groupId, (meta) => {
    assertParticipantsInGroup(meta.participants, expenseFormValues)
    assertValidShares(expenseFormValues)
    const expense = buildExpenseFromForm(expenseFormValues, groupId, id)
    return {
      value: expense,
      mutation: {
        insertExpenses: [expense],
        insertActivities: [
          makeActivity(groupId, ActivityType.CREATE_EXPENSE, {
            participantId: actingParticipant(meta.participants, participantId),
            expenseId: id,
            data: expenseFormValues.title,
          }),
        ],
      },
    }
  })
}

export async function deleteExpense(
  groupId: string,
  expenseId: string,
  participantId?: string,
) {
  const removed = await withExpenseWrite(groupId, async (meta) => {
    const existingExpense = await getRepository().getExpense(groupId, expenseId)
    return {
      value: existingExpense?.documents ?? [],
      mutation: {
        deleteExpenseIds: existingExpense ? [expenseId] : [],
        insertActivities: [
          makeActivity(groupId, ActivityType.DELETE_EXPENSE, {
            participantId: actingParticipant(meta.participants, participantId),
            expenseId,
            data: existingExpense?.title,
          }),
        ],
      },
    }
  })
  if (removed.length > 0) {
    afterResponse(() => deleteDocumentBlobs(removed.map((d) => d.url)))
  }
}

export async function getGroupExpensesParticipants(groupId: string) {
  return getRepository().listExpenseParticipantIds(groupId)
}

export async function getGroups(groupIds: string[]) {
  const summaries = await getRepository().listSummaries(groupIds)
  const visible = summaries.filter((group) => !group.deletedAt)
  const { isGroupUnlocked } = await import('@/lib/group-access')
  return Promise.all(
    visible.map(async (group) => {
      const locked =
        Boolean(group.pinHash) &&
        !(await isGroupUnlocked(group.id, group.pinHash))
      return {
        id: group.id,
        name: group.name,
        information: locked ? null : group.information,
        currency: group.currency,
        currencyCode: group.currencyCode,
        createdAt: toDate(group.createdAt).toISOString(),
        _count: { participants: group.participantCount },
      }
    }),
  )
}

export async function updateExpense(
  groupId: string,
  expenseId: string,
  expenseFormValues: ExpenseFormValues,
  participantId?: string,
) {
  let droppedDocumentUrls: string[] = []
  const result = await withExpenseWrite(groupId, async (meta) => {
    const existingExpense = await getRepository().getExpense(groupId, expenseId)
    if (!existingExpense) throw new Error(`Invalid expense ID: ${expenseId}`)
    // An imported expense may be older than the form allows. It stays
    // editable as long as its date is left alone.
    if (
      expenseDateIssue(
        toDate(expenseFormValues.expenseDate),
        toDate(existingExpense.expenseDate).toISOString().slice(0, 10),
      )
    ) {
      throw new Error('Expense date out of range')
    }
    assertParticipantsInGroup(meta.participants, expenseFormValues)
    assertValidShares(expenseFormValues)
    const updated = buildExpenseFromForm(
      expenseFormValues,
      groupId,
      expenseId,
      existingExpense,
    )
    const keptUrls = new Set(updated.documents.map((d) => d.url))
    droppedDocumentUrls = existingExpense.documents
      .map((d) => d.url)
      .filter((url) => !keptUrls.has(url))
    return {
      value: updated,
      mutation: {
        upsertExpenses: [updated],
        insertActivities: [
          makeActivity(groupId, ActivityType.UPDATE_EXPENSE, {
            participantId: actingParticipant(meta.participants, participantId),
            expenseId,
            data: expenseFormValues.title,
          }),
        ],
      },
    }
  })
  if (droppedDocumentUrls.length > 0) {
    const urls = droppedDocumentUrls
    afterResponse(() => deleteDocumentBlobs(urls))
  }
  return result
}

/** A group update tried to remove participants who are part of expenses. */
export class ParticipantsHaveExpensesError extends Error {
  constructor(public names: string[]) {
    super(
      `Cannot remove ${names.join(', ')}: still on an expense. Reassign or delete those expenses first.`,
    )
  }
}

export async function updateGroup(
  groupId: string,
  groupFormValues: GroupFormValues,
  participantId?: string,
) {
  return withGroupWrite(
    groupId,
    async (group) => {
      appendActivity(group, ActivityType.UPDATE_GROUP, {
        participantId: actingParticipant(group.participants, participantId),
      })

      group.name = groupFormValues.name
      group.information = groupFormValues.information ?? null
      group.currency = groupFormValues.currency
      group.currencyCode = groupFormValues.currencyCode || null
      group.defaultSplitMode =
        groupFormValues.defaultSplitMode ?? SplitMode.EVENLY
      group.fixedExpenseDateGroups =
        groupFormValues.fixedExpenseDateGroups ?? false

      if (groupFormValues.clearPin) {
        if (group.pinHash) {
          if (!groupFormValues.currentPin) {
            throw new Error('Current PIN required to clear PIN')
          }
          const matches = await pinMatchesHash(
            groupFormValues.currentPin,
            groupId,
            group.pinHash,
          )
          if (!matches) {
            throw new Error('Incorrect PIN')
          }
        }
        group.pinHash = null
      } else if (groupFormValues.newPin) {
        if (group.pinHash) {
          if (!groupFormValues.currentPin) {
            throw new Error('Current PIN required to change PIN')
          }
          const matches = await pinMatchesHash(
            groupFormValues.currentPin,
            groupId,
            group.pinHash,
          )
          if (!matches) {
            throw new Error('Incorrect PIN')
          }
        }
        group.pinHash = await hashGroupPin(groupFormValues.newPin, groupId)
      }

      const nextIds = new Set(
        groupFormValues.participants
          .map((participant) => participant.id)
          .filter((id): id is string => Boolean(id)),
      )
      const removed = group.participants.filter((p) => !nextIds.has(p.id))
      const referencedIds =
        removed.length > 0
          ? new Set(await getRepository().listExpenseParticipantIds(groupId))
          : new Set<string>()
      const onExpenses = removed.filter((p) => referencedIds.has(p.id))
      if (onExpenses.length > 0) {
        throw new ParticipantsHaveExpensesError(onExpenses.map((p) => p.name))
      }

      const existingById = new Map(group.participants.map((p) => [p.id, p]))
      group.participants = groupFormValues.participants.map((participant) => {
        if (participant.id) {
          const existing = existingById.get(participant.id)
          if (existing) {
            return {
              ...existing,
              name: participant.name,
              // Omitted by older clients: keep what is stored.
              paymentMethods:
                participant.paymentMethods ?? existing.paymentMethods ?? [],
            }
          }
        }
        return {
          id: randomId(),
          name: participant.name,
          groupId,
          paymentMethods: participant.paymentMethods ?? [],
        }
      })

      return mapGroup(group)
    },
    { load: 'meta' },
  )
}

export async function verifyGroupPin(groupId: string, pin: string) {
  const group = await getRepository().getMeta(groupId)
  if (!group) return false
  if (!group.pinHash) return true
  const matches = await pinMatchesHash(pin, groupId, group.pinHash)
  if (!matches) return false
  if (isLegacyPinHash(group.pinHash)) {
    try {
      await withGroupWrite(
        groupId,
        async (fresh) => {
          if (fresh.pinHash && isLegacyPinHash(fresh.pinHash)) {
            fresh.pinHash = await hashGroupPin(pin, groupId)
          }
        },
        { load: 'meta', touchActivity: false },
      )
    } catch {
      // Upgrade is best-effort; verification already succeeded.
    }
  }
  return true
}

export async function getGroup(groupId: string) {
  const group = await getRepository().getMeta(groupId)
  if (!group || group.deletedAt) return null
  touchLastSeen(groupId)
  return mapGroup(group)
}

/** Includes soft-deleted groups (for restore UI). */
export async function getGroupIncludingDeleted(groupId: string) {
  const group = await getRepository().getMeta(groupId)
  if (!group || group.deletedAt === PENDING_CREATE_DELETED_AT) return null
  return mapGroup(group)
}

export async function softDeleteGroup(groupId: string) {
  return withGroupWrite(
    groupId,
    (group) => {
      if (!group.deletedAt) {
        group.deletedAt = new Date().toISOString()
      }
      return mapGroup(group)
    },
    { allowDeleted: true, touchActivity: true, load: 'meta' },
  )
}

export async function restoreGroup(groupId: string) {
  return withGroupWrite(
    groupId,
    (group) => {
      group.deletedAt = null
      return mapGroup(group)
    },
    { allowDeleted: true, load: 'meta' },
  )
}

/**
 * Hard-delete soft-deleted groups past grace, and soft-delete inactive groups
 * (24 months without mutating or viewing activity).
 */
export async function cleanupExpiredGroups(now = new Date()) {
  // Timestamps only: loading each group's expenses here would not scale.
  const rows = await getRepository().listLifecycle()
  const inactiveBefore = monthsAgo(INACTIVITY_MONTHS, now).toISOString()
  let softDeleted = 0
  let hardDeleted = 0

  for (const group of rows) {
    if (group.deletedAt) {
      if (isSoftDeleteExpired(group.deletedAt, now)) {
        await getRepository().delete(group.id)
        await deleteGroupDocuments(group.id).catch((error) => {
          console.error('cleanup: receipt delete failed', group.id, error)
        })
        hardDeleted += 1
      }
      continue
    }

    if (isInactive(group, now)) {
      // Re-checked in the UPDATE, so a group touched since the listing stays.
      const done = await getRepository().softDeleteIfInactive(
        group.id,
        now.toISOString(),
        inactiveBefore,
      )
      if (done) softDeleted += 1
    }
  }

  const prunedPinAttempts = await getRepository().prunePinAttempts(
    now.getTime() - SOFT_DELETE_GRACE_DAYS * 24 * 60 * 60 * 1000,
  )

  return {
    scanned: rows.length,
    softDeleted,
    hardDeleted,
    prunedPinAttempts,
    inactivityMonths: INACTIVITY_MONTHS,
  }
}

export async function getCategories() {
  return SEEDED_CATEGORIES
}

export async function materializeDueRecurringExpenses(groupId: string) {
  const now = new Date()
  const utcNow = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      now.getUTCHours(),
      now.getUTCMinutes(),
    ),
  )
  if (!(await getRepository().hasDueRecurring(groupId, utcNow.toISOString()))) {
    return false
  }
  // Generated copies are not user activity: touching lastActivityAt here
  // would keep an abandoned group with a recurring expense alive forever.
  return withGroupWrite(
    groupId,
    (fresh) => createRecurringExpensesForGroup(fresh),
    { touchActivity: false, commit: (mutated) => mutated },
  )
}

export async function materializeAllDueRecurringExpenses() {
  const ids = await getRepository().listGroupIdsWithDueRecurring(
    new Date().toISOString(),
  )
  let updated = 0
  let failed = 0
  for (const id of ids) {
    try {
      if (await materializeDueRecurringExpenses(id)) updated += 1
    } catch (error) {
      failed += 1
      console.error('recurring: group failed', id, error)
    }
  }
  return { scanned: ids.length, updated, failed }
}

export async function getGroupExpenses(
  groupId: string,
  options?: {
    after?: ExpenseListCursor
    length?: number
    filter?: string
    tagIds?: string[]
    untagged?: boolean
  },
) {
  if (await materializeDueRecurringExpenses(groupId)) {
    // reloaded below
  }
  const group = await getRepository().getMeta(groupId)
  if (!group || group.deletedAt) return []
  touchLastSeen(groupId)

  const compact = options?.length === undefined
  const expenses = await getRepository().listExpenses(groupId, {
    after: options?.after,
    length: options?.length,
    filter: options?.filter,
    tagIds: options?.tagIds,
    untagged: options?.untagged,
    documents: !compact,
    recurring: !compact,
  })

  return expenses.map((expense) => {
    const paidBy = getExpensePaidBy(expense).map((pb) => {
      const participant = participantById(group.participants, pb.participantId)
      return {
        id: participant?.id ?? pb.participantId,
        name: participant?.name ?? 'Unknown',
        amount: pb.amount,
      }
    })
    return {
      amount: expense.amount,
      originalAmount: expense.originalAmount ?? null,
      originalCurrency: expense.originalCurrency ?? null,
      category: getCategoryById(expense.categoryId) ?? null,
      createdAt: toDate(expense.createdAt),
      expenseDate: toDate(expense.expenseDate),
      id: expense.id,
      isReimbursement: expense.isReimbursement,
      paidBy,
      paidFor: expense.paidFor.map((paidFor) => {
        const participant = participantById(
          group.participants,
          paidFor.participantId,
        )
        return {
          shares: paidFor.shares,
          participant: participant
            ? { id: participant.id, name: participant.name }
            : { id: paidFor.participantId, name: 'Unknown' },
        }
      }),
      splitMode: expense.splitMode,
      recurrenceRule: expense.recurrenceRule,
      title: expense.title,
      tags: (expense.tags ?? []).flatMap((tag) =>
        tag.id ? [{ id: tag.id, name: tag.name }] : [],
      ),
      _count: { documents: expense.documents.length },
      listCursor: encodeExpenseCursor({
        expenseDate: expense.expenseDate,
        createdAt: expense.createdAt,
        id: expense.id,
      }),
    }
  })
}

/**
 * Balances from the stored ledger: one row per participant, no expense rows.
 * A group written before the ledger existed is summed in memory once, and its
 * ledger is filled after the response so later reads take the fast path.
 */
export async function getGroupBalances(groupId: string): Promise<Balances> {
  await materializeDueRecurringExpenses(groupId)
  const repository = getRepository()
  const rows = await repository.getBalances(groupId)
  if (rows) {
    // [] is also what a deleted group returns; do not bump it.
    if (rows.length > 0) touchLastSeen(groupId)
    return balancesFromRows(rows)
  }

  const group = await repository.getMeta(groupId)
  if (!group || group.deletedAt) return {}
  touchLastSeen(groupId)
  const expenses = await repository.listExpenses(groupId, {
    documents: false,
    recurring: false,
  })
  const version = group.version ?? 0
  afterResponse(() =>
    repository.fillBalances(
      groupId,
      version,
      expenses.flatMap((expense) => expenseOwedAmounts(expense)),
    ),
  )
  return balancesFromRows(sumExpenseBalances(expenses))
}

export async function getGroupExpenseCount(groupId: string) {
  return getRepository().countExpenses(groupId)
}

/**
 * Current frames of active recurring expenses (the ones still generating
 * future copies). Used by stats so the subscription estimate is not multiplied
 * by every already-materialized occurrence.
 */
export async function getActiveRecurringExpenses(groupId: string) {
  await materializeDueRecurringExpenses(groupId)
  return getRepository().listActiveRecurring(groupId)
}

function isOpenRecurringFrame(expense: Expense) {
  return (
    expense.recurrenceRule != null &&
    expense.recurrenceRule !== RecurrenceRule.NONE &&
    expense.recurringExpenseLink?.nextExpenseCreatedAt === null
  )
}

/** Schedule of an open occurrence. `finished`: its end date allows no more. */
function recurrenceSummary(expense: Expense) {
  const { nextExpenseDate } = expense.recurringExpenseLink!
  return {
    recurrenceRule: expense.recurrenceRule as Exclude<RecurrenceRule, 'NONE'>,
    recurrenceInterval: expense.recurrenceInterval ?? 1,
    recurrenceEndDate: expense.recurrenceEndDate
      ? toDate(expense.recurrenceEndDate)
      : null,
    nextExpenseDate: toDate(nextExpenseDate),
    finished: isPastRecurrenceEnd(nextExpenseDate, expense.recurrenceEndDate),
  }
}

function recurringPayerNames(participants: Participant[], expense: Expense) {
  return getExpensePaidBy(expense)
    .map((pb) => participantById(participants, pb.participantId)?.name ?? '?')
    .join(', ')
}

/**
 * The current occurrence of every active recurring series, soonest next date
 * first. Reimbursements are kept, so every series can be managed
 * (upstream #700).
 */
export async function getRecurringExpenseSeries(groupId: string) {
  await materializeDueRecurringExpenses(groupId)
  const group = await getRepository().getMeta(groupId)
  if (!group || group.deletedAt) return []
  const expenses = await getRepository().listExpenses(groupId, {
    documents: false,
  })
  return expenses
    .filter(isOpenRecurringFrame)
    .map((expense) => ({
      id: expense.id,
      seriesId: expense.recurringSeriesId ?? expense.id,
      title: expense.title,
      amount: expense.amount,
      originalAmount: expense.originalAmount,
      originalCurrency: expense.originalCurrency,
      ...recurrenceSummary(expense),
      isReimbursement: expense.isReimbursement,
      paidByNames: recurringPayerNames(group.participants, expense),
    }))
    .sort(
      (a, b) =>
        // Finished series last.
        Number(a.finished) - Number(b.finished) ||
        a.nextExpenseDate.getTime() - b.nextExpenseDate.getTime() ||
        a.title.localeCompare(b.title),
    )
}

/**
 * Every occurrence of one series, newest first, and the current one while the
 * series is active. An expense written before series ids existed is found by
 * its own id.
 */
export async function getRecurringExpenseSeriesDetail(
  groupId: string,
  seriesId: string,
) {
  await materializeDueRecurringExpenses(groupId)
  const group = await getRepository().getMeta(groupId)
  if (!group || group.deletedAt) return { current: null, occurrences: [] }
  const expenses = await getRepository().listExpenses(groupId, {
    documents: false,
  })
  const inSeries = expenses.filter(
    (expense) =>
      expense.recurringSeriesId === seriesId || expense.id === seriesId,
  )
  const occurrences = inSeries.map((expense) => ({
    id: expense.id,
    title: expense.title,
    amount: expense.amount,
    expenseDate: toDate(expense.expenseDate),
  }))
  const currentExpense = inSeries.find(isOpenRecurringFrame) ?? null
  const current = currentExpense
    ? {
        id: currentExpense.id,
        title: currentExpense.title,
        amount: currentExpense.amount,
        ...recurrenceSummary(currentExpense),
        paidByNames: recurringPayerNames(group.participants, currentExpense),
      }
    : null
  return { current, occurrences }
}

/** The expense is not the open occurrence of an active series (any more). */
export class RecurringExpenseNotActiveError extends Error {
  constructor(expenseId: string) {
    super(`Expense ${expenseId} is not an active recurring expense`)
  }
}

/**
 * End a series: no new occurrences, the existing ones stay. Occurrences that
 * are already due are created first, so stopping never skips one.
 */
export async function stopRecurringExpense(
  groupId: string,
  expenseId: string,
  participantId?: string,
) {
  await materializeDueRecurringExpenses(groupId)
  return withExpenseWrite(groupId, async (meta) => {
    const existing = await getRepository().getExpense(groupId, expenseId)
    if (!existing || !isOpenRecurringFrame(existing)) {
      throw new RecurringExpenseNotActiveError(expenseId)
    }
    const stopped: Expense = {
      ...existing,
      recurrenceRule: RecurrenceRule.NONE,
      recurrenceInterval: 1,
      recurrenceEndDate: null,
      recurringExpenseLink: null,
    }
    return {
      value: { expenseId },
      mutation: {
        upsertExpenses: [stopped],
        insertActivities: [
          makeActivity(groupId, ActivityType.UPDATE_EXPENSE, {
            participantId: actingParticipant(meta.participants, participantId),
            expenseId,
            data: existing.title,
          }),
        ],
      },
    }
  })
}

export async function getGroupTags(groupId: string) {
  return getRepository().listTags(groupId)
}

export async function deleteGroupTag(groupId: string, tagId: string) {
  return getRepository().deleteTag(groupId, tagId)
}

export async function getExpense(groupId: string, expenseId: string) {
  const expense = await getRepository().getExpense(groupId, expenseId)
  if (!expense) return null

  const paidBy = getExpensePaidBy(expense)
  return {
    ...expense,
    expenseDate: toDate(expense.expenseDate),
    createdAt: toDate(expense.createdAt),
    conversionRate: expense.conversionRate,
    paidBy,
    paidFor: expense.paidFor,
    category: getCategoryById(expense.categoryId) ?? null,
    documents: expense.documents,
    recurringExpenseLink: expense.recurringExpenseLink
      ? {
          ...expense.recurringExpenseLink,
          nextExpenseCreatedAt: expense.recurringExpenseLink
            .nextExpenseCreatedAt
            ? toDate(expense.recurringExpenseLink.nextExpenseCreatedAt)
            : null,
          nextExpenseDate: toDate(expense.recurringExpenseLink.nextExpenseDate),
        }
      : null,
  }
}

export async function getActivities(
  groupId: string,
  options?: { after?: ActivityListCursor; length?: number },
) {
  const activities = await getRepository().listActivities(groupId, options)
  const expenseIds = activities
    .map((activity) => activity.expenseId)
    .filter((id): id is string => Boolean(id))
  const uniqueIds: string[] = []
  for (const id of expenseIds) {
    if (!uniqueIds.includes(id)) uniqueIds.push(id)
  }
  const expenses = await getRepository().listExpensesByIds(groupId, uniqueIds)
  const expenseById = new Map(expenses.map((expense) => [expense.id, expense]))

  return activities.map((activity) => ({
    ...activity,
    time: toDate(activity.time),
    listCursor: encodeActivityCursor({ time: activity.time, id: activity.id }),
    expense:
      activity.expenseId !== null
        ? expenseById.get(activity.expenseId)
        : undefined,
  }))
}

export async function logActivity(
  groupId: string,
  activityType: ActivityType,
  extra?: { participantId?: string; expenseId?: string; data?: string },
) {
  await withExpenseWrite(groupId, () => ({
    value: undefined,
    mutation: {
      insertActivities: [makeActivity(groupId, activityType, extra)],
    },
  }))
}

function createRecurringExpensesForGroup(group: GroupDocument): boolean {
  const localDate = new Date()
  const utcDateFromLocal = new Date(
    Date.UTC(
      localDate.getUTCFullYear(),
      localDate.getUTCMonth(),
      localDate.getUTCDate(),
      localDate.getUTCHours(),
      localDate.getUTCMinutes(),
    ),
  )

  let mutated = false
  const dueLinks = group.expenses.filter(
    (expense) =>
      expense.recurringExpenseLink &&
      expense.recurringExpenseLink.nextExpenseCreatedAt === null &&
      toDate(expense.recurringExpenseLink.nextExpenseDate) <=
        utcDateFromLocal &&
      !isPastRecurrenceEnd(
        expense.recurringExpenseLink.nextExpenseDate,
        expense.recurrenceEndDate,
      ),
  )

  for (const seedExpense of dueLinks) {
    let currentExpenseRecord = seedExpense
    let link = currentExpenseRecord.recurringExpenseLink
    if (!link) continue

    let newExpenseDate = toDate(link.nextExpenseDate)
    let generations = 0

    while (
      newExpenseDate < utcDateFromLocal &&
      generations < MAX_RECURRING_GENERATIONS_PER_RUN
    ) {
      // NONE never advances the date, so a stale link would copy the same day.
      const recurrenceRule = currentExpenseRecord.recurrenceRule
      if (recurrenceRule == null || recurrenceRule === RecurrenceRule.NONE)
        break
      if (
        isPastRecurrenceEnd(
          newExpenseDate.toISOString(),
          currentExpenseRecord.recurrenceEndDate,
        )
      )
        break
      generations += 1
      const newExpenseId = randomId()
      const newRecurringExpenseLinkId = randomId()
      const anchorDay =
        link?.anchorDay ??
        (usesAnchorDay(recurrenceRule as RecurrenceRule)
          ? toDate(currentExpenseRecord.expenseDate).getUTCDate()
          : null)
      const newRecurringExpenseNextExpenseDate = nextRecurringDate(
        recurrenceRule as RecurrenceRule,
        newExpenseDate,
        anchorDay,
        currentExpenseRecord.recurrenceInterval ?? 1,
      )

      const createdAt = new Date().toISOString()
      const newExpense: Expense = {
        id: newExpenseId,
        groupId: group.id,
        expenseDate: toIsoDateOnly(newExpenseDate),
        title: currentExpenseRecord.title,
        categoryId: currentExpenseRecord.categoryId,
        amount: currentExpenseRecord.amount,
        originalAmount: currentExpenseRecord.originalAmount,
        originalCurrency: currentExpenseRecord.originalCurrency,
        conversionRate: currentExpenseRecord.conversionRate,
        paidBy: getExpensePaidBy(currentExpenseRecord).map((pb) => ({
          expenseId: newExpenseId,
          participantId: pb.participantId,
          amount: pb.amount,
        })),
        isReimbursement: currentExpenseRecord.isReimbursement,
        splitMode: currentExpenseRecord.splitMode,
        createdAt,
        notes: currentExpenseRecord.notes,
        recurrenceRule: currentExpenseRecord.recurrenceRule,
        recurrenceInterval: currentExpenseRecord.recurrenceInterval ?? 1,
        recurrenceEndDate: currentExpenseRecord.recurrenceEndDate ?? null,
        paidFor: currentExpenseRecord.paidFor.map((paidFor) => ({
          expenseId: newExpenseId,
          participantId: paidFor.participantId,
          shares: paidFor.shares,
        })),
        documents: [],
        recurringSeriesId:
          currentExpenseRecord.recurringSeriesId ?? currentExpenseRecord.id,
        tags: (currentExpenseRecord.tags ?? []).map(({ id, name }) => ({
          id,
          name,
        })),
        recurringExpenseLink: {
          id: newRecurringExpenseLinkId,
          groupId: group.id,
          currentFrameExpenseId: newExpenseId,
          nextExpenseCreatedAt: null,
          nextExpenseDate: newRecurringExpenseNextExpenseDate.toISOString(),
          anchorDay,
        },
      }

      if (currentExpenseRecord.recurringExpenseLink) {
        currentExpenseRecord.recurringExpenseLink.nextExpenseCreatedAt =
          createdAt
        if (currentExpenseRecord.recurringExpenseLink.anchorDay == null) {
          currentExpenseRecord.recurringExpenseLink.anchorDay = anchorDay
        }
      }

      group.expenses.push(newExpense)
      mutated = true

      currentExpenseRecord = newExpense
      link = newExpense.recurringExpenseLink
      newExpenseDate = newRecurringExpenseNextExpenseDate
    }
  }

  return mutated
}

function createPayloadForNewRecurringExpenseLink(
  recurrenceRule: RecurrenceRule,
  priorDateToNextRecurrence: Date,
  groupId: string,
  currentFrameExpenseId: string,
  interval: number,
): RecurringExpenseLink {
  const anchorDay = usesAnchorDay(recurrenceRule)
    ? priorDateToNextRecurrence.getUTCDate()
    : null
  return {
    id: randomId(),
    groupId,
    currentFrameExpenseId,
    nextExpenseCreatedAt: null,
    nextExpenseDate: nextRecurringDate(
      recurrenceRule,
      priorDateToNextRecurrence,
      anchorDay,
      interval,
    ).toISOString(),
    anchorDay,
  }
}

export async function getGroupForExport(groupId: string) {
  const group = await getRepository().getMeta(groupId)
  // Soft-deleted groups list no expenses, so an export would be misleading.
  if (!group || group.deletedAt) return null
  touchLastSeen(groupId)

  const [expenses, activities] = await Promise.all([
    getRepository().listExpenses(groupId),
    getRepository().listActivities(groupId),
  ])

  return {
    // 5: expense tags as a sorted list of names.
    // 6: recurrenceInterval and recurrenceEndDate.
    exportVersion: 6 as const,
    id: group.id,
    name: group.name,
    information: group.information,
    currency: group.currency,
    currencyCode: group.currencyCode,
    defaultSplitMode: group.defaultSplitMode ?? SplitMode.EVENLY,
    fixedExpenseDateGroups: group.fixedExpenseDateGroups ?? false,
    participants: group.participants.map((p) => ({
      id: p.id,
      name: p.name,
      paymentMethods: p.paymentMethods ?? [],
    })),
    expenses: expenses
      .slice()
      .sort((a, b) => {
        const dateDiff =
          toDate(a.expenseDate).getTime() - toDate(b.expenseDate).getTime()
        if (dateDiff !== 0) return dateDiff
        return toDate(a.createdAt).getTime() - toDate(b.createdAt).getTime()
      })
      .map((expense) => ({
        id: expense.id,
        createdAt: toDate(expense.createdAt),
        expenseDate: toDate(expense.expenseDate),
        title: expense.title,
        category: getCategoryById(expense.categoryId) ?? null,
        amount: expense.amount,
        originalAmount: expense.originalAmount,
        originalCurrency: expense.originalCurrency,
        conversionRate: expense.conversionRate,
        paidBy: getExpensePaidBy(expense).map(({ participantId, amount }) => ({
          participantId,
          amount,
        })),
        paidFor: expense.paidFor.map(({ participantId, shares }) => ({
          participantId,
          shares,
        })),
        isReimbursement: expense.isReimbursement,
        splitMode: expense.splitMode,
        recurrenceRule: expense.recurrenceRule,
        recurrenceInterval: expense.recurrenceInterval ?? 1,
        recurrenceEndDate: expense.recurrenceEndDate ?? null,
        notes: expense.notes,
        tags: getExportTagNames(expense.tags),
        documents: (expense.documents ?? []).map((document) => ({
          id: document.id,
          url: document.url,
          width: document.width,
          height: document.height,
        })),
      })),
    activities: activities
      .slice()
      .sort((a, b) => toDate(a.time).getTime() - toDate(b.time).getTime())
      .map((activity) => ({
        time: toDate(activity.time),
        activityType: activity.activityType,
        participantId: activity.participantId,
        expenseId: activity.expenseId,
        data: activity.data,
      })),
  }
}
