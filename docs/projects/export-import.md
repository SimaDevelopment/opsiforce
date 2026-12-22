---
kind: explanation
terms: [Export, Import, Project export]
adrs: [0017]
---

# Export and Import

> How is a [Project](../../GLOSSARY.md) carried to a different Opsiforce deployment as a file, and how does the file get there safely?

## How it works

### What crosses

- An [Export](../../GLOSSARY.md) seals a Project's [Development](../../GLOSSARY.md) working state into a [Project export](../../GLOSSARY.md); an [Import](../../GLOSSARY.md) creates a new independent Project from one, with fresh keys and paused Schedules like a [Duplicate](duplication.md) ([ADR-0017](../adr/0017-project-export-is-a-faithful-full-workspace-zip.md)).
- The zip holds the workspace files, including full git history, the agent conversation, databases, uploads, the [Environment Variables](../../GLOSSARY.md) file with values and the installed dependency store, plus a manifest of database-row state: title, description, settings, [App Details](../../GLOSSARY.md) with the [App Slug](../../GLOSSARY.md), [Schedules](../../GLOSSARY.md) of both kinds with every field (an [Agent Schedule](../../GLOSSARY.md)'s Prompt, Session choice and Session, a one-time Schedule's run time and "Done" state), the [Resources](../../GLOSSARY.md): the preset's name, or none for Custom, and the numbers the pod ran at; and `ownerOnly: true` when the Project is an [Owner-only Project](../../GLOSSARY.md). The agent conversation travels in the workspace, so an imported Agent Schedule with the choice "same" sends into its Session once resumed. A manifest from before Agent Schedules has none of their fields, and its Schedules import as recurring App Schedules.
- The manifest says `kind: "project"`, so a Project export is never taken for an [Agent export](../../GLOSSARY.md) (`kind: "agent"`) or a [Service export](../../GLOSSARY.md) (`kind: "external-service"`); a manifest without `kind`, from an older archive, is a Project export.
- The manifest carries the [Agent](../../GLOSSARY.md) as `{slug, displayName, origin, package}`. Import resolves the slug within the target Organization's reach — the global [Built-in Agent](../../GLOSSARY.md) of that name, or its own [Custom Agent](../../GLOSSARY.md); another Organization's Custom Agent of the same name is not a match. A slug the target does not have links the default Built-in Agent, because `projects.agent_id` is NOT NULL, and records the original slug in `projects.imported_agent`, which the Project header shows as "Imported agent: `<slug>` (not in this organization)" and which the runtime then runs the Project under — so identity keeps matching the prompt file the archive carried ([ADR-0060](../adr/0060-agent-files-are-laid-once-and-shared-with-the-backend-by-ownership-list.md)). Import binds the new environment to the target's Development and takes the target Organization's preset with the exported name, matched without regard to case, at that Organization's numbers; when it has no such preset, or the export was Custom, the exported CPU and memory become Custom, clamped to the target's range. An older export's class (`small`, `medium`, `large`) is matched as a name ([Resources](../runtime/resources.md)).
- Not carried: the Project's [Model provider](../../GLOSSARY.md) switches ([ADR-0122](../adr/0122-a-project-stores-its-model-provider-switches-as-exceptions-to-its-organization-and-whether-new-ones-start-on-decides-which.md)); an imported Project starts with every provider its Organization has on and new ones starting on ([Model provider](../organization/model-provider.md)).
- Set on arrival: identity, tenant and Workspace; LLM and service-gateway keys; the timezone, with Schedules re-stamped to it; and the [Auth mode](../../GLOSSARY.md), which resets to public.
- An export with `ownerOnly: true` imports as an Owner-only Project of whoever imports it; one without the flag, every older export included, imports open as before. No Project configuration or User configuration crosses either way, so a Personal connection never travels in the file ([ADR-0120](../adr/0120-a-project-connected-to-a-personal-external-service-opens-only-for-its-creator-until-they-make-it-available-again.md)).

### Export

