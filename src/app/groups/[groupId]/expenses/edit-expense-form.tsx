import { useToast } from '@/components/ui/use-toast'
import { isDailyLimitAnswer } from '@/lib/daily-limits'
import { RuntimeFeatureFlags } from '@/lib/featureFlags'
import { useRouter } from '@/router'
import { trpc } from '@/trpc/client'
import { useTranslations } from 'use-intl'
import { ExpenseForm } from './expense-form'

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

  const { data: expenseData } = trpc.groups.expenses.get.useQuery({
    groupId,
    expenseId,
  })
  const expense = expenseData?.expense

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

  if (!group || !categories || !expense) return null

  return (
    <ExpenseForm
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
          })
        } catch (error) {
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
