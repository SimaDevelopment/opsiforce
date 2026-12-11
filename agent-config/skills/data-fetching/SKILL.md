---
name: data-fetching
description: Data fetching and server state for the frontend with TanStack Query v5 — queries, mutations, query keys, cache invalidation, pagination and error handling — plus calling third-party HTTP APIs from the backend. Use whenever the App makes an API request, calls /api, mutates server state, or talks to an external API.
---

# Data Fetching

**v5 changes from v4:** `isLoading` → `isPending`, `cacheTime` → `gcTime`, `keepPreviousData` is now `placeholderData: keepPreviousData`, callbacks (`onSuccess`/`onError`) removed from `useQuery` (still on `useMutation`).

## When to use what

| Need | Use |
|---|---|
| Read data in a React component | `useQuery` |
| Read many items in parallel (dynamic count) | `useQueries` |
| Paginated/infinite list | `useInfiniteQuery` |
| Create / update / delete from a component | `useMutation` |
| File upload | the `react-dropzone` skill (base64 JSON body — the backend has no multipart parser) |
| Call an external API (with API key) | `fetch`/`axios` from a NestJS service — never the frontend |

## useQuery

- The `queryKey` includes every variable the `queryFn` reads; gate a query on a missing variable with `enabled`.
- Always pass the `signal` from the `queryFn` context to `fetch`/`axios`: TanStack cancels in-flight requests when the key changes or the component unmounts. Without it, fast typing in a search box wastes bandwidth and races.

## useMutation

Invalidate in `onSuccess` every query the change affects — the detail, the list, any counts, related entities. Use `variables` (the args to `mutate()`) to know which keys to hit.

## Query keys — rules

1. **Always an array** at the top level (not a string, not an object).
2. **Include every variable** the `queryFn` reads. Missing deps cause stale-data bugs and cache collisions across users/filters.
3. **Hierarchical**: `[entity, id, sub-resource, { filters }]`, so a prefix invalidates every level below it.
4. **JSON-serializable**: no functions, class instances, or `Symbol`s. Use `date.toISOString()` for dates.

In an App with more than a handful of queries, keep the keys in one key-factory module per entity (bundled with their `queryFn` through `queryOptions`), so invalidation and prefetching share one definition.

For optimistic updates, infinite/parallel queries, select transforms, or prefetch-on-hover, Read references/advanced-patterns.md.

## staleTime + gcTime

`staleTime` = how long data is considered fresh (no background refetch on remount). Default `0` = refetch on every mount.
`gcTime` = how long inactive (unobserved) data stays in the cache before being garbage collected. Default 5 min.

| Data type | staleTime |
|---|---|
| Real-time (live feeds) | `0` |
| Frequently changing (notifications) | 30s – 1m |
| User content | 1 – 5m |
| Reference data (categories, config) | 10 – 30m |
| Static | `Infinity` |

Set a default on the `QueryClient` (`defaultOptions.queries.staleTime`) and override per query.

## Pagination — keep previous data while loading

Paginated queries set `placeholderData: keepPreviousData`, so page N stays on screen while page N+1 loads; dim the UI with `isPlaceholderData` meanwhile.

## Error handling

`fetch` doesn't throw on 4xx/5xx, so a bare `.then(r => r.json())` hands an error body to the UI as data. Every `queryFn`/`mutationFn` goes through one wrapper that throws on a non-OK response:

```tsx
async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, options)
  if (!res.ok) {
    const error = await res.json().catch(() => ({ message: res.statusText }))
    throw new Error(error.message || `HTTP ${res.status}`)
  }
  return res.json()
}
```

TanStack retries a failed query 3 times by default; for non-retriable failures (4xx), set `retry: false` or a function that inspects the error.

## Raw HTTP — fetch and axios

Every internal `/api/...` call in a component goes through `useQuery`/`useMutation`. Raw `fetch` or `axios` lives only inside a `queryFn`/`mutationFn`, or in backend services. Reach for an `axios.create({ baseURL: "/api", timeout })` instance when you want interceptors or timeouts; it takes the same `signal`.

## Calling external APIs — go through the backend

External API calls must originate from the **backend**, never the frontend. Frontend code is public, so any secret in the bundle is exposed. A NestJS service reads the API key from the App's config (the `platform` skill's §App config and secrets) with the starter's `appConfig` helper, encodes user input into the URL with `encodeURIComponent` or `URLSearchParams`, and throws on a non-OK response. The frontend then calls that backend endpoint with `useQuery` like any other.

## Common mistakes

1. **`staleTime: 0` everywhere** — refetches on every mount, kills perceived performance. Match staleTime to data volatility.
