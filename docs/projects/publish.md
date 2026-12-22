---
kind: explanation
terms: [Publish, Publish with data, Publish backup, Restore backup, Environment Variables, Restart (environment)]
adrs: [0004, 0107, 0114, 0118]
---

# Publish

> How does an App's source move from Development into another ProjectEnvironment, and how does each environment keep its own variables across updates?

## How it works

### Publish

- A [Publish](../../GLOSSARY.md) commits [Development](../../GLOSSARY.md)'s working tree and makes the target a local git clone reset to that commit; a Publish update syncs only the diff ([ADR-0004](../adr/0004-git-based-incremental-publish.md)).
- The workspace `.gitignore` is the deploy boundary: the target's database, installed dependencies, and Environment Variables file are outside git and survive every update. [User uploads](../../GLOSSARY.md) and [Generated files](../../GLOSSARY.md) are on the platform's ignore list too, so they stay in the environment where they were made; a Publish first adds any missing platform entries to Development's `.gitignore` and untracks copies committed before, which the target then drops ([ADR-0107](../adr/0107-a-publish-carries-the-apps-data-only-when-asked-by-mirroring-developments-data-folder-and-replaces-nothing-the-target-owns-unless-chosen.md)).
- A [Publish with data](../../GLOSSARY.md) also replaces the target's `app/data/` with Development's, and nothing else: the job stops the target's pod, holds Development in `publishing` with its pod deleted, checks Development still holds data, moves the target's `app/data/` to `.opsiforce/replaced-app-data/<publish job id>/` and copies Development's in its place with owners and modes kept, then starts Development again when it was running.
- A failed Publish with data puts the moved-aside data back; a backend restart that strands one waits for the target's pod to stop, does the same and starts Development again. A successful one hands the moved-aside data to its Publish backup and adds an `app-data` line to the report ([ADR-0107](../adr/0107-a-publish-carries-the-apps-data-only-when-asked-by-mirroring-developments-data-folder-and-replaces-nothing-the-target-owns-unless-chosen.md)).
- A Publish update asked to back up, and every Publish update with data, takes a [Publish backup](../../GLOSSARY.md) before it changes anything: with the target's pod stopped it writes the deployed commit as a git bundle, the Environment Variables and a copy of `app/data/` to `publish-backups/.<projectEnvironmentId>.pending/` on the shared volume, beside `projects/` where no pod mounts it, and reads the target's Schedules, switched-off Skills and Project configurations as stored, secrets still sealed. The Schedules keep every field, so a restore brings back each kind with its time, a one-time Schedule's "Done" state and an Agent Schedule's Session. A first Publish takes none ([ADR-0114](../adr/0114-a-publish-update-can-keep-a-publish-backup-of-everything-it-changes-outside-the-pods-reach-one-per-environment-until-replaced-or-deleted.md)).
- The backup is kept only once the Publish is `done`: a manifest of its publish job, file count and bytes is written, one `project_environment_backups` row per ProjectEnvironment records the publish job, commit, size, publisher and the stored records, and the folder then replaces `publish-backups/<projectEnvironmentId>/`. A folder whose manifest names another publish job than the row is refused as missing. A Publish that fails, is cancelled or is interrupted by a restart discards the pending folder and leaves an earlier backup as it was; one that can't be backed up fails with "Couldn't back up the environment. Nothing was changed." before the target changes.
- A Publish backup has no expiry: it stays until a later Publish backup replaces it, Delete backup removes it (`DELETE /api/projects/<id>/publish/environments/<environmentId>/backup`), or its ProjectEnvironment or Project is deleted. Duplication, Export and Import leave it behind.
- [Restore backup](../../GLOSSARY.md) (`POST /api/projects/<id>/publish/environments/<environmentId>/backup/restore`) runs as a publish job of kind `restore` on the same queue, so it shares the one-job-per-environment rule, the progress stream and the rollback. It stops the target, replaces `app/data/` with the backup's, resets the source to the bundled commit, writes the backed-up variables, starts the App and, once it is ready, sets the Schedules, switched-off Skills and Project configurations to the backed-up ones. A service configured since the backup is disconnected. A Schedule, switched-off Skill or Project configuration that can't be written fails the restore, which puts the earlier records back. That includes a unique value another environment has claimed since. A restore is refused up front when the person asking may not write one of the backed-up Project configurations ([ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)), or may not connect a Personal service the backup holds; restoring one makes the Project Owner-only again in the transaction that writes it ([ADR-0120](../adr/0120-a-project-connected-to-a-personal-external-service-opens-only-for-its-creator-until-they-make-it-available-again.md)). The backup is kept, and a restore can't be cancelled.
- The deployed commit is recorded per [ProjectEnvironment](../../GLOSSARY.md); a failed or interrupted Publish resets the target to the previous commit and variables.
- Cancel publish ends a Publish that is `queued` or waiting for its App (`building`, `migrating`) the way a failure does, so a fixed version can be published right after. A `queued` one is just marked failed; outside those waits — `committing`, `swapping`, or once the App is up — a cancel answers `409`.
- The worker runs several Publishes at once, one at a time per Project, so a Publish waiting on a broken App holds up only its own Project. A job whose Project is already publishing goes back to the queue for a few seconds instead of holding a worker.
- `.opencode/` is outside git, so a Publish into a target that has no `.opencode/` yet — a first Publish — copies the backend-owned half of it — `opencode.json`'s `default_agent`, a [Custom Agent](../../GLOSSARY.md)'s prompt file and the delivered Skill directories, with their bookkeeping rows — into the empty target before its pod is created; the pod's init container lays the image-owned half. A target that already has `.opencode/` keeps it untouched, because it already holds the same snapshot ([ADR-0060](../adr/0060-agent-files-are-laid-once-and-shared-with-the-backend-by-ownership-list.md)).
- A Publish update keeps the target's `app/app.meta.json`, so [App Details](../../GLOSSARY.md) curated there survive; only a first Publish carries Development's.
- A first Publish also creates the target's service-gateway key and, when Development's [Auth mode](../../GLOSSARY.md) is not public, seeds its [App Auth](../../GLOSSARY.md) ([Environments](environments.md)). Every Publish sets the target's [Schedules](../../GLOSSARY.md) to the ones chosen in the form: it creates or updates each chosen one and removes every other ([Schedule](schedule.md)). A "Done" Schedule is never copied. A copied [Agent Schedule](../../GLOSSARY.md) keeps its Prompt, time and Session choice but not Development's Session: its first run in the target starts a Session of the target's own, and a later Publish that chooses it again updates the copy and keeps that Session. An [External Service Builder](../../GLOSSARY.md) Project is published only from its [Custom External Service](../../GLOSSARY.md)'s page (`POST /api/external-services/services/<id>/publish`); this route answers `409 publish-from-service-page` for it. Publishing it for the first time also sets the service's [Default environment (External Service)](../../GLOSSARY.md) to the target, once the deploy has succeeded; later Publishes leave it alone. Every Publish that lands on the Default environment fills generated fields the new `service.json` newly declares, runs the Service configuration hook the Publish dialog deferred and delivers the Service skill again.
- Once the new App version is ready, a Publish copies the [Project configurations](../../GLOSSARY.md) of the services chosen in its form onto the target, one service at a time. The form lists every service Development holds one for, chosen in advance only where the target has none of its own, and a request without a choice carries exactly those: values and labels overwrite the target's, and each secret is opened at Development's place and sealed again at the target's. A unique generated value (an inbound address) is never copied: the target keeps its own, or gets a new one the first time. A service Development has no configuration for keeps whatever the target holds. Each carried configuration counts as a save of the target for the service's after-save hook. A service newly configured in the target brings its [Service skill](../external-services/service-skill.md) there. Before the Publish is queued, each chosen service is asked about Development's values for the publisher, with the target ProjectEnvironment as caller (Allowed users, then canAccessProject); a refusal fails the request `403 configuration-not-allowed` with "<service>: <message>" and removes a target ProjectEnvironment the request had just added. Publishing an External Service from its page doesn't ask ([ADR-0111](../adr/0111-who-may-use-an-external-service-is-checked-at-the-projects-door-by-allowed-users-and-the-services-canaccessproject.md)).
- Publishing an [Owner-only Project](../../GLOSSARY.md), which only its owner can, keeps it Owner-only in every environment and carries its Personal services' Project configurations like any other. A User configuration is never copied ([ADR-0120](../adr/0120-a-project-connected-to-a-personal-external-service-opens-only-for-its-creator-until-they-make-it-available-again.md)).
- The same step replaces the target's [switched-off](../../GLOSSARY.md) Skills (`project_environment_skills_off`) with Development's and fans the change out to the target, so a Skill switched off in Development is removed there and one switched back on is laid again ([ADR-0085](../adr/0085-a-project-environment-switches-skills-off-by-a-stored-choice-and-the-chat-bar-derives-the-rest.md)).
- Progress streams stage by stage over the project's SSE event stream and is rendered by the [Job Dock](../frontend/job-dock.md). The job's report holds one line per carried service, one `skills-off` line naming the Skills newly switched off or back on in the target when its set changed, and a `backup` line saying whether the Publish backup was kept. A restore's report holds one line per service restored or disconnected.

