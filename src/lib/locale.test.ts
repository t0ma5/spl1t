import { locales } from '@/i18n/locales'
import {
  LOCALE_COOKIE,
  getCookieLocale,
  getUserLocale,
  isLocale,
  matchBrowserLocale,
  readCookie,
  setUserLocale,
} from './locale'

describe('readCookie', () => {
  it('finds one cookie among others', () => {
    const cookies = 'a=1; NEXT_LOCALE=de-DE; spli7_pin_x=abc%3D'
    expect(readCookie(cookies, 'NEXT_LOCALE')).toBe('de-DE')
    expect(readCookie(cookies, 'spli7_pin_x')).toBe('abc=')
    expect(readCookie(cookies, 'LOCALE')).toBeUndefined()
    expect(readCookie('', 'NEXT_LOCALE')).toBeUndefined()
  })
})

describe('the locale cookie', () => {
  it('keeps the name next-intl used, so earlier choices still count', () => {
    expect(LOCALE_COOKIE).toBe('NEXT_LOCALE')
  })

  it('wins over the browser languages', async () => {
    expect(await getUserLocale('NEXT_LOCALE=fi', ['de-DE', 'en'])).toBe('fi')
  })

  it('is ignored when it names a locale that is not shipped', async () => {
    expect(getCookieLocale('NEXT_LOCALE=xx-YY')).toBeUndefined()
    expect(getCookieLocale('NEXT_LOCALE=')).toBeUndefined()
    expect(await getUserLocale('NEXT_LOCALE=xx-YY', ['it'])).toBe('it-IT')
  })

  it('is written for a year, for the whole site', () => {
    const written: string[] = []
    const cookie = jest
      .spyOn(document, 'cookie', 'set')
      .mockImplementation((value) => void written.push(value))
    setUserLocale('pt')
    // Not a locale: nothing is written.
    setUserLocale('xx' as never)
    cookie.mockRestore()

    expect(written).toHaveLength(1)
    expect(written[0]).toContain('NEXT_LOCALE=pt')
    expect(written[0]).toContain('path=/')
    expect(written[0]).toContain('max-age=31536000')
    expect(written[0].toLowerCase()).toContain('samesite=lax')
  })

  it('round-trips through document.cookie', async () => {
    setUserLocale('ja-JP')
    expect(await getUserLocale(document.cookie, ['en-US'])).toBe('ja-JP')
    document.cookie = 'NEXT_LOCALE=; path=/; max-age=0'
  })
})

describe('the browser languages', () => {
  // The same answers the server gave from Accept-Language.
  it.each([
    [['de'], 'de-DE'],
    [['de-AT', 'en'], 'de-DE'],
    [['fr-CA'], 'fr-FR'],
    [['pt-BR'], 'pt'],
    [['es-MX'], 'es'],
    // An exact match further down the list beats a near one before it:
    // the matcher's rule, on the server as here.
    [['es-MX', 'en-US'], 'en-US'],
    [['zh-TW'], 'zh-TW'],
    [['zh-CN'], 'zh-CN'],
    [['en-GB'], 'en-US'],
    [['he'], 'he'],
    [['uk'], 'uk-UA'],
    [['ja'], 'ja-JP'],
  ])('%j gives %s', async (languages, expected) => {
    expect(await matchBrowserLocale(languages)).toBe(expected)
  })

  it('takes the first language there is a translation for', async () => {
    expect(await matchBrowserLocale(['sw', 'nl', 'de'])).toBe('nl-NL')
  })

  it('falls back to English', async () => {
    expect(await matchBrowserLocale([])).toBe('en-US')
    expect(await matchBrowserLocale(['sw'])).toBe('en-US')
    expect(await matchBrowserLocale(['*'])).toBe('en-US')
    // Not a language tag at all.
    expect(await matchBrowserLocale(['not a tag!'])).toBe('en-US')
  })

  it('only ever answers with a shipped locale', async () => {
    for (const languages of [['de'], ['xx'], ['zh'], ['pt-PT']]) {
      expect(isLocale(await matchBrowserLocale(languages))).toBe(true)
    }
    expect(locales).toContain('en-US')
  })
})
