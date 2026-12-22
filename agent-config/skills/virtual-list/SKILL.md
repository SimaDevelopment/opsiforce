---
name: virtual-list
description: Render large lists efficiently with @tanstack/react-virtual. Use when displaying 100+ items in a list, table, or grid — virtualizes rendering so only visible items are in the DOM.
---

# TanStack Virtual — Virtualized Lists

The starter does not ship it: `yarn add @tanstack/react-virtual` first.

## Virtual list (most common)

Use `useVirtualizer` with `count`, `getScrollElement` and an `estimateSize` close to the real row height; place each visible row absolutely with `transform: translateY(${virtualRow.start}px)` inside an inner `position: relative` div of height `getTotalSize()`.

**Key:** The parent (scroll) div must have a **bounded height** and `overflow: auto` — `h-[600px]`, `h-screen`, or `flex-1 overflow-auto`.

## Virtual table (combine with react-table)

Keep valid table markup: render only the visible `<tr>`s in `<tbody>`, with one spacer row above them of height `getVirtualItems()[0].start` and one below of height `getTotalSize()` minus the last visible row's `end`. Never put rows inside a `<td>`. Keep the header `sticky top-0` inside the bounded scroll container.

## Virtual grid

Virtualize rows of N cards: `count: Math.ceil(items.length / N)`, and each virtual row renders items `index * N` to `index * N + N - 1`.

## When to use

| Item count | Approach |
|---|---|
| < 100 | Regular list (no virtualization needed) |
| 100–1000 | Virtualize for smoother scroll |
| 1000+ | **Must** virtualize — DOM will lag otherwise |

## Common mistakes

1. **Wrong `estimateSize`** — set it close to actual row height. Too small = items overlap; too large = gaps.
2. **Forgetting `position: relative`** on the inner container — absolute-positioned items need a positioned parent.
