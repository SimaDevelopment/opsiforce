---
kind: explanation
terms: [Owner-only Project]
adrs: [0120]
---

# Owner-only Project

> When does a Project open only for its creator, what does that refuse to everyone else, and how is it made available again?

## How it works

### Becoming Owner-only

- A Personal service's Project configuration is saved (`PUT` or Rotate) only by the Project's creator, refusing anyone else `403 personal-service-creator-only` ("Only <creator>, who created this Project, can connect personal services here. Duplicate it to use your own account."), and only once the creator's own User configuration for that service and lane is complete, else `409 user-configuration-required` ("Connect your <service> account first", with `accountsLink` `/accounts?service=<serviceId>`, or the builder chat's `/store/external-services/<id>/builder?configure=development` for Development's lane, which the dialog's message links to); a Builder chat or Test Project skips the creator rule. The first such save makes the Project an [Owner-only Project](../../GLOSSARY.md) to its creator in the same transaction, which locks the Project row before anything else, so concurrent first saves leave one owner ([ADR-0120](../adr/0120-a-project-connected-to-a-personal-external-service-opens-only-for-its-creator-until-they-make-it-available-again.md)). A Builder chat or Test Project is never made Owner-only. The service's view carries `personalConnect`: `creator-only` (the dialog shows the message in place of Connect), `account-required` (Connect disabled, the message linking to Your accounts), or `ready` with the warning the dialog confirms before the first save, "This Project will open only for you, in every environment. <n> people who can open it now will lose access, including its chats.", counting everyone the Project visibility predicate shows it to but its creator, `null` once it is Owner-only. Disconnecting, from either route, never clears the lock; only the owner's Make available does. The chat bar list marks a connected Personal service `reconnectRequired` while its Owner-only Project's owner's account is withheld, and shows "Reconnect required".
- An Agent manager sets a Personal service's Service settings (Agent) like any other service's. A new Project whose Agent's Profile holds them, created by any route (UI, Public API, pool claim, Duplicate or Import) for a person, is Owner-only to its creator before it is returned or started: the lock and that Project configuration are written in one transaction, even when the creator has no User configuration yet, the service's view then showing `personalConnect` `account-required` until they connect. The Agent's Test Project and a Builder chat are never locked; a Project with no creator starts without that Personal configuration ([ADR-0120](../adr/0120-a-project-connected-to-a-personal-external-service-opens-only-for-its-creator-until-they-make-it-available-again.md)). The new-Project menu marks such an Agent "Projects from this Agent open only for you" and, under it, offers "Connect your account" for each of those services the person hasn't connected, linking to Your accounts; creating stays possible.

### What it refuses

- An Owner-only Project (`projects.owner_only_user_id` holds its creator) is decided first by the [Project access check](project-access-check.md) and from that column alone: it lets in its owner, who then goes through its service questions, and refuses everyone else, Organization admins included, `403 project-access-blocked` with the one reason `{kind: "owner-only", ownerName, message: "Only <owner> can open this Project. It uses their personal accounts."}`, asking no service. Its App opens on the preview host for its owner alone and on no other App address, whatever its App Auth says ([Request Flows](../runtime/request-flows.md#the-ensure-gate)). Only its owner's Make available clears it ([ADR-0120](../adr/0120-a-project-connected-to-a-personal-external-service-opens-only-for-its-creator-until-they-make-it-available-again.md)).
- An Owner-only Project's page shows "Only <owner> can open this Project." and "It uses their personal accounts.", with no Try again.
- The sidebar list and the agent status stream mark it `{ownerOnly: <owner>}` for everyone but its owner straight from the stored column, greyed with a lock and "Only <owner> can open this".
- Whoever holds `can_delete_project` can delete an Owner-only Project they can't open. Moving it to another Workspace or folder is refused to everyone but its owner with the owner-only `403 project-access-blocked`.

### Making it available again

- Only the owner can make an Owner-only Project available again: the Project header shows them an "Only you can open this" badge whose menu offers "Make available to <Workspace> again" (`GET /api/external-services/projects/:projectId/make-available` answers `{state: "ready", label, warning}`, or `{state: "personal-service-connected", label, message}` with the item disabled and "Disconnect <services> in every environment first." beneath it). Confirming the warning "Everyone in <Workspace> will see this Project's chats, files and App data, including anything that came from your personal accounts." sends `POST` to the same path, which clears `owner_only_user_id` under a row lock on the Project and answers `204`; it refuses `409 personal-service-connected` while any Personal Project configuration exists in any of the Project's environments, `409 not-owner-only` for a Project that isn't one, and anyone but the owner, Organization admins included, with the owner-only `403 project-access-blocked`. A Project with no Workspace says "your Organization" in place of its name. It then publishes a Project event, so every teammate's status stream re-reads the Project's access at once, their row loses the lock and an open blocked page loads the Project.

## Code

- `backend/src/external-services/access/owner-only.ts` — the lock and who holds it.
- `backend/src/external-services/configuration/personal-connections.ts` — who may connect a Personal service, and the lock its first save takes.
- `backend/src/external-services/access/make-available.ts` — Make available.
- `frontend/src/components/project/owner-only-badge.tsx` — the owner's badge with Make available.

## Related

- [Project access check](project-access-check.md) — the door the lock is decided at first.
- [User configuration](user-configuration.md) — the owner's account every call of the Project uses.
- [Project configuration](project-configuration.md) — the connection that makes a Project Owner-only.
- [Request Flows](../runtime/request-flows.md) — the App ensure that opens the App for the owner alone.
- [Publish](../projects/publish.md) — Publish and Restore backup keep the lock.
