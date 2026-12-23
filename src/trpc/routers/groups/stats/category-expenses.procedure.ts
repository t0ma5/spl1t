import { getGroupExpenses } from '@/lib/api'
import { assertGroupUnlocked } from '@/lib/group-access'
import { filterExpensesByDateRange, getExpensesByCategory } from '@/lib/totals'
import { baseProcedure } from '@/trpc/init'
import * as z from 'zod'

export const getStatsCategoryExpensesProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1).max(64),
      categoryId: z.number().int(),
      from: z.string().max(10).optional(),
      to: z.string().max(10).optional(),
    }),
  )
  .query(async ({ input: { groupId, categoryId, from, to } }) => {
    await assertGroupUnlocked(groupId)
    const allExpenses = await getGroupExpenses(groupId)
    const expenses = filterExpensesByDateRange(allExpenses, from, to)

    return {
      expenses: getExpensesByCategory(expenses, categoryId).map((expense) => ({
        id: expense.id,
        title: expense.title,
        amount: expense.amount,
        expenseDate: expense.expenseDate,
        paidByName: expense.paidBy.map((payer) => payer.name).join(', '),
      })),
    }
  })
