---
name: sqlite
description: The App's own SQLite database via Node 24's built-in node:sqlite — migrations, the DatabaseService API, transactions, upserts, full-text search (FTS5), JSON and window functions. Use for any data model change, schema work, or SQL query against the App's database.
---

# SQLite

The app uses Node 24's built-in `node:sqlite` (`DatabaseSync`). Synchronous API, zero dependencies, no native compile step. Imported as `import { DatabaseSync } from "node:sqlite"`. Database file is at `data/app.db`.

The platform's two read-only databases — the request log (`/workspace/data/database.db`) and inbound Events (`/workspace/data/external-services.db`) — are different files with a different owner: the `platform` skill has their rules, and each External Service's `service-<slug>` skill has the `data` of its Events and its queries.

## DatabaseService API

Inject it through the constructor in any NestJS service; read `backend/src/items/items.service.ts` for the injection and a use of every method below.

### Methods — complete reference (do not invent methods not listed here)

| Method | Returns | Use for |
|---|---|---|
| `queryAll<T>(sql, params?)` | `T[]` | SELECT multiple rows |
| `queryOne<T>(sql, params?)` | `T \| undefined` | SELECT single row |
| `run(sql, params?)` | `{ changes, lastInsertRowid }` | INSERT, UPDATE, DELETE |
| `exec(sql)` | `void` | Raw SQL (DDL, multiple statements) |

## Creating tables — migrations

Create `.sql` files in `backend/src/migrations/`:

```
backend/src/migrations/
  001_create_items.sql     ← existing (do not modify)
  002_create_tasks.sql     ← your new migration
  003_add_categories.sql   ← another migration
```

### Rules

- Files run in alphabetical order, each only once
- Migrations run **automatically on every boot** (dev and production), each in its **own transaction** (the whole file commits, or rolls back on error). Once a migration has run it is recorded and skipped forever.
- Migrations are forward-only — the `platform` skill (§What Publish carries).
- **Never modify the existing `items` table** — create your own tables
- Naming: `NNN_description.sql`

### Migration template

Read `backend/src/migrations/001_create_items.sql` for the shape: `INTEGER PRIMARY KEY AUTOINCREMENT` ids and `TEXT` timestamps defaulting to `datetime('now')`.

### Common patterns

Index every foreign key column (§Common mistakes); add a column with `ALTER TABLE ... ADD COLUMN` in a new migration.

### Data types

- `TEXT` — strings and dates. `datetime('now')` writes UTC as `YYYY-MM-DD HH:MM:SS` (no `T`, no offset); dates compare as text, so every value in a column uses that one form — a date the App writes itself goes through `datetime(?)` or is formatted the same way
- `INTEGER` — numbers, booleans (0/1)
- `REAL` — floating point
- `BLOB` — binary data

## Transactions (batch operations — 10-100x faster)

`DatabaseService.runMigrations` in `backend/src/database/database.service.ts` shows the shape: `exec("BEGIN")`, the writes, `exec("COMMIT")`, and `exec("ROLLBACK")` then rethrow in `catch`.

**Always** wrap in try/catch with ROLLBACK. Without it, a failed insert leaves the transaction open and blocks writes.

## UPSERT (insert or update)

`INSERT ... ON CONFLICT(key) DO UPDATE SET value = excluded.value` requires a UNIQUE constraint on the conflict column.

## Full-text search (FTS5)

Create an `fts5` virtual table in a migration, keep it in sync with `AFTER INSERT`, `AFTER DELETE` and `AFTER UPDATE` triggers on the source table, and search with `JOIN <table>_fts ON <table>.id = <table>_fts.rowid WHERE <table>_fts MATCH ? ORDER BY rank`.

## JSON support

Store JSON in a `TEXT` column and read it with `json_extract(column, '$.field')`.

## Window functions

SQLite supports `ROW_NUMBER()`, `RANK()` and aggregate `OVER (...)` windows.

## Common aggregate patterns

Group by day with `date(created_at)` and by month with `strftime('%Y-%m', created_at)`; both work because every date in a column uses the one text form (§Data types).

## Performance

- `PRAGMA journal_mode = TRUNCATE` — already set for CephFS compatibility
- `PRAGMA synchronous = FULL` — already set for durability; avoid long write transactions
- `CREATE INDEX idx_items_status ON items(status)` — always index columns used in WHERE/ORDER BY
- `EXPLAIN QUERY PLAN SELECT ...` — run to debug slow queries
- Wrap batch inserts in BEGIN/COMMIT (10-100x faster than individual inserts)
- Use `LIMIT` and `OFFSET` for pagination: `SELECT * FROM items ORDER BY id DESC LIMIT 20 OFFSET 40`

## Common mistakes

1. **Not indexing foreign keys** — SQLite doesn't auto-index FK columns. Always `CREATE INDEX idx_comments_task_id ON comments(task_id)`.
2. **Forgetting ROLLBACK** — if an error happens mid-transaction without ROLLBACK, the transaction stays open and blocks writes.
3. **Using `LIKE '%query%'` for search** — full table scan. Use FTS5 for text search.
