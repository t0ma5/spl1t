import { getGroupForExport } from '@/lib/api'
import { escapeCsvCell } from '@/lib/csv-escape'
import { getCurrency } from '@/lib/currency'
import { assertExportAccess } from '@/lib/group-access'
import { getExpenseShares } from '@/lib/shares'
import {
  dateOnlyToLocalDate,
  formatAmountAsDecimal,
  getCurrencyFromGroup,
} from '@/lib/utils'
import { Parser } from '@json2csv/plainjs'
import contentDisposition from 'content-disposition'
import { NextResponse } from 'next/server'

const splitModeLabel = {
  EVENLY: 'Evenly',
  BY_SHARES: 'Unevenly – By shares',
  BY_PERCENTAGE: 'Unevenly – By percentage',
  BY_AMOUNT: 'Unevenly – By amount',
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

export async function GET(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> },
) {
  const { groupId } = await params
  if (!(await assertExportAccess(req, groupId))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const group = await getGroupForExport(groupId)

  if (!group) {
    return NextResponse.json({ error: 'Invalid group ID' }, { status: 404 })
  }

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
      date: formatDate(expense.expenseDate),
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

  const json2csvParser = new Parser({ fields })
  const csv = json2csvParser.parse(expenses)

  const date = new Date().toISOString().split('T')[0]
  const filename = `Spliit Export - ${group.name} - ${date}.csv`

  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': contentDisposition(filename),
    },
  })
}
