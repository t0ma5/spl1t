import {
  archiveGroup,
  deleteRecentGroup,
  getArchivedGroups,
  getRecentGroups,
  getStarredGroups,
  saveRecentGroup,
  starGroup,
  unstarGroup,
} from './recent-groups-helpers'

beforeEach(() => localStorage.clear())

describe('recent groups in localStorage', () => {
  it('keeps the storage keys people already have data under', () => {
    saveRecentGroup({ id: 'a', name: 'Trip' })
    starGroup('a')
    archiveGroup('b')
    expect(JSON.parse(localStorage.getItem('recentGroups')!)).toEqual([
      { id: 'a', name: 'Trip' },
    ])
    expect(JSON.parse(localStorage.getItem('starredGroups')!)).toEqual(['a'])
    expect(JSON.parse(localStorage.getItem('archivedGroups')!)).toEqual(['b'])
  })

  it('puts the latest group first and lists each once', () => {
    saveRecentGroup({ id: 'a', name: 'Trip' })
    saveRecentGroup({ id: 'b', name: 'Flat' })
    saveRecentGroup({ id: 'a', name: 'Trip to Rome' })
    expect(getRecentGroups()).toEqual([
      { id: 'a', name: 'Trip to Rome' },
      { id: 'b', name: 'Flat' },
    ])
    deleteRecentGroup({ id: 'a', name: '' })
    expect(getRecentGroups()).toEqual([{ id: 'b', name: 'Flat' }])
  })

  it('drops properties it does not know', () => {
    localStorage.setItem(
      'recentGroups',
      JSON.stringify([{ id: 'a', name: 'Trip', extra: true }]),
    )
    expect(getRecentGroups()).toEqual([{ id: 'a', name: 'Trip' }])
  })

  it.each([
    ['not JSON', '{oops'],
    ['not a list', '{"id":"a","name":"Trip"}'],
    ['an entry without a name', '[{"id":"a"}]'],
    ['an empty id', '[{"id":"","name":"Trip"}]'],
    ['an id that is no text', '[{"id":7,"name":"Trip"}]'],
    ['an entry that is no object', '[["a","Trip"]]'],
    ['one bad entry among good ones', '[{"id":"a","name":"Trip"},null]'],
  ])('reads %s as no groups at all', (_what, stored) => {
    localStorage.setItem('recentGroups', stored)
    expect(getRecentGroups()).toEqual([])
  })

  it('reads a starred or archived list that is not all text as empty', () => {
    localStorage.setItem('starredGroups', '["a", 1]')
    localStorage.setItem('archivedGroups', '"a"')
    expect(getStarredGroups()).toEqual([])
    expect(getArchivedGroups()).toEqual([])
  })

  it('stars and unstars', () => {
    starGroup('a')
    starGroup('b')
    unstarGroup('a')
    expect(getStarredGroups()).toEqual(['b'])
  })
})
