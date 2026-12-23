import {
  GROUP_EDIT_LIMIT,
  GROUP_EDITS_PER_DAY,
  HOURLY_LIMIT,
  SAVE_LIMIT,
  SAVES_PER_DAY,
} from '@/lib/daily-limits'
import { getRepository } from '@/lib/db'
import {
  issueUnlockToken,
  pinCookieName,
  UNLOCK_MAX_AGE_SECONDS,
  verifyUnlockToken,
} from '@/lib/group-access-token'
import { PENDING_CREATE_DELETED_AT } from '@/lib/group-lifecycle'
import { readGroupMeta } from '@/lib/group-meta'
import {
  currentRequest,
  readCookie,
  requireRequest,
  serializeCookie,
} from '@/server/request-context'
import { TRPCError } from '@trpc/server'

const PIN_WINDOW_MS = 15 * 60 * 1000
const PIN_MAX_FAILURES = 8
const PIN_LOCK_MS = 15 * 60 * 1000

/**
 * Whether the current request carries a valid unlock cookie for the group.
 * Pass `pinHash` when it is already loaded. Outside a request nothing is
 * unlocked.
 */
export async function isGroupUnlocked(
  groupId: string,
  pinHash?: string | null,
): Promise<boolean> {
  const request = currentRequest()
  if (!request) return false
  const token = readCookie(request.cookieHeader, pinCookieName(groupId))
  if (!token) return false
  const hash =
    pinHash === undefined ? (await readGroupMeta(groupId))?.pinHash : pinHash
  if (!hash) return false
  return verifyUnlockToken(groupId, token, hash, request.config.pinSecret)
}

export async function assertGroupUnlocked(groupId: string) {
  const group = await readGroupMeta(groupId)
  // A group still being imported does not exist for anyone yet.
  if (!group || group.deletedAt === PENDING_CREATE_DELETED_AT) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Group not found' })
  }
  if (!group.pinHash) return
  if (await isGroupUnlocked(groupId, group.pinHash)) return
  throw new TRPCError({
    code: 'UNAUTHORIZED',
    message: 'PIN required',
  })
}

/** Unlock the group for this browser. `pinHash` is the hash now stored. */
export async function setUnlockCookie(groupId: string, pinHash: string) {
  const request = requireRequest()
  const token = await issueUnlockToken(
    groupId,
    pinHash,
    request.config.pinSecret,
  )
  request.setCookies.push(
    serializeCookie(pinCookieName(groupId), token, {
      maxAge: UNLOCK_MAX_AGE_SECONDS,
      secure: request.config.secureCookies,
    }),
  )
}

// Across all addresses. The per-address limit alone does not stop an attacker
// who rotates IPs (an IPv6 /64 is plenty). 200 guesses a day keeps a 6-digit
// PIN out of reach; the cost is that a flood can block new unlocks of one
// group for a day. Devices already unlocked keep their cookie.
const PIN_GROUP_KEY = '*'
const PIN_GROUP_WINDOW_MS = 24 * 60 * 60 * 1000
const PIN_GROUP_MAX_ATTEMPTS = 200
const PIN_GROUP_LOCK_MS = 24 * 60 * 60 * 1000

export async function beginPinAttempt(groupId: string) {
  const { clientKey } = requireRequest()
  const now = Date.now()
  const [state, groupState] = await Promise.all([
    getRepository().reservePinAttempt(groupId, clientKey, now, {
      windowMs: PIN_WINDOW_MS,
      maxFailures: PIN_MAX_FAILURES,
      lockMs: PIN_LOCK_MS,
    }),
    getRepository().reservePinAttempt(groupId, PIN_GROUP_KEY, now, {
      windowMs: PIN_GROUP_WINDOW_MS,
      maxFailures: PIN_GROUP_MAX_ATTEMPTS,
      lockMs: PIN_GROUP_LOCK_MS,
    }),
  ])
  if (
    state.failCount > PIN_MAX_FAILURES ||
    groupState.failCount > PIN_GROUP_MAX_ATTEMPTS
  ) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many PIN attempts. Try again later.',
    })
  }
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/**
 * Per-address limit for anonymous writes that need no group (create, import).
 * Reuses the PIN attempt table with a scope name in place of a group id.
 */
export async function assertRateLimit(
  scope: 'create-group' | 'import-group' | 'upload-document',
  maxPerHour: number,
) {
  const { clientKey } = requireRequest()
  const state = await getRepository().reservePinAttempt(
    `rate-limit-${scope}`,
    clientKey,
    Date.now(),
    {
      windowMs: HOUR_MS,
      maxFailures: maxPerHour,
      lockMs: HOUR_MS,
    },
  )
  if (state.failCount > maxPerHour) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: HOURLY_LIMIT })
  }
}

/**
 * Per-address limits for a UTC day, so that no single script can use up the
 * rows D1 lets the account write. Call them after the group's PIN was checked.
 */
async function assertDailyLimit(scope: string, max: number, message: string) {
  const { clientKey } = requireRequest()
  const dayStart = Math.floor(Date.now() / DAY_MS) * DAY_MS
  const allowed = await getRepository().reserveDailyUse(
    scope,
    clientKey,
    dayStart,
    max,
  )
  if (!allowed) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message })
  }
}

/** For saving, editing and deleting expenses. */
export const assertSaveLimit = () =>
  assertDailyLimit('rate-limit-save-expense', SAVES_PER_DAY, SAVE_LIMIT)

/** For changes to the group itself, its tags included. */
export const assertGroupEditLimit = () =>
  assertDailyLimit(
    'rate-limit-edit-group',
    GROUP_EDITS_PER_DAY,
    GROUP_EDIT_LIMIT,
  )

export async function clearPinFailures(groupId: string) {
  const { clientKey } = requireRequest()
  await getRepository().putPinAttempt(groupId, clientKey, {
    failCount: 0,
    windowStart: Date.now(),
    lockedUntil: null,
  })
}

/** For plain (non-tRPC) routes: may this request read the group's data? */
export async function assertExportAccess(groupId: string) {
  const group = await readGroupMeta(groupId)
  if (!group) return false
  if (!group.pinHash) return true
  return isGroupUnlocked(groupId, group.pinHash)
}
