---
kind: explanation
terms: [Platform-scope permission, Restriction]
adrs: [0027, 0096, 0123]
---

# Permissions

> How do permissions and Restrictions flow from the identity provider to the UI and the backend, and what does the backend enforce?

## How it works

### The flow

- Opsiforce reads two kinds of flat role strings issued through Keycloak: permissions (`can_*`), which grant, and [Restrictions](../../GLOSSARY.md), which narrow. A group bundles realm roles such as `role:opsiforce_can_publish_project`, oauth2-proxy forwards them in `x-forwarded-groups`, and the backend's permissions endpoint keeps the `role:opsiforce_*` entries, strips the prefix and returns the permissions among them, the list the frontend gates on.
- Permissions come in two bundles, one per scope: `opsiforce_admin` grants every Organization permission and `opsiforce_platform_admin` grants every Platform-scope one; neither includes the other, so an operator who needs both holds both. Only `can_manage_users`, `can_use_public_api` and the Platform-scope permissions also have Keycloak groups of their own, because User Management assigns groups, never single roles.
- Opsiforce's list of strings is `PERMISSIONS` in the backend's `permission.constants.ts` ([ADR-0096](../adr/0096-the-frontend-and-the-static-identity-derive-their-permissions-from-the-backends-list.md)). Backend guards and frontend gates both name a permission by its `can_*` string, typed by the list's `Permission` type, and Tilt gives the static identity its permissions from it. The guards and `hasPermission` accept only names on the list, so an unknown or misspelled string fails to compile.
- Keycloak's realm roles and bundles are written by hand in the configurator, from the same list.
- The Restrictions are `RESTRICTIONS`, beside `PERMISSIONS` in the same file and never inside it, so every path that grants every permission (the static identity, the Azure admin group, an API Token's set) leaves them out ([ADR-0123](../adr/0123-a-restriction-is-a-role-defined-apart-from-permissions-assigned-the-same-way-so-that-grant-everything-never-includes-it.md)). The only one, `restrict_public_to_own_projects`, is the realm role `opsiforce_restrict_public_to_own_projects` in no bundle and no group of its own, mapped to a user or a group in the Keycloak Admin Console or Admin API, since User Management assigns groups, never single roles; the backend reads it with `hasRestriction` from the groups forwarded with each request, or from the creator's stored groups for an Agent Caller, and the frontend never sees it ([Workspaces](workspaces.md)).
- A standalone install without Keycloak maps its identity provider's groups through `SSO_GROUP_MAP`, a JSON object from group name to `{permissions, tenants}`; a group granting Model providers lists `can_manage_tenant_model_providers` there like any other string, and a group carrying a Restriction lists it in the same `permissions` array. The Azure deployment's workflow builds its map from the backend's list: `opsiforce_admin` holds every permission in it, and `opsiforce_user` holds only the Organization.
- In static auth mode nginx injects a fixed identity into the same header, and everything downstream is identical ([Local orchestration](../operations/local-orchestration.md)). The identity carries every permission except `can_manage_users`, because no identity provider or User Management runs in static mode, and no Restriction.

```
Keycloak realm roles
   │  (group bundles roles like role:opsiforce_can_publish_project)
   ▼
oauth2-proxy  ──  x-forwarded-groups  ──▶  Backend  ──▶  GET /api/permissions → ["can_publish_project", …]
                                              │                    ▼
                                    @RequirePermission guard   frontend hasPermission()
```

### Gating and enforcement

- The permissions endpoint powers UI gating only; enforcement is a route protected by `@RequirePermission`, at class or method level, checked by the global permission guard against the groups header.
- A route with no `@RequirePermission` is open to any authenticated member, so gating a feature means gating its endpoint too.
- `can_manage_project_budget_settings` gates the two Project [Budget](../../GLOSSARY.md) writes, `PUT /usage/projects/:id/budgets` (the chat and App keys) and `PUT /usage/projects/:id/budget` (the Project's own), the Project's budget notification settings, `PUT /usage/projects/:id/budget-notifications`, and the Project's own Web search [Allowance](../../GLOSSARY.md), `PUT|DELETE /meters/projects/:id/websearch/allowance`; `can_manage_tenant_budget` gates the Organization's, `PUT /usage/tenant/budget`. The backend checks all three, the same permissions the Project settings Budgets tab and the Billing page gate on. Reading a Budget stays open: a Project's, its notification settings and its Web search use and Allowance, to any member who can see the Project, the Organization's to any member. `can_manage_tenant_budget` also gates reading the Organization's [Web search](../../GLOSSARY.md) use on the Billing page, `GET /meters/organization/:meter`, whose Project rows list only the Projects the member can see, and the detail of such a Project at `GET /meters/organization/:meter/projects/:projectId`; changing the Organization's Allowances there stays with `can_manage_platform_defaults`.
- Feature pages own their own permission semantics, such as how `can_manage_workspaces` widens visibility only on the management surface ([Workspaces](workspaces.md)).
- `can_manage_tenant_model_providers` gates Settings, Model providers and every route behind it: seeing the Organization's [Model providers](../../GLOSSARY.md), switching and weighting them; the one read it does not gate is the list of reachable models, which every member gets for the model pickers, like a Project's own list, which every member who can see the Project gets. It is granted through the `opsiforce_admin` bundle ([Model provider](model-provider.md)).
- `can_manage_project_model_providers` gates the Project settings Model providers tab and its save, `PUT /projects/:id/model-providers/:side`, which switches a [Model provider](../../GLOSSARY.md) off or on for that Project's Agent or App; reading the switches stays open to any member who can see the Project. It is separate from `can_manage_tenant_model_providers` like every other Project settings permission, and granted through the `opsiforce_admin` bundle ([Model provider](model-provider.md), [ADR-0122](../adr/0122-a-project-stores-its-model-provider-switches-as-exceptions-to-its-organization-and-whether-new-ones-start-on-decides-which.md)).
- `can_manage_tenant_sign_in_providers` gates Settings, Sign-in providers and every `/api/sign-in-providers` route except the list of names, which `can_manage_project_auth_settings` also opens so project owners can choose a provider in App Auth. It is granted through the `opsiforce_admin` bundle ([Sign-in provider](sign-in-provider.md)).
- `can_manage_platform_model_providers` gates the ⋮ menus and URLs of Built-in rows on the same page, the Global checkbox of Add model provider, and every `/api/platform-model-providers` route: replacing the key of the platform's `openai` and `anthropic`, signing in its Linked accounts, and adding, editing and deleting `opsiforce-*` providers, which reach every Organization switched off. It is a Platform-scope permission granted by `opsiforce_platform_admin` or its own `opsiforce_manage_platform_model_providers` group, never by `opsiforce_admin`, because it controls model access for every Organization; alone, it shows the format cards with only the platform's providers and no Organization's own rows ([Opsiforce model provider](opsiforce-model-provider.md)).
- The Store adds `can_manage_skills` and `can_manage_agents` to the canonical list. `can_manage_skills` gates Skill authoring: `SkillsController` carries a class-level `@RequirePermission` and lifts it per route with `@RelaxPermission()`, so listing Skills, reading every file of a Version and exporting one need no permission at all. `BuilderController` opens on either Store permission or `can_manage_tenant_external_services` through `@RequireAnyPermission`, and each chat then needs the one matching its subject: `can_manage_skills` for a Skill's, `can_manage_agents` for an Agent's, `can_manage_tenant_external_services` for an External Service's. Import (Agent) needs both, since it may create Custom Skills, and the chunked import upload routes it shares with Project Import and Import (External Service) accept `can_import_project`, `can_manage_agents` or `can_manage_tenant_external_services` through `@RequireAnyPermission`.

### External Services

- `can_manage_platform_external_services` edits the [Service configuration](../../GLOSSARY.md) of every [Built-in External Service](../../GLOSSARY.md), such as WhatsApp's numbers, and guards the `external-services/platform/services` routes that list the built-ins, open one, save its Service configuration and run its form calls. It is a Platform-scope permission granted by `opsiforce_platform_admin` or its own `opsiforce_manage_platform_external_services` group, renamed in place from `can_manage_external_services` so its members kept it.
- `can_manage_tenant_external_services` covers the Organization's own [Custom External Services](../../GLOSSARY.md): building, publishing, configuring, disabling and deleting them, and reading the [Call log](../../GLOSSARY.md) and [Usage (External Service)](../../GLOSSARY.md) of every service, built-ins included, for this Organization (`external-services/services/<id>/call-log` and `…/usage`). It also lists the [Available](../../GLOSSARY.md) Built-in External Services read-only through the `external-services/services` routes, which the platform permission opens too, and so does `external-services/users`, which finds the Organization's users for a User picker; resolving stored ids to names there (`?ids=`) is open to every member. It alone edits each service's [Allowed users](../../GLOSSARY.md) (`external-services/services/<id>/allowed-users`, Custom services and Available built-ins), which both permissions read, and no permission lets anyone past them ([ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)). It alone opens and chats in an Organization's External Service Builder chats and their Test Projects, in every environment and whoever created them: they share a pod with the service's secrets, so neither the creator nor `can_manage_skills`/`can_manage_agents` reaches them without it.
- `can_configure_project_external_services` edits a ProjectEnvironment's [Project configuration](../../GLOSSARY.md), whose first save enables the service there and brings its Service skill, and its [Service skill](../../GLOSSARY.md) switches, which every member who can open the Project reads; `can_manage_project_skills` [switches off](../../GLOSSARY.md) Store and package Skills per ProjectEnvironment. Both are in the `opsiforce_admin` bundle.
- A person's [User configuration](../../GLOSSARY.md) of a Personal service needs no permission and no other person can reach it, Organization admins included; Allowed users decides who may fill it ([User configuration](../external-services/user-configuration.md)).
- A service's Calls and monthly [Usage](../../GLOSSARY.md) show on its service page to `can_manage_tenant_external_services`. A ProjectEnvironment's Calls to one service, shown in its Project configuration dialog, need no permission beyond opening the Project.
- `can_manage_platform_resources` manages the platform's [Resources presets](../../GLOSSARY.md) and default, each Built-in Agent's platform Resources, and any Organization's own presets, numbers and default, and applies changes to existing Projects, restarting their running pods; it is a Platform-scope permission granted by `opsiforce_platform_admin` or its own `opsiforce_manage_platform_resources` group. `can_manage_tenant_resources`, in `opsiforce_admin`, does the same for the caller's own Organization only ([Resources](../runtime/resources.md)).

### Platform scope

- Almost every route is [Organization](../../GLOSSARY.md)-scoped: the browser names the Organization chosen in the selector in the `x-tenant-name` header, and the tenant guard requires membership in it and stamps a tenant context that services filter by. A link the platform sends out (a budget email's button, an External Service's settings link, a copied Project link) carries `tenant=<name>`, which the app stores as the selection before its first request and drops from the address, so a member of several Organizations opens the Project in its own.
- A route marked `@PlatformScope()` still demands the groups header but resolves no Organization and stamps no context, so its `@RequirePermission` is the only gate; the permissions and Organization-list discovery endpoints are platform-scope for the same reason ([ADR-0027](../adr/0027-platform-scope-routes-opt-out-of-tenant-resolution.md)).
- A [Platform-scope permission](../../GLOSSARY.md) carries `platform_` in its name, is in the `opsiforce_platform_admin` bundle, keeps its own Keycloak group and stays out of `opsiforce_admin`; it is granted alongside an ordinary Organization membership, since the app shell assumes every account belongs to one.
- Two Organization-scoped routes still act platform-wide, so their permissions are treated as Platform-scope too: `can_manage_platform_defaults` edits the global defaults every new Organization copies and every Organization without its own row follows, the budget notification defaults every Project follows, and every Organization's Allowances and Rate limits ([Defaults](defaults.md)), and `can_view_queue_dashboard` opens the BullMQ dashboard at `/api/admin/queues`, which lists, retries and removes every Organization's jobs. A Fastify hook in `main.ts` guards that dashboard, because it is mounted outside Nest's controllers.

## Edge cases

- A link naming an Organization the member doesn't belong to is refused like any stale selection, and the app falls back to one of theirs.

## Code

- `backend/src/permission/` — `PERMISSIONS`, `RESTRICTIONS`, their types, the group readers, the guard and the decorators.
- `frontend/src/api/permissions.ts` — the permissions query and `hasPermission`.
- `frontend/src/constants/permissions.ts` — the `Permission` type from the backend's list and the `HasPermission` type the gates take.
- `frontend/src/lib/tenant-state.ts` — the selected Organization and taking it from a link's `tenant` parameter.

## Related

- [Settings](settings.md) — how section visibility is centralised.
- [Admin](admin.md) — the operational surface and its platform-scope pages.
- [Workspaces](workspaces.md) — the two workspace permissions and their carry rules.
- [API Token](../public-api/api-token.md) — `can_use_public_api` grants every permission on the public API.
- [Add a permission](../operations/add-a-permission.md) — the steps.
