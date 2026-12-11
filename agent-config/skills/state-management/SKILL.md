---
name: state-management
description: Client-side state management with Zustand — global stores, selectors, useShallow, middleware (persist, devtools, immer) and the slices pattern. Use for shared UI state across components — filters, selections, sidebar/modal state, shopping cart, undo history, drag state, multi-step wizard state, anything read or written by more than one component. Do NOT use for server data (use data-fetching) or URL-synced state (use useSearchParams from react-router). Load whenever a component needs state that isn't local to it.
---

# State Management

Zustand v5 is already installed in the template. It holds client state that more than one component reads or writes.

## Which state goes where

| Need | Use |
|---|---|
| Local to one component | `useState` |
| A changing value that needs no re-render (pointer position, scroll) | `useRef` |
| Shared across components (UI flags, selections, open dialogs, board state) | **Zustand** |
| Server data from `/api` | the `data-fetching` skill (TanStack Query): caching, retries, invalidation and cancellation are what a store-as-fetcher gives up |
| Form state | react-hook-form |
| Filters, sort or page that belong in the URL | `useSearchParams` from react-router |
| UI preferences that survive a reload (collapsed panels, last tab) | Zustand `persist`; App data lives in the database through the backend |

## Rules

- **Create stores with `create<T>()(...)`, double parentheses, even without middleware.** The single-parenthesis form breaks type inference once middleware is added. Middleware nests inside it, outer wrapping inner: `create<T>()(devtools(persist(immer(...))))`.
- **Select exactly what a component reads**: one selector per value, `useStore((s) => s.count)`, or several values through `useShallow` from `zustand/shallow`. A selector that builds a new object or array on every call loops forever in v5 (`Maximum update depth exceeded`); calling `useStore()` with no selector re-renders on every change.
- **Derive in the selector** (`useStore((s) => s.items.length)`) and store only the source values.
- **Update immutably through `set`**, with an updater when the next value depends on the current one: `set((s) => ({ count: s.count + 1 }))`. Actions only update state.
- **Export the hook, not the store instance.** Keep the initial state in a constant so a reset is `set(initialState)`.
- **`persist`**: a unique `name` per store, `createJSONStorage(() => localStorage)`, and transient fields left out with `partialize`. `persist` and `createJSONStorage` both import from `zustand/middleware`.
- **Slices**: annotate each as `StateCreator<CombinedStore, [], [], ThisSlice>` and spread them into one `create<CombinedStore>()((...a) => ({ ...sliceA(...a), ...sliceB(...a) }))`.
- **`immer` middleware** needs the `immer` package: `yarn add immer` first.
- **Non-React code** (workers, listeners, services) uses `createStore` from `zustand/vanilla` with `getState()` and `subscribe()`.

Zustand docs: https://zustand.docs.pmnd.rs/ (TypeScript guide: https://zustand.docs.pmnd.rs/guides/typescript).
