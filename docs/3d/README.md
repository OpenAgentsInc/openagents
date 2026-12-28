# 3D & Effect-3D Documentation

Index of audits and architecture notes covering OpenAgents' 3D engines, repositories, and extraction status.

- [2026-12-24 Effect-3D Ecosystem Audit](2026-12-24-effect-3d-ecosystem-audit.md) — cross-repo inventory of `@openagentsinc/effect-3d` (`OpenAgentsInc/worlds`), `OpenAgentsInc/three-effect`, `@effect-native/render-canvas` (`OpenAgentsInc/effect-native`), `OpenAgentsInc/gamebuilder`, `OpenAgentsInc/ice-cream-man`, and stale references remaining in `OpenAgentsInc/openagents`.

## Related Docs

- [Graphene Grotto × OpenAgents: Unreal Engine Pivot](https://github.com/OpenAgentsInc/worlds/blob/main/docs/graphene-grotto/README.md) — 2026-12-20 policy freezing custom Metaverse / Effect-3D viewer work in favor of Unreal Engine 5.x (`OpenAgentsInc/SPLICEBOTS`).
- [Coalesce Framework Spec](../mobile/coalesce-spec.md) — unifies Effect, **Effect-in-Coax**, **Coax UI/3D** (`coax metal` / `coax spirv` / `coax wgsl`), Psionic, and Native Voice (`#15077`) across 3 rendering tiers: WebGPU, zero-copy `CAMetalLayer`/Vulkan underlay, and cross-platform GPUI-style Pure-GPU HUDs.
- [Effect in Coax, 3D-Centric Coax UI & Unified Coalesce Architecture](../architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md) — companion language & 4-phase GPU `slab` spec (`#service`/`#layer`/`#provide`, `.coax-store` `PURE` test memoization, `coax/lib/ui_core/backend/gpu.coax` + `ui3d/*`, and `#15077` 120 Hz voice integration).
- [Pure-GPU Pair HUD Spec](../mobile/pure-gpu-pair-hud-spec.md) — **Phases 1–5 shipped** in `0.7.0 (12)` TestFlight (`ZERO WebContent processes`, `Psionic Sans`/`Mono`, `#6bc3d8` on `#000000`, `CVMetalTextureCache` QR, transparent native `UITextField`, **42/42** locked RPCs) + cross-platform GPUI-style backend table (Phase 6).
- [Effect Native Audit](../mobile/effect-native-audit.md) — records the 2026-07-08 `three-effect` vs. Effect Native split (`2a8edbdb62`).
- [GameBuilder & 3D Worlds Audit (2026-11-20)](../desktop/2026-11-20-gamebuilder-3d-worlds-audit.md) — pre-extraction Coax Metaverse/GameBuilder integration audit.
- [Effect-3D Inference HUD Spec (2026-11-30)](../desktop/2026-11-30-effect-3d-inference-hud-spec.md) — archived/frozen spec for the 3D inference visualizer.
- [Psionic Code Monorepo Refocus Audit (2026-12-17)](../audits/2026-12-17-psionic-code-monorepo-refocus-audit.md) — planned and executed the Wave 2 extraction (`7a16617b4e`).
