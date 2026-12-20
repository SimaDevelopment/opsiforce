---
kind: explanation
adrs: [0044]
---

# Service Gateway

> How do Apps and Agents reach non-LLM services and platform endpoints with one per-environment token and no provider keys?

## How it works

- Each [ProjectEnvironment](../../GLOSSARY.md) of a [Project](../../GLOSSARY.md) holds one [Gateway Key](../../GLOSSARY.md), its `service` key; the backend validates it, resolves the Project, ProjectEnvironment and tenant, and reaches outside systems itself with credentials it keeps, so an App never holds a provider key ([ADR-0044](../adr/0044-apps-reach-non-llm-services-through-the-backend-owned-service-gateway.md)).
- The same token reaches the platform API only on `public-api`'s Service host, and a child's or an Other Project's runtime through the runtime proxy at `OPSIFORCE_RUNTIME_PROXY_URL` while its *Open and restart Projects* setting is on; `/api/v1` itself answers 401 to it ([API Token](../public-api/api-token.md), [ADR-0087](../adr/0087-the-public-api-is-a-built-in-external-service-that-api-v1-itself-serves-and-pods-reach-it-only-through-its-service-host.md)).
- The endpoint is public to the cluster and authenticates on the token alone, because pods call it without the edge's identity headers; the gateway path is meant to be cluster-internal, so a leaked token is useless from the internet.
- Outside systems are reached as [External Services](../../GLOSSARY.md) on their Service hosts, `https://<slug>.$EXTERNAL_SERVICES_HOST`, through the [Gate](../external-services/gate.md), which takes the same token in any request header.
- The `service` token is created with the Project, injected as `SERVICE_GATEWAY_API_KEY` next to `SERVICE_GATEWAY_URL`, and revoked by status on Project deletion; gateway keys live in their own table, never among the LLM virtual keys.
- The same token resolves the calling environment for [Schedule](../projects/schedule.md) registration, the call that creates or updates by name an App Schedule (`targetPath`) or an Agent Schedule (`prompt`, `session`, `sessionId`), recurring (`cronPattern`) or one-time (`runAt`) ([ADR-0115](../adr/0115-a-schedule-is-the-platforms-only-clock-an-agent-schedule-sends-a-prompt-to-a-session-and-opencodes-automations-stay-off.md)); the [App Readiness](../projects/app-readiness.md) and [Agent Status](../agent-system/agent-status.md) pushes, and the [Gate](../external-services/gate.md)'s resolve, which the Gate's proxy asks with the token it found.
- An Agent's [Web search](../../GLOSSARY.md) posts only its query to `/api/gateway/agent/websearch`; the backend searches with the vendor key it alone holds, `EXA_API_KEY`, or keylessly when it is unset ([Web search](../agent-system/web-search.md)). Before the vendor is asked, one Redis call takes a token from the Project's and the platform-wide [Rate limit](../../GLOSSARY.md) buckets (`backend/src/meter/meter-rate-limits.ts`) and then the [Allowances](../../GLOSSARY.md) are checked; a refusal answers 429 saying when to try again, with `retry-after` for a Rate limit, and so does the vendor's own rate limit, which the backend never retries.
- An External Service's own pod reads its configurations over the same token at `/api/gateway/configuration` and delivers Events at `/api/gateway/events` ([Configuration](../external-services/configuration.md)).
- Bifrost and the Service Gateway are separate channels: Bifrost carries LLM calls with two keys per Project, the `service` key carries every other call a pod makes to the platform, External Services included ([LLM Gateway](llm-gateway.md)).

```
pod ──Bearer gw-… (SERVICE_GATEWAY_API_KEY)──┬─▶ /api/gateway/{schedules,app,agent}   Schedules, Go-live, Agent Status, Web search
                                             ├─▶ /api/gateway/{configuration,events} a service's configurations and Events
                                             ├─▶ <slug>.$EXTERNAL_SERVICES_HOST      the Gate, then the service
                                             └─▶ OPSIFORCE_RUNTIME_PROXY_URL         a child's or Other Project's runtime (Open and restart Projects on)
```

## Code

- `backend/src/gateway/` — the token guard and the key service.
- `project_gateway_keys` in `backend/db/schema.ts` — the per-ProjectEnvironment tokens.
- `backend/src/pod/pod.template.ts` — token and base URL injection.

## Related

- [LLM Gateway](llm-gateway.md) — the LLM channel and its virtual keys.
- [Schedule](../projects/schedule.md) — registers App Schedules and Agent Schedules over the token.
- [App Readiness](../projects/app-readiness.md) — pushes Go-live over the token.
- [Gate](../external-services/gate.md) — the External Service calls that reuse the token.
- [API Token](../public-api/api-token.md) — how a pod's key reaches the public API through the Gate.
