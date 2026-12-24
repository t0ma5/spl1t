import { evaluateAmountExpression } from './amount-expression'

describe('evaluateAmountExpression', () => {
  it.each([
    ['10+5.50', 15.5],
    ['5*8', 40],
    ['2+3*4', 14],
    ['10/-(2)', -5],
    ['-(5+2)', -7],
    ['-(5+2)*2', -14],
    ['10--(2)', 12],
    ['-(-(3))', 3],
    ['2*-(1+1)+1', -3],
  ])('%s is %d', (text, value) => {
    expect(evaluateAmountExpression(text)).toBeCloseTo(value, 10)
  })

  it.each(['', '10/0', '10+', '-', '(2', '-()', 'neg'])(
    '%j is no amount',
    (text) => {
      expect(evaluateAmountExpression(text)).toBeNull()
    },
  )
})
