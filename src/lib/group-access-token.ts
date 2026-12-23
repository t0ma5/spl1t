import {
  constantTimeEqual,
  hmacSha256Hex,
  pinCookieName,
} from '@/lib/group-pin'

const UNLOCK_MAX_AGE_SECONDS = 60 * 60 * 12

/**
 * The token is bound to the stored PIN hash: changing the PIN, or replacing
 * an old-format hash, ends every cookie issued for the old one.
 */
export async function issueUnlockToken(
  groupId: string,
  pinHash: string,
  secret: string,
): Promise<string> {
  const issuedAt = Date.now().toString()
  const sig = await hmacSha256Hex(secret, `${groupId}:${issuedAt}:${pinHash}`)
  return `${issuedAt}.${sig}`
}

export async function verifyUnlockToken(
  groupId: string,
  token: string,
  pinHash: string,
  secret: string,
): Promise<boolean> {
  const dot = token.indexOf('.')
  if (dot <= 0) return false
  const issuedAt = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  const issued = Number(issuedAt)
  if (!Number.isFinite(issued)) return false
  if (Date.now() - issued > UNLOCK_MAX_AGE_SECONDS * 1000) return false
  const expected = await hmacSha256Hex(
    secret,
    `${groupId}:${issuedAt}:${pinHash}`,
  )
  return constantTimeEqual(expected, sig)
}

export { pinCookieName, UNLOCK_MAX_AGE_SECONDS }
