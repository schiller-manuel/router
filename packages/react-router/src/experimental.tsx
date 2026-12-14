'use client'

import * as React from 'react'
import { flushSync } from 'react-dom'
import { invariant, replaceEqualDeep } from '@tanstack/router-core'
import { isServer } from '@tanstack/router-core/isServer'
import { useHydrated } from './ClientOnly'
import { RouterProvider as StandardProvider } from './RouterProvider'
import { settleOwner } from './Transitioner'
import { matchContext } from './matchContext'
import { missingMatch, presentationContext } from './presentation'
import type { LinkState } from './link'
import type { MatchField, MatchFieldOptions, Snapshots } from './presentation'
import type { RouterProps } from './RouterProvider'
import type {
  AnyRouteMatch,
  AnyRouter,
  ParsedLocation,
  RegisteredRouter,
  RouterReadableStore,
} from '@tanstack/router-core'

// The experimental renderer implements these overloads, not the stable React types.
type Store<T> = { update: (next: T) => void }
const { unstable_createStore: createStore, use } = React as typeof React & {
  unstable_createStore: <T>(initial: T) => Store<T>
  use: <T>(store: Store<T>) => T
}

type Mode = 'fields' | 'selectors'
type State = AnyRouter['state']
type Frame = Snapshots & { ids: Array<string> }
type Lane = {
  offered: Store<boolean>
  firstState?: Version<State>
}
type Version<T> = { value: T; token?: symbol }
type Base<T = unknown> = { initial?: Version<T> }
type Activate = (base: Base) => void
type Binding<T, S = unknown> = {
  source?: Cell<T>
  result?: S
  notify?: (version: Version<T>, invalidation: symbol) => void
}
type Cell<T> = {
  current: Version<T>
  view?: Store<Version<T> | undefined>
  changes?: { listeners: Set<Binding<T>>; stop?: () => void }
  snapshot?: Base<T> & { offered?: Store<boolean>; activate: Activate }
  watch?: () => () => void
}

function cell<T>(value: T): Cell<T> {
  return { current: { value } }
}

// A skipped selection may outlive many publications. Its invalidation and
// effects need the input's identity, not the entire loader or history payload.
function tokenOf(input: Version<unknown>) {
  return (input.token ??= Symbol())
}

function viewOf<T>(source: Cell<T>) {
  // React retains a store's initial value for hydration. A pooled route
  // column must not keep the first loader result after the route leaves.
  return (source.view ??= createStore<Version<T> | undefined>(undefined))
}

function markOffer() {
  const offered = createStore(false)
  offered.update(true)
  return offered
}

function write<T>(target: Cell<T>, value: T) {
  if (Object.is(target.current.value, value)) {
    return
  }
  const { snapshot, changes } = target
  if (snapshot) {
    // A reader can attach later in this layout pass, even if every existing
    // selector compares equal. Pin the base in the publication's lane.
    if (!target.view) {
      viewOf(target)
      snapshot.activate(snapshot)
    }
    snapshot.offered = markOffer()
  }
  const next = (target.current = { value })
  target.view?.update(next)
  if (changes) {
    // Notify in the publication's React transition, not when an enclosing
    // TanStack Store batch eventually flushes outside that transition.
    const token = tokenOf(next)
    for (const listener of changes.listeners) {
      listener.notify!(next, token)
    }
  }
}

function unsubscribe<T>(binding: Binding<T>) {
  const { source } = binding
  if (!source) {
    return
  }
  const changes = source.changes!
  changes.listeners.delete(binding)
  binding.source = undefined
  binding.notify = undefined
  if (!changes.listeners.size) {
    changes.stop?.()
    source.changes = undefined
  }
}

function useInput<T>(
  source: Cell<T>,
  lane: Lane | undefined,
  readBase: () => T,
  token?: symbol,
  version?: symbol,
) {
  // A matching invalidation was scheduled with this field's publication.
  // Aggregate state can move independently and needs its own React snapshot.
  if (token && version === token && !source.snapshot) {
    return source.current.value
  }
  if (!token || (source.snapshot?.offered && !use(source.snapshot.offered))) {
    const input = use(viewOf(source)) ?? source.snapshot?.initial
    if (input) {
      return input.value
    }
  }
  // A new reader or changed selector may need a version it never subscribed
  // to. Check this publication's lane without subscribing to later ones.
  return lane && !use(lane.offered) ? readBase() : source.current.value
}