### Environment Variables

- Each ProjectEnvironment stores its [Environment Variables](../../GLOSSARY.md) in `app/opsiforce.env.json`, read once when the App starts; the file is excluded from the publish sync.
- The publish form pre-fills keys from Development and values from the target, lists Development's Schedules that are not "Done", each marked "App" or "Agent", with every [App Schedule](../../GLOSSARY.md) checked and an Agent Schedule checked only when the target already has one of that name, because leaving it unchecked would remove it ([ADR-0115](../adr/0115-a-schedule-is-the-platforms-only-clock-an-agent-schedule-sends-a-prompt-to-a-session-and-opencodes-automations-stay-off.md)), lists the External Services to carry, and offers the Publish with data toggle, off each time and disabled with "Development has no data to copy" while Development's `app/data/` is empty or missing. A Publish update's form also offers "Back up <environment> first", off each time, with the size of the target's `app/data/`; it is on and locked while Publish with data is on.
- The row-menu editor edits the file for any environment, Development included, and offers a "Restart app to apply now" toggle that performs an App restart through the in-pod control process ([ADR-0009](../adr/0009-in-pod-control-process.md)).
- An App restart kills only the App's processes so the in-pod guards revive them with the new values: every process run by a `guard` that `startup.sh` started, whatever its name, while `startup.sh` itself keeps running so production does not reinstall or rebuild. When the control process kills nothing because `startup.sh` supervises nothing, or cannot be reached, answers an error or has no control token to check, the backend recreates the pod instead ([ADR-0009](../adr/0009-in-pod-control-process.md)). The row-level [Restart (environment)](../../GLOSSARY.md) always recreates the whole pod ([Pod Lifecycle](../runtime/pod-lifecycle.md)).

