import {
  isExternalHref,
  matchPath,
  matchRoutes,
  withoutTrailingSlash,
} from './match'

describe('matchPath', () => {
  it('matches fixed segments exactly', () => {
    expect(matchPath('/groups', '/groups')).toEqual({})
    expect(matchPath('/groups/create', '/groups/create')).toEqual({})
    expect(matchPath('/groups', '/group')).toBeNull()
    expect(matchPath('/groups', '/groups/abc')).toBeNull()
    expect(matchPath('/', '/')).toEqual({})
    expect(matchPath('/', '/groups')).toBeNull()
  })

  it('takes one segment per parameter', () => {
    expect(
      matchPath(
        '/groups/:groupId/expenses/:expenseId/edit',
        '/groups/g1/expenses/e2/edit',
      ),
    ).toEqual({ groupId: 'g1', expenseId: 'e2' })
    expect(matchPath('/groups/:groupId', '/groups/a/b')).toBeNull()
    expect(matchPath('/groups/:groupId/edit', '/groups/a/stats')).toBeNull()
  })

  it('ignores a trailing slash and decodes parameters', () => {
    expect(matchPath('/groups/:groupId', '/groups/abc/')).toEqual({
      groupId: 'abc',
    })
    expect(matchPath('/groups/:groupId', '/groups/a%20b')).toEqual({
      groupId: 'a b',
    })
    // A broken escape is kept as typed instead of throwing.
    expect(matchPath('/groups/:groupId', '/groups/%E0%A4%A')).toEqual({
      groupId: '%E0%A4%A',
    })
  })
})

describe('matchRoutes', () => {
  const routes = [
    { path: '/groups/create', name: 'create' },
    { path: '/groups/:groupId', name: 'group' },
  ]

  it('returns the first match, so fixed paths go before parameters', () => {
    expect(matchRoutes(routes, '/groups/create')?.route.name).toBe('create')
    expect(matchRoutes(routes, '/groups/xyz')).toEqual({
      route: routes[1],
      params: { groupId: 'xyz' },
    })
    expect(matchRoutes(routes, '/elsewhere')).toBeNull()
  })
})

describe('withoutTrailingSlash', () => {
  it('keeps the root and strips the rest', () => {
    expect(withoutTrailingSlash('/')).toBe('/')
    expect(withoutTrailingSlash('/groups')).toBe('/groups')
    expect(withoutTrailingSlash('/groups/')).toBe('/groups')
    expect(withoutTrailingSlash('/groups/a//')).toBe('/groups/a')
  })
})

describe('isExternalHref', () => {
  const origin = 'https://split.example'

  it('keeps paths and same-origin addresses inside the app', () => {
    expect(isExternalHref('/groups', origin)).toBe(false)
    expect(isExternalHref('?tab=1', origin)).toBe(false)
    expect(isExternalHref('https://split.example/groups/a', origin)).toBe(false)
  })

  it('leaves other origins and schemes to the browser', () => {
    expect(isExternalHref('https://github.com/x', origin)).toBe(true)
    expect(isExternalHref('//other.example/groups', origin)).toBe(true)
    expect(isExternalHref('mailto:a@b.example', origin)).toBe(true)
    expect(isExternalHref('http://split.example/groups', origin)).toBe(true)
  })
})
