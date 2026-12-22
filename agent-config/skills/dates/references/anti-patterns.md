# Anti-Patterns

The pitfalls themselves are SKILL.md's Non-negotiable rules. To find them in an existing codebase, search for `date-fns-tz`, `YYYY` and a standalone `DD`, and for `new Date(` called on a date-only string.

Replace any `date-fns-tz` import with `@date-fns/tz` (references/native-timezones.md).
