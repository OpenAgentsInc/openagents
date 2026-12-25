# Directory Structure & Subpath Isolation

A Coalesce application organizes full-stack server logic, shared `Effect.Schema` contracts, `@openagentsinc/ui` views, optional `#authority` Coax modules, and offline coding-agent skills under one deterministic TypeScript + Vite Plus (`vp`) workspace.

## Canonical Starter Layout

```text
my-coalesce-app/
├── AGENTS.md                        # Coding-agent rules (resource handlers, offline docs first)
├── CLAUDE.md                        # Mirror pointer to AGENTS.md
├── .agents/
│   └── skills/                      # 9 bundled domain skills + offline docs-path.mjs
│       ├── writing-coalesce-apps/
│       │   ├── SKILL.md
│       │   └── scripts/docs-path.mjs
│       ├── coalesce-ui-and-gpu/
│       ├── coax-authority-and-shaders/
│       ├── psionic-3tier-ml/
│       ├── database-and-models/
│       ├── validation-and-auth/
│       ├── queues-and-workflows/
│       ├── testing-coalesce-apps/
│       └── upgrading-coalesce/
├── app/
│   ├── app.ts                       # CoalesceApp.define(...) root composition
│   ├── handlers/                    # Resource-oriented handlers (posts.ts, postComments.ts)
│   ├── models/                      # Model.define(...) + relationships
│   ├── policies/                    # Policy.define(...) authorization rules
│   ├── jobs/                        # Job.define(...) background tasks
│   ├── workflows/                   # Workflow.define(...) 5-table durable workflows
│   ├── agents/                      # Agent.define(...) + Tool.make(...) Psionic AI agents
│   ├── mail/                        # Mailable.define(...) templates
│   └── notifications/               # Notification.define(...) multi-channel alerts
├── shared/
│   └── schemas/                     # Isomorphic Effect.Schema inputs & page props (0 server imports!)
├── client/
│   ├── entry.ts                     # CoalescePage client hydration + applyColorTheme("psionic")
│   ├── pages/                       # @openagentsinc/ui Html.H<Msg> views & <GpuCanvas> surfaces
│   └── shaders/                     # Optional .coax single-source WGSL/Metal/SPIR-V shaders
├── database/
│   ├── migrations/                  # Forward-only timestamped migrations
│   └── factories/                   # Factory.define(...) + deterministic Faker builders
├── routes/
│   ├── web.ts                       # Browser SSR + Precognitive form routes
│   ├── api.ts                       # JSON / PAT / OA3E API routes
│   └── channels.ts                  # Typed public, private, and presence realtime channels
├── public/                          # Static assets served via openInRoot / O_NOFOLLOW
└── tests/                           # Vitest + @anomaly/tear (*.pbt.test.ts, *.tear.ts) suites
```

## Strict Client/Server Subpath Isolation

Coalesce enforces an unbreakable compile-time and bundler boundary between client-safe code and backend infrastructure:

1. **`@openagentsinc/coalesce` (Client & Isomorphic Root):** Exports `PsionicService`, `CoalesceHostPort`, `CoalesceBinaryPort`, `CoalesceSurfacePort`, `ZeratulWorkbenchModel`, and `CoalesceTearTestLayer`. Contains **zero** `node:*`, SQL, Redis, S3, or `@openagentsinc/coalesce/server` imports, making it safe inside browsers, `WKWebView`, Android `WebView`, and `PMU1` OTA bundles.
2. **`@openagentsinc/coalesce/server` (Server Only):** Exports `CoalesceApp`, `HttpKernel`, `Db`, `Model`, `Migrations`, `Queue`, `Workflow`, `Auth`, `Policy`, `RateLimit`, `Mail`, `Storage`, `Cache`, and `Telemetry`. Never import `@openagentsinc/coalesce/server` inside `shared/` or `client/`—the Vite Plus client build and `coalesce bridge:check` reject any server import reaching client chunks (`0` server bytes in client bundles).
3. **`shared/schemas/` (Isomorphic Contracts):** Place `Effect.Schema` request schemas and `CoalescePage` prop schemas in `shared/schemas/` so both `precognitive(schema)` on the server and live form validation in `client/pages/` share a single source of truth.

```ts
// shared/schemas/post.ts — Safe in both server handlers and browser bundles
import { Schema } from "effect"

export const StorePostInput = Schema.Struct({
  title: Schema.String.pipe(Schema.minLength(3), Schema.maxLength(120)),
  body: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(10_000))
})
export type StorePostInput = typeof StorePostInput.Type
```

```ts
// app/handlers/posts.ts — Server-only handler importing the shared schema
import { Effect } from "effect"
import { ResourceHandler, validateInput } from "@openagentsinc/coalesce/server"
import { StorePostInput } from "../../shared/schemas/post.js"

export const postsHandler = ResourceHandler.make({
  store: (ctx) =>
    Effect.gen(function* () {
      const input = yield* validateInput(StorePostInput, ctx.body)
      return yield* ctx.redirect("/posts", { status: 303, flash: { saved: input.title } })
    })
})
```

## Resolving Bundled Offline Documentation (`docs-path.mjs`)

Every starter repository includes `.agents/skills/writing-coalesce-apps/scripts/docs-path.mjs`, which resolves the exact installed `node_modules/@openagentsinc/coalesce/docs/` and `node_modules/@openagentsinc/ui/docs/` directories offline without network access. Run `coalesce docs <topic> --json` or invoke `node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs` before implementing routes, migrations, workflows, or shaders so every signature matches your installed package version.

See [Resource Handlers](./handlers.md) for structuring `app/handlers/` around RESTful nouns and [Configuration](./configuration.md) for wiring environment variables.
