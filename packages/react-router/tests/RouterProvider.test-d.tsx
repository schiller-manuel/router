import { expectTypeOf, test } from 'vitest'
import {
  RouterProvider,
  createRootRoute,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from '../src'
import { RouterProvider as ExperimentalProvider } from '../src/experimental'

const rootRoute = createRootRoute()

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
})

const invoicesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'invoices',
})

const invoicesIndexRoute = createRoute({
  getParentRoute: () => invoicesRoute,
  path: '/',
})

const invoiceRoute = createRoute({
  getParentRoute: () => invoicesRoute,
  path: '$invoiceId',
  validateSearch: () => ({ page: 0 }),
})

const routeTree = rootRoute.addChildren([
  invoicesRoute.addChildren([invoicesIndexRoute, invoiceRoute]),
  indexRoute,
])

const defaultRouter = createRouter({
  routeTree,
})

type DefaultRouter = typeof defaultRouter

test('can pass default router to the provider', () => {
  expectTypeOf(RouterProvider<DefaultRouter>)
    .parameter(0)
    .toMatchTypeOf<{
      router: DefaultRouter
      routeTree?: DefaultRouter['routeTree']
    }>()
})

test('experimental provider preserves router and context inference', () => {
  const router = createRouter({
    routeTree: createRootRouteWithContext<{ userId: string }>()(),
    context: { userId: 'initial' },
  })
  type Props = Parameters<typeof ExperimentalProvider<typeof router>>[0]

  expectTypeOf<Props['router']>().toEqualTypeOf<typeof router>()
  expectTypeOf<Props['context']>().toEqualTypeOf<
    { userId?: string } | undefined
  >()
  expectTypeOf<Props['mode']>().toEqualTypeOf<
    'fields' | 'selectors' | undefined
  >()
})
