# A Publish update can keep a Publish backup of everything it changes, outside the pod's reach, one per environment, until replaced or deleted

A Publish that fails puts the target back by itself ([ADR-0004](0004-git-based-incremental-publish.md), [ADR-0107](0107-a-publish-carries-the-apps-data-only-when-asked-by-mirroring-developments-data-folder-and-replaces-nothing-the-target-owns-unless-chosen.md)). A Publish that succeeds and turns out wrong does not: the new App version has already run its migrations over the target's App data, and a Publish with data has replaced the data the target held. Organizations need a way back from that.

**A Publish update keeps a Publish backup when asked, holding everything that Publish changes in the target, and Restore backup returns the target to it.** Concretely:

- **It holds what a Publish changes, and nothing else.** The App source the target ran, its Environment Variables, its `app/data/`, its Schedules, its switched-off Skills and its Project configurations. The agent conversation, User uploads, Generated files, App Details and App Auth are not touched by a Publish update and are not in it.
- **Asked for per Publish update, and always taken by a Publish with data.** The choice is off each time. A Publish with data replaces the target's `app/data/` outright, so there the Publish backup is not optional. It is copied before the target changes like any other, and the folder the Publish moves aside stays in the workspace as the rollback copy until the Publish is done. A first Publish has nothing to back up.
- **The target's App stops while its data is copied.** A file copy of a running database server is unusable, as ADR-0107 found for Development.
- **A Publish backup that cannot be taken fails the Publish before the target changes.**
- **It lives beside the workspaces, not inside one.** The files are under `publish-backups/<ProjectEnvironment id>/` on the workspace volume, which no pod mounts, and the App source travels as a git bundle in that folder. The Schedules, switched-off Skills and Project configurations stay in the database, Project configurations exactly as stored, so no secret is opened to back it up or to restore it.
- **One per ProjectEnvironment, with no expiry.** It is written aside and takes the place of the earlier one only once its Publish is done, so a failed Publish leaves the earlier one intact. A later Publish update that asks for none leaves it alone. It ends when a newer one replaces it, when someone deletes it, or with its ProjectEnvironment.
- **Restore backup puts all of it back and keeps the Publish backup.** It runs as a job that cannot be cancelled and that puts the target back as it was when it fails. Each restored Project configuration counts as a save for the service's after-save hook; a service the Publish had connected for the first time is disconnected; a hook that fails is reported and does not fail the restore.
- **Guarded like a Publish with data.** Restore backup is confirmed by typing the Environment's name, since it gives up everything the target stored since. Taking, restoring and deleting are gated by `can_publish_project`.
- **It stays where it was made.** Duplicate, Export and Import do not carry it, an External Service Builder Project's Publish does not offer it, and the public API does not expose it.

We keep it outside the workspace because a pod mounts its whole ProjectEnvironment directory read-write: the rule that keeps the agent's edit tool out of `.opsiforce/` stops neither a shell command nor the App's own code, and a copy that sits for weeks beside a running App is exposed in a way that data moved aside for the minutes of one Publish is not. We carry the App source as a bundle because both repositories that hold the earlier commit are inside pod mounts. We back up Project configurations as stored because a secret is sealed for one ProjectEnvironment and a Publish backup never leaves its own. We keep one and never expire it because the need is "before that Publish", a count of one already bounds the storage, and a Publish backup that vanished on a timer or because of a later Publish that never mentioned it would be gone when it is wanted.

## Considered options

- **Keep it in the target's `.opsiforce/`, beside the moved-aside data.** Rejected: the App and the agent's shell can delete or alter it.
- **A storage-level snapshot of the directory.** Rejected: hostPath storage has none, and the snapshot is reachable from inside the pod's mount.
- **Object storage off the volume.** Rejected: every deployment would have to configure a store for it; losing the volume stays a concern of the volume's own backups.
- **Take one on every Publish update.** Rejected: every code-only update would stop the target for a copy of its data.
- **Keep a history of several.** Rejected: it needs a list, a size limit and a cleanup rule for a need that is one step back.
- **Expire it by age, or drop it at the next Publish update.** Rejected: it would disappear without anyone asking.
- **Use it up on restore, or swap it with the state the restore leaves.** Rejected: a restore that failed for an outside reason could not be repeated, and a swapped slot no longer says what it holds.
- **Leave Project configurations out.** Rejected: a restored App would call its services with the configuration the Publish brought.
- **Carry on without it when it cannot be taken.** Rejected: that is the Publish it was asked to guard.
- **A permission of its own for Restore backup.** Rejected: `can_publish_project` already lets its holder replace the target's code and data.

## Consequences

- A Publish update that takes a Publish backup is down for longer than one that does not, by the time the copy takes.
- A ProjectEnvironment with a Publish backup holds its App data twice on the volume, and a third time while a Publish is replacing the earlier one. A Publish with data holds one more copy, the folder it moved aside, until it is done.
- A Publish backup shares the volume with the data it guards and does not survive losing it.
- Whatever the target stored between the Publish backup and its restore is lost, and nothing the newer App did outside the platform is undone: a message sent, a webhook registered, a secret rotated at its provider.
- After a Restore backup, Development still holds the newer App source, and the next Publish update brings it back.
