import { constantTimeEqual } from '@/lib/group-pin'

/** `secret` is the Worker's CRON_SECRET; without one nothing is authorized. */
export function isCronAuthorized(
  req: Request,
  secret: string | undefined,
): boolean {
  if (!secret) return false
  const header = req.headers.get('authorization')
  if (!header || !header.startsWith('Bearer ')) return false
  return constantTimeEqual(header.slice('Bearer '.length), secret)
}

export function unauthorized(): Response {
  return Response.json({ error: 'Unauthorized' }, { status: 401 })
}
