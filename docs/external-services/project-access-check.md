---
kind: explanation
terms: [Allowed users, User picker, canAccessProject, Project access check]
adrs: [0111]
---

# Project access check

> Who may use an External Service connected to a Project, and what happens when someone opens a Project they may not use?

## How it works

### Who may use a service

- Each [External Service](../../GLOSSARY.md), Custom or Built-in, has [Allowed users](../../GLOSSARY.md) per Organization: all users or chosen ones, kept by the platform in `external_service_allowed_users`, where no row means all users. Service managers edit it on the service page's Overview in the "Who can use this service" card, which a platform operator without the Organization's permission sees read-only ([Permissions](../organization/permissions.md)).
- A person is allowed only while they belong to the Organization, so an id of someone who left matches nothing, even under all users, and the card shows it as "No longer in this Organization" until removed.
- A [User picker](../../GLOSSARY.md) is a Service form field whose value is all users or chosen ones ([Service manifest](service-manifest.md)); saving a Service configuration refuses an id that isn't in the Organization `400 invalid-configuration`, keeps an id already stored for someone who later left, and the picker searches the Organization's users through `external-services/users` ([Configuration](configuration.md)).
- A service may define [canAccessProject](../../GLOSSARY.md), which the platform asks at `POST /.well-known/opsiforce/access` with a `platform` [Caller identity](../../GLOSSARY.md) naming the user and the ProjectEnvironment, giving it the stored Project configuration; it answers allowed, or not allowed with a message and optionally the setting it refuses, from the user and the two configurations alone: it has no `ctx.state`, so a remembered answer stays true until one of them changes ([Gate](gate.md)).
- A service with no canAccessProject and one built before SDK 2.3 (which answers 404; a 404 from a service built on 2.3 or later is "couldn't check") answer only with their Allowed users. A Built-in External Service answers only with its Allowed users at the door, and its canAccessProject, when it defines one (Incoming email does), is asked only for writes ([ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)).

### Opening a Project

- An [Owner-only Project](../../GLOSSARY.md) is decided first and from `projects.owner_only_user_id` alone: it lets in its owner, who then goes through the service questions below, and refuses everyone else, Organization admins included, `403 project-access-blocked` with the one reason `owner-only`, asking no service ([Owner-only Project](owner-only-project.md)).
- The [Project access check](../../GLOSSARY.md) collects every service with a Project configuration in any of the Project's environments, leaving out a disabled Custom service and one never published; a Project with none passes.
- Allowed users is asked first, for each service; a service that refuses there is not asked further. canAccessProject is then asked once per connected environment, all in parallel, each within 5 s; anything but an allowed answer blocks the whole Project, Organization admins included ([ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)).
- A refusal is `403 project-access-blocked` with one reason per service: "You don't have access to <service>." from Allowed users, "<service>: <message>" from canAccessProject, or "We couldn't check your access to <service>." when a service timed out, failed, answered anything else or has no running pod.
- Each backend instance remembers up to 10,000 answers, keyed by the user, the service, the ProjectEnvironment, when its Project configuration and the Service configuration were last saved, and the version deployed in the service's [Default environment (External Service)](../../GLOSSARY.md); a "couldn't check" answer is never kept, so Try again asks again; requests asking the same question at the same time share one call to the service. The service reads its Service configuration afresh for every access question, skipping the SDK's five-second copy, so an answer is never kept under a newer save than the one it judged.
- The check guards every way in to a Project's content or agent: opening and reading it, its files, export, Publish, usage, transcription, Project skills, custom domains, environment restart, disable and enable, the agent surface's ensure for a person and for a pod's `gw-` key acting as the Project's creator ([Request Flows](../runtime/request-flows.md)), and the Public API, which refuses `permission-denied` with the reasons in `detail` ([API Token](../public-api/api-token.md)).
- A blocked Project's page shows "You don't have access to this Project" and "It uses something you don't have access to. Ask an Organization admin to give you access." with one line per reason, or "We couldn't open this Project" and "Try again in a moment." when every reason is a service that couldn't answer, with Try again whenever one couldn't, before the chat embed mounts or any content loads. A refusal also marks the sidebar row blocked at once.
- The sidebar list and the agent status stream mark a Project `blocked` from Allowed users and from remembered refusals only, never asking a service: the row is greyed with a lock and "You don't have access to this Project", and a refusal not yet remembered shows only when the Project is opened.
- Deleting a Project runs the check too, except that an owner-only refusal doesn't stop it.

### Writing a configuration

- Saving a Project configuration, a Publish carrying one, an Agent's Service settings, and creating, duplicating or importing a Project from those settings ask the same two questions for the person writing, about the values written, and store nothing on a refusal ([Project configuration](project-configuration.md), [Publish](../projects/publish.md)). A Publish asks before it is queued and again for the publisher when it copies each configuration, on the Development values it copies, held so no save can change them in between; a refusal then leaves that service out of the target and shows in the Publish report as `not-allowed`. A refusal from a service whose answer holds a secret of its Service configuration counts as a failure, so the secret reaches neither the Call log nor the person.
- Importing an Agent asks them about each service's Service settings in the bundle for the importing user, naming no ProjectEnvironment, as the Agent page does; a refused or unanswerable service's settings are dropped with an import note and the rest of the import goes on.

## Edge cases

- When the Project is a service's own [Builder chat](../../GLOSSARY.md) or its Test Project, nothing is asked.
- When a service manager can't open a Project that isn't Owner-only, Disconnect on the service page's Connected Projects still removes the service from it, and moving the Project between Workspaces still works.
- When a person loses access while a chat is open, the stream keeps running until it reconnects; new agent requests are refused once the proxy's cached ensure decision expires.
- When someone knows a blocked Project's Code or DB address, those surfaces don't run the check, as they don't run Project visibility ([Request Flows](../runtime/request-flows.md)).
- When someone has never signed in, the users search doesn't find them, though all users still includes them once they do.
- When a Schedule, Event or App of a Project calls a service after its creator lost access, the call goes through: runtime calls are decided by the service's [Service policy](../../GLOSSARY.md), and Disconnect stops them.

## Code

- `backend/src/external-services/access/` — Allowed users, the access question to a service, the Project access check, its remembered answers and the write check.
- `external_service_allowed_users` in `backend/db/schema.ts` — Allowed users per Organization and service.
- `backend/src/project/project-access.ts` — the check every Project entry point and the proxy ensure call.
- `frontend/src/components/external-service/allowed-users-card.tsx` — the "Who can use this service" card.
- `frontend/src/components/external-service-form/user-picker.tsx` — the User picker for Service forms and the card.
- `frontend/src/components/project/project-states.tsx` — the blocked Project panel.

## Related

- [Configuration](configuration.md) — the saves, Publish carries and Agent settings the write check guards.
- [Service manifest](service-manifest.md) — the `users` field and the SDK's `canAccessProject`.
- [Gate](gate.md) — the platform's calls that carry the user.
- [Workspaces](../organization/workspaces.md) — who sees a Project, before this check decides who opens it.
- [Request Flows](../runtime/request-flows.md) — the ensure gate the agent surface runs.
- [Permissions](../organization/permissions.md) — who edits Allowed users.
