# The request log is an incremental auto-vacuum file that the cleanup job shrinks

SQLite gives the pages of deleted rows to a freelist inside the file and never back to the disk unless the file is vacuumed. The request log, `data/database.db`, was created with SQLite's default `auto_vacuum = NONE` and only ever had rows deleted, so each file stayed the size of its busiest retention window: a Project with Full logging and heavy traffic kept a file of tens of gigabytes long after its rows were gone.

**The proxy creates the file with `auto_vacuum = INCREMENTAL`. After its deletes, the `request-log-cleanup` job runs `PRAGMA incremental_vacuum` 1,000 pages at a time with a short pause between batches, until the freelist is empty. A file on another mode, every file created before this decision, is converted in place once: the job sets `auto_vacuum = INCREMENTAL` and runs `VACUUM`, with SQLite's temp directory set to the file's own `data/` directory and reset right after, and only when the workspace volume would keep a tenth of its size free after twice the live rows; otherwise it defers the conversion to a later run. While a write to one environment's file waits out its busy timeout and fails, the proxy pauses that environment's request log for a minute, or until the file at its path is replaced, so a long `VACUUM` stalls the proxy's single logging routine, which serves every Project, for at most one busy timeout a minute.**

## Considered Options

- **`auto_vacuum = FULL`.** Rejected: SQLite would move and truncate pages inside every commit that frees them, so each 1,000-row delete batch would hold the write lock longer, the lock the batching keeps short so the proxy's inserts do not wait. It also gives back space that the next day's traffic takes again, and fragments the file on every delete.
- **Rebuild an older file beside the original and rename it over.** Rejected: the rename gives the file a new inode while other SQLite clients still hold the old one. A proxy transaction still open on the old file writes `database.db-journal` by name, which a reader of the new file can then roll into it; the DB viewer keeps reading the old file until it restarts; and the copy has to carry every table and the `AUTOINCREMENT` sequence by hand. `VACUUM` keeps the inode, every table and the sequence.
- **A full `VACUUM` on every run.** Rejected: it copies every live row under the write lock each time, where incremental reclaiming moves only the freed pages.
- **Keep `NONE` and let new rows reuse the freed pages.** Rejected: the file never shrinks below its largest retention window, which is the reported problem.

## Consequences

- The one-time `VACUUM` holds the file's write lock while it copies the live rows. That environment's request log drops entries until the copy ends and the pause after it runs out; the requests themselves are unaffected.
- The one-time `VACUUM` needs free space on the workspace volume for about twice the live rows: its temp copy and the rollback journal, both beside the file. The volume backs every Project, so the job converts a file only when a tenth of the volume stays free on top of that; a file whose conversion does not fit, or fails, keeps its old mode with a warning and is tried again on the job's next run, and the deletes before it still hold and are counted.
- SQLite's temp directory is a setting of the whole backend process, so while a conversion runs, another SQLite query in the backend that spills to disk writes its scratch file beside that request log.
- The job logs `netShrinkBytes`, the file's size before minus after. It is a net change: the proxy's inserts during the job can make it smaller than the space reclaimed, or negative.
