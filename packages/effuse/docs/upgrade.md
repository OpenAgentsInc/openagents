# Upgrade Guide

Effuse ships version-matched offline documentation inside `@openagentsinc/effuse/docs` so upgrading `@openagentsinc/effuse`, `@openagentsinc/effuse-cli`, and `effect` is mechanical and verifiable for both human engineers and coding agents.

## Step-by-Step Upgrade Workflow

### 1. Bump Packages in Lockstep & Refresh Offline Docs
Always upgrade `@openagentsinc/effuse`, `@openagentsinc/effuse-cli`, and `effect` (`^4.2.0`) together in `package.json`, then resolve the newly installed offline docs directory before editing application code:

```sh
pnpm up @openagentsinc/effuse @openagentsinc/effuse-cli effect
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs
effuse docs upgrade
```

Reading `node_modules/@openagentsinc/effuse/docs/upgrade.md` and `documentation.md` directly from disk ensures coding agents see the exact signatures of your installed version rather than stale training cutoffs.

### 2. Sync `.agents/skills/*` & Verify Type Signatures

```sh
pnpm check
effuse route:list --json
effuse workflow:list --json
effuse event:list --json
```

- `pnpm check` (`tsc --noEmit`) surfaces any changed `Effect.Schema` or `Context.Service` signatures across handlers, models, policies, workflows, AI tools, and pages.
- `effuse route:list --json` triggers upfront `EffuseApp.define` boot validation (`0` `EffuseBootValidationError` issues).
- Verify browser entrypoints import only `@openagentsinc/effuse` and `@openagentsinc/effuse/page` (`0` server imports).

### 3. Verify Forward-Only Migrations & In-Flight Workflows

```sh
effuse migrate --pretend --json
```

- Never edit already-shipped migration files in `database/migrations/`—append a new forward-only migration instead so SHA-256 migration checksums remain intact across staging and production.
- Keep the 5 durable workflow tables (`workflow_runs`, `workflow_steps`, `workflow_waits`, `workflow_tokens`, `workflow_inbox`) and existing `run.step(...)` keys backward-compatible while in-flight runs complete.

### 4. Run Deterministic Subsystem Tests

```sh
pnpm test
```

Verify all `DbTestLayer` (`RefreshDatabase`), `QueueTestLayer`, `WorkflowTestLayer`, `MailTestLayer`, `AiTestLayer`, and `VirtualClock` tests pass before deploying.

```ts
import { Effect } from "effect"
import { app } from "./bootstrap/app.js"

export const verifyBootContract = Effect.gen(function* () {
  const booted = yield* app.boot()
  return {
    name: booted.name,
    routes: booted.listRoutes().length,
    workflows: booted.listWorkflows().length,
    events: booted.listEvents().length
  }
})
```

See [Deployment](./deployment.md) and [Testing with Subsystem Layers & `VirtualClock`](./testing.md) to complete your upgrade rollout.
