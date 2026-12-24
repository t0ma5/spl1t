import {
  DATABASE_LIMIT,
  GROUP_EDIT_LIMIT,
  GROUP_EDITS_PER_DAY,
  HOURLY_LIMIT,
  SAVE_LIMIT,
  SAVE_ROWS_PER_ADDRESS,
  WRITE_ROWS_PER_DAY,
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
import { PIN_GROUP_LOCKED } from '@/lib/pin-attempt'
import {
  currentRequest,
  readCookie,
  requireRequest,
  serializeCookie,
} from '@/server/request-context'
import { TRPCError } from '@trpc/server'

// Per address and group: 5 wrong PINs, then an hour's wait.
const PIN_WINDOW_MS = 60 * 60 * 1000
const PIN_MAX_FAILURES = 5
const PIN_LOCK_MS = 60 * 60 * 1000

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

// Across all addresses, because an attacker can use many: 10 wrong PINs in a
// day. Right ones are taken back, see acceptPin. The cost is that someone with
// the link can keep new devices out for a day. Devices already unlocked are not
// affected, and setting a new PIN on one of them lifts the lock.
const PIN_GROUP_KEY = '*'
const PIN_GROUP_WINDOW_MS = 24 * 60 * 60 * 1000
const PIN_GROUP_MAX_ATTEMPTS = 10
const PIN_GROUP_LOCK_MS = 24 * 60 * 60 * 1000

/**
 * Counts a try before the PIN is checked. A `member` is already in the group
 * and only confirms the PIN to change it: the limit of the address is enough,
 * and a lock of the group must not keep them from setting a new PIN.
 */
export async function beginPinAttempt(groupId: string, member = false) {
  // Without a PIN there is nothing to guess, and nothing to write.
  if (!(await readGroupMeta(groupId))?.pinHash) return
  const { clientKey } = requireRequest()
  const now = Date.now()
  const refuse = (message: string) => {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message })
  }
  // The address first: one that is locked no longer counts for the group.
  const state = await getRepository().reservePinAttempt(
    groupId,
    clientKey,
    now,
    {
      windowMs: PIN_WINDOW_MS,
      maxFailures: PIN_MAX_FAILURES,
      lockMs: PIN_LOCK_MS,
    },
  )
  if (state.failCount > PIN_MAX_FAILURES)
    refuse('Too many PIN attempts. Try again later.')
  if (member) return
  const groupState = await getRepository().reservePinAttempt(
    groupId,
    PIN_GROUP_KEY,
    now,
    {
      windowMs: PIN_GROUP_WINDOW_MS,
      maxFailures: PIN_GROUP_MAX_ATTEMPTS,
      lockMs: PIN_GROUP_LOCK_MS,
    },
  )
  if (groupState.failCount > PIN_GROUP_MAX_ATTEMPTS) refuse(PIN_GROUP_LOCKED)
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
 * Limits for a UTC day: one per address, and one for the rows all addresses
 * write together. Call them after the group's PIN was checked.
 */
async function assertDailyLimit(
  scope: string,
  use: { amount: number; max: number; rows: number },
  message: string,
) {
  const { clientKey } = requireRequest()
  const result = await getRepository().reserveWrite({
    scope,
    clientKey,
    dayStart: Math.floor(Date.now() / DAY_MS) * DAY_MS,
    ...use,
  })
  if (result === 'address') {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message })
  }
  if (result === 'total') refuseForToday()
}

/** The same answer as when D1 itself takes no more writes. */
function refuseForToday(): never {
  console.error('daily share of rows used up')
  throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: DATABASE_LIMIT })
}

/** For saving, editing and deleting expenses. `rows`: see daily-limits.ts. */
export const assertSaveLimit = (rows: number) =>
  assertDailyLimit(
    'rate-limit-save-rows',
    { amount: rows, max: SAVE_ROWS_PER_ADDRESS, rows },
    SAVE_LIMIT,
  )

/** For changes to the group itself, its tags included. */
export const assertGroupEditLimit = (rows: number) =>
  assertDailyLimit(
    'rate-limit-edit-group',
    { amount: 1, max: GROUP_EDITS_PER_DAY, rows },
    GROUP_EDIT_LIMIT,
  )

/** For writes that only have an hourly limit per address. */
export async function assertRowsLeft(rows: number) {
  const left = await getRepository().reserveRows(
    'write_rows',
    rows,
    WRITE_ROWS_PER_DAY,
  )
  if (!left) refuseForToday()
}

/** People in the group, from the meta its PIN check already loaded. */
export async function countPeople(groupId: string): Promise<number> {
  return (await readGroupMeta(groupId))?.participants.length ?? 0
}

/** The PIN was right: this try does not count against the group. */
export async function acceptPin(groupId: string) {
  await clearPinFailures(groupId)
  await getRepository().releasePinAttempt(
    groupId,
    PIN_GROUP_KEY,
    PIN_GROUP_MAX_ATTEMPTS,
  )
}

/** The group has another PIN or none now: guesses at the old one are void. */
export async function forgetPinAttempts(groupId: string) {
  await clearPinFailures(groupId)
  await getRepository().putPinAttempt(groupId, PIN_GROUP_KEY, {
    failCount: 0,
    windowStart: Date.now(),
    lockedUntil: null,
  })
}

async function clearPinFailures(groupId: string) {
  const { clientKey } = requireRequest()
  await getRepository().putPinAttempt(groupId, clientKey, {
    failCount: 0,
    windowStart: Date.now(),
    lockedUntil: null,
  })
}

/**
 * May this request read the group's photos? For the photo routes and for an
 * import that copies them. Nobody may once the group is deleted.
 */
export async function assertExportAccess(groupId: string) {
  const group = await readGroupMeta(groupId)
  if (!group || group.deletedAt) return false
  if (!group.pinHash) return true
  return isGroupUnlocked(groupId, group.pinHash)
}
