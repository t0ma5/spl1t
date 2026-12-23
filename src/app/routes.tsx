/**
 * Every page of the app: its address, the chrome around it and its title.
 * The addresses are the ones the Next.js app had, so links, bookmarks and
 * home-screen icons keep working. public/_redirects must send each of them
 * to index.html (routes.test.ts checks it).
 *
 * Each page is loaded on demand, so opening the group list does not download
 * the expense form or the charts.
 */
import { importChunk } from '@/lib/chunk-reload'
import { getRuntimeFeatureFlags } from '@/lib/featureFlags'
import { useParams } from '@/router'
import { matchRoutes, type RouteParams } from '@/router/match'
import { ComponentType, lazy } from 'react'

/**
 * A part of the app in a file of its own, loaded when first shown. `preload`
 * starts the download earlier: for the page an address leads to, as soon as
 * the address is known, next to the group layout instead of after it.
 */
function page<Module, Props extends object>(
  load: () => Promise<Module>,
  pick: (module: Module) => ComponentType<Props>,
) {
  let loading: Promise<{ default: ComponentType<Props> }> | undefined
  const loadOnce = () =>
    (loading ??= importChunk(load).then((module) => ({
      default: pick(module),
    })))
  return Object.assign(lazy(loadOnce), {
    preload: () => void loadOnce().catch(() => {}),
  })
}

/** The header, tabs, PIN gate and data shared by the pages of one group. */
export const GroupLayout = page(
  () => import('./groups/[groupId]/layout.client'),
  (m) => m.GroupLayoutClient,
)

const HomePage = page(
  () => import('./page'),
  (m) => m.default,
)
const RecentGroupList = page(
  () => import('./groups/recent-group-list'),
  (m) => m.RecentGroupList,
)
const CreateGroup = page(
  () => import('./groups/create/create-group'),
  (m) => m.CreateGroup,
)
const GroupExpenses = page(
  () => import('./groups/[groupId]/expenses/page.client'),
  (m) => m.default,
)
const CreateExpenseForm = page(
  () => import('./groups/[groupId]/expenses/create-expense-form'),
  (m) => m.CreateExpenseForm,
)
const EditExpenseForm = page(
  () => import('./groups/[groupId]/expenses/edit-expense-form'),
  (m) => m.EditExpenseForm,
)
const Balances = page(
  () => import('./groups/[groupId]/balances/balances-and-reimbursements'),
  (m) => m.default,
)
const Activity = page(
  () => import('./groups/[groupId]/activity/page.client'),
  (m) => m.ActivityPageClient,
)
const GroupInformation = page(
  () => import('./groups/[groupId]/information/group-information'),
  (m) => m.default,
)
const Stats = page(
  () => import('./groups/[groupId]/stats/page.client'),
  (m) => m.TotalsPageClient,
)
const Recurring = page(
  () => import('./groups/[groupId]/recurring/page.client'),
  (m) => m.RecurringPageClient,
)
const RecurringSeries = page(
  () => import('./groups/[groupId]/recurring/[seriesId]/page.client'),
  (m) => m.RecurringSeriesPageClient,
)
const EditGroup = page(
  () => import('./groups/[groupId]/edit/edit-group'),
  (m) => m.EditGroup,
)

function GroupExpensesPage() {
  return (
    <GroupExpenses
      enableReceiptExtract={getRuntimeFeatureFlags().enableReceiptExtract}
    />
  )
}

function CreateExpensePage() {
  const { groupId } = useParams()
  return (
    <CreateExpenseForm
      groupId={groupId}
      runtimeFeatureFlags={getRuntimeFeatureFlags()}
    />
  )
}

function EditExpensePage() {
  const { groupId, expenseId } = useParams()
  return (
    <EditExpenseForm
      groupId={groupId}
      expenseId={expenseId}
      runtimeFeatureFlags={getRuntimeFeatureFlags()}
    />
  )
}

function InformationPage() {
  const { groupId } = useParams()
  return <GroupInformation groupId={groupId} />
}

