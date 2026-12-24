import { verifyGroupPin } from '@/lib/api'
import {
  beginPinAttempt,
  clearPinFailures,
  setUnlockCookie,
} from '@/lib/group-access'
import { baseProcedure } from '@/trpc/init'
import { TRPCError } from '@trpc/server'
import * as z from 'zod'

export const verifyGroupPinProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1).max(64),
      pin: z
        .string()
        .min(4)
        .max(8)
        .regex(/^[0-9]{4,8}$/),
    }),
  )
  .mutation(async ({ input: { groupId, pin } }) => {
    await beginPinAttempt(groupId)
    const { ok, pinHash } = await verifyGroupPin(groupId, pin)
    if (!ok) {
      throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Incorrect PIN' })
    }
    // A group without a PIN has no count to clear and needs no cookie.
    if (pinHash) {
      await clearPinFailures(groupId)
      // The hash as stored now: an old-format one was just replaced.
      await setUnlockCookie(groupId, pinHash)
    }
    return { ok: true as const }
  })
