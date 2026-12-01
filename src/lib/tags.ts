import * as z from 'zod'

// Expense tags (upstream #711). Group-owned, reused by name, never part of
// balances or settlements.

export const TAG_NAME_MAX = 50
export const EXPENSE_TAGS_MAX = 10
/** Tag ids a list filter may send at once (keeps one statement's binds small). */
export const TAG_FILTER_MAX = 50

/** Comparison key: names that differ only by case or Unicode form are one tag. */
export function normalizeTagName(name: string) {
  return name.trim().normalize('NFKC').toLowerCase()
}

// Eight hues spaced around the wheel; the same name always gets the same one.
const TAG_HUES = [0, 30, 50, 140, 175, 210, 260, 300]

export function getTagColor(name: string, opacity = 1) {
  let hash = 2166136261
  for (const character of Array.from(normalizeTagName(name))) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619) >>> 0
  }
  return `hsl(${TAG_HUES[hash % TAG_HUES.length]} 70% 50% / ${opacity})`
}

/** C0/C1 control characters, U+2028 and U+2029. */
function hasControlCharacter(name: string) {
  for (let index = 0; index < name.length; index++) {
    const code = name.charCodeAt(index)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true
    if (code === 0x2028 || code === 0x2029) return true
  }
  return false
}

export const tagNameSchema = z
  .string()
  .max(TAG_NAME_MAX * 2, 'invalidTagName')
  // Control characters and line or paragraph separators.
  .refine((name) => !hasControlCharacter(name), 'invalidTagName')
  .transform((name) => name.trim())
  .refine((name) => {
    // Code points, so an emoji counts once.
    const length = Array.from(name).length
    return length > 0 && length <= TAG_NAME_MAX
  }, 'invalidTagName')

export const expenseTagSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  name: tagNameSchema,
})

export type ExpenseTagInput = z.infer<typeof expenseTagSchema>

/** One entry per tag: the same id or the same normalized name counts once. */
export function uniqueExpenseTags<T extends { id?: string; name: string }>(
  tags: T[],
): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const tag of tags) {
    const keys = [`name:${normalizeTagName(tag.name)}`]
    if (tag.id) keys.push(`id:${tag.id}`)
    if (keys.some((key) => seen.has(key))) continue
    keys.forEach((key) => seen.add(key))
    out.push(tag)
  }
  return out
}

export const expenseTagsSchema = z
  .array(expenseTagSchema)
  .max(EXPENSE_TAGS_MAX, 'tooManyTags')
  .transform(uniqueExpenseTags)

/** Map names picked in the selector back to known tags, keeping their ids. */
export function resolveExpenseTagSelection(
  names: string[],
  selected: ExpenseTagInput[],
  options: ExpenseTagInput[],
): ExpenseTagInput[] {
  const key = normalizeTagName
  return names.map(
    (name) =>
      selected.find((tag) => key(tag.name) === key(name)) ??
      options.find((tag) => key(tag.name) === key(name)) ?? { name },
  )
}

type TaggedExpense = {
  id: string
  amount: number
  isReimbursement: boolean
  tags: { id: string; name: string }[]
}

export type TagSpending = {
  /** null: expenses without any tag. */
  tagId: string | null
  name: string
  total: number
}

/**
 * Spending per tag. An expense with two tags counts under both, so the totals
 * overlap; reimbursements are not spending and are left out.
 */
export function getSpendingByTag(expenses: TaggedExpense[]): TagSpending[] {
  const totals = new Map<string | null, TagSpending>()
  for (const expense of expenses) {
    if (expense.isReimbursement) continue
    const tags = expense.tags.length ? expense.tags : [{ id: null, name: '' }]
    for (const tag of tags) {
      const existing = totals.get(tag.id)
      if (existing) existing.total += expense.amount
      else
        totals.set(tag.id, {
          tagId: tag.id,
          name: tag.name,
          total: expense.amount,
        })
    }
  }
  return Array.from(totals.values()).sort(
    (a, b) => b.total - a.total || a.name.localeCompare(b.name),
  )
}

export function getExpensesByTag<T extends TaggedExpense>(
  expenses: T[],
  tagId: string | null,
): T[] {
  return expenses.filter(
    (expense) =>
      !expense.isReimbursement &&
      (tagId === null
        ? expense.tags.length === 0
        : expense.tags.some((tag) => tag.id === tagId)),
  )
}

export function getExportTagNames(tags: { name: string }[] | undefined) {
  return (tags ?? []).map((tag) => tag.name).sort()
}
