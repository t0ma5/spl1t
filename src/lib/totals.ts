import type { ExpenseListItem, RecurrenceRule } from '@/lib/kv/types'
import { ShareInput, getExpenseShares, getParticipantShare } from '@/lib/shares'

/**
 * What the stats read of an expense. The browser builds these from the rows
 * of src/lib/stats-rows.ts, so nothing else of an expense may be used here.
 */
export type StatsExpense = Pick<
  ExpenseListItem,
  | 'id'
  | 'title'
  | 'amount'
  | 'category'
  | 'createdAt'
  | 'expenseDate'
  | 'isReimbursement'
  | 'paidBy'
  | 'paidFor'
  | 'splitMode'
  | 'tags'
>

/**
 * Filters expenses to those whose `expenseDate` falls within an inclusive
 * `[from, to]` range. Bounds are `YYYY-MM-DD` strings; either may be omitted.
 * Expense dates are stored as date-only values (UTC midnight), so the
 * comparison is done on the date portion to stay timezone-safe.
 */
export function filterExpensesByDateRange<T extends { expenseDate: Date }>(
  expenses: T[],
  from?: string,
  to?: string,
): T[] {
  if (!from && !to) return expenses
  return expenses.filter((expense) => {
    const date = expense.expenseDate.toISOString().slice(0, 10)
    if (from && date < from) return false
    if (to && date > to) return false
    return true
  })
}

export function getTotalGroupSpending(expenses: StatsExpense[]): number {
  return expenses.reduce(
    (total, expense) =>
      expense.isReimbursement ? total : total + expense.amount,
    0,
  )
}

export function getTotalActiveUserPaidFor(
  activeUserId: string | null,
  expenses: StatsExpense[],
): number {
  return expenses.reduce((total, expense) => {
    const userPaidBy = expense.paidBy.find(
      (paidBy) => paidBy.id === activeUserId,
    )
    return userPaidBy && !expense.isReimbursement
      ? total + userPaidBy.amount
      : total
  }, 0)
}

type SplittableExpense = Pick<
  ExpenseListItem,
  'amount' | 'paidFor' | 'splitMode' | 'isReimbursement'
> & { id?: string | null }

/**
 * Maps an expense into the shape {@link getExpenseShares} takes. The id decides
 * who is offered the leftover minor unit of an uneven split; passing it keeps
 * the stats and the expense form in step with the balances tab.
 */
function toShareInput(expense: SplittableExpense): ShareInput {
  return {
    id: expense.id,
    amount: expense.amount,
    splitMode: expense.splitMode,
    paidFor: expense.paidFor.map(({ participant, shares }) => ({
      participantId: participant.id,
      shares: Number(shares),
    })),
  }
}

/**
 * A participant's share of a single expense, in whole minor units.
 *
 * Delegates to the shared apportionment so that the number shown on the stats
 * pages, in the CSV export and next to a participant in the expense form is the
 * same one the balances tab charges them. Reimbursements count as zero here:
 * unlike balances, the spending stats deliberately ignore settling up.
 */
export function calculateShare(
  participantId: string | null,
  expense: SplittableExpense,
): number {
  if (expense.isReimbursement) return 0

  return getParticipantShare(participantId, toShareInput(expense))
}

export function getTotalActiveUserShare(
  activeUserId: string | null,
  expenses: StatsExpense[],
): number {
  return expenses.reduce(
    (sum, expense) => sum + calculateShare(activeUserId, expense),
    0,
  )
}

export type CategorySpending = {
  categoryId: number
  grouping: string
  name: string
  total: number
}

/**
 * Aggregates total spending by category. Reimbursements are excluded, mirroring
 * the other spending totals. Categories with a net total of zero are dropped
 * and the result is sorted from highest to lowest spend.
 */
