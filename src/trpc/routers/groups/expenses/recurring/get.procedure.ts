import { getRecurringExpenseSeriesDetail } from '@/lib/api'
import { assertGroupUnlocked } from '@/lib/group-access'
import { baseProcedure } from '@/trpc/init'
import { TRPCError } from '@trpc/server'
import * as z from 'zod'

export const getRecurringExpenseSeriesProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1).max(64),
      seriesId: z.string().min(1).max(64),
    }),
  )
  .query(async ({ input: { groupId, seriesId } }) => {
    await assertGroupUnlocked(groupId)
    const series = await getRecurringExpenseSeriesDetail(groupId, seriesId)
    if (series.occurrences.length === 0) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Recurring expense not found',
      })
    }
    return series
  })
