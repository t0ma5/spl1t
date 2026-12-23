import { createTRPCRouter } from '@/trpc/init'
import { getExportRowsProcedure } from '@/trpc/routers/groups/export/rows.procedure'

export const groupExportRouter = createTRPCRouter({
  rows: getExportRowsProcedure,
})
