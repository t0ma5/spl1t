import { useToast } from '@/components/ui/use-toast'
import {
  HOURLY_LIMIT,
  isDailyLimitAnswer,
  isGroupEditLimitAnswer,
  isSaveLimitAnswer,
  nextDailyReset,
} from '@/lib/daily-limits'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect } from 'react'
import { useLocale, useTranslations } from 'use-intl'

/** The time of day, here, at which the daily limits start again. */
export function useDailyResetTime() {
  const locale = useLocale()
  return useCallback(
    () =>
      new Intl.DateTimeFormat(locale, {
        hour: 'numeric',
        minute: '2-digit',
      }).format(nextDailyReset()),
    [locale],
  )
}

/** These show the limit themselves. */
const OWN_MESSAGE = new Set([
  'groups.expenses.create',
  'groups.verifyPin',
  'groups.import.start',
  'groups.import.chunk',
  'groups.import.finish',
])

/**
 * Says why nothing was saved when a limit is reached. In one place for every
 * form and button: some have no error text of their own, and "try again"
 * would be wrong advice. Only one toast shows at a time, so a form with its
 * own must not show it when `isDailyLimitAnswer`.
 */
export function DailyLimitNotice() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const t = useTranslations('DailyLimit')
  const resetTime = useDailyResetTime()

  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'error') return
        const { error } = event.action
        const hourly = error instanceof Error && error.message === HOURLY_LIMIT
        if (!hourly && !isDailyLimitAnswer(error)) return
        const path = event.mutation.options.mutationKey?.[0]
        if (Array.isArray(path) && OWN_MESSAGE.has(path.join('.'))) return
        if (hourly) {
          toast({ description: t('hourly'), variant: 'destructive' })
          return
        }
        const reason = isSaveLimitAnswer(error)
          ? 'saves'
          : isGroupEditLimitAnswer(error)
            ? 'groupEdits'
            : 'notSaved'
        toast({
          title: t('title'),
          description: t(reason, { time: resetTime() }),
          variant: 'destructive',
        })
      }),
    [queryClient, toast, t, resetTime],
  )
  return null
}
