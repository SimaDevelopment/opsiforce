---
kind: explanation
terms: [Request Logging, Logging level, Body limit]
adrs: [0006, 0119]
---

# Request Logging

> How much of an App's live traffic does the app-mode proxy record, and how does a [Project](../../GLOSSARY.md) change that?

## How it works

- Every Project's App traffic flows through the shared app-mode runtime proxy, which records each HTTP request to the environment's SQLite log, the `app_requests` table of `data/database.db` that the [DB viewer](../runtime/pod-tools.md) surfaces.
- The proxy creates the table and inserts each request; the backend's `request-log-cleanup` job, at 04:00 on days 1, 4, 7 and so on of each month, deletes rows older than `REQUEST_LOG_RETENTION_DAYS` (three by default) from every environment's file, 1,000 at a time with a short pause between batches; both write from outside the pod ([ADR-0091](../adr/0091-process-logs-are-rotated-files-with-one-writer-each-and-the-request-log-is-written-only-from-outside-the-pod.md)).
- The proxy creates the file with SQLite's `auto_vacuum = INCREMENTAL`, and after its deletes the cleanup job gives the freed pages back to the disk 1,000 pages at a time; a file created before that is converted in place with one `VACUUM` on the job's next run, deferred while the workspace volume lacks room for it ([ADR-0119](../adr/0119-the-request-log-is-an-incremental-auto-vacuum-file-that-the-cleanup-job-shrinks.md)).
- [Request Logging](../../GLOSSARY.md) is the Project's [Logging level](../../GLOSSARY.md): Off records nothing and streams without buffering; Metadata records method, path, status, latency, size and redacted headers; Full adds each body up to the [Body limit](../../GLOSSARY.md), 256 KB by default and capped at 3 MB.
- At Full the proxy streams the response, and a request body of unknown length such as a chunked upload, while tee-ing only the first bytes up to the limit into the log, so memory per request is bounded whatever the body size and streaming is preserved ([ADR-0006](../adr/0006-request-log-streaming-tee.md)); a request body that declares its length, up to 3 MB, is read whole before it is sent on. Full is the default.
- `Authorization`, `Cookie`, the internal proxy control token and every reserved `X-Opsiforce-*` header, the forwarded access token among them, are always redacted; end-user identity headers such as `x-forwarded-email`, `X-Oidc-*` and the forwarded `X-Opsiforce-User-Id`, `-Object-Id` and `-Directory-Id` stay visible as debugging signal.
- A request carrying a [forwarded token](../projects/token-forwarding.md) is recorded at the Project's level like any other, bodies included at Full.
- The proxy learns the level from the ensure response it already fetches per request, cached a few seconds, so a change applies within seconds with no restart ([Request Flows](../runtime/request-flows.md)).
- Changing the level requires `can_manage_project_logging_settings`; reading it rides the normal project payload ([Permissions](../organization/permissions.md)).

## Edge cases

- When the ensure response carries no policy (an older backend or a non-App surface), the proxy falls back to Full.
- Retention is independent of the level.
- When a write to the request log fails, the proxy logs a warning once per failure, drops that entry and reopens the file for the next one; the request itself is unaffected.
- When the file at `data/database.db` is replaced, as when a corrupt one is moved aside, the proxy notices on the next request and writes to the new file.
- When the proxy's queue of pending entries is full, as during a long cleanup batch, a new entry is dropped without a warning.
- When a write waits out its busy timeout because the cleanup job holds the file, as during its one-time `VACUUM`, the proxy drops that environment's entries for a minute, or until the file at its path is replaced, so other Projects' entries are not held up behind it ([ADR-0119](../adr/0119-the-request-log-is-an-incremental-auto-vacuum-file-that-the-cleanup-job-shrinks.md)).

## Code

- `proxy/internal/server/server.go` — policy resolution, the streaming tee and redaction.
- `proxy/internal/requestlog/` — the SQLite writer.
- `backend/src/cleanup/` — the retention job.
- `backend/src/project/` — the guarded logging-settings endpoint and the policy on the ensure response.
- `project_settings` in `backend/db/schema.ts` — the stored level and limit per Project.

## Related

- [Pod Tools](../runtime/pod-tools.md) — where the log is read.
- [Request Flows](../runtime/request-flows.md) — the ensure call that carries the policy.
