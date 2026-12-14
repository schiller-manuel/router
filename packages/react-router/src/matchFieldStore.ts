import type { AnyRouteMatch, RouterReadableStore } from '@tanstack/router-core'

type MatchStore = RouterReadableStore<AnyRouteMatch | undefined>
export type MatchField =
  | '_strictParams'
  | 'params'
  | 'search'
  | 'loaderData'
  | 'loaderDeps'
  | 'context'
type Listener = (value: unknown) => void
type FieldStores = Partial<
  Record<MatchField, ReturnType<typeof createFieldStore>>
>

export const missingMatch = {}

let fieldsByStore: WeakMap<MatchStore, FieldStores> | undefined

export function getMatchFieldStore(store: MatchStore, field: MatchField) {
  fieldsByStore ??= new WeakMap()
  let fields = fieldsByStore.get(store)
  if (!fields) {
    fields = {}
    fieldsByStore.set(store, fields)
  }
  return (fields[field] ??= createFieldStore(store, field))
}

function createFieldStore(store: MatchStore, field: MatchField) {
  const get = (): unknown => {
    const match = store.get()
    return match ? match[field] : missingMatch
  }
  const listeners = new Set<Listener>()
  let stop: (() => void) | undefined

  // Keep the previous field only while observed, outside the first listener's
  // closure. Renders always read the live match, even before subscribing.
  function watch() {
    let previous = get()
    return store.subscribe(() => {
      const next = get()
      if (!Object.is(previous, next)) {
        previous = next
        listeners.forEach((listener) => listener(next))
      }
    }).unsubscribe
  }

  return {
    get,
    subscribe(listener: Listener) {
      stop ??= watch()
      listeners.add(listener)
      return {
        unsubscribe() {
          listeners.delete(listener)
          if (!listeners.size) {
            stop?.()
            stop = undefined
          }
        },
      }
    },
  }
}
