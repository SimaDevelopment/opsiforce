---
kind: explanation
terms: [Schedule, App Schedule]
adrs: [0115]
---

# Schedule

> How does a Schedule the Agent registers belong to one environment, run on its clock, call its App, and get managed from the UI?

## How it works

### Registration

- A [Schedule](../../GLOSSARY.md) belongs to one [ProjectEnvironment](../../GLOSSARY.md); the agent registers it over the Service Gateway, whose token already identifies the calling environment ([Service Gateway](../gateways/service-gateway.md)).
- A Schedule's kind is set when it is created and never changes: an [App Schedule](../../GLOSSARY.md) holds a target path, method, body and headers, and an [Agent Schedule](../../GLOSSARY.md) holds a [Prompt](../../GLOSSARY.md) and a Session choice ([Agent Schedule](agent-schedule.md)). The create call's `kind` is `"app"` by default, so a body with only the App fields creates an App Schedule.
- A Schedule's time is a cron pattern (recurring) or one run time (one-time), exactly one of the two, for either kind. `runAt` is an ISO 8601 date-time, and one with no offset is read in the Project's timezone, or on an edit in the Schedule's own.
- The create call answers 400 with one sentence and the `field` it names when `name`, or an App Schedule's `targetPath`, is missing, when the time is both, neither, unparseable or past, when the cron pattern fails BullMQ's own parser, when a body carries a field of the other kind or an empty `prompt`, when `sessionId` comes with `session: "new"`, or when it reuses the name of a Schedule of the other kind. The update route applies the same checks with the same sentences.
- Schedules fire in the timezone of the Project's settings, stamped on each Schedule when it is registered.
- Agent-facing endpoints sit under the cluster-internal gateway prefix the edge blocks; human management requires `can_manage_schedules`, enforced at the controller class ([Permissions](../organization/permissions.md)).

### Clock

- A recurring Schedule's clock is a BullMQ job scheduler keyed by the Schedule's id; a one-time Schedule's clock is one delayed job whose id is derived from the Schedule's id and its run time, so each time is queued once. A queued run whose time form no longer matches the Schedule (a recurring run after a switch to one time, or an old run time) is dropped. Pausing removes the clock and resuming creates it again, and a new run time set while a run is in progress gets its own delayed job.
- After a one-time Schedule's run, whatever its result, the Schedule is "Done": it has no clock, never runs again by itself and stays on the page until someone deletes it, and "Run now" still runs it. A new `runAt` from the Agent's create call or a person's edit clears "Done" and schedules it again; an edit that leaves the time alone leaves it "Done".
- A clock run that starts more than a minute after its planned time is recorded as late; "Run now" never is. A one-time Schedule whose time passed, because the backend was down or it was resumed after its time, runs at once, late.
- A recurring Schedule does not replay its missed runs one by one: after the backend was down, the one pending run fires once when it is back, marked late, and the clock goes on from the next time.
- When the backend starts, it re-creates the clock of every active Schedule from the database that is missing or holds another pattern or timezone, and leaves an unchanged one alone so a run already due still fires, runs a one-time one whose time passed and that is not "Done" at once, late, and removes the clock of every paused one. Upserts by key and fixed job ids make this idempotent, so every replica runs it at once without duplicating a clock.

### App Schedule run

- An App Schedule's run happens inside the cluster: the worker wakes a suspended pod through the same path as a user opening the [Project](../../GLOSSARY.md), waits for readiness ([App Readiness](app-readiness.md)), calls the App's endpoint and records an execution with the App's status and latency. A call that gets no answer is recorded as failed with a reason code (`app-unreachable`, or `app-timeout` after five minutes) and the raw error.
- When the run had to wake the environment and the connection is refused, so the request never reached the App, the worker pauses three seconds and calls once more, recording the second call's answer. Any HTTP answer, a 502 or 503 included, is recorded as it is and never called again, because the App may already have done the endpoint's work. The pod reports readiness only when it changes, so no second readiness wait is possible, and a run against an environment that was already running is called once.

### Managing

