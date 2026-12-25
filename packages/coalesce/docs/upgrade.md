# Upgrade Guide

Coalesce ships version-matched offline documentation, persisted-state compatibility verifiers (`coax compat`), and `PSB1` continuation watermarks so upgrading `@openagentsinc/coalesce` and `@openagentsinc/ui` is mechanical and verifiable for both human engineers and coding agents.

## Step-by-Step Upgrade Workflow

### 1. Bump Packages in Lockstep & Refresh Offline Docs
Always upgrade `@openagentsinc/coalesce`, `@openagentsinc/ui`, and `effect` (`^4.2.0`) together in `package.json`, then resolve the newly installed offline docs tree before editing application code:

```sh
pnpm up @openagentsinc/coalesce @openagentsinc/ui
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs
```

Reading `node_modules/@openagentsinc/coalesce/docs/upgrade.md` and `documentation.md` directly from disk ensures coding agents see the exact signatures of your installed version.

### 2. Run Static Type, Subpath & Bridge Gates

```sh
pnpm typecheck
coalesce bridge:check
pnpm audit:wordiness:check && pnpm design:lint:check
```

- `pnpm typecheck` surfaces any changed `Effect.Schema` or `Context.Service` signatures across handlers, models, policies, and pages.
- `coalesce bridge:check` verifies `0` `@openagentsinc/coalesce/server` imports leak into `shared/` or `client/` and confirms all host RPC invocations match `COALESCE_CONTROL_RPC_METHODS`.
- `pnpm audit:wordiness:check && pnpm design:lint:check` verifies Darklit/Psionic/Arcade `--oa-*` token cascade rules, `Psionic Sans` + `Psionic Mono` font purity, and UI word budgets (`<= 35` words per `InspectorCard`).

### 3. Verify `#persisted` State & Forward-Only Migrations

If your application defines Coax `#persisted` structs or custom `PSB1` snapshots, verify binary compatibility against your currently deployed surface manifest:

```sh
./vendor/coax/coax/bin/coax compat config/production.surface app/native/state.coax
coalesce migrate --pretend
```

Remember: never edit already-shipped migration files in `database/migrations/`—append a new forward-only migration instead.

## Migrating from `@openagentsinc/coalesce@0.1.x` (Waves C0–C7) to Full-Stack Coalesce (Waves C8–C13)

| Area | `0.1.x` (Waves C0–C7) | Full-Stack Coalesce (Waves C8–C13) | Migration Action |
| --- | --- | --- | --- |
| Client / Bridge Imports | `@openagentsinc/coalesce` | Unchanged (`@openagentsinc/coalesce`) | Zero changes required for `PsionicService`, `CoalesceHostPort`, `CoalesceBinaryPort`, `CoalesceSurfacePort`, or `CoalesceTearTestLayer`. |
| Backend HTTP, DB & Workflows | Custom per-app HTTP/SQL glue | `@openagentsinc/coalesce/server` | Adopt `CoalesceApp.define`, `router.resource`, `precognitive(schema)`, `Model.define`, and 5-table `Workflow.define`. |
| Multi-Step AI & Tool Loops | Manual provider loops | `@openagentsinc/coalesce/ai` | Migrate loops to `Agent.define` + `Tool.make` to gain automatic P0 `FinishReason::Length` truncated tool-call drop and workflow resume re-authorization. |
| SSR & Color Theme Default | Custom HTML shells | `CoalescePage.define` (`defaultTheme: "psionic"`) | Render views with `CoalescePage.define` using `Psionic Sans` + `Psionic Mono` and USD credit formatting (`$10.00`). |
| Telemetry Attribution | Custom span filtering | `EXPORTED_FIELDS` (`34` fields) | Route OTel exporters through `Telemetry` and add `tracingPolicy.test.ts` (`15` planted PII canaries). |

## Safe Rollout of `PSB1` & `PMU1` Updates

When upgrading client bundles delivered via `PMU1` OTA:
- If `schemaWatermark` (`PMU1_WIRE_SCHEMA`) and `runtimeFingerprint` match the installed native shell, `decodePsb1Snapshot` restores active `composerDraft` and `scrollOffsetPt` seamlessly.
- If a release introduces a new native RPC or bumps `runtimeFingerprint`, publish a native App Store / Play Store / Desktop build; `decodePsb1Snapshot` returns `"psb1_fingerprint_mismatch"` cleanly on mismatched snapshots and boots a fresh session state without crashing, backed by `PMU1`'s 2-strike (`30,000` ms) automatic rollback.

```ts
import { Effect } from "effect"
import { decodePsb1Snapshot, encodePsb1Snapshot } from "@openagentsinc/coalesce"

export const verifyContinuationUpgrade = (runtimeFingerprint: string) =>
  Effect.gen(function* () {
    const bytes = encodePsb1Snapshot({
      schemaVersion: 1,
      runtimeFingerprint,
      composerDraft: "Draft preserved across OTA",
      scrollOffsetPt: 420,
      isFollowingTail: false
    })
    return yield* decodePsb1Snapshot(bytes, runtimeFingerprint)
  })
```

See [Deployment](./deployment.md) and [Testing](./testing.md) to complete your upgrade verification run.
