import type { PaidForOwed, ParticipantBalanceRow } from '@/lib/balance-ledger'
import type {
  ActivityListCursor,
  ExpenseListCursor,
} from '@/lib/db/list-cursor'
import type { ExportRowsPage } from '@/lib/export-rows'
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

/** One participant's ledger sums in one group, for the "My groups" total. */
export type UserBalanceRow = {
  groupId: string
  groupName: string
  currency: string
  currencyCode: string | null
  /** Server-only: decides whether the caller may see the row. */
  pinHash: string | null
  lastSeenAt: string | null
  participantId: string
  participantName: string
  paid: number
  owed: number
  /** False while the group's ledger is not filled: the sums are not valid. */
  ready: boolean
}

/** What one purge step did with a group. */
export type PurgeResult = {
  state: 'gone' | 'more' | 'skipped'
  /** Rows this wrote, as D1 counts them: deletes and index entries. */
  rows: number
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
  /**
   * One page of the export file's expenses or activities, newest first, with
   * the group's mark, in one read. Null for a missing or deleted group. See
   * src/lib/export-rows.ts.
   */
  listExportRows(
    groupId: string,
    options: {
      part: 'expenses' | 'activities'
      after?: ExpenseListCursor | ActivityListCursor
      length: number
    },
  ): Promise<ExportRowsPage | null>
  /**
   * The ledger sums of one participant in each of several groups, in ONE
   * read whatever the number of groups. Deleted and unknown groups, and
   * participants that are not in their group, are left out.
   */
  listUserBalances(
    pairs: { groupId: string; participantId: string }[],
  ): Promise<UserBalanceRow[]>
  /** The group's tags, by name. */
  listTags(groupId: string): Promise<{ id: string; name: string }[]>
  /** How many tags an expense has, or how many expenses a tag is on. */
  countTagLinks(of: { expenseId: string } | { tagId: string }): Promise<number>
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
  /**
   * Groups to purge, by id after `afterId`: deleted before
   * `deletedBeforeIso`, and no import that got a chunk since `importIdleIso`.
   */
  listExpiredGroups(
    deletedBeforeIso: string,
    importIdleIso: string,
    afterId: string,
    limit: number,
  ): Promise<GroupLifecycleRow[]>
  /**
   * Make an expired group unrestorable before its rows go: it gets the
   * pending mark, which every read and write treats as "no such group".
   * False when it is not expired any more (restored meanwhile).
   */
  markGroupPurging(
    id: string,
    deletedBeforeIso: string,
    importIdleIso: string,
  ): Promise<boolean>
  /**
   * Delete up to `limits` rows of a group that has the pending mark, and the
   * group itself once nothing is left. One transaction; safe to repeat. A
   * large group takes several calls, so one call never writes more rows than
   * a day of D1's free plan allows.
   */
  purgeGroupSlice(
    id: string,
    limits: { expenses: number; activities: number },
  ): Promise<PurgeResult>
  /**
   * Soft-delete up to `limit` live groups last touched before
   * `inactiveBeforeIso`. Returns how many.
   */
  softDeleteInactiveGroups(
    deletedAt: string,
    inactiveBeforeIso: string,
    limit: number,
  ): Promise<number>
  /**
   * Live groups that have at least one recurring link due by `nowIso`, by
   * id; with `page`, those after `page.after`, at most `page.limit`.
   */
  listGroupIdsWithDueRecurring(
    nowIso: string,
    page?: { after: string; limit: number },
  ): Promise<string[]>
  /** Drop rate-limit rows whose window and lock both ended before `beforeMs`. */
  prunePinAttempts(beforeMs: number): Promise<number>
  bumpLastSeen(
    id: string,
    seenAt: string,
    minIntervalMs?: number,
  ): Promise<void>
  /** `bumpLastSeen` for several groups in one write. */
  bumpLastSeenMany(
    ids: string[],
    seenAt: string,
    minIntervalMs?: number,
  ): Promise<void>
  getPinAttempt(
    groupId: string,
    clientKey: string,
  ): Promise<PinAttemptState | null>
  /**
   * Record one PIN failure in a single write. Callers reject when
   * `failCount` is above the limit. While a lock runs nothing is written, so
   * a flood of refused tries costs no rows.
   */
  reservePinAttempt(
    groupId: string,
    clientKey: string,
    now: number,
    limits: { windowMs: number; maxFailures: number; lockMs: number },
  ): Promise<PinAttemptState>
  /**
   * Count a write before it is made: `amount` for the address in `scope`, and
   * `rows` in the share of the day all addresses have together. Both or
   * neither; a refused one writes nothing. Says which of the two was full.
   */
  reserveWrite(use: {
    scope: string
    clientKey: string
    /** Start of the UTC day (ms). */
    dayStart: number
    amount: number
    max: number
    rows: number
  }): Promise<'ok' | 'address' | 'total'>
  /**
   * Count `rows` in a share of the UTC day. False, and nothing written, when
   * they do not fit under `max`.
   */
  reserveRows(share: RowShare, rows: number, max: number): Promise<boolean>
  /**
   * Take back one try counted by reservePinAttempt: the PIN was right. Also
   * ends a lock that this try started, when it was the last of `maxFailures`.
   */
  releasePinAttempt(
    groupId: string,
    clientKey: string,
    maxFailures: number,
  ): Promise<void>
  putPinAttempt(
    groupId: string,
    clientKey: string,
    state: PinAttemptState,
  ): Promise<void>
}

/** Counters of rows written in a day, as keys of `app_state`. */
export type RowShare = 'write_rows' | 'recurring_rows'

export const WRITE_RETRIES = 8
