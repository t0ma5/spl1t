import { createTRPCRouter } from '@/trpc/init'
import { getStatsRowsProcedure } from '@/trpc/routers/groups/stats/rows.procedure'

export const groupStatsRouter = createTRPCRouter({
  rows: getStatsRowsProcedure,
})
