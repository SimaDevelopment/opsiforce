---
kind: explanation
adrs: [0110]
---

# Budget checks

> When does the backend read a [Project](../../GLOSSARY.md)'s Budgets back from Bifrost, and how quickly is a crossing noticed?

## How it works

### Reading the Budgets back

- The backend learns a [Budget](../../GLOSSARY.md)'s state only by reading it from Bifrost's Admin API and storing what it read: spend, cap, the start of the current period and the moment it resets, one row per Budget in `budget_states`. Each row also keeps the moment its check started reading, and a check only overwrites a row stored by a check that started no later, so a slow check that finishes after a newer one never undoes it ([ADR-0110](../adr/0110-budget-crossings-are-found-by-reading-bifrost-after-activity-and-in-an-hourly-pass-and-each-email-is-claimed-once-on-the-stored-budget.md)).
- A check of one Project reads its four Budgets; a check of one [Organization](../../GLOSSARY.md) reads its customer Budget once and every one of its Projects' three Budgets.
- A Budget's period rolls from the moment Bifrost created it, never from the calendar: it resets at `created_at + (k+1)·d`, where `k` is the number of whole periods since then and a month (`1M`) is 30 days, a quarter 90 and a year 365.
- A check of every Project reads all of Bifrost's Budgets in one call and maps key Budgets back to their keys through the virtual-key model configs, read 100 a page.

### When a check runs

- A chat run that ends, whether it finished, failed or was interrupted, checks its Project 15 seconds after the latest run end, on the `budget-checks` queue with the Project id as the job id: a run end while that check still waits pushes it back to 15 seconds from now, so a burst of run ends is one check and Bifrost has written every run's spend by then ([Agent Status](../agent-system/agent-status.md)).
- A chat run refused because a Budget ran out ends with the observer's `run.ended` carrying `error: {type: "provider.quota", status: 402}`, and that checks its Project at once, so the [Out of budget](out-of-budget.md) sign appears beside the chat's own error. The 15-second check still follows, and alone covers pods whose observer posts no `error`.
- That immediate check reads the two key Budgets from Bifrost's memory (`from_memory=true`), the only Budgets Bifrost serves live; the Project's and the Organization's are read from Bifrost's database, which it writes every 10 seconds, as every other check reads all four.
- Changing a Project's own or key Budget or its [notification settings](budget-notification-settings.md), and a [Reset (Test Project)](../agent-system/test-project.md) check that Project at once. A [Dictation](dictation.md) refused with a 402 checks it the way a refused chat run does: at once, reading its keys from Bifrost's memory, and again 15 seconds later. Changing the Organization's Budget checks every Project of the Organization at once, and changing a platform notification default checks every Project.
- An hourly pass (an `hourly-pass` job on the same `budget-checks` queue and worker, scheduled at minute 43 UTC) asks Bifrost's request log which keys made requests in the last two hours and five minutes (`rankings/by-dimension` with `all=true`, a UTC `start_time` and no `end_time`) and checks the Projects behind them. The window spans two passes, so one pass that fails is covered by the next. If the log can't be read, the pass checks every Project.
- When the backend starts it queues one `check-every-project` job on the same queue (job id `check-every-project`, so replicas starting together queue it once), which covers spend while it was down. Nothing records when a pass last ran.
- Refused requests are in that log too, so the pass finds a published App spending while nobody chats, or one being refused, and catches up on a `run.ended` that never arrived; its cost follows the traffic in the window, not the number of Projects.

### How quickly a crossing is noticed

- A chat run's spend is noticed 15 seconds after the run ends; a chat run or a Dictation refused with a 402, and one of our own Budget or notification setting edits or a Reset, at once.
- A published App's spend, or anything whose run end never arrived, is noticed by the next hourly pass, within the hour, and after the first deploy everything is by the first hourly pass.
- An App-only Budget that jumps past both the [Warning threshold](../../GLOSSARY.md) and its cap within one hour is seen once, already Out of budget.

## Edge cases

- When Bifrost cannot be read, the check writes nothing and every stored state keeps its last check time, so the sign shows what was last read; an hourly pass that fails this way records no pass, so the next one reads the request log from the same point.
- When a customer, team or key no longer exists in Bifrost, a check of one Project or Organization skips its Budget and still stores the others; a check of every Project, which only sees the Budgets Bifrost lists, stores it as having no cap.
- When Bifrost is not configured, nothing is checked and no row is ever crossed.
- A run that ends while its Project's check is already running adds no second check.

## Code

- `backend/src/budgets/` — `checkBudgets`, the `budget-checks` queue and its one worker (the per-Project check and the hourly pass), and the stored states.
- `backend/src/bifrost/usage.controller.ts` — the Budget and notification setting edits that check at once.
- `backend/src/transcription/` — the refused Dictation that checks at once.
- `opencode-plugins/observer/` — the `error` a failed run's `run.ended` carries.

## Related

- [Out of budget](out-of-budget.md) — the sign the stored states drive.
- [Budget emails](budget-emails.md) — the notification rows a check inserts and the emails they send.
- [LLM Gateway](../gateways/llm-gateway.md) — where the four Budgets live and how Bifrost enforces them.
- [Agent Status](../agent-system/agent-status.md) — the `run.ended` that schedules a check.
- [Test Project](../agent-system/test-project.md) — the Reset that clears spend and checks at once.
