# Native Timezones (@date-fns/tz)

All of `TZDate`, `tz`, `tzOffset`, `tzName` and `tzScan` import from `@date-fns/tz`.

## Two primary patterns

Pick by where the zone context belongs.

### Pattern A: `TZDate` as the date value

- Use when the date object itself should carry a zone: a domain value tied to a specific location, e.g. a store's local opening time.

```ts
const sg = new TZDate(2026, 2, 1, "Asia/Singapore");
const plus2 = addHours(sg, 2);
```

The result of date-fns arithmetic on a `TZDate` stays in that zone.

### Pattern B: `in` context option

- Use when inputs are mixed (e.g. UTC ISO strings) and only the calculation needs a deterministic zone.

```ts
differenceInBusinessDays("2026-03-10T20:00:00Z", "2026-03-01T20:00:00Z", {
  in: tz("America/New_York"),
});
```

## Utility functions

- `tzOffset(zone, date)` returns offset minutes with zone-sign convention.
- `tzName(zone, date, format?)` returns readable timezone names.
- `tzScan(zone, { start, end })` returns DST/offset transition points.
