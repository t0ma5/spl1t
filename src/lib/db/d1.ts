import {
  expenseOwedAmounts,
  type ParticipantBalanceRow,
} from '@/lib/balance-ledger'
import { WRITE_ROWS_PER_DAY } from '@/lib/daily-limits'
import { getD1, type SqlDatabase, type SqlStatement } from '@/lib/db/client'
import { diffGroupChildren } from '@/lib/db/group-patch'
import type {
  ActivityListCursor,
  ActivityListOptions,
  ExpenseListCursor,
  ExpenseListOptions,
  GroupExpenseMutation,
  GroupMeta,
  GroupRepository,
  GroupSummary,
  PinAttemptState,
  PurgeResult,
  UserBalanceRow,
  WriteResult,
} from '@/lib/db/repository'
import { PENDING_CREATE_DELETED_AT } from '@/lib/group-lifecycle'
import {
  type Activity,
  ActivityType,
  type Expense,
  type ExpenseDocument,
  type ExpensePaidBy,
  type ExpensePaidFor,
  type ExpenseTag,
  getExpensePaidBy,
  type GroupDocument,
  RecurrenceRule,
  type RecurringExpenseLink,
  SplitMode,
} from '@/lib/kv/types'
import { parsePaymentMethods } from '@/lib/payment-methods'
import { randomId } from '@/lib/randomId'
import { STATS_SPLIT_MODES } from '@/lib/stats-rows'
import { normalizeTagName, TAG_FILTER_MAX, uniqueExpenseTags } from '@/lib/tags'

type GroupRow = {
  id: string
  name: string
  information: string | null
  currency: string
  currency_code: string | null
  pin_hash: string | null
  default_split_mode: string
  fixed_expense_date_groups: number
  version: number
  created_at: string
  last_activity_at: string | null
  last_seen_at: string | null
  deleted_at: string | null
}

type ParticipantRow = {
  id: string
  group_id: string
  name: string
  sort_order: number
  payment_methods: string | null
}

function rowToParticipant(row: ParticipantRow) {
  return {
    id: row.id,
    name: row.name,
    groupId: row.group_id,
    paymentMethods: parsePaymentMethods(row.payment_methods),
  }
}

type ExpenseRow = {
  id: string
  group_id: string
  expense_date: string
  title: string
  category_id: number
  amount: number
  original_amount: number | null
  original_currency: string | null
  conversion_rate: number | null
  is_reimbursement: number
  split_mode: string
  created_at: string
  notes: string | null
  recurrence_rule: string | null
  /** Added by migration 0007. */
  recurring_series_id?: string | null
  /** Added by migration 0008. */
  recurrence_interval?: number
  recurrence_end_date?: string | null
}

function bool01(value: boolean | null | undefined): number {
  return value ? 1 : 0
}

/** Run reads as one batch; the rows of each statement, in order. */
async function batchRows(
  db: SqlDatabase,
  stmts: SqlStatement[],
): Promise<unknown[][]> {
  const results = await db.batch(stmts)
  return results.map((result) => result.results)
}

function participantsSelect(db: SqlDatabase, groupId: string): SqlStatement {
  return db
    .prepare(
      'SELECT * FROM participants WHERE group_id = ? ORDER BY sort_order ASC, name ASC',
    )
    .bind(groupId)
}

async function loadGroup(
  db: SqlDatabase,
  id: string,
): Promise<GroupDocument | null> {
  // One batch is one D1 query; Workers Free allows 50 per request.
  const [groupRows, participantRows, expenseRows, activityRows] =
    await batchRows(db, [
      db.prepare('SELECT * FROM groups WHERE id = ?').bind(id),
      participantsSelect(db, id),
      db
        .prepare(
          'SELECT * FROM expenses WHERE group_id = ? ORDER BY expense_date DESC, created_at DESC',
        )
        .bind(id),
      activitiesSelect(db, id),
    ])
  const group = (groupRows as GroupRow[])[0]
  if (!group) return null

  const expenses = await hydrateExpenses(db, expenseRows as ExpenseRow[])
  const activities = (activityRows as ActivityRow[]).map(rowToActivity)

  return {
    id: group.id,
    name: group.name,
    information: group.information,
    currency: group.currency,
    currencyCode: group.currency_code,
    pinHash: group.pin_hash,
    defaultSplitMode:
      (group.default_split_mode as SplitMode) ?? SplitMode.EVENLY,
    fixedExpenseDateGroups: group.fixed_expense_date_groups === 1,
    version: group.version,
    createdAt: group.created_at,
    lastActivityAt: group.last_activity_at,
    lastSeenAt: group.last_seen_at,
    deletedAt: group.deleted_at,
    participants: (participantRows as ParticipantRow[]).map(rowToParticipant),
    expenses,
    activities,
  }
}

function groupMetaBinds(group: GroupDocument) {
  return [
    group.name,
    group.information ?? null,
    group.currency,
    group.currencyCode ?? null,
    group.pinHash ?? null,
    group.defaultSplitMode ?? SplitMode.EVENLY,
    bool01(group.fixedExpenseDateGroups),
    group.createdAt,
    group.lastActivityAt ?? null,
    group.lastSeenAt ?? null,
    group.deletedAt ?? null,
    group.id,
  ]
}

/** D1 allows at most 100 bound parameters per statement. */
const D1_MAX_BOUND_PARAMETERS = 100

/**
 * Multi-row inserts: as many rows per statement as the parameter limit
 * allows. A batch is one D1 query however many statements it holds, but
 * fewer statements keep a large write small and fast.
 */
function rowInserts(
  db: SqlDatabase,
  sqlBeforeValues: string,
  rows: unknown[][],
  sqlAfterValues = '',
): SqlStatement[] {
  if (rows.length === 0) return []
  const width = rows[0].length
  const size = Math.max(1, Math.floor(D1_MAX_BOUND_PARAMETERS / width))
  const tuple = `(${Array(width).fill('?').join(', ')})`
  const stmts: SqlStatement[] = []
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size)
    stmts.push(
      db
        .prepare(
          `${sqlBeforeValues} VALUES ${chunk.map(() => tuple).join(', ')} ${sqlAfterValues}`,
        )
        .bind(...chunk.flat()),
    )
  }
  return stmts
}

function participantUpserts(
  db: SqlDatabase,
  groupId: string,
  participants: GroupDocument['participants'],
): SqlStatement[] {
  return rowInserts(
    db,
    'INSERT INTO participants (id, group_id, name, sort_order, payment_methods)',
    participants.map((participant, index) => [
      participant.id,
      groupId,
      participant.name,
      index,
      participant.paymentMethods?.length
        ? JSON.stringify(participant.paymentMethods)
        : null,
    ]),
    `ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       sort_order = excluded.sort_order,
       payment_methods = excluded.payment_methods
     WHERE participants.group_id = excluded.group_id`,
  )
}

/** Lowercased in JS: SQLite LOWER() only folds ASCII, so Ä would never match ä. */
export function expenseSearchText(title: string, notes: string | null): string {
  return `${title}
${notes ?? ''}`.toLowerCase()
}

/**
 * Rows of all `expenses`, table by table: expense rows first, since the
 * child rows reference them. An upsert expects the old child rows to be gone
 * already (expenseChildDeletes).
 */
function expenseInserts(
  db: SqlDatabase,
  groupId: string,
  expenses: GroupDocument['expenses'],
  mode: 'insert' | 'upsert' = 'upsert',
): SqlStatement[] {
  if (expenses.length === 0) return []
  // A plain insert lets the primary key reject an id that already exists in
  // any group. Upserts never move a row to another group.
  const onConflict =
    mode === 'insert'
      ? ''
      : `ON CONFLICT(id) DO UPDATE SET
          expense_date = excluded.expense_date,
          title = excluded.title,
          category_id = excluded.category_id,
          amount = excluded.amount,
          original_amount = excluded.original_amount,
          original_currency = excluded.original_currency,
          conversion_rate = excluded.conversion_rate,
          is_reimbursement = excluded.is_reimbursement,
          split_mode = excluded.split_mode,
          created_at = excluded.created_at,
          notes = excluded.notes,
          recurrence_rule = excluded.recurrence_rule,
          search_text = excluded.search_text,
          recurring_series_id = excluded.recurring_series_id,
          recurrence_interval = excluded.recurrence_interval,
          recurrence_end_date = excluded.recurrence_end_date
         WHERE expenses.group_id = excluded.group_id`
  const paidByRows: unknown[][] = []
  const paidForRows: unknown[][] = []
  const documentRows: unknown[][] = []
  const linkRows: unknown[][] = []
  const tagStmts: SqlStatement[] = []
  for (const expense of expenses) {
    for (const paidBy of getExpensePaidBy(expense)) {
      paidByRows.push([expense.id, paidBy.participantId, paidBy.amount])
    }
    const owed = new Map(
      expenseOwedAmounts(expense).map((row) => [row.participantId, row.owed]),
    )
    for (const paidFor of expense.paidFor ?? []) {
      paidForRows.push([
        expense.id,
        paidFor.participantId,
        paidFor.shares,
        owed.get(paidFor.participantId) ?? 0,
      ])
    }
    for (const document of expense.documents) {
      documentRows.push([
        document.id,
        expense.id,
        document.url,
        document.width,
        document.height,
      ])
    }
    if (expense.recurringExpenseLink) {
      const link = expense.recurringExpenseLink
      linkRows.push([
        link.id,
        groupId,
        expense.id,
        link.nextExpenseCreatedAt,
        link.nextExpenseDate,
        link.anchorDay,
      ])
    }
    tagStmts.push(...expenseTagInserts(db, groupId, expense))
  }
  return [
    ...rowInserts(
      db,
      `INSERT INTO expenses (
        id, group_id, expense_date, title, category_id, amount,
        original_amount, original_currency, conversion_rate, is_reimbursement,
        split_mode, created_at, notes, recurrence_rule, search_text,
        recurring_series_id, recurrence_interval, recurrence_end_date
      )`,
      expenses.map((expense) => [
        expense.id,
        groupId,
        expense.expenseDate,
        expense.title,
        expense.categoryId,
        expense.amount,
        expense.originalAmount,
        expense.originalCurrency,
        expense.conversionRate,
        bool01(expense.isReimbursement),
        expense.splitMode,
        expense.createdAt,
        expense.notes,
        expense.recurrenceRule,
        expenseSearchText(expense.title, expense.notes),
        expense.recurringSeriesId ?? null,
        expense.recurrenceInterval ?? 1,
        expense.recurrenceEndDate ?? null,
      ]),
      onConflict,
    ),
    ...rowInserts(
      db,
      'INSERT INTO expense_paid_by (expense_id, participant_id, amount)',
      paidByRows,
    ),
    ...rowInserts(
      db,
      'INSERT INTO expense_paid_for (expense_id, participant_id, shares, owed)',
      paidForRows,
    ),
    ...rowInserts(
      db,
      'INSERT INTO expense_documents (id, expense_id, url, width, height)',
      documentRows,
    ),
    ...rowInserts(
      db,
      `INSERT INTO recurring_expense_links (
        id, group_id, current_frame_expense_id, next_expense_created_at, next_expense_date, anchor_day
      )`,
      linkRows,
      `ON CONFLICT(id) DO UPDATE SET
        group_id = excluded.group_id,
        current_frame_expense_id = excluded.current_frame_expense_id,
        next_expense_created_at = excluded.next_expense_created_at,
        next_expense_date = excluded.next_expense_date,
        anchor_day = excluded.anchor_day`,
    ),
    ...tagStmts,
  ]
}

