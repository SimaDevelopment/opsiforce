# Calendar UI — react-day-picker

`react-day-picker` is preinstalled. Pair it with the `Popover` and `Button` components from the `ui` skill for a date-input field.

**Always import the stylesheet once at app entry** (e.g. `main.tsx`):

```ts
import "react-day-picker/style.css"
```

Without it the calendar renders unstyled and looks broken.

## Patterns

- **Single date field**: a `Popover` whose trigger is an outline `Button` showing `format(value, "PP")` (or a muted placeholder), with `<DayPicker mode="single">` in the `PopoverContent`; close the popover in `onSelect`.
- **Range**: `mode="range"` with a `DateRange` state; read it only once both `from` and `to` are set.
- **Constraints**: `disabled` takes one matcher or an array (`{ before: date }`, `{ after: date }`, `{ dayOfWeek: [0, 6] }`); a day that matches any of them is disabled. `startMonth`/`endMonth` limit navigation.

## react-hook-form integration

Keep the form value a `yyyy-MM-dd` string for a date-only field: it survives JSON serialisation and names the same day in every zone (SKILL.md's rule on date-only values).

```tsx
value={field.value ? parseISO(field.value) : undefined}
onChange={(d) => field.onChange(d ? format(d, "yyyy-MM-dd") : undefined)}
```

The backend stores the submitted value in the one date form its column uses, so dates in that column compare correctly as text.