function useFieldValue<T, S>(
  source: Cell<T>,
  lane: Lane | undefined,
  readBase: () => T,
  select: (input: T) => S,
  sharing?: boolean,
): S {
  const previous = React.useRef<S | undefined>(undefined)
  const selected = select(useInput(source, lane, readBase))
  const result = sharing ? replaceEqualDeep(previous.current, selected) : selected
  // Only shared results need a committed reference. A suspended render must
  // not replace it, and an unshared selection needs no work on updates.
  const shared = sharing ? result : undefined
  React.useLayoutEffect(() => {
    previous.current = shared
  }, [shared])
  return result
}

function useFilteredValue<T, S>(
  source: Cell<T>,
  lane: Lane | undefined,
  readBase: () => T,
  select: (input: T) => S,
  sharing?: boolean,
  filter = true,
  compare?: (a: S, b: S) => boolean,
): S {
  const binding = React.useRef<Binding<T, S>>({}).current
  const [version, dispatch] = React.useState<symbol>()
  const invalidate = filter ? dispatch : undefined
  const token = invalidate && tokenOf(source.current)
  const input = useInput(source, lane, readBase, token, version)
  const selected = select(input)
  const result = sharing ? replaceEqualDeep(binding.result, selected) : selected

  React.useLayoutEffect(() => {
    binding.result = sharing ? result : undefined
    if (binding.source && (binding.source !== source || !invalidate)) {
      unsubscribe(binding)
    }
    if (!invalidate) {
      return
    }
    if (!binding.source) {
      const changes = (source.changes ??= {
        listeners: new Set<Binding<T>>(),
        stop: source.watch?.(),
      })
      binding.source = source
      changes.listeners.add(binding)
    }
    // Only committed props may change how the subscription filters updates.
    let last = result
    binding.notify = (next, invalidation) => {
      try {
        const value = select(next.value)
        const shared = sharing ? replaceEqualDeep(last, value) : value
        if (compare ? compare(last, shared) : last === shared) {
          return
        }
        last = shared
      } catch {
        // Re-run throwing selectors under the rendering component's boundary.
      }
      invalidate(invalidation)
    }
    // A sibling can navigate before this reader attaches. A layout catch-up
    // did not run in that transition, so it must still check the React lane.
    if (token !== source.current.token) {
      binding.notify(source.current, Symbol())
    }
  }, [binding, compare, invalidate, result, select, sharing, source, token])
  // Only clean up when the passive effect disconnects. Suspense disconnects
  // layout effects while the selector must still receive the reveal update.
  React.useEffect(() => () => unsubscribe(binding), [binding])
  return result
}

// Unlike a route field, status and resolvedLocation can change several times
// without committing a frame. Let React track the aggregate's actual base.
function stateCell(initial: State, activate: Activate) {
  const source = cell(initial)
  source.snapshot = { initial: source.current, activate }
  return source
}

// Even a reader mounting mid-transition must see the same foreign snapshot
// as its siblings. Never share the mirror across provider roots.
function foreignState(
  targets: WeakMap<RouterReadableStore<State>, Cell<State>>,
  external: RouterReadableStore<State>,
  activate: Activate,
) {
  const target = targets.get(external)
  if (target && (target.changes || target.current.value === external.get())) {
    return target
  }
  const source = stateCell(external.get(), activate)
  targets.set(external, source)
  source.watch = () => {
    targets.set(external, source)
    // A sibling layout effect can start a load before this commit's readers
    // have attached. Keep their rendered base until all can filter the update.
    const update = () => {
      if (source.changes) {
        React.startTransition(() => write(source, external.get()))
      }
    }
    const schedule = () => queueMicrotask(update)
    const subscription = external.subscribe(schedule)
    if (source.current.value !== external.get()) {
      schedule()
    }
    return () => {
      subscription.unsubscribe()
      if (targets.get(external) === source) {
        targets.delete(external)
      }
    }
  }
  return source
}

function outlet(frame: Frame, parent?: AnyRouteMatch) {
  return parent?._notFound ? parent : parent && frame.ids[parent.index + 1]
}

function routeCells() {
  return {
    match: cell<AnyRouteMatch | undefined>(undefined),
    outlet: cell<ReturnType<typeof outlet>>(undefined),
    values: new Map<MatchField, Cell<unknown>>(),
  }
}