- A holder of `can_manage_schedules` edits a Schedule on the Schedules page with the fields of its own kind: its time in either form, an Agent Schedule's Prompt and Session choice, and through the update route an App Schedule's target path, method, body and headers. Next to the field a refusal names, the page says in its own words what to fix for a Prompt, a run time or a pattern ("Pick a time in the future."), and shows the refusal's sentence for anything else. Edits of one Schedule run one after another, each from the Schedule as the one before left it, so a pause and a Prompt edit saved at the same time both stay; the clock is set from the saved Schedule only after the edit is saved, so a run the clock starts at once never reads the Schedule as it was before.
- A [Publish](publish.md) copies the Schedules checked in the publish form into the target as independent copies, so a same-named Schedule can exist and fire in several environments; a name is unique only within an environment. The form marks each Schedule "App" or "Agent", checks App Schedules and leaves an Agent Schedule unchecked unless the target already has it. A Publish or a backup restore replaces a target Schedule of the same name and another kind, because a kind never changes in place.
- The Schedules page (`/schedules`) lists every Project of the Organization, searchable by title and filtered by who created it, each with its creator, its Schedule count per ProjectEnvironment and its number of "Active" Schedules; Projects with Schedules come first and the rest stay folded behind "Show N Projects without Schedules" until opened or searched. A Project opens its own Schedules view with a back link to all Projects, a tab per ProjectEnvironment with its count, zero included, starting on the first with Schedules (else the default one), and that ProjectEnvironment's Schedules; an environment's count on the list opens the Project at that ProjectEnvironment. The layout is the same at every width; on a phone each Project is a card. The URL holds the Project, the ProjectEnvironment and every filter, so each view is a link.
- Every way to a ProjectEnvironment's Schedules shows the same list: a search by name, "All kinds / Agent / App" and "All / Repeats / Once" filters (hidden while the ProjectEnvironment has no Schedules), "Active" Schedules first, then "Paused", then "Done" folded away until opened, a search is typed or the filters leave only Done Schedules. A row shows the name, its "App" or "Agent" mark, its time in words with a repeat or calendar mark ("Weekdays at 9:00", "Once, 9 Dec 14:55"), its next run, its last run's outcome and age, the Active/Paused switch and run now, edit and delete.
- Each Schedule has its own page (`/schedules/<id>`, read through `GET /api/schedules/<id>`) with run now, the Active/Paused switch, edit and delete, its time, timezone and next run or "Done" date, what it does in one line ("Sends a Prompt to its Session", "Calls POST /api/report on the App in Production") with the Prompt or the body, its Project and Environment, and its full history, grouped by day, filtered by outcome and paged with "Show more". Each run shows its time, its outcome with an icon ("Delivered" for an Agent Schedule or "Succeeded" for an App Schedule, "Skipped", "Failed"), what started it ("On schedule" or "Run now"), "Late", "Open Session" for an Agent run, and one sentence of what happened with what the user can do about it; the App's status, the time it took, the Session id and the raw error sit behind "Details". Three or more runs in a row on the same day that failed or were skipped for the same reason fold into one entry ("12 times in a row") that opens to the single runs. "Run now" and "Edit" are buttons; "Delete" sits in the menu beside them.
- The list read carries each Schedule's next run, worked out from its cron pattern or run time while it is "Active", and its last run; `GET /api/schedules/projects` lists every Project with its ProjectEnvironments, so ones without Schedules show too.
- A Project's band shows a "Schedules" button (the clock alone on a narrow band) with the number of "Active" Schedules of the Active environment when there are any, and it and an environment's "Schedules" row action in the Environments switcher open the Schedules page on that ProjectEnvironment.

```
Agent in a pod
  └─ POST $SERVICE_GATEWAY_URL/schedules        (token ⇒ project + environment)
        ▼
  backend stores the schedule, owned by that environment
        ▼  cron fires, or the one run time comes (in the project's timezone)
  worker wakes the environment's pod if suspended, then
        ▼
  App Schedule:   calls the app's endpoint           ⇒ records status and latency
  Agent Schedule: skips while its last Prompt waits  ⇒ records "Skipped"
                  else sends the Prompt into a Session ⇒ records "Delivered"
```

## Edge cases

- When the Project is disabled, the run sends nothing and is recorded as skipped (`project-disabled`); when the environment failed, could not start within two minutes or its Project is gone, it is recorded as failed (`environment-failed`, `environment-start-timeout`, `project-missing`).
- When a one-time Schedule is paused while its run is in progress, the run finishes and the Schedule is "Done".
- When the backend was down across several runs of a recurring Schedule, it runs once when the backend is back, recorded as late, and the other missed runs are not replayed.
- When a Project is duplicated or imported, its Schedules arrive paused with every field, an Agent Schedule's Session included ([Duplication](duplication.md), [Export and Import](export-import.md)).
- Without `can_manage_schedules`, the navigation entry, the Project band's clock, the per-environment launcher and both pages disappear, and the pages redirect home.

## Code

- `backend/src/schedule/` — agent-facing and admin endpoints, the create call's checks and their refusals, the run time parse (`schedule-time.ts`), the BullMQ sync, the clock restore at start-up and the firing worker, which records each run's reason as a code (`ScheduleRunReason` in `schedule.types.ts`).
- `projectSchedules` in `backend/db/schema.ts` — Schedules of both kinds keyed per environment, with `scheduleExecutions` beside it.
- `frontend/src/pages/schedules.tsx` and `frontend/src/pages/schedule.tsx` — the Schedules page and a Schedule's page.
- `frontend/src/components/schedules/` — the Project list, the ProjectEnvironment tabs, the Schedule list with its filters and grouping, the time in words and a Schedule's sections. `run-story.ts` owns the wording of every run: it turns a reason code, an App status or a row written before codes existed (free text such as "project disabled") into the outcome and its sentences.
- `agent-config/skills/schedules/SKILL.md` — how the agent registers a Schedule.

## Related

- [Agent Schedule](agent-schedule.md) — how an Agent Schedule's run sends its Prompt, and when it skips.
- [Service Gateway](../gateways/service-gateway.md) — the token Schedules authenticate with.
- [Environments](environments.md) — the switcher row that opens a ProjectEnvironment's Schedules.
- [Pod Lifecycle](../runtime/pod-lifecycle.md) — the wake path a firing Schedule uses.
