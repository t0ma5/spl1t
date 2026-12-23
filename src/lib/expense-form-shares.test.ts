import type { Currency } from './currency'
import { expenseFormSchema } from './schemas'
import { amountAsDecimal, amountAsMinorUnits, sharesAsFormValue } from './utils'

const currencyWith = (decimal_digits: number) =>
  ({ decimal_digits }) as unknown as Currency
const EUR = currencyWith(2)

type Row = { participant: string; shares: unknown }

/** Form values of a loaded "by amount" expense, as expenseToFormValues builds them. */
function loaded(storedShares: number[], currency: Currency) {
  const total = storedShares.reduce((sum, share) => sum + share, 0)
  return {
    expenseDate: new Date(),
    title: 'Dinner',
    category: 0,
    paidBy: [{ participant: 'p0', amount: amountAsDecimal(total, currency) }],
    paidFor: storedShares.map((shares, index): Row => ({
      participant: `p${index}`,
      shares: sharesAsFormValue(shares, 'BY_AMOUNT', currency),
    })),
    splitMode: 'BY_AMOUNT',
    saveDefaultSplittingOptions: false,
    isReimbursement: false,
    documents: [],
    recurrenceRule: 'NONE',
  }
}

/** What the form's submit handler sends: the schema output, amounts in minor units. */
function saved(values: Record<string, unknown>, currency: Currency) {
  const data = expenseFormSchema.parse(values)
  return {
    ...data,
    paidBy: data.paidBy.map((paidBy) => ({
      ...paidBy,
      amount: amountAsMinorUnits(Number(paidBy.amount), currency),
    })),
    paidFor: data.paidFor.map((paidFor) => ({
      ...paidFor,
      shares:
        data.splitMode === 'BY_AMOUNT'
          ? amountAsMinorUnits(paidFor.shares, currency)
          : paidFor.shares,
    })),
  }
}

const sharesOf = (values: { paidFor: { shares: number }[] }) =>
  values.paidFor.map(({ shares }) => shares)

describe('sharesAsFormValue', () => {
  it('gives text in every split mode', () => {
    expect(sharesAsFormValue(3000, 'BY_AMOUNT', EUR)).toBe('30.00')
    expect(sharesAsFormValue(300, 'BY_AMOUNT', currencyWith(0))).toBe('300')
    expect(sharesAsFormValue(1250, 'BY_AMOUNT', currencyWith(3))).toBe('1.250')
    expect(sharesAsFormValue(250, 'BY_SHARES', EUR)).toBe('2.5')
    expect(sharesAsFormValue(3333, 'BY_PERCENTAGE', EUR)).toBe('33.33')
    expect(sharesAsFormValue(100, 'EVENLY', EUR)).toBe('1')
  })
})

describe('a loaded "by amount" expense in the form', () => {
  it('saves the same shares when nothing is touched', () => {
    expect(sharesOf(saved(loaded([3000, 7000], EUR), EUR))).toEqual([
      3000, 7000,
    ])
    expect(sharesOf(saved(loaded([1010, 2020], EUR), EUR))).toEqual([
      1010, 2020,
    ])
    const JPY = currencyWith(0)
    expect(sharesOf(saved(loaded([300, 700], JPY), JPY))).toEqual([300, 700])
    const KWD = currencyWith(3)
    expect(sharesOf(saved(loaded([1250, 8750], KWD), KWD))).toEqual([
      1250, 8750,
    ])
  })

  it('accepts 30/70 after switching to percentages', () => {
    const values = { ...loaded([3000, 7000], EUR), splitMode: 'BY_PERCENTAGE' }
    expect(sharesOf(saved(values, EUR))).toEqual([3000, 7000])
  })

  it('saves what the preview shows after switching to shares and typing one', () => {
    const values = loaded([3000, 7000], EUR)
    const paidFor: Row[] = [
      { participant: 'p0', shares: '1' },
      values.paidFor[1],
    ]
    const result = saved({ ...values, splitMode: 'BY_SHARES', paidFor }, EUR)
    // The preview weighs the participants by Number(shares) of the form values.
    const previewWeights = paidFor.map(({ shares }) => Number(shares))
    expect(previewWeights).toEqual([1, 70])
    expect(sharesOf(result)).toEqual(
      previewWeights.map((weight) => weight * 100),
    )
  })

  it('is read the same by the server, which parses the sent values again', () => {
    const KWD = currencyWith(3)
    const sent = saved(loaded([1250, 8750], KWD), KWD)
    expect(sharesOf(expenseFormSchema.parse(sent))).toEqual([1250, 8750])

    const switched = saved(
      { ...loaded([3000, 7000], EUR), splitMode: 'BY_PERCENTAGE' },
      EUR,
    )
    expect(sharesOf(expenseFormSchema.parse(switched))).toEqual([3000, 7000])
  })
})