### In the workspace

- Publish sits on each non-Development row of the Environments switcher ([Environments](environments.md)), pre-targeted, reads "Publish update" once something runs there, and always confirms first; a Publish update with data is confirmed by typing the Environment's name.
- A row whose environment holds a Publish backup shows "Backup from <date>", and its menu gains Restore backup, confirmed by typing the Environment's name, and Delete backup. All three need `can_publish_project`.
- Gated by `can_publish_project` and `can_manage_environment_variables` ([Permissions](../organization/permissions.md)).

## States

Publish job stages in order, during which the target ProjectEnvironment holds status `publishing` from `swapping` until `done` or `failed`.

| Stage | What happens |
|---|---|
| `queued` | The job waits for the publish worker |
| `committing` | Development's working tree is committed |
| `swapping` | First Publish: the target directory is cloned and reset to the commit, and the backend-owned `.opencode/` files are copied in. Update: when a Publish backup is taken the target's pod stops and the backup is written first; then the diff is synced and the previous variables are backed up. With data, Development's `app/data/` replaces the target's. Variables are written |
| `building` | The target pod is recreated on the new tree; a Custom External Service's update keeps a pod that is running, Ready and on the current agent image and has it run `startup.sh` again, and recreates it when the pod is on an older image or refuses ([ADR-0118](../adr/0118-a-custom-external-services-publish-update-runs-startup-sh-again-on-the-running-pod.md)) |
| `migrating` | The backend waits for the App to report ready ([Go-live](../../GLOSSARY.md)); after a kept pod's rerun it waits for the serving report of that rerun |
| `done` | The deployed commit is recorded; the target serves the new App; a Publish backup taken on the way is kept |
| `failed` | Update: files, variables and any replaced `app/data/` go back to what the target held. First Publish: nothing to roll back to |