function createPresentation(router: AnyRouter, mode: Mode) {
  if (!createStore) {
    if (process.env.NODE_ENV !== 'production') {
      throw new Error(
        'The experimental RouterProvider requires React with unstable_createStore.',
      )
    }
    invariant()
  }
  const { stores } = router
  const useValue: typeof useFilteredValue =
    mode === 'fields' ? useFieldValue : useFilteredValue
  const initial: Frame = {
    matches: stores.matches.get(),
    location: stores._matchLocation ?? stores.location.get(),
    ids: stores.ids.get(),
  }
  let shown = initial
  let offered = initial
  const publication = createStore<Frame | undefined>(undefined)
  let pendingBases: Array<Base> = []
  const activations = createStore(pendingBases)
  const sources: { [K in keyof Snapshots]: Cell<Snapshots[K]> } = {
    matches: cell(initial.matches),
    location: cell(initial.location),
  }
  let aggregate: Cell<State> | undefined
  let hydration: Store<boolean> | undefined
  const targets = new WeakMap<RouterReadableStore<State>, Cell<State>>()
  let lane: Lane | undefined
  const routes = new Map<string, ReturnType<typeof routeCells>>()
  for (const match of initial.matches) {
    setRoute(match.routeId, match)
  }

  // A selector can leave or never invalidate. Retire its shared initial
  // snapshot with the provider's commit of the first write.
  function activate(base: Base) {
    pendingBases = [...pendingBases, base]
    activations.update(pendingBases)
  }

  function route(id: string) {
    let slot = routes.get(id)
    if (!slot) {
      slot = routeCells()
      routes.set(id, slot)
    }
    return slot
  }

  function setRoute(id: string, match?: AnyRouteMatch) {
    const slot = route(id)
    write(slot.outlet, outlet(offered, match))
    if (slot.match.current.value !== match) {
      write(slot.match, match)
      for (const [field, column] of slot.values) {
        write(column, match ? match[field] : missingMatch)
      }
    }
  }

  function readState(frame = shown): State {
    const status = stores.status.get()
    return {
      status,
      isLoading: status === 'pending',
      location: frame.location,
      matches: frame.matches,
      resolvedLocation: stores.resolvedLocation.get(),
    }
  }

  function localState() {
    if (!aggregate) {
      // The first state reader can mount while the destination is suspended.
      aggregate = stateCell(readState(shown), activate)
      if (lane) {
        aggregate.current = { value: readState(offered) }
        // Either page's layout effects can start a load before the provider's
        // commit effect. Keep the offer's original state with that offer.
        lane.firstState = aggregate.current
      }
    }
    return aggregate
  }

  function updateState() {
    if (!aggregate) {
      return
    }
    const previous = aggregate.current.value
    const next = readState(offered)
    if (
      previous.status === next.status &&
      previous.location === next.location &&
      previous.matches === next.matches &&
      previous.resolvedLocation === next.resolvedLocation
    ) {
      return
    }
    write(aggregate, next)
  }

  function publish(frame: Frame) {
    const previous = offered
    offered = frame
    lane = { offered: markOffer() }
    publication.update(frame)
    if (previous.ids !== frame.ids) {
      for (const id of previous.ids) {
        if (!frame.ids.includes(id)) {
          setRoute(id)
        }
      }
    }
    for (const match of frame.matches) {
      setRoute(match.routeId, match)
    }
    write(sources.matches, frame.matches)
    write(sources.location, frame.location)
    updateState()
  }

  function reconcile(state: State) {
    if (router._rendered?.[0]) {
      return
    }
    const { matches } = state
    // onResolved can start another load in the same batch. Even if we
    // never observed idle, this exact pair is safe to show to a late outlet.
    const location =
      state.status === 'idle'
        ? (stores._matchLocation ?? state.location)
        : stores._matchLocation === state.resolvedLocation
          ? state.resolvedLocation
          : undefined
    if (location) {
      // The computed array can differ from the exact publication even when
      // all of its entries are identical.
      if (
        location !== offered.location ||
        matches.length !== offered.matches.length ||
        matches.some((match, i) => match !== offered.matches[i])
      ) {
        publish({ matches, location, ids: stores.ids.get() })
        return
      }
    } else {
      // The core can still contain a superseded branch. Only mirror fetch
      // progress for the same match, not the successor's data or location.
      let progress: Array<AnyRouteMatch> | undefined
      for (const match of matches) {
        const current = routes.get(match.routeId)?.match.current.value
        if (
          current &&
          current.id === match.id &&
          current.isFetching !== match.isFetching
        ) {
          progress ??= offered.matches.slice()
          progress[current.index] = {
            ...current,
            isFetching: match.isFetching,
          }
        }
      }
      if (progress) {
        publish({ ...offered, matches: progress })
        return
      }
    }
    updateState()
  }

  function observe() {
    hydration?.update(true)
    const subscription = stores.__store.subscribe((state) => {
      if (state.status === 'idle' && state.location !== offered.location) {
        // RouterContextProvider can reparse the URL while rendering new
        // options. Publish outside render, using the latest entry.
        queueMicrotask(() =>
          React.startTransition(() => reconcile(router.state)),
        )
      } else {
        React.startTransition(() => reconcile(state))
      }
    })
    const before = router.subscribe('onBeforeLoad', () => {
      const owner = router._rendered
      const pending = owner?.[0]
      if (owner && pending) {
        const tx = router._tx
        // Only roll back an uncommitted navigation. A settled mount can
        // still reveal refreshed data while the successor's loader waits.
        queueMicrotask(() => {
          if (router._tx === tx) {
            return
          }
          if (owner[0] === pending) {
            settleOwner(owner, false)
          }
          // The receipt may already be gone or replaced by a queued fallback.
          // Retire the abandoned frame even if that fallback never publishes.
          React.startTransition(() => {
            if (offered.matches === pending && shown !== offered) {
              publish(shown)
            }
            reconcile(router.state)
          })
        })
      } else if (
        stores._matchLocation !== offered.location &&
        stores.status.get() === 'idle'
      ) {
        // A rewrite during onResolved can reparse the resolved entry before
        // the batch flushes. Capture it before the request location changes.
        React.startTransition(() => reconcile(router.state))
      }
    })
    React.startTransition(() => reconcile(router.state))
    return () => {
      before()
      subscription.unsubscribe()
    }
  }

  function connect() {
    const owner = router._rendered!

    function offer(matches: Array<AnyRouteMatch>) {
      const frame = {
        matches,
        location: stores._matchLocation ?? stores.location.get(),
        ids: stores.ids.get(),
      }
      if (!router._pending) {
        publish(frame)
        return
      }
      // Only a timed fallback must reveal immediately. Let Suspense hide
      // (not unmount) the previous route subtree, outside any layout effect.
      const tx = router._tx
      const expected = owner[0]
      queueMicrotask(() => {
        if (
          router.startTransition === start &&
          router._tx === tx &&
          owner[0] === expected
        ) {
          flushSync(() => publish(frame))
        }
      })
    }

    const start: AnyRouter['startTransition'] = (commit, expected) =>
      new Promise((resolve) => {
        settleOwner(owner, false)
        owner.push(expected, resolve)
        const tx = router._tx
        React.startTransition(() => {
          commit()
          if (router._tx === tx && owner[0] === expected) {
            offer(expected)
          }
        })
      })
    router.startTransition = start
    const pending = router._pending
    if (
      pending &&
      pending[0 /* generation */] === router._tx &&
      pending[4 /* ack */]
    ) {
      offer(owner[0] ?? stores.matches.get())
    } else if (owner[0] && owner[0] !== offered.matches) {
      // A different provider may have published the final matches already.
      // Adopt its exact array, never the computed copy or a successor's lane.
      if (
        owner[0] === router._committed &&
        !router._tx?.[3 /* matches */].length
      ) {
        const matches = owner[0]
        React.startTransition(() => offer(matches))
      } else {
        settleOwner(owner, false)
      }
    } else {
      // onResolved can mount the outlet inside the store batch, before the
      // provider's observer runs. Pair the mount receipt with the new view.
      React.startTransition(() => reconcile(router.state))
    }
  }

  return {
    router,
    connect,
    get mountMatches() {
      // The computed core array is not necessarily the array React rendered.
      return offered.matches
    },
    get location() {
      return shown.location
    },
    isDeparting(id: string, location: ParsedLocation) {
      return (
        offered.location === location && !routes.get(id)?.match.current.value
      )
    },
    useCommittedFrame() {
      // One hydration snapshot serves all hash links, including those inside
      // boundaries that hydrate later. A client-only mount needs no marker.
      if (!useHydrated()) {
        hydration ??= createStore(false)
      }
      React.useLayoutEffect(observe, [observe])
      const frame = use(publication) ?? shown
      const committing = frame === offered ? lane : undefined
      React.useLayoutEffect(() => {
        // A synchronous load in a child layout can already have offered
        // another frame. Its base is the one React just committed.
        shown = frame
        if (committing?.firstState) {
          aggregate!.snapshot!.initial = committing.firstState
          committing.firstState = undefined
        }
        if (lane === committing) {
          lane = undefined
        }
      }, [committing, frame])
      const bases = use(activations)
      React.useLayoutEffect(() => {
        for (const base of bases) {
          base.initial = undefined
        }
        if (bases === pendingBases && bases.length) {
          pendingBases = []
        }
      }, [bases])
    },
    useFrame() {
      return (use(publication) ?? shown).matches
    },
    useMatch(id: string) {
      return useInput(route(id).match, lane, () =>
        shown.matches.find((match) => match.routeId === id),
      )
    },
    useOutlet(id: string) {
      return useInput(route(id).outlet, lane, () =>
        outlet(shown, shown.matches[shown.ids.indexOf(id)]),
      )
    },
    useState<S>(
      target: AnyRouter,
      select: (input: State) => S,
      sharing?: boolean,
    ) {
      // The compatibility store also publishes pending/idle changes. Both
      // modes filter these so a location-only reader doesn't animate twice.
      const local = target === router
      return useFilteredValue(
        local
          ? localState()
          : foreignState(targets, target.stores.__store, activate),
        local ? lane : undefined,
        readState,
        select,
        sharing,
      )
    },
    useSelector<K extends keyof Snapshots, S>(
      key: K,
      select: (input: Snapshots[K]) => S,
      compare?: (a: S, b: S) => boolean,
      sharing?: boolean,
    ) {
      return useValue(
        sources[key],
        lane,
        () => shown[key],
        select,
        sharing,
        true,
        compare,
      )
    },
    useLink(
      select: (location: ParsedLocation) => LinkState,
      hydrate?: false | ((state: LinkState) => LinkState),
    ) {
      const state = useFilteredValue(
        sources.location,
        lane,
        () => shown.location,
        select,
      )
      // Only a matching hash can differ from the inactive server markup.
      return hydrate && state[1 /* isActive */] && hydration && !use(hydration)
        ? hydrate(state)
        : state
    },
    useField<T, S>(opts: MatchFieldOptions<T, S>, field?: MatchField) {
      const id = opts.from ?? use(matchContext)!
      const sharing =
        opts.structuralSharing ?? router.options.defaultStructuralSharing
      const slot = route(id)
      let source = field ? slot.values.get(field) : (slot.match as Cell<unknown>)
      if (field && !source) {
        const current = slot.match.current.value
        source = cell<unknown>(current ? current[field] : missingMatch)
        slot.values.set(field, source)
      }
      function project(value: unknown) {
        if (field ? value === missingMatch : value === undefined) {
          return missingMatch
        }
        return opts.select ? opts.select(value as T) : value
      }
      function readBase() {
        const match = shown.matches.find((m) => m.routeId === id)
        if (field) {
          return match ? match[field] : missingMatch
        }
        return match
      }
      return useValue(
        source!,
        lane,
        readBase,
        project,
        sharing,
        !!opts.select || !!sharing,
      )
    },
  }
}

export type Presentation = ReturnType<typeof createPresentation>

// InnerWrap can read the presentation while withholding its children. Only
// MatchesInner acknowledges rendering, but the wrapper's links must stay live.
function PresentationProvider({
  view,
  children,
}: {
  view: Presentation
  children: React.ReactNode
}) {
  view.useCommittedFrame()
  return (
    <presentationContext.Provider value={view}>
      {children}
    </presentationContext.Provider>
  )
}

export function RouterProvider<
  TRouter extends AnyRouter = RegisteredRouter,
  TDehydrated extends Record<string, any> = Record<string, any>,
>({
  mode = 'selectors',
  ...props
}: RouterProps<TRouter, TDehydrated> & { mode?: Mode }) {
  const { router } = props
  if (isServer ?? router.isServer) {
    return <StandardProvider {...props} />
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks -- client only
  const view = React.useMemo(
    () => createPresentation(router, mode),
    [router, mode],
  )
  return (
    <PresentationProvider key={mode} view={view}>
      <StandardProvider {...props} />
    </PresentationProvider>
  )
}
