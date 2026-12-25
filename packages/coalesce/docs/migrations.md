# Forward-Only Migrations & `coax compat`

Coalesce enforces **forward-only schema migrations** (`migrations.ts` in `@openagentsinc/coalesce/server`) paired with compile-time **`coax compat`** verification for `#persisted` binary/state records.

## Why Forward-Only Migrations?

Traditional `up()` / `down()` migration pairs create a dangerous illusion in production:
- Rolling back a `DROP COLUMN` or data backfill cannot recover deleted rows.
- During rolling multi-replica deploys, running `down()` while older pods serve traffic breaks live queries immediately.

In Coalesce, every migration defines a single idempotent-safe `up` step. Schema changes roll forward using expand-and-contract steps (add nullable/defaulted column -> deploy application code -> backfill -> drop retired column in a later release), while local development resets cleanly via `migrate:fresh`.

## Defining Migrations (`Migration.define`)

```ts
import { Migration, type MigrationDefinition } from "@openagentsinc/coalesce/server"

export const createProjectsTable: MigrationDefinition = Migration.define({
  id: "2026_12_25_000100_create_projects_table",
  up: (schema) =>
    schema.createTable("projects", (t) => {
      t.string("id", 36).primary()
      t.string("organization_id", 36).notNull().index()
      t.string("slug", 64).notNull().unique()
      t.integer("budget_usd_cents").notNull().default(1_000) // $10.00 USD
      t.json("settings").notNull().default("{}")
      t.vector("summary_embedding", 768).nullable() // pgvector column (BLOB in SQLite)
      t.timestampsUtc()
    })
})
```

## Running Migrations & Schema Dumps

| CLI Command | Programmatic API | Behavior |
| --- | --- | --- |
| `coalesce migrate` | `Migrations.run(app)` | Acquires an advisory migration lock on the writer, applies pending migrations in lexicographic ID order, and records batch metadata in `schema_migrations`. |
| `coalesce migrate --json` | — | Single-line JSON output (`{ ok, applied, durationMs }`) for coding agents and CI pipelines. |
| `coalesce migrate:fresh` | `Migrations.fresh(app)` | Drops all tables (refused when `APP_ENV === "production"` unless explicitly unlocked in ephemeral CI) and replays from `database/schema.sql` + remaining migrations. |
| `coalesce schema:dump` | `Migrations.dumpSchema(app)` | Squashes historical applied migrations into `database/schema.sql` so new environments and `RefreshDatabase` tests boot in milliseconds. |

## Persisted Coax State Compatibility (`coax compat`)

When your application stores binary checkpoints, `PSB1` continuation snapshots, or durable C11/WASM state defined in Coax (`struct #persisted`), `verifyCoaxPersistedCompat` invokes `coax compat` to guarantee rolling-upgrade safety before deployment:

```coax
#authority;

WorkflowCheckpointV1 :: struct #persisted {
  schema_version: s32 = 1;
  run_seq: s64 = 0;
  spent_usd_cents: s64 = 0;
  // Appending a defaulted owned field is backwards-compatible under `coax compat`:
  retry_budget: s32 = 3;
}

checkpoint_is_valid :: (cp: WorkflowCheckpointV1) -> bool #export_c #pure {
  return cp.schema_version == 1 && cp.spent_usd_cents >= 0 && cp.retry_budget >= 0;
}

#test "default persisted checkpoint satisfies validity invariants" {
  cp := WorkflowCheckpointV1.{};
  #assert checkpoint_is_valid(cp);
}
```

`verifyCoaxPersistedCompat` enforces `coax.compat.v1` rules automatically in CI:
- **Permitted:** Appending new owned scalar/record fields with explicit default values at the tail of a `#persisted` struct.
- **Refused:** Removing, renaming, or reordering existing fields, changing field types or default values, changing union variants, or storing borrowed views (`[] u8`), `string` slices, or process-local `Handle(T)` values (`E0970`).

```ts
import { Effect } from "effect"
import { verifyCoaxPersistedCompat } from "@openagentsinc/coalesce/server"

export const checkReleaseCompat = verifyCoaxPersistedCompat({
  baselineSurfacePath: "runtime/local/coalesce/ota-surface.compat",
  candidateCoaxPath: "runtime/local/coalesce/ota-pmu1.coax"
})
void Effect
```

See [Database Connections](./database.md) for advisory locking and [Upgrade Guide](./upgrade.md) for rolling deploy workflows.
