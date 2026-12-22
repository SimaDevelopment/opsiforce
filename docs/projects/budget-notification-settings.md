---
kind: explanation
terms: [Warning threshold]
---

# Budget notification settings

> Which settings decide a [Project](../../GLOSSARY.md)'s budget emails and amber sign, and how does a Project follow or override the platform defaults?

## How it works

- Three settings decide a Project's budget emails and its amber sign: the warning email (on or off), the [Warning threshold](../../GLOSSARY.md), and the out-of-budget email (on or off). One set covers the Project's own, chat and App [Budgets](../../GLOSSARY.md); the [Organization](../../GLOSSARY.md)'s Budget never emails, and there is no Organization layer.
- The Warning threshold is a whole percent from 1 to 99, the Project's own or the platform default it follows. The Organization's Budget is judged by each Project's threshold, so one Organization Budget can be [Nearly out of budget](../../GLOSSARY.md) for one Project and not another.
- The platform defaults live in `global_budget_notification_defaults`, one row seeded warning email off, 80% and out-of-budget email on, and every Project follows them live: they seed nothing, so a change reaches every Project that has not changed its own at once ([Defaults](../organization/defaults.md)).
- A Project's own values are three nullable columns on `project_settings`; NULL follows the platform, a value overrides it, the follow-unless-overridden rule of [ADR-0076](../adr/0076-organization-limits-are-key-value-rows-that-follow-the-platform-value-unless-overridden.md).
- `GET /usage/projects/:id/budget-notifications` answers each setting's effective value, its source (`platform` or `project`) and the platform default, to any member who can see the Project; `PUT` takes all three, each a value or `null` to follow the platform again, and needs `can_manage_project_budget_settings`.
- `GET` and `PUT /defaults/global/budget-notifications` read and set the three platform values and need `can_manage_platform_defaults` ([Permissions](../organization/permissions.md)).
- A threshold outside 1 to 99, or not a whole number, is refused with a 400.
- A change shows at once: the stream sends every Project whose sign the new values change from the stored states, even when Bifrost can't be read, and then the change's [Budget check](budget-checks.md) reads Bifrost, so a threshold lowered below today's spend turns the Project amber right away and sends the warning email if it is on. A threshold raised after a warning went out sends nothing again this period: the row is already there.
- The out-of-budget email setting decides whether a used-up Budget is emailed, and the warning email whether a Budget at the Warning threshold is ([Budget emails](budget-emails.md)); with both off the sign still works and every crossing is recorded `skipped`.
- [Project settings](../organization/settings.md) shows them on the Budgets tab under the Budget rows, as "Budget notifications", in two cards: one holds "Warning threshold" (a number then "% of each Budget", with the note that the sidebar and the banner turn amber at this point whether or not the warning email is on) and, under a divider, "Warning email" ("…when a Budget reaches this threshold"); the other holds "Out-of-budget email". Each setting keeps its own "Platform default" or "Use the platform default" line.
- Each of those rows' footer reads "Platform default", or "Changed for this Project · Use the platform default (off|80%|on)", whose link sets it back to follow the platform; the change is kept on Save.
- The Defaults page splits each scope into section tabs (Timeouts, Inactivity cleanup, Budgets, and on New organizations only Budget notifications). The Budget notifications tab shows the same two cards and three settings for "each Project’s author" and no footers, under its own caption, since the tab's "These seed every new organization" is false for values followed live.

## Code

- `backend/src/budgets/` — the effective settings, a Project's overrides and the platform defaults.
- `backend/src/bifrost/usage.controller.ts` — a Project's notification settings routes.
- `backend/src/defaults/` — the platform notification defaults' routes.
- `frontend/src/components/budget-notification-fields.tsx` — the three notification rows Project settings and the Defaults page share.

## Related

- [Out of budget](out-of-budget.md) — the amber sign the threshold turns on.
- [Budget emails](budget-emails.md) — the emails the two switches turn on and off.
- [Defaults](../organization/defaults.md) — the platform tab that holds the defaults.
- [Settings](../organization/settings.md) — the Project settings dialog and its Budgets tab.
