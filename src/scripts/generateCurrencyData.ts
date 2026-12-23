// @ts-nocheck
import { Locale, locales } from '@/i18n/locales'
import {
  Currency,
  supportedCurrencyCodeType,
  supportedCurrencyCodes,
} from '@/lib/currency'
import CurrencyList from 'currency-list'

import fs from 'node:fs'

const currencyList = locales.reduce((curList, locale) => {
  const currencyData = supportedCurrencyCodes.reduce(
    (curData, currencyCode) => {
      try {
        return {
          ...curData,
          [currencyCode]: CurrencyList.get(
            currencyCode,
            locale.replaceAll('-', '_'),
          ),
        }
      } catch {
        // For currency translations which are not found in the library (e.g. ua), use English.
        return {
          ...curData,
          [currencyCode]: CurrencyList.get(currencyCode, 'en_US'),
        }
      }
    },
    {},
  )
  return { ...curList, [locale]: currencyData }
}, {}) as {
  [K in Locale]: {
    [K in supportedCurrencyCodeType]: Currency
  }
}

// One file per language: only the active one is downloaded
// (src/lib/currency.ts). Run `npm run prettier` afterwards.
fs.mkdirSync('src/lib/currency-data', { recursive: true })
for (const locale of locales) {
  fs.writeFileSync(
    `src/lib/currency-data/${locale}.json`,
    JSON.stringify(currencyList[locale], null, 2) + '\n',
  )
}
