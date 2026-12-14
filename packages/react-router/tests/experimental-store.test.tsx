import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import { flushSync } from 'react-dom'
import { renderToString } from 'react-dom/server'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  Link,
  Outlet,
  RouterContextProvider,
  RouterProvider as StandardProvider,
  createControlledPromise,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useLoaderData,
  useLocation,
  useMatch,
  useMatches,
  useRouterState,
} from '../src'
import { RouterProvider } from '../src/experimental'

declare module '@tanstack/history' {
  interface HistoryState {
    presentationLabel?: string
  }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// Let act flush the render before awaiting the router's commit acknowledgement.
async function navigateAndCommit(start: () => Promise<void>) {
  let navigation!: Promise<void>
  await act(async () => {
    navigation = start()
  })
  await navigation
}

function Hash() {
  return <b>{useLocation().hash}</b>
}

test('server rendering does not require the experimental React store', async () => {
  const root = createRootRoute({
    loader: () => ({ name: 'server' }),
    component: () => <b>{root.useLoaderData({ select: (d) => d.name })}</b>,
  })
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ['/'] }),
    isServer: true,
  })
  await router.load()
  expect(renderToString(<RouterProvider router={router} />)).toContain(
    '<b>server</b>',
  )
})

const hasStore = 'unstable_createStore' in React

test('an unmounted provider releases headless navigation', async () => {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <b>Ready</b> }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  const { unmount } = render(<StandardProvider router={router} />)
  expect(screen.getByText('Ready')).toBeVisible()
  unmount()
  const rendered = vi.fn()
  const off = router.subscribe('onRendered', rendered)
  try {
    await router.navigate({ to: '/', hash: 'next' })
    expect(router.state.resolvedLocation?.hash).toBe('next')
    expect(rendered).not.toHaveBeenCalled()
  } finally {
    off()
  }
})

describe.each([
  { name: 'standard', Provider: StandardProvider },
  { name: 'experimental', Provider: RouterProvider },
])('$name provider', ({ name, Provider }) => {
  test.skipIf(name === 'experimental' && !hasStore).each([false, true])(
    'the pending minimum starts when a late outlet mounts (preloaded: %s)',
    async (warm) => {
      const gate = createControlledPromise<void>()
      let show!: (visible: boolean) => void
      let block = !warm
      const router = createRouter({
        routeTree: createRootRoute({
          loader: () => (block ? gate : undefined),
          pendingMs: 0,
          pendingMinMs: 100,
          pendingComponent: () => <i>Waiting</i>,
          component: () => <b>Ready</b>,
        }),
        history: createMemoryHistory({ initialEntries: ['/'] }),
        InnerWrap({ children }) {
          const [visible, setVisible] = React.useState(warm)
          show = setVisible
          return visible ? children : null
        },
      })
      if (warm) {
        await router.load()
      }
      render(<Provider router={router} />)
      act(() => show(false))
      block = true
      vi.useFakeTimers()
      let loading!: Promise<void>
      try {
        await act(async () => {
          loading = warm
            ? router.invalidate({ forcePending: true })
            : router.load()
          await vi.advanceTimersByTimeAsync(200)
        })
        expect(screen.queryByText('Waiting')).toBeNull()
        await act(async () => {
          show(true)
        })
        expect(screen.getByText('Waiting')).toBeVisible()
        await act(async () => {
          gate.resolve()
          await vi.advanceTimersByTimeAsync(99)
        })
        expect(screen.getByText('Waiting')).toBeVisible()
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1)
        })
        await loading
        expect(screen.getByText('Ready')).toBeVisible()
      } finally {
        gate.resolve()
      }
    },
  )
})

