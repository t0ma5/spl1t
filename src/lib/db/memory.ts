import { sumExpenseBalances } from '@/lib/balance-ledger'
import { WRITE_ROWS_PER_DAY } from '@/lib/daily-limits'
import { applyGroupChildPatch, diffGroupChildren } from '@/lib/db/group-patch'
import {
  activityIsAfterCursor,
  expenseIsAfterCursor,
} from '@/lib/db/list-cursor'
import type {
  ActivityListCursor,
  ActivityListOptions,
  ExpenseListCursor,
  ExpenseListOptions,
  GroupRepository,
  PinAttemptState,
  WriteResult,
} from '@/lib/db/repository'
import type { ExportWireActivity, ExportWireExpense } from '@/lib/export-rows'
import {
  getLastActivityAt,
  isPastRecurrenceEnd,
  PENDING_CREATE_DELETED_AT,
} from '@/lib/group-lifecycle'
import {
  getExpensePaidBy,
  RecurrenceRule,
  type Activity,
  type Expense,
  type GroupDocument,
} from '@/lib/kv/types'
import { nextPinAttemptState } from '@/lib/pin-attempt'
import { randomId } from '@/lib/randomId'
import { STATS_SPLIT_MODES, type StatsWireExpense } from '@/lib/stats-rows'
import { normalizeTagName, uniqueExpenseTags } from '@/lib/tags'

function clone<T>(value: T): T {
  return structuredClone(value)
}

function expenseTime(value: string) {
  return new Date(value).getTime()
}

function sortExpenses(expenses: Expense[]): Expense[] {
  return [...expenses].sort((a, b) => {
    const dateDiff = expenseTime(b.expenseDate) - expenseTime(a.expenseDate)
    if (dateDiff !== 0) return dateDiff
    const createdDiff = expenseTime(b.createdAt) - expenseTime(a.createdAt)
    if (createdDiff !== 0) return createdDiff
    return b.id < a.id ? -1 : b.id > a.id ? 1 : 0
  })
}

function stripHydrate(expense: Expense, options?: ExpenseListOptions): Expense {
  const next = clone(expense)
  if (options?.documents === false) next.documents = []
  if (options?.recurring === false) next.recurringExpenseLink = null
  return next
}

function applyExpenseOptions(
  expenses: Expense[],
  options?: ExpenseListOptions,
): Expense[] {
  let next = sortExpenses(expenses)
  const filter = options?.filter?.trim().toLowerCase()
  if (filter) {
    const tagFilter = normalizeTagName(filter)
    next = next.filter(
      (expense) =>
        expense.title.toLowerCase().includes(filter) ||
        (expense.notes ?? '').toLowerCase().includes(filter) ||
        (expense.tags ?? []).some((tag) =>
          normalizeTagName(tag.name).includes(tagFilter),
        ),
    )
  }
  const tagIds = new Set(options?.tagIds ?? [])
  if (tagIds.size > 0 || options?.untagged) {
    next = next.filter((expense) => {
      const tags = expense.tags ?? []
      return (
        (options?.untagged && tags.length === 0) ||
        tags.some((tag) => tag.id !== undefined && tagIds.has(tag.id))
      )
    })
  }
  if (options?.after) {
    const after = options.after
    next = next.filter((expense) => expenseIsAfterCursor(expense, after))
  }
  if (options?.length !== undefined) {
    next = next.slice(0, options.length)
  }
  return next.map((expense) => stripHydrate(expense, options))
}

function sortActivities(activities: Activity[]): Activity[] {
  return [...activities].sort((a, b) => {
    const timeDiff = expenseTime(b.time) - expenseTime(a.time)
    if (timeDiff !== 0) return timeDiff
    return b.id < a.id ? -1 : b.id > a.id ? 1 : 0
  })
}

function applyActivityOptions(
  activities: Activity[],
  options?: ActivityListOptions,
): Activity[] {
  let next = sortActivities(activities)
  if (options?.after) {
    const after = options.after
    next = next.filter((activity) => activityIsAfterCursor(activity, after))
  }
  if (options?.length !== undefined) {
    next = next.slice(0, options.length)
  }
  return next
}

