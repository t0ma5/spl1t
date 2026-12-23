// Every figure of the stats pages, computed in the browser from the rows of
// src/lib/stats-rows.ts. Each function is what an API procedure of the same
// purpose used to answer, with the same functions underneath.
import { getBalanceTimeline } from '@/lib/balance-timeline'
import {
  getMonthlyCategorySpending,
  type MonthlySpendingGrouping,
  type MonthlySpendingRange,
} from '@/lib/monthly-spending'
import type { GroupStatsData } from '@/lib/stats-rows'
import { getExpensesByTag, getSpendingByTag } from '@/lib/tags'
import {
  filterExpensesByDateRange,
  getExpensesByCategory,
  getExpensesByMonth,
  getRecurringSpending,
  getSpendingByCategory,
  getSpendingByParticipant,
  getSpendingOverTime,
  getSpendingSummary,
  getTotalActiveUserPaidFor,
  getTotalActiveUserShare,
  getTotalGroupSpending,
  type StatsExpense,
} from '@/lib/totals'

/** Inclusive `YYYY-MM-DD` bounds; either may be missing. */
type Period = { from?: string; to?: string }

/** The cards of the stats page. The recurring estimate ignores the period. */
export function getStatsOverview(
  stats: GroupStatsData,
  { participantId, from, to }: Period & { participantId?: string },
) {
  const expenses = filterExpensesByDateRange(stats.expenses, from, to)
  return {
    totalGroupSpendings: getTotalGroupSpending(expenses),
    totalParticipantSpendings:
      participantId !== undefined
        ? getTotalActiveUserPaidFor(participantId, expenses)
        : undefined,
    totalParticipantShare:
      participantId !== undefined
        ? getTotalActiveUserShare(participantId, expenses)
        : undefined,
    summary: getSpendingSummary(expenses),
    months: getSpendingOverTime(expenses),
    participants: getSpendingByParticipant(stats.participants, expenses),
    categories: getSpendingByCategory(expenses),
    tags: getSpendingByTag(expenses),
    recurring: getRecurringSpending(stats.recurring),
  }
}

/** The monthly chart and the balance timeline, over every expense. */
export function getStatsCharts(
  stats: GroupStatsData,
  options: { grouping: MonthlySpendingGrouping; range: MonthlySpendingRange },
) {
  return {
    monthlyCategorySpending: getMonthlyCategorySpending(
      stats.expenses,
      options,
    ),
    balanceTimeline: getBalanceTimeline(stats.expenses, {
      range: options.range,
    }),
  }
}

/** A row of a drill-down list. */
function listed(expense: StatsExpense) {
  return {
    id: expense.id,
    title: expense.title,
    amount: expense.amount,
    expenseDate: expense.expenseDate,
    paidByName: expense.paidBy.map((payer) => payer.name).join(', '),
  }
}

export function getStatsCategoryExpenses(
  stats: GroupStatsData,
  { categoryId, from, to }: Period & { categoryId: number },
) {
  const expenses = filterExpensesByDateRange(stats.expenses, from, to)
  return getExpensesByCategory(expenses, categoryId).map(listed)
}

export function getStatsMonthExpenses(
  stats: GroupStatsData,
  { month, from, to }: Period & { month: string },
) {
  const expenses = filterExpensesByDateRange(stats.expenses, from, to)
  return getExpensesByMonth(expenses, month).map(listed)
}

/** `tagId` null: the expenses without any tag. */
export function getStatsTagExpenses(
  stats: GroupStatsData,
  { tagId, from, to }: Period & { tagId: string | null },
) {
  const expenses = filterExpensesByDateRange(stats.expenses, from, to)
  return getExpensesByTag(expenses, tagId).map(listed)
}
