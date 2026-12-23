import { handleHealth, type ApiEvent } from '@/server/handler'

// Readiness: can the API serve requests? Checks the database and the config.
export const onRequest = (context: ApiEvent) =>
  handleHealth(context, 'readiness')
