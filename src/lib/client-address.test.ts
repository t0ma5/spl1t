import { addressForLimits } from '@/lib/client-address'

describe('addressForLimits', () => {
  it('counts a whole /64 network as one address', () => {
    const one = addressForLimits('2001:db8:0:1::1')
    expect(addressForLimits('2001:0DB8::1:ffff:2:3:4')).toBe(one)
    expect(addressForLimits('2001:db8:0:1:aaaa:bbbb:cccc:dddd')).toBe(one)
    expect(addressForLimits('2001:db8:0:2::1')).not.toBe(one)
    expect(addressForLimits('::1')).toBe('0:0:0:0::/64')
  })

  it('leaves IPv4 and unknown addresses alone', () => {
    for (const address of ['203.0.113.9', '::ffff:203.0.113.9', 'unknown']) {
      expect(addressForLimits(address)).toBe(address)
    }
  })
})
