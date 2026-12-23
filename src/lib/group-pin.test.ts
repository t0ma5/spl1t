import { issueUnlockToken, verifyUnlockToken } from '@/lib/group-access-token'
import {
  hashGroupPin,
  hashGroupPinLegacy,
  hashGroupPinSpli7,
  isCurrentPinHash,
  pinMatchesHash,
} from '@/lib/group-pin'

const SECRET = 'test-secret-0123456789abcdef-0123456789'

describe('group-pin', () => {
  it('hashes with the server key, a random salt and the group id', async () => {
    const hash = await hashGroupPin('123456', 'group-1', SECRET)
    expect(hash).toMatch(/^hmac1[$][0-9a-f]{32}[$][0-9a-f]{64}$/)
    expect(isCurrentPinHash(hash)).toBe(true)
    expect(await pinMatchesHash('123456', 'group-1', hash, SECRET)).toBe(true)
    expect(await pinMatchesHash('000000', 'group-1', hash, SECRET)).toBe(false)
    // The same PIN in another group, or under another key, does not match.
    expect(await pinMatchesHash('123456', 'group-2', hash, SECRET)).toBe(false)
    expect(await pinMatchesHash('123456', 'group-1', hash, 'other')).toBe(false)
    // The salt is new every time.
    expect(await hashGroupPin('123456', 'group-1', SECRET)).not.toBe(hash)
  })

  it('refuses a malformed keyed hash', async () => {
    for (const hash of ['hmac1$', 'hmac1$00$', 'hmac1$00$11$22']) {
      expect(await pinMatchesHash('123456', 'group-1', hash, SECRET)).toBe(
        false,
      )
    }
  })

  it('still verifies the PBKDF2 hashes of a spli7 backup', async () => {
    const hash = await hashGroupPinSpli7('123456', 'group-1')
    expect(hash.startsWith('pbkdf2$100000$')).toBe(true)
    expect(isCurrentPinHash(hash)).toBe(false)
    expect(await pinMatchesHash('123456', 'group-1', hash, SECRET)).toBe(true)
    expect(await pinMatchesHash('000000', 'group-1', hash, SECRET)).toBe(false)
    expect(await pinMatchesHash('123456', 'group-2', hash, SECRET)).toBe(false)
  })

  it('still verifies PBKDF2 hashes salted with the old spl1t prefix', async () => {
    const { subtle } = crypto
    const key = await subtle.importKey(
      'raw',
      new TextEncoder().encode('123456'),
      'PBKDF2',
      false,
      ['deriveBits'],
    )
    const bits = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: new TextEncoder().encode('spl1t-pin:group-1'),
        iterations: 100_000,
      },
      key,
      256,
    )
    const hex = Array.from(new Uint8Array(bits))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
    const oldHash = `pbkdf2$100000$${hex}`
    expect(await pinMatchesHash('123456', 'group-1', oldHash, SECRET)).toBe(
      true,
    )
  })

  it('still verifies legacy SHA-256 hashes', async () => {
    const legacy = await hashGroupPinLegacy('9999', 'legacy-group')
    expect(isCurrentPinHash(legacy)).toBe(false)
    expect(await pinMatchesHash('9999', 'legacy-group', legacy, SECRET)).toBe(
      true,
    )
    expect(await pinMatchesHash('0000', 'legacy-group', legacy, SECRET)).toBe(
      false,
    )
  })
})

describe('unlock token', () => {
  it('is bound to the group, the stored hash and the server key', async () => {
    const hash = await hashGroupPin('123456', 'group-1', SECRET)
    const token = await issueUnlockToken('group-1', hash, SECRET)
    expect(await verifyUnlockToken('group-1', token, hash, SECRET)).toBe(true)
    expect(await verifyUnlockToken('group-2', token, hash, SECRET)).toBe(false)
    expect(await verifyUnlockToken('group-1', token, hash, 'other')).toBe(false)
    // A changed PIN, or a replaced hash, ends the token.
    const next = await hashGroupPin('123456', 'group-1', SECRET)
    expect(await verifyUnlockToken('group-1', token, next, SECRET)).toBe(false)
    expect(await verifyUnlockToken('group-1', 'junk', hash, SECRET)).toBe(false)
  })
})
