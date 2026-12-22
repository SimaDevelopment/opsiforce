---
name: dates
description: date-fns v4 with native @date-fns/tz — parsing/formatting, calculations, timezone-safe patterns, calendar pickers (react-day-picker), and common pitfalls. Use whenever working with dates, timestamps, durations, calendar pickers, due dates, schedule windows, time zones, DST, or any timezone-sensitive computation.
---

# date-fns + @date-fns/tz

## Purpose

Use this skill to implement, review, and refactor date/time code with modern `date-fns` and the native timezone package `@date-fns/tz`.

## Non-negotiable rules

- Use the native timezone package `@date-fns/tz`; never `date-fns-tz` (migrate it if you find it in legacy code).
- Parse a date-only string (`2026-04-01`) with `parseISO`, which reads it as local midnight. `new Date("2026-04-01")` and `format("2026-04-01", …)` read it as UTC midnight, so the App shows the day before for anyone west of UTC.
- Send and store a date-only value (a due date, a birthday) as `format(d, "yyyy-MM-dd")`, not `formatISO(d)`, whose time and offset move the day when another zone reads it.
- Parse once, validate early with `isValid`, and pass `Date` values through operations — don't mix string math with date math.
- Use Unicode tokens correctly (`yyyy`, `MM`, `dd`) and avoid Moment-style token assumptions (`YYYY`/`DD` are usually bugs).
- For timezone-sensitive calculations, DST boundaries included, use explicit timezone context (`TZDate` or `{ in: tz("...") }`).
- Name zones by IANA id (`America/New_York`), never a fixed offset, so DST is handled.
- Keep transport format (`formatISO`, `formatRFC3339`) separate from display `format`.
- Use the pure helpers (`addDays`, `setHours`, …); never mutate a `Date` with its setters.

## References

Read only when the situation calls for it:

- When a calculation needs a zone (choosing `TZDate` vs `{ in: tz() }`, offsets, zone names, DST transitions), Read references/native-timezones.md.
- When the task needs a date picker (`react-day-picker`: single date, range, constraints, react-hook-form), Read references/picker.md.
- When formatting or parsing with tokens, Read references/format-parse-tokens.md.
- When choosing a helper for parsing, arithmetic, boundaries, or comparison, Read references/core-functions.md.
- When deciding how to parse input or which output format to use, Read references/imports-and-practices.md.
- When auditing a codebase's date code, Read references/anti-patterns.md.
- When you need the version baseline or primary docs, Read references/version-and-sources.md.
