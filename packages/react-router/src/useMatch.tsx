'use client'

import * as React from 'react'
import { useSelector } from '@tanstack/react-store'
import { invariant } from '@tanstack/router-core'
import { isServer } from '@tanstack/router-core/isServer'
import { dummyMatchContext, matchContext } from './matchContext'
import {
  missingMatch,
  usePresentation,
  useStructuralSharing,
} from './presentation'
import { useRouter } from './useRouter'
import type { MatchField, MatchFieldOptions } from './presentation'
import type {
  StructuralSharingOption,
  ValidateSelected,
} from './structuralSharing'
import type {
  AnyRouter,
  MakeRouteMatch,
  MakeRouteMatchUnion,
  RegisteredRouter,
  StrictOrFrom,
  ThrowConstraint,
  ThrowOrOptional,
} from '@tanstack/router-core'

export interface UseMatchBaseOptions<
  TRouter extends AnyRouter,
  TFrom,
  TStrict extends boolean,
  TThrow extends boolean,
  TSelected,
  TStructuralSharing extends boolean,
> {
  select?: (
    match: MakeRouteMatch<TRouter['routeTree'], TFrom, TStrict>,
  ) => ValidateSelected<TRouter, TSelected, TStructuralSharing>
  shouldThrow?: TThrow
}

export type UseMatchRoute<out TFrom> = <
  TRouter extends AnyRouter = RegisteredRouter,
  TSelected = unknown,
  TStructuralSharing extends boolean = boolean,
  TThrow extends boolean = true,
>(
  opts?: UseMatchBaseOptions<
    TRouter,
    TFrom,
    true,
    TThrow,
    TSelected,
    TStructuralSharing
  > &
    StructuralSharingOption<TRouter, TSelected, TStructuralSharing>,
) => ThrowOrOptional<UseMatchResult<TRouter, TFrom, true, TSelected>, TThrow>

export type UseMatchOptions<
  TRouter extends AnyRouter,
  TFrom extends string | undefined,
  TStrict extends boolean,
  TThrow extends boolean,
  TSelected,
  TStructuralSharing extends boolean,
> = StrictOrFrom<TRouter, TFrom, TStrict> &
  UseMatchBaseOptions<
    TRouter,
    TFrom,
    TStrict,
    TThrow,
    TSelected,
    TStructuralSharing
  > &
  StructuralSharingOption<TRouter, TSelected, TStructuralSharing>

export type UseMatchResult<
  TRouter extends AnyRouter,
  TFrom,
  TStrict extends boolean,
  TSelected,
> = unknown extends TSelected
  ? TStrict extends true
    ? MakeRouteMatch<TRouter['routeTree'], TFrom, TStrict>
    : MakeRouteMatchUnion<TRouter>
  : TSelected

/**
 * Read and select the nearest or targeted route match.
 * @link https://tanstack.com/router/latest/docs/framework/react/api/router/useMatchHook
 */
export function useMatch<
  TRouter extends AnyRouter = RegisteredRouter,
  const TFrom extends string | undefined = undefined,
  TStrict extends boolean = true,
  TThrow extends boolean = true,
  TSelected = unknown,
  TStructuralSharing extends boolean = boolean,
>(
  opts: UseMatchOptions<
    TRouter,
    TFrom,
    TStrict,
    ThrowConstraint<TStrict, TThrow>,
    TSelected,
    TStructuralSharing
  >,
): ThrowOrOptional<UseMatchResult<TRouter, TFrom, TStrict, TSelected>, TThrow> {
  return useMatchField(opts) as ThrowOrOptional<
    UseMatchResult<TRouter, TFrom, TStrict, TSelected>,
    TThrow
  >
}

export function useMatchField<T, S>(
  opts: MatchFieldOptions<T, S>,
  field?: MatchField,
): unknown {
  const router = useRouter()
  const view =
    (isServer ?? router.isServer)
      ? null
      : // eslint-disable-next-line react-hooks/rules-of-hooks -- client only
        usePresentation(router)
  let result: unknown
  if (view) {
    result = view.useField(opts, field)
  } else {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- fixed by the provider
    const nearest = React.useContext(
      opts.from ? dummyMatchContext : matchContext,
    )
    const store = router.stores.getMatchStore(opts.from ?? nearest!)
    if (isServer ?? router.isServer) {
      const match = store.get()
      if (match) {
        const value = field ? match[field] : match
        return opts.select ? opts.select(value) : value
      }
      result = missingMatch
    } else {
      // eslint-disable-next-line react-hooks/rules-of-hooks -- fixed by the provider
      const select = useStructuralSharing(
        (value: T) => (opts.select ? opts.select(value) : value),
        opts.structuralSharing ?? router.options.defaultStructuralSharing,
      )
      // eslint-disable-next-line react-hooks/rules-of-hooks -- fixed by the provider
      result = useSelector(store, (match) =>
        match ? select(field ? match[field] : match) : missingMatch,
      )
    }
  }
  if (result !== missingMatch) {
    return result
  }

  if (opts.shouldThrow ?? true) {
    if (process.env.NODE_ENV !== 'production') {
      throw new Error(
        `Invariant failed: Could not find ${opts.from ? `an active match from "${opts.from}"` : 'a nearest match!'}`,
      )
    }

    invariant()
  }

  return undefined
}
