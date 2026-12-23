import type { Config } from 'jest'
import nextJest from 'next/jest.js'

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files in your test environment
  dir: './',
})

// Date-only values (expenseDate) are carried at UTC midnight. A host at UTC
// takes the passing side of the west-of-UTC grouping defect, so the suite is
// pinned to America/Los_Angeles (see jest.environment.ts).
const config: Config = {
  coverageProvider: 'v8',
  testEnvironment: '<rootDir>/jest.environment.ts',
  testEnvironmentOptions: { tz: 'America/Los_Angeles' },
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  modulePathIgnorePatterns: [
    '<rootDir>/.next/',
    '<rootDir>/.open-next/',
    // Other checkouts of this repo, with their own copies of every test.
    '<rootDir>/.claude/',
  ],
}

// ESM-only packages the API tests load (superjson is tRPC's transformer).
// next/jest puts its own "ignore node_modules" pattern first, so the list is
// set after it built the config.
const esmPackages = ['nanoid', 'superjson', 'copy-anything', 'is-what']

const jestConfig = async () => ({
  ...(await createJestConfig(config)()),
  transformIgnorePatterns: [
    `/node_modules/(?!(${esmPackages.join('|')})/)`,
    '^.+\\.module\\.(css|sass|scss)$',
  ],
})

export default jestConfig
