---
'@tanstack/react-router': patch
---

Share subscriptions for React route data hooks so match updates skip selectors for unchanged params, search, loader data, loader dependencies and route context. `useMatch` still observes live fetching progress.
