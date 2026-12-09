---
name: schedules
description: Schedules — use for work that runs later on its own, recurring or once at a set time; when the person asks you, the Agent, to do something on a schedule; and to list, change, pause or delete existing Schedules.
---

# Schedules

A Schedule is work the platform runs on its own clock for this environment: recurring on a cron pattern, or one-time at a `runAt`, after which it shows as Done. The platform keeps the clock and wakes a suspended pod for each run.

Every Schedule is one of two kinds, set when it is created:

- **App Schedule** (`"kind": "app"`) — the platform calls an endpoint of the App on the pod's own address and `$APP_PORT`, inside the cluster, so the endpoint needs no public route and no auth. No model runs.
- **Agent Schedule** (`"kind": "agent"`) — the platform sends a stored Prompt to you in a Session of this environment, and you do the work in a turn of your own.

Every call uses `$SERVICE_GATEWAY_URL/schedules` with `Authorization: Bearer $SERVICE_GATEWAY_API_KEY`, and reaches only this environment's Schedules. A Schedule is known by its `name`: a `POST` with a name that exists updates that Schedule.

## Register a Schedule

1. **Pick the kind.** An App Schedule when code alone can do the work, because a run costs nothing beyond the App's own work: build and test the endpoint first (nestjs-api skill), since a run against a missing endpoint records the App's 404. An Agent Schedule when the work needs your judgement or your tools. Done when you know the kind and, for an App Schedule, the endpoint answers.
2. **Pick the time**, exactly one of:
   - `cronPattern` for recurring work, read in the Project's timezone (see [Cron patterns](#cron-patterns)).
   - `runAt` for one run. A clock time the person names ("tomorrow at 9") goes without an offset, `2026-12-24T09:00`, and is read in the Project's timezone. A time relative to now ("in 3 minutes") is computed from the pod's clock, which runs in UTC, and sent with `Z`: `date -u -d '+3 minutes' +%Y-%m-%dT%H:%M:%SZ`.

   The Project's timezone is the platform's to apply, so the person is never asked for one. Done when you hold one cron pattern or one future `runAt`.
3. **Pick the Session** (Agent Schedule only):
   - The person wants the runs here, in this chat, or the run is a reminder to them: `sessionId` set to `$OPENCODE_SESSION_ID`, the id of the chat you are in now, with `"session": "same"`.
   - Each run stands on its own (a report, a check): `"session": "new"`, a new Session each run, titled with the Schedule's name.
   - Each run builds on the ones before ("compare with last time"): `"session": "same"` with no `sessionId`, the default. The first run starts a Session titled with the Schedule's name, and every run after it sends there; if that Session is deleted, the next run starts another.

   A run into the same Session sends that Session's whole history to the model again, so it costs more as the Session grows; `"new"` stays cheap. Done when the choice matches what the person asked for.
