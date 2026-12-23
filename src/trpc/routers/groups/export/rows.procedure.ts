import { getGroupExportRows } from '@/lib/api'
import { decodeActivityCursor, decodeExpenseCursor } from '@/lib/db/list-cursor'
import { assertGroupUnlocked } from '@/lib/group-access'
import { baseProcedure } from '@/trpc/init'
import { TRPCError } from '@trpc/server'
import * as z from 'zod'

/**
 * A page of the rows the browser builds the export file from, JSON and CSV
 * (src/lib/export-rows.ts). The same PIN check as every other read. The
 * answer is a string on purpose: superjson has nothing to walk.
 */
export const getExportRowsProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1).max(64),
      part: z.enum(['expenses', 'activities']),
      cursor: z.string().min(1).max(256).optional(),
    }),
  )
  .query(async ({ input: { groupId, part, cursor } }) => {
    await assertGroupUnlocked(groupId)
    const after = !cursor
      ? undefined
      : part === 'expenses'
        ? decodeExpenseCursor(cursor)
        : decodeActivityCursor(cursor)
    if (cursor && !after) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid cursor.' })
    }
    return getGroupExportRows(groupId, part, after ?? undefined)
  })
