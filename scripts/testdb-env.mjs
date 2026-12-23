// The contents of .env.testdb.local, kept apart from test-db.mjs so it can be
// tested without the Turso API.
//
// spli7-test is a copy of live data, so its expense_documents rows name the
// LIVE receipt photos. With the live Blob credentials, deleting an expense or
// a group in the copy would delete those photos for real. `next dev` fills
// every variable that is absent from the environment from .env.local, which
// holds the live credentials, but leaves a variable that is present and empty
// alone. So the keys are written empty, not left out. With them empty,
// documentsConfigured() in src/lib/documents.ts is false: no upload, no
// serving, no deletion and no backup.
export const BLOB_KEYS = [
  'BLOB_READ_WRITE_TOKEN',
  'BLOB_STORE_ID',
  'VERCEL_OIDC_TOKEN',
]

// Same secrets as local dev so PIN cookies and cron calls work.
const KEPT_KEYS = ['PIN_SECRET', 'CRON_SECRET', 'NEXT_PUBLIC_BASE_URL']

export function testDbEnvFile({ hostname, jwt, env }) {
  return [
    '# spli7-test (copy of live data). Written by scripts/test-db.mjs.',
    `TURSO_DATABASE_URL=libsql://${hostname}`,
    `TURSO_AUTH_TOKEN=${jwt}`,
    ...KEPT_KEYS.filter((key) => env[key]).map((key) => `${key}=${env[key]}`),
    '# Receipts and backups are off: the copy must never reach the live Blob',
    '# store. Keep these keys, empty; without them Next reads .env.local.',
    ...BLOB_KEYS.map((key) => `${key}=`),
    'NEXT_PUBLIC_ENABLE_EXPENSE_DOCUMENTS=false',
    '',
  ].join('\n')
}
