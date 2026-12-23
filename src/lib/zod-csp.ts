import { config } from 'zod/v4/core'

// zod speeds up object schemas with generated code and first probes whether
// `new Function` is allowed. The app's Content-Security-Policy forbids it
// (no 'unsafe-eval'), and even the caught probe is reported as a violation.
// Imported first by main.tsx, before any schema parses.
config({ jitless: true })