## Edge cases

- A Publish backup that can't be kept after a healthy Publish does not fail it: the report's `backup` line says so and an earlier backup stays.
- Restore backup answers `404` when the environment holds no backup, and fails with "Backup is missing or incomplete" before anything changes when the folder no longer matches its manifest.
- A restore that fails puts the files, variables, `app/data/` and stored records back to what the target held before it.
- A service whose after-save hook fails while its configuration is restored keeps the restored configuration; the report line says the service didn't confirm it.
- Delete backup answers `409` while a Publish or restore runs against the environment.
- When the environment has no running pod, "Restart app to apply now" only writes the file, and the App reads it on its next start.
- A Publish whose pod never reports ready within the deploy window fails and rolls back like any other failure.
- Copying the Schedules failing after a healthy Publish is logged and does not fail the Publish.
- A Project configuration that cannot be carried, such as one whose secret no longer opens at Development's place, gets a report line instead of failing the Publish; the target keeps its own configuration and Development keeps receiving.
- The worker starts a Publish only by moving its job from `queued` to `committing`, so a job cancelled, finished or failed before then is skipped.
- Moved-aside `app/data/` that a failed rollback left behind is settled by the next Publish update, with or without data, after the target's pod has stopped.
- A cancel sent while a Publish is `building` takes effect once the pod is up; cancelling pod creation midway would race the rollback's own pod.
- A Publish with data is refused with `400 no-development-data` when Development's `app/data/` is empty, and with `409` while Development is starting or publishing (`development-busy`) or its agent is working (`development-agent-working`).
- Publish and Duplication cannot run against the same [Project](../../GLOSSARY.md) at once, since both begin by committing the same working tree.
- A Publish fails at `committing` with `nested-git-repository`, naming the folder, when Development's working tree holds a folder with a `.git` of its own that git does not ignore: git would commit a pointer to that repository in place of its files, and the target would start without them. The refusal takes the pointer back out of the index, so the next Publish commits the folder's files once its `.git` is gone.

## Code

- `backend/src/publish/` — publish job, worker, stage order and the SSE stage stream; `app-data.ts` moves, mirrors and restores `app/data/`.
- `backend/src/publish-backup/` — where a Publish backup's files live, its manifest and its row.
- `backend/src/publish/target-records.ts` — reads and puts back a target's Schedules, switched-off Skills and Project configurations.
- `backend/src/publish/published-schedules.ts` — the Schedules the form offers and the copy of the chosen ones into the target.
- `backend/src/delivery/` — the copy of the backend-owned `.opencode/` files into a first-publish target.
- `backend/src/external-services/configuration/project-configuration-carry.ts` — the Project configuration carry and its report lines.
- `backend/src/delivery/environment-skills.ts` — the switched-off Skills carry and its report line.
- `backend/src/git/` — commit, clone, reset and diff sync between Development and the target.
- `backend/src/project-environment/environment-variables.service.ts` — reads and writes each environment's variables file and triggers the App restart.
- `proxy/cmd/agent-control/` — the in-pod control process that performs the App restart.
- `frontend/src/components/project/environments/` — the publish dialog, its step list, the Restore backup dialog and the Environment Variables editor.

## Related

- [Environments](environments.md) — the two-entity model, Environment Slugs, App Auth, the switcher.
- [App Readiness](app-readiness.md) — how Go-live of a freshly published environment is detected.
- [Job Dock](../frontend/job-dock.md) — the progress card and dialog every long job shares.
- [Duplication](duplication.md) — copies a whole Project through the same git path.
