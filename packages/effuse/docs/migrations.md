# Forward-Only Migrations

Effuse enforces **forward-only schema migrations** (`migrations.ts` in `@openagentsinc/effuse/server`) protected by advisory writer locks and SHA-256 migration checksums.

## Why Forward-Only Migrations?

Traditional `up()` / `down()` migration pairs create a dangerous illusion in production:
- Rolling back a `DROP COLUMN` or data backfill cannot recover deleted rows.
- During rolling multi-replica deploys, running `down()` while older pods serve traffic breaks live queries immediately.

In Effuse, every migration defines a single forward `up` step. Schema changes roll forward using expand-and-contract steps:
1. Add nullable or defaulted columns/tables (`0002_add_pinned_at_to_chirps.ts`).
2. Deploy application code writing both representations.
3. Backfill historical rows idempotently.
4. Drop retired columns in a subsequent release once zero replicas reference them.

For local development and ephemeral CI verification, `effuse migrate:fresh` resets and replays the full schema cleanly.

## Defining Migrations (`Migration.define`)

```ts
import { Migration, type MigrationDefinition } from "@openagentsinc/effuse/server"

export const createProjectsTable: MigrationDefinition = Migration.define({
  id: "0001_create_projects_table",
  up: (schema) =>
    schema.createTable("projects", (t) => {
      t.string("id", 36).primary()
      t.string("organization_id", 36).notNull().index()
      t.string("slug", 64).notNull().unique()
      t.integer("budget_usd_cents").notNull().default(1_000) // $10.00 USD
      t.json("settings").notNull().default("{}")
      t.vector("summary_embedding", 768).nullable() // pgvector column (BLOB in SQLite)
      t.timestampsUtc()
      t.compositeIndex("idx_projects_created_cursor", [
        { column: "created_at", direction: "desc" },
        { column: "id", direction: "desc" }
      ])
    })
})
```

## Running Migrations & Schema Dumps

| CLI Command | Programmatic API | Behavior |
| --- | --- | --- |
| `effuse migrate` | `Migrations.run(migrations, opts)` | Acquires an advisory migration lock on the writer, applies pending migrations in lexicographic ID order, verifies SHA-256 checksums of already-applied steps, and records batch metadata. |
| `effuse migrate --json` | — | Single-line JSON receipt (`{ ok, applied, batch, durationMs }`) for coding agents and CI pipelines. |
| `effuse migrate:fresh` | `Migrations.fresh(migrations, opts)` | Drops all tables (refused when `APP_ENV === "production"` unless `--force` is passed explicitly in ephemeral CI) and replays from `database/schema/schema.sql` + pending migrations. |
| `Migrations.dumpSchema` | `Migrations.dumpSchema(opts)` | Squashes historical applied migrations into `database/schema/schema.sql` so new environments and `RefreshDatabase` tests boot in milliseconds. |

## Checksum Verification & Production Guard

Effuse computes a deterministic SHA-256 digest of each migration definition when recording it in the migration ledger. If an already-applied migration is mutated after shipping, `Migrations.run` detects the checksum drift immediately—ensuring every environment shares an identical schema history.

```ts
import { Effect } from "effect"
import { makeDbLayer, Migrations } from "@openagentsinc/effuse/server"
import { createProjectsTable } from "./0001_create_projects_table.js"

export const applyProjectMigrations = Effect.gen(function* () {
  const result = yield* Migrations.run([createProjectsTable], {
    env: "staging"
  })
  return result.applied
}).pipe(
  Effect.provide(
    makeDbLayer({
      dialect: "sqlite",
      writeUrl: "sqlite::memory:"
    })
  )
)
```

See [Database Connections](./database.md) for writer connection configuration and [Upgrade Guide](./upgrade.md) for rolling deploy workflows.
