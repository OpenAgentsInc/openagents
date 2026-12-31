# Coalesce Framework Documentation

> **Disambiguation:** **Coalesce (`@openagentsinc/coalesce`)** composes on OpenAgents' boutique **Effect `4.2.0` server core (`@openagentsinc/server-core`)**, completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.

**Coalesce** (`@openagentsinc/coalesce`) is OpenAgents' cross-platform GPU UI, `#authority` Coax, 3-tier **Psionic** ML, and native mobile/desktop host framework composed cleanly atop **`@openagentsinc/server-core`**.

Every installed copy of `@openagentsinc/coalesce` and `@openagentsinc/ui` bundles version-matched Markdown documentation offline inside `node_modules/@openagentsinc/{coalesce,ui}/docs/` so engineers and coding agents resolve authoritative APIs locally via `coalesce docs` or `node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs`.

## Subpath Architecture (`Coalesce -> Server Core`)

| Package Subpath | Layer | Target Runtime | Core Exports |
| --- | --- | --- | --- |
| `@openagentsinc/coalesce` | Client-Safe Root | Browser, iOS `WKWebView`, Android `WebView`, Desktop, Server | `PsionicService`, `AppleFmRecap`, `CoalesceHostPort`, `CoalesceBinaryPort`, `CoalesceSurfacePort`, `ZeratulWorkbenchModel`, `readEmbeddedCoalescePage`, `fetchCoalescePageVisit` (`0` `node:*` or server bytes) |
| `@openagentsinc/coalesce/server` | Server -> `@openagentsinc/server-core/server` | Node / Backend Server Only | `CoalesceApp.define`, `CoalescePage.define` (`__COALESCE_PAGE__` + `X-Coalesce`), `verifyCoaxPersistedCompat`, plus `@openagentsinc/server-core/server` |
| `@openagentsinc/coalesce/ai` | AI -> `@openagentsinc/server-core/ai` | Server, Paired Host & Edge | `makePsionicEffuseAiLayer`, `embedWithPsionic`, `classifyOrCompleteWithZealot`, plus `@openagentsinc/server-core/ai` (`Agent`, `Tool`, `runAgentLoop`, `streamAgentLoop`, `ToolApproval`, `Vector`) |
| `@openagentsinc/coalesce/testing` | Testing -> `@openagentsinc/server-core/testing` | Vitest & `@anomaly/tear` | `CoalesceTearTestLayer`, Coax-synchronized `SimClock` (`makeSimClock`, `SimClockLayer`), `VirtualClock`, `DbTestLayer`, `AiTestLayer` |
| `@openagentsinc/ui` | Companion UI & GPU Kit | SSR HTML & Client Hydration | `ThemeSwitcher`, `applyColorTheme`, `RingGlyph`, `InlinePair`, `Row`, `RowList`, `InspectorCard`, `Advanced`, `SciFiFrame`, `GpuCanvas`, `PureGpuSceneWebHost` |

## Coalesce Core Guides (`@openagentsinc/coalesce/docs`)

1. [Architecture (`architecture.md`)](./architecture.md) — Acyclic `CoalesceApp.define` -> `ServerApp.define` composition, the 4 Coalesce pillars, and `0` server bytes in client and `PMU1` OTA bundles.
2. [GPU & 3D Architecture (`gpu-and-3d.md`)](./gpu-and-3d.md) — Tier 1 WebGPU `<GpuCanvas>`, Tier 2 zero-copy native Metal/Vulkan underlays, Tier 3 `PureGpuSceneWebHost`, and single-source `.coax` shaders.
3. [`#authority` Coax & `Effect-in-Coax` (`coax-authority.md`)](./coax-authority.md) — `0`-surviving-mutant `#authority` admission kernels, `#service`/`#layer`/`#provide`, `verifyCoaxPersistedCompat`, `<= 256 KiB` thread stack safety, and `OA3E` v3 PQ E2EE.
4. [3-Tier Psionic AI & Agents (`psionic-ai.md`)](./psionic-ai.md) — `PsionicService` (`LocalOnDevice` `FeZealotQ8`/Parakeet/`PQ4A` -> `PairedHost` -> `OpenAgentsCloud` `https://openagents.com/api/v1`) and `makePsionicEffuseAiLayer` over `@openagentsinc/server-core/ai`.
5. [Native Host Bridge (`native-bridge.md`)](./native-bridge.md) — `CoalesceHostPort` (`49` locked RPCs) and zero-base64 `psionic://shm/<slot>?gen=<u64>` `CSHM` binary slots across Swift 6, Kotlin 2 JNI, and Electron Desktop.
6. [`PMU1` Signed OTA & `PSB1` State Handoff (`ota-pmu1.md`)](./ota-pmu1.md) — Ed25519 `PMU1` content-addressed JS/CSS/WGSL bundles, `PSB1` continuation snapshots, and 2-strike `30 s` automatic rollback.
7. [Testing Coalesce Apps (`testing-coalesce.md`)](./testing-coalesce.md) — `CoalesceTearTestLayer`, Coax-synchronized `SimClock`, and `@anomaly/tear` GPU/SHM/OTA model tests.
8. [Upgrade & Migration Guide (`upgrade.md`)](./upgrade.md) — Upgrading Coalesce apps on Effect `4.2.0` + `@openagentsinc/server-core`, `coax compat`, and `PSB1` rollout rules.

## Bundled UI & GPU Guides (`@openagentsinc/ui/docs`)

- [`@openagentsinc/ui` Overview (`../../ui/docs/documentation.md`)](../../ui/docs/documentation.md)
- [Themes & Typography (`../../ui/docs/themes.md`)](../../ui/docs/themes.md)
- [Components & Word Budgets (`../../ui/docs/components.md`)](../../ui/docs/components.md)
- [Tier 1 & Tier 2 `<GpuCanvas>` (`../../ui/docs/gpu-canvas.md`)](../../ui/docs/gpu-canvas.md)
- [Tier 3 Pure-GPU 3D Scenes (`../../ui/docs/pure-gpu-3d.md`)](../../ui/docs/pure-gpu-3d.md)
