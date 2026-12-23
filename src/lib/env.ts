/**
 * Settings of the UI build. They are read from VITE_* variables when Vite
 * builds or serves the app (.env.example lists them) and put into the bundle
 * as the constant below by vite.config.ts, which also checks them. Outside
 * Vite (tests, the API) every setting has its default.
 */
declare const __SPL1T_ENV__: Record<string, string | undefined> | undefined

const raw = typeof __SPL1T_ENV__ === 'undefined' ? {} : __SPL1T_ENV__

export const interpretEnvVarAsBool = (val: unknown): boolean => {
  if (typeof val !== 'string') return false
  return ['true', 'yes', '1', 'on'].includes(val.toLowerCase())
}

export const env = {
  /** Currency a new group starts with; empty means USD. */
  DEFAULT_CURRENCY_CODE: raw.VITE_DEFAULT_CURRENCY_CODE || undefined,
  // The AI features of upstream Spliit. The build refuses to run with either
  // set, so these are false in every build that exists.
  ENABLE_RECEIPT_EXTRACT: interpretEnvVarAsBool(
    raw.VITE_ENABLE_RECEIPT_EXTRACT,
  ),
  ENABLE_CATEGORY_EXTRACT: interpretEnvVarAsBool(
    raw.VITE_ENABLE_CATEGORY_EXTRACT,
  ),
}
