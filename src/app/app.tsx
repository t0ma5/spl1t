import RootError from '@/app/error'
import GroupError from '@/app/groups/[groupId]/error'
import NotFound from '@/app/groups/not-found'
import { DailyLimitNotice } from '@/components/daily-limit-notice'
import { ErrorBoundary } from '@/components/error-boundary'
import { ProgressBar } from '@/components/progress-bar'
import { SiteHeader } from '@/components/site-header'
import { Toaster } from '@/components/ui/toaster'
import { pageTitle } from '@/lib/app-name'
import { RouteParamsProvider, usePathname, useRouter } from '@/router'
import {
  PropsWithChildren,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
} from 'react'
import { useTranslations } from 'use-intl'
import { GroupLayout, preloadRoute, resolveRoute } from './routes'

/** "Expenses · spl1t" in the tab; the group layout adds the group's name. */
function PageTitle({ messageKey }: { messageKey?: string }) {
  const t = useTranslations()
  const title = pageTitle(messageKey ? t(messageKey) : null)
  useEffect(() => {
    document.title = title
  }, [title])
  return null
}

function GroupsLayout({ children }: PropsWithChildren) {
  return (
    <Suspense>
      <main className="flex-1 max-w-screen-md w-full mx-auto px-4 py-6 flex flex-col gap-6">
        {children}
      </main>
    </Suspense>
  )
}

function RouteView({ pathname }: { pathname: string }) {
  const router = useRouter()
  const { match, redirectTo } = useMemo(
    () => resolveRoute(pathname),
    [pathname],
  )

  useLayoutEffect(() => {
    if (redirectTo) router.replace(redirectTo)
  }, [router, redirectTo])

  // The layout and the page are separate files: ask for both at once.
  preloadRoute(pathname)

  if (!match || !('Page' in match.route)) {
    // An address under /groups that is no page (or, in development, any
    // unknown address: Cloudflare Pages answers those with 404.html).
    return (
      <GroupsLayout>
        <PageTitle />
        <NotFound />
      </GroupsLayout>
    )
  }

  const { route, params } = match
  const page = (
    <>
      <PageTitle messageKey={route.title} />
      <route.Page />
    </>
  )

  return (
    <RouteParamsProvider params={params}>
      {route.layout === 'home' ? (
        <Suspense>{page}</Suspense>
      ) : route.layout === 'groups' ? (
        <GroupsLayout>{page}</GroupsLayout>
      ) : (
        <GroupsLayout>
          {/* A key: another group is another layout, not this one updated. */}
          <GroupLayout key={params.groupId} groupId={params.groupId}>
            <ErrorBoundary screen={GroupError} resetKey={pathname}>
              {/* The group's header stays while a page's code loads. */}
              <Suspense>{page}</Suspense>
            </ErrorBoundary>
          </GroupLayout>
        </GroupsLayout>
      )}
    </RouteParamsProvider>
  )
}

export function App() {
  const pathname = usePathname()
  return (
    <>
      <ProgressBar />
      <SiteHeader />

      <div className="pt-16 flex-1 flex flex-col">
        <ErrorBoundary screen={RootError} resetKey={pathname}>
          <RouteView pathname={pathname} />
        </ErrorBoundary>
      </div>

      <DailyLimitNotice />
      <Toaster />
    </>
  )
}