/** Deleted long enough to purge, and not an import still being written. */
function isExpired(
  group: GroupDocument,
  deletedBeforeIso: string,
  importIdleIso: string,
): boolean {
  if (!group.deletedAt || group.deletedAt >= deletedBeforeIso) return false
  return !(
    group.deletedAt === PENDING_CREATE_DELETED_AT &&
    (group.lastActivityAt ?? group.createdAt) >= importIdleIso
  )
}

export function createMemoryRepository(
  seed: GroupDocument[] = [],
): GroupRepository {
  const groups = new Map<string, GroupDocument>()
  const pinAttempts = new Map<string, PinAttemptState>()
  const rowShares = new Map<string, number>()
  const tagsByGroup = new Map<string, { id: string; name: string }[]>()

  /**
   * Same rules as the SQL writes: a tag id links only while the tag exists,
   * a bare name reuses the group's tag of that name or creates it.
   */
  function resolveTags(groupId: string, expenses: Expense[]): Expense[] {
    const store = tagsByGroup.get(groupId) ?? []
    tagsByGroup.set(groupId, store)
    return expenses.map((expense) => {
      const tags: { id: string; name: string }[] = []
      for (const tag of uniqueExpenseTags(expense.tags ?? [])) {
        let stored = tag.id
          ? store.find((item) => item.id === tag.id)
          : store.find(
              (item) =>
                normalizeTagName(item.name) === normalizeTagName(tag.name),
            )
        if (!stored && !tag.id) {
          stored = { id: randomId(), name: tag.name.trim() }
          store.push(stored)
        }
        if (stored && !tags.some((item) => item.id === stored!.id)) {
          tags.push({ ...stored })
        }
      }
      tags.sort((a, b) => a.name.localeCompare(b.name))
      return { ...expense, tags }
    })
  }

  for (const group of seed) {
    groups.set(group.id, clone(group))
  }

  return {
    async get(id) {
      const group = groups.get(id)
      return group ? clone(group) : null
    },
    async getMeta(id) {
      const group = groups.get(id)
      if (!group) return null
      const { expenses: _expenses, activities: _activities, ...meta } = group
      return clone(meta)
    },
    async listSummaries(ids) {
      return ids.flatMap((id) => {
        const group = groups.get(id)
        if (!group) return []
        return [
          {
            id: group.id,
            name: group.name,
            information: group.information,
            currency: group.currency,
            currencyCode: group.currencyCode,
            createdAt: group.createdAt,
            deletedAt: group.deletedAt ?? null,
            participantCount: group.participants.length,
            pinHash: group.pinHash ?? null,
          },
        ]
      })
    },
    async listExpenses(groupId, options) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return []
      return applyExpenseOptions(group.expenses, options)
    },
    async listExpensesByIds(groupId, ids) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return []
      const wanted = new Set(ids)
      return clone(group.expenses.filter((expense) => wanted.has(expense.id)))
    },
    async countExpenses(groupId, filter) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return 0
      return applyExpenseOptions(group.expenses, { filter }).length
    },
    async listActivities(groupId, options) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return []
      return clone(applyActivityOptions(group.activities, options))
    },
    async getExpense(groupId, expenseId) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return null
      const expense = group.expenses.find((item) => item.id === expenseId)
      return expense ? clone(expense) : null
    },
    async expenseIdExists(expenseId) {
      for (const group of Array.from(groups.values())) {
        if (group.expenses.some((item) => item.id === expenseId)) return true
      }
      return false
    },
    async listExpenseParticipantIds(groupId) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return []
      const ids = new Set<string>()
      for (const expense of group.expenses) {
        for (const paidBy of expense.paidBy ?? []) {
          ids.add(paidBy.participantId)
        }
        for (const paidFor of expense.paidFor ?? []) {
          ids.add(paidFor.participantId)
        }
      }
      return Array.from(ids)
    },
    async listStatsRows(groupId, options) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return null
      const tags = tagsByGroup.get(groupId) ?? []
      const today = new Date().toISOString().slice(0, 10)
      // A participant's or tag's place in its list stands in for the row
      // number the SQL repository uses as `ref`.
      const participantRef = (id: string) => {
        const index = group.participants.findIndex((p) => p.id === id)
        return index < 0 ? id : index
      }
      const expenses = applyExpenseOptions(group.expenses, {
        after: options.after,
        length: options.length,
      })
      return {
        mark: `${group.version ?? 0}:${tags.length}`,
        expenses: expenses.map((expense) =>
          JSON.stringify([
            expense.id,
            expense.expenseDate,
            expense.createdAt,
            expense.title,
            expense.categoryId,
            expense.amount,
            expense.isReimbursement ? 1 : 0,
            STATS_SPLIT_MODES.indexOf(expense.splitMode),
            getExpensePaidBy(expense).map((paidBy) => [
              participantRef(paidBy.participantId),
              paidBy.amount,
            ]),
            expense.paidFor.map((paidFor) => [
              participantRef(paidFor.participantId),
              paidFor.shares,
            ]),
            (expense.tags ?? []).flatMap((tag) => {
              const index = tags.findIndex((item) => item.id === tag.id)
              return index < 0 ? [] : [index]
            }),
          ] satisfies StatsWireExpense),
        ),
        header: options.header
          ? {
              participants: group.participants.map((p, index) => [
                index,
                p.id,
                p.name,
              ]),
              tags: tags.map((tag, index) => [index, tag.id, tag.name]),
              recurring: group.expenses
                .filter(
                  (expense) =>
                    !expense.isReimbursement &&
                    expense.recurrenceRule &&
                    expense.recurrenceRule !== RecurrenceRule.NONE &&
                    expense.recurringExpenseLink?.nextExpenseCreatedAt ===
                      null &&
                    (!expense.recurrenceEndDate ||
                      expense.recurrenceEndDate >= today),
                )
                .map((expense) => [
                  expense.amount,
                  expense.recurrenceRule as string,
                  expense.recurrenceInterval ?? 1,
                ]),
            }
          : undefined,
      }
    },
    async listExportRows(groupId, options) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return null
      const mark = `${group.version ?? 0}:${(tagsByGroup.get(groupId) ?? []).length}`
      if (options.part === 'activities') {
        return {
          mark,
          rows: applyActivityOptions(group.activities, {
            after: options.after as ActivityListCursor | undefined,
            length: options.length,
          }).map((activity) =>
            JSON.stringify([
              activity.id,
              activity.time,
              activity.activityType,
              activity.participantId,
              activity.expenseId,
              activity.data,
            ] satisfies ExportWireActivity),
          ),
        }
      }
      const byParticipant = <T extends { participantId: string }>(rows: T[]) =>
        [...rows].sort((a, b) => (a.participantId < b.participantId ? -1 : 1))
      return {
        mark,
        rows: applyExpenseOptions(group.expenses, {
          after: options.after as ExpenseListCursor | undefined,
          length: options.length,
        }).map((expense) =>
          JSON.stringify([
            expense.id,
            expense.createdAt,
            expense.expenseDate,
            expense.title,
            expense.categoryId,
            expense.amount,
            expense.originalAmount ?? null,
            expense.originalCurrency ?? null,
            expense.conversionRate ?? null,
            expense.isReimbursement ? 1 : 0,
            expense.splitMode,
            expense.recurrenceRule ?? null,
            expense.recurrenceInterval ?? null,
            expense.recurrenceEndDate ?? null,
            expense.notes ?? null,
            byParticipant(getExpensePaidBy(expense)).map((paidBy) => [
              paidBy.participantId,
              paidBy.amount,
            ]),
            byParticipant(expense.paidFor).map((paidFor) => [
              paidFor.participantId,
              paidFor.shares,
            ]),
            (expense.tags ?? []).map((tag) => tag.name),
            expense.documents.map((document) => [
              document.id,
              document.url,
              document.width,
              document.height,
            ]),
          ] satisfies ExportWireExpense),
        ),
      }
    },
    async listUserBalances(pairs) {
      return pairs.flatMap(({ groupId, participantId }) => {
        const group = groups.get(groupId)
        const participant = group?.participants.find(
          (item) => item.id === participantId,
        )
        if (!group || group.deletedAt || !participant) return []
        const sums = sumExpenseBalances(group.expenses).find(
          (row) => row.participantId === participantId,
        )
        return [
          {
            groupId,
            groupName: group.name,
            currency: group.currency,
            currencyCode: group.currencyCode ?? null,
            pinHash: group.pinHash ?? null,
            lastSeenAt: group.lastSeenAt ?? null,
            participantId,
            participantName: participant.name,
            paid: sums?.paid ?? 0,
            owed: sums?.owed ?? 0,
            ready: true,
          },
        ]
      })
    },
    async listTags(groupId) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return []
      return clone(tagsByGroup.get(groupId) ?? []).sort((a, b) =>
        a.name.localeCompare(b.name),
      )
    },
    async countTagLinks(of) {
      let count = 0
      for (const group of groups.values())
        for (const expense of group.expenses)
          if ('tagId' in of)
            count += (expense.tags ?? []).some((t) => t.id === of.tagId) ? 1 : 0
          else if (expense.id === of.expenseId)
            count += expense.tags?.length ?? 0
      return count
    },
    async deleteTag(groupId, tagId) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return false
      const store = tagsByGroup.get(groupId) ?? []
      const index = store.findIndex((tag) => tag.id === tagId)
      if (index < 0) return false
      store.splice(index, 1)
      for (const expense of group.expenses) {
        expense.tags = (expense.tags ?? []).filter((tag) => tag.id !== tagId)
      }
      return true
    },
    async hasDueRecurring(groupId, nowIso) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return false
      const now = new Date(nowIso).getTime()
      return group.expenses.some(
        (expense) =>
          expense.recurringExpenseLink &&
          expense.recurringExpenseLink.nextExpenseCreatedAt === null &&
          new Date(expense.recurringExpenseLink.nextExpenseDate).getTime() <=
            now &&
          !isPastRecurrenceEnd(
            expense.recurringExpenseLink.nextExpenseDate,
            expense.recurrenceEndDate,
          ),
      )
    },
    async listDueRecurringExpenses(groupId, nowIso) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return []
      const now = new Date(nowIso).getTime()
      return clone(
        group.expenses.filter(
          (expense) =>
            expense.recurringExpenseLink &&
            expense.recurringExpenseLink.nextExpenseCreatedAt === null &&
            new Date(expense.recurringExpenseLink.nextExpenseDate).getTime() <=
              now &&
            !isPastRecurrenceEnd(
              expense.recurringExpenseLink.nextExpenseDate,
              expense.recurrenceEndDate,
            ),
        ),
      )
    },
    async listOpenRecurringExpenses(groupId) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return []
      return applyExpenseOptions(
        group.expenses.filter(
          (expense) =>
            expense.recurringExpenseLink?.nextExpenseCreatedAt === null,
        ),
        { documents: false },
      )
    },
    async listSeriesExpenses(groupId, seriesId) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return []
      return applyExpenseOptions(
        group.expenses.filter(
          (expense) =>
            expense.recurringSeriesId === seriesId || expense.id === seriesId,
        ),
        { documents: false },
      )
    },
    async getImportState(groupId, checkExpenseIds = []) {
      const group = groups.get(groupId)
      if (!group) return null
      return {
        version: group.version ?? 0,
        deletedAt: group.deletedAt ?? null,
        participantIds: group.participants.map((p) => p.id),
        expenseCount: group.expenses.length,
        activityCount: group.activities.length,
        knownExpenseIds: checkExpenseIds.filter((id) =>
          group.expenses.some((expense) => expense.id === id),
        ),
      }
    },
    async appendImportChunk(groupId, expectedVersion, chunk) {
      const existing = groups.get(groupId)
      if (!existing || existing.deletedAt !== PENDING_CREATE_DELETED_AT) {
        return 'conflict'
      }
      if ((existing.version ?? 0) !== expectedVersion) return 'conflict'
      for (const expense of chunk.expenses) {
        for (const group of Array.from(groups.values())) {
          if (group.expenses.some((item) => item.id === expense.id)) {
            throw new Error(`UNIQUE constraint failed: expenses.id`)
          }
        }
      }
      existing.expenses.push(...clone(resolveTags(groupId, chunk.expenses)))
      existing.activities.push(...clone(chunk.activities))
      existing.lastActivityAt = chunk.at
      existing.version = expectedVersion + 1
      return 'ok' satisfies WriteResult
    },
    async publishImport(groupId, expectedVersion, at) {
      const existing = groups.get(groupId)
      if (!existing || existing.deletedAt !== PENDING_CREATE_DELETED_AT) {
        return 'conflict'
      }
      if ((existing.version ?? 0) !== expectedVersion) return 'conflict'
      existing.deletedAt = null
      existing.lastActivityAt = at
      existing.lastSeenAt = at
      existing.version = expectedVersion + 1
      return 'ok' satisfies WriteResult
    },
    async getBalances(groupId) {
      const group = groups.get(groupId)
      if (!group || group.deletedAt) return []
      return sumExpenseBalances(group.expenses).sort((a, b) =>
        a.participantId < b.participantId ? -1 : 1,
      )
    },
    async fillBalances(groupId, expectedVersion) {
      // Sums are derived on read here, so there is nothing to fill.
      return (groups.get(groupId)?.version ?? 0) === expectedVersion
    },
    async create(group) {
      if (groups.has(group.id)) throw new Error(`Group exists: ${group.id}`)
      groups.set(
        group.id,
        clone({
          ...group,
          expenses: resolveTags(group.id, group.expenses),
          version: group.version ?? 0,
        }),
      )
    },
    async save(group, expectedVersion, previous) {
      const existing = groups.get(group.id)
      if (!existing) return 'conflict'
      if ((existing.version ?? 0) !== expectedVersion) return 'conflict'
      const version = expectedVersion + 1
      group = { ...group, expenses: resolveTags(group.id, group.expenses) }
      if (previous) {
        // Patch the stored rows, like D1 does: `previous` may be a meta-only
        // snapshot with empty expense and activity lists.
        const patched = applyGroupChildPatch(
          clone(existing),
          diffGroupChildren(previous, group),
        )
        groups.set(group.id, {
          ...clone(group),
          participants: patched.participants,
          expenses: patched.expenses,
          activities: patched.activities,
          version,
        })
      } else {
        groups.set(group.id, clone({ ...group, version }))
      }
      return 'ok' satisfies WriteResult
    },
    async mutateExpenses(groupId, expectedVersion, mutation) {
      const existing = groups.get(groupId)
      if (!existing || existing.deletedAt) return 'conflict'
      if ((existing.version ?? 0) !== expectedVersion) return 'conflict'
      for (const expense of mutation.insertExpenses ?? []) {
        for (const group of Array.from(groups.values())) {
          if (group.expenses.some((item) => item.id === expense.id)) {
            throw new Error(`UNIQUE constraint failed: expenses.id`)
          }
        }
      }
      const patched = applyGroupChildPatch(clone(existing), {
        replaceParticipants: false,
        participants: [],
        deleteParticipantIds: [],
        deleteExpenseIds: mutation.deleteExpenseIds ?? [],
        upsertExpenses: resolveTags(groupId, [
          ...(mutation.insertExpenses ?? []),
          ...(mutation.upsertExpenses ?? []),
        ]),
        deleteActivityIds: [],
        insertActivities: mutation.insertActivities ?? [],
      })
      groups.set(groupId, {
        ...patched,
        lastActivityAt: mutation.lastActivityAt ?? new Date().toISOString(),
        version: expectedVersion + 1,
      })
      return 'ok' satisfies WriteResult
    },
    async delete(id) {
      groups.delete(id)
      for (const key of Array.from(pinAttempts.keys())) {
        if (key.startsWith(`${id}:`)) pinAttempts.delete(key)
      }
    },
    async listIds() {
      return Array.from(groups.keys())
    },
    async listExpiredGroups(deletedBeforeIso, importIdleIso, afterId, limit) {
      return Array.from(groups.values())
        .filter(
          (group) =>
            isExpired(group, deletedBeforeIso, importIdleIso) &&
            group.id > afterId,
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit)
        .map((group) => ({
          id: group.id,
          createdAt: group.createdAt,
          lastActivityAt: group.lastActivityAt ?? null,
          lastSeenAt: group.lastSeenAt ?? null,
          deletedAt: group.deletedAt ?? null,
        }))
    },
    async markGroupPurging(id, deletedBeforeIso, importIdleIso) {
      const group = groups.get(id)
      if (!group || !isExpired(group, deletedBeforeIso, importIdleIso)) {
        return false
      }
      group.deletedAt = PENDING_CREATE_DELETED_AT
      group.version = (group.version ?? 0) + 1
      return true
    },
    async purgeGroupSlice(id, limits) {
      const group = groups.get(id)
      const rows = 0
      if (!group) return { state: 'gone', rows }
      if (group.deletedAt !== PENDING_CREATE_DELETED_AT)
        return { state: 'skipped', rows }
      group.activities.splice(0, limits.activities)
      group.expenses.splice(0, limits.expenses)
      if (group.activities.length > 0 || group.expenses.length > 0) {
        return { state: 'more', rows }
      }
      await this.delete(id)
      return { state: 'gone', rows }
    },
    async softDeleteInactiveGroups(deletedAt, inactiveBeforeIso, limit) {
      let changed = 0
      for (const group of Array.from(groups.values())) {
        if (changed >= limit) break
        if (group.deletedAt) continue
        if (getLastActivityAt(group) >= new Date(inactiveBeforeIso)) continue
        group.deletedAt = deletedAt
        group.version = (group.version ?? 0) + 1
        changed += 1
      }
      return changed
    },
    async listGroupIdsWithDueRecurring(nowIso, page) {
      const now = new Date(nowIso).getTime()
      const due = Array.from(groups.values())
        .filter(
          (group) =>
            !group.deletedAt &&
            group.expenses.some(
              (expense) =>
                expense.recurringExpenseLink?.nextExpenseCreatedAt === null &&
                new Date(
                  expense.recurringExpenseLink.nextExpenseDate,
                ).getTime() <= now &&
                !isPastRecurrenceEnd(
                  expense.recurringExpenseLink.nextExpenseDate,
                  expense.recurrenceEndDate,
                ),
            ),
        )
        .map((group) => group.id)
        .sort()
      return page
        ? due.filter((id) => id > page.after).slice(0, page.limit)
        : due
    },
    async prunePinAttempts(beforeMs) {
      let removed = 0
      for (const [key, state] of Array.from(pinAttempts.entries())) {
        if (
          state.windowStart < beforeMs &&
          (state.lockedUntil === null || state.lockedUntil < beforeMs)
        ) {
          pinAttempts.delete(key)
          removed += 1
        }
      }
      return removed
    },
    async bumpLastSeen(id, seenAt, minIntervalMs = 60 * 60 * 1000) {
      const group = groups.get(id)
      if (!group) return
      const previous = group.lastSeenAt
        ? new Date(group.lastSeenAt).getTime()
        : 0
      if (Date.now() - previous < minIntervalMs) return
      group.lastSeenAt = seenAt
    },
    async bumpLastSeenMany(ids, seenAt, minIntervalMs) {
      for (const id of ids) await this.bumpLastSeen(id, seenAt, minIntervalMs)
    },
    async getPinAttempt(groupId, clientKey) {
      return pinAttempts.get(`${groupId}:${clientKey}`) ?? null
    },
    async reservePinAttempt(groupId, clientKey, now, limits) {
      const key = `${groupId}:${clientKey}`
      const next = nextPinAttemptState(
        pinAttempts.get(key) ?? null,
        now,
        limits,
      )
      pinAttempts.set(key, next)
      return next
    },
    async reserveWrite({ scope, clientKey, dayStart, amount, max, rows }) {
      const key = `${scope}:${clientKey}`
      const last = pinAttempts.get(key)
      const used = last?.windowStart === dayStart ? last.failCount : 0
      if (used + amount > max) return 'address'
      if (!(await this.reserveRows('write_rows', rows, WRITE_ROWS_PER_DAY)))
        return 'total'
      pinAttempts.set(key, {
        failCount: used + amount,
        windowStart: dayStart,
        lockedUntil: null,
      })
      return 'ok'
    },
    async reserveRows(share, rows, max) {
      const key = `${share}:${new Date().toISOString().slice(0, 10)}`
      const used = rowShares.get(key) ?? 0
      if (used + rows > max) return false
      rowShares.set(key, used + rows)
      return true
    },
    async releasePinAttempt(groupId, clientKey, maxFailures) {
      const state = pinAttempts.get(`${groupId}:${clientKey}`)
      if (!state) return
      state.failCount = Math.max(state.failCount - 1, 0)
      if (state.failCount < maxFailures) state.lockedUntil = null
    },
    async putPinAttempt(groupId, clientKey, state) {
      pinAttempts.set(`${groupId}:${clientKey}`, { ...state })
    },
  }
}
