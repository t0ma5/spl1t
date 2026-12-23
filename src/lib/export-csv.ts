import { escapeCsvCell } from '@/lib/csv-escape'
import { getCurrency } from '@/lib/currency'
import { getExpenseShares } from '@/lib/shares'
import {
  dateOnlyToLocalDate,
  formatAmountAsDecimal,
  getCurrencyFromGroup,
} from '@/lib/utils'
import { Parser } from '@json2csv/plainjs'

// The CSV export, built in the browser from the JSON export of the API
// (/api/groups/{id}/export/json), so the server does not spend CPU on it.

const splitModeLabel = {
  EVENLY: 'Evenly',
  BY_SHARES: 'Unevenly – By shares',
  BY_PERCENTAGE: 'Unevenly – By percentage',
  BY_AMOUNT: 'Unevenly – By amount',
}

/** The fields of the JSON export the CSV is made of. Dates arrive as text. */
export type CsvExportGroup = {
  name: string
  currency: string
  currencyCode: string | null
  participants: { id: string; name: string }[]
  expenses: {
    id: string
    expenseDate: string | Date
    title: string
    category: { name: string } | null
    amount: number
    originalAmount: number | null
    originalCurrency: string | null
    conversionRate: number | null
    paidBy: { participantId: string; amount: number }[]
    paidFor: { participantId: string; shares: number }[]
    isReimbursement: boolean
    splitMode: keyof typeof splitModeLabel
    tags: string[]
  }[]
}

function participantColumn(participantId: string) {
  return `participant:${participantId}`
}

function formatDate(dateOnly: Date): string {
  const date = dateOnlyToLocalDate(dateOnly)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** The file content, with the byte order mark spreadsheets expect. */
export function buildExpensesCsv(group: CsvExportGroup): string {
  const fields = [
    { label: 'Date', value: 'date' },
    { label: 'Description', value: 'title' },
    { label: 'Category', value: 'categoryName' },
    { label: 'Currency', value: 'currency' },
    { label: 'Cost', value: 'amount' },
    { label: 'Original cost', value: 'originalAmount' },
    { label: 'Original currency', value: 'originalCurrency' },
    { label: 'Conversion rate', value: 'conversionRate' },
    { label: 'Split mode', value: 'splitMode' },
    { label: 'Paid By', value: 'paidBy' },
    { label: 'Tags', value: 'tags' },
    // Keyed by id: a participant named "amount" or "date" (or two with the
    // same name in an old group) must not overwrite another column.
    ...group.participants.map((participant) => ({
      label: escapeCsvCell(participant.name),
      value: participantColumn(participant.id),
    })),
  ]

  const currency = getCurrencyFromGroup(group)

  const expenses = group.expenses.map((expense) => {
    const shares = getExpenseShares({
      id: expense.id,
      amount: expense.amount,
      splitMode: expense.splitMode,
      paidFor: expense.paidFor,
    })

    const payerNames = expense.paidBy
      .map((pb) => {
        const participant = group.participants.find(
          (p) => p.id === pb.participantId,
        )
        return participant?.name ?? ''
      })
      .filter(Boolean)
      .join(', ')

    const row: Record<string, string | number | null> = {
      date: formatDate(new Date(expense.expenseDate)),
      title: escapeCsvCell(expense.title),
      categoryName: escapeCsvCell(expense.category?.name || ''),
      currency: escapeCsvCell(group.currencyCode ?? group.currency),
      amount: formatAmountAsDecimal(
        expense.isReimbursement ? 0 : expense.amount,
        currency,
      ),
      originalAmount: expense.originalAmount
        ? formatAmountAsDecimal(
            expense.originalAmount,
            getCurrency(expense.originalCurrency),
          )
        : null,
      originalCurrency: expense.originalCurrency
        ? escapeCsvCell(expense.originalCurrency)
        : null,
      conversionRate:
        expense.conversionRate !== null && expense.conversionRate !== undefined
          ? String(expense.conversionRate)
          : null,
      splitMode: splitModeLabel[expense.splitMode],
      paidBy: escapeCsvCell(payerNames),
      // Already sorted by name in the export.
      tags: escapeCsvCell(expense.tags.join(', ')),
    }

    for (const participant of group.participants) {
      const shareMinor = shares.get(participant.id) ?? 0
      const paidAmount =
        expense.paidBy.find((pb) => pb.participantId === participant.id)
          ?.amount ?? 0
      row[participantColumn(participant.id)] = +formatAmountAsDecimal(
        paidAmount - shareMinor,
        currency,
      )
    }

    return row
  })

  const csv = new Parser({ fields }).parse(expenses)
  return `\uFEFF${csv}`
}

export function expensesCsvFilename(groupName: string, now = new Date()) {
  const date = now.toISOString().split('T')[0]
  return `Spliit Export - ${groupName} - ${date}.csv`
}
