---
kind: explanation
---

# Defaults

> What do platform and [Organization](../../GLOSSARY.md) defaults seed into new entities, and what do they leave out?

## How it works

- Defaults seed new entities at creation and never change existing [Projects](../../GLOSSARY.md), keys or pods: editing a tenant's default budget affects the next Project created under it. The platform's budget notification defaults and Allowances are the exceptions, below.
- Two tiers: global defaults are the platform baseline, and each tenant gets a copy on creation that can diverge; a tenant with no row falls back to the global value.
- Configurable values are the two idle timeouts (agent, app), the two [Inactivity cleanup](../../GLOSSARY.md) counts (empty unless set, and overridable per Agent before a Project copies them, [Inactivity cleanup](../projects/inactivity-cleanup.md)), and the budgets at tenant, Project and per-key level, each with a reset period; the seeded budgets become Bifrost caps ([LLM Gateway](../gateways/llm-gateway.md)).
- Edited under Settings, Defaults, with a New organizations tab for the platform baseline behind `can_manage_platform_defaults` and a New projects tab for this Organization behind `can_manage_tenant_defaults` ([Settings](settings.md), [Permissions](permissions.md)).
- The platform tab also holds the budget notification defaults, the warning email, the [Warning threshold](../../GLOSSARY.md) and the out-of-budget email, seeded off, 80% and on. They have no Organization tier and seed nothing: every Project follows them live unless its own settings change them, so a change applies right away, and saving one checks every Project's Budgets ([Budget notification settings](../projects/budget-notification-settings.md)). Their card carries its own caption saying so.
- The platform tab's Allowances tab holds each [Meter](../../GLOSSARY.md)'s platform values, starting with [Web search](../../GLOSSARY.md): the Organization [Allowance](../../GLOSSARY.md), the Project Allowance, the per-Project [Rate limit](../../GLOSSARY.md) burst and refill, and the platform-wide Rate limit. Every one starts empty, meaning no ceiling and no limit, so searches are counted and priced but never refused until a platform admin sets a value; a per-Project Rate limit applies only once both its burst and its refill are set. They seed nothing and apply right away: every Organization follows each value unless a platform admin sets its own, the platform-wide Rate limit is platform-only, and a Project may only set an Allowance lower than its Organization's Project default. Every change to one of these values, at any level, is recorded with who made it, from what, to what and when ([ADR-0125](../adr/0125-a-paid-vendor-capability-is-a-meter-with-monthly-allowances-and-rate-limits-counted-by-the-platform.md)).
- The database is the single source of truth: changing seed values for future deployments is a migration that updates the rows.
- The [Agent Model](../../GLOSSARY.md) is not a default; it lives with the Agent profile and is uniform across tenants ([Agent](../agent-system/agent.md)).

## Code

- `backend/src/defaults/` — the two tiers, fallback and the endpoints.
- `frontend/src/pages/defaults.tsx` — the two tabs and their Timeouts, Inactivity cleanup and Budgets cards, and the platform tab's Budget notifications and Allowances cards.
- `backend/src/meter/meter-settings.service.ts` — the Allowance and Rate limit cascade, its endpoints in `meter.controller.ts` and the change record.
- `backend/src/budgets/notification-settings.ts` — the platform budget notification defaults.

## Related

- [Agent](../agent-system/agent.md) — where the model lives instead.
- [LLM Gateway](../gateways/llm-gateway.md) — how seeded budgets become caps.
- [Settings](settings.md) — the section.
- [Budget notification settings](../projects/budget-notification-settings.md) — what the budget notification defaults decide.