describe.skipIf(!hasStore)(
  'experimental store presenter',
  () => {
    test('links and selected locations agree at client mount and pending reveal', async () => {
      const gate = createControlledPromise<void>()
      const root = createRootRoute()
      const home = createRoute({ getParentRoute: () => root, path: '/' })
      const seen: Array<string> = []
      function record() {
        const link = screen.getByRole('link')
        seen.push(`${link.textContent}:${link.getAttribute('aria-current')}`)
      }
      const next = createRoute({
        getParentRoute: () => root,
        path: '/next',
        loader: () => gate,
        pendingMs: 0,
        pendingMinMs: 0,
        pendingComponent: function Pending() {
          React.useLayoutEffect(record, [])
          return <i>Waiting</i>
        },
      })
      const router = createRouter({
        routeTree: root.addChildren([home, next]),
        history: createMemoryHistory({ initialEntries: ['/#here'] }),
        InnerWrap({ children }) {
          const href = useLocation({ select: (location) => location.href })
          const path = useRouterState({ select: (s) => s.location.pathname })
          return (
            <>
              <Link to="/" hash="here" activeOptions={{ includeHash: true }}>
                {`${href}:${path}`}
              </Link>
              {children}
            </>
          )
        },
      })
      await router.load()
      const off = router.subscribe('onRendered', record)
      let navigation!: Promise<void>
      try {
        render(<RouterProvider router={router} />)
        expect(seen).toEqual(['/#here:/:page'])
        await act(async () => {
          navigation = router.navigate({ to: '/next' })
        })
        expect(await screen.findByText('Waiting')).toBeVisible()
        expect(seen).toEqual(['/#here:/:page', '/next:/next:null'])
      } finally {
        off()
        await act(async () => {
          gate.resolve()
        })
      }
      await navigation
    })

    test('delayed hydration preserves IDs and only rerenders matching hash links', async () => {
      const gate = createControlledPromise<void>()
      let ready = true
      const active = vi.fn(({ isActive }: { isActive: boolean }) =>
        String(isActive),
      )
      const inactive = vi.fn(() => 'other')
      function Links() {
        const id = React.useId()
        if (!ready) {
          throw gate
        }
        return (
          <div>
            <span>{id}</span>
            <Link to="/" hash="here" activeOptions={{ includeHash: true }}>
              {active}
            </Link>
            <Link to="/" hash="other" activeOptions={{ includeHash: true }}>
              {inactive}
            </Link>
          </div>
        )
      }
      function app(isServer: boolean) {
        return createRouter({
          routeTree: createRootRoute(),
          InnerWrap: () => (
            <React.Suspense fallback={null}>
              <Links />
            </React.Suspense>
          ),
          history: createMemoryHistory({
            initialEntries: [isServer ? '/' : '/#here'],
          }),
          isServer,
        })
      }
      const server = app(true)
      const client = app(false)
      await server.load()
      await client.load()
      const container = document.createElement('div')
      document.body.appendChild(container)
      container.innerHTML = renderToString(<RouterProvider router={server} />)
      const first = container.querySelector('a')
      const serverId = container.querySelector('span')!.textContent
      active.mockClear()
      inactive.mockClear()
      ready = false
      render(<RouterProvider router={client} />, { container, hydrate: true })
      expect(active).not.toHaveBeenCalled()
      await act(async () => {
        ready = true
        gate.resolve()
      })
      await waitFor(() => expect(first).toHaveAttribute('aria-current', 'page'))
      expect(container.querySelector('a')).toBe(first)
      expect(container.querySelector('span')!.textContent).toBe(serverId)
      expect(active.mock.calls.map(([state]) => state.isActive)).toEqual([
        false,
        true,
      ])
      expect(inactive).toHaveBeenCalledOnce()
    })

    test('a provider handoff during onLoad acknowledges only the rendered destination', async () => {
      const router = createRouter({
        routeTree: createRootRoute({ component: Hash }),
        history: createMemoryHistory({ initialEntries: ['/#A'] }),
      })
      await router.load()
      const { container, rerender, unmount } = render(
        <StandardProvider router={router} />,
      )
      const seen: Array<string | null> = []
      const stop = router.subscribe('onRendered', () => {
        seen.push(container.textContent)
      })
      const transfer = router.subscribe('onLoad', () => {
        flushSync(() => rerender(<RouterProvider router={router} />))
      })
      try {
        await navigateAndCommit(() => router.navigate({ to: '/', hash: 'B' }))
        expect(seen).toEqual(['B'])
        transfer()
        unmount()
        await router.navigate({ to: '/', hash: 'C' })
        expect(router.state.status).toBe('idle')
        expect(seen).toEqual(['B'])
      } finally {
        transfer()
        stop()
      }
    })

    test('StrictMode preserves the mount receipt when a preloaded root suspends', async () => {
      const gate = createControlledPromise<void>()
      const router = createRouter({
        routeTree: createRootRoute({
          wrapInSuspense: false,
          component: () => {
            if (gate.status === 'pending') {
              throw gate
            }
            return <b>Ready</b>
          },
        }),
        history: createMemoryHistory({ initialEntries: ['/'] }),
      })
      await router.load()
      const rendered = vi.fn()
      const off = router.subscribe('onRendered', rendered)
      try {
        render(
          <React.StrictMode>
            <RouterProvider router={router} />
          </React.StrictMode>,
        )
        expect(rendered).not.toHaveBeenCalled()
        await act(async () => {
          gate.resolve()
        })
        expect(await screen.findByText('Ready')).toBeVisible()
        expect(rendered).toHaveBeenCalledOnce()
      } finally {
        off()
        gate.resolve()
      }
    })

    test.each(['fields', 'selectors'] as const)(
      '%s acknowledges fresh data when a background refresh finishes before the first reveal',
      async (mode) => {
        const gate = createControlledPromise<void>()
        const refresh = createControlledPromise<string>()
        let cached = true
        const root = createRootRoute({
          loader: () => (cached ? 'cached' : refresh),
          component: function Page() {
            const value = root.useLoaderData()
            if (gate.status === 'pending') {
              throw gate
            }
            return <b>{value}</b>
          },
        })
        const router = createRouter({
          routeTree: root,
          history: createMemoryHistory(),
        })
        await router.load()
        cached = false
        await router.invalidate()
        const seen: Array<string | null> = []
        const off = router.subscribe('onRendered', () => {
          seen.push(screen.queryByText('fresh')?.textContent ?? null)
        })
        try {
          render(<RouterProvider router={router} mode={mode} />)
          await act(async () => {
            refresh.resolve('fresh')
            await vi.waitFor(() =>
              expect(router.state.matches[0]?.loaderData).toBe('fresh'),
            )
          })
          expect(seen).toEqual([])
          await act(() => gate.resolve())
          expect(screen.getByText('fresh')).toBeVisible()
          expect(seen).toEqual(['fresh'])
        } finally {
          off()
          gate.resolve()
          refresh.resolve('fresh')
        }
      },
    )

    test('a blocked successor does not undo refreshed data at first reveal', async () => {
      const reveal = createControlledPromise<void>()
      const refresh = createControlledPromise<string>()
      const started = createControlledPromise<void>()
      const enter = createControlledPromise<void>()
      const attempted = vi.fn()
      const root = createRootRoute({
        loader: vi.fn().mockReturnValueOnce('cached').mockReturnValue(refresh),
        component: function Page() {
          const value = root.useLoaderData()
          if (reveal.status === 'pending') {
            throw reveal
          }
          return <b>{value}</b>
        },
      })
      function Reader() {
        const value = root.useLoaderData()
        if (value === 'fresh' && reveal.status === 'pending') {
          attempted()
          throw reveal
        }
        return <i>{value}</i>
      }
      const next = createRoute({
        getParentRoute: () => root,
        path: 'next',
        beforeLoad: () => {
          started.resolve()
          return enter
        },
      })
      const router = createRouter({
        routeTree: root.addChildren([next]),
        history: createMemoryHistory(),
        defaultPendingMs: Infinity,
        InnerWrap: ({ children }) => (
          <>
            <React.Suspense fallback="Waiting">
              <Reader />
            </React.Suspense>
            {children}
          </>
        ),
      })
      await router.load()
      await router.invalidate()
      const seen: Array<string> = []
      const off = router.subscribe('onRendered', ({ toLocation }) => {
        seen.push(toLocation.pathname)
      })
      let navigation!: Promise<void>
      try {
        const { container } = render(<RouterProvider router={router} />)
        await act(() => refresh.resolve('fresh'))
        await waitFor(() => expect(attempted).toHaveBeenCalled())
        await act(async () => {
          navigation = router.navigate({ to: '/next' })
          await started
        })
        await act(() => reveal.resolve())
        expect(container.textContent).toBe('freshfresh')
        expect(seen).toEqual(['/'])
        await act(() => enter.resolve())
        await navigation
        expect(seen).toEqual(['/', '/next'])
      } finally {
        off()
        enter.resolve()
        reveal.resolve()
        refresh.resolve('fresh')
      }
    })

    test.each(['fields', 'selectors'] as const)(
      '%s calls match and field selectors on the original options object',
      async (mode) => {
        const root = createRootRoute({
          loader: () => 'data',
          component: function Page() {
            const options = {
              from: root.id,
              select(): string {
                return this === options ? 'bound' : 'unbound'
              },
            }
            const field = {
              from: root.id,
              structuralSharing: true,
              select(): string {
                return this === field ? 'bound' : 'unbound'
              },
            }
            return <b>{`${useMatch(options)}:${useLoaderData(field)}`}</b>
          },
        })
        const router = createRouter({
          routeTree: root,
          history: createMemoryHistory(),
        })
        await router.load()
        render(<RouterProvider router={router} mode={mode} />)
        expect(screen.getByText('bound:bound')).toBeVisible()
      },
    )

    test('an InnerWrap that withholds its children can still navigate using the displayed link', async () => {
      const router = createRouter({
        routeTree: createRootRoute({ component: () => <b>Ready</b> }),
        history: createMemoryHistory({ initialEntries: ['/#A'] }),
        InnerWrap({ children }) {
          const hash = useLocation().hash
          return (
            <>
              <Link to="/" hash={(prev) => `${prev}-next`}>
                {hash}
              </Link>
              {hash === 'B-next' && children}
            </>
          )
        },
      })
      await router.load()
      render(<RouterProvider router={router} />)
      await navigateAndCommit(() => router.navigate({ to: '/', hash: 'B' }))
      const link = await screen.findByRole('link', { name: 'B' })
      expect(link).toHaveAttribute('href', '/#B-next')
      fireEvent.click(link)
      expect(await screen.findByText('Ready')).toBeVisible()
    })

    test('an outlet attached during onResolved acknowledges the destination DOM', async () => {
      let show!: (value: boolean) => void
      const gate = createControlledPromise<void>()
      const attempted = vi.fn()
      function Page() {
        const hash = useLocation().hash
        const stateHash = useRouterState({ select: (s) => s.location.hash })
        return <b>{`${hash}:${stateHash}`}</b>
      }
      function Reader() {
        const hash = useLocation({ select: (location) => location.hash })
        if (hash === 'B' && gate.status === 'pending') {
          attempted()
          throw gate
        }
        return <i>{hash}</i>
      }
      const router = createRouter({
        routeTree: createRootRoute({ component: Page }),
        history: createMemoryHistory({ initialEntries: ['/#A'] }),
        InnerWrap({ children }) {
          const [visible, setVisible] = React.useState(true)
          const path = useRouterState({ select: (s) => s.location.pathname })
          show = setVisible
          return (
            <>
              {path}
              <React.Suspense fallback="Waiting">
                <Reader />
              </React.Suspense>
              {visible && children}
            </>
          )
        },
      })
      await router.load()
      const { container } = render(<RouterProvider router={router} />)
      act(() => show(false))
      const seen: Array<string | null> = []
      const reveal = router.subscribe('onResolved', () => {
        flushSync(() => show(true))
      })
      const stop = router.subscribe('onRendered', () => {
        seen.push(container.textContent)
      })
      try {
        await navigateAndCommit(() => router.navigate({ to: '/', hash: 'B' }))
        await waitFor(() => expect(attempted).toHaveBeenCalled())
        expect(container.textContent).toBe('/AA:A')
        expect(seen).toEqual([])
        await act(async () => {
          gate.resolve()
        })
        expect(seen).toEqual(['/BB:B'])
      } finally {
        gate.resolve()
        reveal()
        stop()
      }
    })

    test('a late outlet shows the last resolved route while the next load is blocked', async () => {
      const gate = createControlledPromise<void>()
      const started = createControlledPromise<void>()
      let reveal!: () => void
      const root = createRootRoute()
      const item = createRoute({
        getParentRoute: () => root,
        path: '/$id',
        loader: ({ params }) => {
          if (params.id === 'B') {
            started.resolve()
            return gate
          }
          return undefined
        },
        component: function Item() {
          return (
            <Link to="." params={true}>
              {item.useParams().id}:{useLocation().href}
            </Link>
          )
        },
      })
      const router = createRouter({
        routeTree: root.addChildren([item]),
        history: createMemoryHistory({ initialEntries: ['/A'] }),
        defaultPendingMs: Infinity,
        InnerWrap({ children }) {
          const [show, setShow] = React.useState(false)
          reveal = () => setShow(true)
          return show ? children : null
        },
      })
      render(<RouterProvider router={router} />)
      await navigateAndCommit(() => router.load())
      let navigation!: Promise<void>
      await act(async () => {
        navigation = router.navigate({ to: '/$id', params: { id: 'B' } })
        await started
      })
      try {
        act(reveal)
        expect(screen.getByRole('link')).toHaveTextContent('A:/A')
        expect(screen.getByRole('link')).toHaveAttribute('href', '/A')
      } finally {
        await act(async () => {
          gate.resolve()
        })
      }
      await navigation
      expect(screen.getByRole('link')).toHaveTextContent('B:/B')
    })

    test.each([false, true])(
      'a synchronous reload during onLoad reports retained progress (detach: %s)',
      async (detach) => {
        const started = createControlledPromise<void>()
        const gate = createControlledPromise<void>()
        let block = false
        let show!: (visible: boolean) => void
        const root = createRootRoute({
          beforeLoad: () => {
            if (block) {
              started.resolve()
              return gate
            }
            return undefined
          },
          component: Outlet,
        })
        const item = createRoute({
          getParentRoute: () => root,
          path: '/$id',
          component: () => <i>{item.useParams().id}</i>,
        })
        const router = createRouter({
          routeTree: root.addChildren([item]),
          history: createMemoryHistory({ initialEntries: ['/old'] }),
          defaultPendingMs: Infinity,
          InnerWrap({ children }) {
            const [visible, setVisible] = React.useState(true)
            show = setVisible
            const phases = [
              root.useMatch().isFetching,
              useMatches()[0]!.isFetching,
              useRouterState().matches[0]!.isFetching,
            ]
            return (
              <>
                <b>{`${useLocation().pathname}:${phases.join(':')}`}</b>
                {visible && children}
              </>
            )
          },
        })
        await router.load()
        render(<RouterProvider router={router} />)
        let first!: Promise<void>
        let reload!: Promise<void>
        const rendered = vi.fn()
        const stop = router.subscribe('onRendered', rendered)
        const off = router.subscribe('onLoad', () => {
          off()
          if (detach) {
            flushSync(() => show(false))
          }
          block = true
          reload = router.invalidate({ sync: true })
        })
        try {
          await act(async () => {
            first = router.navigate({
              to: '/$id',
              params: { id: 'next' },
              replace: true,
            })
            await started
          })
          expect(router.state.matches[0]!.isFetching).toBe('beforeLoad')
          expect(
            screen.getByText('/old:beforeLoad:beforeLoad:beforeLoad'),
          ).toBeVisible()
          expect(rendered).not.toHaveBeenCalled()
        } finally {
          off()
          act(() => show(true))
          await act(() => gate.resolve())
          await Promise.all([first, reload])
          stop()
        }
        expect(screen.getByText('/next:false:false:false')).toBeVisible()
        expect(rendered).toHaveBeenCalledOnce()
      },
    )

    test.each(['none', 'onResolved', 'onBeforeNavigate'])(
      'a late outlet sees the last resolution during a synchronous successor (reparse: %s)',
      async (reparse) => {
        const started = createControlledPromise<void>()
        const gate = createControlledPromise<void>()
        let reveal!: () => void
        const root = createRootRoute({
          beforeLoad: ({ location }) => {
            if (location.hash === 'next') {
              started.resolve()
              return gate
            }
            return undefined
          },
          component: function Page() {
            const location = useLocation()
            return <b>{`${location.hash}:${root.useMatch().isFetching}`}</b>
          },
        })
        const router = createRouter({
          routeTree: root,
          history: createMemoryHistory({ initialEntries: ['/#old'] }),
          defaultPendingMs: Infinity,
          InnerWrap({ children }) {
            const [show, setShow] = React.useState(false)
            reveal = () => setShow(true)
            return show ? children : null
          },
        })
        await router.load()
        render(<RouterProvider router={router} />)
        let first!: Promise<void>
        let next!: Promise<void>
        const early = router.subscribe('onBeforeNavigate', ({ toLocation }) => {
          if (reparse === 'onBeforeNavigate' && toLocation.hash === 'next') {
            router.update({ caseSensitive: true })
          }
        })
        const off = router.subscribe('onResolved', ({ toLocation }) => {
          if (toLocation.hash === 'ready') {
            if (reparse === 'onResolved') {
              router.update({ caseSensitive: true })
            }
            next = router.navigate({ to: '/', hash: 'next' })
          }
        })
        try {
          await act(async () => {
            first = router.navigate({ to: '/', hash: 'ready' })
            await started
          })
          act(reveal)
          expect(screen.getByText('ready:beforeLoad')).toBeVisible()
        } finally {
          early()
          off()
          await act(() => gate.resolve())
          await Promise.all([first, next])
        }
        expect(screen.getByText('next:false')).toBeVisible()
      },
    )

    test('a provider rewrite reinterprets the same entry without updating React during render', async () => {
      const gate = createControlledPromise<void>()
      const attempted = vi.fn()
      let show!: (value: 'depth' | 'path') => void
      function LateReader({ depth }: { depth: boolean }) {
        const path = useLocation().pathname
        const value = useRouterState({
          select: (s) => (depth ? String(s.matches.length) : s.location.pathname),
        })
        return <i>{`${path}:${value}`}</i>
      }
      function Controls() {
        const [field, setField] = React.useState<'depth' | 'path'>()
        show = setField
        return field ? <LateReader depth={field === 'depth'} /> : null
      }
      function Page() {
        const path = useLocation({ select: (location) => location.pathname })
        if (path === '/one' && gate.status === 'pending') {
          attempted()
          throw gate
        }
        return <b>{path}</b>
      }
      const root = createRootRoute({
        component: () => (
          <>
            <Link to="/one">
              {({ isActive }) => (isActive ? 'active' : 'inactive')}
            </Link>
            <React.Suspense fallback="waiting">
              <Page />
            </React.Suspense>
            <Controls />
          </>
        ),
      })
      const child = createRoute({ getParentRoute: () => root, path: '$' })
      const router = createRouter({
        routeTree: root.addChildren([child]),
        history: createMemoryHistory({
          initialEntries: ['/app/one?q=red%20hat'],
        }),
      })
      await router.load()
      const { rerender } = render(<RouterProvider router={router} />)
      expect(screen.getByText('/app/one')).toBeVisible()
      const errors = vi.spyOn(console, 'error')
      try {
        await act(async () => {
          rerender(<RouterProvider router={router} basepath="/app" />)
        })
        expect(router.state.location.pathname).toBe('/one')
        expect(attempted).toHaveBeenCalled()
        expect(screen.getByText('/app/one')).toBeVisible()
        expect(screen.getByText('inactive')).toBeVisible()
        act(() => show('depth'))
        await act(async () => {
          router.update({ caseSensitive: true })
        })
        act(() => show('path'))
        expect(screen.getByText('/app/one:/app/one')).toBeVisible()
        expect(errors.mock.calls.flat().join(' ')).not.toContain(
          'while rendering',
        )
      } finally {
        errors.mockRestore()
        await act(() => gate.resolve())
      }
      expect(screen.getByText('/one')).toBeVisible()
      expect(screen.getByText('/one:/one')).toBeVisible()
      expect(screen.getByText('active')).toBeVisible()
    })

    test.each([
      { phase: 'mount', sync: false },
      { phase: 'cleanup', sync: false },
      { phase: 'mount', sync: true },
      { phase: 'cleanup', sync: true },
    ])(
      'a reload during layout $phase keeps urgent state on the destination (sync: $sync)',
      checkLayoutReload,
    )

    async function checkLayoutReload({
      phase,
      sync,
    }: {
      phase: string
      sync: boolean
    }) {
      const gate = createControlledPromise<void>()
      const attempted = vi.fn()
      let loading: Promise<void> | undefined

      function reload() {
        loading = router.load({ sync })
      }
      function Previous() {
        React.useLayoutEffect(() => {
          if (phase === 'cleanup') {
            return reload
          }
          return undefined
        }, [])
        return <i>Previous</i>
      }
      function Destination() {
        const [clicks, setClicks] = React.useState(0)
        const path = useLocation().pathname
        const state = useRouterState()
        React.useLayoutEffect(() => {
          if (phase === 'mount') {
            reload()
          }
        }, [])
        if (state.status === 'pending' && gate.status === 'pending') {
          attempted()
          throw gate
        }
        return (
          <button onClick={() => setClicks(clicks + 1)}>
            {`${path}:${state.location.pathname}:${clicks}`}
          </button>
        )
      }

      const root = createRootRoute({
        beforeLoad: ({ location }) => {
          if (location.pathname === '/one') {
            return gate
          }
          return undefined
        },
        component: function Page() {
          const path = useLocation().pathname
          return path === '/one' ? (
            <React.Suspense fallback="Waiting">
              <Destination />
            </React.Suspense>
          ) : (
            <Previous />
          )
        },
      })
      const child = createRoute({ getParentRoute: () => root, path: '$' })
      const router = createRouter({
        routeTree: root.addChildren([child]),
        history: createMemoryHistory({ initialEntries: ['/app/one'] }),
        defaultPendingMs: Infinity,
      })
      await router.load()
      render(<RouterProvider router={router} />)
      try {
        await act(async () => {
          router.update({ basepath: '/app' })
        })
        await waitFor(() => expect(attempted).toHaveBeenCalled())
        fireEvent.click(screen.getByRole('button'))
        expect(screen.getByText('/one:/one:1')).toBeVisible()
      } finally {
        await act(() => gate.resolve())
        await loading
      }
    }

    test('an unchanged state selector releases loader data after another reader leaves', async () => {
      setFlagsFromString('--expose-gc')
      const collect: () => void = runInNewContext('gc')
      let payload!: WeakRef<object>
      const Depth = React.memo(function Depth() {
        return <i>{useRouterState({ select: (s) => s.matches.length })}</i>
      })
      const root = createRootRoute()
      const from = createRoute({
        getParentRoute: () => root,
        path: '/from',
        gcTime: 0,
        loader: () => {
          const data = { value: 'old' }
          payload = new WeakRef(data)
          return data
        },
        component: () => (
          <b>{useRouterState({ select: (s) => s.location.pathname })}</b>
        ),
      })
      const to = createRoute({
        getParentRoute: () => root,
        path: '/to/$id',
        component: () => <b>{to.useParams().id}</b>,
      })
      const router = createRouter({
        routeTree: root.addChildren([from, to]),
        history: createMemoryHistory({ initialEntries: ['/from'] }),
        InnerWrap: ({ children }) => (
          <>
            <Depth />
            {children}
          </>
        ),
      })
      await router.load()
      render(<RouterProvider router={router} />)
      expect(screen.getByText('/from')).toBeVisible()
      for (const id of ['a', 'b', 'c', 'd']) {
        await navigateAndCommit(() =>
          router.navigate({ to: '/to/$id', params: { id }, replace: true }),
        )
      }
      router.clearCache()
      for (let round = 0; round < 3; round++) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        collect()
      }
      expect(screen.getByText('d')).toBeVisible()
      expect(payload.deref()).toBe(undefined)
    })

    test('a superseded fallback retains its own location on remount', async () => {
      const gate = createControlledPromise<void>()
      const started = createControlledPromise<void>()
      const root = createRootRoute()
      function Page() {
        const id = item.useParams().id
        const location = useLocation()
        const href = useRouterState({ select: (s) => s.location.href })
        return (
          <Link to="." params={true}>
            {`${id}:${location.href}:${href}`}
          </Link>
        )
      }
      const item = createRoute({
        getParentRoute: () => root,
        path: '/$id',
        pendingMs: 0,
        pendingMinMs: 0,
        pendingComponent: Page,
        loader: ({ params }) => (params.id === 'B' ? gate : undefined),
        component: Page,
      })
      const last = createRoute({
        getParentRoute: () => root,
        path: '/last',
        pendingMs: 5000,
        pendingComponent: () => <i>Loading</i>,
        loader: () => {
          started.resolve()
          return gate
        },
        component: () => <b>Done</b>,
      })
      const router = createRouter({
        routeTree: root.addChildren([item, last]),
        history: createMemoryHistory({ initialEntries: ['/A'] }),
      })
      await router.load()
      const { rerender } = render(
        <RouterProvider router={router} mode="fields" />,
      )
      let previous!: Promise<void>
      await act(async () => {
        previous = router.navigate({ to: '/$id', params: { id: 'B' } })
      })
      expect(await screen.findByText('B:/B:/B')).toBeVisible()
      let navigation!: Promise<void>
      await act(async () => {
        navigation = router.navigate({ to: '/last' })
        await started
      })
      rerender(<RouterProvider router={router} mode="selectors" />)
      try {
        const link = screen.getByRole('link')
        expect(link).toHaveTextContent('B:/B:/B')
        expect(link).toHaveAttribute('href', '/B')
      } finally {
        await act(async () => {
          gate.resolve()
        })
      }
      await Promise.all([previous, navigation])
      expect(screen.getByText('Done')).toBeVisible()
    })

    test('nested router contexts switch providers without mixing snapshots', async () => {
      const other = createRouter({
        routeTree: createRootRoute(),
        history: createMemoryHistory({ initialEntries: ['/#A'] }),
      })
      const seen: Array<string> = []
      function Read() {
        const location = useLocation()
        const state = useRouterState()
        React.useLayoutEffect(() => {
          seen.push(`${location.hash}:${state.location.hash}`)
        })
        return <b>{location.hash}</b>
      }
      function Page() {
        const [nested, setNested] = React.useState(false)
        return (
          <>
            <button onClick={() => setNested(!nested)}>Switch</button>
            <RouterContextProvider router={nested ? other : router}>
              <Read />
            </RouterContextProvider>
          </>
        )
      }
      const router = createRouter({
        routeTree: createRootRoute({ component: Page }),
        history: createMemoryHistory({ initialEntries: ['/#local'] }),
      })
      await other.load()
      await router.load()
      render(<RouterProvider router={router} />)
      fireEvent.click(screen.getByRole('button'))
      expect(screen.getByText('A')).toBeVisible()
      await act(() => other.navigate({ to: '/', hash: 'B' }))
      expect(screen.getByText('B')).toBeVisible()
      fireEvent.click(screen.getByRole('button'))
      expect(screen.getByText('local')).toBeVisible()
      expect(seen).not.toContain('B:A')
    })

    test.each(['fields', 'selectors'] as const)(
      '%s keeps urgent reads on A while B suspends and only acknowledges C',
      async (mode) => {
        const gate = createControlledPromise<void>()
        const startedC = createControlledPromise<void>()
        const loadC = createControlledPromise<string>()
        const renderB = vi.fn()
        const tabChanges = vi.fn()
        const root = createRootRoute()
        const item = createRoute({
          getParentRoute: () => root,
          path: '/items/$id',
          validateSearch: (search: Record<string, unknown>) => ({
            tab: String(search.tab),
          }),
          loaderDeps: ({ search }) => ({ tab: search.tab }),
          loader: ({ params }) => {
            if (params.id === 'C') {
              startedC.resolve()
              return loadC
            }
            return params.id
          },
          pendingComponent: () => <i>Waiting</i>,
          pendingMs: Infinity,
          component: function Item() {
            const [clicks, setClicks] = React.useState(0)
            const { id } = item.useParams()
            const selected = item.useSearch({
              select: (search) => ({ tab: search.tab }),
              structuralSharing: true,
            })
            const { href } = useLocation()
            const loadedId = item.useLoaderData()
            React.useLayoutEffect(() => {
              tabChanges(selected)
            }, [selected])

            // Suspend the render, not the loader: B has already been published.
            if (loadedId === 'B' && gate.status === 'pending') {
              renderB()
              throw gate
            }

            return (
              <>
                <button onClick={() => setClicks((n) => n + 1)}>
                  {clicks} {id} {selected.tab} {href}
                </button>
                {clicks > 0 && <LateReader />}
              </>
            )
          },
        })
        function LateReader() {
          return <small>deps: {item.useLoaderDeps().tab}</small>
        }
        const router = createRouter({
          routeTree: root.addChildren([item]),
          history: createMemoryHistory({
            initialEntries: ['/items/A?tab=one'],
          }),
        })
        const navigate = (id: string, tab: string) =>
          router.navigate({
            to: '/items/$id',
            params: { id },
            search: { tab },
          })

        render(<RouterProvider router={router} mode={mode} />)
        expect(await screen.findByRole('button')).toHaveTextContent(
          '0 A one /items/A?tab=one',
        )
        await waitFor(() => expect(router.state.status).toBe('idle'))
        const initialChanges = tabChanges.mock.calls.length
        const rendered: Array<string> = []
        const unsubscribe = router.subscribe('onRendered', ({ toLocation }) => {
          rendered.push(toLocation.pathname)
        })

        try {
          await act(async () => {
            void navigate('B', 'two')
          })
          await waitFor(() => expect(renderB).toHaveBeenCalled())
          fireEvent.click(screen.getByRole('button'))
          expect(screen.getByRole('button')).toHaveTextContent(
            '1 A one /items/A?tab=one',
          )
          expect(screen.getByText('deps: one')).toBeVisible()
          expect(tabChanges).toHaveBeenCalledTimes(initialChanges)
          expect(rendered).toEqual([])

          // The intermediate pending offer loses ownership before its reveal.
          await act(async () => {
            void router.invalidate({ sync: true, forcePending: true })
            void navigate('C', 'three')
            await startedC
          })
          await act(() => gate.resolve())
          expect(screen.getByRole('button')).toHaveTextContent(
            '1 A one /items/A?tab=one',
          )
          expect(rendered).toEqual([])
          await act(() => loadC.resolve('C'))
          await waitFor(() => expect(rendered).toContain('/items/C'))
          expect(screen.getByRole('button')).toHaveTextContent(
            'C three /items/C?tab=three',
          )
          expect(screen.getByText('deps: three')).toBeVisible()
        } finally {
          await act(async () => {
            gate.resolve()
            loadC.resolve('C')
          })
          unsubscribe()
        }

        expect(rendered).not.toContain('/items/B')
        expect(screen.getByRole('button')).toHaveTextContent(
          'C three /items/C?tab=three',
        )
      },
    )

    test.each(['fields', 'selectors'] as const)(
      '%s reveals fresh local and explicit router selections before acknowledgement',
      async (mode) => {
        const gate = createControlledPromise<{ version: string }>()
        const other = createRouter({
          routeTree: createRootRoute(),
          history: createMemoryHistory({ initialEntries: ['/#A'] }),
        })
        let reload = false
        const root = createRootRoute({
          loader: () => (reload ? gate : { version: 'first' }),
          pendingMs: 0,
          pendingMinMs: 0,
          pendingComponent: () => <span>Loading</span>,
          component: function Page() {
            const [count, setCount] = React.useState(0)
            const version = root.useLoaderData({ select: (d) => d.version })
            const hash = useRouterState({
              router: other,
              select: (state) => state.location.hash,
            })
            return (
              <button onClick={() => setCount(count + 1)}>
                {count}:{version}:{hash}
              </button>
            )
          },
        })
        const router = createRouter({
          routeTree: root,
          history: createMemoryHistory({ initialEntries: ['/'] }),
        })
        await other.load()
        await router.load()
        render(<RouterProvider router={router} mode={mode} />)
        fireEvent.click(screen.getByRole('button'))

        const seen: Array<string | null> = []
        const off = router.subscribe('onRendered', () => {
          seen.push(screen.getByRole('button').textContent)
        })
        let done!: Promise<void>
        try {
          reload = true
          await act(async () => {
            done = router.invalidate({ forcePending: true })
          })
          expect(await screen.findByText('Loading')).toBeVisible()
          await act(() => other.navigate({ to: '/', hash: 'B' }))
          await act(async () => {
            gate.resolve({ version: 'second' })
          })
          await done
          expect(seen).toEqual(['1:second:B'])
        } finally {
          off()
          gate.resolve({ version: 'second' })
        }
      },
    )

    test('a foreign load between render and subscription preserves the interactive selection', async () => {
      const gate = createControlledPromise<void>()
      const attempted = vi.fn()
      const other = createRouter({
        routeTree: createRootRoute({ loader: () => gate }),
        history: createMemoryHistory({ initialEntries: ['/'] }),
      })
      let loading!: Promise<void>
      function Trigger() {
        React.useLayoutEffect(() => {
          loading = other.load()
        }, [])
        return null
      }
      function Reader({ active }: { active: boolean }) {
        const [clicks, setClicks] = React.useState(0)
        const status = useRouterState({
          router: active ? other : undefined,
          select: (state) => state.status,
        })
        if (status === 'pending' && gate.status === 'pending') {
          attempted()
          throw gate
        }
        return (
          <button onClick={() => setClicks(clicks + 1)}>
            {clicks}:{status}
          </button>
        )
      }
      function Page() {
        const [active, setActive] = React.useState(false)
        return (
          <>
            <button onClick={() => setActive(true)}>Switch</button>
            {active && <Trigger />}
            <React.Suspense fallback="Waiting">
              <Reader active={active} />
            </React.Suspense>
          </>
        )
      }
      const router = createRouter({
        routeTree: createRootRoute({ component: Page }),
        history: createMemoryHistory({ initialEntries: ['/'] }),
      })
      await router.load()
      render(<RouterProvider router={router} />)
      try {
        fireEvent.click(screen.getByText('Switch'))
        await waitFor(() => expect(attempted).toHaveBeenCalled())
        fireEvent.click(screen.getByRole('button', { name: '0:idle' }))
        expect(screen.getByText('1:idle')).toBeVisible()
      } finally {
        await act(async () => {
          gate.resolve()
          await loading
        })
      }
      expect(screen.getByText('1:idle')).toBeVisible()
    })

    test.each(['local', 'explicit'] as const)(
      'urgent readers share the previous %s router state until reveal',
      async (source) => {
        const gate = createControlledPromise<void>()
        const attempted = vi.fn()
        const other =
          source === 'explicit'
            ? createRouter({
                routeTree: createRootRoute(),
                history: createMemoryHistory({ initialEntries: ['/#A'] }),
              })
            : undefined
        function useValue() {
          return useRouterState({
            router: other,
            select: (state) => (other ? state.location.hash : state.status),
          })
        }
        function Suspend() {
          const value = useValue()
          if (
            (value === 'B' || value === 'pending') &&
            gate.status === 'pending'
          ) {
            attempted()
            throw gate
          }
          return <b>{value}</b>
        }
        function LateReader() {
          return <i>{useValue()}</i>
        }
        function Reader() {
          const [late, setLate] = React.useState(false)
          const value = useValue()
          return (
            <>
              <button onClick={() => setLate(true)}>{value}</button>
              {late && <LateReader />}
            </>
          )
        }
        const router = createRouter({
          routeTree: createRootRoute({
            component: () => (
              <>
                <Suspend />
                <Reader />
              </>
            ),
          }),
          history: createMemoryHistory({ initialEntries: ['/'] }),
        })
        await other?.load()
        await router.load()
        render(<RouterProvider router={router} />)
        let navigation!: Promise<void>
        try {
          await act(async () => {
            navigation = (other ?? router).navigate({ to: '/', hash: 'B' })
          })
          await waitFor(() => expect(attempted).toHaveBeenCalled())
          fireEvent.click(screen.getByRole('button'))
          expect(screen.getAllByText(other ? 'A' : 'idle')).toHaveLength(3)
        } finally {
          await act(async () => {
            gate.resolve()
          })
        }
        await navigation
        await waitFor(() =>
          expect(screen.getAllByText(other ? 'B' : 'idle')).toHaveLength(3),
        )
      },
    )

    test('a re-entering selection is current on the very next navigation', async () => {
      const root = createRootRoute()
      const other = createRoute({
        getParentRoute: () => root,
        path: '/other',
        component: () => <b>other</b>,
      })
      const items = createRoute({
        getParentRoute: () => root,
        path: '/items',
        validateSearch: (search: Record<string, unknown>) => ({
          category: String(search.category),
        }),
        component: () => (
          <b>{items.useSearch({ select: (s) => s.category })}</b>
        ),
      })
      const router = createRouter({
        routeTree: root.addChildren([items, other]),
        history: createMemoryHistory({ initialEntries: ['/other'] }),
      })
      await router.load()
      const { container } = render(<RouterProvider router={router} />)
      const seen: Array<string | null> = []
      const unsubscribe = router.subscribe('onRendered', () => {
        seen.push(container.textContent)
      })
      const go = (category: string) =>
        router.navigate({ to: '/items', search: { category } })
      try {
        await navigateAndCommit(async () => {
          await go('music')
          await go('books')
          await router.navigate({ to: '/other' })
          await go('poetry')
          await go('books')
        })
        expect(seen).toEqual(['music', 'books', 'other', 'poetry', 'books'])
      } finally {
        unsubscribe()
      }
    })

    test.each(['fields', 'selectors'] as const)(
      '%s catches up during onLoad and acknowledges a later remount',
      async (mode) => {
        let setVisible!: (show: boolean) => void
        const router = createRouter({
          routeTree: createRootRoute({ component: () => <b>Ready</b> }),
          history: createMemoryHistory({ initialEntries: ['/'] }),
          InnerWrap({ children }) {
            const [show, setShow] = React.useState(false)
            setVisible = setShow
            return show ? children : null
          },
        })
        render(<RouterProvider router={router} mode={mode} />)
        const off = router.subscribe('onLoad', () => {
          flushSync(() => setVisible(true))
        })
        try {
          await act(() => router.load())
          expect(await screen.findByText('Ready')).toBeVisible()
        } finally {
          off()
        }

        await navigateAndCommit(() => router.navigate({ to: '/', hash: 'next' }))
        act(() => setVisible(false))
        const rendered = vi.fn()
        const unsubscribe = router.subscribe('onRendered', rendered)
        try {
          act(() => setVisible(true))
          await waitFor(() => expect(rendered).toHaveBeenCalledOnce())
          expect(rendered.mock.calls[0]![0].toLocation.href).toBe('/#next')
        } finally {
          unsubscribe()
        }
      },
    )

    test.each(['fields', 'selectors'] as const)(
      '%s follows the new router when the provider switches instances',
      async (mode) => {
        function Page() {
          const location = useLocation()
          const hash = useRouterState({ select: (state) => state.location.hash })
          return <b>{`${location.hash}:${hash}`}</b>
        }
        function app(hash: string) {
          return createRouter({
            routeTree: createRootRoute({ component: Page }),
            history: createMemoryHistory({ initialEntries: [`/#${hash}`] }),
          })
        }
        const first = app('first')
        const second = app('second')
        await first.load()
        await second.load()
        const { rerender } = render(<RouterProvider router={first} mode={mode} />)
        await navigateAndCommit(() => first.navigate({ to: '/', hash: 'old' }))
        rerender(<RouterProvider router={second} mode={mode} />)
        expect(screen.getByText('second:second')).toBeVisible()
        await navigateAndCommit(() => second.navigate({ to: '/', hash: 'new' }))
        expect(screen.getByText('new:new')).toBeVisible()
      },
    )

    test.each(['fields', 'selectors'] as const)(
      '%s keeps unchanged links current and skips departing links',
      async (mode) => {
        const renderLink = vi.fn(() => 'Other')
        const derive = vi.fn(() => ({}))
        const loaded = vi.fn()
        const root = createRootRoute()
        const home = createRoute({
          getParentRoute: () => root,
          path: '/',
          component: () => (
            <>
              <Link to="/other" state={true} preload="intent" preloadDelay={0}>
                {renderLink}
              </Link>
              <Link to="/" search={derive}>
                Stay
              </Link>
            </>
          ),
        })
        const other = createRoute({
          getParentRoute: () => root,
          path: '/other',
          loader: ({ location }) => {
            loaded(location.state.presentationLabel)
          },
          component: () => <b>Arrived</b>,
        })
        const router = createRouter({
          routeTree: root.addChildren([home, other]),
          history: createMemoryHistory({ initialEntries: ['/'] }),
        })
        await router.load()
        render(<RouterProvider router={router} mode={mode} />)
        const link = screen.getByRole('link', { name: 'Other' })
        const renders = renderLink.mock.calls.length
        await navigateAndCommit(() =>
          router.navigate({
            to: '/',
            state: { presentationLabel: 'current' },
            replace: true,
          }),
        )
        expect(renderLink).toHaveBeenCalledTimes(renders)
        fireEvent.mouseEnter(link)
        await waitFor(() => expect(loaded).toHaveBeenCalledWith('current'))
        const calls = derive.mock.calls.length
        fireEvent.click(link)
        expect(await screen.findByText('Arrived')).toBeVisible()
        expect(derive).toHaveBeenCalledTimes(calls)
      },
    )

    test('selectors mode shares results and tracks selector props', async () => {
      type Field = 'left' | 'right'
      const renders = vi.fn()
      const paths = vi.fn()
      const Path = React.memo(function Path() {
        const pathname = useRouterState({
          select: (state) => state.location.pathname,
        })
        paths(pathname)
        return null
      })
      const root = createRootRoute({
        validateSearch: (search: Record<string, unknown>) => ({
          left: String(search.left),
          right: String(search.right),
        }),
        component: function Page() {
          const [field, setField] = React.useState<Field>('left')
          return (
            <>
              <button onClick={() => setField('right')}>Show right</button>
              <Path />
              <Selection field={field} />
            </>
          )
        },
      })
      const Selection = React.memo(
        function Selection({ field }: { field: Field }) {
          const selected = root.useSearch({
            select: (search) => ({ value: search[field] }),
            structuralSharing: true,
          })
          renders()
          return <div>{selected.value}</div>
        },
      )
      const router = createRouter({
        routeTree: root,
        history: createMemoryHistory({
          initialEntries: ['/?left=one&right=two'],
        }),
      })
      const updateRight = (right: string) =>
        navigateAndCommit(() =>
          router.navigate({
            to: '/',
            search: { left: 'one', right },
          }),
        )

      render(<RouterProvider router={router} mode="selectors" />)
      expect(await screen.findByText('one')).toBeVisible()
      await waitFor(() => expect(router.state.status).toBe('idle'))
      const before = renders.mock.calls.length
      const beforePaths = paths.mock.calls.length
      await updateRight('three')
      expect(renders).toHaveBeenCalledTimes(before)

      fireEvent.click(screen.getByRole('button', { name: 'Show right' }))
      expect(screen.getByText('three')).toBeVisible()

      await updateRight('four')
      expect(screen.getByText('four')).toBeVisible()
      expect(paths).toHaveBeenCalledTimes(beforePaths)
    })
  },
)
