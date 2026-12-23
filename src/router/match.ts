export type RouteParams = Record<string, string>

function segments(path: string): string[] {
  return path.split('/').filter(Boolean)
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * Match a pathname against a pattern such as `/groups/:groupId/expenses`.
 * A segment starting with `:` takes any one segment as a parameter; all
 * other segments must be equal, and so must the number of segments. A
 * trailing slash is ignored. Returns the parameters, or null.
 */
export function matchPath(
  pattern: string,
  pathname: string,
): RouteParams | null {
  const expected = segments(pattern)
  const actual = segments(pathname)
  if (expected.length !== actual.length) return null
  const params: RouteParams = {}
  for (let index = 0; index < expected.length; index++) {
    const part = expected[index]
    if (part.startsWith(':')) params[part.slice(1)] = decode(actual[index])
    else if (part !== actual[index]) return null
  }
  return params
}

/** The first route whose pattern matches, with its parameters. */
export function matchRoutes<Route extends { path: string }>(
  routes: readonly Route[],
  pathname: string,
): { route: Route; params: RouteParams } | null {
  for (const route of routes) {
    const params = matchPath(route.path, pathname)
    if (params) return { route, params }
  }
  return null
}

/** `/groups/` is `/groups`: one address per page, as before. */
export function withoutTrailingSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/')
    ? pathname.replace(/\/+$/, '') || '/'
    : pathname
}

/**
 * Whether a link leaves the app: another origin, or a scheme such as
 * `mailto:`. Those are left to the browser.
 */
export function isExternalHref(href: string, origin: string): boolean {
  try {
    return new URL(href, origin).origin !== origin
  } catch {
    return true
  }
}
