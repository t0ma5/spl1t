import { useCurrentGroup } from '@/app/groups/[groupId]/current-group-context'
import { StopRecurringPopup } from '@/app/groups/[groupId]/recurring/stop-recurring-popup'
import {
  RecurrenceSchedule,
  useRecurrenceLabel,
} from '@/components/recurrence-label'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useToast } from '@/components/ui/use-toast'
import { isDailyLimitAnswer } from '@/lib/daily-limits'
import { useActiveUser } from '@/lib/hooks'
import {
  formatCurrency,
  formatDateOnly,
  getCurrencyFromGroup,
} from '@/lib/utils'
import { Link, useRouter } from '@/router'
import { trpc } from '@/trpc/client'
import { ChevronLeft, ChevronRight, Pencil } from 'lucide-react'
import { useLocale, useTranslations } from 'use-intl'

/** One series: its current occurrence, Edit / Stop, and its history (#700). */
export function RecurringSeriesPageClient({ seriesId }: { seriesId: string }) {
  const t = useTranslations()
  const locale = useLocale()
  const recurrenceLabel = useRecurrenceLabel()
  const router = useRouter()
  const { groupId, group } = useCurrentGroup()
  const activeUserId = useActiveUser(groupId)
  const utils = trpc.useUtils()
  const { toast } = useToast()

  const { data, error } = trpc.groups.expenses.recurring.get.useQuery({
    groupId,
    seriesId,
  })
  const { mutateAsync: stopMutateAsync } =
    trpc.groups.expenses.recurring.stop.useMutation()

  const backLink = (
    <Button variant="link" className="mb-2 h-auto self-start px-0" asChild>
      <Link href={`/groups/${groupId}/recurring`}>
        <ChevronLeft className="mr-1 h-4 w-4" />
        {t('Recurring.back')}
      </Link>
    </Button>
  )

  if (error) {
    return (
      <Card className="mb-4">
        <CardHeader>
          {backLink}
          <CardDescription>{t('Recurring.notFound')}</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  if (!data || !group) {
    return (
      <Card className="mb-4">
        <CardHeader>
          {backLink}
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-64" />
        </CardHeader>
      </Card>
    )
  }

  const { current, occurrences } = data
  const currency = getCurrencyFromGroup(group)

  return (
    <Card className="mb-4">
      <CardHeader>
        {backLink}
        <CardTitle>{(current ?? occurrences[0]).title}</CardTitle>
        <CardDescription>
          {current ? (
            <>
              {formatCurrency(currency, current.amount, locale)}
              {' · '}
              {recurrenceLabel(
                current.recurrenceRule,
                current.recurrenceInterval,
              )}
              {' · '}
              {t.rich('Recurring.paidBy', {
                strong: (chunks) => <strong>{chunks}</strong>,
                paidBy: current.paidByNames,
              })}
              <br />
              <RecurrenceSchedule schedule={current} />
            </>
          ) : (
            t('Recurring.stopped')
          )}
        </CardDescription>
        {current && (
          <div className="flex flex-wrap gap-2 pt-2">
            <Button variant="secondary" asChild>
              <Link href={`/groups/${groupId}/expenses/${current.id}/edit`}>
                <Pencil className="mr-2 h-4 w-4" />
                {t('Recurring.edit')}
              </Link>
            </Button>
            <StopRecurringPopup
              onStop={async () => {
                try {
                  await stopMutateAsync({
                    groupId,
                    expenseId: current.id,
                    participantId: activeUserId ?? undefined,
                  })
                } catch (err) {
                  console.error(err)
                  // DailyLimitNotice has said why.
                  if (isDailyLimitAnswer(err)) return
                  toast({
                    title: t('Recurring.StopPopup.ErrorToast.title'),
                    description: t(
                      'Recurring.StopPopup.ErrorToast.description',
                    ),
                    variant: 'destructive',
                  })
                  await utils.groups.expenses.invalidate()
                  return
                }
                // The edit form takes its values once, from whatever is
                // cached when it mounts, so the stopped expense must not be
                // served stale.
                utils.groups.expenses.get.reset({
                  groupId,
                  expenseId: current.id,
                })
                await Promise.all([
                  utils.groups.expenses.invalidate(),
                  utils.groups.stats.invalidate(),
                  utils.groups.activities.invalidate(),
                ])
                router.push(`/groups/${groupId}/recurring`)
              }}
            />
          </div>
        )}
      </CardHeader>
      <CardContent className="p-0 pb-4 sm:pb-6">
        <h3 className="px-6 pb-2 font-semibold">{t('Recurring.history')}</h3>
        <div className="flex flex-col">
          {occurrences.map((occurrence) => (
            <Link
              key={occurrence.id}
              href={`/groups/${groupId}/expenses/${occurrence.id}/edit`}
              data-testid="recurring-occurrence"
              className="flex items-center justify-between gap-1 px-4 py-3 text-sm hover:bg-accent sm:mx-6 sm:rounded-lg sm:pl-4 sm:pr-2"
            >
              <div className="flex-1">
                {formatDateOnly(occurrence.expenseDate, locale, {
                  dateStyle: 'medium',
                })}
                {occurrence.id === current?.id && (
                  <span className="text-xs text-muted-foreground">
                    {' '}
                    ({t('Recurring.latest')})
                  </span>
                )}
              </div>
              <div className="whitespace-nowrap font-bold tabular-nums">
                {formatCurrency(currency, occurrence.amount, locale)}
              </div>
              <ChevronRight className="hidden h-4 w-4 text-primary sm:block" />
            </Link>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
