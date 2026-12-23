const PBKDF2_ITERATIONS = 100_000
const PBKDF2_PREFIX = 'pbkdf2$'
/**
 * Current format: `hmac1$<salt>$<mac>`, both hex. The mac is HMAC-SHA-256
 * with the server's PIN_SECRET over the group id, a random salt and the PIN.
 * A PIN has at most 8 digits, so no amount of hashing rounds protects a
 * leaked database; the key, which is not in the database, does. It also costs
 * a fraction of a millisecond, where the 100,000 PBKDF2 rounds did not fit
 * the 10 ms of CPU a Workers Free request gets.
 */
const HMAC_PREFIX = 'hmac1$'
const HMAC_SALT_BYTES = 16

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** Compares every character, so the time does not tell where they differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let mismatch = 0
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return mismatch === 0
}

export async function hmacSha256Hex(
  secret: string,
  value: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(value),
  )
  return bytesToHex(new Uint8Array(signature))
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  )
  return bytesToHex(new Uint8Array(digest))
}

function keyedPinMac(
  pin: string,
  groupId: string,
  salt: string,
  secret: string,
): Promise<string> {
  // The first line keeps this apart from every other use of the secret
  // (unlock cookies sign `groupId:time:hash`).
  return hmacSha256Hex(secret, `pin-hash-v1\n${groupId}\n${salt}\n${pin}`)
}

/** Hash a PIN for storage. `secret` is the server's PIN_SECRET. */
export async function hashGroupPin(
  pin: string,
  groupId: string,
  secret: string,
): Promise<string> {
  const salt = bytesToHex(
    crypto.getRandomValues(new Uint8Array(HMAC_SALT_BYTES)),
  )
  return `${HMAC_PREFIX}${salt}$${await keyedPinMac(pin, groupId, salt, secret)}`
}

async function hashGroupPinPbkdf2(pin: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(salt),
      iterations: PBKDF2_ITERATIONS,
    },
    key,
    256,
  )
  return `${PBKDF2_PREFIX}${PBKDF2_ITERATIONS}$${bytesToHex(new Uint8Array(bits))}`
}

/** The format spli7 writes. Only verified here, never written. */
export async function hashGroupPinSpli7(
  pin: string,
  groupId: string,
): Promise<string> {
  return hashGroupPinPbkdf2(pin, `spli7-pin:${groupId}`)
}

/** Legacy SHA-256 used before the D1/PIN hardening. */
export async function hashGroupPinLegacy(
  pin: string,
  groupId: string,
): Promise<string> {
  return sha256Hex(`${groupId}:${pin}`)
}

/**
 * Whether `pin` is the PIN behind `pinHash`, in any format a database may
 * hold: the keyed one, PBKDF2 from a spli7 backup, or the oldest SHA-256.
 */
export async function pinMatchesHash(
  pin: string,
  groupId: string,
  pinHash: string,
  secret: string,
): Promise<boolean> {
  if (pinHash.startsWith(HMAC_PREFIX)) {
    const [salt, mac, ...rest] = pinHash.slice(HMAC_PREFIX.length).split('$')
    if (!salt || !mac || rest.length > 0) return false
    return constantTimeEqual(await keyedPinMac(pin, groupId, salt, secret), mac)
  }
  if (pinHash.startsWith(PBKDF2_PREFIX)) {
    if (constantTimeEqual(await hashGroupPinSpli7(pin, groupId), pinHash)) {
      return true
    }
    return constantTimeEqual(
      await hashGroupPinPbkdf2(pin, `spl1t-pin:${groupId}`),
      pinHash,
    )
  }
  return constantTimeEqual(await hashGroupPinLegacy(pin, groupId), pinHash)
}

/** False for a hash in an older format, to be replaced after a correct PIN. */
export function isCurrentPinHash(pinHash: string): boolean {
  return pinHash.startsWith(HMAC_PREFIX)
}

export function groupPinUnlockStorageKey(groupId: string) {
  return `group-pin-unlocked:${groupId}`
}

export function pinCookieName(groupId: string) {
  return `spli7_pin_${groupId}`
}
