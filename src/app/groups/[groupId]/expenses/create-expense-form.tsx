import { useDailyResetTime } from '@/components/daily-limit-notice'
import { useToast } from '@/components/ui/use-toast'
import { isDailyLimitAnswer, isSaveLimitAnswer } from '@/lib/daily-limits'
import { RuntimeFeatureFlags } from '@/lib/featureFlags'
import {
  enqueueExpense,
  isDuplicateExpenseError,
  isNetworkError,
  isOfflineQueueSupported,
} from '@/lib/offline-queue'
import { randomId } from '@/lib/randomId'
import { useRouter, useSearchParams } from '@/router'
import { trpc } from '@/trpc/client'
import { useRef, useState } from 'react'
import { useTranslations } from 'use-intl'
import { ExpenseForm } from './expense-form'

export function CreateExpenseForm({
  groupId,
  runtimeFeatureFlags,
}: {
  groupId: string
  runtimeFeatureFlags: RuntimeFeatureFlags
}) {
  const searchParams = useSearchParams()
  const fromExpenseId = searchParams.get('fromExpense')

  const { data: groupData } = trpc.groups.get.useQuery({ groupId })
  const group = groupData?.group

  const { data: categoriesData } = trpc.categories.list.useQuery()
  const categories = categoriesData?.categories

  const { data: fromExpenseData, isLoading: fromExpenseLoading } =
    trpc.groups.expenses.get.useQuery(
      { groupId, expenseId: fromExpenseId ?? '' },
      { enabled: Boolean(fromExpenseId) },
    )

  const { mutateAsync: createExpenseMutateAsync } =
    trpc.groups.expenses.create.useMutation()
  const { mutateAsync: updateExpenseMutateAsync } =
    trpc.groups.expenses.update.useMutation()
  // Set once a save under the current id has failed: the server may still have
  // stored it, with only the response lost.
  const mayBeSaved = useRef(false)

  // Minted here rather than on save: the id seeds which participant takes the
  // leftover minor unit, so the preview matches the saved split. Per mount, so
  // a fresh visit gets a fresh id.
  const [expenseId, setExpenseId] = useState(() => randomId())

  const utils = trpc.useUtils()
  const router = useRouter()
  const { toast } = useToast()
  const t = useTranslations('ExpenseForm')
  const tOffline = useTranslations('Offline')
  const tLimit = useTranslations('DailyLimit')
  const resetTime = useDailyResetTime()

  if (!group || !categories) return null
  if (fromExpenseId && fromExpenseLoading) return null

  return (
    <ExpenseForm
      key={fromExpenseId ?? 'new'}
      group={group}
      categories={categories}
      duplicateFrom={fromExpenseData?.expense ?? undefined}
      expenseId={expenseId}
      onSubmit={async (expenseFormValues, participantId) => {
        // Offline: keep the expense in IndexedDB under this id; OfflineSync
        // sends it later, and a duplicate id there means it already landed.
        const queueOffline = async (message: string) => {
          try {
            await enqueueExpense({
              groupId,
              expenseId,
              expenseFormValues,
              participantId,
            })
          } catch {
            return false
          }
          // The list shows it as waiting; no request is needed to go there.
          toast({ title: message })
          router.push(`/groups/${groupId}/expenses`)
          return true
        }

        if (
          isOfflineQueueSupported() &&
          !navigator.onLine &&
          (await queueOffline(tOffline('savedOffline')))
        )
          return

        const input = { groupId, expenseFormValues, participantId, expenseId }
        try {
          try {
            await createExpenseMutateAsync(input)
          } catch (error) {
            if (!mayBeSaved.current || !isDuplicateExpenseError(error))
              throw error
            // The earlier try did reach the server. Store what the form holds
            // now, which may have been edited since.
            await updateExpenseMutateAsync(input)
          }
        } catch (error) {
          if (
            isOfflineQueueSupported() &&
            isNetworkError(error) &&
            (await queueOffline(tOffline('savedOffline')))
          )
            return
          // A daily limit is reached. The expense waits here like one made
          // offline, and is sent once saving works again.
          if (isDailyLimitAnswer(error)) {
            const time = resetTime()
            const own = isSaveLimitAnswer(error)
            if (
              isOfflineQueueSupported() &&
              (await queueOffline(
                tLimit(own ? 'savesQueued' : 'queued', { time }),
              ))
            )
              return
            toast({
              title: tLimit('title'),
              description: tLimit(own ? 'saves' : 'notSaved', { time }),
              variant: 'destructive',
            })
            return
          }
          // Keep the id, so that a retry cannot store the expense twice. The
          // server refuses a taken id; one that is not ours needs a new one.
          if (!mayBeSaved.current && isDuplicateExpenseError(error))
            setExpenseId(randomId())
          else mayBeSaved.current = true
          // Not rethrown: the form stays as typed so the user can retry.
          toast({ title: t('saveFailed'), variant: 'destructive' })
          return
        }
        utils.groups.expenses.invalidate()
        utils.groups.stats.invalidate()
        utils.groups.balances.invalidate()
        utils.groups.activities.invalidate()
        utils.groups.tags.invalidate()
        router.push(`/groups/${group.id}`)
      }}
      runtimeFeatureFlags={runtimeFeatureFlags}
    />
  )
}
