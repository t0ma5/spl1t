// Reading an import file: the Tricount and Splitwise parsers and the schema
// of the JSON format. The import button loads this file when a file has been
// chosen, so the group list does not download the parsers and zod.
import { IMPORT_MAX_EXPENSES } from '@/lib/daily-limits'
import { parsedCsvGroupToImport } from '@/lib/import-client'
import { groupImportSchema, type GroupImportValues } from '@/lib/schemas'
import {
  looksLikeSplitwiseCsv,
  parseSplitwiseCsv,
} from '@/lib/splitwise-import'
import { looksLikeTricountCsv } from '@/lib/tricount-detect'
import { parseTricountCsv } from '@/lib/tricount-import'
import type * as z from 'zod'

export { runGroupImport } from '@/lib/import-client'

// The same cap the API had for a CSV sent whole.
const MAX_CSV_CHARACTERS = 1_000_000

export type ReadImportResult =
  | { ok: true; values: GroupImportValues }
  // `detail` names where the file is wrong, for `invalidSchema`.
  | {
      ok: false
      error: 'invalidSchema' | 'invalidJson' | 'tooLarge'
      detail?: string
    }

/**
 * Parse and check a file. The CSV parsers throw an Error that names the row;
 * the caller shows it.
 */
export async function readImportFile(text: string): Promise<ReadImportResult> {
  let validated: z.ZodSafeParseResult<GroupImportValues>
  if (looksLikeTricountCsv(text) || looksLikeSplitwiseCsv(text)) {
    if (text.length > MAX_CSV_CHARACTERS)
      return { ok: false, error: 'invalidSchema' }
    validated = parsedCsvGroupToImport(
      looksLikeTricountCsv(text)
        ? await parseTricountCsv(text)
        : parseSplitwiseCsv(text),
    )
  } else {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return { ok: false, error: 'invalidJson' }
    }
    validated = groupImportSchema.safeParse(parsed)
  }
  if (!validated.success) {
    const firstIssue = validated.error.issues[0]
    if (
      firstIssue?.code === 'too_big' &&
      firstIssue.path.length === 1 &&
      firstIssue.path[0] === 'expenses' &&
      Number(firstIssue.maximum) === IMPORT_MAX_EXPENSES
    ) {
      return { ok: false, error: 'tooLarge' }
    }
    return {
      ok: false,
      error: 'invalidSchema',
      detail: firstIssue
        ? `${firstIssue.path.join('.') || 'root'}: ${firstIssue.message}`
        : undefined,
    }
  }
  return { ok: true, values: validated.data }
}
