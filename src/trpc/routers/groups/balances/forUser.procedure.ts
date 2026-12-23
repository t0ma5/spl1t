import { getUserBalances } from '@/lib/api'
import { MAX_GROUPS_PER_QUERY } from '@/lib/group-query-limits'
import { baseProcedure } from '@/trpc/init'
import * as z from 'zod'

/** One row of the answer's `balances`, which travel as JSON text. */
export type UserBalance = Awaited<ReturnType<typeof getUserBalances>>[number]

/**
 * Aggregates a user's net balance across several groups at once.
 *
 * The active user is tracked client-side (per group, in local storage), so the
 * client passes the list of `{ groupId, participantId }` pairs it knows about
 * and receives the participant's net balance in each group, together with the
 * group's currency so the client can group amounts by currency.
 *
 * One database read for all of them (`getUserBalances`): a query per group
 * passed the 50 a request may make from 17 groups on.
 */
export const forUserBalancesProcedure = baseProcedure
  .input(
    z.object({
      groups: z
        .array(
          z.object({
            groupId: z.string().min(1).max(64),
            participantId: z.string().min(1).max(64),
          }),
        )
        .max(MAX_GROUPS_PER_QUERY),
    }),
  )
  .query(async ({ input: { groups } }) => ({
    // As text: superjson would walk every value of every row, which for 100
    // groups costs more CPU than the rest of the request.
    balances: JSON.stringify(await getUserBalances(groups)),
  }))
