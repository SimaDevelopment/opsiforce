# Styling

## Semantic colors only

Use semantic tokens (`bg-primary`, `text-muted-foreground`, `bg-card`, `text-destructive`). Never raw Tailwind colors (`bg-blue-500`, `text-gray-600`). Light/dark switching is automatic via CSS variables in `index.css`: `bg-primary text-primary-foreground`, not `bg-blue-500 text-white`; `text-muted-foreground`, not `text-gray-600`.

## No raw color values for status / metrics

Use `Badge` variants or semantic tokens — never `text-emerald-600`, `text-red-500`, etc. A positive change is `<Badge variant="secondary">+20.1%</Badge>`, a negative one `text-destructive`.

**Status pills** (Active / Pending / Failed) follow the `frontend-design` skill's §Colored status badges, the one place raw Tailwind hues belong.

## Built-in variants first

If a component has a variant for what you want, use it — never hand-stack utilities: `<Button variant="outline">`, not `border border-input bg-transparent hover:bg-accent` on a default `Button`.

## `className` is for layout, not appearance

OK to override: spacing (`mt-4`, `mx-auto`), size (`max-w-md`), position. Not OK: colors, typography, decoration. To restyle, change `variant`, semantic token, or CSS variable.

## No `space-x-*` / `space-y-*`

Use `gap-*` with `flex` or `grid`. `space-*` adds margin to siblings, which fails on `flex-wrap` and is wrong on the last child. `flex flex-col gap-4`, not `space-y-4`.

## `size-*` over `w-* h-*` when equal

`size-10`, not `w-10 h-10`. Applies to icons, avatars, skeletons, anything square.

## Use `truncate`, not the long form

`truncate` already means `overflow-hidden text-ellipsis whitespace-nowrap`.

## `dark:` only where no token exists

Semantic tokens switch with the theme on their own, so write them without a `dark:` variant. Reserve `dark:` for values that have no token: status hues and visibility toggles such as `dark:hidden`. `bg-background text-foreground`, not `bg-white dark:bg-gray-950 text-gray-900 dark:text-gray-50`.

## `cn()` for conditional classes

No template-literal ternaries inside `className`: `cn("flex items-center", isActive ? "bg-primary" : "bg-muted")`, with `cn` from `frontend/src/lib/utils.ts` (`@/lib/utils`).

## No manual `z-index` on overlays

`Dialog`, `Sheet`, `AlertDialog`, `DropdownMenu`, `Popover`, `Tooltip`, `HoverCard` already stack correctly via their portals. Adding `z-50` or `z-[999]` breaks the relative ordering.

## Typography niceties

- `…` not `...` — single ellipsis character, not three dots.
- Curly quotes `"` `"` and `'` `'` — not straight `"` or `'`.
- Non-breaking spaces between value and unit, in commands, and in brand names: `10 MB`, `⌘ K`, `Acme Inc`.
- Loading states end with an ellipsis: `"Loading…"`, `"Saving…"`.
- Use `font-variant-numeric: tabular-nums` (Tailwind: `tabular-nums`) for number columns and side-by-side comparisons — keeps digits aligned.
- `text-balance` (or `text-pretty`) on headings — prevents widows/orphans on multi-line titles.

## Content handling

- Long text inside narrow containers: `truncate`, `line-clamp-N`, or `break-words`. Pick one based on whether you want a single line, N lines, or a hard wrap.
- **Flex children need `min-w-0` to allow text truncation** — without it, the child's intrinsic width forces the parent wider instead of truncating. Common gotcha.
- Render `""`, `[]`, and `null` deliberately: a placeholder or hint for a single value, the `frontend-design` skill's empty state for an empty list or page.
- User-generated content: design for *short, average, and very long* inputs. Test with names like "X" and "한국어로 된 매우 긴 이름".

## Hover & focus visual contrast

Interactive elements need a `hover:` state that **increases contrast** vs. rest. Full rule in `accessibility.md`.
