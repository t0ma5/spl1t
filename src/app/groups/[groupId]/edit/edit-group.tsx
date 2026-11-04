'use client'

import { GroupForm } from '@/components/group-form'
import { useToast } from '@/components/ui/use-toast'
import { trpc } from '@/trpc/client'
import { isTRPCClientError } from '@trpc/client'
import { useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { useCurrentGroup } from '../current-group-context'

export const EditGroup = () => {
  const { groupId } = useCurrentGroup()
  const { data, isLoading } = trpc.groups.getDetails.useQuery({ groupId })
  const { mutateAsync } = trpc.groups.update.useMutation()
  const softDelete = trpc.groups.softDelete.useMutation()
  const utils = trpc.useUtils()
  const router = useRouter()
  const { toast } = useToast()
  const t = useTranslations('GroupForm.Settings')
  const tParticipants = useTranslations('GroupForm.Participants')
  // Bumped to remount the form on the refreshed group after a refused save.
  const [formKey, setFormKey] = useState(0)

  // Never render the form without the group: GroupForm falls back to
  // new-group defaults, and saving those would overwrite the group.
  if (isLoading || !data?.group) return <></>

  return (
    <GroupForm
      group={data?.group}
      key={formKey}
      onSubmit={async (groupFormValues, participantId) => {
        try {
          await mutateAsync({ groupId, participantId, groupFormValues })
        } catch (error) {
          if (!isTRPCClientError(error) || error.data?.code !== 'CONFLICT')
            throw error
          // Someone added an expense for a participant removed here since the
          // page loaded. Reload the group so they come back, now protected.
          const keptIds = new Set(groupFormValues.participants.map((p) => p.id))
          const fresh = await utils.groups.getDetails.fetch(
            { groupId },
            { staleTime: 0 },
          )
          const protectedIds = new Set(fresh.participantsWithExpenses)
          const names = data.group.participants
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
          setFormKey((key) => key + 1)
          return
        }
        await utils.groups.invalidate()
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
