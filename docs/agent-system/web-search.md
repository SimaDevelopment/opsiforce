---
kind: explanation
terms: [Meter, Web search, Allowance, Rate limit, Out of allowance]
adrs: [0124, 0125]
---

# Web search

> How does an [Agent](../../GLOSSARY.md)'s search of the web reach the vendor, and how are its searches counted, capped and slowed per [Project](../../GLOSSARY.md) and [Organization](../../GLOSSARY.md)?

## How it works

### The search

- `opsiforce.websearch` registers the only [Web search](../../GLOSSARY.md) provider in the pod, which posts the query alone to `/api/gateway/agent/websearch` with the pod's [Gateway Key](../../GLOSSARY.md); the backend resolves the Organization, Project and environment from that key, through the Project when the key has no Organization ([ADR-0124](../adr/0124-an-agents-web-search-goes-through-a-backend-key-proxy-and-no-search-credential-reaches-a-pod.md)).
- The backend makes the same call as opencode's built-in provider for the vendor, eight results with a 20-second timeout, sending `EXA_API_KEY` from `opsiforce-backend-secret` when it is set and making the same call keylessly when it is empty; no pod and no agent image holds a vendor key.
- A refusal or a failure reaches the Agent as the `websearch` tool's error carrying the backend's plain message, and the Agent's turn carries on; the plugin waits 30 seconds for the backend before failing with its own message.

### Deciding a search

- Web search is the first [Meter](../../GLOSSARY.md): each search takes a token from its [Rate limits](../../GLOSSARY.md), then a use from its [Allowances](../../GLOSSARY.md), and only then is the vendor asked ([ADR-0125](../adr/0125-a-paid-vendor-capability-is-a-meter-with-monthly-allowances-and-rate-limits-counted-by-the-platform.md)).
- One Redis script, timed by Redis's own clock, takes a token from both the Project's bucket (its burst, refilling at its refill rate) and the platform-wide bucket (its rate, a one-second burst) or from neither; a bucket with no limit set is skipped, and with none set Redis is not asked at all; a refusal answers 429 with `retry-after` and names the bucket, and the search neither counts nor holds Allowance.
- One transaction adds the use to the month's counts in `meter_usage`, the Project's first and then its Organization's, each a conditional update that refuses once its Allowance is spent, so the Project's Allowance is the one named when both are; a refused use has still spent its Rate limit token. A search the vendor answers then adds one answered search and its cost at the price in force to both rows in one transaction, in the same order; these monthly totals are what Billing shows as searches and estimated cost.
- When the vendor fails, times out or answers its own 429, the use is given back on both counts before the Agent gets its error; the vendor's 429 reaches the Agent with its `retry-after` and the backend never retries it. The vendor's keyless rate limit, which arrives as a failed tool call marked rate-limited, is treated the same way: a 429 to the Agent and a `vendor_limited` use with error code `rate_limited`. A keyless search counts like a keyed one.
- Every attempt, whatever its outcome, becomes a `meter_events` row after the reply has gone: outcome, environment (none when the Gateway Key has none), whether it was keyed, latency, result count and its cost at the price in force, `WEB_SEARCH_PRICE_PER_1000_USD` ($7 per 1,000 by default); the query text is never stored. A daily job deletes rows older than 90 days, while the monthly counts and costs are kept.

### Allowances

- An Allowance is per UTC calendar month: an Organization Allowance and a Project Allowance, both with no ceiling at first, whose platform values sit on the [Defaults](../organization/defaults.md) Allowances tab and apply live; a platform admin may give one Organization its own values from its Billing page.
- The Allowance in force for a Project is the lower of its own and its Organization's Project Allowance, so lowering the Organization's value also lowers a Project set above it. A Project's own value is set under its Budget rows in Project settings and is refused with a 422 naming the ceiling when it is above that Project Allowance ([Settings](../organization/settings.md)).
- Every change to an Allowance or a Rate limit, at any level, is a `meter_setting_changes` row with who made it, from what, to what and when.

### Out of allowance

