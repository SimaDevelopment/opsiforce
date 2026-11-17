---
kind: explanation
terms: [Out of budget, Nearly out of budget, Warning threshold]
---

# Out of budget

> How do a [Project](../../GLOSSARY.md)'s sidebar row and its banner learn that a Budget it spends against is used up or nearly, when does that sign clear, and who is emailed about it?

## How it works

### The four levels

- A Project spends against four [Budgets](../../GLOSSARY.md) at once: its [Organization](../../GLOSSARY.md)'s, its own, its chat side's (the `chat` key) and its App side's (the `backend` key), each a Bifrost customer, team or virtual key Budget ([LLM Gateway](../gateways/llm-gateway.md)).
- A Budget is [Out of budget](../../GLOSSARY.md) when its spend is at or past its cap, Bifrost's own rule, and [Nearly out of budget](../../GLOSSARY.md) when its spend is at or past the [Warning threshold](../../GLOSSARY.md) share of its cap; a Budget with no cap is never either.
- The Warning threshold is a whole percent from 1 to 99, the Project's own or the platform default it follows ([Notification settings](#notification-settings)); the Organization's Budget is judged by each Project's threshold, so one Organization Budget can be crossed for one Project and not another.

### Reading the Budgets back

- The backend learns a Budget's state only by reading it from Bifrost's Admin API and storing what it read: spend, cap, the start of the current period and the moment it resets, one row per Budget in `budget_states` ([ADR-0110](../adr/0110-budget-crossings-are-found-by-reading-bifrost-after-activity-and-in-an-hourly-pass-and-each-email-is-a-unique-notification-row.md)).
- A check of one Project reads its four Budgets; a check of one Organization reads its customer Budget once and every one of its Projects' three Budgets.
- A Budget's period rolls from the moment Bifrost created it, never from the calendar: it resets at `created_at + (k+1)·d`, where `k` is the number of whole periods since then and a month (`1M`) is 30 days, a quarter 90 and a year 365.
- A chat run that ends, whether it finished, failed or was interrupted, checks its Project 15 seconds later, on the `budget-checks` queue with the Project id as the job id, so a burst of run ends is one check and Bifrost has written the run's spend by then ([Agent Status](../agent-system/agent-status.md)).
- A chat run refused because a Budget ran out ends with the observer's `run.ended` carrying `error: {type: "provider.quota", status: 402}`, and that checks its Project at once, so the sign appears beside the chat's own error; the 15-second check still follows, and alone covers pods whose observer posts no `error`.
- That immediate check reads the two key Budgets from Bifrost's memory (`from_memory=true`), the only Budgets Bifrost serves live; the Project's and the Organization's are read from Bifrost's database, which it writes every 10 seconds, as every other check reads all four.
- Changing a Project's own or key Budget or its notification settings, a [Reset (Test Project)](../agent-system/test-project.md) and a [Dictation](dictation.md) refused with a 402 check that Project at once; changing the Organization's Budget checks every Project of the Organization at once, and changing a platform notification default checks every Project.
- An hourly pass (`budget-hourly-pass` queue, at minute 43 UTC) asks Bifrost's request log which keys made requests since five minutes before the last pass (`rankings/by-dimension` with `all=true`, a UTC `start_time` and no `end_time`) and checks the Projects behind them; refused requests are logged too, so a published App spending while nobody chats, or one being refused, is found, and a `run.ended` that never arrived is caught up. Its cost follows the traffic since the last pass, not the number of Projects. The time of the last pass that finished is kept in `budget_hourly_pass`.
- A check of every Project reads all of Bifrost's Budgets in one call and maps key Budgets back to their keys through the virtual-key model configs, read 100 a page. The hourly pass runs it instead when no pass has finished yet, as on the first deploy, and when the request log can't be read.

### How quickly a crossing is noticed

| What spent | Noticed |
|---|---|
| A chat run | 15 seconds after the run ends |
| A chat run or a Dictation refused with a 402 | at once |
| One of our Budget or notification setting edits, or a Reset | at once |
| A published App, or anything whose run end never arrived | by the next hourly pass, within the hour |
| Anything at all, after the first deploy | by the first hourly pass, within the hour |

