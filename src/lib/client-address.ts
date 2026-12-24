/**
 * The address a per-address limit counts. One IPv6 connection owns a whole /64
 * network, 2^64 addresses, so all of them count as one.
 */
export function addressForLimits(address: string): string {
  // IPv4, also when it is written inside an IPv6 address.
  if (!address.includes(':') || address.includes('.')) return address
  const [head, tail] = address.toLowerCase().split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const zeros = Array<string>(Math.max(0, 8 - left.length - right.length))
  const groups = [...left, ...zeros.fill('0'), ...right]
  const network = groups.slice(0, 4).map((group) => parseInt(group, 16) || 0)
  return `${network.map((group) => group.toString(16)).join(':')}::/64`
}
