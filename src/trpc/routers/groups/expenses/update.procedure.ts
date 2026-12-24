import { ExpenseChangedError, updateExpense } from '@/lib/api'
import { updateExpenseRows } from '@/lib/daily-limits'
import { getRepository } from '@/lib/db'
import {
  assertGroupUnlocked,
  assertSaveLimit,
  countPeople,
} from '@/lib/group-access'
import { expenseUpdateSchema } from '@/lib/schemas'
import { baseProcedure } from '@/trpc/init'
import { TRPCError } from '@trpc/server'
import * as z from 'zod'

export const updateGroupExpenseProcedure = baseProcedure
  .input(
    z.object({
      expenseId: z.string().min(1).max(64),
      groupId: z.string().min(1).max(64),
      expenseFormValues: expenseUpdateSchema,
      participantId: z.string().max(64).optional(),
      // Optional: a page loaded before this existed does not send it.
      loadedKey: z.string().max(64).optional(),
    }),
  )
  .mutation(
    async ({
      input: {
        expenseId,
        groupId,
        expenseFormValues,
        participantId,
        loadedKey,
      },
    }) => {
      await assertGroupUnlocked(groupId)
      await assertSaveLimit(
        updateExpenseRows(
          expenseFormValues,
          await countPeople(groupId),
          await getRepository().countTagLinks({ expenseId }),
        ),
      )
      const expense = await updateExpense(
        groupId,
        expenseId,
        expenseFormValues,
        participantId,
        loadedKey,
      ).catch((error) => {
        if (error instanceof ExpenseChangedError)
          throw new TRPCError({ code: 'CONFLICT', message: error.message })
        throw error
      })
      return { expenseId: expense.id }
    },
  )
