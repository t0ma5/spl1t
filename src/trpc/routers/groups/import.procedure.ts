import { EXPENSE_ID_EXISTS, isExpenseIdTaken } from '@/lib/api'
import { IMPORTS_PER_HOUR } from '@/lib/daily-limits'
import { assertRateLimit } from '@/lib/group-access'
import {
  appendGroupImportChunk,
  finishGroupImport,
  ImportError,
  startGroupImport,
} from '@/lib/group-import'
import {
  importChunkSchema,
  importFinishSchema,
  importStartSchema,
} from '@/lib/import-chunks'
import { baseProcedure, createTRPCRouter } from '@/trpc/init'
import { TRPCError } from '@trpc/server'

async function asImportError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof ImportError) {
      throw new TRPCError({ code: error.code, message: error.message })
    }
    if (isExpenseIdTaken(error)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: EXPENSE_ID_EXISTS })
    }
    throw error
  }
}

const startImportProcedure = baseProcedure
  .input(importStartSchema)
  .mutation(async ({ input }) => {
    // Only the start is limited: a chunk is accepted for an import that
    // passed it, and its rows count against the day.
    await assertRateLimit('import-group', IMPORTS_PER_HOUR)
    return asImportError(() => startGroupImport(input))
  })

const importChunkProcedure = baseProcedure
  .input(importChunkSchema)
  .mutation(({ input }) => asImportError(() => appendGroupImportChunk(input)))

const finishImportProcedure = baseProcedure
  .input(importFinishSchema)
  .mutation(({ input: { groupId, chunks } }) =>
    asImportError(() => finishGroupImport(groupId, chunks)),
  )

/** The browser parses the file and sends it as start, chunks, finish. */
export const groupImportRouter = createTRPCRouter({
  start: startImportProcedure,
  chunk: importChunkProcedure,
  finish: finishImportProcedure,
})
