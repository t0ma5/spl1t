/**
 * @jest-environment node
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// scripts/*.mjs are ES modules, which Jest does not load here; a child Node
// process does. No network and no real env file is involved.
function generated(env: Record<string, string>) {
  const script = `
    import { parseEnv } from 'node:util'
    import { BLOB_KEYS, testDbEnvFile } from './scripts/testdb-env.mjs'
    const text = testDbEnvFile({
      hostname: 'spli7-test-org.turso.io',
      jwt: 'test-jwt',
      env: JSON.parse(process.env.FAKE_ENV),
    })
    console.log(JSON.stringify({ keys: BLOB_KEYS, text, parsed: parseEnv(text) }))
  `
  const out = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      cwd: process.cwd(),
      env: { ...process.env, FAKE_ENV: JSON.stringify(env) },
      encoding: 'utf8',
    },
  )
  return JSON.parse(out) as {
    keys: string[]
    text: string
    parsed: Record<string, string>
  }
}

describe('test database env file', () => {
  const live = {
    PIN_SECRET: 'pin-secret',
    CRON_SECRET: 'cron-secret',
    BLOB_READ_WRITE_TOKEN: 'live-blob-token',
    BLOB_STORE_ID: 'live-store-id',
    VERCEL_OIDC_TOKEN: 'live-oidc-token',
    NEXT_PUBLIC_ENABLE_EXPENSE_DOCUMENTS: 'true',
  }

  it('defines every Blob key as empty, so Next cannot fill it from .env.local', () => {
    const { keys, text, parsed } = generated(live)
    expect(keys).toEqual([
      'BLOB_READ_WRITE_TOKEN',
      'BLOB_STORE_ID',
      'VERCEL_OIDC_TOKEN',
    ])
    for (const key of keys) {
      // Present and empty: @next/env only fills keys that are undefined.
      expect(parsed[key]).toBe('')
    }
    expect(text).not.toContain('live-')
    expect(parsed.NEXT_PUBLIC_ENABLE_EXPENSE_DOCUMENTS).toBe('false')
  })

  it('points at the test database and keeps the local secrets', () => {
    const { parsed } = generated(live)
    expect(parsed.TURSO_DATABASE_URL).toBe('libsql://spli7-test-org.turso.io')
    expect(parsed.TURSO_AUTH_TOKEN).toBe('test-jwt')
    expect(parsed.PIN_SECRET).toBe('pin-secret')
    expect(parsed.CRON_SECRET).toBe('cron-secret')
  })

  it('dev:testdb blanks the Blob keys itself, so an old env file is safe too', () => {
    const { keys } = generated({})
    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> }
    const blank = /--blank=(\S+)/.exec(pkg.scripts['dev:testdb'])?.[1] ?? ''
    expect(blank.split(',').sort()).toEqual([...keys].sort())
  })
})
