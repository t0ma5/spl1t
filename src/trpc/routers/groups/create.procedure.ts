import { createGroup } from '@/lib/api'
import { groupRows, GROUPS_PER_HOUR } from '@/lib/daily-limits'
import { assertRateLimit, assertRowsLeft } from '@/lib/group-access'
import { groupFormSchema } from '@/lib/schemas'
import { baseProcedure } from '@/trpc/init'
import * as z from 'zod'

export const createGroupProcedure = baseProcedure
  .input(
    z.object({
      groupFormValues: groupFormSchema,
    }),
  )
  .mutation(async ({ input: { groupFormValues } }) => {
    await assertRateLimit('create-group', GROUPS_PER_HOUR)
    await assertRowsLeft(groupRows(groupFormValues.participants.length))
    const group = await createGroup(groupFormValues)
    return { groupId: group.id }
  })
