import { GroupForm } from '@/components/group-form'
import { useToast } from '@/components/ui/use-toast'
import { isDailyLimitAnswer } from '@/lib/daily-limits'
import { GROUP_CHANGED, groupSettingsKey } from '@/lib/group-settings-key'
import { useRouter } from '@/router'
import { trpc } from '@/trpc/client'
import type { AppRouterOutput } from '@/trpc/routers/_app'
import { isTRPCClientError } from '@trpc/client'
import { useEffect, useState } from 'react'
import { useTranslations } from 'use-intl'
import { useCurrentGroup } from '../current-group-context'

type Group = AppRouterOutput['groups']['getDetails']['group']

export const EditGroup = () => {
  const { groupId } = useCurrentGroup()
  // The saved copy of this query can be days old, so ask again every time.
  const { data, dataUpdatedAt, isError, isPaused } =
    trpc.groups.getDetails.useQuery({ groupId }, { refetchOnMount: 'always' })
  const { mutateAsync } = trpc.groups.update.useMutation()
  const softDelete = trpc.groups.softDelete.useMutation()
  const utils = trpc.useUtils()
  const router = useRouter()
  const { toast } = useToast()
  const t = useTranslations('GroupForm.Settings')
  const tParticipants = useTranslations('GroupForm.Participants')
  const [mountedAt] = useState(() => Date.now())
  // The group the form was opened with. Later answers must not replace it:
  // the form would keep its old values and pass them off as current.
  const [base, setBase] = useState<Group | null>(null)
  // Bumped to remount the form on the refreshed group after a save.
  const [formKey, setFormKey] = useState(0)

  // Without a connection or an answer the older copy has to do. The API
  // refuses to save it over a newer group.
  const current = dataUpdatedAt >= mountedAt || isError || isPaused
  useEffect(() => {
    if (!base && current && data?.group) setBase(data.group)
  }, [base, current, data])

  const reopen = async () => {
    const fresh = await utils.groups.getDetails.fetch(
      { groupId },
      { staleTime: 0 },
    )
    setBase(fresh.group)
    setFormKey((key) => key + 1)
    return fresh
  }

  // Never render the form without the group: GroupForm falls back to
  // new-group defaults, and saving those would overwrite the group.
  if (!base) return <></>

  return (
    <GroupForm
      group={base}
      key={formKey}
      onSubmit={async (groupFormValues, participantId) => {
        try {
          await mutateAsync({
            groupId,
            participantId,
            groupFormValues,
            settingsKey: await groupSettingsKey(base),
          })
        } catch (error) {
          if (!isTRPCClientError(error) || error.data?.code !== 'CONFLICT') {
            // DailyLimitNotice has said why.
            if (isDailyLimitAnswer(error)) return
            const wrongPin =
              isTRPCClientError(error) &&
              (error.message === 'Incorrect PIN' ||
                error.message === 'Current PIN required')
            toast({
              title: t(wrongPin ? 'wrongPin' : 'saveFailed'),
              variant: 'destructive',
            })
            return
          }
          if (error.message === GROUP_CHANGED) {
            await reopen()
            toast({ description: t('changed'), variant: 'destructive' })
            return
          }
          // Someone added an expense for a participant removed here since the
          // page loaded. Reload the group so they come back, now protected.
          const keptIds = new Set(groupFormValues.participants.map((p) => p.id))
          const fresh = await reopen()
          const protectedIds = new Set(fresh.participantsWithExpenses)
          const names = base.participants
            .filter((p) => !keptIds.has(p.id) && protectedIds.has(p.id))
            .map((p) => p.name)
          toast({
            description:
              names.length > 0
                ? tParticipants('removedParticipantHasExpenses', {
                    names: names.join(', '),
                    count: names.length,
                  })
                : tParticipants('removedParticipantsHaveExpenses'),
            variant: 'destructive',
          })
          return
        }
        await utils.groups.invalidate()
        // New people have their ids now; a second save must send them. Should
        // this fail, the API refuses that save and the form reloads then.
        await reopen().catch(() => {})
      }}
      onDelete={async () => {
        if (!confirm(t('deleteConfirm'))) return
        await softDelete.mutateAsync({ groupId })
        toast({ title: t('deleted') })
        await utils.groups.invalidate()
        router.push('/groups')
      }}
      protectedParticipantIds={data?.participantsWithExpenses}
    />
  )
}
