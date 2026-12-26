---
name: database-and-models
description: Configure SQLite/PostgreSQL/MySQL connections, forward-only migrations, schema dumps, table pluralization, Model relationships, composite cursor pagination, and Model factories in Coalesce.
---

# Database, Migrations & Models

Read the offline data guides before writing migrations, models, or queries:

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse database
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse migrations
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse models
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse model-relationships
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse queries
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse pagination
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse factories
```

## Key Data Layer Rules

1. **Connections & Transactions (`db.ts`)**:
   - Supports `sqlite` (`node:sqlite` with `BEGIN IMMEDIATE` on writable transactions), `pg` (PostgreSQL + `pgvector`), and `mysql` (MySQL/MariaDB).
   - Idle connections (`>= 1_000 ms`) ping before reuse and retry `1x` on lost connection — strictly skipped inside active transactions and open cursors.
   - Read/write replica routing pins `fresh()`, `refresh()`, row locks, and pivot writes to the primary writer and enables sticky-writer routing after writes.
   - Use `db.observeTransaction` to react to `"committed" | "rolled_back" | "unknown"` outcomes cleanly.
2. **Forward-Only Migrations (`migrations.ts`)**:
   - Migrations are forward-only (`up` + `schema:dump` to `database/schema/schema.sql`), verified with `migrate`, `migrate:fresh`, and `verifyCoaxPersistedCompat`.
3. **Deterministic Inflector (`inflector.ts`)**:
   - Table names follow `tableName(modelName)` backed by the canonical `english.tsv` irregular/uncountable lexicon (`plural`, `singular`, `tableName`).
4. **Models, Eager Loading & Pagination (`model.ts`, `pagination.ts`)**:
   - Define typed models with `Model.define({ name, table, schema, relations })`.
   - Prevent N+1 queries with `with`, `withWhere`, `withRequired`, `withRequiredWhere`, `withCountWhere`, and `loadWhere`.
   - Use `eqIfSome` / `containsIfSome` for `Option`-typed filter parameters and `whereVectorSimilarTo` for `pgvector` `<=>` cosine/inner-product search.
   - Prefer composite row-comparison `cursorPaginate` (`(created_at, id) < (?, ?)`) on feeds and high-offset tables; all model timestamps serialize as consistent ISO-8601 UTC strings.
5. **Factories & Isolated Tests (`factory.ts`)**:
   - Build test fixtures with `Factory.define` + seeded deterministic `Faker` and isolate every test with `DbTestLayer` (`RefreshDatabase`).
