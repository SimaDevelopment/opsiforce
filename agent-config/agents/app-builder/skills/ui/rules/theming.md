# Theming

Tailwind v4 with CSS-first configuration. **No `tailwind.config.js`** — everything lives in `frontend/src/index.css` via `@theme inline`.

## Architecture

Colors are OKLCH CSS variables in `:root` (light) and `.dark` (dark). Tailwind maps them via `@theme inline`, so `--primary` becomes `bg-primary` / `text-primary`. Read `frontend/src/index.css` for the full set.

## Color token reference

Use these through their classes — [styling.md](styling.md) §Semantic colors only.

| Token         | Tailwind class                                | Purpose                            |
| ------------- | --------------------------------------------- | ---------------------------------- |
| **Page**      | `bg-background` / `text-foreground`           | Main page background + text        |
| **Cards**     | `bg-card` / `text-card-foreground`            | Card / panel surfaces              |
| **Popover**   | `bg-popover` / `text-popover-foreground`      | Dropdown menus, popovers           |
| **Primary**   | `bg-primary` / `text-primary-foreground`      | Primary buttons, CTAs              |
| **Secondary** | `bg-secondary` / `text-secondary-foreground`  | Secondary buttons                  |
| **Muted**     | `bg-muted` / `text-muted-foreground`          | Disabled elements, hints           |
| **Accent**    | `bg-accent` / `text-accent-foreground`        | Highlights, hover states           |
| **Destructive** | `bg-destructive` / `text-destructive-foreground` | Delete buttons, errors        |
| **Borders**   | `border-border`                               | General borders                    |
| **Inputs**    | `border-input`                                | Form input borders                 |
| **Focus**     | `ring-ring`                                   | Focus rings                        |
| **Charts**    | `text-chart-1` … `text-chart-5`               | Chart colors (also `bg-`/`fill-`/`stroke-`; in charts, the `charts` skill's §Project rules) |

### Sidebar tokens (apps with sidebar nav)

| Token                   | Class                       | Purpose              |
| ----------------------- | --------------------------- | -------------------- |
| `--sidebar`             | `bg-sidebar`                | Sidebar background   |
| `--sidebar-foreground`  | `text-sidebar-foreground`   | Sidebar text         |
| `--sidebar-primary`     | `bg-sidebar-primary`        | Active sidebar item  |
| `--sidebar-accent`      | `bg-sidebar-accent`         | Hover state          |
| `--sidebar-border`      | `border-sidebar-border`     | Sidebar border       |

## Customizing for a new app's brand

Edit `:root` (and `.dark`) variables in `frontend/src/index.css`, each color with its `-foreground` pair; in `.dark` give the primary a lighter value and a foreground that contrasts with it.

OKLCH format: `oklch(lightness chroma hue)` — lightness 0–1, chroma 0–0.4 (saturation), hue 0–360.

## Border radius

Driven by `--radius` (default `0.625rem`). Sizes are computed:

| Class         | Value                                     |
| ------------- | ----------------------------------------- |
| `rounded-sm`  | `calc(var(--radius) - 4px)` = 0.375rem    |
| `rounded-md`  | `calc(var(--radius) - 2px)` = 0.5rem      |
| `rounded-lg`  | `var(--radius)` = 0.625rem                |
| `rounded-xl`  | `calc(var(--radius) + 4px)` = 0.875rem    |

## Dark mode

Toggle with `next-themes` — the starter does not ship it, so `yarn add next-themes` first. The toggle is a ghost icon `Button` with an `aria-label` that calls `setTheme` with the opposite of `resolvedTheme` (not `theme`, which is `"system"` by default), showing `Sun` with `dark:hidden` and `Moon` with `hidden dark:block`.

- Wrap `<App />` with `<ThemeProvider attribute="class">` from `next-themes` once at the root.
- When to write `dark:`: [styling.md](styling.md) §`dark:` only where no token exists.
- Set `color-scheme: dark` on `<html>` (or via the provider's `enableSystem`) so native scrollbars/inputs match.
- `<meta name="theme-color">` should match the page background.

**Hydration**: `useTheme()` returns `undefined` during SSR. Either guard with a `mounted` state or read `resolvedTheme` only after `useEffect` fires.

## Animations (`tw-animate-css`)

Composable utility classes pre-installed: `animate-in` / `animate-out` plus `fade-in`, `slide-in-from-*`, `zoom-in-*`. Combine `fade-in` + `slide-in-from-*` + `zoom-in-*` with `duration-*` and `delay-*`. Directions: `slide-in-from-{top|bottom|left|right}` with `-N` suffix for distance.

## Common mistakes

1. **Adding `tailwind.config.js`** — not needed in v4. Config lives in `index.css` via `@theme inline`.
2. **`useTheme()` without mount guard** — `theme` is `undefined` during hydration; use `resolvedTheme` after `mounted`.
3. **Forgetting `bg-background text-foreground` on the root** — without these on `<body>` or app root, dark mode shows the browser default.
4. **Hover with full opacity** — use `bg-primary hover:bg-primary/90` (opacity modifier) rather than swapping to a different token.
