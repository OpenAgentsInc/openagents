# 2-Layer Architecture (`Coalesce -> Effuse`)

Coalesce is structured as a strictly acyclic **2-layer Effect `4.2.0` architecture**:

1. **Layer 1 (`@openagentsinc/server-core`):** Standalone, zero-Coax, zero-native full-stack web framework (`EffuseApp.define`, `EffusePage` SSR, SQL/ORM, 5-table durable workflows, auth/policies, provider-agnostic `EffuseAiProvider`, and `VirtualClock`). Its sole runtime dependency is `"effect"`.
2. **Layer 2 (`@openagentsinc/coalesce`):** Composes directly atop `@openagentsinc/server-core` via `bootValidators` and `extraServicesLayer` without duplicating a single line of HTTP, SQL, queue, or workflow machinery.

## The Four Pillars of Coalesce

| Pillar | Modules | Guarantees |
| --- | --- | --- |
| **1. `@openagentsinc/server-core` Web Core** | `@openagentsinc/coalesce/server` -> `@openagentsinc/server-core/server` | Resource routing, regex-free `precognitive(schema)`, SQLite/PG/MySQL `Model`, 5-table durable `Workflow`, and 34-field PII-scrubbed `Telemetry`. |
| **2. `@openagentsinc/ui` + Tier 1–3 GPU** | `@openagentsinc/ui` + `CoalesceSurfacePort` | Dark-polarity `psionic`, `darklit`, and `arcade` themes (`Psionic Sans` + `Psionic Mono`), Tier 1 WebGPU `<GpuCanvas>`, Tier 2 native Metal/Vulkan underlays, and Tier 3 `120 Hz` `PureGpuSceneWebHost`. |
| **3. `#authority` Coax + Shaders** | `CoalesceHostPort` + `verifyCoaxPersistedCompat` + `runtime/local/coalesce/*.coax` | Root-only `Grant { via, capabilities }` verified against `COALESCE_CONTROL_RPC_METHODS`, `0`-mutant C11 admission kernels, `OA3E` v3 PQ E2EE, `PMU1` 2-strike OTA, and single-source `.coax` -> `.wgsl`/`.metal`/`.spv` shaders. |
| **4. 3-Tier `PsionicService` + Native Shells** | `PsionicService` + `makePsionicEffuseAiLayer` (`@openagentsinc/coalesce/ai`) | `LocalOnDevice` (`FeZealotQ8` `96M`, Parakeet, `PQ4A`) -> `PairedHost` -> `OpenAgentsCloud` (`https://openagents.com/api/v1`) plugged directly into `EffuseAiProvider`. |

## Composing `CoalesceApp.define` Atop `EffuseApp.define`

`CoalesceApp.define(...)` delegates HTTP routing, middleware, channels, and graceful `SIGTERM` drain (`20,000 ms`) to `EffuseApp.define(...)` while registering Coalesce's boot-time validators and merging `PsionicService` + `makePsionicEffuseAiLayer` into `app.serviceLayer`:

```ts
import { OPENAGENTS_CLOUD_API_V1_BASE, PsionicService } from "@openagentsinc/coalesce"
import { CoalesceApp, CoalescePage } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const WorkbenchPage = CoalescePage.define({
  component: "WorkbenchPage",
  theme: "psionic",
  propsSchema: Schema.Struct({
    activeTier: Schema.String,
    balanceFormatted: Schema.String
  }),
  render: (h, props) =>
    h.main.class("oa-page").children(
      h.h1.children("Workbench"),
      h.p.children(`${props.activeTier} · ${props.balanceFormatted}`)
    )
})

export const app = CoalesceApp.define({
  name: "psionic-workbench",
  grants: [
    {
      via: ["bootstrap/app.ts", "WorkbenchPage"],
      capabilities: ["core.ping", "gpu.surface.set", "zealot.probe"]
    }
  ],
  surfaces: [
    {
      component: "WorkbenchPage",
      theme: "psionic",
      requiredCapabilities: [
        { via: ["bootstrap/app.ts", "WorkbenchPage"], capability: "gpu.surface.set" }
      ]
    }
  ],
  gpu: {
    defaultMode: "webgpu",
    maxBgDrainMs: 150
  },
  psionic: {
    cloudBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE,
    getCloudBearerToken: () => process.env["OPENAGENTS_API_KEY"] ?? null
  },
  routes: (router) => {
    router.health("/up")
    router.get("/", (ctx) =>
      Effect.gen(function* () {
        const psionic = yield* PsionicService
        const activeTier = yield* psionic.activeTier
        return yield* WorkbenchPage.render(ctx, {
          activeTier,
          balanceFormatted: "$10.00"
        })
      })
    )
  }
})
```

## Zero Server Bytes in Client & `PMU1` OTA Bundles

- Client code, mobile `WKWebView` / Android `WebView` bundles, and Desktop renderers import **only** `@openagentsinc/coalesce` and `@openagentsinc/ui`.
- `@openagentsinc/coalesce` (`src/index.ts`) re-exports client-safe `@openagentsinc/server-core` helpers (`readEmbeddedCoalescePage`, `fetchCoalescePageVisit`, `buildPrecognitionHeaders`) with **`0` imports from `@openagentsinc/server-core/server` or `node:*`**.
- `coalesce build` and `coalesce bridge:check` scan `client/` and `shared/` statically and fail closed if any server subpath or Node builtin is imported.

See [Coalesce Documentation](./documentation.md) for the underlying HTTP kernel pipeline and [`#authority` Coax](./coax-authority.md) for native admission rules.
