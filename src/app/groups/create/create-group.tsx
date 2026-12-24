import { saveRecentGroup } from '@/app/groups/recent-groups-helpers'
import { GroupForm } from '@/components/group-form'
import { useToast } from '@/components/ui/use-toast'
import { HOURLY_LIMIT, isDailyLimitAnswer } from '@/lib/daily-limits'
import { useRouter } from '@/router'
import { trpc } from '@/trpc/client'
import { useTranslations } from 'use-intl'

export const CreateGroup = () => {
  const { mutateAsync } = trpc.groups.create.useMutation()
  const utils = trpc.useUtils()
  const router = useRouter()
  const { toast } = useToast()
  const t = useTranslations('GroupForm.Settings')

  return (
    <GroupForm
      onSubmit={async (groupFormValues) => {
        let groupId: string
        try {
          groupId = (await mutateAsync({ groupFormValues })).groupId
        } catch (error) {
          // Chosen for this group; the next one opened must not take it.
          try {
            localStorage.removeItem('newGroup-activeUser')
          } catch {
            // Storage unavailable, so nothing was stored either.
          }
          // DailyLimitNotice has said why.
          if (
            isDailyLimitAnswer(error) ||
            (error instanceof Error && error.message === HOURLY_LIMIT)
          )
            return
          toast({ title: t('createFailed'), variant: 'destructive' })
          return
        }
        // Saved here rather than only once the group page has loaded it, so the
        // group is not lost if the user leaves before that.
        saveRecentGroup({ id: groupId, name: groupFormValues.name })
        await utils.groups.invalidate()
        router.push(`/groups/${groupId}`)
      }}
    />
  )
}
