import { env } from './env'

/**
 * Flags of the build (VITE_*, see env.ts). Receipt photos are on: the API
 * keeps them in R2. A deployment without the RECEIPTS bucket refuses the
 * upload, and the form says that it failed.
 */
export function getRuntimeFeatureFlags() {
  return {
    enableExpenseDocuments: true,
    enableReceiptExtract: env.ENABLE_RECEIPT_EXTRACT,
    enableCategoryExtract: env.ENABLE_CATEGORY_EXTRACT,
  }
}

export type RuntimeFeatureFlags = ReturnType<typeof getRuntimeFeatureFlags>
