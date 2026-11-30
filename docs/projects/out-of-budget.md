---
kind: explanation
terms: [Out of budget, Nearly out of budget]
---

# Out of budget

> How do a [Project](../../GLOSSARY.md)'s sidebar row and banner show a Budget it spends against is used up or nearly, and when does that clear?

## How it works

### The four levels

- A Project spends against four [Budgets](../../GLOSSARY.md) at once: its [Organization](../../GLOSSARY.md)'s, its own, its chat side's (the `chat` key) and its App side's (the `backend` key), each a Bifrost customer, team or virtual key Budget ([LLM Gateway](../gateways/llm-gateway.md)).
- A Budget is [Out of budget](../../GLOSSARY.md) when its spend is at or past its cap, Bifrost's own rule, and [Nearly out of budget](../../GLOSSARY.md) when its spend is at or past the [Warning threshold](../../GLOSSARY.md) share of its cap; a Budget with no cap is never either.
- The backend knows each Budget's spend, cap and reset moment only from the [Budget checks](budget-checks.md) that read it back from Bifrost and store it.

### The sign

- When a check changes what a Project shows, the agent-status stream sends that Project a `budget` event listing every Budget it spends against that is Nearly out or Out, with its level, state, spend, cap, percent used (at most 100, though spend can run past the cap) and reset moment. Each stream also sends one per visible Project on connect, and an empty list means nothing is crossed.
- A check that changes the Organization's stored Budget sends the event to every Project of that Organization whose sign it changes, also those the check did not read.
- The sidebar row shows one label on its second line, before the environment badges and beside "Disabled", "Failed" and the cleanup countdown: "Out of budget" in red, or "Budget 86%" in amber, the percent used of the Budget it names; the line never wraps.
- The row shows the most severe of the Project's own, chat and App Budgets, Out of budget before Nearly out of budget and then in that order; the Organization's Budget never marks a row, since it would mark every row the same.
- Its tooltip names the Budget, its percent used and its reset date in UTC, as in "Out of budget: the chat Budget, 100% used. Resets Dec 2.", the Budget being "this Project’s Budget", "the chat Budget" or "the App’s Budget".

### The banner

- Every tab of a Project (Chat, Files, Code, DB, Preview) shows one strip under the Project header while a Budget it spends against is crossed, red for Out of budget and amber for Nearly out of budget, above the published-environment banner when both show. It is one line on a wide screen and wraps to about three on a phone.
- It shows the most severe of all four Budgets: Out of budget before Nearly out of budget, then the Organization's, the Project's own, the chat's and the App's, because a broader Budget's consequence covers the narrower one's.
- It names the Budget, says what stops working and what still works (a used-up chat budget says the App keeps working, and a used-up App budget that chat still works, only while the other one isn't used up too), and gives the reset date in UTC as "Mon D", the day the budget emails name, as in "The agent can’t answer until it resets on Dec 2." for a used-up chat budget; the amber form adds the amounts, as in "$43.10 of $50.00 used (86%)."
- Its raise action follows the Budget's level: "Raise the budget" opens [Project settings](../organization/settings.md) on the Budgets tab for holders of `can_manage_project_budget_settings`, and "Raise the Organization budget" opens Billing for holders of `can_manage_tenant_budget` ([Permissions](../organization/permissions.md)).
- Everyone else reads whom to ask: "Ask someone who manages this Project’s budget to raise it." or "Ask an Organization admin to raise it." in red, "Someone who manages this Project’s budget can raise it." or "An Organization admin can raise it." in amber.
- Red has no dismiss control. Amber can be dismissed for the browser tab's session, for that Budget, cap and period only, so the red banner still shows when it runs out and a raised cap warns again.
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
- When the Project is a Test Project shown beside its Builder chat, "Raise the budget" leaves the Builder for the Project's own page, where Project settings opens.

## Code

- `backend/src/budgets/` — the state rules, the stored states and which Projects a check's `budget` event goes to.
- `backend/src/project/agent-status-stream.controller.ts` — the `budget` event on the agent-status stream.
- `frontend/src/api/agent-status.ts` — the per-Project store of crossed Budgets and the minute clock that drops a reset one.
- `frontend/src/lib/budget-sign.ts` — which Budget the row and the banner show, the row's label and tooltip, and the banner's copy.
- `frontend/src/components/project/out-of-budget-banner.tsx` — the banner, its raise action and the amber dismissal.

## Related

- [Budget checks](budget-checks.md) — when the backend reads the Budgets back and how quickly a crossing is noticed.
- [Budget notification settings](budget-notification-settings.md) — the Warning threshold that turns the sign amber.
- [Budget emails](budget-emails.md) — the author's email when a Budget runs out or nears it.
- [LLM Gateway](../gateways/llm-gateway.md) — where the four Budgets live and how Bifrost enforces them.
- [Agent Status](../agent-system/agent-status.md) — the stream the `budget` event rides.
