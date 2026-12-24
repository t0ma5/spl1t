import { restoreGroup, softDeleteGroup } from '@/lib/api'
import { SMALL_WRITE_ROWS } from '@/lib/daily-limits'
import { assertGroupEditLimit, assertGroupUnlocked } from '@/lib/group-access'
import { baseProcedure } from '@/trpc/init'
import * as z from 'zod'

export const softDeleteGroupProcedure = baseProcedure
  .input(z.object({ groupId: z.string().min(1).max(64) }))
  .mutation(async ({ input: { groupId } }) => {
    await assertGroupUnlocked(groupId)
    await assertGroupEditLimit(SMALL_WRITE_ROWS)
    return softDeleteGroup(groupId)
  })

export const restoreGroupProcedure = baseProcedure
  .input(z.object({ groupId: z.string().min(1).max(64) }))
  .mutation(async ({ input: { groupId } }) => {
    await assertGroupUnlocked(groupId)
    await assertGroupEditLimit(SMALL_WRITE_ROWS)
    return restoreGroup(groupId)
  })
