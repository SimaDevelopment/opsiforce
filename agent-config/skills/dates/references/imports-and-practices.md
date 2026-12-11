# Parsing and Output Practices

## Do not

- Do not mutate `Date` in shared utility code if pure helpers are available.
- Do not compare date strings lexicographically for business logic.

## Input strategy

- API timestamps: `parseISO`.
- User-entered local date: parse with explicit format and validate.
- Unknown values: normalize with `toDate` + `isValid` guard.

## Output strategy

- API/output standardization: `formatISO` or `formatRFC3339`.
- User UI: `format` with locale-aware token patterns.
- Relative text: `formatDistance` / `formatDistanceStrict`.
