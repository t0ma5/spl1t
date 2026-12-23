import { useEffect, useState } from 'react'
import useSWR, { Fetcher } from 'swr'

export function useMediaQuery(query: string): boolean {
  const getMatches = (query: string): boolean => {
    // Prevents SSR issues
    if (typeof window !== 'undefined') {
      return window.matchMedia(query).matches
    }
    return false
  }

  const [matches, setMatches] = useState<boolean>(getMatches(query))

  function handleChange() {
    setMatches(getMatches(query))
  }

  useEffect(() => {
    const matchMedia = window.matchMedia(query)

    // Triggered at the first client-side load and if query changes
    handleChange()

    // Listen matchMedia
    if (matchMedia.addListener) {
      matchMedia.addListener(handleChange)
    } else {
      matchMedia.addEventListener('change', handleChange)
    }

    return () => {
      if (matchMedia.removeListener) {
        matchMedia.removeListener(handleChange)
      } else {
        matchMedia.removeEventListener('change', handleChange)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  return matches
}

export function useBaseUrl() {
  const [baseUrl, setBaseUrl] = useState<string | null>(null)
  useEffect(() => {
    setBaseUrl(window.location.origin)
  }, [])
  return baseUrl
}

/**
 * The stored active user: a participant id, 'None' for nobody, or null when
 * nothing was chosen yet. The "Who are you?" dialog used to store nobody as
 * 'none', which read as an unknown participant (upstream #733).
 */
export function readActiveUser(groupId: string): string | null {
  const stored = localStorage.getItem(`${groupId}-activeUser`)
  return stored === 'none' ? 'None' : stored
}

/**
 * @returns The active user, or `null` until it is fetched from local storage
 */
export function useActiveUser(groupId?: string) {
  const [activeUser, setActiveUser] = useState<string | null>(null)

  useEffect(() => {
    if (groupId) {
      const activeUser = readActiveUser(groupId)
      if (activeUser) setActiveUser(activeUser)
    }
  }, [groupId])

  return activeUser
}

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
