import { handleDocumentUpload } from '@/server/documents'
import { handleApi, type ApiEvent } from '@/server/handler'

// POST: upload one receipt photo of the group.
export const onRequest = (context: ApiEvent) =>
  handleApi(context, handleDocumentUpload)
