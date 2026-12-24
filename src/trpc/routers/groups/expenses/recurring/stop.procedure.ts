import { RecurringExpenseNotActiveError, stopRecurringExpense } from '@/lib/api'
import { deleteExpenseRows } from '@/lib/daily-limits'
import {
  assertGroupUnlocked,
  assertSaveLimit,
  countPeople,
} from '@/lib/group-access'
import { baseProcedure } from '@/trpc/init'
import { TRPCError } from '@trpc/server'
import * as z from 'zod'

export const stopRecurringExpenseProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1).max(64),
      expenseId: z.string().min(1).max(64),
      participantId: z.string().max(64).optional(),
    }),
  )
  .mutation(async ({ input: { groupId, expenseId, participantId } }) => {
    await assertGroupUnlocked(groupId)
    // The expense is written again whole: as much as removing it twice.
    await assertSaveLimit(2 * deleteExpenseRows(await countPeople(groupId)))
    try {
      return await stopRecurringExpense(groupId, expenseId, participantId)
    } catch (error) {
      // Stopped or copied forward since the page loaded: CONFLICT lets the
      // page say so and reload.
      if (error instanceof RecurringExpenseNotActiveError) {
        throw new TRPCError({ code: 'CONFLICT', message: error.message })
      }
      throw error
    }
  })
