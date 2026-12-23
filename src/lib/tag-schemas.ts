import * as z from 'zod'
import { EXPENSE_TAGS_MAX, TAG_NAME_MAX, uniqueExpenseTags } from './tags'

// What a tag sent to the API must look like (see tags.ts for the rest).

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

export const expenseTagsSchema = z
  .array(expenseTagSchema)
  .max(EXPENSE_TAGS_MAX, 'tooManyTags')
  .transform(uniqueExpenseTags)
