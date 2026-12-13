import { expect } from 'vitest'
import { BaseRootRoute, BaseRoute } from '@tanstack/router-core'
import { coreBench } from './bench'
import {
  consumeBenchValue,
  createBenchHistory,
  createCoreBenchRouter,
  createNestedRouteTree,
} from './helpers'
import type { AnyRoute } from '@tanstack/router-core'

const BATCH_SIZE = 64
const emptySearch = {}
const entry = createCoreBenchRouter({
  routeTree: createNestedRouteTree(1, 1),
  history: createBenchHistory(),
})
entry.history.destroy()
const entryPaths = Array.from(
  { length: BATCH_SIZE },
  (_, i) => `/orgs/group-0/acme/items/section-0/${i}`,
)
const entering = entry.matchRoutes(entryPaths[0]!, emptySearch)
expect(entering).toHaveLength(3)
expect(entering[2]!.cause).toBe('enter')
expect(entering[2]!.params).toEqual({ orgId: 'acme', itemId: '0' })

coreBench('matchRoutes: enter two dynamic levels (64 paths)', () => {
  let count = 0
  for (const path of entryPaths) {
    count += entry.matchRoutes(path, emptySearch).length
  }
  consumeBenchValue(count)
})

const root = new BaseRootRoute({})
let leaf: AnyRoute = root
for (const key of [
  'org',
  'project',
  'task',
  'comment',
  'version',
  'artifact',
  'locale',
  'id',
]) {
  const parent = leaf
  leaf = new BaseRoute({
    getParentRoute: () => parent,
    path: `$${key}`,
    params: {
      parse: (raw: Record<string, string>) => ({ [key]: Number(raw[key]) }),
      stringify: (params: Record<string, number>) => ({
        [key]: String(params[key]),
      }),
    },
  })
  parent.addChildren([leaf])
}

// A warm path cache alone does not populate the committed matches.
const router = createCoreBenchRouter({
  routeTree: root,
  history: createBenchHistory('/1/2/3/4/5/6/7/8'),
})
await router.load()
router.history.destroy()
const to = leaf.fullPath
const paths = Array.from({ length: BATCH_SIZE }, (_, i) =>
  i % 2 ? '/01/02/03/04/05/06/07/08' : `/2/3/4/5/6/7/8/${i}`,
)
const staying = router.matchRoutes(paths[0]!, emptySearch)
expect(staying).toHaveLength(9)
expect(staying[8]!.cause).toBe('stay')
expect(staying[8]!.params.id).toBe(0)
expect(router.matchRoutes(paths[1]!, emptySearch)[8]!.params).toBe(
  router.state.matches[8]!.params,
)

coreBench('matchRoutes: stay on eight parsed levels (64 paths)', () => {
  let total = 0
  for (const path of paths) {
    total += router.matchRoutes(path, emptySearch)[8]!.params.id
  }
  consumeBenchValue(total)
})

const current = router.state.location.pathname
expect(router.matchRoutes(current, emptySearch)[8]!.params).toBe(
  router.state.matches[8]!.params,
)

coreBench('matchRoutes: rematch the committed path (64 calls)', () => {
  let total = 0
  for (let i = 0; i < BATCH_SIZE; i++) {
    total += router.matchRoutes(current, emptySearch)[8]!.params.id
  }
  consumeBenchValue(total)
})

const leafPaths = Array.from(
  { length: BATCH_SIZE },
  (_, i) => `/1/2/3/4/5/6/7/${i + 9}`,
)
const changedLeaf = router.matchRoutes(leafPaths[0]!, emptySearch)
expect(changedLeaf[8]!.params.id).toBe(9)
expect(changedLeaf[0]!.params).toBe(changedLeaf[8]!.params)

coreBench('matchRoutes: change only the last parsed param (64 calls)', () => {
  let total = 0
  for (const path of leafPaths) {
    total += router.matchRoutes(path, emptySearch)[8]!.params.id
  }
  consumeBenchValue(total)
})

function update(id: number) {
  return router.buildLocation({
    to,
    params: (prev: Record<string, number>) => ({ ...prev, id }),
  })
}
expect(update(9).pathname).toBe('/1/2/3/4/5/6/7/9')

coreBench('buildLocation: update inherited nested params (64 links)', () => {
  let total = 0
  for (let i = 0; i < BATCH_SIZE; i++) {
    total += update(i).pathname.length
  }
  consumeBenchValue(total)
})

const pathname = '/02/03/04/05/06/07/08/09'
const source = router.parseLocation({
  ...router.history.location,
  pathname,
  href: pathname,
})
function inherit() {
  return router.buildLocation({
    to,
    params: true,
    _fromLocation: { ...source },
  })
}
expect(inherit().pathname).toBe('/2/3/4/5/6/7/8/9')

coreBench('buildLocation: reparse fresh nested sources (64 links)', () => {
  let total = 0
  for (let i = 0; i < BATCH_SIZE; i++) {
    total += inherit().pathname.length
  }
  consumeBenchValue(total)
})
