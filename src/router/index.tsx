/**
 * The app's router: the History API behind the few things the pages use
 * (`useRouter`, `usePathname`, `useSearchParams`, `useParams`, `Link`). The
 * names and behaviour follow next/navigation and next/link, which the app was
 * written against: every URL is the same as before.
 *
 * Written here rather than taken from a library because the need is small
 * (some fifteen fixed routes, see src/app/routes.tsx) and specific: a
 * navigation is a React transition, so the old page stays until the next
 * page's code has loaded, and scroll positions are kept per history entry.
 */
import {
  AnchorHTMLAttributes,
  MouseEvent,
  PropsWithChildren,
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react'
import { RouteParams, isExternalHref, withoutTrailingSlash } from './match'
import {
  getScrollPosition,
  restoreScrollPosition,
  saveScrollPosition,
  scrollToTopOrHash,
} from './scroll'

export type NavigateOptions = {
  /** False keeps the scroll position; the default starts the page at the top. */
  scroll?: boolean
}

export type AppRouter = {
  push: (href: string, options?: NavigateOptions) => void
  replace: (href: string, options?: NavigateOptions) => void
  back: () => void
  forward: () => void
  /** Data comes from the API through react-query: nothing to re-render. */
  refresh: () => void
  /** Kept for callers written against Next; pages are not prefetched. */
  prefetch: (href: string) => void
}

type RouterLocation = {
  pathname: string
  search: string
  hash: string
  /** Names the history entry: its scroll position is stored under it. */
  key: string
  /** How this entry was reached, which decides where the page scrolls. */
  action: 'load' | 'push' | 'replace' | 'pop'
  scroll: boolean
}

const RouterContext = createContext<AppRouter | null>(null)
const LocationContext = createContext<RouterLocation | null>(null)
const PendingContext = createContext(false)
const ParamsContext = createContext<RouteParams>({})

const STATE_KEY = 'spl1tKey'

function newKey() {
  return Math.random().toString(36).slice(2, 10)
}

function stateKey(): string | undefined {
  const state = window.history.state as Record<string, unknown> | null
  const key = state?.[STATE_KEY]
  return typeof key === 'string' ? key : undefined
}

/** Give the current history entry a key, keeping what else its state holds. */
function ensureKey(): string {
  const existing = stateKey()
  if (existing) return existing
  const key = newKey()
  window.history.replaceState(
    { ...(window.history.state ?? {}), [STATE_KEY]: key },
    '',
  )
  return key
}

function readLocation(
  action: RouterLocation['action'],
  scroll = true,
): RouterLocation {
  // One address per page: `/groups/` is shown, and stored, as `/groups`.
  const pathname = withoutTrailingSlash(window.location.pathname)
  if (pathname !== window.location.pathname) {
    window.history.replaceState(
      window.history.state,
      '',
      pathname + window.location.search + window.location.hash,
    )
  }
  return {
    pathname,
    search: window.location.search,
    hash: window.location.hash,
    key: ensureKey(),
    action,
    scroll,
  }
}

export function RouterProvider({ children }: PropsWithChildren) {
  const [location, setLocation] = useState(() => readLocation('load'))
  const [isPending, startTransition] = useTransition()
  // The entry the browser is on, which during a transition is already the
  // next one while `location` is still the page on screen.
  const activeKey = useRef(location.key)

  useEffect(() => {
    window.history.scrollRestoration = 'manual'

    const onPopState = () => {
      // The browser has moved, but nothing has scrolled yet: this is still
      // the position of the page being left.
      saveScrollPosition(activeKey.current)
      const next = readLocation('pop')
      activeKey.current = next.key
      startTransition(() => setLocation(next))
    }
    // A reload returns to the same entry, and so to the same position.
    const onPageHide = () => saveScrollPosition(activeKey.current)

    window.addEventListener('popstate', onPopState)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('popstate', onPopState)
      window.removeEventListener('pagehide', onPageHide)
    }
  }, [])

  // After the page for a new location is on screen.
  useLayoutEffect(() => {
    if (location.action === 'pop' || location.action === 'load') {
      const saved = getScrollPosition(location.key)
      if (saved) restoreScrollPosition(saved)
      else if (location.action === 'load' && location.hash)
        scrollToTopOrHash(location.hash)
    } else if (location.scroll) {
      scrollToTopOrHash(location.hash)
    }
  }, [location])

  const router = useMemo<AppRouter>(() => {
    const navigate = (
      href: string,
      replace: boolean,
      options: NavigateOptions = {},
    ) => {
      if (isExternalHref(href, window.location.origin)) {
        if (replace) window.location.replace(href)
        else window.location.assign(href)
        return
      }
      const url = new URL(href, window.location.href)
      const target = withoutTrailingSlash(url.pathname) + url.search + url.hash
      const current =
        window.location.pathname + window.location.search + window.location.hash
      saveScrollPosition(activeKey.current)
      // The address already shown gets no second history entry.
      const action = replace || target === current ? 'replace' : 'push'
      if (action === 'push') {
        const key = newKey()
        window.history.pushState({ [STATE_KEY]: key }, '', target)
        activeKey.current = key
      } else {
        window.history.replaceState(
          { ...(window.history.state ?? {}), [STATE_KEY]: activeKey.current },
          '',
          target,
        )
      }
      const next = readLocation(action, options.scroll !== false)
      startTransition(() => setLocation(next))
    }
    return {
      push: (href, options) => navigate(href, false, options),
      replace: (href, options) => navigate(href, true, options),
      back: () => window.history.back(),
      forward: () => window.history.forward(),
      refresh: () => {},
      prefetch: () => {},
    }
  }, [])

  return (
    <RouterContext.Provider value={router}>
      <LocationContext.Provider value={location}>
        <PendingContext.Provider value={isPending}>
          {children}
        </PendingContext.Provider>
      </LocationContext.Provider>
    </RouterContext.Provider>
  )
}

