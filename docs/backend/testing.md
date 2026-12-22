---
kind: explanation
adrs: [0037]
---

# Testing

> How is the backend tested: what do the tests drive, what is real, and what is faked?

## How it works

- The backend has one test suite, run per workspace with the `test` script ([Commands](../operations/commands.md)); it needs Docker and nothing else, and runs locally only, with no CI wiring.
- Tests drive the system through a boundary something real touches and assert only on what crosses it: a status code, a response body, a row in Postgres, a request the fake pod received; they never reach for private methods or assert on Nest wiring.
- The outer boundary is the HTTP surface, a Nest test application on the Fastify adapter driven with `app.inject()` and the identity headers oauth2-proxy puts on a request; the inner one is the agent-session handle, the single door to a pod's opencode port ([Connection](../public-api/connection.md)).
- The public-API application also checks itself: every `application/problem+json` it answers is recorded against the route Fastify matched, and closing it fails the file if any of them carries a `type` the operation does not declare in the document the app serves. Coverage is honest rather than exhaustive — it judges the paths the tests exercise and says nothing about the rest.
- Postgres is real: a Testcontainers instance starts once per run, the Drizzle migrations are applied, the platform Model providers of a deployment cut over from Helm are added, and that database is cloned once per worker so files run in parallel without sharing rows.
- Redis is real for the [Meter](../../GLOSSARY.md) Rate limits: a Testcontainers Redis starts beside Postgres and each worker gets its own database index in `REDIS_URL`.
- The pod client is real: a test that needs opencode gets a small HTTP server on an ephemeral port speaking opencode's session routes, so the backend's own client, timeouts, SSE parsing and error mapping execute.
- The Bifrost admin API can be real too: a test that asserts on the gateway's state points the backend at a small in-memory server serving providers and their keys, customers, teams and virtual keys with their Budgets (a key's from its memory too), and a request log counted per key, refusing a transcription with 402 when the key's Budget is used up, and reads back each key's `provider_configs`; a second one stands in for a vendor's API behind a Model provider's connection test.
- Mailgun is a small HTTP server as well: the backend's own `Mailer` and `mailgun.js` send to it, and the test scripts each answer (sent, rate-limited, rejected, a server error, no answer, a refused connection).
- Kubernetes, Redis everywhere else (timeouts, Project events), Bifrost, external-services HTTP calls and BullMQ queues are otherwise faked, each recording what it was called with, and a delayed or retried job runs only when the test drains its queue up to a chosen time, with BullMQ's attempts and exponential backoff; pod readiness is a decision the test makes, so a created [Project](../../GLOSSARY.md) sits in `starting` until the test says the pod came up.
- Tests live under `backend/test/`, excluded from the shipped build and grouped by the area a test drives rather than the source file it touches; test-only code, helpers included, never lives under `src/` ([ADR-0037](../adr/0037-backend-tests-are-grouped-by-area-under-test-never-under-src.md)).
- Helpers sit in a `support/` directory beside the tests that use them, one shared at the root and one per area, split by which tests can reach them.

## Code

- `backend/test/` — the suite, grouped by area, with the fakes and helpers in the support directories.
- `backend/test/README.md` — the helper APIs, scripting knobs and what each fake stands in for.

## Related

- [Commands](../operations/commands.md) — the per-workspace scripts including the `check` gate.
- [Connection](../public-api/connection.md) — the agent-session boundary the inner tests drive.
