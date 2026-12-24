import { fillShareAmounts } from './shares'

describe('fillShareAmounts', () => {
  const saved = new Map([
    ['a', 7000],
    ['b', 3000],
  ])
  const fill = (
    remaining: number,
    people: string[],
    selected: string[],
    from?: Map<string, number>,
  ) => Object.fromEntries(fillShareAmounts(remaining, people, selected, from))

  it('keeps the saved amounts while the total is the same', () => {
    expect(fill(10000, ['a', 'b'], ['a', 'b'], saved)).toEqual({
      a: 7000,
      b: 3000,
    })
  })

  it('keeps the proportions when the total changes', () => {
    expect(fill(12000, ['a', 'b'], ['a', 'b'], saved)).toEqual({
      a: 8400,
      b: 3600,
    })
  })

  it('divides what one typed amount leaves in the saved proportions', () => {
    const three = new Map([...Array.from(saved), ['c', 1000] as const])
    expect(fill(8000, ['b', 'c'], ['a', 'b', 'c'], three)).toEqual({
      b: 6000,
      c: 2000,
    })
  })

  it('is equal for a new expense and for other people', () => {
    expect(fill(100, ['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual({
      a: 34,
      b: 33,
      c: 33,
    })
    expect(fill(9000, ['a', 'b', 'c'], ['a', 'b', 'c'], saved)).toEqual({
      a: 3000,
      b: 3000,
      c: 3000,
    })
    expect(fill(10000, ['a'], ['a'], saved)).toEqual({ a: 10000 })
  })
})
