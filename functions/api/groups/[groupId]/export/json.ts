import { handleExportJson } from '@/server/export'
import { handleApi, type ApiEvent } from '@/server/handler'

export const onRequest = (context: ApiEvent) =>
  handleApi(context, handleExportJson)
