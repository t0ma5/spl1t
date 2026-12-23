import { importChunk } from '@/lib/chunk-reload'
import { loadCurrencyNames } from '@/lib/currency'
import type { AbstractIntlMessages } from 'use-intl'
import type { Locale } from './locales'

export type LoadedLocale = {
  locale: Locale
  messages: AbstractIntlMessages
}

/**
 * The messages of one language, and nothing of the others: each file in
 * /messages is a chunk of its own. The build fills the keys a translation
 * lacks with the English text (merge-messages.ts, used by vite.config.ts), so one file
 * is the whole catalogue and English is not downloaded next to it.
 */
export async function loadMessages(
  locale: Locale,
): Promise<AbstractIntlMessages> {
  const file = await importChunk(() => import(`../../messages/${locale}.json`))
  return file.default as AbstractIntlMessages
}

/** Everything a language needs before the app can render in it. */
export async function loadLocale(locale: Locale): Promise<LoadedLocale> {
  const [messages] = await Promise.all([
    loadMessages(locale),
    loadCurrencyNames(locale),
  ])
  return { locale, messages }
}
