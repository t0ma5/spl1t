import { fingerprint } from '@/lib/fingerprint'
import { getExpensePaidBy, type Expense } from '@/lib/kv/types'

/** What the API answers when the expense changed since the form was opened. */
export const EXPENSE_CHANGED = 'expenseChanged'

/**
 * A fingerprint of everything the expense form saves. The API sends it with
 * the expense, the form sends it back, and when the stored expense has another
 * one by then, saving would undo someone else's edit.
 */
export function expenseKey(expense: Expense): Promise<string> {
  const byId = <T extends unknown[]>(rows: T[]) =>
    rows.sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1))
  return fingerprint([
    expense.title,
    expense.expenseDate,
    expense.categoryId,
    expense.amount,
    expense.originalAmount ?? null,
    expense.originalCurrency ?? null,
    expense.conversionRate ?? null,
    expense.isReimbursement,
    expense.splitMode,
    expense.notes || '',
    expense.recurrenceRule ?? 'NONE',
    expense.recurrenceInterval ?? 1,
    expense.recurrenceEndDate ?? null,
    byId(
      getExpensePaidBy(expense).map((row) => [row.participantId, row.amount]),
    ),
    byId(expense.paidFor.map((row) => [row.participantId, row.shares])),
    byId(expense.documents.map((row) => [row.url])),
    byId((expense.tags ?? []).map((row) => [row.id, row.name])),
  ])
}
