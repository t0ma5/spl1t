import {
  balancesFromRows,
  expenseOwedAmounts,
  sumExpenseBalances,
} from '@/lib/balance-ledger'
import type { Balances } from '@/lib/balances'
import {
  isDatabaseLimitError,
  occurrenceRows,
  RECURRING_ROWS_PER_DAY,
} from '@/lib/daily-limits'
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
  deleteDocumentBlobs,
  documentsConfigured,
  isGroupDocumentUrl,
} from '@/lib/documents'
import { EXPENSE_CHANGED, expenseKey } from '@/lib/expense-key'
import {
  encodeExportPage,
  EXPORT_ACTIVITY_PAGE_SIZE,
  EXPORT_PAGE_SIZE,
  type ExportHead,
  type ExportPart,
} from '@/lib/export-rows'
import { isGroupUnlocked } from '@/lib/group-access'
import {
  isPastRecurrenceEnd,
  MAX_RECURRING_GENERATIONS_PER_RUN,
  nextRecurringDate,
  PENDING_CREATE_DELETED_AT,
  usesAnchorDay,
} from '@/lib/group-lifecycle'
import { forgetGroupMeta, peekGroupMeta, readGroupMeta } from '@/lib/group-meta'
import { hashGroupPin, isCurrentPinHash, pinMatchesHash } from '@/lib/group-pin'
import { GROUP_CHANGED, groupSettingsKey } from '@/lib/group-settings-key'
import { getCategoryById, SEEDED_CATEGORIES } from '@/lib/kv/categories'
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
} from '@/lib/schemas'
import { encodeStatsPage, STATS_PAGE_SIZE } from '@/lib/stats-rows'
import { getExportTagNames } from '@/lib/tags'
import {
  afterResponse,
  memoInRequest,
  pinSecret,
} from '@/server/request-context'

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
  forgetGroupMeta(group.id)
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

type ExpenseWrite<T> = {
  value: T
  mutation: GroupExpenseMutation
  /** Nothing to write: leave the group and its version alone. */
  skip?: boolean
}

async function withExpenseWrite<T>(
  groupId: string,
  fn: (meta: GroupMeta) => ExpenseWrite<T> | Promise<ExpenseWrite<T>>,
): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < WRITE_RETRIES; attempt++) {
    // The first try may use the meta the PIN check of this request loaded:
    // if it is stale, the version claim fails and the retry reads it fresh.
    const meta = await readGroupMeta(groupId)
    if (!meta || meta.deletedAt) {
      throw new Error(`Invalid group ID: ${groupId}`)
    }
    try {
      const { value, mutation, skip } = await fn(meta)
      if (skip) return value
      const result = await getRepository().mutateExpenses(
        groupId,
        meta.version ?? 0,
        {
          ...mutation,
          lastActivityAt: mutation.lastActivityAt ?? new Date().toISOString(),
        },
      )
      forgetGroupMeta(groupId)
      if (result === 'conflict') throw new ConflictError()
      return value
    } catch (error) {
      lastError = error
      if (!(error instanceof ConflictError)) throw error
    }
  }
  throw lastError instanceof Error ? lastError : new ConflictError()
}

/** A group counts as seen at most this often. */
const LAST_SEEN_INTERVAL_MS = 60 * 60 * 1000

/**
 * Record a read, after the response. Pass `lastSeenAt` when the group row is
 * at hand: a group seen within the hour needs no write at all, and a batch of
 * reads on one group writes once.
 */
function touchLastSeen(groupId: string, lastSeenAt?: string | null) {
  if (
    lastSeenAt &&
    Date.now() - new Date(lastSeenAt).getTime() < LAST_SEEN_INTERVAL_MS
  ) {
    return
  }
  void memoInRequest(`seen:${groupId}`, async () => {
    // Best effort: a missed bump only delays expiry bookkeeping.
    afterResponse(() =>
      getRepository().bumpLastSeen(
        groupId,
        new Date().toISOString(),
        LAST_SEEN_INTERVAL_MS,
      ),
    )
  })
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
        ? await hashGroupPin(groupFormValues.newPin, id, pinSecret())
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

const CLIENT_EXPENSE_ID = /^[A-Za-z0-9_-]{21}$/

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
  // Without the receipts bucket nothing can have been uploaded.
  if (expenseFormValues.documents.length > 0 && !documentsConfigured()) {
    throw new Error('Receipt photos are not available')
  }
  try {
    return await withExpenseWrite(groupId, (meta) => {
      assertParticipantsInGroup(meta.participants, expenseFormValues)
      assertValidShares(expenseFormValues)
      const expense = buildExpenseFromForm(expenseFormValues, groupId, id)
      return {
        value: expense,
        mutation: {
          insertExpenses: [expense],
          insertActivities: [
            makeActivity(groupId, ActivityType.CREATE_EXPENSE, {
              participantId: actingParticipant(
                meta.participants,
                participantId,
              ),
              expenseId: id,
              data: expenseFormValues.title,
            }),
          ],
        },
      }
    })
  } catch (error) {
    // The primary key is global and the insert is a plain one, so a reused
    // id fails the whole write, in this group or any other. No read before
    // the write is needed to find that out.
    if (isExpenseIdTaken(error)) throw new Error(EXPENSE_ID_EXISTS)
    throw error
  }
}

