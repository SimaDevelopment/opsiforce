---
kind: explanation
terms: [Out of budget, Nearly out of budget, Warning threshold]
---

# Out of budget

> How do a [Project](../../GLOSSARY.md)'s sidebar row and its banner learn that a Budget it spends against is used up or nearly, and when does that sign clear?

## How it works

### The four levels

- A Project spends against four [Budgets](../../GLOSSARY.md) at once: its [Organization](../../GLOSSARY.md)'s, its own, its chat side's (the `chat` key) and its App side's (the `backend` key), each a Bifrost customer, team or virtual key Budget ([LLM Gateway](../gateways/llm-gateway.md)).
- A Budget is [Out of budget](../../GLOSSARY.md) when its spend is at or past its cap, Bifrost's own rule, and [Nearly out of budget](../../GLOSSARY.md) when its spend is at or past the [Warning threshold](../../GLOSSARY.md) share of its cap; a Budget with no cap is never either.
- The Warning threshold is the platform's, a whole percent from 1 to 99 kept in `global_budget_notification_defaults` and seeded at 80%; the Organization's Budget is judged by each Project's threshold, so one Organization Budget can be crossed for one Project and not another.

### Reading the Budgets back

- The backend learns a Budget's state only by reading it from Bifrost's Admin API and storing what it read: spend, cap, the start of the current period and the moment it resets, one row per Budget in `budget_states` ([ADR-0110](../adr/0110-budget-crossings-are-found-by-reading-bifrost-after-activity-and-in-an-hourly-pass-and-each-email-is-a-unique-notification-row.md)).
- A check of one Project reads its four Budgets; a check of one Organization reads its customer Budget once and every one of its Projects' three Budgets.
- A Budget's period rolls from the moment Bifrost created it, never from the calendar: it resets at `created_at + (k+1)·d`, where `k` is the number of whole periods since then and a month (`1M`) is 30 days, a quarter 90 and a year 365.
- A chat run that ends, whether it finished, failed or was interrupted, checks its Project 15 seconds later, on the `budget-checks` queue with the Project id as the job id, so a burst of run ends is one check and Bifrost has written the run's spend by then ([Agent Status](../agent-system/agent-status.md)).
- A chat run refused because a Budget ran out ends with the observer's `run.ended` carrying `error: {type: "provider.quota", status: 402}`, and that checks its Project at once, so the sign appears beside the chat's own error; the 15-second check still follows, and alone covers pods whose observer posts no `error`.
- That immediate check reads the two key Budgets from Bifrost's memory (`from_memory=true`), the only Budgets Bifrost serves live; the Project's and the Organization's are read from Bifrost's database, which it writes every 10 seconds, as every other check reads all four.
- Changing a Project's own or key Budget, a [Reset (Test Project)](../agent-system/test-project.md) and a [Dictation](dictation.md) refused with a 402 check that Project at once; changing the Organization's Budget checks every Project of the Organization at once.
- An hourly pass (`budget-hourly-pass` queue, at minute 43 UTC) asks Bifrost's request log which keys made requests since five minutes before the last pass (`rankings/by-dimension` with `all=true`, a UTC `start_time` and no `end_time`) and checks the Projects behind them; refused requests are logged too, so a published App spending while nobody chats, or one being refused, is found, and a `run.ended` that never arrived is caught up. Its cost follows the traffic since the last pass, not the number of Projects. The time of the last pass that finished is kept in `budget_hourly_pass`.
- A check of every Project reads all of Bifrost's Budgets in one call and maps key Budgets back to their keys through the virtual-key model configs, read 100 a page. The hourly pass runs it instead when no pass has finished yet, as on the first deploy, and when the request log can't be read.

### How quickly a crossing is noticed

| What spent | Noticed |
|---|---|
| A chat run | 15 seconds after the run ends |
| A chat run or a Dictation refused with a 402 | at once |
| One of our Budget edits or a Reset | at once |
| A published App, or anything whose run end never arrived | by the next hourly pass, within the hour |
| Anything at all, after the first deploy | by the first hourly pass, within the hour |

An App-only Budget that jumps past both the Warning threshold and its cap within one hour is seen once, already Out of budget.

### The sign