An App-only Budget that jumps past both the Warning threshold and its cap within one hour is seen once, already Out of budget.

### Notification settings

- Three settings decide a Project's budget emails and its amber sign: the warning email (on or off), the Warning threshold, and the out-of-budget email (on or off). One set covers the Project's own, chat and App Budgets; the Organization's Budget never emails, and there is no Organization layer.
- The platform defaults live in `global_budget_notification_defaults`, one row seeded warning email off, 80% and out-of-budget email on, and every Project follows them live: they seed nothing, so a change reaches every Project that has not changed its own at once ([Defaults](../organization/defaults.md)).
- A Project's own values are three nullable columns on `project_settings`; NULL follows the platform, a value overrides it, the follow-unless-overridden rule of [ADR-0076](../adr/0076-organization-limits-are-key-value-rows-that-follow-the-platform-value-unless-overridden.md).
- `GET /usage/projects/:id/budget-notifications` answers each setting's effective value, its source (`platform` or `project`) and the platform default, to any member who can see the Project; `PUT` takes all three, each a value or `null` to follow the platform again, and needs `can_manage_project_budget_settings`.
- `GET` and `PUT /defaults/global/budget-notifications` read and set the three platform values and need `can_manage_platform_defaults` ([Permissions](../organization/permissions.md)).
- A threshold outside 1 to 99, or not a whole number, is refused with a 400.
- A change shows at once: the stream sends every Project whose sign the new values change from the stored states, even when Bifrost can't be read, and then the change's check reads Bifrost, so a threshold lowered below today's spend turns the Project amber right away and sends the warning email if it is on. A threshold raised after a warning went out sends nothing again this period: the row is already there.
- The out-of-budget email setting decides whether a used-up Budget is emailed, and the warning email whether a Budget at the Warning threshold is ([Budget emails](#budget-emails)); with both off the sign still works and every crossing is recorded `skipped`.
- [Project settings](../organization/settings.md) shows them on the Budgets tab under the Budget rows, as "Budget notifications": "Warning email", "Warning threshold" (a number then "% of each Budget", with the note that the sidebar and the banner turn amber at this point whether or not the warning email is on) and "Out-of-budget email". Each row's footer reads "Platform default", or "Changed for this Project · Use the platform default (off|80%|on)", whose link sets it back to follow the platform; the change is kept on Save.
- The Defaults page's New organizations tab has its own "Budget notifications" card with the same three rows for "each Project’s author" and no footers, under its own caption, since the tab's "These seed every new organization" is false for values followed live.

### Budget emails

- Only the Project's author is emailed, the user in `projects.created_by`; for a Project an agent created, that is the human who asked for it ([ADR-0062](../adr/0062-a-pod-calls-the-platform-api-as-the-human-who-created-its-project-bounded-to-what-it-created-or-names.md)). The Organization's Budget never emails, and a pool slot, which has no author, is never emailed about.
- When the Project's own, chat or App Budget runs out, the author gets one email with the subject `"<Project>" is out of budget`. It names the Budget ("The Project’s budget", "The chat budget" or "The App budget"), gives its spend of its cap, says what stops working and that it "resets on <date> (UTC) or someone raises it", and has an "Open Project Settings" button to `<OPSIFORCE_PUBLIC_URL>/projects/<id>?settings=budgets`. Its footer says the author gets it for creating the Project in that Organization, that someone who manages the Project's budget can change or turn off these emails in Project settings, and that replies aren't read. Amounts and dates come from the stored `budget_states` row.
- When the Project's warning email is on and one of those Budgets reaches the Warning threshold, the author gets one email with the subject `"<Project>" is nearly out of budget`. It says how much of which Budget the Project has used, as in "Observed has used 85% of its chat budget ($34.00 of $40.00).", when it resets, and what stops when it runs out, with the same button and footer.
- At most one email goes out per Budget, kind, period and cap. Each check inserts a `budget_notifications` row for every crossing it sees, unique on Project, Budget, kind, period start and cap, so a repeat check inserts nothing, and only the insert that succeeds queues a send. The Budget's next period, or a raised cap that runs out again, is a new key and emails again ([ADR-0110](../adr/0110-budget-crossings-are-found-by-reading-bifrost-after-activity-and-in-an-hourly-pass-and-each-email-is-a-unique-notification-row.md)).
- A row is born `skipped`, with its `skip_reason`, and is never sent: `email_off` when the Project's matching email is off, `first_sight` when the check is the first to see that Budget at all, so the first deploy emails nothing about crossings that already exist, `mail_not_configured` when the `Mailer` is disabled ([Outgoing email](../operations/outgoing-email.md)), and `jumped_past_both` for the warning when the same check finds the Budget used up, so spend that jumps past the threshold and the cap at once sends only the out-of-budget email. Turning an email on or configuring mail later never sends an old crossing.
- A [Reset (Test Project)](../agent-system/test-project.md) deletes the Project's `budget_notifications` rows before its check, so the next test run's crossings email again.
- The send runs on the `budget-emails` queue, never inside a request: job id `budget-email-<row id>`, five attempts, exponential backoff from one minute. The worker first moves the row from `pending` to `sending` in one conditional update, and a job that claims nothing sends nothing.
- Mailgun's answer settles the row: accepted becomes `sent` with Mailgun's id and `sent_at`; a 429, a refused connection or a DNS failure goes back to `pending` and the job is retried, and becomes `failed` when the fifth attempt is still refused that way; any other 4xx becomes `failed`; a 5xx or a timeout becomes `unknown` and is never retried.
- Each email has a hand-written plain-text part, the header `Auto-Submitted: auto-generated`, the Mailgun variable `v:notification-id=<row id>`, tracking off and no BCC.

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
- A budget email whose author has no email address, or whose Budget has no stored row, becomes `failed` without a send.
- When the `budget-emails` queue can't take a send, the backend logs a warning and the row stays `pending` with no job behind it.
- When the Project is a Test Project shown beside its Builder chat, "Raise the budget" leaves the Builder for the Project's own page, where Project settings opens.

## Code

- `backend/src/budgets/` — `checkBudgets`, the `budget-checks` queue and its worker, the hourly pass, the state rules and the stored states.
- `backend/src/budgets/budget-notifications.ts` — the `budget_notifications` rows a check inserts and why one is born `skipped`.
- `backend/src/budgets/budget-email.processor.ts` — the `budget-emails` worker: the claim, the send and the row's outcome.
- `backend/src/budgets/budget-emails.ts` — the out-of-budget and warning emails' subject, text and HTML.
- `backend/src/bifrost/usage.controller.ts` — the Budget and notification setting edits that check at once.
- `backend/src/budgets/notification-settings.ts` — the effective settings, a Project's overrides and the platform defaults.
- `backend/src/defaults/defaults.controller.ts` — the platform notification defaults' routes.
- `backend/src/transcription/transcription.controller.ts` — the refused Dictation that checks at once.
- `opencode-plugins/observer/observe.ts` — the `error` a failed run's `run.ended` carries.
- `backend/src/project/agent-status-stream.controller.ts` — the `budget` event on the agent-status stream.
- `frontend/src/api/agent-status.ts` — the per-Project store of crossed Budgets and the minute clock that drops a reset one.
- `frontend/src/lib/budget-sign.ts` — which Budget the row and the banner show, the row's label and tooltip, and the banner's copy.
- `frontend/src/components/project/out-of-budget-banner.tsx` — the banner, its raise action and the amber dismissal.
- `frontend/src/components/budget-notification-fields.tsx` — the three notification rows Project settings and the Defaults page share.

## Related

- [LLM Gateway](../gateways/llm-gateway.md) — where the four Budgets live and how Bifrost enforces them.
- [Agent Status](../agent-system/agent-status.md) — the stream the `budget` event rides and the `run.ended` that schedules a check.
- [Test Project](../agent-system/test-project.md) — the Reset that clears spend and the emails already sent, and checks at once.
- [Outgoing email](../operations/outgoing-email.md) — the `Mailer` the budget emails go through, and reading them in Mailpit.
- [Defaults](../organization/defaults.md) — the caps a new Budget starts from, and the platform notification defaults.
