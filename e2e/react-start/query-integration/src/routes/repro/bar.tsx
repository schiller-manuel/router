import { createFileRoute } from '@tanstack/react-router'
import { makeQueryOptions } from '~/queryOptions';

export const Route = createFileRoute('/repro/bar')({
  component: RouteComponent,
  loader: ({context}) => {
    const queryOptions = makeQueryOptions(`repro`);
    context.queryClient.fetchQuery(queryOptions)
  }
})

function RouteComponent() {
  return <div>Hello "/repro/bar"!</div>
}
