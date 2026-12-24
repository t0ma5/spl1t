import {
  titleWithGroupName,
  titleWithoutGroupName,
} from './group-document-title'

it('replaces the old name in the title when a group is renamed', () => {
  const old = titleWithGroupName('Settings · spl1t', 'Trip')
  expect(old).toBe('Settings · Trip · spl1t')
  const next = titleWithGroupName(titleWithoutGroupName(old, 'Trip'), 'Oslo')
  expect(next).toBe('Settings · Oslo · spl1t')
  expect(titleWithoutGroupName('Settings · spl1t', 'Trip')).toBe(
    'Settings · spl1t',
  )
})
