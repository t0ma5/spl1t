// The free plan of D1 lets the whole Cloudflare account, every project in it,
// write 100,000 rows a day; index entries and deletes count too. Past that
// every write fails until 00:00 UTC. So everything that writes much has a share
// of its own, counted in rows, and the shares add up to 70,000: the rest is for
// the small writes nobody counts and for the other projects.
// Shared by the browser and the API, so nothing heavy is imported here.

/** Rows a day all imports together may write (src/lib/import-quota.ts). */
export const IMPORT_ROWS_PER_DAY = 15_000
/** Rows a night the cleanup may delete (src/lib/jobs/cleanup.ts). */
export const PURGE_ROWS_PER_DAY = 5_000
/** Rows a day all saves and changes of groups together may write. */
export const WRITE_ROWS_PER_DAY = 40_000
/** Rows a day the occurrences of repeating expenses may write. */
export const RECURRING_ROWS_PER_DAY = 10_000

/**
 * Rows one address may write in a UTC day by saving, editing and deleting
 * expenses: some 55 new expenses in a group of three, fewer in a larger one.
 */
export const SAVE_ROWS_PER_ADDRESS = 2_000
/** Most people in one group. A write costs more rows with every person. */
export const MAX_PEOPLE = 10
/**
 * Changes one address may make to groups themselves in a UTC day: name,
 * people, PIN, deleting a tag, deleting and restoring a group.
 */
export const GROUP_EDITS_PER_DAY = 50
/** What one address may start in an hour. */
export const GROUPS_PER_HOUR = 5
export const IMPORTS_PER_HOUR = 3
export const UPLOADS_PER_HOUR = 20

/** Calls one request may carry (a tRPC batch). */
export const MAX_BATCH_CALLS = 2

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

/**
 * About what a write costs around the expense itself: the group, the activity
 * and the counters of these limits.
 */
const SAVE_BASE_ROWS = 14

type ExpenseSize = Parameters<typeof importExpenseRows>[0]

/** A tag the group does not have yet, besides its link to the expense. */
const NEW_TAG_ROWS = 3

/** Rows of saving a new expense: its own, and the balance of everyone on it. */
export function createExpenseRows(expense: ExpenseSize): number {
  // The form sends the id of a tag the group already has.
  const newTags = (expense.tags ?? []).filter(
    (tag) => !(tag as { id?: string | null }).id,
  )
  return (
    SAVE_BASE_ROWS +
    importExpenseRows(expense) +
    NEW_TAG_ROWS * newTags.length +
    2 * ((expense.paidBy?.length ?? 1) + expense.paidFor.length)
  )
}

/** Rows of the occurrences of repeating expenses created in one write. */
export function occurrenceRows(expenses: ExpenseSize[]): number {
  const people = Math.max(0, ...expenses.map((e) => e.paidFor.length))
  return expenses.reduce(
    (sum, expense) => sum + importExpenseRows(expense),
    // The expense that is copied is written again, too.
    SAVE_BASE_ROWS + 6 + 4 * people,
  )
}

/**
 * Rows of removing an expense of a group of `people`. What the expense holds
 * is not known here, so everyone counts as sharing it.
 */
export function deleteExpenseRows(people: number): number {
  return SAVE_BASE_ROWS + 10 + 4 * people
}

/**
 * Rows of an edit: the old payers, shares and tags go, the new ones come.
 * `oldTags` is how many tags the expense has now.
 */
export function updateExpenseRows(
  expense: ExpenseSize,
  people: number,
  oldTags = 0,
): number {
  return (
    createExpenseRows(expense) +
    2 * (expense.paidBy?.length ?? 1) +
    2 * people +
    4 * oldTags
  )
}

/** Rows of deleting a tag that `links` expenses have. */
export const deleteTagRows = (links: number) => SMALL_WRITE_ROWS + links

/** Rows of creating a group, or of changing its name, people or PIN. */
export function groupRows(people: number): number {
  return SAVE_BASE_ROWS + 4 * people
}

/** Rows of deleting or restoring a group, deleting a tag, or a photo. */
export const SMALL_WRITE_ROWS = 25

const ACTIVITY_ROWS = 3
/** Claiming the version of the group, and counting the chunk. */
const CHUNK_ROWS = 4

/** Rows one chunk of an import writes. */
export function importChunkRows(chunk: {
  expenses?: Parameters<typeof importExpenseRows>[0][]
  activities?: unknown[]
}): number {
  const expenses = chunk.expenses ?? []
  const tagNames = new Set(
    expenses.flatMap((expense) =>
      (expense.tags ?? []).map((tag) =>
        (typeof tag === 'string'
          ? tag
          : String((tag as { name?: string }).name)
        ).toLowerCase(),
      ),
    ),
  )
  return expenses.reduce(
    (sum, expense) => sum + importExpenseRows(expense),
    CHUNK_ROWS +
      ACTIVITY_ROWS * (chunk.activities?.length ?? 0) +
      NEW_TAG_ROWS * tagNames.size,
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
