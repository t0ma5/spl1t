import { useToast } from '@/components/ui/use-toast'
import { isDatabaseLimitAnswer, nextDailyReset } from '@/lib/daily-limits'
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
const OWN_MESSAGE = new Set(['groups.expenses.create', 'groups.verifyPin'])

/**
 * Says why nothing can be saved when the database has used up its day. In
 * one place for every form and button: some have no error text of their own,
 * and "try again" would be wrong advice.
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
        if (!isDatabaseLimitAnswer(event.action.error)) return
        const path = event.mutation.options.mutationKey?.[0]
        if (Array.isArray(path) && OWN_MESSAGE.has(path.join('.'))) return
        toast({
          title: t('title'),
          description: t('notSaved', { time: resetTime() }),
          variant: 'destructive',
        })
      }),
    [queryClient, toast, t, resetTime],
  )
  return null
}
