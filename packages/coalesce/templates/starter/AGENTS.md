# AGENTS.md — Coalesce Starter

> **Disambiguation:** **Effuse (`v0.x`/`1.0`)** is OpenAgents' greenfield **Effect `4.2.0` full-stack web framework** ("Laravel for Effect v4"), completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.

## Mandatory Engineering Rules

1. **Always consult the installed offline `docs/` first (`node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs`) — never guess APIs from Laravel PHP or React/Inertia.**
   - Coalesce (**Layer 2**) composes atop `@openagentsinc/effuse` (**Layer 1**) and `@openagentsinc/ui`. Resolve all three bundled offline doc suites locally:
     ```sh
     node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs
     node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse routing
     node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui gpu-canvas
     ```
2. **Keep HTTP handlers resource-oriented (`index`, `show`, `create`, `store`, `edit`, `update`, `destroy`); extract sub-resources instead of custom verbs.**
   - Register CRUD resources via `router.resource("/chirps", chirpsHandler)`.
   - Model state transitions (e.g. pinning or archiving a chirp) as dedicated sub-resources (`/chirps/{chirp}/pin` -> `chirpPinHandler.store` / `destroy`), never ad-hoc verbs like `postPinChirp`.
3. **Use Effect 4.2.0 `Context.Service` + `Layer` + isomorphic `Effect.Schema`; zero process globals, zero `AsyncLocalStorage`, zero React.**
   - Client/browser bundles import ONLY `@openagentsinc/coalesce`, `@openagentsinc/effuse`, and `@openagentsinc/ui` (`0` `node:*`, `@openagentsinc/effuse/server`, or `@openagentsinc/coalesce/server` imports).
   - Server code imports `@openagentsinc/coalesce/server` (`CoalesceApp.define`, `CoalescePage.define`, `verifyCoaxPersistedCompat` + full `@openagentsinc/effuse/server`) and `@openagentsinc/coalesce/ai`.
   - Full-stack pages use `CoalescePage.define` (`effect/ui/html` + `@openagentsinc/ui`, default theme `"psionic"`, `Psionic Sans` for chrome, `Psionic Mono` strictly for code/diffs/terminals, `"Log in"` never `"Sign in"`, crisp copy budgets `<= 35` words per inspector, USD credit formatting `$10.00`).
4. **Test with `@openagentsinc/coalesce/testing` (`CoalesceTearTestLayer`, `SimClock`, `DbTestLayer`, `WorkflowTestLayer`, `AiTestLayer`) and `@anomaly/tear`.**
   - Isolate database state with `DbTestLayer` (`RefreshDatabase`), verify background dispatches with `QueueTestLayer`, advance multi-day workflow sleeps and Coax `coaxEpochMs` in lockstep via `SimClock` (`SimClock.travel("3 days")`), and assert zero PII leaves the 34-field telemetry allowlist.
5. **100% of Google/Gemini cloud calls route strictly via `https://openagents.com/api/v1`.**
   - Configure `OPENAGENTS_API_BASE=https://openagents.com/api/v1` in `.env`. Never call upstream vendor endpoints directly.

## Bundled Domain Skills (`.agents/skills/`)

| Skill | Focus |
| --- | --- |
| `writing-coalesce-apps` | Offline `docs-path.mjs` (`--effuse` / `--ui`), 2-layer subpath boundaries, `CoalesceApp.define`, resource handlers |
| `coalesce-ui-and-gpu` | React-free `CoalescePage` SSR, `psionic`/`darklit`/`arcade` themes, Tier 1–3 `<GpuCanvas>` |
| `coax-authority-and-shaders` | `#authority` policy kernels, `#service`/`#layer`/`#provide`, `CSHM`/`PMU1`, `.wgsl`/`.metal`/`.spv` |
| `psionic-3tier-ml` | `LocalOnDevice` / `PairedHost` / `OpenAgentsCloud`, `makePsionicEffuseAiLayer`, `FinishReason::Length` safety |
| `database-and-models` | SQLite/PG/MySQL, forward-only migrations, `english.tsv` inflector, `Model.define`, cursor pagination |
| `validation-and-auth` | Isomorphic `Effect.Schema` + regex-free `precognitive`, Session/Passkey/`OA3E`/PAT guards, `/64` throttles |
| `queues-and-workflows` | `Job.define`, chains/batches, `uniqueFor` -> `Option<JobId>`, 5-table durable replay workflows |
| `testing-coalesce-apps` | `@anomaly/tear` PBT & model tests, `CoalesceTearTestLayer`, `SimClock`, `DbTestLayer`, `WorkflowTestLayer` |
| `upgrading-coalesce` | `0.1.0` -> `0.2.0` `Effuse <- Coalesce` 2-layer upgrades, `coalesce migrate`, `verifyCoaxPersistedCompat` |

## Commands

```sh
pnpm dev          # Start Coalesce server, worker, Vite Plus, and shader watch
pnpm check        # TypeScript strict check
pnpm test         # Run Vitest + @anomaly/tear suites
pnpm build        # Build client assets and verify 0 server bytes in client
```
