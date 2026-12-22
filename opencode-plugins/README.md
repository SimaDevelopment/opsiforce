# opencode plugins

Opsiforce's opencode server plugins. Each one is built into the agent image as a self-contained bundle under `/opt/opsiforce/opencode-plugins/<name>/index.js` and listed once in the image `opencode.json` `plugins` array: `observer` by that directory, `websearch` by `/workspace/.opencode/opsiforce-plugins/websearch`, where Agent Updates copy the bundle before they write the config that loads it, so a pod still on an older image has it too ([ADR-0093](../docs/adr/0093-opsiforce-extends-opencode-through-plugins-baked-into-the-agent-image-one-per-risk-class.md)).

| Path | What it holds |
|---|---|
| `observer/` | `opsiforce.observer`: `index.ts` is the entry opencode loads, `observe.ts` the logic |
| `websearch/` | `opsiforce.websearch`: `index.ts` is the entry opencode loads, `search.ts` the logic |
| `test/` | `node --test` against the logic with a fake host |

## `opsiforce.observer`

Watches opencode and tells the backend what it saw. It registers **no hooks**, only a `ctx.event.subscribe()` consumer, so a bug in it can make a signal stale but never fail a turn.

| opencode event | Observation posted |
|---|---|
| `session.execution.started` | `{ kind: "run.started", sessionId }` |
| `session.execution.succeeded` / `interrupted` (any reason) | `{ kind: "run.ended", sessionId }` |
| `session.execution.failed` | `{ kind: "run.ended", sessionId, error: { type, status } }`, copied from opencode's `SessionError`; `status` only when the error has one |
| `session.renamed` | `{ kind: "titled", sessionId, root, title }` |
| `session.inbox.enqueued` with `item.type === "user"` | `{ kind: "prompted", sessionId, root, senderKind? }` (`senderKind` is the Prompt's `metadata.opsiforce.sender.kind`, when it names one) |
| `permission.asked` | `{ kind: "input.requested", sessionId, requestId: id, input: "permission" }` |
| `form.created` | `{ kind: "input.requested", sessionId: form.sessionID, requestId: form.id, input: "question" }` |
| `permission.replied` | `{ kind: "input.resolved", sessionId, requestId: requestID }` |
| `form.replied` / `form.cancelled` | `{ kind: "input.resolved", sessionId, requestId: id }` |

Every other event, every other inbox item type and an input event without its request id is ignored. `root` is true when the session has no `parentID` (`ctx.session.get`). The observer decides nothing: what counts as Working or waiting for input, which title names the Project, which item stamps a Prompt and what a run's `error` means are backend rules.

- **Where it posts.** `POST ${SERVICE_GATEWAY_URL}/agent/observations` with `Authorization: Bearer ${SERVICE_GATEWAY_API_KEY}`, the environment's gateway key that the pod template already puts in the `opencode` container's environment (the same key and header agent-control's pusher uses).
- **Delivery.** Fire-and-forget: each observation is posted on its own, up to 4 attempts (5 s timeout each, backoff 1.5 s, 3 s, 4.5 s, like agent-control's `push.go`), then dropped and logged. No queue, no persistence.
- **`setup`.** Reads the two env vars and throws only when either is missing, so the plugin shows `failed` in `GET /api/plugin`. It starts the consumer in the background and returns at once, with no awaited I/O. A failed event stream is logged and resubscribed after 1 s; the cleanup opencode calls on unload ends the subscription.

## `opsiforce.websearch`

Registers the only web search provider, id `opsiforce`, named "Web search", and makes it the default. Both opencode configs also set `websearch.provider: "opsiforce"` and remove opencode's built-in search plugins (`-opencode.websearch.exa`, `.firecrawl`, `.parallel`, `.tavily`, `.tinyfish`), so no pod holds a search vendor key and no stored provider choice can bypass the backend.

- **Where it posts.** `POST ${SERVICE_GATEWAY_URL}/agent/websearch` with `Authorization: Bearer ${SERVICE_GATEWAY_API_KEY}` and the body `{ query }`, with a 30 s timeout joined to opencode's own abort signal. The backend answers `{ results }` in opencode's result shape, which the plugin returns unchanged.
- **Errors.** A non-2xx answer fails the search with the backend's `message` (or `the search service answered HTTP <status>`); an unreachable or slow backend fails it with a plain message. Every such error carries the `~effect/Schema/Class/WebSearchMcp.ToolError` property, the marker opencode's `websearch` tool checks before it shows the message as `Web search failed: <message>`; without it the agent would only see "Unable to search the web".
- **`setup`.** Registers the provider even when the gateway env vars are missing, so opencode never falls back to another provider; each search then fails with `it is not available in this environment`.

## The guard rule

**Every event handler and every hook body catches its own throw, logs it and never rethrows.** An event consumer that throws ends its `for await` loop and stops reporting for the life of the pod. opencode awaits hooks in the request path, so a hook that throws fails the operation it hooks; on opencode 2.x **`tool.hook("execute.after")` is the hook where a missed catch fails the user's turn**.

## Testing and building

- `node --test 'test/**/*.test.ts'` from this directory. Logic modules import nothing from opencode, so the tests need no installed dependency; the `index.ts` entries import `@opencode/plugin` only for types, so no bundle imports opencode at runtime.
- `@opencode/plugin` is pinned to the exact opencode CLI version and moves with every opencode bump; the bump's delta note re-checks the event names and payloads above.
- The agent image's `opencode-plugins` Dockerfile stage typechecks the package against the pinned `@opencode/plugin`, then builds every `<name>/index.ts` with `bun build --target bun --external effect --external @opencode/plugin` into `/opt/opsiforce/opencode-plugins/<name>/index.js`. A new plugin needs no Dockerfile change, only its directory and its entry in the `plugins` list of both `agent-config/opencode.json` and `opencode.local.json`.
- A change to `websearch` reaches an existing workspace only through an Agent Update, so it also bumps every Built-in Agent's `version` in `agent-config/agents.json` and `agent-config/private/agents.json`; a Custom Agent's Project takes it with the image version.