export function getSpendingByCategory(
  expenses: StatsExpense[],
): CategorySpending[] {
  const byCategory = new Map<number, CategorySpending>()

  for (const expense of expenses) {
    if (expense.isReimbursement) continue

    const category = expense.category
    const categoryId = category?.id ?? 0
    const existing = byCategory.get(categoryId)
    if (existing) {
      existing.total += expense.amount
    } else {
      byCategory.set(categoryId, {
        categoryId,
        grouping: category?.grouping ?? 'Uncategorized',
        name: category?.name ?? 'General',
        total: expense.amount,
      })
    }
  }

  return Array.from(byCategory.values())
    .filter((category) => category.total !== 0)
    .sort((a, b) => b.total - a.total)
}

/**
 * Returns the individual expenses that make up a single category's spending.
 */
export function getExpensesByCategory<
  T extends {
    category: { id: number } | null
    isReimbursement: boolean
    expenseDate: Date
  },
>(expenses: T[], categoryId: number): T[] {
  return expenses
    .filter(
      (expense) =>
        !expense.isReimbursement && (expense.category?.id ?? 0) === categoryId,
    )
    .sort((a, b) => b.expenseDate.getTime() - a.expenseDate.getTime())
}

/**
 * Returns the individual expenses that fall within a single `YYYY-MM` month.
 */
export function getExpensesByMonth<
  T extends { isReimbursement: boolean; expenseDate: Date },
>(expenses: T[], month: string): T[] {
  return expenses
    .filter(
      (expense) =>
        !expense.isReimbursement &&
        expense.expenseDate.toISOString().slice(0, 7) === month,
    )
    .sort((a, b) => b.expenseDate.getTime() - a.expenseDate.getTime())
}

export type ParticipantSpending = {
  participantId: string
  name: string
  paid: number
  paidCount: number
  share: number
}

/**
 * Computes, for every participant, how much they paid, how many expenses they
 * paid for, and what their share of the group's expenses is in a single pass
 * over the expenses. Sorted by amount paid, descending.
 */
export function getSpendingByParticipant(
  participants: { id: string; name: string }[],
  expenses: StatsExpense[],
): ParticipantSpending[] {
  const totals = new Map<
    string,
    { paid: number; paidCount: number; share: number }
  >()
  for (const participant of participants) {
    totals.set(participant.id, { paid: 0, paidCount: 0, share: 0 })
  }

  for (const expense of expenses) {
    if (expense.isReimbursement) continue

    const counted = new Set<string>()
    for (const paidBy of expense.paidBy) {
      const payer = totals.get(paidBy.id)
      if (!payer) continue
      payer.paid += paidBy.amount
      if (!counted.has(paidBy.id)) {
        payer.paidCount += 1
        counted.add(paidBy.id)
      }
    }

    for (const [participantId, share] of Array.from(
      getExpenseShares(toShareInput(expense)).entries(),
    )) {
      const entry = totals.get(participantId)
      if (entry) entry.share += share
    }
  }

  return participants
    .map((participant) => {
      const entry = totals.get(participant.id)!
      return {
        participantId: participant.id,
        name: participant.name,
        paid: entry.paid,
        paidCount: entry.paidCount,
        share: entry.share,
      }
    })
    .sort((a, b) => b.paid - a.paid)
}

export type MonthlySpending = {
  month: string
  total: number
}

/**
 * Aggregates non-reimbursement spending into monthly buckets (`YYYY-MM`),
 * filling any gaps between the first and last month so the trend reads
 * continuously. Sorted chronologically.
 */
export function getSpendingOverTime(
  expenses: StatsExpense[],
): MonthlySpending[] {
  const totals = new Map<string, number>()
  for (const expense of expenses) {
    if (expense.isReimbursement) continue
    const month = expense.expenseDate.toISOString().slice(0, 7)
    totals.set(month, (totals.get(month) ?? 0) + expense.amount)
  }

  if (totals.size === 0) return []

  const months = Array.from(totals.keys()).sort()
  const [firstYear, firstMonth] = months[0].split('-').map(Number)
  const [lastYear, lastMonth] = months[months.length - 1].split('-').map(Number)

  const result: MonthlySpending[] = []
  let year = firstYear
  let month = firstMonth
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    const key = `${year}-${String(month).padStart(2, '0')}`
    result.push({ month: key, total: totals.get(key) ?? 0 })
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }

  return result
}

