---
kind: explanation
terms: [Project link]
---

# Project link

> How does a member copy a Project's address for colleagues, and how does the page say who can open it?

## How it works

- A [Project link](../../GLOSSARY.md) is the Project page's address, `/projects/<id>`, with `tenant=<Organization name>` so a member of several [Organizations](../../GLOSSARY.md) opens it in the Project's own ([Permissions](../organization/permissions.md)). It adds `environment=<id>` only when the [Environment](../../GLOSSARY.md) being viewed is not Development, and drops every other parameter of the current address.
- The header's link icon, labelled "Share project link", opens a popover with an audience line and a "Copy project link" button that takes focus, shows "Copied!" for two seconds and leaves the popover open.
- The audience line follows the Project's [Workspace](../../GLOSSARY.md): "Everyone in <Organization> can open this link." for Public, "Members of <Workspace> can open this link." for a shared Workspace, and a warning that only you can open it for a [Personal Workspace](../../GLOSSARY.md).
- For a Project in a Personal Workspace the popover also offers "Move", with the same targets and "Move project" confirm step as the "Move to" menu ([Workspaces](../organization/workspaces.md)); after a move the audience line updates in place.
- The Project actions menu, on sidebar rows and in the header, has a "Copy project link" item that copies straight away and shows the audience line in its "Project link copied" toast.
- Both controls appear only on ordinary Projects: a [Builder chat](../../GLOSSARY.md) or Test Project is reached through what it belongs to ([ADR-0064](../adr/0064-a-builder-chat-is-a-kind-stamped-project-that-belongs-to-one-skill-or-agent-and-who-opens-it-follows-that-subject.md)).

## Edge cases

- When the browser refuses the clipboard, as on a plain-HTTP origin, a "Couldn't copy the project link" toast shows and the button keeps its label.
- When the Workspace list has not loaded, the popover shows a placeholder instead of an audience line, and the menu toast has no description.
- When a connected External Service refuses a colleague, the link still opens to the refusal reasons only, whatever the audience line says ([Project access check](../external-services/project-access-check.md)).
- A colleague holding a [Restriction](../../GLOSSARY.md) gets not found for a Public Project they did not create, whatever the audience line says ([Permissions](../organization/permissions.md)).

## Code

- `frontend/src/lib/project-link.ts` — the link, the audience line and the copy.
- `frontend/src/components/project/project-link-share-popover.tsx` — the header popover.
- `frontend/src/components/project/project-move.tsx` — the Move flow the popover and menu share.
- `frontend/src/components/project-actions-menu.tsx` — the menu item.

## Related

- [Workspaces](../organization/workspaces.md) — who sees a Project and the move rules.
- [Public URL](public-url.md) — the App's address for visitors, distinct from the Project link.
