import { deleteGroupTag, getGroupTags } from '@/lib/api'
import { SMALL_WRITE_ROWS } from '@/lib/daily-limits'
import { assertGroupEditLimit, assertGroupUnlocked } from '@/lib/group-access'
import { baseProcedure } from '@/trpc/init'
import * as z from 'zod'

export const listGroupTagsProcedure = baseProcedure
  .input(z.object({ groupId: z.string().min(1).max(64) }))
  .query(async ({ input: { groupId } }) => {
    await assertGroupUnlocked(groupId)
    return { tags: await getGroupTags(groupId) }
  })

export const deleteGroupTagProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1).max(64),
      tagId: z.string().min(1).max(64),
    }),
  )
  .mutation(async ({ input: { groupId, tagId } }) => {
    await assertGroupUnlocked(groupId)
    await assertGroupEditLimit(SMALL_WRITE_ROWS)
    await deleteGroupTag(groupId, tagId)
    return {}
  })
