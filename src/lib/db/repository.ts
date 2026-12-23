import type { PaidForOwed, ParticipantBalanceRow } from '@/lib/balance-ledger'
import type {
  ActivityListCursor,
  ExpenseListCursor,
} from '@/lib/db/list-cursor'
import type { Activity, Expense, GroupDocument } from '@/lib/kv/types'
import type { StatsRowsPage } from '@/lib/stats-rows'

export type { ActivityListCursor, ExpenseListCursor }

export type WriteResult = 'ok' | 'conflict'

export type PinAttemptState = {
  failCount: number
  windowStart: number
  lockedUntil: number | null
}

export type GroupSummary = {
  id: string
  name: string
  information: string | null
  currency: string
  currencyCode: string | null
  createdAt: string
  deletedAt: string | null
  participantCount: number
  /** Server-only. Strip before sending a summary to the client. */
  pinHash: string | null
}

export type GroupLifecycleRow = {
  id: string
  createdAt: string
  lastActivityAt: string | null
  lastSeenAt: string | null
  deletedAt: string | null
}

/** Group row + participants; no expenses or activities. */
export type GroupMeta = Omit<GroupDocument, 'expenses' | 'activities'>

export type ExpenseListOptions = {
  after?: ExpenseListCursor
  length?: number
  filter?: string
  /** Expenses with any of these tags (OR with `untagged`). */
  tagIds?: string[]
  /** Expenses without any tag (OR with `tagIds`). */
  untagged?: boolean
  /** Default true. Balances/stats skip documents and recurring links. */
  documents?: boolean
  recurring?: boolean
}

export type ActivityListOptions = {
  after?: ActivityListCursor
  length?: number
}

export type GroupExpenseMutation = {
  /** New rows. The insert fails if the id exists anywhere, even in another group. */
  insertExpenses?: Expense[]
  upsertExpenses?: Expense[]
  deleteExpenseIds?: string[]
  insertActivities?: Activity[]
  lastActivityAt?: string | null
}

export type ImportState = {
  version: number
  deletedAt: string | null
  participantIds: string[]
  expenseCount: number
  activityCount: number
  knownExpenseIds: string[]
}

