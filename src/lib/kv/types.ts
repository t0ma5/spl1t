import type { PaymentMethod } from '@/lib/payment-methods'
export const SplitMode = {
  EVENLY: 'EVENLY',
  BY_SHARES: 'BY_SHARES',
  BY_PERCENTAGE: 'BY_PERCENTAGE',
  BY_AMOUNT: 'BY_AMOUNT',
} as const
export type SplitMode = (typeof SplitMode)[keyof typeof SplitMode]

export const RecurrenceRule = {
  NONE: 'NONE',
  DAILY: 'DAILY',
  WEEKLY: 'WEEKLY',
  MONTHLY: 'MONTHLY',
  YEARLY: 'YEARLY',
} as const
export type RecurrenceRule =
  (typeof RecurrenceRule)[keyof typeof RecurrenceRule]

export const ActivityType = {
  UPDATE_GROUP: 'UPDATE_GROUP',
  CREATE_EXPENSE: 'CREATE_EXPENSE',
  UPDATE_EXPENSE: 'UPDATE_EXPENSE',
  DELETE_EXPENSE: 'DELETE_EXPENSE',
} as const
export type ActivityType = (typeof ActivityType)[keyof typeof ActivityType]

export type Participant = {
  id: string
  name: string
  groupId: string
  /** Ways to pay this participant back. Missing on rows written before 0005. */
  paymentMethods?: PaymentMethod[]
}

export type Category = {
  id: number
  grouping: string
  name: string
}

export type ExpenseDocument = {
  id: string
  url: string
  width: number
  height: number
  expenseId?: string | null
}

export type RecurringExpenseLink = {
  id: string
  groupId: string
  currentFrameExpenseId: string
  nextExpenseCreatedAt: string | null
  nextExpenseDate: string
  /** Day of month (1–31) the series repeats on. Null for daily and weekly. */
  anchorDay: number | null
}

export type ExpensePaidFor = {
  expenseId: string
  participantId: string
  shares: number
}

export type ExpensePaidBy = {
  expenseId: string
  participantId: string
  /** Amount paid by this participant, in minor units */
  amount: number
}

/**
 * A tag on an expense. Stored tags always have an id; a name without one is
 * a new tag the save creates (or reuses, when the group has that name).
 */
export type ExpenseTag = {
  id?: string
  name: string
}

export type Expense = {
  id: string
  groupId: string
  expenseDate: string
  title: string
  categoryId: number
  amount: number
  originalAmount: number | null
  originalCurrency: string | null
  conversionRate: number | null
  paidBy: ExpensePaidBy[]
  /** @deprecated Legacy single-payer field; migrated on read when paidBy is empty */
  paidById?: string
  isReimbursement: boolean
  splitMode: SplitMode
  createdAt: string
  notes: string | null
  recurrenceRule: RecurrenceRule | null
  paidFor: ExpensePaidFor[]
  documents: ExpenseDocument[]
  recurringExpenseLink: RecurringExpenseLink | null
  /** Repeat every N units of `recurrenceRule`. Missing means 1. */
  recurrenceInterval?: number
  /** Last day (YYYY-MM-DD) an occurrence may fall on; null repeats forever. */
  recurrenceEndDate?: string | null
  /** First expense of the recurring series this one belongs to. */
  recurringSeriesId?: string | null
  /** Sorted by name when read. Missing on rows written before 0007. */
  tags?: ExpenseTag[]
}

/** Normalize legacy paidById into a paidBy array (migrate-on-read). */
export function getExpensePaidBy(expense: {
  id: string
  amount: number
  paidBy?: ExpensePaidBy[] | null
  paidById?: string | null
}): ExpensePaidBy[] {
  if (expense.paidBy && expense.paidBy.length > 0) {
    return expense.paidBy
  }
  if (expense.paidById) {
    return [
      {
        expenseId: expense.id,
        participantId: expense.paidById,
        amount: expense.amount,
      },
    ]
  }
  return []
}

export type Activity = {
  id: string
  groupId: string
  time: string
  activityType: ActivityType
  participantId: string | null
  expenseId: string | null
  data: string | null
}

export type GroupDocument = {
  id: string
  name: string
  information: string | null
  currency: string
  currencyCode: string | null
  /** SHA-256 hex of `${groupId}:${pin}`; null/absent = unlocked */
  pinHash?: string | null
  /** Default split mode for new expenses in this group */
  defaultSplitMode?: SplitMode | null
  /** When true, expense list groups by calendar month */
  fixedExpenseDateGroups?: boolean | null
  createdAt: string
  /** Optimistic-concurrency counter; incremented on every successful save */
  version?: number
  /** ISO timestamp of last mutating activity; falls back to createdAt when absent */
  lastActivityAt?: string | null
  /** ISO timestamp of last authenticated read; used with lastActivityAt for expiry */
  lastSeenAt?: string | null
  /** ISO timestamp when soft-deleted; null/absent = active */
  deletedAt?: string | null
  participants: Participant[]
  expenses: Expense[]
  activities: Activity[]
}

export type Group = {
  id: string
  name: string
  information: string | null
  currency: string
  currencyCode: string | null
  hasPin: boolean
  defaultSplitMode: SplitMode | null
  fixedExpenseDateGroups: boolean
  createdAt: Date
  lastActivityAt: Date | null
  deletedAt: Date | null
  participants: Participant[]
}

export type ExpenseListItem = {
  amount: number
  originalAmount: number | null
  originalCurrency: string | null
  category: Category | null
  createdAt: Date
  expenseDate: Date
  id: string
  isReimbursement: boolean
  paidBy: { id: string; name: string; amount: number }[]
  paidFor: { shares: number; participant: { id: string; name: string } }[]
  splitMode: SplitMode
  recurrenceRule: RecurrenceRule | null
  title: string
  tags: { id: string; name: string }[]
  _count: { documents: number }
}

export type GroupListItem = {
  id: string
  name: string
  information: string | null
  currency: string
  currencyCode: string | null
  createdAt: string
  _count: { participants: number }
}
