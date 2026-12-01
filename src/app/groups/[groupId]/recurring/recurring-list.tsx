'use client'

import { useCurrentGroup } from '@/app/groups/[groupId]/current-group-context'
import { Skeleton } from '@/components/ui/skeleton'
import { Locale } from '@/i18n/request'
import { getCurrency } from '@/lib/currency'
import {
  cn,
  formatCurrency,
  formatDateOnly,
  getCurrencyFromGroup,
} from '@/lib/utils'
import { trpc } from '@/trpc/client'
import { ChevronRight } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import Link from 'next/link'

/** Active recurring series of the group, soonest next date first (#700). */
export function RecurringList() {
  const t = useTranslations()
  const locale = useLocale() as Locale
  const { groupId, group } = useCurrentGroup()
  const { data } = trpc.groups.expenses.recurring.list.useQuery({ groupId })

  if (!data || !group) {
    return (
      <div className="flex flex-col gap-4 px-6">
        {Array.from({ length: 3 }).map((_, index) => (
          <Skeleton key={index} className="h-12 w-full" />
        ))}
      </div>
    )
  }

  if (data.series.length === 0) {
    return <p className="px-6 py-6 text-sm">{t('Recurring.noRecurring')}</p>
  }

  const currency = getCurrencyFromGroup(group)

  return (
    <div className="flex flex-col">
      {data.series.map((series) => (
        <Link
          key={series.id}
          href={`/groups/${groupId}/recurring/${series.seriesId}`}
          data-testid="recurring-series"
          className={cn(
            'flex items-stretch justify-between gap-1 px-4 py-4 text-sm hover:bg-accent sm:mx-6 sm:rounded-lg sm:pl-4 sm:pr-2',
            series.isReimbursement && 'italic',
          )}
        >
          <div className="min-w-0 flex-1">
            <div className="mb-1 truncate">{series.title}</div>
            <div className="text-xs text-muted-foreground">
              {t(
                `ExpenseForm.Expense.recurrenceRule.${series.recurrenceRule.toLowerCase()}`,
              )}
              {' · '}
              {t.rich('Recurring.paidBy', {
                strong: (chunks) => <strong>{chunks}</strong>,
                paidBy: series.paidByNames,
              })}
            </div>
          </div>
          <div className="flex flex-col items-end justify-between">
            <div
              className={cn(
                'whitespace-nowrap tabular-nums',
                series.isReimbursement ? 'italic' : 'font-bold',
              )}
            >
              {formatCurrency(currency, series.amount, locale)}
            </div>
            {series.originalAmount != null &&
              series.originalCurrency &&
              series.originalCurrency !== currency.code && (
                <div className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                  {formatCurrency(
                    getCurrency(series.originalCurrency, locale),
                    series.originalAmount,
                    locale,
                  )}
                </div>
              )}
            <div className="text-xs text-muted-foreground">
              {t('Recurring.next', {
                date: formatDateOnly(series.nextExpenseDate, locale, {
                  dateStyle: 'medium',
                }),
              })}
            </div>
          </div>
          <ChevronRight className="hidden h-4 w-4 self-center text-primary sm:block" />
        </Link>
      ))}
    </div>
  )
}