export function useRouter(): AppRouter {
  const router = useContext(RouterContext)
  if (!router) throw new Error('Missing RouterProvider.')
  return router
}

function useLocation(): RouterLocation {
  const location = useContext(LocationContext)
  if (!location) throw new Error('Missing RouterProvider.')
  return location
}

export function usePathname(): string {
  return useLocation().pathname
}

export function useSearchParams(): URLSearchParams {
  const { search } = useLocation()
  return useMemo(() => new URLSearchParams(search), [search])
}

/** True while a navigation waits for the next page's code. */
export function useNavigationPending(): boolean {
  return useContext(PendingContext)
}

/** The `:name` parts of the matched route (set by the app's route view). */
export function useParams<Params extends RouteParams = RouteParams>(): Params {
  return useContext(ParamsContext) as Params
}

export function RouteParamsProvider({
  params,
  children,
}: PropsWithChildren<{ params: RouteParams }>) {
  return (
    <ParamsContext.Provider value={params}>{children}</ParamsContext.Provider>
  )
}

export type LinkProps = Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  'href'
> & {
  href: string
  /** Replace the current history entry instead of adding one. */
  replace?: boolean
  scroll?: boolean
  /** Accepted for callers written against Next; nothing is ever prefetched. */
  prefetch?: boolean
}

/**
 * An `<a>` that navigates inside the app. The browser keeps every click it
 * handles better itself: another origin, a new tab or window, a download.
 */
export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { href, replace, scroll, prefetch: _prefetch, onClick, ...props },
  ref,
) {
  const router = useRouter()

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    const anchor = event.currentTarget
    if (anchor.target && anchor.target !== '_self') return
    if (anchor.hasAttribute('download')) return
    if (isExternalHref(href, window.location.origin)) return
    event.preventDefault()
    if (replace) router.replace(href, { scroll })
    else router.push(href, { scroll })
  }

  return <a ref={ref} href={href} onClick={handleClick} {...props} />
})
