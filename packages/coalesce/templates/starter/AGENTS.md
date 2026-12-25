# AGENTS.md — Coalesce Starter

## Mandatory Engineering Rules

1. **Always consult the installed offline `docs/` first (`node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs`) — never guess APIs from Laravel PHP or React/Inertia.**
   - Resolve the bundled `@openagentsinc/coalesce/docs` directory offline:
     ```sh
     node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs
     node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs documentation
     node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui documentation
     ```
2. **Keep HTTP handlers resource-oriented (`index`, `show`, `create`, `store`, `edit`, `update`, `destroy`); extract sub-resources instead of custom verbs.**
   - Register CRUD resources via `router.resource("/chirps", chirpsHandler)`.
   - Model state transitions (e.g. pinning or archiving a chirp) as dedicated sub-resources (`/chirps/{chirp}/pin` -> `chirpPinHandler.store` / `destroy`), never ad-hoc verbs like `postPinChirp`.
3. **Use Effect 4.2.0 `Context.Service` + `Layer` + isomorphic `Effect.Schema`; zero process globals, zero `AsyncLocalStorage`, zero React.**
   - Client/browser bundles import ONLY `@openagentsinc/coalesce` and `@openagentsinc/ui` (zero `node:*` or `@openagentsinc/coalesce/server` imports).
   - Server code imports `@openagentsinc/coalesce/server` and `@openagentsinc/coalesce/ai`.
   - Full-stack pages use `CoalescePage.define` (`effect/ui/html` + `@openagentsinc/ui`, default theme `"psionic"`, `Psionic Sans` for chrome, `Psionic Mono` strictly for code/diffs/terminals, `"Log in"` never `"Sign in"`, crisp copy budgets `<= 35` words per inspector).
4. **Test with `@openagentsinc/coalesce/testing` (`CoalesceTearTestLayer`, `DbTestLayer`, `WorkflowTestLayer`, `AiTestLayer`) and `@anomaly/tear`.**
   - Isolate database state with `DbTestLayer` (`RefreshDatabase`), verify background dispatches with `QueueTestLayer`, advance multi-day workflow sleeps instantaneously via `WorkflowTestLayer` + `SimClock` (`app.travel("3 days")`), and assert zero PII leaves the 34-field telemetry allowlist.
5. **100% of Google/Gemini cloud calls route strictly via `https://openagents.com/api/v1`.**
   - Configure `OPENAGENTS_API_BASE=https://openagents.com/api/v1` in `.env`. Never call upstream vendor endpoints directly.

## Bundled Domain Skills (`.agents/skills/`)

| Skill | Focus |
| --- | --- |
| `writing-coalesce-apps` | Offline `docs-path.mjs` resolver, subpath boundaries, `CoalesceApp.define`, resource handlers |
| `coalesce-ui-and-gpu` | React-free `CoalescePage` SSR, `psionic`/`darklit`/`arcade` themes, Tier 1–3 `<GpuCanvas>` |
| `coax-authority-and-shaders` | `#authority` policy kernels, `#service`/`#layer`/`#provide`, `CSHM`/`PMU1`, `.wgsl`/`.metal`/`.spv` |
| `psionic-3tier-ml` | `LocalOnDevice` / `PairedHost` / `OpenAgentsCloud`, `Agent.define`, `FinishReason::Length` safety |
| `database-and-models` | SQLite/PG/MySQL, forward-only migrations, `english.tsv` inflector, `Model.define`, cursor pagination |
| `validation-and-auth` | Isomorphic `Effect.Schema` + regex-free `precognitive`, Session/Passkey/`OA3E`/PAT guards, `/64` throttles |
| `queues-and-workflows` | `Job.define`, chains/batches, `uniqueFor` -> `Option<JobId>`, 5-table durable replay workflows |
| `testing-coalesce-apps` | `@anomaly/tear` PBT & model tests, `DbTestLayer`, `QueueTestLayer`, `WorkflowTestLayer`, `AiTestLayer` |
| `upgrading-coalesce` | Lockstep version upgrades, forward-only `coalesce migrate`, `verifyCoaxPersistedCompat` |

## Commands

```sh
pnpm dev          # Start Vite Plus + Coalesce dev server
pnpm check        # TypeScript strict check
pnpm test         # Run Vitest + @anomaly/tear suites
pnpm build        # Build client assets and server bundle
```
