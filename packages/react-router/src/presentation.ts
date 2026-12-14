'use client'

import * as React from 'react'
import { useSelector } from '@tanstack/react-store'
import { replaceEqualDeep } from '@tanstack/router-core'
import type { Presentation } from './experimental'
import type {
  AnyRouteMatch,
  AnyRouter,
  RouterReadableStore,
} from '@tanstack/router-core'

export type MatchField =
  | 'search'
  | 'params'
  | '_strictParams'
  | 'loaderData'
  | 'loaderDeps'
  | 'context'

export type MatchFieldOptions<T, S> = {
  from?: string
  shouldThrow?: boolean
  structuralSharing?: boolean
  select?: (value: T) => S
}

export const missingMatch = Symbol()

export const presentationContext = React.createContext<Presentation | null>(
  null,
)

export function usePresentation(router: AnyRouter) {
  const view = React.useContext(presentationContext)
  return view?.router === router ? view : null
}

export type Snapshots = {
  matches: Array<AnyRouteMatch>
  location: AnyRouter['state']['location']
}

type SnapshotStores = {
  [K in keyof Snapshots]: RouterReadableStore<Snapshots[K]>
}

export function useStructuralSharing<T, S>(
  select: (value: T) => S,
  enabled?: boolean,
) {
  const previous = React.useRef<S | undefined>(undefined)
  return enabled
    ? (value: T) =>
        (previous.current = replaceEqualDeep(previous.current, select(value)))
    : select
}

export function usePresentationSelector<K extends keyof Snapshots, T>(
  router: AnyRouter,
  key: K,
  select: (value: Snapshots[K]) => T,
  compare?: (a: T, b: T) => boolean,
  sharing?: boolean,
) {
  const view = usePresentation(router)
  if (view) {
    return view.useSelector(key, select, compare, sharing)
  }
  const stores: SnapshotStores = router.stores
  // eslint-disable-next-line react-hooks/rules-of-hooks -- fixed by the provider
  const project = useStructuralSharing(select, sharing)
  // eslint-disable-next-line react-hooks/rules-of-hooks -- fixed by the provider
  return useSelector(stores[key], project, { compare })
}

export function useRouterSelection<
  K extends keyof Snapshots,
  T extends Snapshots[K],
  S,
>(
  router: AnyRouter,
  key: K,
  opts?: { select?: (value: T) => S; structuralSharing?: boolean },
) {
  return usePresentationSelector(
    router,
    key,
    (value) => (opts?.select ? opts.select(value as T) : value),
    undefined,
    opts?.structuralSharing ?? router.options.defaultStructuralSharing,
  )
}
