import { getGroupExpenses } from '@/lib/api'
import { assertGroupUnlocked } from '@/lib/group-access'
import { getExpensesByTag } from '@/lib/tags'
import { filterExpensesByDateRange } from '@/lib/totals'
import { baseProcedure } from '@/trpc/init'
import * as z from 'zod'

export const getStatsTagExpensesProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1).max(64),
      // null: expenses without any tag.
      tagId: z.string().min(1).max(64).nullable(),
      from: z.string().max(10).optional(),
      to: z.string().max(10).optional(),
    }),
  )
  .query(async ({ input: { groupId, tagId, from, to } }) => {
    await assertGroupUnlocked(groupId)
    const expenses = filterExpensesByDateRange(
      await getGroupExpenses(groupId),
      from,
      to,
    )
    return {
      expenses: getExpensesByTag(expenses, tagId).map((expense) => ({
        id: expense.id,
        title: expense.title,
        amount: expense.amount,
        expenseDate: expense.expenseDate,
        paidByName: expense.paidBy.map((payer) => payer.name).join(', '),
      })),
    }
  })
