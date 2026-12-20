---
kind: explanation
terms: [Workspace, Personal Workspace, Public Workspace]
adrs: [0021, 0025, 0029]
---

# Workspaces

> How are [Projects](../../GLOSSARY.md) grouped and made visible inside an [Organization](../../GLOSSARY.md), and who may move them where?

## How it works

### Three groupings

- A shared [Workspace](../../GLOSSARY.md) is created by holders of `can_manage_workspaces`, who are added as members; it has an explicit member list and only members see it.
- A [Personal Workspace](../../GLOSSARY.md) is created for each member on first authentication, one per user and Organization while the per-tenant toggle is on; it is owned by the user, invisible to everyone else, and cannot be renamed, deleted or given members.
- The [Public Workspace](../../GLOSSARY.md) holds Projects with no Workspace and is visible to every member of the Organization.
- A [Folder](folder.md) groups Projects inside a shared or Personal Workspace, never in Public.

### Visibility is membership

- The sidebar shows the Workspaces a member belongs to, plus their Personal Workspace and Public; permissions never widen it, and a non-member gets 404 on a direct link.
- Seeing a Project is not opening it: a visible Project whose connected External Services refuse the member, by their [Allowed users](../../GLOSSARY.md) or canAccessProject, stays listed but opens to the refusal reasons only ([Project access check](../external-services/project-access-check.md), [ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)).
- An ordinary Project's page says who can open its [Project link](../../GLOSSARY.md): the header's "Share project link" popover before you copy it, and the "Copy project link" menu item's toast as it copies. For a Project in a Personal Workspace the popover also offers "Move", with the same targets and "Move project" confirm step as "Move to".
- The one exception is the management surface at `/settings/workspaces`, where holders of `can_manage_workspaces` see every shared Workspace to rename, delete or join; Personal Workspaces are never listed there.
- The sidebar orders Projects by the time of the last [Prompt](../../GLOSSARY.md) a user sent, not by keep-alive activity or a Prompt an [Agent Schedule](../../GLOSSARY.md) sent ([ADR-0021](../adr/0021-sidebar-orders-by-last-prompt.md)).
- The sidebar's Search opens the Cmd/Ctrl K palette, which finds a Project by its name, its workspace's or its creator's (each row names the workspace and, when it is someone other than the viewer, the creator, so two Projects with one name tell apart), a page or an action; with the sidebar collapsed it is a search icon. The filter beside it narrows the tree by scope (All, Mine), status (All, Enabled, Disabled), creator (Anyone, Me, or any other creator of a Project the viewer sees) and activity, which is the last Prompt (or creation, for a Project never prompted); each choice is remembered per browser, an active filter shows as chips under the Search row, and a workspace or folder with nothing left in it is hidden while a filter is on.
- A pod's `prompted` observation with `root: true` (a user item entering a root opencode session's inbox) stamps that time; one from a sub-agent session doesn't, nor one whose `senderKind` is `schedule`, which the observer reads from the Prompt's sender metadata. A pod on an older image reports no `senderKind`, so its scheduled Prompts still stamp until the pod is recreated ([ADR-0021](../adr/0021-sidebar-orders-by-last-prompt.md)).
- Project rows are draggable but never sortable: a drop target is always a Workspace or Folder zone, since Project order is never persisted ([ADR-0029](../adr/0029-project-rows-are-draggables-not-sortables.md)). A Project's creator shows as a person icon and their name, spelled out on hover ("Created by <name>"): beside the title of the open Project (not on a phone, and giving way to a long title) when that is someone other than the viewer, never on its sidebar row, and for every viewer at the end of the Project actions menu (above the creation date, which has a calendar icon) and in a Workspace's Projects list at `/settings/workspaces`, while the Billing page's Projects table has a "Created by" column; the name is the creator's display name, or their email without one.

### Moving Projects

- `can_manage_workspaces` creates, renames and deletes shared Workspaces, manages members, creates Projects in Public and moves Projects into Public; `can_move_projects_between_workspaces` moves a Project between two shared Workspaces the mover belongs to or pulls a Public Project into one.
- Moving into or out of one's own Personal Workspace needs no permission; moving into another user's Personal Workspace is impossible because it does not exist from the mover's point of view.
- Making an existing Public or shared-Workspace Project personal is refused server-side, and the sidebar and the Move to menu mirror the rule so the attempt fails before the round trip.

### Per-tenant toggle

- Personal Workspaces are a per-tenant setting, on by default, flipped from `/settings/workspaces` by holders of `can_manage_workspaces` ([ADR-0025](../adr/0025-private-workspaces-are-a-per-tenant-toggle.md)).
- When it is off, no Personal Workspace is provisioned, existing ones are hidden: listings, direct links, their Projects, and every write into them answer 404 while nothing is mutated, and Public becomes the default destination for new Projects, with the create permission requirement dropped for that tenant.

## Edge cases

- When a permission-less move is dropped, the row stays draggable but the server rejects the drop with a surfaced error.
- When a shared Workspace is deleted, its members are cleared and its Projects land in Public; when a user is deleted, their Personal Workspace cascades away and its Projects land in Public.
- When the toggle is switched back on, hidden Personal Workspaces reappear unchanged, and users who first signed in while it was off get theirs on their next request.
- A Personal Workspace cannot be deleted through the API; only the owner-user cascade removes it.

## Code

- `backend/src/workspace/` — Workspace CRUD, membership, move rules and the toggle.
- `backend/src/project/` — visibility enforcement on Project reads and moves.
- `workspaces` in `backend/db/schema.ts` — Workspaces and their members.
- `frontend/src/pages/workspaces.tsx` — the management surface and the toggle.
- `frontend/src/lib/sidebar-dnd.ts` — the sidebar drop zones.

## Related

- [Folder](folder.md) — the single-level grouping inside a Workspace.
- [Permissions](permissions.md) — how the two permission strings flow from the identity provider.
- [Settings](settings.md) — the management surface's section.
- [API Token](../public-api/api-token.md) — where a service account's Projects land.
