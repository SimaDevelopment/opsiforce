# The request log is an incremental auto-vacuum file that the cleanup job shrinks

SQLite gives the pages of deleted rows to a freelist inside the file and never back to the disk unless the file is vacuumed. The request log, `data/database.db`, was created with SQLite's default `auto_vacuum = NONE` and only ever had rows deleted, so each file stayed the size of its busiest retention window: a Project with Full logging and heavy traffic kept a file of tens of gigabytes long after its rows were gone.

**The proxy creates the file with `auto_vacuum = INCREMENTAL`. After its deletes, the `request-log-cleanup` job runs `PRAGMA incremental_vacuum` 1,000 pages at a time with a short pause between batches, until the freelist is empty. A file still on another mode, every file created before this decision, is switched to `INCREMENTAL` and rebuilt with one full `VACUUM` on the job's next run; later runs only reclaim incrementally.**

## Considered Options

- **`auto_vacuum = FULL`.** Rejected: SQLite would move and truncate pages inside every commit that frees them, so each 1,000-row delete batch would hold the write lock longer, the lock the batching keeps short so the proxy's inserts do not wait. It also gives back space that the next day's traffic takes again, and fragments the file on every delete.
- **A full `VACUUM` on every run.** Rejected: it rebuilds the whole file under one exclusive lock and needs free disk for a copy of the live rows each time, where incremental reclaiming moves only the freed pages, in short batches.
- **Keep `NONE` and let new rows reuse the freed pages.** Rejected: the file never shrinks below its largest retention window, which is the reported problem.

## Consequences

- The one-time `VACUUM` of an existing file holds an exclusive lock for as long as it copies the live rows. The proxy's inserts wait up to their 5 s busy timeout and are then dropped, as for any failed write to the request log; the request itself is unaffected.
- The one-time `VACUUM` needs free disk for about the size of the live rows. When it fails, the job logs a warning for that environment and tries again on its next run; the deletes before it still hold.
- The job logs the bytes it reclaimed, next to the rows it deleted.