export interface GroupRepository {
  get(id: string): Promise<GroupDocument | null>
  /** Header/PIN reads — does not hydrate expenses or activities. */
  getMeta(id: string): Promise<GroupMeta | null>
  /** Metadata only — used by /groups so large expense graphs are not loaded. */
  listSummaries(ids: string[]): Promise<GroupSummary[]>
  listExpenses(
    groupId: string,
    options?: ExpenseListOptions,
  ): Promise<Expense[]>
  listExpensesByIds(groupId: string, ids: string[]): Promise<Expense[]>
  countExpenses(groupId: string, filter?: string): Promise<number>
  listActivities(
    groupId: string,
    options?: ActivityListOptions,
  ): Promise<Activity[]>
  getExpense(groupId: string, expenseId: string): Promise<Expense | null>
  /** Primary key is global. Create must not upsert over another group's row. */
  expenseIdExists(expenseId: string): Promise<boolean>
  /** Distinct payer/share participant ids — no expense rows. */
  listExpenseParticipantIds(groupId: string): Promise<string[]>
  /**
   * One page of what the browser computes the stats from, newest first, in
   * one read. Null for a missing or deleted group. See src/lib/stats-rows.ts.
   */
  listStatsRows(
    groupId: string,
    options: {
      after?: ExpenseListCursor
      length: number
      /** Participants, tags and active recurring expenses: first page only. */
      header: boolean
    },
  ): Promise<StatsRowsPage | null>
  /** The group's tags, by name. */
  listTags(groupId: string): Promise<{ id: string; name: string }[]>
  /**
   * Delete one tag of the group and unlink it from every expense. False when
   * the group is gone or has no such tag.
   */
  deleteTag(groupId: string, tagId: string): Promise<boolean>
  /** Cheap check so list pages do not hydrate the group when nothing is due. */
  hasDueRecurring(groupId: string, nowIso: string): Promise<boolean>
  /**
   * Per-participant ledger sums, one row per participant. `[]` for a missing
   * or deleted group; `null` while the group's ledger is not filled yet.
   */
  getBalances(groupId: string): Promise<ParticipantBalanceRow[] | null>
  /**
   * Store `owed` on paid-for rows written before the ledger existed and
   * rebuild the sums. False (nothing written) if the group changed since
   * `expectedVersion`.
   */
  fillBalances(
    groupId: string,
    expectedVersion: number,
    owed: PaidForOwed[],
  ): Promise<boolean>
  /**
   * Expenses whose open recurring link is due by `nowIso`, fully loaded.
   * `[]` for a missing or deleted group.
   */
  listDueRecurringExpenses(groupId: string, nowIso: string): Promise<Expense[]>
  /**
   * The expenses whose recurring link is open (no next copy yet), without
   * documents. The Recurring tab reads these, not every expense of the group.
   */
  listOpenRecurringExpenses(groupId: string): Promise<Expense[]>
  /**
   * The occurrences of one series, newest first, without documents: the
   * expenses with that series id, and the one with that id.
   */
  listSeriesExpenses(groupId: string, seriesId: string): Promise<Expense[]>
  /**
   * An import still being written (see `PENDING_CREATE_DELETED_AT`), in one
   * read. `knownExpenseIds` are those of `checkExpenseIds` the group holds.
   * Null when there is no such group.
   */
  getImportState(
    groupId: string,
    checkExpenseIds?: string[],
  ): Promise<ImportState | null>
  /**
   * Add rows to a pending import as one guarded write. The group version
   * counts the chunks: `expectedVersion` is the chunk's index, so a chunk is
   * written once, in order, and a retry of a written one is a conflict.
   */
  appendImportChunk(
    groupId: string,
    expectedVersion: number,
    chunk: { expenses: Expense[]; activities: Activity[]; at: string },
  ): Promise<WriteResult>
  /** Make a pending import visible once `expectedVersion` chunks are in. */
  publishImport(
    groupId: string,
    expectedVersion: number,
    at: string,
  ): Promise<WriteResult>
  create(group: GroupDocument): Promise<void>
  /**
   * Replace the stored group if `expectedVersion` still matches.
   * Increments `group.version` on success.
   * When `previous` is passed, only changed child rows are written.
   */
  save(
    group: GroupDocument,
    expectedVersion: number,
    previous?: GroupDocument,
  ): Promise<WriteResult>
  /**
   * Write expense/activity rows without loading the group document.
   * Bumps `version` when `expectedVersion` still matches.
   */
  mutateExpenses(
    groupId: string,
    expectedVersion: number,
    mutation: GroupExpenseMutation,
  ): Promise<WriteResult>
  delete(id: string): Promise<void>
  listIds(): Promise<string[]>
  /** Timestamps only, one row per group. Drives the cleanup cron. */
  listLifecycle(): Promise<GroupLifecycleRow[]>
  /**
   * Soft-delete a group only if it is still live and was last touched before
   * `inactiveBeforeIso`. Returns false when it changed since it was listed.
   */
  softDeleteIfInactive(
    id: string,
    deletedAt: string,
    inactiveBeforeIso: string,
  ): Promise<boolean>
  /** Live groups that have at least one recurring link due by `nowIso`. */
  listGroupIdsWithDueRecurring(nowIso: string): Promise<string[]>
  /** Drop rate-limit rows whose window and lock both ended before `beforeMs`. */
  prunePinAttempts(beforeMs: number): Promise<number>
  bumpLastSeen(
    id: string,
    seenAt: string,
    minIntervalMs?: number,
  ): Promise<void>
  getPinAttempt(
    groupId: string,
    clientKey: string,
  ): Promise<PinAttemptState | null>
  /**
   * Record one PIN failure in a single write. Callers reject when
   * `failCount` is above the limit.
   */
  reservePinAttempt(
    groupId: string,
    clientKey: string,
    now: number,
    limits: { windowMs: number; maxFailures: number; lockMs: number },
  ): Promise<PinAttemptState>
  putPinAttempt(
    groupId: string,
    clientKey: string,
    state: PinAttemptState,
  ): Promise<void>
}

export const WRITE_RETRIES = 8
