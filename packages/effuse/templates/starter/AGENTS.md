# AGENTS.md — Effuse Starter

> **Disambiguation:** **Effuse (`v0.x`/`1.0`)** is OpenAgents' greenfield **Effect `4.2.0` full-stack web framework** ("Laravel for Effect v4"), completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.

## Mandatory Engineering Rules

1. **Consult installed offline `@openagentsinc/effuse/docs` first via `node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs` — never guess APIs.**
   - Resolve the bundled `@openagentsinc/effuse/docs` directory offline before writing routes, models, workflows, or AI tools:
     ```sh
     node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs
     node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs documentation
     node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs routing
     ```
2. **Keep HTTP handlers resource-oriented (`index`, `show`, `create`, `store`, `edit`, `update`, `destroy`); extract sub-resources instead of custom verbs.**
   - Register CRUD resources via `router.resource("/chirps", chirpsHandler)`.
   - Model state transitions (e.g. pinning or archiving a chirp) as dedicated sub-resources (`/chirps/{chirp}/pin` -> `chirpPinHandler.store` / `destroy`), never ad-hoc verbs like `postPinChirp`.
3. **Use Effect `4.2.0` `Context.Service` + `Layer` + isomorphic `Effect.Schema`; zero process globals, zero React.**
   - Browser/client code imports ONLY `@openagentsinc/effuse` and `@openagentsinc/effuse/page` (`0` `node:*` or `@openagentsinc/effuse/server` imports).
   - Server code imports `@openagentsinc/effuse/server` and `@openagentsinc/effuse/ai`.
   - Full-stack pages use `EffusePage.define` (`effect/ui/html`, `"Psionic Sans"` for UI chrome, `"Psionic Mono"` for code/diffs/terminals, `"Log in"` never `"Sign in"`, USD credits `$10.00`).
4. **Test with `@openagentsinc/effuse/testing` (`DbTestLayer`, `QueueTestLayer`, `WorkflowTestLayer`, `MailTestLayer`, `AiTestLayer`, `VirtualClock`) and `@anomaly/tear`.**
   - Isolate database state with `DbTestLayer` (`RefreshDatabase`), verify background dispatches with `QueueTestLayer`, advance multi-day workflow sleeps instantaneously via `WorkflowTestLayer` + `VirtualClock`, and assert zero PII leaves the 34-field telemetry allowlist.
5. **100% of Google/Gemini cloud calls route strictly via `https://openagents.com/api/v1`.**
   - Configure `OPENAGENTS_API_BASE=https://openagents.com/api/v1` in `.env` when using OpenAgents Cloud AI models. Never call upstream vendor endpoints directly.

## Bundled Domain Skills (`.agents/skills/`)

| Skill | Focus |
| --- | --- |
| `writing-effuse-apps` | Offline `docs-path.mjs` resolver, subpath boundaries, `EffuseApp.define`, resource handlers |
| `effuse-pages-and-ssr` | React-free `EffusePage` SSR (`effect/ui/html`), `X-Effuse` visits, partial & deferred props |
| `effuse-services-and-layers` | `Context.Service`, `Layer.effect` / `Layer.scoped`, `Schema.TaggedError`, `Effect.Config` |
| `effuse-ai-agents` | `EffuseAiProvider`, `Agent.define`, `Tool.make`, `FinishReason::Length` safety, `ToolApproval` |
| `database-and-models` | SQLite/PG/MySQL, forward-only migrations, `english.tsv` inflector, `Model.define`, cursor pagination |
| `validation-and-auth` | Isomorphic `Effect.Schema` + regex-free `precognitive`, Session/Passkey/PAT guards, `/64` throttles |
| `queues-and-workflows` | `Job.define`, chains/batches, `uniqueFor` -> `Option<JobId>`, 5-table durable replay workflows |
| `testing-effuse-apps` | `@anomaly/tear` PBT & model tests, `DbTestLayer`, `QueueTestLayer`, `WorkflowTestLayer`, `VirtualClock` |
| `upgrading-effuse` | Lockstep version upgrades, forward-only `effuse migrate`, boot & client-purity checks |

## Commands

```sh
pnpm dev          # Start Effuse HTTP server + queue/workflow worker
pnpm check        # TypeScript strict check (tsc --noEmit)
pnpm test         # Run Vitest + @openagentsinc/effuse/testing suites
pnpm migrate      # Apply forward-only SQL migrations
```
