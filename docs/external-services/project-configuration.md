---
kind: explanation
terms: [Project configuration]
adrs: [0089, 0095]
---

# Project configuration

> Where is a Project's configuration of an External Service edited, and what does a new Project start with?

## How it works

### A new Project's configurations

- A new Project configuration starts from the Project form's defaults. Every new Project, of any Agent, starts with one for each Available service whose manifest sets `"connectedByDefault": true` (Incoming email), written and announced like the Service settings (Agent) below, which overlay it; a Disconnect stays ([ADR-0095](../adr/0095-a-service-manifest-can-connect-every-new-project-to-the-service.md)). Such a service is silently left out of a Project whose creator is outside its [Allowed users](../../GLOSSARY.md) or whose canAccessProject refuses the creator or can't answer ([ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)). A new Skill & Agent Builder chat starts with a `public-api` one whose authoring, Create Projects and Open and restart Projects settings are on ([Public API built-in](public-api.md)).
- A new Project starts with a stored Project configuration for every Available service whose [Service settings (Agent)](../../GLOSSARY.md) its Agent's Profile holds — a Custom Agent's at the Project's behaviour environment, a Built-in Agent's from its Organization's Profile: on create (UI, Public API, Workspace) and for the Agent's [Test Project](../agent-system/test-project.md) it is written before the Agent's files are delivered and announced after, for a Project Duplicate or Import once the files are in place, its Service skills delivered before the hook runs. It holds the Project form's defaults overlaid with the settings' field values, picks included, with the settings' option labels as its `_labels` and a fresh id on every list item, ignoring any key the service no longer offers as a setting. Before a Project is created or claimed from the pool, duplicated or imported for a person, each of those settings is checked for them like a save with no ProjectEnvironment (Allowed users, then canAccessProject); any refusal refuses the whole create `403 agent-service-settings-not-allowed {agentName, serviceName, message}` and nothing is created ([ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)). A complete configuration runs `onProjectConfigurationSaved` as the platform, naming no person; a failure is the usual "Saved, but …" and the Project is still created. One a required target the settings leave unset leaves "Needs attention" and runs no hook until someone saves it with the targets picked ([ADR-0089](../adr/0089-an-agents-service-settings-seed-a-real-project-configuration-in-every-new-project.md)).
- A Personal service among them makes the new Project an [Owner-only Project](../../GLOSSARY.md) to its creator ([Owner-only Project](owner-only-project.md)).

### Where it is edited

- `/api/external-services/projects/<projectId>/environments/<projectEnvironmentId>/services` serves the chat bar under a Project's composer: every service Available to the Organization, each `enabled` (a configuration is stored here), `needs-configuration` (the Agent carries its [Service skill](service-skill.md), nothing is stored here) or `available` (neither), with its configuration state (`saved` and the `missing` fields), which the chat bar shows as **Connected** or **Needs attention**; one service's Project configuration (secrets masked, Service configuration items by label only, the `missing` fields); and `PUT …/<serviceId>/configuration`, whose first save enables the service here and delivers its Service skill to this ProjectEnvironment (the dialog's button reads Connect until then, Save after). Anyone who can open the Project reads; saving needs `can_configure_project_external_services`, and without it the dialog opens read-only, saying an Organization admin or anyone with that permission can change it. Each listed service also carries `allowed`, whether the reader is among its [Allowed users](../../GLOSSARY.md) (kept per Organization in `external_service_allowed_users`, no row = everyone, edited on the service page's Overview): a service they aren't allowed is greyed out with "You don't have access to <service>" and no Connect, and their `PUT`, Rotate and the Project form's options, info and buttons calls are refused `403 not-allowed-to-use-service`, before the service is asked anything. A `PUT` or Rotate by someone allowed normalises the values (list ids, defaults, kept secrets, the rotated value) and, inside the same transaction with the stored configuration held, asks the service's canAccessProject about exactly those values for the saver; a refusal, or no answer, is `403 configuration-not-allowed {setting, message}`, stores nothing and runs no hook, and the dialog shows the message under the named setting. Disconnect doesn't ask ([ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)).
- The dialog shows the service's Project form and its Calls. `/projects/<projectId>?configure=<slug>&field=<key>` (optionally `&environment=<projectEnvironmentId>`, default the Project's Development environment) opens it on that field, scrolled into view and highlighted, opening a collapsed section that holds it; an unknown slug says no such service is available to the Project. A refusal's settings link is this address.
- Disconnect (`DELETE …/<serviceId>/configuration` under the chat bar's prefix, for `can_configure_project_external_services` or `can_manage_tenant_external_services`; the service page's Connected Projects list offers the same as `DELETE /api/external-services/services/<id>/consumers/<projectEnvironmentId>` for `can_manage_tenant_external_services`) deletes one ProjectEnvironment's Project configuration, queues a skill delivery so its Service skill leaves that environment unless its Agent carries it, then sends `onProjectConfigurationSaved` with `current: null` (best effort, failures logged, none while the service is disabled). The service drops its kept copy on that hook and fetches "none", so the next call is refused as not connected; a request already running keeps the configuration it read. Reconnecting is filling the form again.

## Edge cases

- A Publish (App) carries a Project configuration only for a service chosen in its form, chosen in advance only where the target has none; it then overwrites the target's values and never copies a unique generated value ([Publish](../projects/publish.md)).
- When a Project or a ProjectEnvironment is deleted, each of its Project configurations first runs `onProjectConfigurationSaved` with `current: null` on the version that environment reaches (best effort, 10 s plus 5 s of grace, skipped while the service is disabled), then goes.

## Code

- `backend/src/external-services/configuration/project-configuration.store.ts` — the stored Project configurations.
- `backend/src/external-services/http/project-services.controller.ts` — the chat bar's routes and Disconnect.
- `backend/src/external-services/test-lane/configurations-at-create.ts` — the configurations a new Project starts with: the service under test, an Agent's Service settings (Agent) and every service that connects new Projects.
- `frontend/src/components/project/external-services/` — the chat bar button and the Project configuration dialog.

## Related

- [Configuration](configuration.md) — storage, sealing, saves and hooks every level shares.
- [Owner-only Project](owner-only-project.md) — connecting a Personal service, and the lock it brings.
- [Service skill](service-skill.md) — the skill a configuration delivers, and the Agents that carry it.
- [Publish](../projects/publish.md) — carrying Development's Project configurations to a published environment.
- [Project access check](project-access-check.md) — the questions a save asks for the saver.
