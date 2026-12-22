# A Schedule is the platform's only clock: an Agent Schedule sends a Prompt to a Session, and OpenCode's Automations stay off

People want the Agent to work on a clock: read the new emails every six hours and update a board, or check a deploy again in twenty minutes. That work has no endpoint in the App, and some Projects have no App at all. OpenCode ships its own scheduler, Automations, whose clock and records live inside the pod. A pod is suspended when it is idle, so a clock inside it stops with it, and the platform already runs a clock outside the pod for every Schedule.

**The platform keeps one clock, one record and one page for all scheduled work. A Schedule is an App Schedule, which calls an endpoint in the App, or an Agent Schedule, which sends its stored Prompt to a Session. The backend sends that Prompt itself through `backend/src/agent-session/` ([ADR-0036](0036-agent-session-is-the-backends-only-door-to-a-pods-opencode-port.md)) on OpenCode's stable prompt route. OpenCode's Automations stay switched off.**

- **Recurring or one-time, for both kinds.** A one-time Schedule runs once and stays listed as Done. One that was missed while the backend was down runs when the backend is back and is recorded as late. A recurring Schedule does not replay its missed runs one by one: after the backend was down, its one pending run fires once, recorded as late.
- **The same Session, or a new one each run.** An Agent Schedule sends into the same Session each run unless it is set to a new Session each run. When that Session no longer exists, the Schedule starts a new Session, sends there and keeps it.
- **At most one Prompt waits.** A run is skipped, and recorded as skipped, while the Schedule's previous Prompt is still queued, or while the Session its previous run opened is still Working or Waiting for input.
- **The Schedule is the sender.** The backend writes the sender of the Prompt it sends, the chat names the Schedule above it, and the Prompt does not move the Project in the sidebar.
- **The history records the delivery, not the turn.** An Agent Schedule's run is delivered, skipped or late; what the Agent did is in the Session.
- **Automations are off at the server, not only out of sight.** The pod's opencode starts with `OPENCODE_CONFIG_CONTENT` set to `automations: false`, a layer above every config file in the workspace, so neither the person nor the Agent can turn them back on with an `opencode.json` there; `agent-config/opencode.json` carries the same key. With the key off, opencode registers no `automation` tools and no `/automation` command, refuses to create or list one, and never runs a stored one. The chat hides the Automations button and entries OpenCode's app still draws.
- **No limits of its own.** The cron text is checked, and nothing else: no lowest interval and no highest count. The Project's Budget is what stops the spend.
- **The permission is the access.** A holder of `can_manage_schedules` manages every Schedule of both kinds in the Organization.
- **Publish copies by choice.** The Publish form lists an Agent Schedule unchecked unless the target already has one of that name, and a copy starts its own Session at its first run.

## Considered options

- **OpenCode's Automations as the only scheduler.** Rejected: the clock stops with the pod, the platform cannot read the Automations of a suspended pod, so there is no Organization-wide page, pause or history, and the Automation API is experimental and has already been replaced once upstream, dropping stored entries.
- **Schedules for the App and Automations for the Agent, with a platform alarm that wakes the pod at each Automation's next time.** Rejected: one intent is then recorded twice, in the pod and in the platform's copy of the wake time, and a stale copy is a run that silently never happens. It also means two pages, two permissions and two histories.
- **An App Schedule whose endpoint prompts the Agent.** Rejected: every Project would build and protect that endpoint itself, and a Project with no App could not use it.
- **Queue every run behind a waiting one.** Rejected: a question nobody answers overnight leaves dozens of identical Prompts that then run one after another, each paying for the whole Session again.
- **A lowest interval and a highest count for Agent Schedules.** Rejected: the Budget already stops the spend, and limits are configuration nobody asked for.
- **Show and run a Schedule only for people who can open its Project.** Rejected: a permission grants its whole page across the Organization, and an administrator must be able to see and stop any Schedule.

## Consequences

- Each run into the same Session sends that Session's history to the model again, so a long Session with a frequent Schedule is the costly combination. A new Session each run avoids it and gives up the shared history.
- A run that asks a question holds the pod as Waiting for input until someone answers, as any Prompt does.
- A holder of `can_manage_schedules` can read and change the Prompt of an Agent Schedule in a Project they cannot open.
- A person can delete a Session an Agent Schedule sends to; the next run starts a new Session and its earlier history is gone.
- An Agent Schedule never waits for an App, so a Project with no App can have one.
- Sending a Prompt when an External Service reports an event can reuse the same send: the wake, the sender, the one waiting Prompt and the history.
- An opencode bump re-checks the prompt route and the inbox list this decision depends on, and that Automations are still off.
