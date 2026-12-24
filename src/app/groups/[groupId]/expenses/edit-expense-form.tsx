import { useToast } from '@/components/ui/use-toast'
import { isDailyLimitAnswer } from '@/lib/daily-limits'
import { EXPENSE_CHANGED } from '@/lib/expense-key'
import { RuntimeFeatureFlags } from '@/lib/featureFlags'
import { useRouter } from '@/router'
import { trpc } from '@/trpc/client'
import type { AppRouterOutput } from '@/trpc/routers/_app'
import { useEffect, useState } from 'react'
import { useTranslations } from 'use-intl'
import { ExpenseForm } from './expense-form'

type LoadedExpense = AppRouterOutput['groups']['expenses']['get']['expense']

export function EditExpenseForm({
  groupId,
  expenseId,
  runtimeFeatureFlags,
}: {
  groupId: string
  expenseId: string
  runtimeFeatureFlags: RuntimeFeatureFlags
}) {
  const { data: groupData } = trpc.groups.get.useQuery({ groupId })
  const group = groupData?.group

  const { data: categoriesData } = trpc.categories.list.useQuery()
  const categories = categoriesData?.categories

  const {
    data: expenseData,
    dataUpdatedAt,
    isError,
    isPaused,
  } = trpc.groups.expenses.get.useQuery(
    { groupId, expenseId },
    { refetchOnMount: 'always' },
  )
  const [mountedAt] = useState(() => Date.now())
  // The expense the form was opened with. A later answer must not replace it:
  // the form would keep its old values and pass them off as current.
  const [expense, setExpense] = useState<LoadedExpense | null>(null)
  // Without a connection or an answer an older copy has to do; the API refuses
  // to save it over a newer expense.
  const current = dataUpdatedAt >= mountedAt || isError || isPaused
  useEffect(() => {
    if (!expense && current && expenseData) setExpense(expenseData.expense)
  }, [expense, current, expenseData])

  const { mutateAsync: updateExpenseMutateAsync } =
    trpc.groups.expenses.update.useMutation()
  const { mutateAsync: deleteExpenseMutateAsync } =
    trpc.groups.expenses.delete.useMutation()

  const utils = trpc.useUtils()
  const router = useRouter()
  const { toast } = useToast()
  const t = useTranslations('ExpenseForm')

  const invalidateAfterChange = () => {
    utils.groups.expenses.invalidate()
    utils.groups.stats.invalidate()
    utils.groups.balances.invalidate()
    utils.groups.activities.invalidate()
    utils.groups.tags.invalidate()
  }

  // Someone else saved it first: show theirs, and say so.
  const reopen = async () => {
    try {
      const fresh = await utils.groups.expenses.get.fetch(
        { groupId, expenseId },
        { staleTime: 0 },
      )
      setExpense(fresh.expense)
      toast({ description: t('changed'), variant: 'destructive' })
    } catch {
      // The form stays; saving again is refused again.
      toast({ title: t('saveFailed'), variant: 'destructive' })
    }
  }

  if (!group || !categories || !expense) return null

  return (
    <ExpenseForm
      key={expense.key}
      group={group}
      expense={expense}
      categories={categories}
      onSubmit={async (expenseFormValues, participantId) => {
        try {
          await updateExpenseMutateAsync({
            expenseId,
            groupId,
            expenseFormValues,
            participantId,
            loadedKey: expense.key,
          })
        } catch (error) {
          if (error instanceof Error && error.message === EXPENSE_CHANGED) {
            await reopen()
            return
          }
          // DailyLimitNotice has said why.
          if (!isDailyLimitAnswer(error))
            toast({ title: t('saveFailed'), variant: 'destructive' })
          return
        }
        invalidateAfterChange()
        router.push(`/groups/${group.id}`)
      }}
      onDelete={async (participantId) => {
        try {
          await deleteExpenseMutateAsync({
            expenseId,
            groupId,
            participantId,
          })
        } catch (error) {
          if (!isDailyLimitAnswer(error))
            toast({ title: t('deleteFailed'), variant: 'destructive' })
          return
        }
        invalidateAfterChange()
        router.push(`/groups/${group.id}`)
      }}
      runtimeFeatureFlags={runtimeFeatureFlags}
    />
  )
}
