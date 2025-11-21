import { createFileRoute } from '@tanstack/react-router'
import { makeQueryOptions } from '~/queryOptions';
import { Link } from '@tanstack/react-router';

export const Route = createFileRoute('/repro/foo')({
  component: RouteComponent,
  loader: ({context}) => {
    const queryOptions = makeQueryOptions(`repro`);
    context.queryClient.fetchQuery(queryOptions)
  }
})

function RouteComponent() {
  return <div>Hello "/repro/foo"! <Link to="/repro/bar">Go to /repro/bar</Link></div>
}
