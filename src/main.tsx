import '@/lib/zod-csp'

import { App } from '@/app/app'
import { ApplePwaSplash } from '@/app/apple-pwa-splash'
import '@/app/globals.css'
import { preloadRoute } from '@/app/routes'
import { ServiceWorkerRegistration } from '@/components/service-worker-registration'
import { ThemeProvider } from '@/components/theme-provider'
import { defaultLocale } from '@/i18n/locales'
import { loadLocale } from '@/i18n/messages'
import { LocaleProvider } from '@/i18n/provider'
import { getUserLocale } from '@/lib/locale'
import { RouterProvider } from '@/router'
import { TRPCProvider } from '@/trpc/client'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

async function start() {
  const root = document.getElementById('root')!
  // The page's code downloads while the language does.
  preloadRoute(window.location.pathname)
  // The language is known and its messages are loaded before anything
  // renders: no flash of another language, no raw message keys.
  const locale = await getUserLocale()
  document.documentElement.lang = locale
  const initial = await loadLocale(locale).catch((error) => {
    if (locale === defaultLocale) throw error
    return loadLocale(defaultLocale)
  })
  document.documentElement.lang = initial.locale

  createRoot(root).render(
    <StrictMode>
      <LocaleProvider initial={initial}>
        <ApplePwaSplash icon="/logo/512x512.png" color="#030712" />
        <ServiceWorkerRegistration />
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <TRPCProvider>
            <RouterProvider>
              <App />
            </RouterProvider>
          </TRPCProvider>
        </ThemeProvider>
      </LocaleProvider>
    </StrictMode>,
  )
}

start().catch((error) => {
  console.error(error)
  // Nothing can be translated here: the messages are what failed to load.
  const root = document.getElementById('root')
  if (!root || root.hasChildNodes()) return
  const message = document.createElement('p')
  message.style.cssText = 'margin:4rem auto;padding:0 1rem;text-align:center'
  message.textContent = 'The app could not be loaded. '
  const retry = document.createElement('a')
  retry.href = window.location.href
  retry.textContent = 'Try again'
  retry.style.textDecoration = 'underline'
  message.appendChild(retry)
  root.appendChild(message)
})
