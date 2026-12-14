'use client'

import * as React from 'react'
import { getLocationChangeInfo, trimPathRight } from '@tanstack/router-core'
import { usePresentation } from './presentation'
import { useLayoutEffect } from './utils'
import { useRouter } from './useRouter'
import type { AnyRouter } from '@tanstack/router-core'

export function settleOwner(
  owner: NonNullable<AnyRouter['_rendered']>,
  rendered: boolean,
) {
  const settle = owner[1 /* settle */]
  owner.length = 0
  settle?.(rendered)
}

export function Transitioner({
  t,
}: {
  t: React.Dispatch<React.SetStateAction<AnyRouter | undefined>>
}) {
  const router = useRouter()
  const view = usePresentation(router)
  const acknowledgement = (router._rendered ??= [])
  const mounted =
    process.env.NODE_ENV !== 'production'
      ? // eslint-disable-next-line react-hooks/rules-of-hooks
        React.useRef<AnyRouter | undefined>(undefined)
      : undefined

  useLayoutEffect(() => {
    const original = router.startTransition
    // An InnerWrap can attach either renderer after a pending offer.
    const pending = router._pending
    if (pending && pending[0 /* generation */] === router._tx) {
      const ack = pending[4 /* ack */]
      if (ack && ack !== true && !acknowledgement[0]) {
        settleOwner(acknowledgement, false)
        acknowledgement.push(router.stores.matches.get(), ack)
      }
    }
    if (view) {
      view.connect()
    } else {
      router.startTransition = (fn, expected) =>
        new Promise((resolve) => {
          settleOwner(acknowledgement, false)
          acknowledgement.push(expected, resolve)
          t(router)
          React.startTransition(fn)
        })
    }
    const start = router.startTransition
    return () => {
      if (router.startTransition === start) {
        router.startTransition = original
        const settle = acknowledgement[1]
        if (settle) {
          // A replacement provider can take the same receipt in this commit.
          queueMicrotask(() => {
            if (
              router.startTransition === original &&
              acknowledgement[1] === settle
            ) {
              settleOwner(acknowledgement, false)
            }
          })
        }
      }
    }
  }, [acknowledgement, router, t, view])

  // Subscribe before canonicalizing so the initial URL has exactly one load.
  useLayoutEffect(() => {
    const unsub = router.history.subscribe(router.load)

    if (mounted?.current === router) {
      return unsub
    }
    if (mounted) {
      mounted.current = router
    }

    router.updateLatestLocation()
    const location = router.latestLocation
    const nextLocation = router.buildLocation({
      to: location.pathname,
      search: true,
      params: true,
      hash: true,
      state: true,
      _includeValidateSearch: true,
    })

    // Check if the current URL matches the canonical form.
    // Compare publicHref (browser-facing URL) consistently with server
    // canonicalization.
    if (
      trimPathRight(location.publicHref) !==
      trimPathRight(nextLocation.publicHref)
    ) {
      router.commitLocation({
        ...nextLocation,
        replace: true,
        ignoreBlocker: true,
      })
      return unsub
    }

    if (acknowledgement[1]) {
      return unsub
    }
    const resolvedLocation = router.stores.resolvedLocation.get()
    if (
      resolvedLocation?.href === location.href &&
      resolvedLocation.state.__TSR_key === location.state.__TSR_key &&
      router.stores.status.get() === 'idle'
    ) {
      // A background refresh can replace the settled data before first reveal.
      // Only a navigation owns a specific offered array.
      acknowledgement.push(undefined, (rendered) => {
        if (rendered) {
          router.emit({
            type: 'onRendered',
            ...getLocationChangeInfo(resolvedLocation, resolvedLocation),
          })
        }
      })
    } else if (!router._tx) {
      router.load({ sync: true }).catch(console.error)
    }

    return unsub
    // `mounted` exists only in development and is a stable ref when present.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, router.history])

  return null
}
