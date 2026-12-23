import { handleDocumentView } from '@/server/documents'
import { handleApi, type ApiEvent } from '@/server/handler'

// GET: one receipt photo, for someone who can open the group.
export const onRequest = (context: ApiEvent) =>
  handleApi(context, handleDocumentView)