4. **Write the Prompt** (Agent Schedule only) as the request itself, in the person's voice: the words they would type to you at the moment of the run. Name the action, the data it works on, and where the result goes, clearly enough for a reader who never saw this chat. Timing, setup and limits belong to the Schedule, and the platform tells the run's Agent which Schedule sent the Prompt, so the Prompt carries the work alone. Done when every sentence asks for this run's work and the Prompt reads correctly on its own.
5. **Name it** in sentence case with spaces, 3 to 6 words that tell a non-technical person what it does: `Weekly sales report`, `Remind me about the invoice`. The person sees this name on the Schedules page and as the Prompt's sender in the chat.
6. **Send it** with the call under [Calls](#calls). Done when the answer is the stored Schedule (it carries an `id`) and you have told the person its name, when it runs (a cron pattern in words; a `runAt` shown in the answer's `timeZone` with `TZ="<timeZone>" date -d "<runAt>"`), and where to see it ([What the person sees](#what-the-person-sees)). A `400` answers with `message`, one sentence, and `field`, the field it names: fix that field and send again.

## Change, pause or resume a Schedule

A `POST` replaces the whole Schedule of that name. `isActive` and `sessionId` keep their stored values when left out; every other field left out falls back to its default (`method` to `POST`, `body` and `headers` to none, `session` to `"same"`). So read the stored Schedule, edit it, and send it back:

```bash
SCHEDULE=$(curl -s "$SERVICE_GATEWAY_URL/schedules" \
  -H "Authorization: Bearer $SERVICE_GATEWAY_API_KEY" \
  | jq --arg name "<name>" '.[] | select(.name == $name)
      | {kind, name, cronPattern, runAt, targetPath, method, body, headers, prompt, session}
      | with_entries(select(.value != null))')

curl -s -X POST "$SERVICE_GATEWAY_URL/schedules" \
  -H "Authorization: Bearer $SERVICE_GATEWAY_API_KEY" \
  -H "Content-Type: application/json" \
  -d "$(jq '<edit>' <<<"$SCHEDULE")"
```

Replace `<edit>` with the change:

| Change | `<edit>` |
|--------|----------|
| Pause | `.isActive = false` |
| Resume | `.isActive = true` |
| New time | `del(.cronPattern, .runAt) + {cronPattern: "<cron pattern>"}`, or `{runAt: "<date-time>"}` in its place |
| New Prompt | `.prompt = "<prompt>"` |
| Runs into this chat | `. + {session: "same", sessionId: $ENV.OPENCODE_SESSION_ID}` |

A one-time Schedule that is Done, or paused past its time, comes back only with a new future `runAt` or a `cronPattern`. The kind never changes: to switch it, delete the Schedule and register it again. Done when the answer shows the change and you have told the person.

## Delete a Schedule

```bash
ID=$(curl -s "$SERVICE_GATEWAY_URL/schedules" \
  -H "Authorization: Bearer $SERVICE_GATEWAY_API_KEY" \
  | jq -r --arg name "<name>" '.[] | select(.name == $name) | .id')

curl -s -X DELETE "$SERVICE_GATEWAY_URL/schedules/$ID" \
  -H "Authorization: Bearer $SERVICE_GATEWAY_API_KEY"
```

Done when the answer is `{"success": true}`.

## Calls

### Register an App Schedule

```bash
curl -s -X POST "$SERVICE_GATEWAY_URL/schedules" \
  -H "Authorization: Bearer $SERVICE_GATEWAY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "app",
    "name": "<name>",
    "cronPattern": "<cron pattern>",
    "targetPath": "<endpoint path>",
    "method": "POST"
  }'
```

### Register an Agent Schedule

`jq` builds the body, so the Prompt is quoted correctly whatever it contains:

```bash
curl -s -X POST "$SERVICE_GATEWAY_URL/schedules" \
  -H "Authorization: Bearer $SERVICE_GATEWAY_API_KEY" \
  -H "Content-Type: application/json" \
  -d "$(jq -n \
    --arg name "<name>" \
    --arg cronPattern "<cron pattern>" \
    --arg prompt "<prompt>" \
    '{kind: "agent", name: $name, cronPattern: $cronPattern, prompt: $prompt, session: "same", sessionId: $ENV.OPENCODE_SESSION_ID}')"
```

This one sends the runs into this chat. For a one-time Schedule, write `runAt` in place of every `cronPattern` in the call. For the Session of step 3, drop `sessionId: $ENV.OPENCODE_SESSION_ID`, and write `session: "new"` for a new Session each run.

### List Schedules

```bash
curl -s "$SERVICE_GATEWAY_URL/schedules" \
  -H "Authorization: Bearer $SERVICE_GATEWAY_API_KEY"
```

A JSON array of this environment's Schedules, newest first, each with `id`, its fields, `timeZone`, `runAt` in UTC, `doneAt`, and `status`: `"active"`, `"paused"` or `"done"`.

### Fields

| Field | For | Rule |
|-------|-----|------|
| `name` | both | Required. Unique in this environment. |
| `kind` | both | `"app"` (the default) or `"agent"`. Fixed once created. |
| `cronPattern` | both | Recurring: 5 fields, `minute hour day-of-month month day-of-week`. |
| `runAt` | both | One-time: ISO 8601 date-time in the future. No offset: the Project's timezone; `Z` or `+02:00`: as given. |
| `isActive` | both | `false` registers or sets it paused, `true` active. A new Schedule starts active. |
| `targetPath` | `app` | Required. The endpoint path, starting with `/`. |
| `method` | `app` | HTTP method. Default `POST`. |
| `body` | `app` | JSON body sent with the request. |
| `headers` | `app` | Extra headers, `{ "key": "value" }`. |
| `prompt` | `agent` | Required, not empty. |
| `session` | `agent` | `"same"` (the default) or `"new"`. |
| `sessionId` | `agent` | Only with `"same"`: the Session the runs go to. |

An App Schedule's endpoint is a regular endpoint of the App: any key or base URL it reads is App configuration (`platform` §App config and secrets).

### Cron patterns

| Pattern | Meaning |
|---------|---------|
| `*/5 * * * *` | Every 5 minutes |
| `0 9 * * *` | Daily at 9:00 |
| `0 9 * * 1-5` | Weekdays at 9:00 |
| `0 0 1 * *` | First day of every month at midnight |

## What the person sees

- **The Schedules page**, opened from the Schedules button at the top of the Project page or from Schedules in the sidebar, for people allowed to manage Schedules. Each Schedule shows its time in words, next run, Active/Paused switch, Run now, edit, delete and its run history.
- **In the chat**, an Agent Schedule's Prompt arrives with the sender `Schedule: <name>`, and your answer follows it as in any turn.
- **A run's outcome** in the history:
  - Delivered or Succeeded — the Prompt was sent, or the App answered.
  - Skipped — the Project was disabled, or the previous run is still pending: its Prompt is still waiting in the Session (`"same"`), or the Session it started is still working or waiting for input (`"new"`).
  - Failed — the App or the Agent could not be reached, the App gave no answer within 5 minutes, or the environment did not start.
  - Late — the run started over a minute after its time, as after platform downtime. Missed recurring runs run once, late, without replaying each one.
- **Other environments.** Publish copies the Schedules checked in its form into the published environment, where they run on their own; a duplicated or imported Project's Schedules arrive paused.
