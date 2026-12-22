# A paid vendor capability is a Meter with monthly Allowances and Rate limits, counted by the platform

The platform pays outside vendors per use on Projects' behalf, Web search first, and needs to see which Organization and Project spent what, cap it and stop a runaway Agent. Budgets cover model traffic only and are kept by the LLM gateway; Limits count things held, not uses; an External Service's Usage is display only.

**Each such capability is a Meter. A Meter has a monthly Allowance per Organization and per Project, following the platform's value live unless a platform admin gives the Organization its own, with a Project allowed only a lower one than its Organization's Project default, the lower of the two being in force; a use counts against every Allowance above it, so the smallest one left decides. A Meter also has a Rate limit per Project and one across the platform, as token buckets, checked before the Allowances. The platform takes each use before the vendor is called, gives it back when the vendor fails to answer, and records every attempt afterwards.** Concretely:

- **The decision is exact, the record is cheap.** The Project's and the Organization's monthly counts move in one transaction of conditional updates that refuses the use when either Allowance is spent, so concurrent backend replicas never overspend; the Rate limits are token buckets in Redis. The attempt's own record is written after the answer goes back, so it never slows a search, and losing one costs no money because the count was already taken.
- **Take first, give back on failure.** Counting only after the vendor answers would let every search in flight overshoot the Allowance. A held use can refuse a concurrent search at the edge, and a backend that dies before giving a use back keeps it: the error falls on the customer losing a search, never on an unpaid vendor call.
- **Token buckets, not per-minute windows.** A bucket lets an Agent fire the few searches at once that research needs, and refills steadily; a fixed window lets twice the limit through across its edge and bunches requests at its start.
- **Two Rate limits.** The per-Project one stops a runaway Agent within seconds instead of letting it spend the month; the platform-wide one keeps the sum of every Project under the vendor account's own request rate, so one Organization's burst never gets every Organization refused by the vendor.
- **Rate limits before Allowances, and open when Redis is down.** A Rate-limited use neither counts nor holds Allowance, while a use the Allowance refuses has still spent its token. When Redis cannot answer, the use goes ahead without a Rate limit, since the Allowance still caps the bill.
- **Each use carries its cost when it happens.** A price change or a new vendor never rewrites what a past month cost; an answered use also adds its cost to the month's totals, which outlive the raw uses.
- **A use the vendor failed to answer does not count**; one made without a vendor credential does, so limits behave the same wherever they are tested.
- **Nearly out of allowance at 80%, then Out of allowance**, each claimed once per Allowance and month, in the transaction that counts the answer, so concurrent replicas email once and in order, and claimed against answered searches rather than held ones, so a use the vendor fails never emails; the emails are queued after the search's transaction rather than on its answer, and a crossing whose emails could not be queued is queued again by an hourly pass within its month: a Project's to the person who gets its Budget notifications (its creator), whatever its Budget email switches say, and an Organization's to its members holding `can_manage_tenant_budget`.
- **The same permissions as Budgets.** A Project's own Allowance is changed under the permission that changes its Budgets, the Organization's use is read under the one that manages the Organization's Budget, and the platform's and each Organization's values are changed only by platform admins, as Defaults are; every change is recorded with who made it.

## Considered options

- **Limits for Web search alone.** Rejected: the next paid capability (image or video generation, a second search vendor) would grow its own tables, settings, emails and UI.
- **Reuse Budgets through the LLM gateway.** Rejected: the gateway prices model tokens and sees no non-model call ([ADR-0044](0044-apps-reach-non-llm-services-through-the-backend-owned-service-gateway.md)).
- **Reuse Limits.** Rejected: a Limit is the most of a thing held at once and is never spent per period ([ADR-0076](0076-organization-limits-are-key-value-rows-that-follow-the-platform-value-unless-overridden.md)).
- **An Allowance alone, no Rate limit.** Rejected: it caps the bill but not the rate, so one Project could exhaust the vendor account's rate for everyone or spend a month in an hour.
- **Count in Redis only.** Rejected: the monthly count is what billing reads and must survive restarts; Redis holds only the short-lived buckets.

## Consequences

- An Agent's tool fails with a message naming the Allowance or Rate limit that stopped it and when it frees up; the Agent carries on without the capability.
- Raw uses are kept for 90 days and monthly counts and costs for good, so a use older than 90 days is visible only in its month's totals.
- Uses are tracked per Organization, Project and environment, never per chat: OpenCode gives a search provider the query alone.
