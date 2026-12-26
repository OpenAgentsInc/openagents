---
name: database-and-models
description: Configure SQLite/PostgreSQL/MySQL connections, forward-only migrations, schema dumps, table pluralization, Model relationships, composite cursor pagination, and Model factories in Effuse.
---

# Database, Migrations & Models

Read the offline data guides before writing migrations, models, or queries:

```sh
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs database
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs migrations
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs models
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs model-relationships
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs queries
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs pagination
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs factories
```

## Key Data Layer Rules

1. **Connections & Transactions (`db.ts`)**:
   - Supports `sqlite` (`node:sqlite` with `BEGIN IMMEDIATE` on writable transactions), `postgres` (PostgreSQL + `pgvector`), and `mysql` (MySQL/MariaDB).
   - Idle connections (`>= 1_000 ms`) ping before reuse and retry `1x` on lost connection — strictly skipped inside active transactions and open cursors.
   - Read/write replica routing pins `fresh()`, `refresh()`, row locks, and pivot writes to the primary writer and enables sticky-writer routing after writes.
   - Use `db.observeTransaction` to react to `"committed" | "rolled_back" | "unknown"` outcomes cleanly.
2. **Forward-Only Migrations (`migrations.ts`)**:
   - Migrations are strictly forward-only (`up`), verified with `effuse migrate` and `effuse migrate:fresh`. Never mutate already-applied migration files.
3. **Deterministic Inflector (`inflector.ts`)**:
   - Table names follow `tableName(modelName)` backed by `@openagentsinc/effuse/data/english.tsv` (`plural`, `singular`, `tableName`).
4. **Models, Eager Loading & Pagination (`model.ts`, `pagination.ts`)**:
   - Define typed models with `Model.define("Chirp", { table, schema, relations })`.
   - Prevent N+1 queries with `with`, `withWhere`, `withRequired`, `withRequiredWhere`, `withCountWhere`, and `loadWhere`.
   - Prefer composite row-comparison `cursorPaginate` (`(created_at, id) < (?, ?)`) on feeds; all model timestamps serialize as ISO-8601 UTC strings.
5. **Factories & Isolated Tests (`factory.ts`)**:
   - Build test fixtures with `Factory.define` + seeded deterministic `Faker` and isolate every test with `DbTestLayer` (`RefreshDatabase`).
