'use client'
import { useCurrentGroup } from '@/app/groups/[groupId]/current-group-context'
import { CategoryBreakdown } from '@/app/groups/[groupId]/stats/category-breakdown'
import { MonthlySpending } from '@/app/groups/[groupId]/stats/monthly-spending'
import { ParticipantSpendingStats } from '@/app/groups/[groupId]/stats/participant-spending'
import { RecurringSpendingStats } from '@/app/groups/[groupId]/stats/recurring-spending'
import { SpendingOverTime } from '@/app/groups/[groupId]/stats/spending-over-time'
import {
  resolveStatsRange,
  StatsPeriod,
  StatsRange,
} from '@/app/groups/[groupId]/stats/stats-range'
import { StatsRangeSelector } from '@/app/groups/[groupId]/stats/stats-range-selector'
import { SummaryStats } from '@/app/groups/[groupId]/stats/summary-stats'
import { TagBreakdown } from '@/app/groups/[groupId]/stats/tag-breakdown'
import { Totals } from '@/app/groups/[groupId]/stats/totals'
import { useGroupStats } from '@/app/groups/[groupId]/stats/use-group-stats'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { useActiveUser } from '@/lib/hooks'
import { getStatsOverview } from '@/lib/stats-views'
import { getCurrencyFromGroup } from '@/lib/utils'
import { useTranslations } from 'next-intl'
import { useMemo, useState } from 'react'

export function TotalsPageClient() {
  const t = useTranslations('Stats')
  const { groupId, group } = useCurrentGroup()
  const activeUser = useActiveUser(groupId)
  const participantId =
    activeUser && activeUser !== 'None' ? activeUser : undefined

  const [period, setPeriod] = useState<StatsPeriod>('all')
  const [customRange, setCustomRange] = useState<StatsRange>({})
  const { from, to } = resolveStatsRange(period, customRange)

  const { data: stats } = useGroupStats(groupId)
  const data = useMemo(
    () => stats && getStatsOverview(stats, { participantId, from, to }),
    [stats, participantId, from, to],
  )

  const currency = group ? getCurrencyFromGroup(group) : undefined

  return (
    <>
      <StatsRangeSelector
        period={period}
        customRange={customRange}
        onPeriodChange={setPeriod}
        onCustomRangeChange={setCustomRange}
      />
      <SummaryStats summary={data?.summary} currency={currency} />
      <Card className="mb-4">
        <CardHeader>
          <CardTitle>{t('Totals.title')}</CardTitle>
          <CardDescription>{t('Totals.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col space-y-4">
          <Totals
            totalGroupSpendings={data?.totalGroupSpendings}
            totalParticipantSpendings={data?.totalParticipantSpendings}
            totalParticipantShare={data?.totalParticipantShare}
            currency={currency}
          />
        </CardContent>
      </Card>
      <SpendingOverTime
        groupId={groupId}
        months={data?.months}
        currency={currency}
        from={from}
        to={to}
      />
      <ParticipantSpendingStats
        participants={data?.participants}
        currency={currency}
      />
      <CategoryBreakdown
        groupId={groupId}
        categories={data?.categories}
        currency={currency}
        from={from}
        to={to}
      />
      {/* Only once the group uses tags: an "Untagged" bar alone says nothing. */}
      {data?.tags.some((tag) => tag.tagId !== null) && (
        <TagBreakdown
          groupId={groupId}
          tags={data.tags}
          currency={currency}
          from={from}
          to={to}
        />
      )}
      <RecurringSpendingStats recurring={data?.recurring} currency={currency} />
      <MonthlySpending />
    </>
  )
}