export type SpendingSummary = {
  expenseCount: number
  totalSpending: number
  averageExpense: number
  largestExpense: { title: string; amount: number } | null
  firstDate: string | null
  lastDate: string | null
}

/**
 * Computes high-level summary metrics over the non-reimbursement expenses.
 */
export function getSpendingSummary(expenses: StatsExpense[]): SpendingSummary {
  const relevant = expenses.filter((expense) => !expense.isReimbursement)
  const expenseCount = relevant.length
  const totalSpending = relevant.reduce(
    (total, expense) => total + expense.amount,
    0,
  )

  let largestExpense: SpendingSummary['largestExpense'] = null
  for (const expense of relevant) {
    if (!largestExpense || expense.amount > largestExpense.amount) {
      largestExpense = { title: expense.title, amount: expense.amount }
    }
  }

  const dates = relevant
    .map((expense) => expense.expenseDate.toISOString().slice(0, 10))
    .sort()

  return {
    expenseCount,
    totalSpending,
    averageExpense: expenseCount ? Math.round(totalSpending / expenseCount) : 0,
    largestExpense,
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null,
  }
}

export type RecurrencePeriod = Exclude<RecurrenceRule, 'NONE'>

export type RecurringPeriodStats = {
  period: RecurrencePeriod
  /** Every N periods; 1 for a plain daily, weekly, monthly or yearly one. */
  interval: number
  count: number
  total: number
}

export type RecurringSpending = {
  count: number
  byPeriod: RecurringPeriodStats[]
  estimatedMonthly: number
  estimatedYearly: number
}

const PERIOD_FACTORS: Record<
  RecurrencePeriod,
  { perMonth: number; perYear: number }
> = {
  DAILY: { perMonth: 365.25 / 12, perYear: 365.25 },
  WEEKLY: { perMonth: 365.25 / 12 / 7, perYear: 365.25 / 7 },
  MONTHLY: { perMonth: 1, perYear: 12 },
  YEARLY: { perMonth: 1 / 12, perYear: 1 },
}

const RECURRENCE_PERIODS = Object.keys(PERIOD_FACTORS) as RecurrencePeriod[]

/**
 * Summarizes the active recurring expenses of a group. Each active recurring
 * expense is counted once per period and normalized into an estimated monthly
 * and yearly cost. Monthly and yearly are computed independently (not monthly
 * × 12) to avoid compounding the monthly rounding.
 */
export function getRecurringSpending(
  expenses: {
    amount: number
    recurrenceRule: RecurrenceRule | null
    /** Every N periods; missing means 1. */
    recurrenceInterval?: number
    isReimbursement: boolean
  }[],
): RecurringSpending {
  // One row per period and interval, so a quarterly bill is not shown as a
  // monthly one.
  const byPeriod = RECURRENCE_PERIODS.flatMap((period) => {
    const rows = new Map<number, RecurringPeriodStats>()
    for (const expense of expenses) {
      if (expense.isReimbursement || expense.recurrenceRule !== period) continue
      const interval = expense.recurrenceInterval ?? 1
      const row = rows.get(interval) ?? { period, interval, count: 0, total: 0 }
      row.count += 1
      row.total += expense.amount
      rows.set(interval, row)
    }
    return Array.from(rows.values()).sort((a, b) => a.interval - b.interval)
  })

  const estimate = (factor: 'perMonth' | 'perYear') =>
    Math.round(
      byPeriod.reduce(
        (sum, { period, interval, total }) =>
          sum + (total / interval) * PERIOD_FACTORS[period][factor],
        0,
      ),
    )

  return {
    count: byPeriod.reduce((sum, { count }) => sum + count, 0),
    byPeriod,
    estimatedMonthly: estimate('perMonth'),
    estimatedYearly: estimate('perYear'),
  }
}
