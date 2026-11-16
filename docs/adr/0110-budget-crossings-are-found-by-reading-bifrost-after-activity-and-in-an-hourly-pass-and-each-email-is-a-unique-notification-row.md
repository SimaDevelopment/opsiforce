---
status: proposed
---

# Budget crossings are found by reading Bifrost after activity and in an hourly pass, and each email is a unique notification row

The Out of budget sign needs to know, for each Budget a Project spends against, whether it is past its warning threshold or used up and when it resets. The author's email needs to know when that changed. Bifrost enforces every Budget but pushes nothing: alerting is enterprise-only, and a refused call only tells whoever made it.

**The backend reads the Budgets themselves from Bifrost, at the moments spend can have moved, and stores what it read. Each email is a row inserted with a unique key, and only the insert that succeeds sends.** Concretely:

- **One check, four Budgets.** A check reads a Project's Organization, Project, chat-key and App-key Budgets and stores each one's spend, cap, period start and reset time.
  - Warning means spend at or past the Project's threshold, applied to the Organization's Budget too, since the Organization has none of its own.
  - Out of budget means spend at or past the cap, which is Bifrost's own rule.
- **A check runs about 15 seconds after a chat run ends.** The observer plugin already reports `run.ended`, whether the run succeeded, was refused with a 402 or was interrupted. The delay lets Bifrost write the run's spend first, since it writes spend every 10 seconds. Nothing is added to the agent image.
- **A check runs right after our own changes:** a budget edit, a Test Project Reset, a threshold or email setting change, or a dictation call refused with a 402.
- **An hourly pass covers the App.** An App's own server spends through the App key with no code of ours in the path. Each hour, Bifrost's request log names the keys that made requests since the last pass, with a few minutes of overlap. The pass checks only the Projects behind those keys.
  - Refused requests are in that log too, because logging runs before Bifrost's budget check.
  - The pass also catches up on any `run.ended` that never arrived.
- **A full check of every Budget** runs once after the first deploy, and whenever the request log cannot be read. On the first deploy it records crossings that already exist without emailing about them.
- **Clearing needs no read.** The reset time is computed from the Budget's period start and length, and every reader treats a Budget as fine once that time has passed. A raised cap or a Reset clears the sign through the check that follows our own change.
- **Level changes are pushed** to the sidebar and chat over the existing agent-status stream.
- **The notification row is both the edge and the guard.** It is keyed by Project, Budget, kind, period start and cap, so a new period or a raised cap re-arms the email by itself.
  - With the email off, the row is still inserted as `skipped`, so turning the email on later sends nothing for an old crossing.
  - When spend jumps past both thresholds at once, the warning row is `skipped` and only the out-of-budget email goes out.
  - A Test Project Reset deletes the Project's rows.
  - Pool slots have no author and get no rows.
- **When Bifrost cannot be read, nothing changes.** The stored levels stay, nothing is emailed from them, and the next check or pass catches up.

## Considered options

- **Catch the 402 in an opencode plugin or in the observer.** Rejected as the source of truth. It sees only chat traffic, never the App key. It cannot see the warning threshold, which no request crosses with an error. It does not say when the Budget resets. Which level a 402 names is random when several are used up. Ending a chat run is used as the moment to read instead.
- **Trigger only on errors.** Rejected for the same reasons. It would also never send a warning, and an App could run out with nobody told.
- **Read every Budget on a fixed timer.** Rejected because most reads would be of Projects nobody used. Reading on activity reacts within seconds where a person is watching, and the request log keeps the hourly pass proportional to traffic, not to the number of Projects.
- **A Bifrost plugin or proxy in front of Bifrost.** Rejected because a Bifrost plugin needs our own dynamically linked Bifrost build. A proxy would put new code in every model call. Like the 402, neither sees the warning or the reset time.
- **Bifrost's OpenTelemetry export.** Rejected because it sends one trace for every model call, and still carries no warning or reset time.
- **A 15-minute pass.** Rejected because the pass only decides how late the email is when an App runs out while nobody chats in that Project. An hour is acceptable there and matches the backend's other repeating jobs.
