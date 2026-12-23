import { useToast } from '@/components/ui/use-toast'
import { flushOfflineQueue, isOfflineQueueSupported } from '@/lib/offline-queue'
import { trpc } from '@/trpc/client'
import { useCallback, useEffect, useRef } from 'react'
import { useLocale, useTranslations } from 'use-intl'

/**
 * Replays expenses queued offline (src/lib/offline-queue.ts): on mount, when
 * the browser comes back online, when the tab becomes visible, and when the
 * group gets unlocked. Also, while online, asks the service worker to keep
 * the app's files cached, so the group opens on the next offline visit.
 */
export function OfflineSync({
  groupId,
  locked,
}: {
  groupId: string
  locked?: boolean
}) {
  const utils = trpc.useUtils()
  const { toast } = useToast()
  const t = useTranslations('Offline')
  const locale = useLocale()

  const latest = useRef({ utils, toast, t })
  useEffect(() => {
    latest.current = { utils, toast, t }
  })

  const flush = useCallback(async () => {
    if (!isOfflineQueueSupported() || !navigator.onLine) return
    const { utils } = latest.current
    try {
      const { synced } = await flushOfflineQueue((item) =>
        utils.client.groups.expenses.create.mutate({
          groupId: item.groupId,
          expenseFormValues: item.expenseFormValues,
          participantId: item.participantId,
          expenseId: item.expenseId,
        }),
      )
      if (synced.length === 0) return
      const { toast, t } = latest.current
      utils.groups.expenses.invalidate()
      utils.groups.balances.invalidate()
      utils.groups.stats.invalidate()
      utils.groups.activities.invalidate()
      toast({ title: t('synced', { count: synced.length }) })
    } catch (error) {
      console.error('Offline queue flush failed', error)
    }
  }, [])

  useEffect(() => {
    flush()
    const onVisible = () => {
      if (document.visibilityState === 'visible') flush()
    }
    window.addEventListener('online', flush)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', flush)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [flush])

  // Unlocking the PIN lets queued "Unlock to sync" items through.
  useEffect(() => {
    if (locked === false) flush()
  }, [locked, flush])

  useEffect(() => {
    if (!navigator.onLine || !('serviceWorker' in navigator)) return
    navigator.serviceWorker.ready
      .then((registration) =>
        registration.active?.postMessage({ type: 'WARM_APP', locale }),
      )
      .catch(() => {})
  }, [groupId, locale])

  return null
}
