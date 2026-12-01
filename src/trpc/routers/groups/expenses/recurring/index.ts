import { createTRPCRouter } from '@/trpc/init'
import { getRecurringExpenseSeriesProcedure } from '@/trpc/routers/groups/expenses/recurring/get.procedure'
import { listRecurringExpenseSeriesProcedure } from '@/trpc/routers/groups/expenses/recurring/list.procedure'
import { stopRecurringExpenseProcedure } from '@/trpc/routers/groups/expenses/recurring/stop.procedure'

// Nested under groups.expenses, so the invalidation the expense forms
// already do also refreshes the Recurring tab.
export const groupExpensesRecurringRouter = createTRPCRouter({
  list: listRecurringExpenseSeriesProcedure,
  get: getRecurringExpenseSeriesProcedure,
  stop: stopRecurringExpenseProcedure,
})
