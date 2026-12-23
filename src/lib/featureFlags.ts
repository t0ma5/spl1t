import { env } from './env'

/**
 * Flags of the build (VITE_*, see env.ts). Receipt photos stay off until the
 * API has a document store again (PORT.md step 5, R2).
 */
export function getRuntimeFeatureFlags() {
  return {
    enableExpenseDocuments: false,
    enableReceiptExtract: env.ENABLE_RECEIPT_EXTRACT,
    enableCategoryExtract: env.ENABLE_CATEGORY_EXTRACT,
  }
}

export type RuntimeFeatureFlags = ReturnType<typeof getRuntimeFeatureFlags>
