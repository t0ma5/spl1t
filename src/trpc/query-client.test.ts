import { isPersistedQuery, makeQueryClient } from '@/trpc/query-client'

describe('queries kept in localStorage', () => {
  const client = makeQueryClient()
  const stored = (path: string[]) => {
    const key = [path, { input: { groupId: 'g' }, type: 'query' }]
    client.setQueryData(key, { some: 'data' })
    return isPersistedQuery(client.getQueryCache().find({ queryKey: key })!)
  }

  it('are the group and what the expense form needs offline', () => {
    expect(stored(['groups', 'get'])).toBe(true)
    expect(stored(['groups', 'getDetails'])).toBe(true)
    expect(stored(['categories', 'list'])).toBe(true)
  })

  it('never the stats rows: every expense of a group, on a shared device', () => {
    expect(stored(['groups', 'stats', 'rows'])).toBe(false)
    expect(stored(['groups', 'expenses', 'list'])).toBe(false)
  })
})
