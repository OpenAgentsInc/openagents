# Upgrade & 2-Layer Migration Guide (`0.1.0` -> `0.2.0`)

Coalesce `0.2.0` extracts the pure Effect `4.2.0` full-stack web framework into **Layer 1 (`@openagentsinc/effuse`)** while keeping **Layer 2 (`@openagentsinc/coalesce`)** focused on `@openagentsinc/ui` + Tier 1–3 GPU surfaces, `#authority` Coax + `PMU1` OTA, and 3-tier `PsionicService` ML + native shells.

## `0.1.0` -> `0.2.0` `Effuse <- Coalesce` 2-Layer Split

| Surface | Pure-Web Apps (`@openagentsinc/effuse`) | Full Coalesce Apps (`@openagentsinc/coalesce`) |
| --- | --- | --- |
| **Application Bootstrap** | `EffuseApp.define` (`@openagentsinc/effuse/server`) | `CoalesceApp.define` (`@openagentsinc/coalesce/server`) wrapping `EffuseApp.define` |
| **SSR & Client Visits** | `EffusePage.define` (`__EFFUSE_PAGE__`, `X-Effuse`) | `CoalescePage.define` (`__COALESCE_PAGE__`, `X-Coalesce`, `defaultTheme: "psionic"`) |
| **SQL Migrations & Coax** | `Migration.define` + `Migrations.run` (`_effuse_migrations`) | Re-exports `Migration` / `Migrations` + adds `verifyCoaxPersistedCompat` (`coax compat`) |
| **AI & Agent Loop** | `Agent.define` + `EffuseAiProvider` (`@openagentsinc/effuse/ai`) | Re-exports `@openagentsinc/effuse/ai` + adds `makePsionicEffuseAiLayer`, `embedWithPsionic`, and `classifyOrCompleteWithZealot` |
| **Testing & Virtual Time** | `*TestLayer` + `VirtualClock` (`@openagentsinc/effuse/testing`) | Re-exports `*TestLayer` + adds `CoalesceTearTestLayer` and Coax-synchronized `SimClock` |
| **CLI** | `effuse` (`@openagentsinc/effuse-cli`) | `coalesce` (`@openagentsinc/coalesce-cli`) delegating web/db/workflow commands to `effuse-cli` + `bridge:check` and `ota:sign` |

Existing Coalesce imports (`CoalesceApp`, `CoalescePage`, `CoalesceResponse`, `CoalesceRouter`, `PsionicAiError`, `PsionicAiProvider`, `SimClock`, `CoalesceTearTestLayer`) remain 100% backwards-compatible via Layer-2 re-exports and aliases.

## Step-by-Step Upgrade Checklist

### 1. Update Dependencies & Consult Offline Docs

Ensure `package.json` includes `@openagentsinc/effuse`, `@openagentsinc/coalesce`, `@openagentsinc/ui`, and `effect` (`^4.2.0`), then resolve offline docs locally:

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui
```

### 2. Verify Client Purity, Types & Bridge Parity

```sh
pnpm check
coalesce bridge:check
pnpm audit:wordiness:check && pnpm design:lint:check
```

- `coalesce bridge:check` verifies `0` `@openagentsinc/effuse/server` or `@openagentsinc/coalesce/server` imports leak into `client/` or `shared/` and validates all `49` `COALESCE_CONTROL_RPC_METHODS` + `CSHM` constants.

### 3. Verify `#persisted` Coax Surface & `PSB1` Continuation Handoff

```sh
./vendor/coax/coax/bin/coax compat config/production.surface app/native/state.coax
coalesce migrate --pretend
```

```ts
import { decodePsb1Snapshot, encodePsb1Snapshot } from "@openagentsinc/coalesce"
import { Effect } from "effect"

export const verifyContinuationUpgrade = (runtimeFingerprint: string) =>
  Effect.gen(function* () {
    const bytes = encodePsb1Snapshot({
      schemaVersion: 1,
      runtimeFingerprint,
      composerDraft: "Draft preserved across 0.2.0 OTA",
      scrollOffsetPt: 420,
      isFollowingTail: false
    })
    return yield* decodePsb1Snapshot(bytes, runtimeFingerprint)
  })
```

See [Deployment](../../effuse/docs/deployment.md) and [Testing Coalesce Apps](./testing-coalesce.md) to complete your rollout verification.
