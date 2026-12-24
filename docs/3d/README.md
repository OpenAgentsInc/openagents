# 3D & Effect-3D Documentation

Index of audits and architecture notes covering OpenAgents' 3D engines, repositories, and extraction status.

- [2026-12-24 Effect-3D Ecosystem Audit](2026-12-24-effect-3d-ecosystem-audit.md) — cross-repo inventory of `@openagentsinc/effect-3d` (`OpenAgentsInc/worlds`), `OpenAgentsInc/three-effect`, `@effect-native/render-canvas` (`OpenAgentsInc/effect-native`), `OpenAgentsInc/gamebuilder`, `OpenAgentsInc/ice-cream-man`, and stale references remaining in `OpenAgentsInc/openagents`.

## Related Docs

- [Graphene Grotto × OpenAgents: Unreal Engine Pivot](../graphene-grotto/README.md) — 2026-12-20 policy freezing custom Metaverse / Effect-3D viewer work in favor of Unreal Engine 5.x (`OpenAgentsInc/SPLICEBOTS`).
- [Coalesce Framework Spec](../mobile/coalesce-spec.md) — includes the shipped iOS `18+` Tier-2 native Metal 3D underlay (`CoalesceGpuCompositor.swift` + `PsionicBackdropShaders.metal` + `gpu.surface.set` RPC) powering the Psionic Code mobile Pair screen.
- [Pure-GPU Native iOS Pair HUD Spec](../mobile/pure-gpu-pair-hud-spec.md) — phased plan and shipped Phase 1 zero-WebKit Metal 3D `"Pair"` button screen (`PureGpuPairViewController.swift` + `PureGpuPairShaders.metal`).
- [Effect Native Audit](../mobile/effect-native-audit.md) — records the 2026-07-08 `three-effect` vs. Effect Native split (`2a8edbdb62`).
- [GameBuilder & 3D Worlds Audit (2026-11-20)](../desktop/2026-11-20-gamebuilder-3d-worlds-audit.md) — pre-extraction Coax Metaverse/GameBuilder integration audit.
- [Effect-3D Inference HUD Spec (2026-11-30)](../desktop/2026-11-30-effect-3d-inference-hud-spec.md) — archived/frozen spec for the 3D inference visualizer.
- [Psionic Code Monorepo Refocus Audit (2026-12-17)](../audits/2026-12-17-psionic-code-monorepo-refocus-audit.md) — planned and executed the Wave 2 extraction (`7a16617b4e`).
