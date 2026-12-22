---
name: charts
description: Charts and data visualization with Recharts — bar, line, area, pie/donut, scatter, and composed/radar/radial variants. Plus reference lines/areas (targets, thresholds), brush (zoom), synced charts, click drill-down, custom theme-aware tooltips, sparklines in stat cards, axis formatters (currency/percentages/dates), responsive sizing, accessibility. Use whenever the user wants graphs, charts, dashboards, analytics, KPIs, trends, or any visual representation of numeric or temporal data.
---

# Charts (Recharts)

Recharts is preinstalled. Composable React + D3 charts. Charts are built by nesting components inside one of `LineChart`, `BarChart`, `AreaChart`, `PieChart`, `ScatterChart`, `RadarChart`, `RadialBarChart`, or `ComposedChart`.

## Project rules

- **Always wrap charts in `<ResponsiveContainer width="100%" height={N}>`** — without it the chart renders at 0px height. The parent must have a defined width; height must be a number, not a percentage.
- **Always use theme tokens** for colors: `var(--chart-1)` through `var(--chart-5)`. Never hardcode hex values — they break dark mode and look generic.
- **Always render a custom tooltip** so it matches the app's card/border styling (default tooltip is white-on-white in dark mode).
- **Style grid and axes with theme classes**: `className="stroke-border"` on `CartesianGrid`, `className="text-xs fill-muted-foreground"` on `XAxis` / `YAxis` / `PolarAngleAxis`.
- **Render a skeleton while loading and a message when `data.length === 0`** (§Empty / loading states) — an empty chart shows bare axes and confuses users.

## Data shape

Recharts expects an array of objects. Each object is one data point; each numeric property can be plotted as a series.

`dataKey` props map object properties to chart components: `dataKey="revenue"`, or `dataKey={(entry) => entry.revenue - entry.expenses}` for derived values (memoize the function with `useCallback` — see references/advanced.md).

## Bar chart

Round only the top: `radius={[4, 4, 0, 0]}`. **Stacked bars** share a `stackId`, and only the top bar of the stack gets `radius`. **Horizontal bar**: `layout="vertical"` on the chart, `type="number"` on `XAxis`, `type="category"` on `YAxis`.

## Line chart

`type` options: `"monotone"` (smooth, default for trend data), `"linear"`, `"step"`, `"natural"`. Set `dot={false}` for dense series, `connectNulls` to bridge gaps.

## Area chart

Fill with the stroke token at low opacity (`fillOpacity={0.2}`). **Stacked areas** share a `stackId`. A **gradient fill** is a `<linearGradient>` in `<defs>` whose stops use `var(--chart-N)`, referenced as `fill="url(#id)"`.

## Pie / donut chart

Color slices with one `<Cell>` per data row, cycling `var(--chart-1)` … `var(--chart-5)`. `innerRadius={0}` for a solid pie, `> 0` for a donut. `Cell` will be replaced by the `shape` prop in Recharts 4 — `Cell` still works today, plan to migrate when 4 ships.

## Scatter chart

Both axes take `type="number"`. For bubble charts, add `<ZAxis dataKey="size" range={[60, 400]} />` and the scatter dots scale with the third dimension.

## Reference lines and areas

For targets, thresholds, and goal markers: `ReferenceLine` (`y={…}` or `x={…}`) and `ReferenceArea` (`x1`/`x2`, `y1`/`y2`), colored with chart tokens.

For live/streaming data, large datasets, many-chart dashboards, or radar/radial/composed/synced/brush charts, Read references/advanced.md.

## Click and hover events

A series `onClick` receives the clicked row, so drill-down navigates from there. `Tooltip` takes `trigger="click"` to pin on click and `defaultIndex` for an initial selection.

## Theme-aware custom tooltip

```tsx
import type { TooltipContentProps } from "recharts"

function ChartTooltip({ active, payload, label }: Partial<TooltipContentProps<number, string>>) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-lg border bg-card p-3 shadow-md">
      <p className="text-sm font-medium mb-1">{label}</p>
      {payload.map((entry, i) => (
        <div key={i} className="flex items-center gap-2 text-sm">
          <span className="size-2.5 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-muted-foreground">{entry.name}:</span>
          <span className="font-medium">{entry.value?.toLocaleString()}</span>
        </div>
      ))}
    </div>
  )
}
```

Use on every chart: `<Tooltip content={<ChartTooltip />} />`. Recharts 3 passes `active` / `payload` / `label` only through `TooltipContentProps` (not `TooltipProps`), and `Partial` lets the element be written without props.

## Axis formatting

Format ticks with `tickFormatter`, numbers through `Intl.NumberFormat`. Parse a date-only string with `parseISO`, never `new Date()` (the `dates` skill says why):

```tsx
<XAxis dataKey="date" tickFormatter={(v) => format(parseISO(v), "MMM d")} />
```

## Custom domains

`domain` takes numbers, `"auto"`, `"dataMin"` / `"dataMax"` and offsets such as `"dataMax + 100"`; add `allowDataOverflow` when a fixed domain should clip. A log scale is `scale="log"` with `type="number"`.

## Sparkline + stat card

A KPI tile is a `Card` with the title, value and trend above a 40px-high `ResponsiveContainer` holding one `Area` (`fillOpacity={0.1}`, `strokeWidth={1.5}`). No axes, no tooltip, no grid — just the trend.

## Accessibility

`accessibilityLayer` is on by default (keyboard navigable, screen-reader compatible). Always add `role="img"` and an `aria-label` on the chart that says what it shows, e.g. "Monthly revenue, January through June 2026".

## Empty / loading states

While pending, render a `Skeleton` at the chart's height. With no rows, render a centered `text-sm text-muted-foreground` message ("No data for this range") at the same height, in place of the chart.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Axis labels overlap | `<XAxis angle={-45} textAnchor="end" height={80} />` or `interval="preserveStartEnd"`. |
| `dataKey` shows nothing | Property name typo or property is missing on some rows — Recharts silently treats `undefined` as a gap. |

## Common mistakes

Beyond the project rules above:

1. **`Cell` count mismatch** — if you map `Cell` over data you must use the same array; mismatched length leaves slices uncolored.
2. **Re-creating the data array on every render** — causes the chart to re-animate. Memoize with `useMemo` if the source data is stable.

## Resources

- Official docs: https://recharts.org/
- API reference: https://recharts.org/en-US/api
- Storybook examples: https://recharts.org/en-US/examples
