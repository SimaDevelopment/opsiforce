---
name: react-table
description: Build data tables with @tanstack/react-table — column definitions, sorting, filtering, pagination. Use when displaying tabular data, building admin panels, or showing lists.
---

# TanStack React Table

When a page keeps sort, filters or page in the URL (the `ui` skill's navigation rules), read them from `useSearchParams` and write them back in the table's `on…Change` handlers, in place of local `useState`.

## Basic table with sorting

The template ships no table component: render a plain `<table>` inside a `rounded-lg border` wrapper, cells through `flexRender`, a sortable header as a ghost `Button` that calls `column.toggleSorting()`, and date cells parsed with `parseISO`, never `new Date()` on a date-only string (the `dates` skill). Icon-only row action buttons need an `aria-label`.

## Client-side filtering

Add `getFilteredRowModel()` and drive a column filter from an `Input` through `column.setFilterValue`. For 100+ rows, filter on the backend instead (the `ui` skill's navigation rules).

## Client-side pagination

Add `getPaginationRowModel()`; Previous / Next are outline `size="sm"` buttons disabled by `getCanPreviousPage()` / `getCanNextPage()`.

## Row selection

Prepend a `select` column of `Checkbox`es (header: all rows on the page; cell: the row), each with an `aria-label`, and read the chosen rows from `getFilteredSelectedRowModel()`.

## Common mistakes

1. **Forgetting `getCoreRowModel`** — required for every table, even with other row models.
2. **Sort / filter / page in `initialState` alone** — control them through `state` + `onXChange` from the URL (top of this skill), so they survive refresh and can be shared.
3. **No row for `rows.length === 0`** — render one full-width "No results." row (`colSpan` = column count); a page with no data at all gets the `frontend-design` skill's empty state.