/** The offline queue reads this text as "already saved" (offline-queue.ts). */
export const EXPENSE_ID_EXISTS = 'Expense id already exists'

export function isExpenseIdTaken(error: unknown): boolean {
  // D1 puts the SQLite message in `message`; some runtimes keep it in `cause`.
  let current = error
  for (let depth = 0; depth < 4 && current; depth++) {
    const { message, cause } = current as { message?: unknown; cause?: unknown }
    if (
      typeof message === 'string' &&
      message.includes('UNIQUE constraint failed: expenses.id')
    ) {
      return true
    }
    current = cause
  }
  return false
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

/** The expense is not the one the form was opened with. */
export class ExpenseChangedError extends Error {
  constructor() {
    super(EXPENSE_CHANGED)
  }
}

export async function updateExpense(
  groupId: string,
  expenseId: string,
  expenseFormValues: ExpenseFormValues,
  participantId?: string,
  /** Fingerprint of the expense the form was opened with. */
  loadedKey?: string,
) {
  let droppedDocumentUrls: string[] = []
  const result = await withExpenseWrite(groupId, async (meta) => {
    const existingExpense = await getRepository().getExpense(groupId, expenseId)
    if (!existingExpense) throw new Error(`Invalid expense ID: ${expenseId}`)
    if (
      loadedKey !== undefined &&
      loadedKey !== (await expenseKey(existingExpense))
    ) {
      throw new ExpenseChangedError()
    }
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
    if (!documentsConfigured()) {
      // No receipts bucket: the rows of photos stored
      // elsewhere stay as they are, whatever the form sent.
      updated.documents = existingExpense.documents
    }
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

/** The group's settings are not the ones the form was opened with. */
export class GroupChangedError extends Error {
  constructor() {
    super(GROUP_CHANGED)
  }
}

export async function updateGroup(
  groupId: string,
  groupFormValues: GroupFormValues,
  participantId?: string,
  /** Fingerprint of the settings the form was opened with. */
  settingsKey?: string,
) {
  return withGroupWrite(
    groupId,
    async (group) => {
      if (
        settingsKey !== undefined &&
        settingsKey !== (await groupSettingsKey(group))
      ) {
        throw new GroupChangedError()
      }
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
            pinSecret(),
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
            pinSecret(),
          )
          if (!matches) {
            throw new Error('Incorrect PIN')
          }
        }
        group.pinHash = await hashGroupPin(
          groupFormValues.newPin,
          groupId,
          pinSecret(),
        )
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

/**
 * Check a PIN. `pinHash` is the hash stored when this returns, which the
 * unlock cookie must be bound to: a hash in an older format (PBKDF2 from a
 * spli7 backup, SHA-256 before that) is replaced by a keyed one here, and a
 * cookie for the old hash would stop working at once.
 */
export async function verifyGroupPin(
  groupId: string,
  pin: string,
): Promise<{ ok: boolean; pinHash: string | null }> {
  const group = await readGroupMeta(groupId)
  if (!group) return { ok: false, pinHash: null }
  if (!group.pinHash) return { ok: true, pinHash: null }
  const secret = pinSecret()
  if (!(await pinMatchesHash(pin, groupId, group.pinHash, secret))) {
    return { ok: false, pinHash: group.pinHash }
  }
  if (isCurrentPinHash(group.pinHash)) {
    return { ok: true, pinHash: group.pinHash }
  }
  let pinHash: string | null = group.pinHash
  try {
    pinHash = await withGroupWrite(
      groupId,
      async (fresh) => {
        // Only the hash that was just verified is replaced: someone may have
        // changed the PIN meanwhile.
        if (fresh.pinHash === group.pinHash) {
          fresh.pinHash = await hashGroupPin(pin, groupId, secret)
        }
        return fresh.pinHash ?? null
      },
      { load: 'meta', touchActivity: false, allowDeleted: true },
    )
  } catch (error) {
    // The upgrade is best effort, the PIN was right: the old hash stays and
    // the next unlock tries again.
    console.error('PIN hash upgrade failed', groupId, error)
  }
  return { ok: true, pinHash }
}

export async function getGroup(groupId: string) {
  const group = await readGroupMeta(groupId)
  if (!group || group.deletedAt) return null
  touchLastSeen(groupId, group.lastSeenAt)
  return mapGroup(group)
}

/** Includes soft-deleted groups (for restore UI). */
export async function getGroupIncludingDeleted(groupId: string) {
  const group = await readGroupMeta(groupId)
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

export async function getCategories() {
  return SEEDED_CATEGORIES
}

/**
 * Create the occurrences of a group that are due, at most `maxNew` of them:
 * a group nobody opened for a long time would otherwise cost one call far
 * more CPU than it may use. What is left stays due and is created by the
 * next call. Returns how many were created.
 */
export async function materializeDueRecurring(
  groupId: string,
  maxNew = MAX_RECURRING_GENERATIONS_PER_RUN,
): Promise<number> {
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
  const nowIso = utcNow.toISOString()
  if (!(await getRepository().hasDueRecurring(groupId, nowIso))) return 0
  try {
    return await withExpenseWrite(groupId, async (meta) => {
      // Only the due expenses are loaded, not the group: a large group
      // would not fit the CPU time of one request.
      const due = await getRepository().listDueRecurringExpenses(
        groupId,
        nowIso,
      )
      const { inserted, updated } = createRecurringExpenses(
        groupId,
        due,
        maxNew,
      )
      // Reads create occurrences too, so they have a share of the day's rows.
      // What does not fit stays due.
      const fits =
        inserted.length === 0 ||
        (await getRepository().reserveRows(
          'recurring_rows',
          occurrenceRows(inserted),
          RECURRING_ROWS_PER_DAY,
        ))
      return {
        value: fits ? inserted.length : 0,
        skip: !fits || inserted.length === 0,
        mutation: {
          insertExpenses: inserted,
          upsertExpenses: updated,
          // Generated copies are not user activity: touching
          // lastActivityAt here would keep an abandoned group with a
          // recurring expense alive forever.
          lastActivityAt: meta.lastActivityAt ?? meta.createdAt,
        },
      }
    })
  } catch (error) {
    // Deleted between the check and the write: nothing to create.
    if (error instanceof Error && /^Invalid group ID/.test(error.message)) {
      return 0
    }
    throw error
  }
}

export async function materializeDueRecurringExpenses(groupId: string) {
  // One cheap check for all the reads of a request (list, balances, …).
  return memoInRequest(`recurring:${groupId}`, async () => {
    try {
      return (await materializeDueRecurring(groupId)) > 0
    } catch (error) {
      // Reading must go on when nothing can be written until tomorrow. The
      // occurrences stay due and are created by a later read or the jobs.
      if (!isDatabaseLimitError(error)) throw error
      console.error('recurring: D1 daily write limit reached')
      return false
    }
  })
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
  await materializeDueRecurringExpenses(groupId)
  const group = await readGroupMeta(groupId)
  if (!group || group.deletedAt) return []
  touchLastSeen(groupId, group.lastSeenAt)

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
    if (rows.length > 0) {
      touchLastSeen(groupId, (await peekGroupMeta(groupId))?.lastSeenAt)
    }
    return balancesFromRows(rows)
  }

  const group = await repository.getMeta(groupId)
  if (!group || group.deletedAt) return {}
  touchLastSeen(groupId, group.lastSeenAt)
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

/** Groups whose ledger one "My groups" call may fill; see below. */
const USER_BALANCE_FILLS = 3

/**
 * One participant's balance in each of several groups, for the total on the
 * "My groups" page. ONE database read whatever the number of groups, where
 * it was three per group. A group with a PIN is left out unless this browser
 * unlocked it; so is a deleted group and a participant that is not in its
 * group.
 *
 * Two things the per-group way did are bounded here. A group whose ledger is
 * not filled (only a restore that skipped the fill leaves one) is computed
 * the slow way for the first three, which also fills them; the others are
 * left out of this answer. And recurring expenses that became due are not
 * created by this call: the daily job and opening the group do that.
 */
export async function getUserBalances(
  pairs: { groupId: string; participantId: string }[],
) {
  const rows = await getRepository().listUserBalances(pairs)
  const balances = []
  const seen: string[] = []
  let fills = 0
  for (const row of rows) {
    if (row.pinHash && !(await isGroupUnlocked(row.groupId, row.pinHash))) {
      continue
    }
    let amount = Math.round(row.paid) - Math.round(row.owed)
    if (!row.ready) {
      if (fills >= USER_BALANCE_FILLS) continue
      fills += 1
      amount =
        (await getGroupBalances(row.groupId))[row.participantId]?.total ?? 0
    }
    if (
      !row.lastSeenAt ||
      Date.now() - new Date(row.lastSeenAt).getTime() >= LAST_SEEN_INTERVAL_MS
    ) {
      seen.push(row.groupId)
    }
    balances.push({
      groupId: row.groupId,
      groupName: row.groupName,
      currency: row.currency,
      currencyCode: row.currencyCode,
      participantId: row.participantId,
      participantName: row.participantName,
      amount,
    })
  }
  if (seen.length > 0) {
    // One write for all of them, after the response.
    afterResponse(() =>
      getRepository().bumpLastSeenMany(
        Array.from(new Set(seen)),
        new Date().toISOString(),
        LAST_SEEN_INTERVAL_MS,
      ),
    )
  }
  return balances
}

export async function getGroupExpenseCount(groupId: string) {
  return getRepository().countExpenses(groupId)
}

/**
 * One page of the rows the browser computes the stats from, as the text the
 * API answers with (src/lib/stats-rows.ts). A deleted group has none.
 */
export async function getGroupStatsRows(
  groupId: string,
  after?: ExpenseListCursor,
) {
  // Later pages belong to the read the first page began.
  if (!after) await materializeDueRecurringExpenses(groupId)
  const group = await readGroupMeta(groupId)
  if (!group || group.deletedAt) return encodeStatsPage(null, STATS_PAGE_SIZE)
  touchLastSeen(groupId, group.lastSeenAt)
  return encodeStatsPage(
    await getRepository().listStatsRows(groupId, {
      after,
      length: STATS_PAGE_SIZE,
      header: !after,
    }),
    STATS_PAGE_SIZE,
  )
}

/**
 * One page of the rows the browser builds the export file from, as the text
 * the API answers with (src/lib/export-rows.ts). A deleted group has none,
 * as before: its export would be misleading.
 */
export async function getGroupExportRows(
  groupId: string,
  part: ExportPart,
  after?: ExpenseListCursor | ActivityListCursor,
) {
  const group = await readGroupMeta(groupId)
  const pageSize =
    part === 'expenses' ? EXPORT_PAGE_SIZE : EXPORT_ACTIVITY_PAGE_SIZE
  if (!group || group.deletedAt) return encodeExportPage(null, pageSize)
  touchLastSeen(groupId, group.lastSeenAt)
  return encodeExportPage(
    await getRepository().listExportRows(groupId, {
      part,
      after,
      length: pageSize,
    }),
    pageSize,
    part === 'expenses' && !after ? exportHead(group) : undefined,
  )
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
  const group = await readGroupMeta(groupId)
  if (!group || group.deletedAt) return []
  // Only the open occurrences: a large group does not fit one request.
  const expenses = await getRepository().listOpenRecurringExpenses(groupId)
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
  const group = await readGroupMeta(groupId)
  if (!group || group.deletedAt) return { current: null, occurrences: [] }
  const inSeries = await getRepository().listSeriesExpenses(groupId, seriesId)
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
    /** See expenseKey: the form sends it back when it saves. */
    key: await expenseKey(expense),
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

/**
 * The occurrences that are due, from the expenses whose open link is due.
 * `updated` are the given expenses with their link closed.
 */
function createRecurringExpenses(
  groupId: string,
  due: Expense[],
  maxNew: number,
): { inserted: Expense[]; updated: Expense[] } {
  const group = { id: groupId, expenses: due.slice() }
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

  const inserted: Expense[] = []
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
      generations < MAX_RECURRING_GENERATIONS_PER_RUN &&
      inserted.length < maxNew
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

      inserted.push(newExpense)

      currentExpenseRecord = newExpense
      link = newExpense.recurringExpenseLink
      newExpenseDate = newRecurringExpenseNextExpenseDate
    }
  }

  // An expense none was created from (its end date came first) is unchanged.
  const updated = dueLinks.filter(
    (expense) => expense.recurringExpenseLink?.nextExpenseCreatedAt != null,
  )
  return { inserted, updated }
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

/** The group's own fields of the export file, in the file's order. */
function exportHead(group: GroupMeta): ExportHead {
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
  }
}

/**
 * The whole export file, built on the server. The app does not call this any
 * more (the browser builds the file from `getGroupExportRows`); the tests
 * keep it as the file the pages must add up to.
 */
export async function getGroupForExport(groupId: string) {
  const group = await readGroupMeta(groupId)
  // Soft-deleted groups list no expenses, so an export would be misleading.
  if (!group || group.deletedAt) return null
  touchLastSeen(groupId, group.lastSeenAt)

  const [expenses, activities] = await Promise.all([
    getRepository().listExpenses(groupId),
    getRepository().listActivities(groupId),
  ])

  return {
    ...exportHead(group),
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
