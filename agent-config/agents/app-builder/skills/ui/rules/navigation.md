# Routing & URL state

How a user moves through a multi-page app and how that movement is reflected in the URL: React Router v7 routing, breadcrumbs, and list pages whose search / filter / sort / pagination live in the URL. The visual **app shell** (sidebar + mobile hamburger) lives in [patterns.md](patterns.md) → "Responsive App Shell".

All Radix primitives below are pre-installed.

## Routing (React Router v7)

### Setup in App.tsx

Read `frontend/src/App.tsx`: it already ships `BrowserRouter`, a layout route and the `*` catch-all. Add each page as a `<Route>` inside the layout route, before the catch-all.

### Layout route (shared nav + content area)

The template's `Layout` in `frontend/src/App.tsx` is a top nav of `NavLink`s over a `<main>` that renders `<Outlet />`.

**Key:** `<Outlet />` renders the matched child route. This is how you share a navbar/sidebar across all pages.

> For a **sidebar** app, use the **Responsive App Shell** ([patterns.md](patterns.md) → "Responsive App Shell") as the `element` of the layout route instead of this top-nav `Layout` — it already carries the mobile hamburger drawer.

### URL params

`useParams()` returns `string | undefined`; a query keyed on a param needs `enabled: !!id` (§Common mistakes).

### Search params (filters, pagination in URL)

Read each value with `searchParams.get(key) ?? default` and write through the updater form of `setSearchParams` so other params survive. The full pattern is §URL-synced search, filter, sort, pagination below.

### Navigate programmatically

`useNavigate()`: `navigate(path)`, `navigate(-1)` to go back, `{ replace: true }` to replace the history entry.

### 404 catch-all

The template's `NotFound` in `frontend/src/App.tsx` is the catch-all page; give it a "Go home" link when the app has more than one page. Place `<Route path="*" element={<NotFound />} />` as the **last route** inside the layout.

### Nested routes (e.g., settings sub-pages)

Nest child `<Route>`s under a parent whose element renders `<Outlet />`; child paths are relative. `<Route index>` matches the parent path exactly (`/settings`).

## Breadcrumbs

A `<nav aria-label="Breadcrumb">` built from the route: `Link`s for every level but the last, which is plain `text-foreground` text, separated by `ChevronRight`. Label each level with the page's name (or the record's title for an `:id` segment), not the raw URL segment.

## In-page tabs

For tabbed sections within a page, use the `Tabs` component — see [patterns.md](patterns.md) → "Tabs". Style the active tab with `data-[state=active]:`. A tab the user would share or expect back after a refresh lives in the URL ([composition.md](composition.md) §URL reflects significant state); otherwise Radix keeps it internally and no `useState` is needed.

## URL-synced search, filter, sort, pagination

Combines a search input + dropdown filters + sort + pagination, all reflected in URL params so filters survive refresh and can be shared as links.

### Filter bar component

A `flex flex-wrap items-center gap-3` row: the search input, one `Select` per filter (with an "All" option) and a sort `Select`, each trigger with an `aria-label`, and a ghost "Clear" button shown only while a filter is set. One `setFilter(key, value)` writes every control:

- deletes the key when the value is the default ("all" or empty), so URLs stay short and Clear is `setSearchParams({})`;
- deletes `page`, so a new filter starts on page 1;
- uses the updater form `setSearchParams(prev => …)` so other params survive.

### Fetching filtered data with TanStack Query

The query rules (`signal`, `keepPreviousData` between pages) are the `data-fetching` skill's §useQuery and §Pagination. Put every URL value in the `queryKey`, and build the request query string with `URLSearchParams` so values are encoded.

### Pagination controls

"Page N of M" in muted text beside outline `size="sm"` Previous / Next buttons, disabled at the ends; a page change writes `page` with the updater form of `setSearchParams`.

### Debounced search (prevent API calls on every keystroke)

Keep the input's text in local state and write it to the URL about 300 ms after typing stops, and only when it differs from the URL's `q`, so loading the page does not reset `page`. When the URL's `q` changes from outside (Clear, back button), copy it back into the local text.

The backend reads these query params and returns the filtered, sorted, paginated page — see the `sqlite` and `nestjs-api` skills for the server side.

## Common mistakes

**Routing**
1. **Forgetting `<Outlet />`** in layout components — child routes won't render.
2. **Using `<a href>` instead of `<Link to>`** — causes full page reload, loses app state.
3. **Not guarding `useParams()` with `enabled: !!id`** — `useParams` returns `string | undefined`; unguarded queries fire with `undefined`.

**URL-synced filters**
4. **Not resetting page when filters change** — changing a filter should reset to page 1, or users see empty pages.
5. **Filter state held in `useState` instead of URL** — use `useSearchParams` so filters survive refresh and are shareable.
6. **Filtering large datasets client-side** — for 100+ items, filter on the backend. Client-side filtering is OK for under 100 items.
