import { getCurrency } from '@/lib/currency'
import '@testing-library/jest-dom'
import { act, render, screen, waitFor } from '@testing-library/react'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { useLocale, useTranslations } from 'use-intl'
import { locales, type Locale } from './locales'
import { mergeMessages, type MessageTree } from './merge-messages'
import { loadLocale, loadMessages } from './messages'
import { LocaleProvider, useSwitchLocale } from './provider'

const messagesDir = join(process.cwd(), 'messages')
const readMessages = (locale: string) =>
  JSON.parse(
    readFileSync(join(messagesDir, `${locale}.json`), 'utf8'),
  ) as MessageTree

function keys(tree: MessageTree, prefix = ''): string[] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string'
      ? [prefix + key]
      : keys(value, `${prefix}${key}.`),
  )
}

describe('mergeMessages', () => {
  it('fills what a translation lacks and keeps what it has', () => {
    const english = { A: { x: 'one', y: 'two' }, B: 'three' }
    const german = { A: { x: 'eins' } }
    expect(mergeMessages(english, german)).toEqual({
      A: { x: 'eins', y: 'two' },
      B: 'three',
    })
    // Neither input is changed.
    expect(english.A).toEqual({ x: 'one', y: 'two' })
    expect(german).toEqual({ A: { x: 'eins' } })
  })

  it('gives every language every key of the English messages', () => {
    const english = readMessages('en-US')
    const all = keys(english)
    expect(all.length).toBeGreaterThan(300)
    for (const locale of locales) {
      const merged = mergeMessages(english, readMessages(locale))
      expect(keys(merged)).toEqual(expect.arrayContaining(all))
    }
  })
})

describe('the message files', () => {
  it('are one per locale, no more and no less', () => {
    const files = readdirSync(messagesDir)
      .map((name) => name.replace(/\.json$/, ''))
      .sort()
    expect(files).toEqual([...locales].sort())
  })

  it('have a file of currency names each', () => {
    const files = readdirSync(join(process.cwd(), 'src/lib/currency-data'))
      .map((name) => name.replace(/\.json$/, ''))
      .sort()
    expect(files).toEqual([...locales].sort())
  })
})

describe('loadLocale', () => {
  it('loads the messages of the one language asked for', async () => {
    const german = await loadMessages('de-DE')
    expect(german).toMatchObject(readMessages('de-DE'))
    expect(german).not.toEqual(readMessages('en-US'))
  })

  it('makes the currency names of that language available', async () => {
    const { locale, messages } = await loadLocale('fr-FR')
    expect(locale).toBe('fr-FR')
    expect(messages).toHaveProperty('Homepage')
    expect(getCurrency('USD', 'fr-FR').name).toBe('dollar des États-Unis')
    // Symbols and decimals are the same in every language.
    expect(getCurrency('JPY', 'fr-FR').decimal_digits).toBe(0)
  })

  it('answers in English for a language that was never loaded', () => {
    expect(getCurrency('USD', 'xx' as Locale).name).toBe('US Dollar')
    expect(getCurrency('USD').name).toBe('US Dollar')
  })
})

describe('LocaleProvider', () => {
  let switchLocale: (locale: Locale) => Promise<void>

  function Page() {
    switchLocale = useSwitchLocale()
    const t = useTranslations('Header')
    return (
      <p data-testid="text">
        {useLocale()}: {t('groups')}
      </p>
    )
  }

  beforeEach(() => {
    document.cookie = 'NEXT_LOCALE=; path=/; max-age=0'
    document.documentElement.lang = 'en-US'
  })

  it('renders in the loaded language from the first render', async () => {
    const initial = await loadLocale('de-DE')
    render(
      <LocaleProvider initial={initial}>
        <Page />
      </LocaleProvider>,
    )
    const german = (readMessages('de-DE').Header as MessageTree).groups
    expect(screen.getByTestId('text')).toHaveTextContent(`de-DE: ${german}`)
  })

  it('switches without a reload: cookie, <html lang> and the texts', async () => {
    const initial = await loadLocale('en-US')
    render(
      <LocaleProvider initial={initial}>
        <Page />
      </LocaleProvider>,
    )
    expect(screen.getByTestId('text')).toHaveTextContent('en-US: Groups')

    await act(() => switchLocale('es'))
    const spanish = (readMessages('es').Header as MessageTree).groups
    await waitFor(() =>
      expect(screen.getByTestId('text')).toHaveTextContent(`es: ${spanish}`),
    )
    expect(document.documentElement.lang).toBe('es')
    expect(document.cookie).toContain('NEXT_LOCALE=es')
  })
})
