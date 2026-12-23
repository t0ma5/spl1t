import { handleExchangeRates } from '@/server/exchange-rates'
import { handleApi, type ApiEvent } from '@/server/handler'

export const onRequest = (context: ApiEvent) =>
  handleApi(context, handleExchangeRates)
