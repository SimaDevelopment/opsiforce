---
name: frontend-design
description: Design polished, visually distinctive frontend UIs that avoid generic "AI template" aesthetics. Use when starting a new app to establish visual identity, or when the UI needs to look more professional, creative, or distinctive. Load this skill at the beginning of every new app.
---

# Frontend Design — Building Distinctive Apps

Every app must have its own visual identity. Avoid the generic "AI-built" look: gray backgrounds, default fonts, symmetrical card grids, purple gradients on white. Be intentional and bold.

## Phase 1: Creative Direction (before writing any code)

Before touching CSS or components, decide:

1. **Purpose** — What does this app do? Who uses it?
2. **Tone** — Pick a direction and commit:
   - Brutally minimal (lots of whitespace, monochrome, sharp edges)
   - Warm & organic (rounded shapes, earthy tones, soft shadows)
   - Bold & playful (bright accents, large type, bouncy motion)
   - Editorial / magazine (dramatic typography, asymmetric layout, strong imagery)
   - Luxury / refined (dark backgrounds, gold/silver accents, thin fonts)
   - Industrial / utilitarian (dense data, monospace, high-contrast)
   - Soft / pastel (light backgrounds, muted colors, gentle transitions)
3. **Differentiation** — What makes this app visually memorable? Pick at least one standout element.

**Vary your designs.** Don't converge on the same choices every time. A recipe app should look nothing like a finance dashboard.

## Phase 2: Theme Setup

Pick a brand color that fits the tone. This section is only about *which* colors to choose; the `ui` skill's theming rules wire them into `index.css` (OKLCH variables, `@theme inline`, semantic tokens, radius, dark mode).

### Starter palettes by app type

| App type | Direction | OKLCH primary |
|---|---|---|
| Finance / Analytics | Cool, trustworthy | `oklch(0.55 0.2 235)` — blue |
| Health / Wellness | Calm, natural | `oklch(0.55 0.15 165)` — teal |
| Social / Creative | Vibrant, expressive | `oklch(0.55 0.2 300)` — purple |
| Food / Restaurant | Warm, inviting | `oklch(0.6 0.18 45)` — orange |
| Productivity | Focused, sharp | `oklch(0.5 0.22 260)` — indigo |
| E-commerce | Fresh, actionable | `oklch(0.55 0.17 160)` — emerald |
| Education | Bright, accessible | `oklch(0.65 0.16 85)` — amber |

Don't just pick a primary — also choose `--accent`, `--destructive`, and chart colors. A cohesive palette is 1 dominant color + 1 accent + neutral grays. Make dark mode **intentional**, not a raw inversion: slightly lighter / more saturated primaries, softer backgrounds.

## Phase 3: Typography Hierarchy

Use consistent, clear hierarchy: page title `text-3xl font-bold tracking-tight`, section heading `text-xl font-semibold`, card title `text-base font-medium`, body `text-sm text-muted-foreground`, label `text-xs text-muted-foreground uppercase tracking-wider`.

**Rules:**
- One `text-3xl` heading per page — it's the page's identity
- Body text is `text-sm`, secondary info is `text-muted-foreground`
- Use `tracking-tight` on large headings, `tracking-wider` on small labels
- Pair large bold headings with a lighter subtitle for contrast

## Phase 4: Layout & Spacing

### Page container
`mx-auto max-w-6xl px-4 sm:px-6 py-6 sm:py-8`

### Section spacing — `flex flex-col gap-6` or `gap-8` between major sections

### Card grid
`grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`

### Consistent padding
- Cards: `p-4` or `p-6`
- List items: `px-4 py-3`
- Page sections: `py-6` or `py-8`

### Don't be afraid of asymmetry
- 2/3 + 1/3 split: `grid-cols-3` → `lg:col-span-2` + `lg:col-span-1`
- Sidebar layouts (always via the responsive App Shell in the `ui` skill), offset hero sections, mixed card sizes add visual interest

## Phase 5: Visual Polish

### Shadows & depth
- Standard card: `rounded-xl border bg-card p-6 shadow-sm`
- Interactive card: add `hover:shadow-md transition-shadow`
- Hero / CTA card: `rounded-xl bg-primary text-primary-foreground p-8 shadow-lg`

### Transitions on everything interactive
`transition-colors` on buttons and links, `transition-shadow` on hover cards; for several properties list each one, e.g. `transition-[color,box-shadow]`.

### Colored status badges (not just gray)

A status pill is a `Badge`. Give each state its own hue:

```tsx
<Badge className="border-transparent bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400">Active</Badge>
<Badge className="border-transparent bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">Pending</Badge>
<Badge variant="destructive">Failed</Badge>
```

Success / warning / info have no semantic token, so these fixed light + `dark:` colour pairs are the **one** sanctioned use of raw Tailwind colours. Everything else, numeric metrics included, takes semantic tokens and `Badge` variants.

### Subtle backgrounds for sections
`bg-muted/50 rounded-xl p-6` for a soft section, `bg-primary/5 rounded-xl p-6` for a tinted one.

### Gradient accents (use sparingly)
`bg-gradient-to-r from-primary/10 via-transparent to-accent/10 p-8 rounded-xl`

## Common Layout Patterns

### Dashboard
Title and subtitle, then a responsive row of stat cards (icon + number + trend), then a `lg:grid-cols-3` grid with the main chart or table at `lg:col-span-2` beside one side widget, sections separated by `gap-8`.

### List page with header + actions
A `justify-between` header row with the title and a count on the left and the primary action (`Plus` icon + label) on the right, then the filter bar, then the list or grid.

### Empty state (friendly, not blank)
A centered column (`py-16 text-center`): a muted icon in a `rounded-full bg-muted p-4` circle, a `text-lg font-medium` heading, one `max-w-sm` line of muted text, and the primary action button.

## Anti-Patterns — What Makes Apps Look Like "AI Slop"

1. **Default gray everything** — no brand color, no personality. Pick a real color.
2. **Symmetrical card grids** — 4 identical cards in a row with icon + title + description. Break the grid.
3. **No hover/transition states** — flat, lifeless UI. Add `hover:` and `transition-*` to everything interactive.
4. **Wall of text** — no visual hierarchy. Use headings, badges, icons, and muted text to create rhythm.
5. **Giant buttons** — oversized CTAs that dominate. Use `size="sm"` for secondary actions.
6. **Purple gradient on white** — the most clichéd "AI app" look. Be more creative.
7. **Cramped layout** — no breathing room. Use generous `gap-*`.

## Design Checklist

Before finishing any app, verify:

- [ ] Brand color set (not default gray)
- [ ] Dark mode vars customized (not just inverted)
- [ ] Clear typography hierarchy (one large heading per page)
- [ ] Cards have `rounded-xl border shadow-sm`
- [ ] All interactive elements have hover states and transitions
- [ ] Empty states handled with icon + message + CTA
- [ ] Icons used in buttons and navigation (Lucide)
- [ ] Mobile-responsive: grid breakpoints, and a sidebar app built as the `ui` skill's Responsive App Shell
- [ ] Consistent spacing between sections
- [ ] At least one "standout" visual element that makes the app distinctive
