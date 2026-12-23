import type { Config } from 'jest'

// Packages that ship ES modules only: Jest runs CommonJS, so these are
// compiled like the project's own files (superjson is tRPC's transformer,
// use-intl the translations).
const esmPackages = [
  'nanoid',
  'superjson',
  'copy-anything',
  'is-what',
  'use-intl',
  'intl-messageformat',
  '@formatjs',
  'tslib',
]

// Date-only values (expenseDate) are carried at UTC midnight. A host at UTC
// takes the passing side of the west-of-UTC grouping defect, so the suite is
// pinned to America/Los_Angeles (see jest.environment.ts).
const config: Config = {
  coverageProvider: 'v8',
  testEnvironment: '<rootDir>/jest.environment.ts',
  testEnvironmentOptions: { tz: 'America/Los_Angeles' },
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  // TypeScript and JSX are compiled by SWC, which also moves jest.mock()
  // calls above the imports.
  transform: {
    '^.+\\.(t|j|mj)sx?$': [
      '@swc/jest',
      {
        jsc: {
          parser: { syntax: 'typescript', tsx: true },
          transform: { react: { runtime: 'automatic' } },
          target: 'es2022',
        },
      },
    ],
  },
  transformIgnorePatterns: [`/node_modules/(?!(${esmPackages.join('|')})/)`],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '\\.css$': '<rootDir>/__mocks__/style.ts',
  },
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/dist/'],
  modulePathIgnorePatterns: [
    '<rootDir>/dist/',
    '<rootDir>/.wrangler/',
    // Other checkouts of this repo, with their own copies of every test.
    '<rootDir>/.claude/',
  ],
}

export default config