/**
 * Link an expense to its tags. A tag with an id is linked only while it still
 * exists in this group, so a stale selection cannot bring back a deleted tag.
 * A name without an id reuses the group's tag of that name or creates it.
 */
function expenseTagInserts(
  db: SqlDatabase,
  groupId: string,
  expense: GroupDocument['expenses'][number],
): SqlStatement[] {
  const stmts: SqlStatement[] = []
  for (const tag of uniqueExpenseTags(expense.tags ?? [])) {
    if (tag.id) {
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO expense_tags (expense_id, tag_id)
             SELECT ?, id FROM tags WHERE id = ? AND group_id = ?`,
          )
          .bind(expense.id, tag.id, groupId),
      )
      continue
    }
    const normalizedName = normalizeTagName(tag.name)
    stmts.push(
      db
        .prepare(
          `INSERT INTO tags (id, group_id, name, normalized_name)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(group_id, normalized_name) DO NOTHING`,
        )
        .bind(randomId(), groupId, tag.name.trim(), normalizedName),
      db
        .prepare(
          `INSERT OR IGNORE INTO expense_tags (expense_id, tag_id)
           SELECT ?, id FROM tags WHERE group_id = ? AND normalized_name = ?`,
        )
        .bind(expense.id, groupId, normalizedName),
    )
  }
  return stmts
}

function activityInserts(
  db: SqlDatabase,
  activities: GroupDocument['activities'],
): SqlStatement[] {
  return rowInserts(
    db,
    `INSERT INTO activities (
      id, group_id, time, activity_type, participant_id, expense_id, data
    )`,
    activities.map((activity) => [
      activity.id,
      activity.groupId,
      activity.time,
      activity.activityType,
      activity.participantId,
      activity.expenseId,
      activity.data,
    ]),
  )
}

function inDeletes(
  db: SqlDatabase,
  sqlBeforeIn: string,
  ids: string[],
): SqlStatement[] {
  const stmts: SqlStatement[] = []
  const size = D1_MAX_BOUND_PARAMETERS
  for (let i = 0; i < ids.length; i += size) {
    const chunk = ids.slice(i, i + size)
    const placeholders = chunk.map(() => '?').join(',')
    stmts.push(db.prepare(`${sqlBeforeIn} (${placeholders})`).bind(...chunk))
  }
  return stmts
}

/** Child rows of the expenses; `expenseDeletes` also removes the expenses. */
function expenseChildDeletes(
  db: SqlDatabase,
  expenseIds: string[],
): SqlStatement[] {
  return [
    ...inDeletes(
      db,
      'DELETE FROM expense_documents WHERE expense_id IN',
      expenseIds,
    ),
    ...inDeletes(
      db,
      'DELETE FROM expense_tags WHERE expense_id IN',
      expenseIds,
    ),
    ...inDeletes(
      db,
      'DELETE FROM recurring_expense_links WHERE current_frame_expense_id IN',
      expenseIds,
    ),
    ...inDeletes(
      db,
      'DELETE FROM expense_paid_by WHERE expense_id IN',
      expenseIds,
    ),
    ...inDeletes(
      db,
      'DELETE FROM expense_paid_for WHERE expense_id IN',
      expenseIds,
    ),
  ]
}

function expenseDeletes(db: SqlDatabase, expenseIds: string[]): SqlStatement[] {
  return [
    ...expenseChildDeletes(db, expenseIds),
    ...inDeletes(db, 'DELETE FROM expenses WHERE id IN', expenseIds),
  ]
}

function childInserts(db: SqlDatabase, group: GroupDocument): SqlStatement[] {
  return [
    ...participantUpserts(db, group.id, group.participants),
    ...expenseInserts(db, group.id, group.expenses, 'insert'),
    ...activityInserts(db, group.activities),
  ]
}

function childPatchStatements(
  db: SqlDatabase,
  group: GroupDocument,
  previous: GroupDocument,
): SqlStatement[] {
  const patch = diffGroupChildren(previous, group)
  const stmts: SqlStatement[] = []

  stmts.push(...expenseDeletes(db, patch.deleteExpenseIds))

  if (patch.replaceParticipants) {
    stmts.push(...participantUpserts(db, group.id, patch.participants))
  }

  stmts.push(
    ...expenseChildDeletes(
      db,
      patch.upsertExpenses.map((expense) => expense.id),
    ),
    ...expenseInserts(db, group.id, patch.upsertExpenses),
  )

  stmts.push(
    ...inDeletes(
      db,
      'DELETE FROM participants WHERE id IN',
      patch.deleteParticipantIds,
    ),
    ...inDeletes(
      db,
      'DELETE FROM activities WHERE id IN',
      patch.deleteActivityIds,
    ),
    ...activityInserts(db, patch.insertActivities),
  )

  return stmts
}

function expenseMutationStatements(
  db: SqlDatabase,
  groupId: string,
  mutation: GroupExpenseMutation,
): SqlStatement[] {
  const upsertExpenses = mutation.upsertExpenses ?? []
  return [
    ...expenseDeletes(db, mutation.deleteExpenseIds ?? []),
    ...expenseInserts(db, groupId, mutation.insertExpenses ?? [], 'insert'),
    ...expenseChildDeletes(
      db,
      upsertExpenses.map((expense) => expense.id),
    ),
    ...expenseInserts(db, groupId, upsertExpenses),
    ...activityInserts(db, mutation.insertActivities ?? []),
  ]
}

function childDeletes(db: SqlDatabase, groupId: string): SqlStatement[] {
  return [
    db.prepare('DELETE FROM activities WHERE group_id = ?').bind(groupId),
    db
      .prepare(
        'DELETE FROM expense_documents WHERE expense_id IN (SELECT id FROM expenses WHERE group_id = ?)',
      )
      .bind(groupId),
    // Tag rows stay: the expenses written back next still link to them by id.
    db
      .prepare(
        'DELETE FROM expense_tags WHERE expense_id IN (SELECT id FROM expenses WHERE group_id = ?)',
      )
      .bind(groupId),
    db
      .prepare('DELETE FROM recurring_expense_links WHERE group_id = ?')
      .bind(groupId),
    db
      .prepare(
        'DELETE FROM expense_paid_by WHERE expense_id IN (SELECT id FROM expenses WHERE group_id = ?)',
      )
      .bind(groupId),
    db
      .prepare(
        'DELETE FROM expense_paid_for WHERE expense_id IN (SELECT id FROM expenses WHERE group_id = ?)',
      )
      .bind(groupId),
    db.prepare('DELETE FROM expenses WHERE group_id = ?').bind(groupId),
    db.prepare('DELETE FROM participants WHERE group_id = ?').bind(groupId),
  ]
}

/**
 * Rebuild the group's participant_balances from its paid-by and paid-for
 * rows. Runs inside every expense write, so reads never see stale sums. The
 * group counts as ready only when no paid-for row is missing `owed`.
 */
function balanceRefresh(db: SqlDatabase, groupId: string): SqlStatement[] {
  return [
    // Only a balance that changed is written: every row counts against the
    // daily allowance. Someone who is on no expense any more gets 0 and 0 from
    // the last SELECT, and their row goes in the next statement.
    db
      .prepare(
        `INSERT INTO participant_balances (group_id, participant_id, paid, owed)
         SELECT ?1, participant_id, SUM(paid), SUM(owed) FROM (
           SELECT pb.participant_id, pb.amount AS paid, 0 AS owed
           FROM expense_paid_by pb
           INNER JOIN expenses e ON e.id = pb.expense_id
           WHERE e.group_id = ?1
           UNION ALL
           SELECT pf.participant_id, 0 AS paid, IFNULL(pf.owed, 0) AS owed
           FROM expense_paid_for pf
           INNER JOIN expenses e ON e.id = pf.expense_id
           WHERE e.group_id = ?1
           UNION ALL
           SELECT participant_id, 0 AS paid, 0 AS owed
           FROM participant_balances WHERE group_id = ?1
         )
         WHERE true
         GROUP BY participant_id
         ON CONFLICT(group_id, participant_id) DO UPDATE SET
           paid = excluded.paid, owed = excluded.owed
         WHERE participant_balances.paid <> excluded.paid
            OR participant_balances.owed <> excluded.owed`,
      )
      .bind(groupId),
    // 0 and 0 can also belong to someone on an expense (a share that rounds to
    // nothing), so the expenses are asked, for such rows only.
    db
      .prepare(
        `DELETE FROM participant_balances
         WHERE group_id = ?1 AND paid = 0 AND owed = 0
           AND NOT EXISTS (
             SELECT 1 FROM expenses e WHERE e.group_id = ?1 AND (
               EXISTS (SELECT 1 FROM expense_paid_by pb
                 WHERE pb.expense_id = e.id
                   AND pb.participant_id = participant_balances.participant_id)
               OR EXISTS (SELECT 1 FROM expense_paid_for pf
                 WHERE pf.expense_id = e.id
                   AND pf.participant_id = participant_balances.participant_id)
             )
           )`,
      )
      .bind(groupId),
    db
      .prepare(
        `UPDATE groups SET balances_ready = NOT EXISTS (
           SELECT 1 FROM expense_paid_for pf
           INNER JOIN expenses e ON e.id = pf.expense_id
           WHERE e.group_id = ? AND pf.owed IS NULL
         )
         WHERE id = ?`,
      )
      .bind(groupId, groupId),
  ]
}

// The error of the guard statements below: version_conflict.stale is NOT
// NULL (migration 0009) and nothing else writes to that table, so no other
// failed constraint can carry this text.
const VERSION_CONFLICT_ERROR =
  'NOT NULL constraint failed: version_conflict.stale'

/**
 * Goes directly after the UPDATE that claims the group version. D1 has no
 * interactive transaction, so the check cannot happen between statements in
 * JS: when the claim matched no row, this insert fails and D1 rolls back the
 * whole batch.
 */
function claimGuard(db: SqlDatabase): SqlStatement {
  return db.prepare(
    'INSERT INTO version_conflict (stale) SELECT NULL WHERE changes() = 0',
  )
}

/** The same check for a write that reads the version without bumping it. */
function versionGuard(
  db: SqlDatabase,
  groupId: string,
  expectedVersion: number,
): SqlStatement {
  return db
    .prepare(
      `INSERT INTO version_conflict (stale) SELECT NULL WHERE NOT EXISTS (
         SELECT 1 FROM groups WHERE id = ? AND version = ?
       )`,
    )
    .bind(groupId, expectedVersion)
}

function isVersionConflict(error: unknown): boolean {
  // D1 puts the SQLite message in `message`; some runtimes keep it in `cause`.
  let current = error
  for (let depth = 0; depth < 4 && current; depth++) {
    const { message, cause } = current as { message?: unknown; cause?: unknown }
    if (
      typeof message === 'string' &&
      message.includes(VERSION_CONFLICT_ERROR)
    ) {
      return true
    }
    current = cause
  }
  return false
}

/**
 * Run a guarded write as ONE batch, so it is one transaction. Never split
 * it: a second batch could commit half an expense after a lost claim.
 */
async function guardedBatch(
  db: SqlDatabase,
  stmts: SqlStatement[],
): Promise<WriteResult> {
  try {
    await db.batch(stmts)
  } catch (error) {
    if (isVersionConflict(error)) return 'conflict'
    throw error
  }
  return 'ok'
}

/** Statements per batch for writes that may span batches (large creates). */
const CREATE_BATCH_SIZE = 100

async function runChunks(db: SqlDatabase, stmts: SqlStatement[]) {
  const size = CREATE_BATCH_SIZE
  for (let i = 0; i < stmts.length; i += size) {
    await db.batch(stmts.slice(i, i + size))
  }
}

type ActivityRow = {
  id: string
  group_id: string
  time: string
  activity_type: string
  participant_id: string | null
  expense_id: string | null
  data: string | null
}

function idInSelects(
  db: SqlDatabase,
  sqlBeforeIn: string,
  ids: string[],
  extraBinds: unknown[] = [],
): SqlStatement[] {
  const chunkSize = Math.max(1, D1_MAX_BOUND_PARAMETERS - extraBinds.length)
  const stmts: SqlStatement[] = []
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize)
    const placeholders = chunk.map(() => '?').join(',')
    stmts.push(
      db
        .prepare(`${sqlBeforeIn} (${placeholders})`)
        .bind(...extraBinds, ...chunk),
    )
  }
  return stmts
}

async function selectWhereIdIn<T>(
  db: SqlDatabase,
  sqlBeforeIn: string,
  ids: string[],
  extraBinds: unknown[] = [],
): Promise<T[]> {
  if (ids.length === 0) return []
  const rows = await batchRows(
    db,
    idInSelects(db, sqlBeforeIn, ids, extraBinds),
  )
  return rows.flat() as T[]
}

function rowToExpense(
  row: ExpenseRow,
  paidByByExpense: Map<string, ExpensePaidBy[]>,
  paidForByExpense: Map<string, ExpensePaidFor[]>,
  documentsByExpense: Map<string, ExpenseDocument[]>,
  recurringByExpense: Map<string, RecurringExpenseLink>,
  tagsByExpense: Map<string, ExpenseTag[]>,
): Expense {
  return {
    id: row.id,
    groupId: row.group_id,
    expenseDate: row.expense_date,
    title: row.title,
    categoryId: row.category_id,
    amount: row.amount,
    originalAmount: row.original_amount,
    originalCurrency: row.original_currency,
    conversionRate: row.conversion_rate,
    paidBy: paidByByExpense.get(row.id) ?? [],
    isReimbursement: row.is_reimbursement === 1,
    splitMode: (row.split_mode as SplitMode) ?? SplitMode.EVENLY,
    createdAt: row.created_at,
    notes: row.notes,
    recurrenceRule:
      (row.recurrence_rule as RecurrenceRule | null) ?? RecurrenceRule.NONE,
    paidFor: paidForByExpense.get(row.id) ?? [],
    documents: documentsByExpense.get(row.id) ?? [],
    recurringExpenseLink: recurringByExpense.get(row.id) ?? null,
    recurringSeriesId: row.recurring_series_id ?? null,
    recurrenceInterval: row.recurrence_interval ?? 1,
    recurrenceEndDate: row.recurrence_end_date ?? null,
    tags: tagsByExpense.get(row.id) ?? [],
  }
}

type ExpenseHydrate = {
  documents?: boolean
  recurring?: boolean
}

type RecurringLinkRow = {
  id: string
  group_id: string
  current_frame_expense_id: string
  next_expense_created_at: string | null
  next_expense_date: string
  anchor_day: number | null
}

async function hydrateExpenses(
  db: SqlDatabase,
  expenseRows: ExpenseRow[],
  hydrate: ExpenseHydrate = {},
): Promise<Expense[]> {
  const includeDocuments = hydrate.documents !== false
  const includeRecurring = hydrate.recurring !== false
  const paidByByExpense = new Map<string, ExpensePaidBy[]>()
  const paidForByExpense = new Map<string, ExpensePaidFor[]>()
  const documentsByExpense = new Map<string, ExpenseDocument[]>()
  const recurringByExpense = new Map<string, RecurringExpenseLink>()
  const expenseIds = expenseRows.map((row) => row.id)
  if (expenseIds.length === 0) return []

  const groupIds: string[] = []
  for (const row of expenseRows) {
    if (!groupIds.includes(row.group_id)) groupIds.push(row.group_id)
  }

  // All child reads go in one batch, so a page of expenses costs one D1
  // query, not one per table and per 100 ids.
  const selects = {
    paidBy: idInSelects(
      db,
      'SELECT expense_id, participant_id, amount FROM expense_paid_by WHERE expense_id IN',
      expenseIds,
    ),
    paidFor: idInSelects(
      db,
      'SELECT expense_id, participant_id, shares FROM expense_paid_for WHERE expense_id IN',
      expenseIds,
    ),
    documents: includeDocuments
      ? idInSelects(
          db,
          'SELECT id, expense_id, url, width, height FROM expense_documents WHERE expense_id IN',
          expenseIds,
        )
      : [],
    recurring: includeRecurring
      ? groupIds.map((groupId) =>
          db
            .prepare('SELECT * FROM recurring_expense_links WHERE group_id = ?')
            .bind(groupId),
        )
      : [],
    tags: idInSelects(
      db,
      `SELECT et.expense_id, t.id, t.name FROM expense_tags et
       INNER JOIN tags t ON t.id = et.tag_id
       WHERE et.expense_id IN`,
      expenseIds,
    ),
  }
  const results = await batchRows(db, Object.values(selects).flat())
  let offset = 0
  const rowsOf = <T>(stmts: SqlStatement[]): T[] => {
    const rows = results.slice(offset, offset + stmts.length).flat()
    offset += stmts.length
    return rows as T[]
  }

  for (const row of rowsOf<{
    expense_id: string
    participant_id: string
    amount: number
  }>(selects.paidBy)) {
    const list = paidByByExpense.get(row.expense_id) ?? []
    list.push({
      expenseId: row.expense_id,
      participantId: row.participant_id,
      amount: row.amount,
    })
    paidByByExpense.set(row.expense_id, list)
  }

  for (const row of rowsOf<{
    expense_id: string
    participant_id: string
    shares: number
  }>(selects.paidFor)) {
    const list = paidForByExpense.get(row.expense_id) ?? []
    list.push({
      expenseId: row.expense_id,
      participantId: row.participant_id,
      shares: row.shares,
    })
    paidForByExpense.set(row.expense_id, list)
  }

  for (const row of rowsOf<{
    id: string
    expense_id: string
    url: string
    width: number
    height: number
  }>(selects.documents)) {
    const list = documentsByExpense.get(row.expense_id) ?? []
    list.push({
      id: row.id,
      expenseId: row.expense_id,
      url: row.url,
      width: row.width,
      height: row.height,
    })
    documentsByExpense.set(row.expense_id, list)
  }

  for (const row of rowsOf<RecurringLinkRow>(selects.recurring)) {
    recurringByExpense.set(row.current_frame_expense_id, {
      id: row.id,
      groupId: row.group_id,
      currentFrameExpenseId: row.current_frame_expense_id,
      nextExpenseCreatedAt: row.next_expense_created_at,
      nextExpenseDate: row.next_expense_date,
      anchorDay: row.anchor_day,
    })
  }

  const tagsByExpense = new Map<string, ExpenseTag[]>()
  for (const row of rowsOf<{
    expense_id: string
    id: string
    name: string
  }>(selects.tags)) {
    const list = tagsByExpense.get(row.expense_id) ?? []
    list.push({ id: row.id, name: row.name })
    tagsByExpense.set(row.expense_id, list)
  }
  for (const list of Array.from(tagsByExpense.values())) {
    list.sort((a, b) => a.name.localeCompare(b.name))
  }

  return expenseRows.map((row) =>
    rowToExpense(
      row,
      paidByByExpense,
      paidForByExpense,
      documentsByExpense,
      recurringByExpense,
      tagsByExpense,
    ),
  )
}

function activitiesSelect(
  db: SqlDatabase,
  groupId: string,
  options?: ActivityListOptions,
): SqlStatement {
  const binds: unknown[] = [groupId]
  let sql = 'SELECT * FROM activities WHERE group_id = ?'
  if (options?.after) {
    sql += ' AND (time < ? OR (time = ? AND id < ?))'
    binds.push(options.after.time, options.after.time, options.after.id)
  }
  sql += ' ORDER BY time DESC, id DESC'
  if (options?.length !== undefined) {
    sql += ' LIMIT ?'
    binds.push(options.length)
  }
  return db.prepare(sql).bind(...binds)
}

function rowToActivity(row: ActivityRow): Activity {
  return {
    id: row.id,
    groupId: row.group_id,
    time: row.time,
    activityType: row.activity_type as ActivityType,
    participantId: row.participant_id,
    expenseId: row.expense_id,
    data: row.data,
  }
}

async function loadMeta(
  db: SqlDatabase,
  id: string,
): Promise<GroupMeta | null> {
  const [groupRows, participantRows] = await batchRows(db, [
    db.prepare('SELECT * FROM groups WHERE id = ?').bind(id),
    participantsSelect(db, id),
  ])
  const group = (groupRows as GroupRow[])[0]
  if (!group) return null
  return {
    id: group.id,
    name: group.name,
    information: group.information,
    currency: group.currency,
    currencyCode: group.currency_code,
    pinHash: group.pin_hash,
    defaultSplitMode:
      (group.default_split_mode as SplitMode) ?? SplitMode.EVENLY,
    fixedExpenseDateGroups: group.fixed_expense_date_groups === 1,
    version: group.version,
    createdAt: group.created_at,
    lastActivityAt: group.last_activity_at,
    lastSeenAt: group.last_seen_at,
    deletedAt: group.deleted_at,
    participants: (participantRows as ParticipantRow[]).map(rowToParticipant),
  }
}

function expenseSearchPattern(filter: string): string {
  return `%${filter.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
}

// Rows written before migration 0004 have no search_text; LOWER() still
// covers their ASCII letters until scripts/backfill-search-text.mjs runs.
const EXPENSE_SEARCH_SQL = `(IFNULL(search_text, LOWER(title) || char(10) || LOWER(IFNULL(notes, ''))) LIKE ? ESCAPE '\\')`

// A search also matches an expense whose tag name contains the text.
const EXPENSE_TAG_SEARCH_SQL = `EXISTS (
  SELECT 1 FROM expense_tags et INNER JOIN tags t ON t.id = et.tag_id
  WHERE et.expense_id = expenses.id AND t.normalized_name LIKE ? ESCAPE '\\'
)`

function expenseSearchClause(filter: string): {
  sql: string
  binds: unknown[]
} {
  return {
    sql: `(${EXPENSE_SEARCH_SQL} OR ${EXPENSE_TAG_SEARCH_SQL})`,
    binds: [
      expenseSearchPattern(filter),
      expenseSearchPattern(normalizeTagName(filter)),
    ],
  }
}

/**
 * Named tags and "untagged" match with OR, like upstream #711; the text
 * search narrows that further with AND.
 */
function expenseTagFilterClause(
  tagIds: string[] | undefined,
  untagged: boolean | undefined,
): { sql: string; binds: unknown[] } | null {
  const parts: string[] = []
  const binds: unknown[] = []
  const ids = Array.from(new Set(tagIds ?? [])).slice(0, TAG_FILTER_MAX)
  if (ids.length > 0) {
    parts.push(
      `EXISTS (SELECT 1 FROM expense_tags et WHERE et.expense_id = expenses.id AND et.tag_id IN (${ids.map(() => '?').join(',')}))`,
    )
    binds.push(...ids)
  }
  if (untagged) {
    parts.push(
      'NOT EXISTS (SELECT 1 FROM expense_tags et WHERE et.expense_id = expenses.id)',
    )
  }
  if (parts.length === 0) return null
  return { sql: `(${parts.join(' OR ')})`, binds }
}

function expensesSelect(
  db: SqlDatabase,
  groupId: string,
  options?: ExpenseListOptions,
): SqlStatement {
  const filter = options?.filter?.trim()
  const clauses = ['group_id = ?']
  const binds: unknown[] = [groupId]
  if (filter) {
    const search = expenseSearchClause(filter)
    clauses.push(search.sql)
    binds.push(...search.binds)
  }
  const tagFilter = expenseTagFilterClause(options?.tagIds, options?.untagged)
  if (tagFilter) {
    clauses.push(tagFilter.sql)
    binds.push(...tagFilter.binds)
  }
  if (options?.after) {
    clauses.push(
      `(expense_date < ? OR (expense_date = ? AND created_at < ?) OR (expense_date = ? AND created_at = ? AND id < ?))`,
    )
    const { expenseDate, createdAt, id } = options.after
    binds.push(expenseDate, expenseDate, createdAt, expenseDate, createdAt, id)
  }
  let sql = `SELECT * FROM expenses WHERE ${clauses.join(' AND ')} ORDER BY expense_date DESC, created_at DESC, id DESC`
  if (options?.length !== undefined) {
    sql += ' LIMIT ?'
    binds.push(options.length)
  }
  return db.prepare(sql).bind(...binds)
}

function activeGroupSelect(db: SqlDatabase, groupId: string): SqlStatement {
  return db
    .prepare('SELECT id FROM groups WHERE id = ? AND deleted_at IS NULL')
    .bind(groupId)
}

async function activeGroupId(
  db: SqlDatabase,
  groupId: string,
): Promise<boolean> {
  const row = await activeGroupSelect(db, groupId).first<{ id: string }>()
  return Boolean(row)
}

/**
 * Rows of `select` for a live group, [] for a missing or deleted one. The
 * group check rides in the same batch, so it costs no D1 query of its own.
 */
async function activeGroupRows<T>(
  db: SqlDatabase,
  groupId: string,
  select: SqlStatement,
): Promise<T[]> {
  const [active, rows] = await batchRows(db, [
    activeGroupSelect(db, groupId),
    select,
  ])
  return active.length > 0 ? (rows as T[]) : []
}

// A finished series keeps its open link (a later end date resumes it).
// Without this check it would count as due on every read, forever.
const NOT_PAST_RECURRENCE_END_SQL = `(e.recurrence_end_date IS NULL
  OR substr(r.next_expense_date, 1, 10) <= e.recurrence_end_date)`

// A participant or tag travels as its row number, counted from the group's
// first one: short, and it says nothing about other groups.
const STATS_PARTICIPANT_BASE_SQL =
  '(SELECT MIN(rowid) FROM participants WHERE group_id = ?1)'
const STATS_TAG_BASE_SQL = '(SELECT MIN(rowid) FROM tags WHERE group_id = ?1)'

/**
 * The stats rows of a page (see src/lib/stats-rows.ts), one JSON text per
 * expense. SQLite writes the text, children included, so the Function reads
 * one short column per expense instead of every cell of four tables.
 */
function statsRowsSelect(
  db: SqlDatabase,
  groupId: string,
  options: { after?: ExpenseListCursor; length: number },
): SqlStatement {
  // A participant of another group (never written by the app) keeps its id.
  const people = (table: string, column: string) =>
    `json((SELECT json_group_array(json_array(
        IFNULL(p.rowid - ${STATS_PARTICIPANT_BASE_SQL}, x.participant_id), x.${column}))
      FROM ${table} x
      LEFT JOIN participants p ON p.id = x.participant_id AND p.group_id = ?1
      WHERE x.expense_id = e.id))`
  const splitMode = STATS_SPLIT_MODES.map(
    (mode, index) => `WHEN '${mode}' THEN ${index}`,
  ).join(' ')
  const binds: unknown[] = [groupId, options.length]
  let keyset = ''
  if (options.after) {
    keyset = `AND (e.expense_date < ?3 OR (e.expense_date = ?3 AND e.created_at < ?4)
      OR (e.expense_date = ?3 AND e.created_at = ?4 AND e.id < ?5))`
    const { expenseDate, createdAt, id } = options.after
    binds.push(expenseDate, createdAt, id)
  }
  return db
    .prepare(
      `SELECT json_array(
         e.id, e.expense_date, e.created_at, e.title, e.category_id, e.amount,
         e.is_reimbursement = 1,
         CASE e.split_mode ${splitMode} ELSE e.split_mode END,
         ${people('expense_paid_by', 'amount')},
         ${people('expense_paid_for', 'shares')},
         json((SELECT json_group_array(t.rowid - ${STATS_TAG_BASE_SQL})
           FROM expense_tags et INNER JOIN tags t ON t.id = et.tag_id
           WHERE et.expense_id = e.id))
       ) AS j
       FROM expenses e
       WHERE e.group_id = ?1 ${keyset}
       ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC
       LIMIT ?2`,
    )
    .bind(...binds)
}

/**
 * The current occurrence of every series that still creates copies. The
 * stats estimate from these, so a subscription is not counted once per
 * occurrence already created.
 */
function activeRecurringSelect(db: SqlDatabase, groupId: string): SqlStatement {
  return db
    .prepare(
      `SELECT e.amount, e.recurrence_rule AS rule, e.recurrence_interval AS every
       FROM expenses e
       INNER JOIN recurring_expense_links r
         ON r.current_frame_expense_id = e.id
       WHERE e.group_id = ?
         AND e.is_reimbursement = 0
         AND r.next_expense_created_at IS NULL
         AND e.recurrence_rule IS NOT NULL
         AND e.recurrence_rule != ?
         AND (e.recurrence_end_date IS NULL OR e.recurrence_end_date >= ?)`,
    )
    .bind(groupId, RecurrenceRule.NONE, new Date().toISOString().slice(0, 10))
}

/**
 * The export rows of a page of expenses (see src/lib/export-rows.ts), one
 * JSON text per expense with its payers, shares, tag names and documents.
 */
function exportExpensesSelect(
  db: SqlDatabase,
  groupId: string,
  options: { after?: ExpenseListCursor; length: number },
): SqlStatement {
  const people = (table: string, column: string) =>
    `json((SELECT json_group_array(json_array(participant_id, ${column}))
      FROM (SELECT participant_id, ${column} FROM ${table}
            WHERE expense_id = e.id ORDER BY participant_id)))`
  const binds: unknown[] = [groupId, options.length]
  let keyset = ''
  if (options.after) {
    keyset = `AND (e.expense_date < ?3 OR (e.expense_date = ?3 AND e.created_at < ?4)
      OR (e.expense_date = ?3 AND e.created_at = ?4 AND e.id < ?5))`
    const { expenseDate, createdAt, id } = options.after
    binds.push(expenseDate, createdAt, id)
  }
  return db
    .prepare(
      `SELECT json_array(
         e.id, e.created_at, e.expense_date, e.title, e.category_id, e.amount,
         e.original_amount, e.original_currency,
         CASE WHEN e.conversion_rate IS NULL THEN NULL
              ELSE printf('%!.17g', e.conversion_rate) END,
         e.is_reimbursement = 1, e.split_mode, e.recurrence_rule,
         e.recurrence_interval, e.recurrence_end_date, e.notes,
         ${people('expense_paid_by', 'amount')},
         ${people('expense_paid_for', 'shares')},
         json((SELECT json_group_array(t.name)
           FROM expense_tags et INNER JOIN tags t ON t.id = et.tag_id
           WHERE et.expense_id = e.id)),
         json((SELECT json_group_array(json_array(id, url, width, height))
           FROM (SELECT id, url, width, height FROM expense_documents
                 WHERE expense_id = e.id ORDER BY rowid)))
       ) AS j
       FROM expenses e
       WHERE e.group_id = ?1 ${keyset}
       ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC
       LIMIT ?2`,
    )
    .bind(...binds)
}

function exportActivitiesSelect(
  db: SqlDatabase,
  groupId: string,
  options: { after?: ActivityListCursor; length: number },
): SqlStatement {
  const binds: unknown[] = [groupId, options.length]
  let keyset = ''
  if (options.after) {
    keyset = 'AND (time < ?3 OR (time = ?3 AND id < ?4))'
    binds.push(options.after.time, options.after.id)
  }
  return db
    .prepare(
      `SELECT json_array(id, time, activity_type, participant_id, expense_id, data) AS j
       FROM activities
       WHERE group_id = ?1 ${keyset}
       ORDER BY time DESC, id DESC
       LIMIT ?2`,
    )
    .bind(...binds)
}

/** A pending group that is an import still being written, not a purge. */
const NOT_RUNNING_IMPORT_SQL = `NOT (deleted_at = ?1
  AND IFNULL(last_activity_at, created_at) >= ?2)`

/** Rows a share of `app_state` counted on day ?1; a new day starts at zero. */
const DAY_ROWS_SQL = `CASE WHEN json_extract(value, '$.day') = ?1
                   THEN json_extract(value, '$.rows') ELSE 0 END`

export const d1Repository: GroupRepository = {
  async get(id) {
    return loadGroup(await getD1(), id)
  },

  async getMeta(id) {
    return loadMeta(await getD1(), id)
  },

  async listSummaries(ids) {
    const unique = Array.from(new Set(ids))
    const rows = await selectWhereIdIn<
      GroupRow & { participant_count: number }
    >(
      await getD1(),
      `SELECT g.*,
        (SELECT COUNT(*) FROM participants p WHERE p.group_id = g.id) AS participant_count
       FROM groups g WHERE g.id IN`,
      unique,
    )
    const byId = new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          name: row.name,
          information: row.information,
          currency: row.currency,
          currencyCode: row.currency_code,
          createdAt: row.created_at,
          deletedAt: row.deleted_at,
          participantCount: row.participant_count,
          pinHash: row.pin_hash,
        } satisfies GroupSummary,
      ]),
    )
    return ids.flatMap((id) => {
      const row = byId.get(id)
      return row ? [row] : []
    })
  },

  async listExpenses(groupId, options) {
    const db = await getD1()
    const rows = await activeGroupRows<ExpenseRow>(
      db,
      groupId,
      expensesSelect(db, groupId, options),
    )
    return hydrateExpenses(db, rows, {
      documents: options?.documents,
      recurring: options?.recurring,
    })
  },

  async listExpensesByIds(groupId, ids) {
    const db = await getD1()
    if (!(await activeGroupId(db, groupId)) || ids.length === 0) return []
    const rows = await selectWhereIdIn<ExpenseRow>(
      db,
      'SELECT * FROM expenses WHERE group_id = ? AND id IN',
      ids,
      [groupId],
    )
    return hydrateExpenses(db, rows)
  },

  async countExpenses(groupId, filter) {
    const db = await getD1()
    const trimmed = filter?.trim()
    const search = trimmed ? expenseSearchClause(trimmed) : null
    const [row] = await activeGroupRows<{ n: number }>(
      db,
      groupId,
      search
        ? db
            .prepare(
              `SELECT COUNT(*) AS n FROM expenses
               WHERE group_id = ? AND ${search.sql}`,
            )
            .bind(groupId, ...search.binds)
        : db
            .prepare('SELECT COUNT(*) AS n FROM expenses WHERE group_id = ?')
            .bind(groupId),
    )
    return row?.n ?? 0
  },

  async listActivities(groupId, options) {
    const db = await getD1()
    const rows = await activeGroupRows<ActivityRow>(
      db,
      groupId,
      activitiesSelect(db, groupId, options),
    )
    return rows.map(rowToActivity)
  },

  async getExpense(groupId, expenseId) {
    const db = await getD1()
    const [row] = await activeGroupRows<ExpenseRow>(
      db,
      groupId,
      db
        .prepare('SELECT * FROM expenses WHERE group_id = ? AND id = ?')
        .bind(groupId, expenseId),
    )
    if (!row) return null
    const [expense] = await hydrateExpenses(db, [row])
    return expense ?? null
  },

  async expenseIdExists(expenseId) {
    const db = await getD1()
    const row = await db
      .prepare('SELECT 1 AS ok FROM expenses WHERE id = ?')
      .bind(expenseId)
      .first<{ ok: number }>()
    return Boolean(row)
  },

  async listExpenseParticipantIds(groupId) {
    // The ledger has a row for everyone on an expense, and only for them.
    const balances = await this.getBalances(groupId)
    if (balances) return balances.map((row) => row.participantId)
    // Not filled yet: go through the payers and shares of every expense.
    const db = await getD1()
    const results = await activeGroupRows<{ participant_id: string }>(
      db,
      groupId,
      db
        .prepare(
          `SELECT participant_id FROM expense_paid_by
           WHERE expense_id IN (SELECT id FROM expenses WHERE group_id = ?)
           UNION
           SELECT participant_id FROM expense_paid_for
           WHERE expense_id IN (SELECT id FROM expenses WHERE group_id = ?)`,
        )
        .bind(groupId, groupId),
    )
    return results.map((row) => row.participant_id)
  },

  async listStatsRows(groupId, options) {
    const db = await getD1()
    // One batch, so the mark, the rows and the header are one state.
    const stmts = [
      db
        .prepare(
          `SELECT version, (SELECT COUNT(*) FROM tags WHERE group_id = ?1) AS tags
           FROM groups WHERE id = ?1 AND deleted_at IS NULL`,
        )
        .bind(groupId),
      statsRowsSelect(db, groupId, options),
    ]
    if (options.header) {
      stmts.push(
        db
          .prepare(
            `SELECT rowid - ${STATS_PARTICIPANT_BASE_SQL} AS ref, id, name
             FROM participants WHERE group_id = ?1
             ORDER BY sort_order ASC, name ASC`,
          )
          .bind(groupId),
        db
          .prepare(
            `SELECT rowid - ${STATS_TAG_BASE_SQL} AS ref, id, name
             FROM tags WHERE group_id = ?1`,
          )
          .bind(groupId),
        activeRecurringSelect(db, groupId),
      )
    }
    const [marks, rows, participants, tags, recurring] = (await batchRows(
      db,
      stmts,
    )) as [
      { version: number; tags: number }[],
      { j: string }[],
      { ref: number; id: string; name: string }[] | undefined,
      { ref: number; id: string; name: string }[] | undefined,
      { amount: number; rule: string; every: number }[] | undefined,
    ]
    const mark = marks[0]
    if (!mark) return null
    return {
      mark: `${mark.version}:${mark.tags}`,
      expenses: rows.map((row) => row.j),
      header: options.header
        ? {
            participants: (participants ?? []).map((row) => [
              row.ref,
              row.id,
              row.name,
            ]),
            tags: (tags ?? []).map((row) => [row.ref, row.id, row.name]),
            recurring: (recurring ?? []).map((row) => [
              row.amount,
              row.rule,
              row.every,
            ]),
          }
        : undefined,
    }
  },

  async listExportRows(groupId, options) {
    const db = await getD1()
    // One batch, so the mark and the rows are one state.
    const [marks, rows] = (await batchRows(db, [
      db
        .prepare(
          `SELECT version, (SELECT COUNT(*) FROM tags WHERE group_id = ?1) AS tags
           FROM groups WHERE id = ?1 AND deleted_at IS NULL`,
        )
        .bind(groupId),
      options.part === 'expenses'
        ? exportExpensesSelect(db, groupId, {
            after: options.after as ExpenseListCursor | undefined,
            length: options.length,
          })
        : exportActivitiesSelect(db, groupId, {
            after: options.after as ActivityListCursor | undefined,
            length: options.length,
          }),
    ])) as [{ version: number; tags: number }[], { j: string }[]]
    const mark = marks[0]
    if (!mark) return null
    return {
      mark: `${mark.version}:${mark.tags}`,
      rows: rows.map((row) => row.j),
    }
  },

  async listUserBalances(pairs) {
    if (pairs.length === 0) return []
    const db = await getD1()
    // The pairs travel as one JSON text: one statement and one bound value
    // whatever their number (D1 allows 100 values a statement).
    const { results } = await db
      .prepare(
        `SELECT g.id, g.name, g.currency, g.currency_code, g.pin_hash,
                g.last_seen_at, g.balances_ready,
                p.id AS participant_id, p.name AS participant_name,
                IFNULL(b.paid, 0) AS paid, IFNULL(b.owed, 0) AS owed
         FROM json_each(?1) j
         INNER JOIN groups g
           ON g.id = json_extract(j.value, '$[0]') AND g.deleted_at IS NULL
         INNER JOIN participants p
           ON p.id = json_extract(j.value, '$[1]') AND p.group_id = g.id
         LEFT JOIN participant_balances b
           ON b.group_id = g.id AND b.participant_id = p.id
         ORDER BY j.key`,
      )
      .bind(
        JSON.stringify(
          pairs.map(({ groupId, participantId }) => [groupId, participantId]),
        ),
      )
      .all<{
        id: string
        name: string
        currency: string
        currency_code: string | null
        pin_hash: string | null
        last_seen_at: string | null
        balances_ready: number
        participant_id: string
        participant_name: string
        paid: number
        owed: number
      }>()
    return results.map((row): UserBalanceRow => ({
      groupId: row.id,
      groupName: row.name,
      currency: row.currency,
      currencyCode: row.currency_code,
      pinHash: row.pin_hash,
      lastSeenAt: row.last_seen_at,
      participantId: row.participant_id,
      participantName: row.participant_name,
      paid: Number(row.paid),
      owed: Number(row.owed),
      ready: row.balances_ready === 1,
    }))
  },

  async listTags(groupId) {
    const db = await getD1()
    const results = await activeGroupRows<{ id: string; name: string }>(
      db,
      groupId,
      db.prepare('SELECT id, name FROM tags WHERE group_id = ?').bind(groupId),
    )
    return results
      .map((row) => ({ id: row.id, name: row.name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  },

  async countTagLinks(of) {
    const db = await getD1()
    const [column, id] =
      'tagId' in of ? ['tag_id', of.tagId] : ['expense_id', of.expenseId]
    const row = await db
      .prepare(`SELECT COUNT(*) AS n FROM expense_tags WHERE ${column} = ?`)
      .bind(id)
      .first<{ n: number }>()
    return Number(row?.n ?? 0)
  },

  async deleteTag(groupId, tagId) {
    const db = await getD1()
    // The link rows go first and explicitly, so this does not depend on
    // foreign keys being enforced on the connection. Both statements check
    // that the group is live, so no read is needed before the batch.
    const liveTagSql = `id = ? AND group_id = ? AND EXISTS (
      SELECT 1 FROM groups g WHERE g.id = tags.group_id AND g.deleted_at IS NULL
    )`
    const [, removed] = await db.batch([
      db
        .prepare(
          `DELETE FROM expense_tags WHERE tag_id IN (
             SELECT id FROM tags WHERE ${liveTagSql}
           )`,
        )
        .bind(tagId, groupId),
      db.prepare(`DELETE FROM tags WHERE ${liveTagSql}`).bind(tagId, groupId),
    ])
    return removed.meta.changes > 0
  },

  async hasDueRecurring(groupId, nowIso) {
    const db = await getD1()
    const rows = await activeGroupRows<{ ok: number }>(
      db,
      groupId,
      db
        .prepare(
          `SELECT 1 AS ok FROM recurring_expense_links r
           INNER JOIN expenses e ON e.id = r.current_frame_expense_id
           WHERE r.group_id = ? AND r.next_expense_created_at IS NULL
             AND r.next_expense_date <= ?
             AND ${NOT_PAST_RECURRENCE_END_SQL}
           LIMIT 1`,
        )
        .bind(groupId, nowIso),
    )
    return rows.length > 0
  },

  async listDueRecurringExpenses(groupId, nowIso) {
    const db = await getD1()
    const rows = await activeGroupRows<ExpenseRow>(
      db,
      groupId,
      db
        .prepare(
          `SELECT e.* FROM expenses e
           INNER JOIN recurring_expense_links r
             ON r.current_frame_expense_id = e.id
           WHERE e.group_id = ? AND r.next_expense_created_at IS NULL
             AND r.next_expense_date <= ?
             AND ${NOT_PAST_RECURRENCE_END_SQL}`,
        )
        .bind(groupId, nowIso),
    )
    return hydrateExpenses(db, rows)
  },

  async listOpenRecurringExpenses(groupId) {
    const db = await getD1()
    const rows = await activeGroupRows<ExpenseRow>(
      db,
      groupId,
      db
        .prepare(
          `SELECT e.* FROM expenses e
           INNER JOIN recurring_expense_links r
             ON r.current_frame_expense_id = e.id
           WHERE e.group_id = ? AND r.next_expense_created_at IS NULL
           ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC`,
        )
        .bind(groupId),
    )
    return hydrateExpenses(db, rows, { documents: false })
  },

  async listSeriesExpenses(groupId, seriesId) {
    const db = await getD1()
    const rows = await activeGroupRows<ExpenseRow>(
      db,
      groupId,
      db
        .prepare(
          `SELECT * FROM expenses
           WHERE group_id = ? AND (recurring_series_id = ? OR id = ?)
           ORDER BY expense_date DESC, created_at DESC, id DESC`,
        )
        .bind(groupId, seriesId, seriesId),
    )
    return hydrateExpenses(db, rows, { documents: false })
  },

  async getImportState(groupId, checkExpenseIds = []) {
    const db = await getD1()
    const known = idInSelects(
      db,
      'SELECT id FROM expenses WHERE group_id = ? AND id IN',
      checkExpenseIds,
      [groupId],
    )
    const [groupRows, participantRows, expenseCount, activityCount, ...rest] =
      await batchRows(db, [
        db
          .prepare('SELECT version, deleted_at FROM groups WHERE id = ?')
          .bind(groupId),
        db
          .prepare('SELECT id FROM participants WHERE group_id = ?')
          .bind(groupId),
        db
          .prepare('SELECT COUNT(*) AS n FROM expenses WHERE group_id = ?')
          .bind(groupId),
        db
          .prepare('SELECT COUNT(*) AS n FROM activities WHERE group_id = ?')
          .bind(groupId),
        ...known,
      ])
    const group = (
      groupRows as { version: number; deleted_at: string | null }[]
    )[0]
    if (!group) return null
    return {
      version: group.version,
      deletedAt: group.deleted_at,
      participantIds: (participantRows as { id: string }[]).map(
        (row) => row.id,
      ),
      expenseCount: (expenseCount as { n: number }[])[0]?.n ?? 0,
      activityCount: (activityCount as { n: number }[])[0]?.n ?? 0,
      knownExpenseIds: (rest.flat() as { id: string }[]).map((row) => row.id),
    }
  },

  async appendImportChunk(groupId, expectedVersion, chunk) {
    const db = await getD1()
    // Only a pending import takes chunks; `last_activity_at` shows the
    // cleanup that it is still running.
    const claim = db
      .prepare(
        `UPDATE groups SET last_activity_at = ?, version = version + 1
         WHERE id = ? AND version = ? AND deleted_at = ?`,
      )
      .bind(chunk.at, groupId, expectedVersion, PENDING_CREATE_DELETED_AT)
    return guardedBatch(db, [
      claim,
      claimGuard(db),
      ...expenseInserts(db, groupId, chunk.expenses, 'insert'),
      ...activityInserts(db, chunk.activities),
    ])
  },

  async publishImport(groupId, expectedVersion, at) {
    const db = await getD1()
    const claim = db
      .prepare(
        `UPDATE groups SET deleted_at = NULL, last_activity_at = ?,
           last_seen_at = ?, version = version + 1
         WHERE id = ? AND version = ? AND deleted_at = ?`,
      )
      .bind(at, at, groupId, expectedVersion, PENDING_CREATE_DELETED_AT)
    // The chunks skip the ledger; it is built once here.
    return guardedBatch(db, [
      claim,
      claimGuard(db),
      ...balanceRefresh(db, groupId),
    ])
  },

  async getBalances(groupId) {
    const db = await getD1()
    const [groupRows, balanceRows] = await batchRows(db, [
      db
        .prepare(
          'SELECT balances_ready FROM groups WHERE id = ? AND deleted_at IS NULL',
        )
        .bind(groupId),
      db
        .prepare(
          `SELECT participant_id, paid, owed FROM participant_balances
           WHERE group_id = ? ORDER BY participant_id`,
        )
        .bind(groupId),
    ])
    const group = (groupRows as { balances_ready: number }[])[0]
    if (!group) return []
    if (group.balances_ready !== 1) return null
    const results = balanceRows as {
      participant_id: string
      paid: number
      owed: number
    }[]
    return results.map((row): ParticipantBalanceRow => ({
      participantId: row.participant_id,
      paid: Number(row.paid),
      owed: Number(row.owed),
    }))
  },

  async fillBalances(groupId, expectedVersion, owed) {
    const db = await getD1()
    // 33 rows of three values per statement.
    const size = Math.floor(D1_MAX_BOUND_PARAMETERS / 3)
    const updates: SqlStatement[] = []
    for (let i = 0; i < owed.length; i += size) {
      const chunk = owed.slice(i, i + size)
      updates.push(
        db
          .prepare(
            `WITH v(expense_id, participant_id, owed) AS (
               VALUES ${chunk.map(() => '(?, ?, ?)').join(', ')}
             )
             UPDATE expense_paid_for SET owed = v.owed FROM v
             WHERE expense_paid_for.expense_id = v.expense_id
               AND expense_paid_for.participant_id = v.participant_id`,
          )
          .bind(
            ...chunk.flatMap((row) => [
              row.expenseId,
              row.participantId,
              row.owed,
            ]),
          ),
      )
    }
    // Bumping nothing: the version check only proves the rows the amounts
    // were computed from are still the stored ones.
    const result = await guardedBatch(db, [
      versionGuard(db, groupId, expectedVersion),
      ...updates,
      ...balanceRefresh(db, groupId),
    ])
    return result === 'ok'
  },

  async create(group) {
    const db = await getD1()
    const version = group.version ?? 0
    const insertGroup = db
      .prepare(
        `INSERT INTO groups (
          id, name, information, currency, currency_code, pin_hash,
          default_split_mode, fixed_expense_date_groups, version,
          created_at, last_activity_at, last_seen_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        group.id,
        group.name,
        group.information ?? null,
        group.currency,
        group.currencyCode ?? null,
        group.pinHash ?? null,
        group.defaultSplitMode ?? SplitMode.EVENLY,
        bool01(group.fixedExpenseDateGroups),
        version,
        group.createdAt,
        group.lastActivityAt ?? null,
        group.lastSeenAt ?? null,
        group.deletedAt ?? null,
      )
    const children = childInserts(db, group)
    const refresh = balanceRefresh(db, group.id)
    // One batch is one transaction.
    if (children.length < CREATE_BATCH_SIZE) {
      await db.batch([insertGroup, ...children, ...refresh])
      return
    }
    // A large import is too much for one batch (a D1 call must end within 30
    // seconds). Insert the group as long-deleted so it stays invisible, then
    // publish it last. If the function dies half way, the next cleanup run
    // purges it.
    const pending = db
      .prepare('UPDATE groups SET deleted_at = ? WHERE id = ?')
      .bind(PENDING_CREATE_DELETED_AT, group.id)
    const publish = db
      .prepare('UPDATE groups SET deleted_at = ? WHERE id = ?')
      .bind(group.deletedAt ?? null, group.id)
    // Outside the try: if the id is taken, the cleanup below would delete
    // the group that owns it.
    await db.batch([insertGroup, pending])
    try {
      await runChunks(db, children)
      await db.batch([...refresh, publish])
    } catch (error) {
      await db.prepare('DELETE FROM groups WHERE id = ?').bind(group.id).run()
      throw error
    }
  },

  async save(group, expectedVersion, previous): Promise<WriteResult> {
    const db = await getD1()
    const claim = db
      .prepare(
        `UPDATE groups SET
          name = ?, information = ?, currency = ?, currency_code = ?, pin_hash = ?,
          default_split_mode = ?, fixed_expense_date_groups = ?,
          created_at = ?, last_activity_at = ?, last_seen_at = ?, deleted_at = ?,
          version = version + 1
         WHERE id = ? AND version = ?`,
      )
      .bind(...groupMetaBinds(group), expectedVersion)
    const result = await guardedBatch(db, [
      claim,
      claimGuard(db),
      ...(previous
        ? childPatchStatements(db, group, previous)
        : [...childDeletes(db, group.id), ...childInserts(db, group)]),
      ...balanceRefresh(db, group.id),
    ])
    if (result === 'ok') group.version = expectedVersion + 1
    return result
  },

  async mutateExpenses(groupId, expectedVersion, mutation) {
    const db = await getD1()
    const lastActivityAt = mutation.lastActivityAt ?? new Date().toISOString()
    const claim = db
      .prepare(
        `UPDATE groups SET
          last_activity_at = ?,
          version = version + 1
         WHERE id = ? AND version = ? AND deleted_at IS NULL`,
      )
      .bind(lastActivityAt, groupId, expectedVersion)
    return guardedBatch(db, [
      claim,
      claimGuard(db),
      ...expenseMutationStatements(db, groupId, mutation),
      ...balanceRefresh(db, groupId),
    ])
  },

  async delete(id) {
    const db = await getD1()
    // Child rows go by ON DELETE CASCADE; pin_attempts has no foreign key.
    await db.batch([
      db.prepare('DELETE FROM pin_attempts WHERE group_id = ?').bind(id),
      db.prepare('DELETE FROM groups WHERE id = ?').bind(id),
    ])
  },

  async listIds() {
    const db = await getD1()
    const { results } = await db
      .prepare('SELECT id FROM groups')
      .all<{ id: string }>()
    return results.map((row) => row.id)
  },

  async listExpiredGroups(deletedBeforeIso, importIdleIso, afterId, limit) {
    const db = await getD1()
    const { results } = await db
      .prepare(
        `SELECT id, created_at, last_activity_at, last_seen_at, deleted_at
         FROM groups
         WHERE deleted_at IS NOT NULL AND deleted_at < ?3
           AND ${NOT_RUNNING_IMPORT_SQL}
           AND id > ?4
         ORDER BY id LIMIT ?5`,
      )
      .bind(
        PENDING_CREATE_DELETED_AT,
        importIdleIso,
        deletedBeforeIso,
        afterId,
        limit,
      )
      .all<{
        id: string
        created_at: string
        last_activity_at: string | null
        last_seen_at: string | null
        deleted_at: string | null
      }>()
    return results.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      lastActivityAt: row.last_activity_at,
      lastSeenAt: row.last_seen_at,
      deletedAt: row.deleted_at,
    }))
  },

  async markGroupPurging(id, deletedBeforeIso, importIdleIso) {
    const db = await getD1()
    const result = await db
      .prepare(
        `UPDATE groups SET deleted_at = ?1, version = version + 1
         WHERE id = ?4 AND deleted_at IS NOT NULL AND deleted_at < ?3
           AND ${NOT_RUNNING_IMPORT_SQL}`,
      )
      .bind(PENDING_CREATE_DELETED_AT, importIdleIso, deletedBeforeIso, id)
      .run()
    return (result.meta.changes ?? 0) === 1
  },

  async purgeGroupSlice(id, limits): Promise<PurgeResult> {
    const db = await getD1()
    const pending = PENDING_CREATE_DELETED_AT
    // Every delete checks the mark itself, so a group that is not being
    // purged loses nothing. Children go by ON DELETE CASCADE.
    const slice = (table: string, limit: number) =>
      db
        .prepare(
          `DELETE FROM ${table} WHERE id IN (
             SELECT x.id FROM ${table} x
             INNER JOIN groups g ON g.id = x.group_id
             WHERE x.group_id = ?1 AND g.deleted_at = ?2 LIMIT ?3)`,
        )
        .bind(id, pending, limit)
    const results = await db.batch([
      slice('activities', limits.activities),
      slice('expenses', limits.expenses),
      db
        .prepare(
          `DELETE FROM groups WHERE id = ?1 AND deleted_at = ?2
             AND NOT EXISTS (SELECT 1 FROM expenses WHERE group_id = ?1)
             AND NOT EXISTS (SELECT 1 FROM activities WHERE group_id = ?1)`,
        )
        .bind(id, pending),
      // pin_attempts has no foreign key.
      db
        .prepare(
          `DELETE FROM pin_attempts WHERE group_id = ?1
             AND NOT EXISTS (SELECT 1 FROM groups WHERE id = ?1)`,
        )
        .bind(id),
      db.prepare('SELECT deleted_at FROM groups WHERE id = ?').bind(id),
    ])
    const left = (results[4].results as { deleted_at: string | null }[])[0]
    // The estimate is for a database that does not count (the tests).
    const rows = results.some(({ meta }) => meta.rowsWritten !== undefined)
      ? results.reduce((sum, { meta }) => sum + (meta.rowsWritten ?? 0), 0)
      : 3 * results[0].meta.changes + 12 * results[1].meta.changes + 10
    if (!left) return { state: 'gone', rows }
    return { state: left.deleted_at === pending ? 'more' : 'skipped', rows }
  },

  async softDeleteInactiveGroups(deletedAt, inactiveBeforeIso, limit) {
    const db = await getD1()
    // SQLite's multi-argument MAX() is NULL if any argument is NULL.
    const result = await db
      .prepare(
        `UPDATE groups SET deleted_at = ?1, version = version + 1
         WHERE id IN (
           SELECT id FROM groups
           WHERE deleted_at IS NULL
             AND MAX(created_at,
                     IFNULL(last_activity_at, created_at),
                     IFNULL(last_seen_at, created_at)) < ?2
           LIMIT ?3)`,
      )
      .bind(deletedAt, inactiveBeforeIso, limit)
      .run()
    return result.meta.changes ?? 0
  },

  async listGroupIdsWithDueRecurring(nowIso, page) {
    const db = await getD1()
    const { results } = await db
      .prepare(
        `SELECT DISTINCT r.group_id FROM recurring_expense_links r
         INNER JOIN groups g ON g.id = r.group_id
         INNER JOIN expenses e ON e.id = r.current_frame_expense_id
         WHERE g.deleted_at IS NULL
           AND r.next_expense_created_at IS NULL
           AND r.next_expense_date <= ?1
           AND ${NOT_PAST_RECURRENCE_END_SQL}
           AND r.group_id > ?2
         ORDER BY r.group_id LIMIT ?3`,
      )
      .bind(nowIso, page?.after ?? '', page?.limit ?? -1)
      .all<{ group_id: string }>()
    return results.map((row) => row.group_id)
  },

  async prunePinAttempts(beforeMs) {
    const db = await getD1()
    const result = await db
      .prepare(
        `DELETE FROM pin_attempts
         WHERE window_start < ? AND (locked_until IS NULL OR locked_until < ?)`,
      )
      .bind(beforeMs, beforeMs)
      .run()
    return result.meta.changes ?? 0
  },

  async bumpLastSeen(id, seenAt, minIntervalMs = 60 * 60 * 1000) {
    const db = await getD1()
    const threshold = new Date(Date.now() - minIntervalMs).toISOString()
    await db
      .prepare(
        `UPDATE groups SET last_seen_at = ?
         WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)`,
      )
      .bind(seenAt, id, threshold)
      .run()
  },

  async bumpLastSeenMany(ids, seenAt, minIntervalMs = 60 * 60 * 1000) {
    if (ids.length === 0) return
    const db = await getD1()
    const threshold = new Date(Date.now() - minIntervalMs).toISOString()
    await db
      .prepare(
        `UPDATE groups SET last_seen_at = ?1
         WHERE id IN (SELECT value FROM json_each(?2))
           AND (last_seen_at IS NULL OR last_seen_at < ?3)`,
      )
      .bind(seenAt, JSON.stringify(ids), threshold)
      .run()
  },

  async getPinAttempt(groupId, clientKey) {
    const db = await getD1()
    const row = await db
      .prepare(
        'SELECT fail_count, window_start, locked_until FROM pin_attempts WHERE group_id = ? AND client_key = ?',
      )
      .bind(groupId, clientKey)
      .first<{
        fail_count: number
        window_start: number
        locked_until: number | null
      }>()
    if (!row) return null
    return {
      failCount: row.fail_count,
      windowStart: row.window_start,
      lockedUntil: row.locked_until,
    }
  },

  async reservePinAttempt(groupId, clientKey, now, limits) {
    const db = await getD1()
    const row = await db
      .prepare(
        `INSERT INTO pin_attempts (group_id, client_key, fail_count, window_start, locked_until)
         VALUES (?, ?, 1, ?, NULL)
         ON CONFLICT(group_id, client_key) DO UPDATE SET
           fail_count = CASE
             WHEN pin_attempts.locked_until IS NOT NULL AND pin_attempts.locked_until > excluded.window_start
               THEN pin_attempts.fail_count + 1
             WHEN pin_attempts.locked_until IS NOT NULL AND pin_attempts.locked_until <= excluded.window_start
               THEN 1
             WHEN excluded.window_start - pin_attempts.window_start < ?
               THEN pin_attempts.fail_count + 1
             ELSE 1
           END,
           window_start = CASE
             WHEN pin_attempts.locked_until IS NOT NULL AND pin_attempts.locked_until > excluded.window_start
               THEN pin_attempts.window_start
             WHEN pin_attempts.locked_until IS NOT NULL AND pin_attempts.locked_until <= excluded.window_start
               THEN excluded.window_start
             WHEN excluded.window_start - pin_attempts.window_start < ?
               THEN pin_attempts.window_start
             ELSE excluded.window_start
           END,
           locked_until = CASE
             WHEN pin_attempts.locked_until IS NOT NULL AND pin_attempts.locked_until > excluded.window_start
               THEN pin_attempts.locked_until
             WHEN (
               CASE
                 WHEN pin_attempts.locked_until IS NOT NULL AND pin_attempts.locked_until <= excluded.window_start
                   THEN 1
                 WHEN excluded.window_start - pin_attempts.window_start < ?
                   THEN pin_attempts.fail_count + 1
                 ELSE 1
               END
             ) >= ? THEN excluded.window_start + ?
             ELSE NULL
           END
         WHERE pin_attempts.locked_until IS NULL
            OR pin_attempts.locked_until <= excluded.window_start
         RETURNING fail_count, window_start, locked_until`,
      )
      .bind(
        groupId,
        clientKey,
        now,
        limits.windowMs,
        limits.windowMs,
        limits.windowMs,
        limits.maxFailures,
        limits.lockMs,
      )
      .first<{
        fail_count: number
        window_start: number
        locked_until: number | null
      }>()
    if (!row) {
      // Locked: nothing was written, and the count is over the limit.
      const locked = await this.getPinAttempt(groupId, clientKey)
      return {
        failCount: Math.max(locked?.failCount ?? 0, limits.maxFailures) + 1,
        windowStart: locked?.windowStart ?? now,
        lockedUntil: locked?.lockedUntil ?? null,
      }
    }
    return {
      failCount: Number(row.fail_count),
      windowStart: Number(row.window_start),
      lockedUntil: row.locked_until == null ? null : Number(row.locked_until),
    }
  },

  async reserveWrite({ scope, clientKey, dayStart, amount, max, rows }) {
    const db = await getD1()
    const day = new Date(dayStart).toISOString().slice(0, 10)
    const total = db
      .prepare(
        `SELECT ${DAY_ROWS_SQL} AS used FROM app_state WHERE key = 'write_rows'`,
      )
      .bind(day)
    // One transaction. The first statement counts for the address if both
    // limits allow it; the second only when the first wrote. A refused use
    // writes nothing, so a flood of them costs no rows.
    const [before, address] = await db.batch([
      total,
      db
        .prepare(
          `INSERT INTO pin_attempts (group_id, client_key, fail_count, window_start, locked_until)
           SELECT ?1, ?2, ?3, ?4, NULL
           WHERE ?3 <= ?5 AND ?6 + IFNULL((
             SELECT CASE WHEN json_extract(value, '$.day') = ?7
                         THEN json_extract(value, '$.rows') ELSE 0 END
             FROM app_state WHERE key = 'write_rows'), 0) <= ?8
           ON CONFLICT(group_id, client_key) DO UPDATE SET
             fail_count = CASE
               WHEN pin_attempts.window_start = excluded.window_start
                 THEN pin_attempts.fail_count + excluded.fail_count
               ELSE excluded.fail_count
             END,
             window_start = excluded.window_start
           WHERE pin_attempts.window_start <> excluded.window_start
              OR pin_attempts.fail_count + excluded.fail_count <= ?5`,
        )
        .bind(
          scope,
          clientKey,
          amount,
          dayStart,
          max,
          rows,
          day,
          WRITE_ROWS_PER_DAY,
        ),
      db
        .prepare(
          `INSERT INTO app_state (key, value)
           SELECT 'write_rows', json_object('day', ?1, 'rows', ?2)
           WHERE changes() > 0
           ON CONFLICT(key) DO UPDATE
             SET value = json_object('day', ?1, 'rows', ${DAY_ROWS_SQL} + ?2)`,
        )
        .bind(day, rows),
    ])
    if (address.meta.changes > 0) return 'ok'
    const used = (before.results as { used: number }[])[0]?.used ?? 0
    return Number(used) + rows > WRITE_ROWS_PER_DAY ? 'total' : 'address'
  },

  async reserveRows(share, rows, max) {
    if (rows > max) return false
    const db = await getD1()
    // One statement, so writes at the same time cannot pass the limit together.
    const { meta } = await db
      .prepare(
        `INSERT INTO app_state (key, value)
         VALUES (?4, json_object('day', ?1, 'rows', ?2))
         ON CONFLICT(key) DO UPDATE
           SET value = json_object('day', ?1, 'rows', ${DAY_ROWS_SQL} + ?2)
           WHERE ${DAY_ROWS_SQL} + ?2 <= ?3`,
      )
      .bind(new Date().toISOString().slice(0, 10), rows, max, share)
      .run()
    return meta.changes > 0
  },

  async releasePinAttempt(groupId, clientKey, maxFailures) {
    const db = await getD1()
    await db
      .prepare(
        `UPDATE pin_attempts SET
           fail_count = MAX(fail_count - 1, 0),
           locked_until = CASE WHEN fail_count - 1 < ? THEN NULL ELSE locked_until END
         WHERE group_id = ? AND client_key = ?`,
      )
      .bind(maxFailures, groupId, clientKey)
      .run()
  },

  async putPinAttempt(groupId, clientKey, state: PinAttemptState) {
    const db = await getD1()
    await db
      .prepare(
        `INSERT INTO pin_attempts (group_id, client_key, fail_count, window_start, locked_until)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(group_id, client_key) DO UPDATE SET
           fail_count = excluded.fail_count,
           window_start = excluded.window_start,
           locked_until = excluded.locked_until`,
      )
      .bind(
        groupId,
        clientKey,
        state.failCount,
        state.windowStart,
        state.lockedUntil,
      )
      .run()
  },
}
