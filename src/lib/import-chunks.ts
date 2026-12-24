import { MAX_PEOPLE } from '@/lib/daily-limits'
import {
  GROUP_INFORMATION_MAX,
  importActivitySchema,
  importExpenseSchema,
  importParticipantSchema,
} from '@/lib/schemas'
import * as z from 'zod'

// The wire format of an import. The browser parses the file (app JSON,
// Tricount or Splitwise), then sends it in small requests: start, chunks,
// finish. Each request has to fit the 10 ms of CPU of a Workers Free request,
// which one request with a whole file never did.

/**
 * What one chunk may weigh. An expense weighs one row plus one per payer, per
 * share and two per tag: about the SQL rows it becomes.
 *
 * Chosen by measurement (src/server/import-chunk.bench.test.ts, zod without
 * its compiler, as on Workers): a chunk request costs the Function about
 * 0.5 ms plus 0.017 ms per unit on a 2024 laptop core, so 100 units cost
 * about 2.2 ms. That leaves the 10 ms a margin of four for a slower Workers
 * core. 300 small expenses are about 25 requests.
 */
export const IMPORT_CHUNK_WEIGHT = 100
/**
 * What the server accepts: one expense alone can weigh more than a chunk
 * (100 payers, 100 shares and 10 tags are 221), and it still has to get
 * through. About 4.7 ms on the same core.
 */
export const IMPORT_CHUNK_MAX_WEIGHT = 250
export const IMPORT_CHUNK_MAX_EXPENSES = 50
/** Activity rows are one small row each. */
export const IMPORT_CHUNK_ACTIVITIES = 100
export const IMPORT_CHUNK_MAX_ACTIVITIES = 200

/**
 * Receipt photos the server copies for one chunk. A copy is three database
 * writes and two calls to the store, and a request may make 50 of each. The
 * weight below makes the browser send three a chunk; photos past six on one
 * chunk are left out.
 */
export const IMPORT_CHUNK_MAX_DOCUMENTS = 6
export const IMPORT_DOCUMENT_WEIGHT = 30

/** A request body larger than this is refused before it is parsed. */
export const API_MAX_BODY_BYTES = 256 * 1024

export const IMPORT_EXPENSE_ID = /^[A-Za-z0-9_-]{21}$/

export function importExpenseWeight(expense: {
  paidBy?: unknown[]
  paidFor: unknown[]
  tags?: unknown[]
  documents?: unknown[]
}): number {
  return (
    1 +
    (expense.paidBy?.length ?? 1) +
    expense.paidFor.length +
    2 * (expense.tags?.length ?? 0) +
    IMPORT_DOCUMENT_WEIGHT *
      Math.min(expense.documents?.length ?? 0, IMPORT_CHUNK_MAX_DOCUMENTS)
  )
}

export const importStartSchema = z.object({
  name: z.string().min(1).max(50),
  information: z.string().max(GROUP_INFORMATION_MAX).nullish(),
  currency: z.string().min(1).max(5),
  currencyCode: z.union([z.string().length(3).nullish(), z.literal('')]),
  defaultSplitMode: z
    .enum(['EVENLY', 'BY_SHARES', 'BY_PERCENTAGE', 'BY_AMOUNT'])
    .nullish(),
  participants: z
    .array(importParticipantSchema)
    .min(1)
    .max(MAX_PEOPLE, `At most ${MAX_PEOPLE} people per group`),
  /**
   * Rows the whole import will write, so that one that does not fit into the
   * day is refused before it starts. The chunks are counted for real.
   */
  rows: z.number().int().min(0).max(10_000_000).default(0),
})

/**
 * An expense of a chunk: the import schema, with the id the browser minted
 * for it and the participant ids the server answered at the start.
 */
export const importChunkExpenseSchema = importExpenseSchema.extend({
  id: z.string().regex(IMPORT_EXPENSE_ID),
})

export const importChunkSchema = z.object({
  groupId: z.string().min(1).max(64),
  /** 0, 1, 2, …: the server writes each index once, in order. */
  index: z.number().int().min(0).max(1_000_000),
  expenses: z
    .array(importChunkExpenseSchema)
    .max(IMPORT_CHUNK_MAX_EXPENSES)
    .default([]),
  activities: z
    .array(importActivitySchema)
    .max(IMPORT_CHUNK_MAX_ACTIVITIES)
    .default([]),
})

export const importFinishSchema = z.object({
  groupId: z.string().min(1).max(64),
  /** How many chunks were sent. */
  chunks: z.number().int().min(0).max(1_000_000),
})

export type ImportStartValues = z.output<typeof importStartSchema>
export type ImportChunkValues = z.output<typeof importChunkSchema>
export type ImportChunkInput = z.input<typeof importChunkSchema>
