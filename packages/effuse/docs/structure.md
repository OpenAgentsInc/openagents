# Directory Structure & Subpath Isolation

An Effuse application organizes backend HTTP handlers, shared `Effect.Schema` contracts, server-rendered `EffusePage` views, database migrations, durable workflows, AI agents, and offline coding-agent skills under one clean TypeScript workspace.

## Canonical Starter Layout

```text
my-effuse-app/
├── AGENTS.md                        # Coding-agent contract (offline docs first, resource handlers)
├── CLAUDE.md                        # Symlink -> AGENTS.md
├── .env.example                     # Environment variable template
├── .agents/
│   └── skills/                      # 9 bundled Effuse skills + offline docs-path.mjs
│       ├── writing-effuse-apps/
│       │   ├── SKILL.md
│       │   └── scripts/docs-path.mjs
│       ├── effuse-pages-and-ssr/
│       ├── effuse-services-and-layers/
│       ├── effuse-ai-agents/
│       ├── database-and-models/
│       ├── validation-and-auth/
│       ├── queues-and-workflows/
│       ├── testing-effuse-apps/
│       └── upgrading-effuse/
├── bootstrap/
│   └── app.ts                       # EffuseApp.define(...) root composition
├── src/
│   ├── handlers/                    # Resource-oriented HTTP handlers (chirps.ts)
│   ├── models/                      # Model.define(...) + Policy.define(...)
│   ├── routes/                      # web.ts, api.ts, channels.ts
│   ├── workflows/                   # Workflow.define(...) 5-table durable workflows
│   └── agents/                      # Agent.define(...) + Tool.make(...) AI agents
├── database/
│   └── migrations/                  # Forward-only migrations (0001_create_chirps.ts)
└── tests/                           # Vitest + @openagentsinc/effuse/testing suites
```

## Strict Client/Server Subpath Isolation

Effuse enforces a clean compile-time and bundler boundary between browser-safe modules and server infrastructure:

1. **`@openagentsinc/effuse` & `@openagentsinc/effuse/page` (Client & Isomorphic):** Contain **zero** `node:*`, SQL, Redis, S3, or `@openagentsinc/effuse/server` imports. Safe for browser bundles, desktop renderers, and edge runtimes.
2. **`@openagentsinc/effuse/server` (Server Only):** Exports `EffuseApp`, `HttpKernel`, `EffuseRouter`, `EffusePage`, `Db`, `Model`, `Migrations`, `Queue`, `Workflow`, `Auth`, `Guard`, `Policy`, `RateLimit`, `Mail`, `Notifications`, `Storage`, `Cache`, `Events`, `Localization`, and `Telemetry`. Never import `@openagentsinc/effuse/server` inside browser client entrypoints (`0` server bytes in client bundles).
3. **Isomorphic `Effect.Schema` Contracts:** Share input validation schemas and `EffusePage` prop schemas across client forms and server `precognitive(schema)` routes without duplicating validation logic.

```ts
// Shared schema — safe in both browser forms and server handlers
import { Schema } from "effect"

export const CreateChirpInput = Schema.Struct({
  body: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(280)))
})
export type CreateChirpInput = Schema.Schema.Type<typeof CreateChirpInput>
```

```ts
// src/handlers/chirps.ts — Server handler decoding the shared schema
import { Effect } from "effect"
import { EffuseResponse, type RequestContext, validateInput } from "@openagentsinc/effuse/server"
import { CreateChirpInput } from "../schemas/chirp.js"

export const storeChirp = Effect.fn("chirpsHandler.store")(function* (ctx: RequestContext) {
  const input = yield* validateInput(CreateChirpInput, ctx.body)
  if (ctx.wantsJson) {
    return EffuseResponse.json({ body: input.body }, { status: 201 })
  }
  return EffuseResponse.redirect("/chirps")
})
```

## Resolving Bundled Offline Documentation (`docs-path.mjs`)

Every Effuse starter project ships `.agents/skills/writing-effuse-apps/scripts/docs-path.mjs`, a zero-dependency Node script that resolves the installed `node_modules/@openagentsinc/effuse/docs` directory offline with zero network calls. Run `effuse docs <guide>` or `node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs` before implementing routes, models, workflows, or AI tools so every signature matches your installed framework version.

See [Resource Handlers & `EffusePage`](./handlers.md) for structuring `src/handlers/` around RESTful nouns and [Configuration](./configuration.md) for environment settings.
