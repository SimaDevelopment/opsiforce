---
kind: explanation
---

# Budget emails

> Who is emailed when a [Project](../../GLOSSARY.md)'s Budget runs out or reaches its Warning threshold, and how does each email go out at most once?

## How it works

### Who gets which email

- Only the Project's author is emailed, the user in `projects.created_by`; for a Project an agent created, that is the human who asked for it ([ADR-0062](../adr/0062-a-pod-calls-the-platform-api-as-the-human-who-created-its-project-bounded-to-what-it-created-or-names.md)). The [Organization](../../GLOSSARY.md)'s Budget never emails, and a pool slot, which has no author, is never emailed about.
- When the Project's own, chat or App [Budget](../../GLOSSARY.md) runs out, the author gets one email with the subject `"<Project>" is out of budget`. It names the Budget ("The Project’s budget", "The chat budget" or "The App budget"), gives its spend of its cap, says what stops working and that it "resets on <date> (UTC) or someone raises it", and has an "Open Project Settings" button to `<OPSIFORCE_PUBLIC_URL>/projects/<id>?settings=budgets`.
- Its footer says the author gets it for creating the Project in that Organization, that someone who manages the Project's budget can change or turn off these emails in Project settings, and that replies aren't read. Amounts and dates come from the stored `budget_states` row.
- When the Project's warning email is on and one of those Budgets reaches the [Warning threshold](../../GLOSSARY.md), the author gets one email with the subject `"<Project>" is nearly out of budget`. It says how much of which Budget the Project has used, as in "Observed has used 85% of its chat budget ($34.00 of $40.00).", when it resets, and what stops when it runs out, with the same button and footer.
- Each email has a hand-written plain-text part, the header `Auto-Submitted: auto-generated`, the Mailgun variable `v:notification-id=<row id>`, tracking off and no BCC.

### One row per email

- At most one email goes out per Budget, kind, period and cap. Each [Budget check](budget-checks.md) inserts a `budget_notifications` row for every crossing it sees, unique on Project, Budget, kind, period start and cap, so a repeat check inserts nothing, and only the insert that succeeds queues a send ([ADR-0110](../adr/0110-budget-crossings-are-found-by-reading-bifrost-after-activity-and-in-an-hourly-pass-and-each-email-is-a-unique-notification-row.md)).
- The Budget's next period, or a raised cap that runs out again, is a new key and emails again.
- A row is born `skipped`, with its `skip_reason`, and is never sent: `email_off` when the Project's matching email is off ([Budget notification settings](budget-notification-settings.md)), `first_sight` when the check is the first to see that Budget at all, so the first deploy emails nothing about crossings that already exist, `mail_not_configured` when the `Mailer` is disabled ([Outgoing email](../operations/outgoing-email.md)), and `jumped_past_both` for the warning when the same check finds the Budget used up, so spend that jumps past the threshold and the cap at once sends only the out-of-budget email. Turning an email on or configuring mail later never sends an old crossing.
- A [Reset (Test Project)](../agent-system/test-project.md) deletes the Project's `budget_notifications` rows before its check, so the next test run's crossings email again.

### Sending

- The send runs on the `budget-emails` queue, never inside a request: job id `budget-email-<row id>`, five attempts, exponential backoff from one minute.
- The worker reads the row while it is `pending` and builds the email, then claims it by moving it from `pending` to `sending` in one conditional update; a job that claims nothing sends nothing. An error before the claim leaves the row `pending` for the job's next attempt.
- Mailgun's answer settles the row: accepted becomes `sent` with Mailgun's id and `sent_at`; a 429, a refused connection or a DNS failure goes back to `pending` and the job is retried, and becomes `failed` when the fifth attempt is still refused that way. Any other 4xx becomes `failed`, and a 5xx or a timeout becomes `unknown` and is never retried.
- Each hourly pass queues every `pending` row again under its job id, which adds nothing for a row whose job is still waiting, so no row stays `pending` with no job behind it for more than an hour.

## Edge cases

- A budget email whose author has no email address, or whose Budget has no stored row, becomes `failed` without a send.
- When the `budget-emails` queue can't take a send, the backend logs a warning and the row stays `pending` until the next hourly pass queues it.

## Code

- `backend/src/budgets/` — the `budget_notifications` rows a check inserts, the `budget-emails` worker and the emails' subject, text and HTML.
- `backend/src/mail/` — the `Mailer` and the shared card layout the emails are built from.

## Related

- [Budget checks](budget-checks.md) — the checks that insert the rows, and the hourly pass that requeues them.
- [Budget notification settings](budget-notification-settings.md) — the switches that decide which crossings are emailed.
- [Outgoing email](../operations/outgoing-email.md) — the `Mailer` the budget emails go through, and reading them in Mailpit.
- [Test Project](../agent-system/test-project.md) — the Reset that forgets which emails went out.
