import { Locale, defaultLocale, locales } from '@/i18n/locales'

// The name next-intl gave it: people who chose a language keep their choice.
export const LOCALE_COOKIE = 'NEXT_LOCALE'

export function isLocale(value: string | undefined | null): value is Locale {
  return (
    value !== undefined &&
    value !== null &&
    (locales as string[]).includes(value)
  )
}

/** The value of one cookie in a `document.cookie` string. */
export function readCookie(cookies: string, name: string): string | undefined {
  for (const part of cookies.split(';')) {
    const at = part.indexOf('=')
    if (at < 0 || part.slice(0, at).trim() !== name) continue
    const value = part.slice(at + 1).trim()
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  return undefined
}

/**
 * The locale the user chose earlier. The cookie is user-controlled and also
 * outlives removed locales, so only a value we still ship messages for counts.
 */
export function getCookieLocale(cookies: string): Locale | undefined {
  const value = readCookie(cookies, LOCALE_COOKIE)
  return isLocale(value) ? value : undefined
}

/**
 * The best locale for the browser's languages (`navigator.languages`, the
 * list the browser also sends as `Accept-Language`, in order of preference).
 * The matcher is loaded on demand: it is only needed without a cookie.
 */
export async function matchBrowserLocale(
  languages: readonly string[],
): Promise<Locale> {
  // `*` is "anything else" in Accept-Language; it never names a language.
  const requested = languages.filter((language) => language && language !== '*')
  if (requested.length === 0) return defaultLocale
  try {
    const { match } = await import('@formatjs/intl-localematcher')
    const locale = match(requested, locales, defaultLocale)
    return isLocale(locale) ? locale : defaultLocale
  } catch {
    // An invalid language tag, or the matcher could not be loaded.
    return defaultLocale
  }
}

/**
 * Prio 1: the cookie. Prio 2: the browser's languages. Prio 3: the default.
 */
export async function getUserLocale(
  cookies: string = document.cookie,
  languages: readonly string[] = navigator.languages ?? [navigator.language],
): Promise<Locale> {
  return getCookieLocale(cookies) ?? (await matchBrowserLocale(languages))
}

/** Remember the user's choice for a year. */
export function setUserLocale(locale: Locale) {
  if (!isLocale(locale)) return
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${
    60 * 60 * 24 * 365
  }; samesite=lax`
}
