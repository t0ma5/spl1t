import { setUserLocale } from '@/lib/locale'
import {
  PropsWithChildren,
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
} from 'react'
import { IntlProvider } from 'use-intl'
import type { Locale } from './locales'
import { LoadedLocale, loadLocale } from './messages'

const SwitchLocaleContext = createContext<
  ((locale: Locale) => Promise<void>) | null
>(null)

/** Change the language: remembered in the cookie, applied without a reload. */
export function useSwitchLocale() {
  const switchLocale = useContext(SwitchLocaleContext)
  if (!switchLocale) throw new Error('Missing LocaleProvider.')
  return switchLocale
}

/**
 * The active language and its messages. main.tsx loads them before the first
 * render, so no text is ever shown in the wrong language or as a raw key; a
 * switch keeps the old language on screen until the new one has loaded.
 */
export function LocaleProvider({
  initial,
  children,
}: PropsWithChildren<{ initial: LoadedLocale }>) {
  const [active, setActive] = useState(initial)
  const latestRequest = useRef(0)

  const switchLocale = useCallback(async (locale: Locale) => {
    const request = ++latestRequest.current
    setUserLocale(locale)
    let loaded: LoadedLocale
    try {
      loaded = await loadLocale(locale)
    } catch (error) {
      // Offline, most likely. The cookie is set, so the next load uses it.
      console.error('Could not load the language', error)
      return
    }
    // A slower, older choice must not overwrite a newer one.
    if (request !== latestRequest.current) return
    document.documentElement.lang = locale
    setActive(loaded)
  }, [])

  return (
    <SwitchLocaleContext.Provider value={switchLocale}>
      <IntlProvider
        locale={active.locale}
        messages={active.messages}
        // Only relative-time and date messages need it, and there are none;
        // set so use-intl has no reason to warn about a missing time zone.
        timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone}
      >
        {children}
      </IntlProvider>
    </SwitchLocaleContext.Provider>
  )
}
