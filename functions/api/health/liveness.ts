import { handleHealth, type ApiEvent } from '@/server/handler'

// Liveness: the Function runs. No database read.
export const onRequest = (context: ApiEvent) =>
  handleHealth(context, 'liveness')
