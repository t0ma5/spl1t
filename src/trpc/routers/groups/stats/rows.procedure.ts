import { getGroupStatsRows } from '@/lib/api'
import { decodeExpenseCursor } from '@/lib/db/list-cursor'
import { assertGroupUnlocked } from '@/lib/group-access'
import { baseProcedure } from '@/trpc/init'
import { TRPCError } from '@trpc/server'
import * as z from 'zod'

/**
 * The only stats call: a page of the group's expenses as compact JSON text
 * (src/lib/stats-rows.ts). The browser computes every figure from them. The
 * answer is a string on purpose: superjson has nothing to walk.
 */
export const getStatsRowsProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1).max(64),
      cursor: z.string().min(1).max(256).optional(),
    }),
  )
  .query(async ({ input: { groupId, cursor } }) => {
    await assertGroupUnlocked(groupId)
    const after = cursor ? decodeExpenseCursor(cursor) : undefined
    if (cursor && !after) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid cursor.' })
    }
    return getGroupStatsRows(groupId, after ?? undefined)
  })
