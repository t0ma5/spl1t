// Only while the Next app still serves the API (PORT.md step 1): give it the
// LOCAL D1 of wrangler.toml, the one `npm run db:migrate:local` fills. Pages
// Functions get the binding from the runtime and will not need this file.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  if (
    process.env.SPLI7_MEMORY_DB === '1' ||
    process.env.SPL1T_MEMORY_DB === '1'
  ) {
    return
  }
  const { getPlatformProxy } = await import('wrangler')
  // remoteBindings off: this must never reach the real database.
  const { env } = await getPlatformProxy<{ DB?: unknown }>({
    remoteBindings: false,
  })
  if (!env.DB) {
    throw new Error('wrangler.toml has no D1 binding named DB')
  }
  const { setD1Binding } = await import('@/lib/db/client')
  setD1Binding(env.DB as Parameters<typeof setD1Binding>[0])
}
