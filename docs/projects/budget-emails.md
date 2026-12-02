---
kind: explanation
---

# Budget emails

> Who is emailed when a [Project](../../GLOSSARY.md)'s Budget runs out or reaches its Warning threshold, and how is each crossing emailed only once?

## How it works

### Who gets which email

- Only the Project's author is emailed, the user in `projects.created_by`; for a Project an agent created, that is the human who asked for it ([ADR-0062](../adr/0062-a-pod-calls-the-platform-api-as-the-human-who-created-its-project-bounded-to-what-it-created-or-names.md)). The [Organization](../../GLOSSARY.md)'s Budget never emails, and a pool slot, which has no author, is never emailed about.
- When the Project's own, chat or App [Budget](../../GLOSSARY.md) runs out, the author gets one email with the subject `"<Project>" is out of budget`. It names the Budget ("The Project’s budget", "The chat budget" or "The App budget"), gives its spend of its cap, says what stops working and that it "resets on <date> (UTC) or someone raises it", and has an "Open Project Settings" button to `<OPSIFORCE_PUBLIC_URL>/projects/<id>?settings=budgets&tenant=<Organization name>`, which opens it in the Project's Organization whichever one the author has selected.
- Its footer says the author gets it for creating the Project in that Organization, that someone who manages the Project's budget can change or turn off these emails in Project settings, and that replies aren't read. Amounts and dates come from the stored `budget_states` row.
- When the Project's warning email is on and one of those Budgets reaches the [Warning threshold](../../GLOSSARY.md), the author gets one email with the subject `"<Project>" is nearly out of budget`. It says how much of which Budget the Project has used, as in "Observed has used 85% of its chat budget ($34.00 of $40.00).", when it resets, and what stops when it runs out, with the same button and footer.
- Each email has a hand-written plain-text part, the header `Auto-Submitted: auto-generated`, tracking off and no BCC.

### Once per crossing

- At most one email goes out per Budget, kind, period and cap. Each Project, chat and App row in `budget_states` has `warning_crossed_at` and `out_crossed_at`; a [Budget check](budget-checks.md) that sees a crossing sets the matching column only where it is still empty, in one conditional update, and only the check whose update succeeds queues an email ([ADR-0110](../adr/0110-budget-crossings-are-found-by-reading-bifrost-after-activity-and-in-an-hourly-pass-and-each-email-is-claimed-once-on-the-stored-budget.md)).
- Storing a reading with a new period start or a new cap empties both columns in the same write, so the Budget's next period, or a raised cap that runs out again, emails again.
- A crossing is claimed but not emailed when the Project's matching email is off ([Budget notification settings](budget-notification-settings.md)), when the check on start is the first to see that Budget at all, so a first deploy emails nothing about crossings that already exist (a new Project's first check after a chat run, or the hourly pass, does email), when the `Mailer` is disabled ([Outgoing email](../operations/outgoing-email.md)), and for the warning when the same check finds the Budget used up, so spend that jumps past the threshold and the cap at once sends only the out-of-budget email. Turning an email on or configuring mail later never sends an old crossing.
- A [Reset (Test Project)](../agent-system/test-project.md) empties the Project's two columns before its check, so the next test run's crossings email again.

### Sending

- The send runs on the `budget-emails` queue, never inside a request: the job carries the Project, the Budget and the kind; five attempts, exponential backoff from one minute.
- The worker reads the author's address, the stored amounts and the reset date when it sends. A failure to read them throws, and the job is retried.
- A job whose claim was emptied since it was queued, by a raised cap, a Reset or a new period, is dropped without sending, so a retry never emails about a crossing that no longer holds.
- A 429, a refused connection or a DNS failure is retried until the fifth attempt. Any other 4xx is logged and dropped. A 5xx or a timeout is logged and never retried, since the email may have arrived.
- A job that runs twice, as after a worker crash mid-send, can email twice.

## Edge cases

- A budget email whose author has no email address, or whose Budget has no stored row, is logged and not sent.
- When the `budget-emails` queue can't take a send, the backend logs a warning and empties the column it claimed, so the next check claims the crossing and queues it again.

## Code

- `backend/src/budgets/` — the crossing claims on `budget_states`, the `budget-emails` worker and the emails' subject, text and HTML.
- `backend/src/mail/` — the `Mailer` and the shared card layout the emails are built from.

## Related

- [Budget checks](budget-checks.md) — the checks that claim crossings.
- [Budget notification settings](budget-notification-settings.md) — the switches that decide which crossings are emailed.
- [Outgoing email](../operations/outgoing-email.md) — the `Mailer` the budget emails go through, and reading them in Mailpit.
- [Test Project](../agent-system/test-project.md) — the Reset that re-arms the emails.
