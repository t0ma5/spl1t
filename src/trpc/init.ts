import { DATABASE_LIMIT, isDatabaseLimitError } from '@/lib/daily-limits'
import { initTRPC, TRPCError } from '@trpc/server'
import superjson from 'superjson'

const t = initTRPC.create({
  transformer: superjson,
  // tRPC sends stack traces unless process.env.NODE_ENV says production, and
  // a Worker has no such variable. Never send them.
  isDev: false,
})

export const createTRPCRouter = t.router

/**
 * D1 refuses every write once the account's daily rows are used up. The
 * browser is told so in a word it can translate, not as an unknown failure.
 */
const databaseLimit = t.middleware(async ({ next }) => {
  const result = await next()
  if (!result.ok && isDatabaseLimitError(result.error)) {
    console.error('D1 daily write limit reached')
    throw new TRPCError({
      code: 'SERVICE_UNAVAILABLE',
      message: DATABASE_LIMIT,
    })
  }
  return result
})

export const baseProcedure = t.procedure.use(databaseLimit)
