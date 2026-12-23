import { saveRecentGroup } from '@/app/groups/recent-groups-helpers'
import { GroupForm } from '@/components/group-form'
import { useRouter } from '@/router'
import { trpc } from '@/trpc/client'

export const CreateGroup = () => {
  const { mutateAsync } = trpc.groups.create.useMutation()
  const utils = trpc.useUtils()
  const router = useRouter()

  return (
    <GroupForm
      onSubmit={async (groupFormValues) => {
        const { groupId } = await mutateAsync({ groupFormValues })
        // Saved here rather than only once the group page has loaded it, so the
        // group is not lost if the user leaves before that.
        saveRecentGroup({ id: groupId, name: groupFormValues.name })
        await utils.groups.invalidate()
        router.push(`/groups/${groupId}`)
      }}
    />
  )
}
