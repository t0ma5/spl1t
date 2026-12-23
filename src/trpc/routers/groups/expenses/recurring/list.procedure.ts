import { getRecurringExpenseSeries } from '@/lib/api'
import { assertGroupUnlocked } from '@/lib/group-access'
import { baseProcedure } from '@/trpc/init'
import * as z from 'zod'

export const listRecurringExpenseSeriesProcedure = baseProcedure
  .input(z.object({ groupId: z.string().min(1).max(64) }))
  .query(async ({ input: { groupId } }) => {
    await assertGroupUnlocked(groupId)
    return { series: await getRecurringExpenseSeries(groupId) }
  })