- A search refused by an Allowance answers 429 with "Out of allowance: this Project's Web search Allowance of 500 searches a month is used up. It resets on 2027-01-01 (UTC). Carry on without searching the web.", saying "this Organization's" when that one ran out; the Project is [Out of allowance](../../GLOSSARY.md) until the month ends or the Allowance is raised.
- An answered search that brings an Allowance's answered searches to 80% makes it Nearly out of allowance, and one that reaches the Allowance makes it Out of allowance; a held or given-back use never claims a crossing; each crossing is claimed once per Allowance, Meter, month and kind in `meter_thresholds`, in the same transaction that counts the answer, so concurrent searches email once, in the order they crossed, and the next month emails again, and a search that jumps past both emails only Out of allowance. The emails are queued after that transaction, without the search waiting for them.
- A Project's crossing emails its creator, who gets its [Budget emails](../projects/budget-emails.md), whatever its Budget email switches say, with a link to its Project settings; an Organization's emails each member whose groups still reach that Organization and hold `can_manage_tenant_budget`, checked again when each email is sent, with a link to Billing. Each email is a job on the `meter-emails` queue, one per recipient and crossing, retried five times with backoff; a crossing whose emails could not all be queued stays pending in `meter_thresholds`, and an hourly `queue-pending-emails` job on the `meter-event-cleanup` queue queues it again within its month.

### Where it shows

- The Billing page's Web search section, for holders of `can_manage_tenant_budget`, shows the month's searches, estimated cost, refused and failed searches and the Organization's use against its Allowance, all Organization-wide, and each Project's answered searches, its use against its Allowance in force and its status, most used first, for the Projects the viewer can see as on the Projects list; a Project the viewer can open opens into its outcomes, its environments and its median latency ([Permissions](../organization/permissions.md)).
- A Project's Web search Allowance row in Project settings, read and changed only by members who can open the Project, as its Budgets are, shows the month's searches against the Allowance in force and whether that is the Organization's default or the Project's own.

## States

The status of one Allowance in the current month, as Billing shows it and the emails announce it.

| State | What happens |
|---|---|
| Fine | Use below 80% of the Allowance, or no ceiling; searches go through. |
| Nearly out of allowance | Use at or past 80%; searches go through, and the crossing is emailed once. |
| Out of allowance | Use at the Allowance; every search counting against it is refused until the month ends or the Allowance is raised, and the crossing is emailed once. |

## Edge cases

- When Redis does not answer within a second, the search goes through without a Rate limit and a warning is logged.
- When a search is in flight at the edge of an Allowance, its held use can refuse a concurrent search even if the held one later fails.
- When the backend dies between taking a use and giving it back, or the give-back fails, the month keeps one extra use.
- When a search held at the edge of an Allowance fails and is given back, nothing is emailed; the answered search that later reaches the line claims the crossing.
- When an Allowance is lowered mid-month, the next counted search at or past the new line claims the crossing.
- When outgoing email is off, a crossing is still claimed and nothing is queued; when queueing fails, the crossing stays pending for the hourly job, whose jobs are keyed by crossing and recipient so nobody is queued twice; a crossing still pending when its month ends is dropped, not emailed late, and the email worker likewise sends nothing for a month that has ended, nor a Nearly out of allowance email once that Allowance's Out of allowance is recorded.
- When a pod lacks `SERVICE_GATEWAY_URL` or `SERVICE_GATEWAY_API_KEY`, the provider still registers and every search fails with a plain message.

## Code

- `opencode-plugins/websearch/` — the pod's search provider and the tool error that carries the backend's message.
- `backend/src/web-search/` — the gateway endpoint, the vendor call and each search's outcome.
- `backend/src/meter/` — Rate limits, the Allowance ledger and its settings, threshold claims and emails, the event cleanup and the Billing view.
- `` `meter_usage` in `backend/db/schema.ts` `` — the monthly counts each Allowance is checked against, and the month's answered searches and their cost.
- `frontend/src/components/web-search/` — the Billing page's Web search section.
- `frontend/src/components/web-search-allowance.tsx` — the Allowance row in Project settings.

## Related

- [Agent](agent.md) — the `plugins` list and `websearch.provider` that make this the only provider.
- [Service Gateway](../gateways/service-gateway.md) — the Gateway Key the search is authenticated by.
- [Defaults](../organization/defaults.md) — the Allowances tab holding the platform values.
- [Permissions](../organization/permissions.md) — who reads and changes which Allowance.
- [Budget emails](../projects/budget-emails.md) — the model-spend emails whose recipient a Project's Allowance emails share.
- [Roll out Web search](../operations/roll-out-web-search.md) — the vendor key per deployment, the keyless check and the key rotation.
