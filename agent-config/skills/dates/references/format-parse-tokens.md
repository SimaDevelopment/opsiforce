# Format and Parse Tokens

## Safe common tokens

- Year: `yyyy`
- Month: `MM`
- Day of month: `dd`
- Hour (24h): `HH`
- Minute: `mm`
- Second: `ss`

## Why `YYYY`/`DD` are bugs

- `YYYY` is week-numbering year, not calendar year.
- `DD` is day of year, not day of month.

## Additional token options

Only use `useAdditionalWeekYearTokens` and `useAdditionalDayOfYearTokens` when intentionally using those token families.
