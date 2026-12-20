# A Restriction is a role defined apart from PERMISSIONS, assigned the same way, so that grant-everything never includes it

An Organization with Personal Workspaces off puts every member's work in the Public Workspace, where every member sees it. Its admin wants some members to see there only the Projects they created, without changing anything for anyone else, and manages who may do what in the identity provider. Every role Opsiforce read until now granted power, and several paths grant every one of them at once: the Azure deployment's admin group, the Tilt static identity and the Public API's set for an API Token caller all derive from `PERMISSIONS` ([ADR-0096](0096-the-frontend-and-the-static-identity-derive-their-permissions-from-the-backends-list.md)). A role that narrows what its holder sees, placed in that list, would restrict exactly the admins those paths serve.

**A Restriction is a role that narrows instead of granting. It is defined in `RESTRICTIONS`, beside `PERMISSIONS` in the same self-contained file and never inside it, and it is assigned exactly like a permission.** Concretely:

- **The only Restriction is `restrict_public_to_own_projects`.** Its holder sees, in the Public Workspace, only the Projects whose recorded creator they are; a Public Project with no recorded creator is hidden from them. Shared and Personal Workspaces, Builder chats and Test Projects keep their own visibility rules, and every other member still sees the holder's Public Projects.
- **It travels like a permission.** Keycloak forwards it as the realm role `role:opsiforce_restrict_public_to_own_projects`, which belongs to no bundle and no group of its own; `SSO_GROUP_MAP` lists it in a group's existing `permissions` array. The same group readers recognise it, `parsePermissions` leaves it out of the permission list and `hasRestriction` answers whether a member holds it.
- **Grant-everything never includes it, with no edit.** The Azure admin group, the static identity and the Public API's every-permission set are built from `PERMISSIONS`, so they stay unrestricted. An API Token caller or an Agent Caller is restricted only when its own human's groups, or its Project creator's stored groups, carry the Restriction.
- **Two checks enforce it, and nothing else filters on its own.** The visible-projects filter and the single-Project check both read the Restriction from the visibility viewer, resolved from the groups forwarded with the request (an Agent Caller's from its Project creator's stored groups), so the app's lists and by-id reads, the agent-status stream, the runtime proxy and the Public API agree. Admin pages governed by their own `can_*` permission keep listing the whole Organization.
- **Creating and moving are unchanged.** A restricted member creates into Public as before and sees what they create, because it is recorded as theirs.

We chose a narrowing role over a granting one because nobody is restricted until an admin assigns it on purpose, so shipping it changes nothing for existing members. The cost is that it fails open: a member someone forgot to restrict sees everything, as before.

## Considered options

- **An additive `can_view_all_public_projects`** that every member must hold to see others' Public Projects. Rejected: it fails closed, but every existing member and deployment would lose Public on deploy until each identity provider granted it.
- **An entry in `PERMISSIONS` excluded by hand at each grant-everything site.** Rejected: every site that derives from the list, today's and future ones, would have to remember the exclusion, and forgetting it silently restricts admins.
- **A new `restrictions` field in `SSO_GROUP_MAP`.** Rejected: operators would learn a second way to assign a role, while listing it in `permissions` needs no new configuration shape.

## Consequences

- A Restriction applies in every Organization its holder belongs to, because roles from the identity provider are not per Organization.
- Projects created before creator stamping existed are hidden from restricted members until someone records a creator.
- A deployment's admin group gains no Restriction automatically; whoever manages it adds a group carrying one when needed.
- The Keycloak configurator keeps its own `OPSIFORCE_RESTRICTIONS` list, written by hand from `RESTRICTIONS`; a backend test compares the two, on machines that run it.
