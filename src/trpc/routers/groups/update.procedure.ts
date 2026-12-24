import {
  GroupChangedError,
  ParticipantsHaveExpensesError,
  updateGroup,
} from '@/lib/api'
import { groupRows } from '@/lib/daily-limits'
import {
  assertGroupEditLimit,
  assertGroupUnlocked,
  beginPinAttempt,
  countPeople,
  forgetPinAttempts,
  setUnlockCookie,
} from '@/lib/group-access'
import { readGroupMeta } from '@/lib/group-meta'
import { pinMatchesHash } from '@/lib/group-pin'
import { groupFormSchema } from '@/lib/schemas'
import { pinSecret } from '@/server/request-context'
import { baseProcedure } from '@/trpc/init'
import { TRPCError } from '@trpc/server'
import * as z from 'zod'

export const updateGroupProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1).max(64),
      groupFormValues: groupFormSchema,
      participantId: z.string().max(64).optional(),
      // Optional: a page loaded before this existed does not send it.
      settingsKey: z.string().max(64).optional(),
    }),
  )
  .mutation(
    async ({
      input: { groupId, groupFormValues, participantId, settingsKey },
    }) => {
      await assertGroupUnlocked(groupId)
      await assertGroupEditLimit(
        groupRows(
          (await countPeople(groupId)) + groupFormValues.participants.length,
        ),
      )
      const changesPin = Boolean(
        groupFormValues.clearPin || groupFormValues.newPin,
      )
      if (changesPin) {
        const meta = await readGroupMeta(groupId)
        if (meta?.pinHash) {
          if (!groupFormValues.currentPin) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Current PIN required',
            })
          }
          await beginPinAttempt(groupId, true)
          const matches = await pinMatchesHash(
            groupFormValues.currentPin,
            groupId,
            meta.pinHash,
            pinSecret(),
          )
          if (!matches) {
            throw new TRPCError({
              code: 'UNAUTHORIZED',
              message: 'Incorrect PIN',
            })
          }
        }
      }
      try {
        await updateGroup(groupId, groupFormValues, participantId, settingsKey)
      } catch (error) {
        // The form hides remove for participants on expenses, but only for the
        // expenses it knew of when it loaded. CONFLICT lets it reload and say so.
        if (
          error instanceof ParticipantsHaveExpensesError ||
          error instanceof GroupChangedError
        ) {
          throw new TRPCError({ code: 'CONFLICT', message: error.message })
        }
        throw error
      }
      if (groupFormValues.newPin) {
        await forgetPinAttempts(groupId)
        // The cookie is bound to the hash just stored.
        const pinHash = (await readGroupMeta(groupId))?.pinHash
        if (pinHash) await setUnlockCookie(groupId, pinHash)
      } else if (groupFormValues.clearPin) {
        await forgetPinAttempts(groupId)
      }
    },
  )
