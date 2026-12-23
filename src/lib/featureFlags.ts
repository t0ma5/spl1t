import { env } from './env'

/**
 * Flags of the build (NEXT_PUBLIC_*). Receipt photos stay off until the
 * API has a document store again (PORT.md step 5, R2).
 */
export function getRuntimeFeatureFlags() {
  return {
    enableExpenseDocuments: false,
    enableReceiptExtract: env.NEXT_PUBLIC_ENABLE_RECEIPT_EXTRACT,
    enableCategoryExtract: env.NEXT_PUBLIC_ENABLE_CATEGORY_EXTRACT,
  }
}

export type RuntimeFeatureFlags = ReturnType<typeof getRuntimeFeatureFlags>
