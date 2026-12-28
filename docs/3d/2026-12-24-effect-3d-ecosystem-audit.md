# Effect-3D Ecosystem Audit

**Date:** 2026-12-24  
**Audited `openagents` baseline:** `origin/main` @ `6604a50f47`  
**Scope:** `OpenAgentsInc/openagents`, `OpenAgentsInc/worlds`, `OpenAgentsInc/three-effect`, `OpenAgentsInc/effect-native`, `OpenAgentsInc/gamebuilder`, `OpenAgentsInc/ice-cream-man`, `OpenAgentsInc/backroom`, `OpenAgentsInc/SPLICEBOTS` (plus sibling org check on `github.com/Openagents` and user `AtlantisPleb`).

---

## Executive Summary

OpenAgents does **not** have a single `effect-3d` repository — there is no `OpenAgentsInc/effect-3d`, `effect-three`, or `OpenAgents/effect-3d` repo (the `github.com/Openagents` org only contains a 2010 `Myfirstapp` repo). Instead, **four distinct 3D / Effect-3D lineages** exist across `OpenAgentsInc/*`:

1. **`@openagentsinc/effect-3d` (`v0.2.0`) — now in `OpenAgentsInc/worlds` (private):** Effect `4.2.0`, zero Three.js, zero React, raw WebGPU/WGSL + Canvas2D + headless z-buffered software rasterizer. Extracted from `openagents` on `2026-12-17` (`7a16617b4e`, `#14814`). **Broken standalone today:** the extracted repo has no root `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.json`, or `packages/ui`.
2. **`OpenAgentsInc/three-effect` (public, `714c37e`, `2026-07-14`):** The earlier, separate Three.js-in-Effect + Foldkit library (`effect@4.0.0-beta.94`, `foldkit@0.102.1`, `three@0.184.0`). `24,157` prod LOC across `58` files in `packages/core/src/`, plus `804` prod LOC in `packages/foldkit/src/`. Zero shared code with `@openagentsinc/effect-3d`.
3. **`@effect-native/render-canvas` in `OpenAgentsInc/effect-native` (public, `f53838e`, `2026-07-16`):** Vendored a small `SceneNodeReconciler` + `SceneResourceScope` kernel shaped after `three-effect` (`98b2cbd`, then renamed `three-effect.ts` → `three-backend.ts` in `1aa6e36`) directly on `three@0.184.0` + `effect@4.0.0-beta.94`.
4. **Coax + WebGPU & Unreal Engine 5.9 (separate non-Effect stacks):** `OpenAgentsInc/ice-cream-man` (private, `8df06c9`, `2026-12-12`) ships pure Coax + WebGPU in iOS `WKWebView`. `OpenAgentsInc/SPLICEBOTS` (private, pushed `2026-12-24`) is the active Unreal Engine 5.9 target per the `2026-12-20` pivot in [docs/graphene-grotto/README.md](https://github.com/OpenAgentsInc/worlds/blob/main/docs/graphene-grotto/README.md).

**Bottom line / immediate drifts found:**
- **`OpenAgentsInc/worlds` cannot install, build, or test standalone** (missing root workspace manifests and `@openagentsinc/ui`).
- **`OpenAgentsInc/gamebuilder` (`origin/main` @ `b172f38`) is broken against `openagents` `origin/main`:** its `apps/splicebots-worlds/infra/{Dockerfile,deploy-gcp.sh}` still copies `packages/effect-3d` and `packages/worlds` from `OpenAgentsInc/openagents`, where both were deleted on `2026-12-17` (`7a16617b4e`).
- **`OpenAgentsInc/openagents` still has 23 non-transcript files mentioning `effect-3d`**, including live-looking docs (`README.md`, `docs/reuse.md`, `.agents/rules/desktop-app.md`, `apps/web/README.md`, `docs/architecture/contexts.md`, `docs/status/README.md`, `docs/psionic/README.md`) claiming `packages/effect-3d/` exists in this repo.
- **Zero shipped runtime code** in `openagents` (`apps/` or `packages/`) imports `effect-3d`, `three-effect`, or `three`.

---

## 1. Cross-Repository Inventory

| Repo | Visibility | HEAD / Last Push | Stack / Effect Version | Status | What Lives There |
| --- | --- | --- | --- | --- | --- |
| **`OpenAgentsInc/openagents`** | public | `6604a50f47` (`2026-12-24`) | Effect `4.2.0` (no 3D engine) | Active (refocused) | Zero `packages/effect-3d` or `packages/worlds` code. Retains docs, 3 legacy `protocols/proto/coder/desktop-metaverse-*.json` schemas, and 23 non-transcript files referencing `effect-3d` (1 referencing `three-effect`). |
| **`OpenAgentsInc/worlds`** | private | `456f1bd449` (`2026-12-17`) | Effect `^4.2.0` (via missing `catalog:effect`), raw WebGPU/WGSL + Canvas2D + headless | Extracted, **non-standalone** | `packages/effect-3d` (`v0.2.0`, 58 files, 1,131,710 bytes), `packages/worlds` (`v0.1.0`, 25 files, 278,461 bytes), `apps/gamebuilder` (57 files, 894,800 bytes), `apps/world-chess` (16 files, 171,932 bytes), `apps/web/src/client/{qwen4-viz,status-viz,surgery-viz}`, `apps/web/examples/mcp/*`, and Desktop/iOS/Android `GameBuilderBridge` files. |
| **`OpenAgentsInc/three-effect`** | public | `714c37e` (`2026-07-14`) | `effect@4.0.0-beta.94`, `foldkit@0.102.1`, `three@0.184.0`, Bun | Dormant (128 commits, `2026-06-14`–`2026-07-14`) | `@openagentsinc/three-effect` (`core` + `foldkit` subpaths). 58 prod files (`24,157` LOC) + 11 test files (`6,216` LOC) in `packages/core/src/`; 2 prod (`804` LOC) + 1 test (`17` LOC) in `packages/foldkit/src/`; 9 demos in `examples/`. |
| **`OpenAgentsInc/effect-native`** | public | `f53838e` (`2026-07-16`) | `effect@4.0.0-beta.94`, `three@0.184.0`, Node/pnpm/vp | Dormant | `@effect-native/render-canvas`: 10 `src/*.ts` files (`2,420` LOC) + 7 test files. Contains vendored `scene-node-reconciler.ts` (`250` LOC) and `three-backend.ts` (`612` LOC) modeled on `three-effect`. |
| **`OpenAgentsInc/gamebuilder`** | private | `b172f38` (`2026-12-07`) | Overlay targeting `packages/effect-3d` & `packages/worlds` + UE 5.9 C++ plugin + archived Coax `metaverse/` | **Broken build paths** | `apps/splicebots-worlds/` (6 starter worlds, 4 procedural `.glb` models, original `.ogg` soundtrack, GCP Cloud Run/GCE multi-shard scaling, `unreal-bridge/GameBuilderUE/` UE 5.9 plugin, `effect3d-world-v1.mjs`) plus archived Coax `metaverse/` trees and specs. |
| **`OpenAgentsInc/ice-cream-man`** | private | `8df06c9` (`2026-12-12`) | Pure Coax + WebGPU + iOS `WKWebView` | Standalone game | Zero Effect, zero Three.js, zero `effect-3d`. |
| **`OpenAgentsInc/SPLICEBOTS`** | private | pushed `2026-12-24` | Unreal Engine 5.9 | Active pivot target | Primary 3D/game development target per [docs/graphene-grotto/README.md](https://github.com/OpenAgentsInc/worlds/blob/main/docs/graphene-grotto/README.md). |
| **`OpenAgentsInc/backroom`** | private | archive | Pruned snapshots | Archive only | Holds 37 historical `three-effect` references (`openagents-prune-20260708-tassadar-psionic`, `openagents-supersession-prune-2026-07-14`). |

---

## 2. Lineage & Architecture Comparison

```mermaid
flowchart LR
  TE["OpenAgentsInc/three-effect<br/>2026-06-14 to 2026-07-14<br/>Effect 4.0.0-beta.94 + Three 0.184 + Foldkit"]
  EN["OpenAgentsInc/effect-native<br/>@effect-native/render-canvas<br/>2026-07-08 split (98b2cbd / 1aa6e36)"]
  OA["OpenAgentsInc/openagents<br/>packages/effect-3d born 2026-11-30<br/>(4cf65ce1c5, Effect 4.2.0, zero Three.js)"]
  W["OpenAgentsInc/worlds<br/>extracted 2026-12-17 (7a16617b4e)<br/>@openagentsinc/effect-3d v0.2.0"]
  GB["OpenAgentsInc/gamebuilder<br/>apps/splicebots-worlds (b172f38)<br/>STILL points at openagents/packages/effect-3d"]
  UE["OpenAgentsInc/SPLICEBOTS<br/>Unreal Engine 5.9<br/>(active pivot 2026-12-20)"]

  TE -. "vendored reconciler kernel" .-> EN
  OA -- "Wave 2 extraction #14814" --> W
  GB -. "broken path ref" .-> OA
  GB -- "effect3d.world.v1 bridge" --> UE
```

| Dimension | `three-effect` | `@openagentsinc/effect-3d` (`worlds`) | `@effect-native/render-canvas` |
| --- | --- | --- | --- |
| **Effect version** | `4.0.0-beta.94` (stale beta) | `^4.2.0` (`catalog:effect`) | `4.0.0-beta.94` (stale beta) |
| **Rendering backend** | Three.js `0.184.0` (WebGL) | Raw WebGPU/WGSL + Canvas2D fallback + headless z-buffer + `wgpu-native` seam | Three.js `0.184.0` + headless recorder |
| **UI / composition model** | Imperative mount + Foldkit custom elements (`oa-*`) | One-shot zero-VDOM JSX (`@openagentsinc/effect-3d/jsx-runtime`) + SoA ECS + `Context.Service`/`Layer`/`Scope` | Effect Schema scene descriptor tree + op-diffing reconciler + `Stream` frame loop |
| **Package manager** | Bun (`bun.lock`, `bun test`) | pnpm workspace (missing root files in `worlds`!) | pnpm + `vite-plus` (`vp`) |
| **Three.js dependency** | Yes (hard) | **No** (zero runtime deps beyond `effect`) | Yes (hard) |
| **Size (source)** | `24,157` prod LOC (`core`) + `804` (`foldkit`) | `799,604` bytes across `30` `src/` files | `2,420` LOC across `10` `src/` files |

---

## 3. Deep Dive: `@openagentsinc/effect-3d` (now in `OpenAgentsInc/worlds`)

### 3.1 History
- **Created:** `2026-11-30` in `openagents` (`4cf65ce1c5`, originally `@openagents/effect-3d`), immediately renamed to `@openagentsinc` scope (`81281fb11e`).
- **Flagship milestone:** `2026-11-30` `2ebed359fd` (`#14214`) added `CameraRig`, `PickService`, `ReplayController`, and Grid/HUD showcase.
- **Reorg & Effect 4.2.0:** `2026-12-02` upgraded to Effect `4.2.0` (`7b8ded11da`) and moved to root `packages/effect-3d/` (`732525a15c`, `#14277`).
- **Sim/Audio/GLTF expansion:** `2026-12-03` (`3c70403a41`) added `src/sim/*`, `src/assets/gltf-lite.ts`, and `src/audio.ts`.
- **Vite-Plus migration:** `2026-12-03` (`8df98e994d`, `#14341`).
- **W4 Effect v4 cleanup:** `2026-12-08` (`8c4fdd2e29`) updated `effect-3d/stream` to 100% Effect v4 (`Schema.fromJsonString` wave).
- **Extracted & deleted from `openagents`:** `2026-12-17` (`7a16617b4e`, `#14814`) moved full commit history into `OpenAgentsInc/worlds` (`7611e08178` + `456f1bd449`).

### 3.2 Module Breakdown (`packages/effect-3d/src/` — 30 files, 799,604 bytes)

| Area | Files (bytes) | Exports / Responsibility |
| --- | --- | --- |
| **GPU / Rendering** | `gpu.ts` (`160,509`), `render-graph.ts` (`32,758`), `stroke.ts` (`27,362`), `msdf-text.ts` (`25,560`), `geometry.ts` (`23,836`), `gpu-types.ts` (`4,560`) | `BrowserWebGpuLayer`, `BrowserCanvasLayer` (Canvas2D software fallback), `NativeHeadlessGpuLayer` (`.ppm` + ASCII preview), `NativeWgpuFfiLayer` seam; WGSL shaders, bloom/tonemap render graph, SDF strokes, baked MSDF text atlas. |
| **ECS, Camera, Picking, Stream** | `camera.ts` (`35,683`), `ecs.ts` (`35,282`), `picking.ts` (`23,525`), `hud.ts` (`16,207`), `stream.ts` (`13,107`), `engine.ts` (`11,607`), `prefab.ts` (`8,713`), `math.ts` (`8,141`), `jsx-runtime.ts` (`4,526`), `errors.ts` (`1,309`) | SoA `Float32Array` ECS, `Scope`/`acquireRelease` VRAM lifecycle, `CameraRig`, `PickService`, telemetry ring buffer, typed `Schema.TaggedError` errors, zero-VDOM JSX runtime. |
| **Prefabs** | `prefabs/tensor-viz.ts` (`102,497`), `prefabs/hud-widgets.ts` (`58,612`), `prefabs/node-graph.ts` (`45,030`), `prefabs/pylon.ts` (`32,704`), `prefabs/grid-plane.ts` (`13,745`), `prefabs/monolith.ts` (`11,223`) | Sci-fi Grid plane, Pylons, Monoliths, NodeGraph conduits, HUD frames/callouts/reticles, and neural tensor visualizations. |
| **Deterministic Sim Kernel (`./sim`)** | `sim/net.ts` (`14,998`), `sim/schema-world.ts` (`14,948`), `sim/physics3d.ts` (`12,191`), `sim/replay.ts` (`11,716`), `sim/clock.ts` (`10,316`), `sim/index.ts` (`2,226`) | Fixed-tick clock + seeded RNG + FBM noise, transactional schema world, spatial hash grid + capsule physics, WebSocket/memory/LAN net transport, replay tape + desync detector. |
| **Assets & Audio** | `assets/gltf-lite.ts` (`21,927`), `audio.ts` (`14,786`) | Minimal GLB parser/encoder and 4-bus WebAudio/Headless audio engine with Streamer Safe provenance. |

**Tests (`7` files, `225,937` bytes):** `camera-picking-stream.test.tsx`, `effect-3d.test.tsx`, `grid-pylon.test.tsx`, `hud.test.tsx`, `render-graph.test.ts`, `sim-audio-gltf.test.ts`, `tensor-viz.test.tsx`.  
**Historical pre-extraction verification:** [2026-12-07-iroh-p2p-port-receipt.md](../audits/2026-12-07-iroh-p2p-port-receipt.md) recorded `7/7 files, 63/63 tests` passing on `@openagentsinc/effect-3d` and `1/1 file, 4/4 tests` on `@openagentsinc/worlds`.  
**Not verified post-extraction:** `OpenAgentsInc/worlds` has no root workspace so tests cannot be run standalone today.

### 3.3 Consumer Apps & Scenes Extracted into `OpenAgentsInc/worlds`
- `packages/worlds` (`v0.1.0`, `25` files / `278,461` bytes): deterministic terrain, access gates, family permissions, migrations, mod runtime, reconciliation (`reconcile.pbt.test.ts`), zip/QR export.
- `apps/gamebuilder` (`57` files / `894,800` bytes): web client + Effect v4 authoritative World Host server (`pg`, `ws`, LAN host, backups, community gate, parent permissions, client-side prediction).
- `apps/world-chess` (`16` files / `171,932` bytes): standalone Effect-3D chess sandbox with sculpted Staunton lathe geometry, 2D/3D toggle, and 200–2400 ELO AI.
- `apps/web/src/client/{qwen4-viz,status-viz,surgery-viz}`: extracted 3D telemetry/model visualizers (while `openagents` kept lightweight Darklit v2 SVG views).
- `apps/{desktop,ios,android}` `GameBuilderBridge` files and `apps/web/examples/mcp/*`.

### 3.4 Standalone Breakage in `OpenAgentsInc/worlds`
Verified directly against `OpenAgentsInc/worlds` HEAD (`456f1bd449`):
- Root directory contains **only** `LICENSE`, `README.md`, `apps/`, and `packages/` — **missing** `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, and root `tsconfig.json`.
- `packages/effect-3d/package.json` references `"catalog:"`, `"catalog:effect"`, and still lists `repository.url: "https://github.com/OpenAgentsInc/openagents.git"` (`directory: "packages/effect-3d"`).
- `packages/worlds/package.json` references `"@anomaly/tear": "catalog:"` and `"effect": "catalog:effect"`.
- `apps/gamebuilder/package.json` depends on `"@openagentsinc/ui": "workspace:*"`, which is **not present** in `OpenAgentsInc/worlds`.
- `packages/effect-3d/README.md` still shows legacy `pnpm --dir web/packages/effect-3d ...` commands (two reorgs behind).

---

## 4. Deep Dive: `OpenAgentsInc/three-effect`

- **Local checkout:** `/Users/christopherdavid/work/three-effect` (`main` @ `714c37e`, matches `origin/main`, clean working tree, **no `node_modules` installed** — tests/typecheck were not executed in this audit).
- **Timeline:** 128 commits from `2026-06-14` (`a586e18`) to `2026-07-14` (`714c37e`).
- **Dependencies:** `effect@4.0.0-beta.94`, `foldkit@0.102.1`, `three@0.184.0`, `@types/three@0.184.0`, `typescript@6.0.3`, `bun.lock`.
- **Largest `packages/core/src/` modules** (out of `58` prod files / `24,157` LOC + `11` test files / `6,216` LOC):
  - `trainingRun.ts` (`5,855` LOC)
  - `playerControllerPrimitives.ts` (`1,650` LOC)
  - `moksha.ts` (`1,205` LOC)
  - `hudPrimitives.ts` (`1,116` LOC)
  - `commandComposerHudPrimitives.ts` (`749` LOC)
  - `proofReplay.ts` (`654` LOC)
  - `bezierNodes.ts` (`635` LOC)
  - `verseIconPrimitives.ts` (`618` LOC)
  - `terrainPrimitives.ts` (`608` LOC)
  - `inferenceGatewayPrimitives.ts` (`527` LOC)
- **Foldkit adapter (`packages/foldkit/src/`):** `2` prod files (`804` LOC, custom elements `oa-spinning-cube`, `oa-bezier-nodes`, `oa-training-run`, `oa-moksha`) + `1` test (`17` LOC).
- **Examples (9):** `bezier-nodes`, `character-spawner`, `command-composer-hud`, `crackling-arc-standalone`, `hud-gallery`, `moksha`, `spark-burst-standalone`, `three-player-controller-repro`, `training-run`.
- **Relationship to `effect-native`:** On `2026-07-08` (see [docs/mobile/effect-native-audit.md](../mobile/effect-native-audit.md)), the owner chose to *"split, don't choose"* — keeping `three-effect`'s domain library standalone and folding its reconciler/clock kernel into `@effect-native/render-canvas`. That kernel was vendored in `effect-native@98b2cbd` and de-branded from `three-effect` to `three-backend.ts` in `1aa6e36`.
- **Assessment:** Superseded architecturally by `@openagentsinc/effect-3d` (for non-Three WebGPU/Effect 4.2.0) and by UE 5.9 (for game authoring). Remains useful only as a reference archive for Three.js VFX primitives (`sparkBurstPrimitives.ts`, `crackling-arc`, `commandComposerHudPrimitives.ts`).

---

## 5. Drift & Stale References in `OpenAgentsInc/openagents`

### 5.1 Actively Misleading Docs / Rules (23 non-transcript files mention `effect-3d`)

| File | Drift |
| --- | --- |
| `README.md` (lines 48, 92) | Lists `@openagentsinc/effect-3d` in the package table and `pnpm test:packages` comment; neither exists in `package.json` or `packages/`. |
| `.agents/rules/desktop-app.md` (line 9) | Lists `effect-3d` as part of root `packages/` (`@openagentsinc/{shared,ui,agent,voice,effect-acp,effect-3d}`). |
| `apps/web/README.md` (line 13) | Lists `@openagentsinc/effect-3d` under root `packages/`. |
| `docs/reuse.md` (line 29) | Tells engineers to reuse `packages/effect-3d/` for WebGL/WebGPU viewports. |
| `docs/architecture/contexts.md` (line 26) | Lists `effect-3d` inside the `web` bounded context. |
| `docs/status/README.md` (lines 62, 192–198, 337, 353) & `docs/status/TELEMETRY-CONTRACT.md` | Describes `@openagentsinc/effect-3d` as the live primary `/status` 3D renderer referencing deleted `packages/effect-3d/src/prefabs/grid-plane.ts` and `apps/web/src/client/status-viz/`. |
| `docs/psionic/README.md` (line 57) | Links to `2026-11-30-effect-3d-inference-hud-spec.md` without noting it is frozen/extracted. |
| `docs/desktop/2026-11-30-effect-3d-inference-hud-spec.md` | Unchecked Phase 1–4 roadmap targeting deleted paths; superseded by the `2026-12-20` sunset note in `docs/graphene-grotto/README.md`. |
| `docs/desktop/2026-12-02-thin-electron-web-wrapper-spec.md`, `NEEDS_OWNER.md`, `docs/audits/2026-12-02..13-*` | Historical receipts/specs (expected to reference the state at their date, though not cross-linked to `OpenAgentsInc/worlds`). |

### 5.2 Remaining Non-Code Artifacts in `openagents`
- `apps/desktop/src/main/desktopExtendedServices.ts` (line 1): stale `Firm reason:` comment mentioning `GameBuilder bridge #14520`.
- `apps/web/scripts/check-effect-ratchet.mjs` (lines 411, 498): still lists `GameBuilderHttpClient` / `GameBuilderServerHttpClient` in its allow/pattern checks.
- `protocols/proto/coder/desktop-metaverse-{route,selection,tab-state}-v1.json`: retained intentionally to keep `wire-check` green until formally deprecated.
- `docs/mobile/effect-native-audit.md`: the sole non-transcript file mentioning `three-effect` (historically accurate).

### 5.3 Cross-Repo Breakage in `OpenAgentsInc/gamebuilder`
- `apps/splicebots-worlds/README.md`, `infra/Dockerfile`, and `infra/deploy-gcp.sh` (`origin/main` @ `b172f38`, `2026-12-07`) still expect `packages/effect-3d` and `packages/worlds` inside `OpenAgentsInc/openagents`. Those paths were removed on `2026-12-17` (`7a16617b4e`).

---

## 6. Recommended Next Actions

1. **Decide fate of `OpenAgentsInc/worlds` (`@openagentsinc/effect-3d`):**
   - **If keeping it buildable as a standalone/archived SDK:** Add a minimal root `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, and `tsconfig.json`; replace `"catalog:"` / `"catalog:effect"` pins with explicit versions (`effect@4.2.0`, `typescript`, `vite-plus`, `vitest`); either vendor/publish `@openagentsinc/ui` or decouple `apps/gamebuilder` from it; update `packages/effect-3d/{package.json,README.md}` repo URLs to `OpenAgentsInc/worlds`; and verify `pnpm check && pnpm test`.
   - **If sunsetting per `docs/graphene-grotto/README.md`:** Mark `OpenAgentsInc/worlds` README explicitly as archived/frozen and note the missing root workspace so nobody expects a working standalone build.
2. **Fix or freeze `OpenAgentsInc/gamebuilder`:** Update `apps/splicebots-worlds/{README.md,infra/Dockerfile,infra/deploy-gcp.sh}` to either point at `OpenAgentsInc/worlds` (once standalone) or explicitly mark the Cloud Run overlay frozen in favor of `OpenAgentsInc/SPLICEBOTS` (UE 5.9).
3. **Clean stale `effect-3d` claims in `OpenAgentsInc/openagents`:** Update `README.md`, `.agents/rules/desktop-app.md`, `apps/web/README.md`, `docs/reuse.md`, `docs/architecture/contexts.md`, `docs/status/README.md`, and `docs/psionic/README.md` to point to `OpenAgentsInc/worlds` (archived/extracted) instead of deleted `packages/effect-3d/`.
4. **Leave `OpenAgentsInc/three-effect` and `OpenAgentsInc/effect-native` archived as-is:** Both target superseded `effect@4.0.0-beta.94`; do not invest upgrade effort unless reviving a Three.js scene primitive. (Port individual VFX shaders/math piecemeal if ever needed.)
