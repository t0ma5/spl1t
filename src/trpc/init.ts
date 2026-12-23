import { initTRPC } from '@trpc/server'
import superjson from 'superjson'

const t = initTRPC.create({
  transformer: superjson,
  // tRPC sends stack traces unless process.env.NODE_ENV says production, and
  // a Worker has no such variable. Never send them.
  isDev: false,
})

export const createTRPCRouter = t.router
export const baseProcedure = t.procedure
