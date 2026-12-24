import { updateExpense } from '@/lib/api'
import { updateExpenseRows } from '@/lib/daily-limits'
import {
  assertGroupUnlocked,
  assertSaveLimit,
  countPeople,
} from '@/lib/group-access'
import { expenseUpdateSchema } from '@/lib/schemas'
import { baseProcedure } from '@/trpc/init'
import * as z from 'zod'

export const updateGroupExpenseProcedure = baseProcedure
  .input(
    z.object({
      expenseId: z.string().min(1).max(64),
      groupId: z.string().min(1).max(64),
      expenseFormValues: expenseUpdateSchema,
      participantId: z.string().max(64).optional(),
    }),
  )
  .mutation(
    async ({
      input: { expenseId, groupId, expenseFormValues, participantId },
    }) => {
      await assertGroupUnlocked(groupId)
      await assertSaveLimit(
        updateExpenseRows(expenseFormValues, await countPeople(groupId)),
      )
      const expense = await updateExpense(
        groupId,
        expenseId,
        expenseFormValues,
        participantId,
      )
      return { expenseId: expense.id }
    },
  )
