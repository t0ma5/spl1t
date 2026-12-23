// The free plan of D1 lets the whole Cloudflare account, every project in it,
// write 100,000 rows a day; index entries and deletes count too. Past that
// every write fails until 00:00 UTC. Imports and purges have a share each, and
// one address may save so many expenses a day (a save costs some 26 rows in a
// group of three).
// Shared by the browser and the API, so nothing heavy is imported here.

/** Rows a day all imports together may write (src/lib/import-quota.ts). */
export const IMPORT_ROWS_PER_DAY = 15_000
/** Rows a night the cleanup may delete (src/lib/jobs/cleanup.ts). */
export const PURGE_ROWS_PER_DAY = 5_000

/** Expenses one address may save, edit or delete in a UTC day. */
export const SAVES_PER_DAY = 300
/**
 * Changes one address may make to groups themselves in a UTC day: name,
 * people, PIN, deleting a tag, deleting and restoring a group.
 */
export const GROUP_EDITS_PER_DAY = 50
/** What one address may start in an hour. */
export const GROUPS_PER_HOUR = 5
export const IMPORTS_PER_HOUR = 3
export const UPLOADS_PER_HOUR = 20

/** Most expenses one import may hold. */
export const IMPORT_MAX_EXPENSES = 1_000
/** History entries an import keeps: the newest ones. */
export const IMPORT_MAX_ACTIVITIES = 500

/** What the API answers as the message; the browser shows it translated. */
export const DATABASE_LIMIT = 'dailyDatabaseLimit'
export const SAVE_LIMIT = 'dailySaveLimit'
export const GROUP_EDIT_LIMIT = 'dailyGroupEditLimit'
export const HOURLY_LIMIT = 'hourlyLimit'
export const IMPORT_LIMIT = 'dailyImportLimit'
export const IMPORT_TOO_LARGE = 'importTooLarge'

/** True when D1 refused a write because the day's rows are used up. */
export function isDatabaseLimitError(error: unknown): boolean {
  let current = error
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    // "... exceeded D1's free tier daily row write limit ..."
    if (current.message.toLowerCase().includes('daily row write limit')) {
      return true
    }
    current = current.cause
  }
  return false
}

/** True when the API answered that no write works before the next UTC day. */
export function isDatabaseLimitAnswer(error: unknown): boolean {
  return error instanceof Error && error.message === DATABASE_LIMIT
}

/** True when this address has used up its saves of the day. */
export function isSaveLimitAnswer(error: unknown): boolean {
  return error instanceof Error && error.message === SAVE_LIMIT
}

/** True when this address has used up its group edits of the day. */
export function isGroupEditLimitAnswer(error: unknown): boolean {
  return error instanceof Error && error.message === GROUP_EDIT_LIMIT
}

/** Any of the three: it works again after the next 00:00 UTC. */
export function isDailyLimitAnswer(error: unknown): boolean {
  return (
    isDatabaseLimitAnswer(error) ||
    isSaveLimitAnswer(error) ||
    isGroupEditLimitAnswer(error)
  )
}

/** When the limits start again: the next 00:00 UTC. */
export function nextDailyReset(now = new Date()): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  )
}

/**
 * Rows D1 counts for an imported expense: the row and its index entries, as
 * measured on D1 (an expense 4, a payer or share 2 each).
 */
export function importExpenseRows(expense: {
  paidBy?: unknown[]
  paidFor: unknown[]
  tags?: unknown[]
  documents?: unknown[]
  recurrenceRule?: string | null
}): number {
  return (
    4 +
    2 * (expense.paidBy?.length ?? 1) +
    2 * expense.paidFor.length +
    3 * (expense.tags?.length ?? 0) +
    8 * (expense.documents?.length ?? 0) +
    (expense.recurrenceRule && expense.recurrenceRule !== 'NONE' ? 5 : 0)
  )
}

const ACTIVITY_ROWS = 3
/** Claiming the version of the group, and counting the chunk. */
const CHUNK_ROWS = 4

/** Rows one chunk of an import writes. */
export function importChunkRows(chunk: {
  expenses?: Parameters<typeof importExpenseRows>[0][]
  activities?: unknown[]
}): number {
  return (chunk.expenses ?? []).reduce(
    (sum, expense) => sum + importExpenseRows(expense),
    CHUNK_ROWS + ACTIVITY_ROWS * (chunk.activities?.length ?? 0),
  )
}

/** About the rows a whole file writes, before it is cut into chunks. */
export function importRows(file: {
  expenses: Parameters<typeof importExpenseRows>[0][]
  activities: unknown[]
}): number {
  const rows = importChunkRows({
    expenses: file.expenses,
    activities: file.activities.slice(0, IMPORT_MAX_ACTIVITIES),
  })
  // A few percent for what every chunk adds.
  return Math.ceil(rows * 1.04)
}