- An asynchronous job commits and clones the Development workspace with full history, zips it with the manifest, streams step progress into the [Job Dock](../frontend/job-dock.md), and offers the artifact as a download; it reads shared storage directly, so it runs while the pod is asleep.
- The artifact is single-use: a successful download deletes the file and its job row, and every Export rebuilds from scratch.
- Gated by `can_export_project`, since the file carries live variable values and the full conversation in the clear, and by the [Project access check](../external-services/project-access-check.md), so only its owner exports an Owner-only Project.

### Import

- The zip records every directory with its permissions alongside the files and symlinks, and the manifest records the owner of every git-ignored entry the exporting backend does not own, since zip entries carry modes only. Import brings back empty directories, directory modes and owners, which a database server's data directory needs in order to start: a server that runs as its own user cannot enter a folder that arrives owned by root. An archive without directory entries still imports, its directories created as their files need them, and one without owners leaves every entry to the importing backend.
- Import rehydrates the manifest into fresh rows, unpacks the files into the new Project's directory and boots it through the Duplicate path; the image-owned half of `.opencode/` re-syncs from the target's own agent image on first boot, while the Agent prompt and Skills the archive carried stay as they were.
- The archive is untrusted: every directory, file and symlink lands inside the new directory, created one path component at a time and never through or over a symlink, so a link an earlier entry planted cannot carry a later one outside; a symlink whose target, read from where the link sits, leaves the directory is refused. A recorded owner reaches only an entry this Import created, never through a symlink, and an owner for a path outside the directory or with an id that is not a whole number refuses the archive. A failed or interrupted Import removes the half-created Project, directory and keys.
- The file arrives as an upload session of 8 MiB chunks (`IMPORT_CHUNK_SIZE`, server-returned), each a short `PUT` carrying its own SHA-256 and renamed into place only when length and digest match, so no request outlives the edge's 60-second read timeout and replicas need no coordination.
- Finalize claims the session by renaming its staging directory, so exactly one finalize wins; it verifies the parts are contiguous and full-sized, concatenates them into the regular Import path, and the zip's own CRC32s are the final check.
- Finalize refuses a manifest whose `kind` is anything but `project`, such as an Agent export or a Service export, with 400.
- Finalize is gated by `can_import_project`. The upload-session routes accept `can_import_project`, `can_manage_agents` or `can_manage_tenant_external_services`, because [Import (Agent)](../agent-system/agent-copies.md) and [Import (External Service)](../external-services/service-copies.md) upload through them too ([Permissions](../organization/permissions.md)).

## Edge cases

- When finalize answers 400, the staged bytes can never import and are deleted; any other failure releases the claim so finalize can be retried without re-uploading.
- When a second finalize hits the same session, it finds nothing to claim and gets 404, so one upload never yields two Projects.
- Abandoned upload sessions and orphaned claims are swept after 24 hours; abandoned export artifacts after `EXPORT_RETENTION_MINUTES` (default five hours).
- An Export fails with `nested-git-repository`, naming the folder in its error, when the workspace holds a folder with a `.git` of its own that git does not ignore, for the reason a [Publish](publish.md) does.
- When the source and target agent images differ in architecture, Import fails on the copied native binaries; the manifest's platform stamp is recorded but not checked.
- An Import always creates a new Project; a Project export cannot update an existing one.
- URLs or ids the App baked into its own config are not rewritten and need the Environment Variables editor ([Publish](publish.md)).

## Code

- `backend/src/export/` — the export job, artifact hand-over and retention sweep.
- `backend/src/project/project-import.processor.ts` — manifest rehydration, confined unpack and boot.
- `backend/src/project/project-import-upload.service.ts` — upload sessions, chunk verification, claim and assembly.
- `backend/src/git/` — commit and clone with full history.
- `frontend/src/lib/upload/` — the chunked upload client shared with other upload surfaces.

## Related

- [Duplication](duplication.md) — the same-deployment sibling this generalises.
- [Publish](publish.md) — how an imported Project reaches the target's Production.
- [Job Dock](../frontend/job-dock.md) — export and import progress cards.
