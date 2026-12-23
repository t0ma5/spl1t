import { handleApi, type ApiEvent } from '@/server/handler'
import { handleTrpc } from '@/server/trpc'

export const onRequest = (context: ApiEvent) => handleApi(context, handleTrpc)
