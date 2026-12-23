import useSWR, { Fetcher } from 'swr'

// In a file of its own: only the expense form needs it, and swr with it.

// One entry per quoted currency. The v2 API sends back the requested date when
// it has a rate for it, and the latest available date for a future one.
type FrankfurterAPIResponse = {
  date: string
  base: string
  quote: string
  rate: number
}[]

const fetcher: Fetcher<FrankfurterAPIResponse> = (url: string) =>
  fetch(url).then(async (res) => {
    if (!res.ok)
      throw new TypeError('Unsuccessful response from API', { cause: res })
    return res.json() as Promise<FrankfurterAPIResponse>
  })

export function useCurrencyRate(
  date: Date,
  baseCurrency: string,
  targetCurrency: string,
) {
  // Expense dates are UTC midnight; read in local time they are the day before
  // anywhere west of UTC.
  const dateString = isNaN(date.getTime())
    ? ''
    : date.toISOString().slice(0, 10)

  // Only send request if both currency codes are given and not the same
  const url =
    !isNaN(date.getTime()) &&
    !!baseCurrency.length &&
    !!targetCurrency.length &&
    baseCurrency !== targetCurrency &&
    `/api/exchange-rates?${new URLSearchParams({
      date: dateString,
      base: baseCurrency,
      quote: targetCurrency,
    })}`
  const { data, error, isLoading, mutate } = useSWR<FrankfurterAPIResponse>(
    url,
    fetcher,
    { shouldRetryOnError: false, revalidateOnFocus: false },
  )

  // An empty list means there is no rate for that date, e.g. a date before the
  // currency is covered.
  const rate = data?.find(({ quote }) => quote === targetCurrency)
  if (rate) {
    let sentError = error
    if (!error && rate.date !== dateString) {
      // this happens if for example, the requested date is in the future.
      sentError = new RangeError(rate.date)
    }
    return {
      data: rate.rate,
      error: sentError,
      isLoading,
      refresh: mutate,
    }
  }

  return {
    data: undefined,
    error,
    isLoading,
    refresh: mutate,
  }
}
