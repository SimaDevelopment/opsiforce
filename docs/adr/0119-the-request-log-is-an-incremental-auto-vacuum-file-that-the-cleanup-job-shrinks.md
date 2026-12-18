# The request log is an incremental auto-vacuum file that the cleanup job shrinks

SQLite gives the pages of deleted rows to a freelist inside the file and never back to the disk unless the file is vacuumed. The request log, `data/database.db`, was created with SQLite's default `auto_vacuum = NONE` and only ever had rows deleted, so each file stayed the size of its busiest retention window: a Project with Full logging and heavy traffic kept a file of tens of gigabytes long after its rows were gone.

**The proxy creates the file with `auto_vacuum = INCREMENTAL`. After its deletes, the `request-log-cleanup` job runs `PRAGMA incremental_vacuum` 1,000 pages at a time with a short pause between batches, until the freelist is empty. A file on another mode, every file created before this decision, is rebuilt once: the job copies its `app_requests` schema and rows, 100 rows at a time with a short pause between batches, into `database.db.rebuild` beside it, created as `INCREMENTAL`, then renames that file over the original. The proxy checks the file's identity before every write, so its next write opens the rebuilt file.**

## Considered Options

- **`auto_vacuum = FULL`.** Rejected: SQLite would move and truncate pages inside every commit that frees them, so each 1,000-row delete batch would hold the write lock longer, the lock the batching keeps short so the proxy's inserts do not wait. It also gives back space that the next day's traffic takes again, and fragments the file on every delete.
- **Convert an older file in place with `VACUUM`.** Rejected: `VACUUM` holds the file's write lock for the whole copy of its live rows, and the proxy writes every Project's request log from one routine, so an insert waiting on a large rebuild stalls the log of every Project behind it. `VACUUM` also builds its copy in SQLite's temp directory, on the container's own disk rather than the workspace volume.
- **A full `VACUUM` on every run.** Rejected for the same lock, and for copying every live row each time where incremental reclaiming moves only the freed pages.
- **Keep `NONE` and let new rows reuse the freed pages.** Rejected: the file never shrinks below its largest retention window, which is the reported problem.

## Consequences

- The rebuild needs free space on the workspace volume for about the size of the live rows, next to the original. When it fails, as on a full disk, the job removes the partial copy, logs a warning for that environment and tries again on its next run; the deletes before it still hold and are counted.
- A request the proxy logs between the last copied batch and the rename is lost: SQLite refuses a write to a file that was renamed away, and the proxy drops that entry and opens the new file for the next one.
- The job logs `netShrinkBytes`, the file's size before minus after. It is a net change: the proxy's inserts during the job can make it smaller than the space reclaimed, or negative.
