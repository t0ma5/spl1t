import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import {
  Link,
  RouteParamsProvider,
  RouterProvider,
  useParams,
  usePathname,
  useRouter,
  useSearchParams,
  type AppRouter,
} from './index'
import { resetScrollPositions } from './scroll'

let router: AppRouter

function Probe() {
  const current = useRouter()
  // Handed to the tests once rendered.
  useEffect(() => {
    router = current
  }, [current])
  const pathname = usePathname()
  const searchParams = useSearchParams()
  return (
    <div>
      <output data-testid="pathname">{pathname}</output>
      <output data-testid="search">{searchParams.toString()}</output>
    </div>
  )
}

function renderRouter(children?: React.ReactNode) {
  return render(
    <RouterProvider>
      <Probe />
      {children}
    </RouterProvider>,
  )
}

const pathname = () => screen.getByTestId('pathname').textContent
const scrollTo = jest.fn()

beforeEach(() => {
  window.history.replaceState(null, '', '/groups')
  sessionStorage.clear()
  resetScrollPositions()
  scrollTo.mockClear()
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo
})

describe('RouterProvider', () => {
  it('starts at the address of the page', () => {
    window.history.replaceState(null, '', '/groups/abc/expenses?ref=share')
    renderRouter()
    expect(pathname()).toBe('/groups/abc/expenses')
    expect(screen.getByTestId('search')).toHaveTextContent('ref=share')
  })

  it('shows `/groups/` as `/groups`', () => {
    window.history.replaceState(null, '', '/groups/')
    renderRouter()
    expect(pathname()).toBe('/groups')
    expect(window.location.pathname).toBe('/groups')
  })

  it('push adds a history entry and starts the page at the top', () => {
    renderRouter()
    const before = window.history.length
    act(() => router.push('/groups/abc/expenses/create?amount=12&to=p2'))
    expect(pathname()).toBe('/groups/abc/expenses/create')
    expect(screen.getByTestId('search')).toHaveTextContent('amount=12&to=p2')
    expect(window.location.search).toBe('?amount=12&to=p2')
    expect(window.history.length).toBe(before + 1)
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0)
  })

  it('push with scroll: false leaves the scroll position alone', () => {
    renderRouter()
    act(() => router.push('/groups/abc/stats', { scroll: false }))
    expect(pathname()).toBe('/groups/abc/stats')
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('replace changes the address without a new entry', () => {
    renderRouter()
    const before = window.history.length
    act(() => router.replace('/groups/abc/balances'))
    expect(pathname()).toBe('/groups/abc/balances')
    expect(window.history.length).toBe(before)
  })

  it('pushing the address already shown adds no second entry', () => {
    renderRouter()
    const before = window.history.length
    act(() => router.push('/groups'))
    expect(window.history.length).toBe(before)
  })

  it('back and forward follow the browser history', async () => {
    renderRouter()
    act(() => router.push('/groups/abc/expenses'))
    act(() => router.push('/groups/abc/stats'))

    act(() => router.back())
    await waitFor(() => expect(pathname()).toBe('/groups/abc/expenses'))
    act(() => router.forward())
    await waitFor(() => expect(pathname()).toBe('/groups/abc/stats'))
  })

  it('returns to the scroll position of an entry on Back', async () => {
    renderRouter()
    // The page is scrolled when the user leaves it.
    Object.defineProperty(window, 'scrollY', { value: 640, configurable: true })
    act(() => router.push('/groups/abc/expenses'))
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    scrollTo.mockClear()
    // jsdom lays nothing out: make the page tall enough to scroll there.
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      value: 5000,
      configurable: true,
    })

    act(() => router.back())
    await waitFor(() => expect(pathname()).toBe('/groups'))
    await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith(0, 640))
  })

  it('keeps a key per entry in the history state', () => {
    renderRouter()
    const first = window.history.state.spl1tKey
    expect(typeof first).toBe('string')
    act(() => router.push('/groups/abc/expenses'))
    expect(window.history.state.spl1tKey).not.toBe(first)
  })

  it('refresh and prefetch do nothing and do not throw', () => {
    renderRouter()
    expect(() => {
      router.refresh()
      router.prefetch('/groups')
    }).not.toThrow()
    expect(pathname()).toBe('/groups')
  })
})

describe('Link', () => {
  it('navigates inside the app without loading a page', () => {
    renderRouter(<Link href="/groups/create">Create</Link>)
    const link = screen.getByRole('link', { name: 'Create' })
    expect(link).toHaveAttribute('href', '/groups/create')
    // Not prevented means the browser would load the page: jsdom cannot.
    expect(fireEvent.click(link)).toBe(false)
    expect(pathname()).toBe('/groups/create')
  })

  it('replaces the entry with `replace`', () => {
    renderRouter(
      <Link href="/groups/create" replace>
        Create
      </Link>,
    )
    const before = window.history.length
    fireEvent.click(screen.getByRole('link'))
    expect(pathname()).toBe('/groups/create')
    expect(window.history.length).toBe(before)
  })

  it('leaves modified clicks, new tabs and downloads to the browser', () => {
    renderRouter(
      <>
        <Link href="/groups/a">plain</Link>
        <Link href="/groups/b" target="_blank">
          blank
        </Link>
        <Link href="/groups/c" download>
          download
        </Link>
      </>,
    )
    const plain = screen.getByRole('link', { name: 'plain' })
    // Each of these returns true: the default action was not prevented.
    expect(fireEvent.click(plain, { ctrlKey: true })).toBe(true)
    expect(fireEvent.click(plain, { metaKey: true })).toBe(true)
    expect(fireEvent.click(plain, { shiftKey: true })).toBe(true)
    expect(fireEvent.click(plain, { button: 1 })).toBe(true)
    expect(fireEvent.click(screen.getByRole('link', { name: 'blank' }))).toBe(
      true,
    )
    expect(
      fireEvent.click(screen.getByRole('link', { name: 'download' })),
    ).toBe(true)
    expect(pathname()).toBe('/groups')
  })

  it('leaves links to other sites to the browser', () => {
    renderRouter(<Link href="https://github.com/t0ma5/spli7">GitHub</Link>)
    expect(fireEvent.click(screen.getByRole('link'))).toBe(true)
    expect(pathname()).toBe('/groups')
  })

  it('runs its own onClick first and respects preventDefault', () => {
    const onClick = jest.fn((event: React.MouseEvent) => event.preventDefault())
    renderRouter(
      <Link href="/groups/create" onClick={onClick}>
        Create
      </Link>,
    )
    fireEvent.click(screen.getByRole('link'))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(pathname()).toBe('/groups')
  })

  it('passes anchor attributes and the ref through', () => {
    const ref = { current: null as HTMLAnchorElement | null }
    renderRouter(
      <Link ref={ref} href="/groups" className="button" title="Groups" prefetch>
        Groups
      </Link>,
    )
    const link = screen.getByRole('link')
    expect(ref.current).toBe(link)
    expect(link).toHaveClass('button')
    expect(link).toHaveAttribute('title', 'Groups')
    expect(link).not.toHaveAttribute('prefetch')
  })
})

describe('useParams', () => {
  it('reads the parameters of the matched route', () => {
    function Page() {
      const { groupId } = useParams()
      return <p>{groupId}</p>
    }
    render(
      <RouteParamsProvider params={{ groupId: 'g42' }}>
        <Page />
      </RouteParamsProvider>,
    )
    expect(screen.getByText('g42')).toBeInTheDocument()
  })
})
