---
kind: explanation
terms: [Agent Schedule]
---

# Agent Schedule

> How does an Agent Schedule's run send its Prompt into a Session, and when does it send nothing?

## How it works

- An [Agent Schedule](../../GLOSSARY.md)'s run never waits for an App: the backend wakes the environment as Agent activity, sends the [Prompt](../../GLOSSARY.md) queued into its [Session](../../GLOSSARY.md) with the Schedule's id and name as sender in the Prompt's metadata, and records "Delivered" with the Session and message ids ([ADR-0115](../adr/0115-a-schedule-is-the-platforms-only-clock-an-agent-schedule-sends-a-prompt-to-a-session-and-opencodes-automations-stay-off.md)). The send lives in the agent-session module ([ADR-0036](../adr/0036-agent-session-is-the-backends-only-door-to-a-pods-opencode-port.md)).
- The model reads one line ahead of the Prompt, `Sent by the Schedule "<name>", which already takes care of when it runs. Do the request below now.`, so the run does the work without scheduling it again or retelling how it was set up. The chat shows the Prompt alone: the send stores the Prompt as `displayText` in the metadata, which the OpenCode timeline shows in place of the text the model reads, as it does for the composer's own comments.
- In the chat the Prompt shows "Schedule: <name>" as its sender, a link to the Schedule's page for a holder of `can_manage_schedules` ([OpenCode embed](../frontend/opencode-embed.md)), and it does not move the Project in the sidebar ([Workspaces](../organization/workspaces.md)). While the run works the Project is listed under Working, and under Waiting for input when it asks, as for any turn.
- The Prompt's id is derived from the Schedule and the run's clock time, so a run the queue delivers twice sends one Prompt.
- With the choice "same", when the stored Session no longer exists, or the Schedule never had one, the run starts a new Session titled with the Schedule's name and sends there. The Schedule keeps that Session for the next run and the execution records why (`session-started`, or `session-replaced` when the stored one is gone).
- With the choice "new", every run starts a new Session titled with the Schedule's name and sends there; the Schedule keeps no Session.
- An edit on the Schedules page covers the Prompt, the time and the Session choice ([Schedule](schedule.md)). Changing the Session choice either way leaves the Schedule with no Session: "same" then starts one at its next run and keeps it, and "new" stops using the stored one.
- At most one Prompt of an Agent Schedule waits: before a clock run sends, the worker asks the agent-session module about the last delivered run, and skips the run while that Prompt is still in the Session's inbox ("same") or while the Session that run started is still working or waiting for input ("new"). A skipped run sends nothing and is recorded as "Skipped" with its reason (`prompt-still-waiting` or `session-still-busy`) and the Session it waits on, so its history row opens that Session; "Run now" is never skipped.
- One run of an Agent Schedule sends at a time, across every backend replica: the worker holds a per-Schedule Postgres advisory lock from a fresh read of the Schedule through the check, the send and storing the Session. A clock run that finds the lock taken is "Skipped" (`previous-run-sending`), so two overlapping runs never start two Sessions or queue two Prompts; "Run now" waits for the lock instead.
- A clock run wakes the environment once, then checks: OpenCode keeps queued Prompts in the workspace, so a Prompt queued before the pod stopped still waits after the wake and the run is skipped. The send reuses that wake.

## Edge cases

- When the pod cannot be reached, the execution records the failure as `agent-unreachable` with the raw error; any other refusal of the send is `prompt-not-sent`.
- When the Project is disabled, the run is skipped (`project-disabled`), not failed: nothing is wrong with the Schedule, and it runs again once the Project is enabled.
- A Schedule that runs every 15 minutes while the Agent waits overnight for an answer to a question keeps one Prompt waiting and records the other runs as skipped.
- A one-time Agent Schedule's run counts as a clock run for the rule that at most one Prompt waits.

## Code

- `backend/src/agent-session/platform-prompt.service.ts` — the wake, the Session rule and the send of a Prompt the platform authors, and the inbox and active reads the skip rule asks.
- `ScheduleWorker` in `backend/src/schedule/schedule.worker.ts` — the skip check, the send and the execution it records.

## Related

- [Schedule](schedule.md) — registration, the clock and the Schedules page for both kinds.
- [OpenCode embed](../frontend/opencode-embed.md) — how the chat shows a Prompt's sender.
- [Workspaces](../organization/workspaces.md) — the sidebar order a Schedule's Prompt leaves alone.
