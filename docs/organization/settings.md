---
kind: explanation
terms: [Settings]
---

# Settings

> How is the [Organization](../../GLOSSARY.md)'s configuration surface structured, and how does it decide which sections a member sees?

## How it works

- [Settings](../../GLOSSARY.md) is one page at `/settings`, reached from the Settings row in the sidebar, where a member configures the Organization chosen in the selector; while it is open the sidebar lists its sections by area in place of the project tree: Personal (Appearance), Access (Workspaces, Sign-in providers, Users), Configuration (Environments, Model providers, Defaults, Limits) and Billing. Appearance is a per-browser preference (mode, contrast, density, font size, motion, colour seeds) open to every member, so Settings is always reachable ([Design system](../frontend/design-system.md)). Limits is the one section that ignores the selector, because it sets every Organization's values at once ([Limit](limit.md)); Model providers lets a platform admin manage the platform's own providers on its Built-in rows, which are the same whatever the selector says ([Model provider](model-provider.md)).
- Each section is its own route, so refresh and deep links keep the active tab, and each renders through a shared section header.
- Gating is centralised in the layout route: the sidebar shows only sections the member may manage, and `/settings` and any forbidden tab redirect to the first permitted one.
- The backend gates the matching endpoints, so a hidden section is also a refused call ([Permissions](permissions.md)).
- The section navigation is one shared component driven by a per-section tab config (label, group, icon, permission); [Admin](admin.md) renders the same component with its own config ([ADR-0014](../adr/0014-admin-section-and-operational-view-module.md)), and the configure-versus-operate split decides which surface a page belongs to.
- [Store](../../GLOSSARY.md) is reached at `/store` from the Store row in the sidebar and the Cmd/Ctrl K palette, both shown only to holders of `can_manage_agents`, `can_manage_skills`, `can_manage_platform_external_services` or `can_manage_tenant_external_services`; its pages stay open by link to every member, because the chat's Skills and External services menus link into them.
- The Store has three sections, Agents, Skills and External Services, as an underlined tab bar above the page, aligned with its content, rather than a sidebar list. Each list has a search, filter chips and a Sort select (Name, by the label shown, or Newest, built-ins last), all kept in the URL (`?filter=&q=&sort=`), and pages its rows. Agents and Skills are open to every member because browsing the catalog is free; creating and editing, the Builder included, needs `can_manage_skills` or `can_manage_agents` ([Permissions](permissions.md)).
- The External Services tab shows only with `can_manage_platform_external_services` or `can_manage_tenant_external_services`, lists the built-ins and the Organization's own services with All, Created by me, Built-in, Custom, Not published, Needs setup (platform operators) and Disabled filters; All leaves disabled services out, as it does for Agents and Skills. A custom service's row shows Development plus every environment it is published to, the Default mark on the one callers reach, and "Not published yet" until its first Publish; a built-in's row says "Every environment". Each service page (`/store/external-services/<id>`) has Overview and API tabs for everyone who can open it, plus a Service configuration tab, a form generated from the service's Service form, and a Calls tab for the holder who may edit it (the platform permission for a built-in); an Organization admin without the platform permission sees only [Available](../../GLOSSARY.md) built-ins, read-only ([Configuration](../external-services/configuration.md), [Call log](../external-services/call-log.md)).
- With `can_manage_tenant_external_services`, **New External Service** registers a Shared or Personal [Custom External Service](../../GLOSSARY.md) and opens its [External Service Builder](../../GLOSSARY.md) chat; the custom service's page adds the Default environment badge, the SDK badge, **Edit in Builder**, **Publish** (whose dialog also picks the environment callers reach), Disable, Enable and Delete ([External Service Builder](../external-services/external-service-builder.md)).
- Project settings is not a Settings section either: it is a dialog opened from a Project's actions menu, with Budgets, Timeouts, Resources, Logging, Cleanup and Model providers tabs, each shown only to the holder of its permission. `?settings=<tab>` on the Project's page (`/projects/<projectId>?settings=budgets`) opens it on that tab, or on the first one the member may see, and closing it drops the parameter; the [Out of budget](../projects/out-of-budget.md) banner's "Raise the budget" opens it this way. The Model providers tab switches the Organization's providers off or on for this Project's Agent or App ([Model provider](model-provider.md), [ADR-0122](../adr/0122-a-project-stores-its-model-provider-switches-as-exceptions-to-its-organization-and-whether-new-ones-start-on-decides-which.md)). The Budgets tab also holds the Project's Budget notifications, the warning email, the Warning threshold and the out-of-budget email, each following the platform default unless changed ([Budget notification settings](../projects/budget-notification-settings.md)). Under the Budget rows, the Web search [Allowance](../../GLOSSARY.md) row shows this month's searches against the Allowance in force and whether it is the Organization's Project default or the Project's own; a holder can set a lower value, or clear it with "Use the Organization's default", and a value above the Organization's Project default is refused with that default named. When the Organization's Project default is lowered below the Project's own value, the row says the default applies and keeps the own value so it can be cleared. The new value applies from the Project's next search.
- Schedules is not a Settings section: it is operational, project-scoped runtime data and has its own sidebar row ([Schedule](../projects/schedule.md)).

## Code

- `frontend/src/routes/settings/` — the layout route, gating and redirects.
- `frontend/src/constants/settings-tabs.tsx` — the single tab config behind the section navigation, the redirects and the sidebar row.
- `frontend/src/components/sidebar/sidebar-section-nav.tsx` — the section navigation shared with Admin.
- `frontend/src/routes/settings/appearance.tsx` — the Appearance section.
- `frontend/src/components/store/store-nav.tsx` — the Store's tab bar.
- `frontend/src/routes/store/` — the Store layout route and its list pages.
- `frontend/src/components/external-service-form/` — the generic form renderer every Service form and Project form goes through.
- `frontend/src/components/project-settings.tsx` — the Project settings dialog and its tabs.

## Related

- [Admin](admin.md) — the operational sibling on the same section navigation.
- [Permissions](permissions.md) — which members may author in the Store.
- [Environments](../projects/environments.md) — the Environment registry section.
- [Workspaces](workspaces.md) — the Workspaces section.
- [Model provider](model-provider.md) — the Model providers section.
- [Defaults](defaults.md) — the Defaults section.
- [Sign-in provider](sign-in-provider.md) — the Sign-in providers section.
