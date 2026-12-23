import { getRepository } from '@/lib/db'
import type { GroupMeta } from '@/lib/db/repository'
import {
  forgetInRequest,
  memoInRequest,
  peekInRequest,
} from '@/server/request-context'

const key = (groupId: string) => `meta:${groupId}`

/**
 * The group row and its participants, read once per request. A tRPC batch
 * runs several calls on one group, and each of them needs it for the PIN
 * check alone. Writes that depend on the version read it fresh after a
 * conflict (see withExpenseWrite).
 */
export function readGroupMeta(groupId: string): Promise<GroupMeta | null> {
  return memoInRequest(key(groupId), () => getRepository().getMeta(groupId))
}

/** Call after every write to the group, so later reads see it. */
export function forgetGroupMeta(groupId: string) {
  forgetInRequest(key(groupId))
}

/** The meta if this request already read it; never a database read. */
export async function peekGroupMeta(
  groupId: string,
): Promise<GroupMeta | null> {
  return (await peekInRequest<GroupMeta | null>(key(groupId))) ?? null
}
