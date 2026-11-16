---
status: proposed
---

# Budget crossings are found by reading Bifrost after activity and in an hourly pass, and each email is a unique notification row

The Out of budget sign needs to know, for each Budget a Project spends against, whether it is Nearly out of budget or used up and when it resets. The author's email needs to know when that changed. Bifrost enforces every Budget but pushes nothing: alerting is enterprise-only, and a refused call only tells whoever made it.

**The backend reads the Budgets themselves from Bifrost, at the moments spend can have moved, and stores what it read. Each email is a row inserted with a unique key, only the insert that succeeds enqueues a send, and the send claims the row before it calls Mailgun.** Concretely:

- **One check, four Budgets.** A check reads a Project's Organization, Project, chat-key and App-key Budgets and stores each one's spend, cap, period start and reset time.
  - Nearly out of budget means spend at or past the Project's Warning threshold, applied to the Organization's Budget too, since the Organization has none of its own.
  - Out of budget means spend at or past the cap, which is Bifrost's own rule. A Budget with no cap is never crossed.
- **A check runs 15 seconds after a chat run ends.** The observer plugin reports `run.ended` whether the run succeeded, failed or was interrupted. The delay lets Bifrost write the run's spend first, since it writes team and customer spend to its database every 10 seconds. The delayed check is one job per Project, so a burst of run ends is one check.
- **A run refused for its Budget is checked at once.** When a run fails, the observer copies opencode's error type and status onto its `run.ended` as an `error` field; it stays observe-only and the backend decides what the error means. A `run.ended` whose `error` is `provider.quota` with status 402 runs the Project's check immediately, reading the key's spend from Bifrost's memory, the one Budget Bifrost serves live, so the sign appears with the chat's error. The 15-second check still runs as the backstop, and it alone covers pods on an image whose observer posts no `error`.
- **A check runs right after our own changes:** a Project or key Budget edit and a Test Project Reset check that Project, an Organization Budget edit checks every Project of that Organization, a Project's Warning threshold or email setting change checks that Project, a platform notification default change checks every Budget (it changes the setting of every Project that follows the platform), and a dictation call refused with a 402 checks its Project.
- **An hourly pass covers the App.** An App's own server spends through the App key with no code of ours in the path. Each hour, Bifrost's request log names the keys that made requests since the last pass, with a few minutes of overlap. The pass checks only the Projects behind those keys.
  - Refused requests are in that log too, because logging runs before Bifrost's budget check.
  - The pass also catches up on any `run.ended` that never arrived.
- **A full check of every Budget** runs once after the first deploy, and whenever the request log cannot be read. A Budget seen for the first time is recorded without emailing about a crossing it already has, so the first deploy sends nothing for old crossings.
- **Clearing needs no read.** The reset time is computed from the Budget's period start and length, and every reader treats a Budget as fine once that time has passed. A raised cap or a Reset clears the sign through the check that follows our own change.
- **Level changes are pushed** to the sidebar and chat over the existing agent-status stream.
- **The notification row is both the edge and the guard.** It is keyed by Project, Budget, kind, period start and cap, so a repeat check inserts nothing, and a new period or a raised cap re-arms the email by itself.
  - A row is born `skipped`, never sending, when the email is off for the Project, when the Budget is seen for the first time, when mail is not configured, and for the warning when the same check also finds the Budget used up. Turning an email on or configuring mail later never sends an old crossing.
  - A Test Project Reset deletes the Project's rows.
  - The Organization's Budget and pool slots, which have no author, get no rows.
- **Emails are sent from the `budget-emails` queue, never inside a request.** One job per row, five attempts with exponential backoff.
  - **Claim first.** The worker moves the row from `pending` to `sending` in one conditional update. A job that claims nothing stops without sending, so a retried or repeated job never emails twice.
  - **Mailgun's answer settles the row.** Accepted becomes `sent` with Mailgun's id. A rejection where the request never landed (rate limited, connection refused, name not resolved) goes back to `pending` and the job is retried. Any other rejection becomes `failed`. A server error, or a timeout after the request went out, becomes `unknown` and is never retried, since the email may have been delivered. When the fifth attempt is still a retryable rejection, the row becomes `failed`, so no row stays `pending` with no job behind it.
  - Every send carries the row's id as a Mailgun variable, so an `unknown` row can be found in Mailgun's event log.
- **When Bifrost cannot be read, nothing changes.** The check writes nothing, the stored levels stay, nothing is emailed, and the next check or pass catches up.

## Considered options

- **Treat the chat's 402 as the source of truth.** Rejected. A 402 is seen only on chat traffic, never on the App key. No request crosses the Warning threshold with an error. It does not say when the Budget resets. Which level a 402 names is random when several are used up. The 402 is kept only as a reason to read Bifrost sooner; the read decides.
- **Trigger only on errors.** Rejected for the same reasons. It would also never send a warning, and an App could run out with nobody told.
- **Read every Budget on a fixed timer.** Rejected because most reads would be of Projects nobody used. Reading on activity reacts within seconds where a person is watching, and the request log keeps the hourly pass proportional to traffic, not to the number of Projects.
- **A Bifrost plugin or proxy in front of Bifrost.** Rejected because a Bifrost plugin needs our own dynamically linked Bifrost build. A proxy would put new code in every model call. Like the 402, neither sees the warning or the reset time.
- **Bifrost's OpenTelemetry export.** Rejected because it sends one trace for every model call, and still carries no warning or reset time.
- **A 15-minute pass.** Rejected because the pass only decides how late the email is when an App runs out while nobody chats in that Project. An hour is acceptable there and matches the backend's other repeating jobs.
- **Retry a send whose outcome is unknown.** Rejected because a server error or a timeout can follow a delivered email, so a retry can email the author twice. The row is left `unknown` and findable in Mailgun instead.
