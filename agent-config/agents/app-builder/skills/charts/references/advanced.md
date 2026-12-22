# Charts — advanced

Live/streaming data, many-chart dashboard performance, and the less-common chart variants. The project rules from `SKILL.md` (ResponsiveContainer, theme tokens, custom tooltip, theme classes on grid and axes, empty data) apply here too.

## Composed chart (mixed types)

When one viewpoint needs a bar (totals) plus a line (trend) plus an area (band), put `Area`, `Bar` and `Line` children in one `ComposedChart`; they render in child order, so list the band first.

## Radar chart

For comparing several quantitative variables on one shape (skills, ratings, feature coverage): `RadarChart` with `PolarGrid`, `PolarAngleAxis`, `PolarRadiusAxis` and a `Radar` series.

## Radial bar chart

For progress rings and part-of-whole gauges. Add `<PolarAngleAxis type="number" domain={[0, 100]} tick={false} />`; without it the ring scales to the largest value, so a single 40% value draws a full circle.

## Brush (zoom range selector)

For long time series, a `<Brush dataKey="date" />` child adds a draggable range selector below the chart; color its `stroke` with a chart token.

## Synchronized charts

Link the cursor and tooltip across multiple charts with the same `syncId`.

**Scope `syncId` to one dashboard.** Every chart sharing an id syncs, including ones elsewhere on the page — a reused id links charts that shouldn't move together.

## Performance

For dashboards with several charts or live data:

1. **Stable references** — wrap function `dataKey`s and other inline function props in `useCallback`.
2. **Memoize the chart** with `React.memo` when its parent re-renders frequently.
3. **Aggregate large datasets** — bin or downsample in a `useMemo` before rendering. Recharts paints every point; >1000 points per series is usually wasted.
4. **Disable animation for streaming data** — `isAnimationActive={false}` on the series prevents re-animating on every update.
5. **Debounce mouse handlers** — `onMouseMove` fires at every pixel.

## Real-time data

Keep a fixed window of points (append the new one, drop the oldest) so the array never grows, set `isAnimationActive={false}` on the series, and use `domain={["auto", "auto"]}` on the value axis.

For server-driven data, prefer `useQuery` from the `data-fetching` skill over `useEffect` polling.