function RecurringSeriesPage() {
  const { seriesId } = useParams()
  return <RecurringSeries seriesId={seriesId} />
}

export type AppRoute = {
  path: string
  /**
   * `home`: the page alone. `groups`: the narrow centred column. `group`:
   * that column with the group's header, tabs, PIN gate and data around it.
   */
  layout: 'home' | 'groups' | 'group'
  /** Message key of the page title; none shows the app's own title. */
  title?: string
} & (
  | { Page: ComponentType; preload: () => void }
  // Another address for the same page; the address bar is corrected.
  | { redirect: (params: RouteParams) => string }
)

export const routes: AppRoute[] = [
  { path: '/', layout: 'home', Page: HomePage, preload: HomePage.preload },
  {
    path: '/groups',
    layout: 'groups',
    title: 'Groups.recent',
    Page: RecentGroupList,
    preload: RecentGroupList.preload,
  },
  {
    path: '/groups/create',
    layout: 'groups',
    title: 'Groups.createGroup',
    Page: CreateGroup,
    preload: CreateGroup.preload,
  },
  {
    path: '/groups/:groupId',
    layout: 'group',
    redirect: ({ groupId }) =>
      `/groups/${encodeURIComponent(groupId)}/expenses`,
  },
  {
    path: '/groups/:groupId/expenses',
    layout: 'group',
    title: 'Expenses.title',
    Page: GroupExpensesPage,
    preload: GroupExpenses.preload,
  },
  {
    path: '/groups/:groupId/expenses/create',
    layout: 'group',
    title: 'ExpenseForm.Expense.create',
    Page: CreateExpensePage,
    preload: CreateExpenseForm.preload,
  },
  {
    path: '/groups/:groupId/expenses/:expenseId/edit',
    layout: 'group',
    title: 'ExpenseForm.Expense.edit',
    Page: EditExpensePage,
    preload: EditExpenseForm.preload,
  },
  {
    path: '/groups/:groupId/balances',
    layout: 'group',
    title: 'Balances.title',
    Page: Balances,
    preload: Balances.preload,
  },
  {
    path: '/groups/:groupId/activity',
    layout: 'group',
    title: 'Activity.title',
    Page: Activity,
    preload: Activity.preload,
  },
  {
    path: '/groups/:groupId/information',
    layout: 'group',
    title: 'Information.title',
    Page: InformationPage,
    preload: GroupInformation.preload,
  },
  {
    path: '/groups/:groupId/stats',
    layout: 'group',
    title: 'Stats.title',
    Page: Stats,
    preload: Stats.preload,
  },
  {
    path: '/groups/:groupId/recurring',
    layout: 'group',
    title: 'Recurring.title',
    Page: Recurring,
    preload: Recurring.preload,
  },
  {
    path: '/groups/:groupId/recurring/:seriesId',
    layout: 'group',
    title: 'Recurring.title',
    Page: RecurringSeriesPage,
    preload: RecurringSeries.preload,
  },
  {
    path: '/groups/:groupId/edit',
    layout: 'group',
    title: 'Settings.title',
    Page: EditGroup,
    preload: EditGroup.preload,
  },
]

/**
 * The route for an address. A redirect is resolved here and not by rendering
 * something that navigates: the page it leads to is shown at once, and the
 * group around it (its data, a typed PIN) is not torn down for one frame.
 */
export function resolveRoute(pathname: string, table: AppRoute[] = routes) {
  const match = matchRoutes(table, pathname)
  if (!match || !('redirect' in match.route)) return { match }
  const redirectTo = match.route.redirect(match.params)
  return { match: matchRoutes(table, redirectTo), redirectTo }
}

/** Start downloading what an address needs, before anything renders it. */
export function preloadRoute(pathname: string) {
  const route = resolveRoute(pathname).match?.route
  if (!route || !('Page' in route)) return
  if (route.layout === 'group') GroupLayout.preload()
  route.preload()
}
