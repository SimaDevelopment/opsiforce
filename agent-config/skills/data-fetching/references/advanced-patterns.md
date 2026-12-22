# Data Fetching — advanced patterns

Advanced TanStack Query v5 branches: optimistic updates, parallel queries (`useQueries`), infinite queries, `select` transforms, and prefetch-on-hover. The core (`useQuery`/`useMutation`/query keys/invalidation/`signal`/error handling) lives in the main `data-fetching` SKILL.md.

## Optimistic updates

For checkbox toggles, deletes, edits — anything where the outcome is predictable. In `onMutate`: `cancelQueries` on the affected key, snapshot it with `getQueryData`, apply the change with `setQueryData`, and return the snapshot. `onError` restores the snapshot; `onSettled` invalidates. Skipping `cancelQueries` lets an in-flight refetch overwrite the optimistic state.

For optimistic creates with a temporary id, replace the temp record in `onSuccess` with the server-returned one.

## Parallel queries — useQueries

When you need a dynamic set of items in parallel (hooks can't be called in a loop), use `useQueries` with one query per item, and `combine` to fold the results into one `data`/`isPending`/`isError`.

## Infinite queries

`useInfiniteQuery` needs `initialPageParam` and `getNextPageParam`; return `undefined` from it when there is no next page. For cursor pagination return the last page's cursor; for offset pagination return `allPages.length + 1` (or `undefined` when the last page came back short). For bi-directional, also provide `getPreviousPageParam`. Flatten `data.pages` for rendering.

## Transform with `select`

`select` runs only when the underlying data changes (memoized via structural sharing) — better than transforming inside the component on every render, and the way to pick one record or a filtered subset out of a list cache. If `select` depends on external state, wrap it in `useCallback` to keep the reference stable.

## Prefetching on intent

Call `queryClient.prefetchQuery` with the same `queryOptions` on a link's `onMouseEnter` and `onFocus` to remove perceived loading time. Prefetched data uses `gcTime` for retention, so set a non-zero `staleTime` on the query options to avoid an immediate refetch on click.
