/**
 * The name users see: page titles, share texts, payment notes. The static
 * files that cannot import it (index.html through vite.config.ts, the
 * manifest, offline.html, 404.html) are checked against it by
 * static-files.test.ts.
 *
 * Storage keys, cache names and the PIN cookie keep their old `spli7` prefix:
 * renaming them would only lose what browsers have stored.
 */
export const APP_NAME = 'spl1t'

export const DEFAULT_TITLE = `${APP_NAME} · Share Expenses with Friends & Family`

/** "Expenses" becomes "Expenses · spl1t"; no page title gives the default. */
export function pageTitle(title?: string | null): string {
  return title ? `${title} · ${APP_NAME}` : DEFAULT_TITLE
}
