'use client'

import type { RecurrenceRule } from '@/lib/kv/types'
import { formatDateOnly } from '@/lib/utils'
import { useLocale, useTranslations } from 'next-intl'

type RepeatingRule = Exclude<RecurrenceRule, 'NONE'>

/** "Monthly", or "Every 3 months" for a custom interval. */
export function useRecurrenceLabel() {
  const t = useTranslations()
  return (rule: RepeatingRule, interval: number) =>
    interval === 1
      ? t(`ExpenseForm.Expense.recurrenceRule.${rule.toLowerCase()}`)
      : t(`Recurrence.every.${rule}`, { count: interval })
}

/** When a series repeats next, until when, or that it has finished. */
export function RecurrenceSchedule({
  schedule,
}: {
  schedule: {
    nextExpenseDate: Date
    recurrenceEndDate: Date | null
    finished: boolean
  }
}) {
  const t = useTranslations('Recurring')
  const locale = useLocale()
  const format = (date: Date) =>
    formatDateOnly(date, locale, { dateStyle: 'medium' })
  const date = format(schedule.nextExpenseDate)

  if (!schedule.recurrenceEndDate) return <>{t('next', { date })}</>
  const end = format(schedule.recurrenceEndDate)
  return (
    <>
      {schedule.finished
        ? t('finished', { end })
        : t('nextUntil', { date, end })}
    </>
  )
}