- When a check changes what a Project shows, the agent-status stream sends that Project a `budget` event listing every Budget it spends against that is Nearly out or Out, with its level, state, spend, cap, percent used and reset moment; each stream also sends one per visible Project on connect, and an empty list means nothing is crossed.
- The sidebar row shows one label on its second line, before the environment badges and beside "Disabled", "Failed" and the cleanup countdown: "Out of budget" in red, or "Budget 86%" in amber, the percent used of the Budget it names; the line never wraps.
- The row shows the most severe of the Project's own, chat and App Budgets, Out of budget before Nearly out of budget and then in that order; the Organization's Budget never marks a row, since it would mark every row the same.
- Its tooltip names the Budget, its percent used and its reset date, as in "Out of budget: the chat Budget, 100% used. Resets Dec 2.", the Budget being "this Project’s Budget", "the chat Budget" or "the App’s Budget".

### The banner

- Every tab of a Project (Chat, Files, Code, DB, Preview) shows one strip under the Project header while a Budget it spends against is crossed, red for Out of budget and amber for Nearly out of budget, above the published-environment banner when both show; it is one line on a wide screen and wraps to about three on a phone.
- It shows the most severe of all four Budgets: Out of budget before Nearly out of budget, then the Organization's, the Project's own, the chat's and the App's, because a broader Budget's consequence covers the narrower one's.
- It names the Budget, says what stops working and what still works, and gives the reset date as "Mon D", as in "The chat budget is used up. The agent can’t answer until it resets on Dec 2. Your App keeps working."; the amber form adds the amounts, as in "$43.10 of $50.00 used (86%)."
- Its raise action follows the Budget's level: "Raise the budget" opens [Project settings](../organization/settings.md) on the Budgets tab for holders of `can_manage_project_budget_settings`, and "Raise the Organization budget" opens Billing for holders of `can_manage_tenant_budget` ([Permissions](../organization/permissions.md)); everyone else reads whom to ask, "Ask someone who manages this Project’s budget to raise it." or "Ask an Organization admin to raise it." in red, "Someone who manages this Project’s budget can raise it." or "An Organization admin can raise it." in amber.
- Red has no dismiss control. Amber can be dismissed for the browser tab's session, for that Budget and period only, so the red banner still shows when it runs out.
- The chat's own error stays as opencode renders it, Bifrost's raw text; the banner carries the meaning.

## States

A Budget's state, recomputed on every read of its stored row.

| State | What happens |
|---|---|
| Fine | Spend below the threshold, no cap, or the reset moment has passed; no label, no banner. |
| Nearly out of budget | Spend at or past the threshold and below the cap; an amber "Budget N%" label when it is the row's most severe, and a dismissible amber banner when it is the Project's most severe. |
| Out of budget | Spend at or past the cap; a red "Out of budget" label when it is the row's most severe, and a red banner when it is the Project's most severe. |

## Edge cases

- When the reset moment passes, the backend and the frontend both treat the Budget as fine without reading Bifrost again; the frontend re-evaluates once a minute.
- When Bifrost cannot be read, the check writes nothing and every stored state keeps its last check time, so the sign shows what was last read; an hourly pass that fails this way records no pass, so the next one reads the request log from the same point.
- When a customer, team or key no longer exists in Bifrost, a check of one Project or Organization skips its Budget and still stores the others; a check of every Project, which only sees the Budgets Bifrost lists, stores it as having no cap.
- When Bifrost is not configured, nothing is checked and no row is ever crossed.
- A run that ends while its Project's check is already running adds no second check.
- When the Project is a Test Project shown beside its Builder chat, "Raise the budget" leaves the Builder for the Project's own page, where Project settings opens.

## Code

- `backend/src/budgets/` — `checkBudgets`, the `budget-checks` queue and its worker, the hourly pass, the state rules and the stored states.
- `backend/src/bifrost/usage.controller.ts` — the Budget edits that check at once.
- `backend/src/transcription/transcription.controller.ts` — the refused Dictation that checks at once.
- `opencode-plugins/observer/observe.ts` — the `error` a failed run's `run.ended` carries.
- `backend/src/project/agent-status-stream.controller.ts` — the `budget` event on the agent-status stream.
- `frontend/src/api/agent-status.ts` — the per-Project store of crossed Budgets and the minute clock that drops a reset one.
- `frontend/src/lib/budget-sign.ts` — which Budget the row and the banner show, the row's label and tooltip, and the banner's copy.
- `frontend/src/components/project/out-of-budget-banner.tsx` — the banner, its raise action and the amber dismissal.

## Related

- [LLM Gateway](../gateways/llm-gateway.md) — where the four Budgets live and how Bifrost enforces them.
- [Agent Status](../agent-system/agent-status.md) — the stream the `budget` event rides and the `run.ended` that schedules a check.
- [Test Project](../agent-system/test-project.md) — the Reset that clears spend and checks at once.
- [Defaults](../organization/defaults.md) — the caps a new Budget starts from.
