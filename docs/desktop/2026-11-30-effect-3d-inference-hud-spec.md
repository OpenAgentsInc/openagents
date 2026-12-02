# Specification: `@openagentsinc/effect-3d` Sci-Fi HUD Primitives & Live 3D Inference Visualizer for OpenAgents Desktop

**Date:** 2026-11-30  
**Status:** Comprehensive Design & Engineering Specification  
**Baseline:** `origin/main` `d85b073030`  
**Scope:**  
- **Reusable Engine & Visual Primitives:** `web/packages/effect-3d/` (`@openagentsinc/effect-3d`)  
- **Desktop Inference Visualizer & Right-Pane Integration:** `web/src/client/inference-hud/`, `web/src/client/BareApp.ts`, `web/src/opencode/psionicProviderPlugin.ts`, `web/src/opencode/OpenAgentsEngine.ts`, `apps/desktop/src/main/`, `apps/desktop/src/shared/ipc.ts`  
- **Optional Deep Tensor Probe Sideband:** `psionic/platform/inkling-serve.c`, `psionic/platform/inkling-metal.c`, `psionic/platform/inkling-cuda.c`, `psionic/platform/inkling-engine.h`  

**Related Specifications & Ground-Truth References:**  
- [Psionic Inkling 2 Mini in OpenAgents Electron Desktop](2026-11-30-electron-psionic-inkling-2-mini-spec.md) *(implemented today across `f026c3e3e9`–`719c91c05f`)*  
- [The Grid (Metaverse Engine Ch. 56)](../../books/metaverse-engine/ch056-the-grid.md) & [metaverse/worlds/grid.coax](../../metaverse/worlds/grid.coax)  
- [Metaverse Engine HUD Library & Reference Study](../metaverse/2026-11-01-hud-library.md), [HUD Styles](../metaverse/hud-styles.md), & [hud-frame.coax](../../metaverse/engine/ui/hud-frame.coax)  
- [Pylon Bay & Connected Node Geometry](../../metaverse/web/newland.coax) & [Analytical SDF Stroke Shader](../../metaverse/web/projects.coax)  
- [Display Post-Processing & Bloom](../../metaverse/engine/render/shade/post.coax)  
- [Inkling 2 Mini Metal 4 Engineering Report](../../psionic/docs/targets/inkling-metal-report.md) & [Inkling 2 Mini Target Spec](../../psionic/docs/targets/inkling.md)  
- [`@openagentsinc/effect-3d` Package README](../../web/packages/effect-3d/README.md)  

---

## 1. Executive Summary & Product Vision

OpenAgents Desktop (`apps/desktop/`, Electron 45 + `@effect/ui` + `@opencode/sdk/effect`) now ships end-to-end local **Psionic Inkling 2 Mini** inference alongside cloud **Gemini 4 Neon** (`719c91c05f`), complete with DSpark speculative decoding (`mtp.safetensors`), signed-out `local_only` mode, `HybridOffloadRouter` System-One offloading, live turn telemetry, and a split-view right side pane (`612c98c51b`). Simultaneously, `@openagentsinc/effect-3d` (`4cf65ce1c5`, `81281fb11e`) now provides an Apache-2.0, zero-VDOM, Scope-safe Effect v4 + WebGPU 3D runtime.

This specification defines how to evolve both halves into a signature OpenAgents experience:

1. **A compelling sci-fi monochrome 3D & HUD graphics layer inside `@openagentsinc/effect-3d`** — bringing the stark black-and-white precision of **The Grid**, the **Arwes/Expanse cut-corner HUD**, **analytical glowing SDF wireframes**, **quadratic-knee HDR bloom**, and **Pylon / connected-node iconography** into reusable, Effect-native WebGPU primitives.
2. **An optional, live 3D Inference HUD right pane inside OpenAgents Desktop** — popping open alongside the chat transcript as the user talks, rendering a real-time, zoomable 3D visualization of inference **from the lowest level of Psionic tensor math** (quantized `IQ4_NL`/`Q8_0`/`NVFP4`/`MXFP8` tiles, 24-block/48-slot looped MoE recurrence, 128-expert top-8 routing, 5:1 SWA/Full KV cache, DSpark draft-vs-verify waves, logit softcap & sampling) **all the way up through `psionic-inkling-serve` loopback SSE, `@opencode/sdk/effect` plugins, harness compaction/tools, subagents, Electron IPC, and `@effect/ui` browser streaming**.

### Strict Ownership Boundary

| Layer | Package / Path | Owns | Must NOT Contain |
| --- | --- | --- | --- |
| **Reusable 3D & Sci-Fi HUD Library** | `web/packages/effect-3d/` (`@openagentsinc/effect-3d`) | Multi-pass WebGPU render graph, HDR bloom & tone mapping, analytical SDF stroke/wireframe renderer, GPU instancing, Grid plane, Monolith boxes, Pylon & Node-Graph prefabs, Tensor/Matrix instanced visualizers, Cut-corner monochrome HUD frames & telemetry widgets, MSDF text, orbit/rail cameras, GPU picking, `Effect.Stream` ring-buffer bindings, replay scrubber, Canvas2D & headless fallback. | Zero OpenAgents chat state, zero Electron IPC imports, zero Psionic/Inkling model constants, zero OpenCode SDK types. |
| **Desktop Inference Visualizer (Final Scene Definitions)** | `web/src/client/inference-hud/` + `web/src/client/BareApp.ts` + `apps/desktop/src/main/` | The 5-tier Inference HUD scenes (Macro Grid Topology, Looped MoE Tower, Silicon Microscope, OpenCode→Browser Pipeline Schematic, Multi-Model/Subagent Constellation), telemetry adapters from `OpenAgentsEngine` / `psionicProviderPlugin` / `LocalModelSnapshot` / `/v1/telemetry/stream`, right-pane lifecycle, preferences (`auto_on_stream` / `manual` / `off`), and GPU contention guardrails. | Zero custom low-level WebGPU boilerplate duplicated outside `@openagentsinc/effect-3d`. |
| **Native Psionic Tensor Probe (Phase 3)** | `psionic/platform/inkling-{serve,metal,cuda}.c` | Opt-in loopback `GET /v1/telemetry/stream` emitting real sampled kernel timings, MoE top-8 expert IDs/weights, loop-pass residual norms, DSpark draft/accept masks, and top-K logits with zero overhead when unsubscribed. | Zero UI/rendering code, zero network exposure beyond `127.0.0.1`. |

### Non-Negotiable Engineering Invariants

1. **Zero UI that lies (Truthfulness Contract):** Every metric, activation, and node state displayed in the 3D HUD MUST declare its provenance (`live_tensor_probe` | `live_runtime_telemetry` | `architectural_schematic`). Until Phase 3's C-level tensor probe is connected, sub-layer math structures (e.g., individual expert activations inside a layer) are explicitly badged `SCHEMATIC · TELEMETRY-DRIVEN` — never fabricated as raw GPU readback. Unavailable or stale readings render as `STALE` / `UNKNOWN`, never as `0`.
2. **Deterministic VRAM cleanup (`Scope` safety):** Closing the right pane closes the `@openagentsinc/effect-3d` Effect `Scope`, destroying 100% of WebGPU buffers, textures, render targets, and pipelines (`liveResourceCount() === 0`, `vramAllocatedBytes() === 0`), interrupting the render fiber, and unsubscribing from telemetry streams.
3. **Zero GPU starvation of local Psionic inference:** On unified-memory Macs (16–32 GB) and discrete NVIDIA GPUs (8–16 GB), the 3D viewer is strictly capped at **≤ 64 MB WebGPU VRAM** and **≤ 1.5 ms GPU frame time**, with automatic DPR cap (`1.5×`) and adaptive frame pacing during active local Metal/CUDA decode so Psionic decode tok/s degrades by **< 2%**.
4. **Monochrome-first Institute Noir & Grid fidelity:** Meaning must survive pure black-and-white rendering via geometry, line weight, dash patterns, inversion, and terse typography. Grid Cyan `(0.216, 0.851, 0.851)` is reserved strictly for active focus, selection, and live token/signal flow. No neon rainbow soup; no third-party branding; USD credits only when displaying cloud cost (never sats/Bitcoin/Lightning in v1 UI).
5. **Preserve pruned desktop chrome & cross-platform isolation:** Respect commits `4c37fd35b8` and `0d3319c192` (`ENABLE_IDE_WORKBENCH_UI = false`, no top-right corner model picker overlap). Keep Web/iOS/Android unaffected when Electron/WebGPU viewer capabilities are absent.

---

## 2. Visual Language: Distilling The Grid, Sci-Fi HUD & Pylons

This system inherits its exact visual grammar from four battle-tested artifacts already in the repository rather than inventing a generic sci-fi theme:

### 2.1 The Grid Spatial Grammar (`metaverse/worlds/grid.coax`, `ch056-the-grid.md`)
- **Pure dark void:** `#000000` canvas ground inside `#09090a` Institute Noir pane chrome (`apps/desktop/src/main/windows/defaults.ts`).
- **World-space architectural floor grid:**
  - Minor lines every **`4.0` world units** (`light = 0.24`), major "street" lines every **`24.0` units** (`((i % 6) + 6) % 6 == 3`, `light = 0.55`).
  - Smooth radial distance fog from **`FOG_START = 6.0`** to **`FOG_END = 110.0`** (`1 - smoothstep(6, 110, d)`), pushed outward proportionally when the camera pulls up into tactical overview (`reach = max(0, |eye - target| - 6.0)`), producing a clean luminous disc floating in black space.
- **Dark-core, bright-edge architecture (`metaverse/worlds/grid.coax:236-237`):**
  - Solid 3D structures draw depth-writing near-black matte faces (`FACE_SHADE = 0.008` linear) edged by crisp illuminated wireframe strokes (`EDGE_SHADE = 0.35..0.94`).
  - Depth occlusion keeps complex multi-layer transformer stacks, expert grids, and connected pylons optically razor-sharp without transparent wireframe clutter.

### 2.2 Analytical SDF Glowing Strokes & Post-Processing (`projects.coax`, `projects.wgsl`, `post.coax`)
Instead of thin, aliased 1-pixel `line-list` primitives (which WebGPU caps at 1 px and which shimmer catastrophically on HiDPI screens), `@openagentsinc/effect-3d` ports the repository's analytical 12-float glowing stroke renderer into a GPU-instanced WebGPU pass:
- Each 3D or 2D segment expands in the vertex shader to a screen-aligned quad padded by `coreRadius + glowRadius`.
- Fragment shader evaluates exact signed distance `d` to the capsule segment:
  - **Crisp core:** `core = 1.0 - smoothstep(coreRadius - 0.5, coreRadius + 0.6, d)`
  - **Exponential halo:** `halo = exp(-5.0 * pow(d / glowRadius, 2.0)) * 0.28`
  - **Endpoint feathering + dash/pulse modulation:** Supports solid architectural edges, dashed draining/backpressure states, and traveling Gaussian pulse packets along conduits.
- **Post-Processing Chain (`metaverse/engine/render/shade/post.coax`):**
  - Render 3D world to `rgba16float` HDR offscreen target.
  - **Quadratic-knee bloom extraction:** `threshold = 0.85`, `knee = 0.25` (exact formula from `metaverse_style_bloom_share`), 4-level separable Kawase/dual-filter blur pyramid, additive mix `amount = 0.26..0.32`.
  - **Tone mapping & black floor:** Exponential display curve `1 - exp(-c * exposure)` (`exposure = 1.35`) with optional subtle black lift (`0.015` for seamless `#09090a` pane blend).
  - **Straight-alpha HUD overlay pass (`coaxial_fx_alpha_v1`):** Drawn *after* bloom/tonemap so HUD typography and cut-corner frames stay pixel-sharp and can darken the busy 3D grid behind labels (`rgba(0, 0, 0, 0.72)` backing).

### 2.3 Monochrome Sci-Fi HUD Tokens (`hud-frame.coax`, `hud-style.coax`, `2026-11-01-hud-library.md`)

| Token | Linear / RGBA Value | Role |
| --- | --- | --- |
| `VOID` | `#000000` / `#09090a` | Viewport void & recessed instrument backing |
| `PANEL_BACK` | `rgba(0, 0, 0, 0.72)` | Straight-alpha HUD card backing behind dense labels |
| `WHITE` (`HUD_GREY_WHITE`) | `0.94` (`#f0f0f0`) | Primary geometry, active values, primary headings |
| `LIGHT` (`HUD_GREY_LIGHT`) | `0.78` (`#c7c7c7`) | Secondary structure, active edges, bright corner arms |
| `MID` (`HUD_GREY_MID`) | `0.60` (`#999999`) | Axis labels, dividers, nominal traces |
| `DIM` (`HUD_GREY_DIM`) | `0.42` (`#6b6b6b`) | Inactive experts, cached/idle plinths, metadata |
| `OUTLINE` (`HUD_OUTLINE`) | `0.30` (`#4d4d4d`) | Faint 6-edge cut-corner frame perimeter |
| `ACCENT_CYAN` (`HUD_ACCENT`) | `(0.216, 0.851, 0.851)` (`#37d9d9`) | **Strictly reserved:** active selection, live inference signal, accepted DSpark tokens, active routing highlight |
| `FAULT_INVERT` | White-on-black inverted band + `!` diamond (optional `#f23326` tint in cyan mode) | Refusals, context overflow, OOM, tool errors, disconnected sidecar — legible in pure monochrome |

**Cut-Corner Frame Geometry (`metaverse_hud_frame_point`):**
- Six-edge closed polygon with **45° diagonal cuts at top-right and bottom-left** (`cut = 7 pt` buttons/chips, `10 pt` panels, `12 pt` cards).
- Bright L-shaped corner bracket arms at top-left and bottom-right (`arm = min(22 * dpr, width * 0.25)`, short return = `0.6 * arm`).
- **Four perceptual levels** (from `2026-11-01-hud-library.md`): (1) dim construction lattice, (2) secondary labels & rules, (3) bright primary data/geometry, (4) selected/active focus emphasis.

### 2.4 Pylon & Connected-Node Iconography (`metaverse/web/newland.coax:844-1015`)
Pylons are the canonical 3D representation of inference compute in OpenAgents:
- **Sloped Plinth (`PLINTH = 0.12`):** Stepped pyramidal base anchoring every compute node onto The Grid; concentric perimeter rings visualize memory/VRAM allocation (`weights`, `kv`, `scratch`, `headroom`).
- **Hardware Archetype Silhouettes:**
  - `unified` *(Apple Silicon Mac)*: Slim vertical monolith tower topped by a **faceted octahedral crystal cap** + illuminated vertical front status seam (`machine_top = 1.22`).
  - `gpu` *(NVIDIA CUDA discrete GPU)*: Horizontal **5-blade compute rack** with dual spinning wireframe cooling fans on top (angular speed proportional to active GPU utilization / tok/s, `machine_top = 0.86`).
  - `cpu` *(Host / CPU fallback / SDK orchestrator)*: Squat IC die chassis with **front chip outline, 6 side pins, and 5 top heatsink fins** (`machine_top = 0.62`).
  - `cloud` *(Cloud Gemini 4 Neon / Remote Relay)*: Tall faceted lattice spire suspended above a hovering ring plinth.
  - `subagent` *(Spawned child agent)*: Compact faceted prism satellite orbiting the OpenCode Hub, tethered by a live link beam.
- **Load Beam & Particle Semantics:**
  - **Vertical Beam Height:** `0` offline, `0.55` idle/ready, `1.0 + 2.6 * load` while actively prefilling/decoding; **solid** when online, **5-segment dashed fading up** when draining/throttled/paused.
  - **Beam Tip Diamond:** Crisp white diamond + pulsing outer cyan halo while active.
  - **Climbing Data Sparks:** Luminous diamonds climbing upward along the beam at cadence proportional to live tok/s.
  - **Floor Receipt Rings:** Expanding circular wireframe waves radiating outward across the floor plane (`r = 0.5 → 1.8`, fading alpha) on each completed turn, tool execution, or accepted speculative batch!
  - **Connected Conduits ("Roads" & "Work-in-Flight Beams"):** Glowing ground traces and elevated Bézier/orthogonal arcs connecting pylons, model stacks, SDK hubs, tool nodes, and the browser terminal, with traveling packet pulses carrying typed channels (`prompt`, `reasoning`, `text`, `tool_call`, `tool_result`, `offload`).

---

## 3. Architecture Overview (End-to-End Data & Render Flow)

```mermaid
flowchart LR
  subgraph Native["Psionic Native Engine (127.0.0.1:<port>)"]
    Kernels["Coax Metal 4 / CUDA Kernels\n(IQ4_NL, Q8_0, NVFP4, MoE, SWA, DSpark)"]
    Serve["psionic-inkling-serve\n/v1/chat/completions · /metrics · /health\n[Phase 3] /v1/telemetry/stream"]
    Kernels --> Serve
  end

  subgraph Main["Electron Main Process (apps/desktop/src/main/)"]
    Sup["PsionicProcessSupervisor\n& Hardware Probe"]
    Plugin["psionicProviderPlugin\n(live SSE tick + turn telemetry)"]
    Harness["oaWorkerHarnessPlugin\n(32K ctx, 65% obs-mask, tools)"]
    Engine["OpenAgentsEngine\n(@opencode/sdk/effect + subagents)"]
    Offload["HybridOffloadRouter\n(Local $0 vs Cloud Neon)"]
    Bus["InferenceTelemetryHub\n(30–60 Hz coalesced ring -> OA_IPC)"]

    Serve -- "SSE chunks" --> Plugin
    Serve -. "Phase 3 binary/NDJSON\ntensor frames (opt-in)" .-> Bus
    Serve -- "/health & /metrics" --> Sup
    Plugin --> Engine
    Harness --> Engine
    Sup --> Bus
    Plugin -- "tick & usage" --> Bus
    Engine -- "thought/tool/subagent/reply" --> Bus
    Offload --> Bus
  end

  subgraph Renderer["Electron Renderer (BareApp.ts · @effect/ui)"]
    Split[".oa-bare-content-split"]
    Chat["Main Pane: Chat Transcript & Composer"]
    Pane["Optional Right Pane: Inference HUD\n(WebGPU Canvas + Cut-Corner Overlay)"]

    subgraph SceneDef["web/src/client/inference-hud/"]
      Store["TelemetryRingBuffer\n+ ReplayScrubber"]
      Tiers["5-Tier Scene Definitions\n(Grid · Looped MoE · Tensor Math · SDK Pipe · Constellation)"]
    end

    subgraph Lib["@openagentsinc/effect-3d (Reusable Library)"]
      ECS["SoA World ECS + Zero-VDOM JSX"]
      Prims["GridPlane · PylonMesh · NodeGraph\nTensorMatrix · StrokeBatch · HudOverlay"]
      GPU["Multi-Pass WebGPU RenderGraph\n(HDR -> Bloom -> Tonemap -> Straight-Alpha HUD)"]
    end

    Bus -- "OA_IPC.INFERENCE_TELEMETRY\n(paused when pane closed)" --> Store
    Store --> Tiers
    Tiers --> ECS
    ECS --> Prims
    Prims --> GPU
    GPU --> Pane
    Split --> Chat
    Split --> Pane
  end
```

---

## 4. Reusable Primitives in `@openagentsinc/effect-3d`

All primitives below live inside `web/packages/effect-3d/` (`@openagentsinc/effect-3d` `v0.2.0`), exported through strict Effect v4 `Context.Service` / `Layer` / `Scope` APIs and zero-VDOM JSX intrinsics (`@openagentsinc/effect-3d/jsx-runtime`). Every primitive works on WebGPU (primary), degrades cleanly to `BrowserCanvasLayer` (Canvas2D wireframe fallback), and runs headlessly on `NativeHeadlessGpuLayer` for deterministic golden tests.

### 4.1 Proposed Package Module Layout

```text
web/packages/effect-3d/
  index.ts                      # Public barrel exports
  jsx-runtime.ts                # Zero-VDOM JSX runtime (extended intrinsics)
  jsx-dev-runtime.ts
  src/
    errors.ts                   # Effect3dError union (+ PipelineCompileError, PickingError)
    math.ts                     # Zero-alloc Float32Array Vec3, Quat, Mat4, Frustum, Ray, Spring
    geometry.ts                 # Procedural meshes (Box, Octahedron, Cylinder, Ring, Plinth, Grid)
    ecs.ts                      # SoA World + InstancedBatch + StrokeBatch + HudDrawList columns
    gpu.ts                      # GpuBackend service + WebGPU / Canvas2D / Software / NativeWgpu layers
    render-graph.ts             # Multi-pass HDR render graph, BloomPass, TonemapPass, HudPass, PickPass
    stroke.ts                   # Analytical 12-float SDF glowing stroke batch + WGSL shader
    hud.ts                      # Monochrome Grid/Arwes tokens, cut-corner frames, 2D/3D HUD widgets
    msdf-text.ts                # MSDF/SDF glyph atlas loader + zero-alloc layout & text batching
    camera.ts                   # OrbitCamera, RailCamera, critically-damped bookmark transitions
    picking.ts                  # GPU 32-bit EntityId picking + ray-AABB fallback + hover/select Stream
    stream.ts                   # TelemetryRingBuffer, Effect.Stream ingestion, deterministic ReplayBuffer
    prefabs/
      grid-plane.ts             # <GridPlane> procedural infinite/bounded fading 4m/24m WGSL floor
      monolith.ts               # <MonolithBox> dark-face occluder + crisp glowing edge cage
      pylon.ts                  # <PylonMesh> unified/gpu/cpu/cloud/subagent archetypes + beam/spark/rings
      node-graph.ts             # <NodeGraph> & <DataConduit> instanced nodes, Bézier/Manhattan links, packets
      tensor-viz.ts             # <TensorMatrix>, <ExpertField>, <AttentionArcs>, <RingCylinder>, <BarSpectrum>
      hud-widgets.ts            # <HudFrame>, <Reticle>, <TelemetryTrace>, <SegmentedMeter>, <LeaderCallout>
    engine.ts                   # Fixed/adaptive rAF fiber, DPR throttling, visibility pause, FrameTelemetry
```

### 4.2 Low-Level WebGPU Render Graph (`src/render-graph.ts` & `src/gpu.ts`)

Upgrade `GpuBackendService` from the current single-pass `DEFAULT_LIT_WGSL` renderer to a **declarative, Scope-managed 5-pass pipeline** with zero per-frame allocations:

| Pass | Render Target | Blend State | Purpose |
| --- | --- | --- | --- |
| **1. `GridAndOpaquePass`** | `hdrColor (rgba16float)` + `depth (depth24plus)` | Opaque (`depthWrite: true`) | Renders procedural `<GridPlane>` (fragment `fwidth()` AA + radial fog) and `<MonolithBox>` dark occluder faces (`FACE_SHADE = 0.008`) plus lit instanced meshes (`InstancedMeshBatch`). |
| **2. `StrokeAndGlowPass`** | `hdrColor (rgba16float)` + shared `depth` | Additive (`src-alpha`, `one`, `depthWrite: false`, `depthCompare: less-equal`) | Renders all 3D analytical SDF glowing strokes (`StrokeBatch`), Pylon beams, wireframe cages, Bézier/Manhattan data conduits, attention arcs, and traveling data sparks with HDR intensity `> 1.0` so active signals naturally trigger bloom. |
| **3. `BloomPass`** *(optional / disabled in reduced-motion)* | Half/quarter/eighth-res `rgba16float` mip chain | Replace / Additive | Quadratic-knee bright extract (`threshold = 0.85, knee = 0.25`) → 4-level separable Kawase downsample/upsample pyramid. Skipped automatically if `quality === "low"` or `prefers-reduced-motion`. |
| **4. `TonemapCompositePass`** | Swapchain (`bgra8unorm` / `rgba8unorm`) | Replace | Combines `hdrColor + bloom * 0.28`, applies `1 - exp(-c * exposure)` tone curve + subtle black lift, subtle corner vignette, and optional scanline micro-grain (`<= 0.015`). |
| **5. `HudOverlayPass`** | Swapchain (no depth) | Straight Alpha (`src-alpha`, `one-minus-src-alpha`) | Draws crisp post-tonemap 2D/projected sci-fi HUD frames (`HudFrame`), translucent label backings, telemetry traces, segmented meters, leader callouts, and `MsdfText` glyphs — guaranteed razor-sharp and readable over glowing 3D geometry. |
| **On-Demand `PickPass`** | `pickTex (r32uint, 1×1 or quarter-res)` | Replace | Executed *only* on pointer click or throttled hover (≤ 15 Hz) to read exact `EntityId` under cursor via 4-byte staging readback (zero continuous stall). |

**Core GPU Buffer Extensions in `GpuBackendService`:**
- `createInstanceBuffer(label, capacity, strideFloats)` — Scope-owned `STORAGE | COPY_DST` buffer with zero-alloc `writeRange(Float32Array, offsetFloats)` backed by `device.queue.writeBuffer`.
- `createStrokeBuffer(label, maxSegments)` — Scope-owned instanced segment buffer storing packed 3D/2D glowing strokes (`a: vec3, b: vec3, coreRadius, glowRadius, lightA, lightB, rgba, dashPattern, pulsePhase`).
- `getFrameTimings()` — Returns CPU encode ms, GPU pass ms (via optional `timestamp-query` feature when supported by Dawn/Metal), draw call count, instanced primitive count, and live VRAM bytes against `vramBudgetBytes`.

### 4.3 Analytical SDF Glowing Stroke Primitive (`src/stroke.ts`)

Every wireframe edge, beam, conduit, ring, and HUD rule flows through one GPU-instanced analytical capsule shader (2 triangles per segment, 1 draw call for up to 65,536 segments):

```ts
export interface StrokeSegmentInput {
  readonly ax: number; readonly ay: number; readonly az: number
  readonly bx: number; readonly by: number; readonly bz: number
  readonly corePx: number       // crisp inner half-width in logical px (e.g. 0.5–1.2)
  readonly glowPx: number       // outer Gaussian halo radius in logical px (e.g. 2.4–6.5)
  readonly lightA: number       // HDR intensity at endpoint A (0..3.0)
  readonly lightB: number       // HDR intensity at endpoint B (0..3.0)
  readonly rgba: RgbaTuple      // monochrome white/grey or sparse Grid Cyan
  readonly mode: "solid" | "dashed" | "pulse"
  readonly pulsePhase?: number  // 0..1 position of traveling highlight packet
}
```

- **3D Projection in Vertex Shader:** Projects endpoints `A` and `B` through `viewProj`, clips cleanly against the near plane (`z >= near`) on-GPU so lines passing behind the camera never invert, computes screen-space perpendicular normal, and expands the quad by `(corePx + glowPx) * dpr`.
- **Zero CPU Vertex Rebuilding for Static Cages:** Static wireframe cages (plinths, pylon chassis, transformer blocks) upload once and transform by per-instance `mat4` in the vertex shader; only dynamic streams (sparks, active routing arcs, oscilloscope traces) upload compact dirty slices per frame.

### 4.4 Spatial & Sci-Fi 3D Prefabs (`src/prefabs/`)

All prefabs are pure Effect v4 blueprints (`Effect<EntityHandle, Effect3dError, World | GpuBackend | Scope.Scope>`) usable both via imperative Effect composition and declarative zero-VDOM JSX:

1. **`<GridPlane>` (`grid-plane.ts`)**
   - Props: `minorSpacing` (default `4`), `majorEvery` (default `6` → `24`), `minorLight` (`0.24`), `majorLight` (`0.55`), `fogStart` (`6`), `fogEnd` (`110`), `extent` (`264`), `pulseRings?: ReadonlyArray<{ x, z, radius, alpha }>`.
   - Implemented as a single depth-writing ground quad using an analytical derivative (`fwidth(worldXZ)`) WGSL fragment shader — **1 draw call, 2 triangles**, infinitely crisp at every grazing angle and zoom level from 0.2 m to 200 m!
2. **`<MonolithBox>` (`monolith.ts`)**
   - Props: `size: Vec3Tuple`, `faceShade` (`0.008`), `edgeRgba`, `edgeLight` (`0.35..0.94`), `edgeCorePx`, `edgeGlowPx`, `cutCorners?: boolean`, `interiorFill?: number`.
   - Emits 1 dark depth-writing box + 12 analytical SDF glowing edges (optionally with 45° chamfered silhouette).
3. **`<PylonMesh>` (`pylon.ts`)**
   - Props: `archetype: "unified" | "gpu" | "cpu" | "cloud" | "subagent"`, `status: "online" | "busy" | "draining" | "stale" | "offline"`, `load: number` (`0..1`), `sparkRate: number` (sparks/sec), `plinthRings?: ReadonlyArray<{ fraction: number; label: string; highlight?: boolean }>`, `selected?: boolean`, `label?: string`.
   - Renders the exact `newland.coax` hardware geometry + vertical load beam (`beam_height = 1.0 + 2.6 * load`), diamond tip + pulsing outer halo, climbing data sparks, and on-event `triggerReceiptRing()` floor waves.
4. **`<NodeGraph>` & `<DataConduit>` (`node-graph.ts`)**
   - Props: `nodes: ReadonlyArray<GraphNode>`, `edges: ReadonlyArray<GraphEdge>`, `packets: PacketRingView`.
   - Supports 3D cubic Bézier arcs, elevated Manhattan PCB traces, and ground roads.
   - `packets` renders up to 4,096 traveling glowing diamond/capsule pulses in **1 instanced draw call** with speed, size, and intensity driven by live throughput (`tok/s`, `bytes/s`, or RPC rate).
5. **`<TensorMatrix>`, `<ExpertField>`, `<AttentionArcs>`, `<RingCylinder>`, `<BarSpectrum>` (`tensor-viz.ts`)**
   - **`<TensorMatrix>`:** GPU-instanced 2D/3D tiled grid (e.g., `16×16` or `32×32` quantization / MMA compute tiles) backed by a single `Float32Array` intensity + state buffer; supports sweeping compute wavefronts, highlight bands, and tile borders.
   - **`<ExpertField>`:** Structured `rows × cols` array of dark-core wireframe mini-pylons (e.g., `16×8 = 128` MoE experts) where height, edge HDR luminance, and incoming/outgoing spline routing arcs are driven by a compact `(expertId[k], weight[k])` top-K sparse array.
   - **`<AttentionArcs>`:** Semi-circular / parabolic glowing chord arcs spanning a token axis, distinguishing local sliding-window spans (`SWA`) from long-range global attention anchors (`Full GQA`) and solid cached-prefix walls.
   - **`<RingCylinder>`:** Segmented cylindrical ring buffer visualizing circular memory pools (KV cache pages, SWA-1024 wrap pointer, prefix snapshot slots) with read/write heads.
   - **`<BarSpectrum>`:** Instanced 3D or 2D precision bar array with threshold cut-lines (e.g., top-K / top-P logit probability towers + softcap ceiling + sampled token lock reticle).

### 4.5 Sci-Fi Monochrome HUD & Diegetic Widgets (`src/hud.ts`, `src/msdf-text.ts`)

Every HUD component runs inside Pass 5 (`HudOverlayPass`) using logical screen points (`1:1` CSS px multiplied once by `dpr`) and accepts caller-owned typed data (never retaining hidden global state):

- **`HudTheme`:** `GRID_MONOCHROME_THEME` (default) and `GRID_CYAN_ACCENT_THEME` (matching `HUD_GREY_*` + `HUD_ACCENT_*` from `hud-frame.coax`).
- **`<HudFrame>`:** Six-edge cut-corner panel with faint `0.30` perimeter, dark translucent `0.72` backing, and bright L-brackets at top-left & bottom-right.
- **`<Reticle>`:** Broken target acquisition ring with rotating tick quadrants, center crosshair, and range/zoom readout — locks smoothly onto whichever 3D entity/pylon is selected or focused!
- **`<TelemetryTrace>`:** Fixed-capacity scrolling dual-channel oscilloscope / sparkline (e.g., live decode tok/s + ITL ms) on an aligned time/value grid with explicit unit labels and range bounds.
- **`<SegmentedMeter>`:** 24-segment horizontal or radial bar with eased trailing indicator (`HudTrail` from `hud-style.coax`) for context window utilization, KV prefix cache hit %, VRAM budget, and DSpark acceptance rate.
- **`<LeaderCallout>`:** Anchors to any 3D `EntityHandle` world position, projects through the active camera, draws a subtle anchor diamond + vertical stem + 45° elbow + crisp cut-corner tag (`MsdfText`), fades smoothly when occluded or off-screen (`0.15 s` settled visibility from `hud-sight.coax`), and runs a lightweight 1D/2D de-overlap pass so callouts never collide.
- **`<MsdfText>`:** Single bundled monochrome-friendly geometric/monospace MSDF atlas (e.g., JetBrains Mono / Geist Mono / Inter metrics embedded as compact PNG+JSON, `< 120 KB`) rendering crisp text at any size from `9 px` telemetry readouts to `24 px` extended uppercase titles (`TRACKING +0.12em`), with automatic ellipsis fitting (`hd_text_fit`).

### 4.6 Camera, Picking, Streaming & Replay (`src/camera.ts`, `src/picking.ts`, `src/stream.ts`)

- **`CameraRig` Service:**
  - Spherical orbit (`theta`, `phi`, `radius`, `target`) with critically-damped spring smoothing (`stiffness`, `damping`), pointer drag orbit, shift-drag pan, wheel zoom-to-cursor, and named **Camera Bookmarks** (`flyTo(bookmark, { durationMs: 420 })`) so clicking any Pylon or pressing `1`–`5` glides smoothly between macro topology and low-level tensor math.
  - Respects `prefers-reduced-motion` (instant snap instead of camera swoop, reduced idle rotation).
- **`PickService`:**
  - Hover & click hit-testing returning `Stream.Stream<PickEvent>` (`{ kind: "hover" | "select" | "double_click", entityId: EntityId | null, worldPos?: Vec3Tuple }`).
- **`TelemetryRingBuffer<T>` & `ReplayController`:**
  - Lock-free / zero-GC ring buffer storing the last **N = 600 telemetry frames** (~20 seconds at 30 Hz, or full turn history at keyframe cadence).
  - Supports **Live**, **Freeze (`Space`)**, and **Scrub (`←`/`→` or HUD timeline bar)** — letting the user pause mid-inference and scrub backward frame-by-frame to inspect an exact MoE routing decision, DSpark draft rejection, KV cache wrap, or tool-call emission!

---

## 5. Desktop 3D Inference Visualizer: From Tensor Math to Browser Stream

All domain-specific scene definitions live in `web/src/client/inference-hud/` and compose `@openagentsinc/effect-3d` primitives into **one continuous, spatial 3D world on The Grid** with **five camera-selectable zoom tiers** (accessible via `1–5` keys, compact top HUD tier tabs, or clicking directly on any station/pylon to dive deeper).

### 5.1 Spatial Map of the Full Inference Pipeline

```mermaid
flowchart LR
  subgraph Z0["Station 1 · Hardware Pylon (x = -12)"]
    HW["Apple Silicon Unified Tower\nor NVIDIA CUDA Blade Rack\n+ Memory Budget Plinth Rings"]
  end

  subgraph Z1["Station 2 · Psionic Tensor Core (x = -4)"]
    Core["48-Slot Looped MoE Monolith\n6 Prelude -> 12x3 Loop Core -> 6 Postlude\n128-Expert Field · 5:1 SWA/Full KV Ring\nDSpark Drafter Satellite · Logit Head"]
  end

  subgraph Z2["Station 3 · OpenCode Effect Hub (x = +5)"]
    SDK["psionicProviderPlugin\noaWorkerHarnessPlugin (32K · 65% gate)\nOpenAgentsEngine + Tool Outriggers\nSpawned Subagent Satellites"]
  end

  subgraph Z3["Station 4 · Browser / BareApp Terminal (x = +12)"]
    UI["Electron IPC Conduit -> BareApp\nStreaming Thought / Tool / Markdown\nFloor Receipt Rings"]
  end

  subgraph Z4["Horizon · Cloud & Hybrid Offload (z = -14)"]
    Cloud["Cloud Gemini 4 Neon Spire\nHybridOffloadRouter ($0 Local <-> Cloud)"]
  end

  HW == "Zero-copy mmap / VRAM bus" ==> Core
  Core == "127.0.0.1:18794/v1 SSE\n(reasoning / text / tool_calls)" ==> SDK
  SDK == "OA_IPC.EVENT\n(thought / command / view / reply)" ==> UI
  SDK -. "HybridOffloadRouter\n(Cloud fallback / $0 local offload)" .-> Cloud
```

### 5.2 The Five Zoom Tiers (What the User Sees & Inspects)

#### Tier 1 (`1 · OVERVIEW`): Macro Grid Pipeline Topology *(Default Right-Pane View)*
A stark black-and-white tactical diorama on The Grid showing the entire live request lifecycle at a glance:
- **Hardware Pylon (`x = -12`):** Automatically takes the user's real machine archetype from `LocalModelHardwareSnapshot` (`unified` crystal-capped Mac tower on Apple Silicon; `gpu` twin-fan blade rack on NVIDIA CUDA; `cloud` spire when running Cloud Gemini 4 Neon without a local server). Plinth concentric rings display real `InkMemoryBudget` shares (`weights`, `kv_cache`, `scratchpad`, `headroom`).
- **Psionic Tensor Core Monolith (`x = -4`):** Dark-faced chamfered monolith enclosing the glowing vertical 48-slot transformer spine. During **Prefill**, a bright horizontal sweep wave climbs the stack rapidly; during **Decode**, a rhythmic vertical pulse traverses Prelude → 3× Loop Core → Postlude → LM Head on every token. Beside it sits the **DSpark Satellite** (`mtp.safetensors`, illuminated when `dsparkActive === true`, dim wireframe when disabled) and the **KV Cache Cylinder** showing real `cachedTokens / promptTokens` fill.
- **Loopback SSE Conduit (`x = -4 → +5`):** Glowing vector bridge with traveling typed packets:
  - Hollow diamond pulses = `reasoning_content` (thinking tokens)
  - Solid bright square pulses = `content` (assistant reply tokens)
  - Bracketed chevron pulses = `tool_calls` (structured JSON tool invocations)
- **OpenCode v2 Effect Hub (`x = +5`):** Octagonal wireframe station representing `OpenAgentsEngine` + `psionicProviderPlugin` + `oaWorkerHarnessPlugin`:
  - Perimeter ring meter showing active context fill against `effectiveContextTokens` (`8K / 16K / 32K`) with a crisp tick mark at the **65% KV-preserving observation-mask threshold** (`7495378cc4`).
  - **Tool Outrigger Pads** radiating off the hub (`Read`, `Edit`, `Bash`, `Grep`, `Search`) that flare bright white/cyan with round-trip beam pulses whenever `command` or `view` events execute.
  - **Subagent Constellation Ring:** Every live subagent tracked by `OpenAgentsEngine` (`612c98c51b`) spawns an orbiting `subagent` mini-pylon tethered to the hub; clicking it highlights or opens its transcript!
- **Electron Browser Terminal (`x = +12`):** Echoes `metaverse/worlds/grid.coax`'s iconic Pylon terminal (desk + screen monolith). Incoming packets trigger glowing scan sweeps across the miniature wireframe screen and radiate expanding **floor receipt rings** on turn completion.
- **Horizon Cloud Spire (`z = -14`):** Shows `Gemini 4 Neon` remote gateway; when `HybridOffloadRouter` routes System-One background tasks locally at `$0.00` vs. cloud USD credits, directional beams light up honestly between the Hub, Local Pylon, and Cloud Spire.

#### Tier 2 (`2 · LOOP CORE`): Looped MoE Transformer Macro-Architecture
Clicking the Psionic Tensor Core (or pressing `2`) flies the camera into a cut-away 3D architectural view of **`inkling2_loop` (26.4B total / 3.4B active / 5.4B activations per token)**:
- **Three Distinct Architectural Zones (48 Logical Slots from 24 Physical Blocks):**
  1. **Prelude Stack (`6` physical blocks, slots `0..5`):** Vertical dark-core slabs at the base; entry embedding (`tok_embd` Q8_0 + `tok_norm` RMSNorm) glows at floor level.
  2. **Recurrent Loop Core (`12` physical blocks × `3` passes = slots `6..41`):** Rendered as a **helical 3-pass recurrence torus/spiral** around the central 12 physical blocks! Each pass (`L=1`, `L=2`, `L=3`) lights a distinct concentric orbit ring, with `loop_ctrl_{down,gain,forget}` gate valves pulsing along the `q/k/v/ffn` return channels and a residual delta meter (`‖Δh‖₂`) quantifying how much additional reasoning work Pass 2 and Pass 3 performed!
  3. **Postlude Stack (`6` physical blocks, slots `42..47`) + Final `out_res_query` / `out_norm` / LM Head (`200,058` vocab).**
- **5:1 Hybrid Attention Visualization:**
  - The **40 SWA-1024 logical slots** show compact cyan/white local-window rings capped at `1,024` tokens.
  - The **8 Global Full-Attention GQA slots** emit long, high-altitude parabolic attention arcs spanning the entire prompt prefix (`up to 32,768 tokens`), visually illustrating Inkling 2 Mini's 1,024-token Local Recency Law and why `oaWorkerHarnessPlugin` preserves an append-only prefix!
- **KV Prefix Cache Wall:** A segmented cylindrical ring alongside the tower separates **Reused Cached Prefix** (solid steady bright block, e.g., `94.2% hit`) from **Newly Prefilled Prompt** (bright sweeping edge) and **Active Decode Tail** (growing tip).

#### Tier 3 (`3 · TENSOR MATH`): Lowest-Level Silicon & Kernel Microscope
Diving into an active block (or pressing `3`) exposes four synchronized low-level micro-instruments rendered as crisp 3D spatial structures on a zoomed-in micro-grid:
1. **Quantized Weight & Matrix-Multiply Tile Engine (`<TensorMatrix>`):**
   - Visualizes live `IQ4_NL` (16-level non-linear lookup table blocks), `Q8_0` (`17 × u16` / 32-weight blocks + f16 scale), or native `NVFP4`/`MXFP8` weight streams feeding into **Metal 4 BF16 Neural Accelerator (`am_matmul_bf16`)** or **CUDA Tensor Core MMA** compute tiles.
   - Visually contrasts **Prefill (compute-bound batched GEMM, `B = 1024..3072` — full glowing 2D tile matrix wavefront)** vs. **Decode (memory-bandwidth-bound GEMV, `B = 1` — rapid razor-sharp vector sweeps)**.
2. **128-Expert Sparse MoE Router Field (`<ExpertField>`):**
   - A `16 × 8` matrix of 128 mini-pylons on the floor (`n_expert = 128`, `d = 2304`, `n_ff_exp = 1152`).
   - On every sampled token, the central router prism (`ffn_gate_inp` + `ffn_exp_probs_b`) shoots **8 weighted Bézier routing beams** to the active **Top-8 experts** (`n_expert_used = 8`). Selected expert pylons rise to height proportional to `exp_wts` and discharge into the `SiLU × mul` gather bus (`moe_gu` → `moe_out`).
   - Over a turn, a faint persistence heatmap across the 128 plinths reveals **expert specialization** (e.g., code syntax vs. tool JSON vs. prose reasoning experts!).
3. **DSpark Speculative Drafter vs. Target Verification (`mtp.safetensors`):**
   - A horizontal verification track showing **Markov draft tokens** (`K = 1..8`) projected ahead as dim translucent wireframe ghost-blocks (`K_DSPARK_MARKOV_STEP`), followed by a single batched target verification sweep (`ink_verify_draft`, 0 ULP parity) that **snaps accepted drafts to solid bright white/cyan** and **dissolves the first rejected branch**, accompanied by live acceptance-length & speedup (`1.8×–2.6×`) readouts.
4. **Logit Softcap & Top-K/Top-P Sampler Telescope (`<BarSpectrum>`):**
   - A 3D semicircle of ranked candidate token towers (`top-8` / `top-16` post-`K_SOFTCAP`, `temp=0.6`, `top_p=0.95`, `top_k=40`), with crisp `MsdfText` token-piece labels (`"const"`, `" {"`, `"\n"`, `<|thinking|>`) floating above each bar, a horizontal `top_p` cutoff plane, a Shannon entropy gauge, and a target reticle locking onto the winning sampled token before firing it out to the SSE pipe!

#### Tier 4 (`4 · SDK PIPELINE`): OpenCode v2 → Electron IPC → Browser Stream Schematic
Pressing `4` switches to an Agatha King / Rocinante style 3D technical schematic tracking every software hop from raw generated bytes to pixels on screen:
1. **`psionic-inkling-serve` HTTP/SSE Emitter:** Channel state machine (`channel 1: thinking` / `channel 2: text` / `channel 3: tool_json` / `channel 4: tool_text`), JSON Schema FSM state (`vocab_table`), chunk flush latency.
2. **`psionicProviderPlugin` (`web/src/opencode/psionicProviderPlugin.ts`):** Request normalization indicator (`temp=0.6, top_p=0.95, top_k=40, reasoning_effort`), text-only media strip badge, `wrapPsionicResponseForTelemetry` passthrough stream counter, retry/restart guard state.
3. **`oaWorkerHarnessPlugin` (`web/src/opencode/oaWorkerHarnessPlugin.ts`):** Context budget tank (`promptTokens / effectiveContextTokens`), append-only vs. 65% epoch obs-mask gate indicator, dynamic tool-spill meter (`8K / 4K / 2.5K chars`), FaithCheck verification status.
4. **`OpenAgentsEngine` Event Multiplexer (`web/src/opencode/OpenAgentsEngine.ts`):** Live channel lanes splitting events into `thought`, `command`, `view`, `reply`, `permission_asked`, `subagent_*`, and `usage`.
5. **Electron IPC & `BareApp.ts` Renderer:** `OA_IPC.EVENT` frame rate, queue depth, streaming Markdown parser throughput, and end-to-end token-to-pixel latency waterfall (`GPU step ms` → `SSE hop` → `OpenCode parse` → `IPC` → `DOM paint`).

#### Tier 5 (`5 · CONSTELLATION`): Multi-Model, Subagents & Hybrid Offload View
When multiple subagents are active or hybrid cloud/local routing is engaged:
- Displays the root coordinator session at center surrounded by orbiting **Subagent Pylons** (each displaying status, tool count, elapsed time, and worktree label), connected to both the **Local Psionic Pylon (`$0.00`)** and the **Cloud Gemini 4 Neon Spire (`USD credits`)**.
- Clicking any Subagent Pylon selects it with the `<Reticle>`, displays its live leader callout, and offers a one-click **"Open Transcript"** action switching the right pane cleanly to that subagent's transcript tab!

### 5.3 Persistent Cut-Corner Sci-Fi HUD Chrome (Overlaid in Pass 5)

Regardless of active zoom tier, four ultra-clean, low-clutter monochrome HUD rails frame the viewport without obscuring the 3D scene:
- **Top-Left Cut-Corner Title Block:** Model & Backend identity (`INKLING 2 MINI · PSIONIC METAL 4` or `GEMINI 4 NEON · CLOUD`), active phase pill (`IDLE` | `PREFILL` | `THINKING` | `TOOL CALL` | `STREAMING`), and **Truthfulness Provenance Chip** (`LIVE TENSOR PROBE` | `LIVE RUNTIME TELEMETRY` | `SCHEMATIC`).
- **Top-Right Tier & Controls Rail:** Compact numbered tier chips (`1 GRID`, `2 LOOP`, `3 TENSOR`, `4 PIPE`, `5 SWARM`), monochrome/cyan accent toggle (`M`), pause/replay toggle (`Space`), camera reset (`R`), and pop-out/expand button.
- **Bottom-Left Live Instrumentation Rail:**
  - `<TelemetryTrace>` scrolling live **Decode `tok/s`** & **ITL `ms`** waveform.
  - Three `<SegmentedMeter>` banks: **KV PREFIX HIT %**, **CTX FILL (`tok / max`)**, and **VRAM / RAM HEADROOM** (plus **DSPARK ACCEPT** when active).
- **Bottom-Right Inspector & Replay Scrubber:**
  - Selected-entity inspector card (shows real metrics for whichever Pylon, Layer Slot, Expert, Tool Node, or Subagent is currently clicked/locked by the `<Reticle>`).
  - Compact timeline scrubber (`LIVE` dot or `FROZEN -4.2s`) when paused for frame-by-frame inspection.

---

## 6. Real-Time Telemetry & Instrumentation Contract

To uphold the repository's **zero-UI-that-lies** invariant while delivering immediate value on Day 1, instrumentation rolls out in two clean layers sharing one versioned Effect `Schema` contract (`web/src/shared/inference-telemetry.ts`).

### 6.1 Unified Telemetry Event Schema (`web/src/shared/inference-telemetry.ts`)

```ts
export type TelemetryProvenance =
  | "live_tensor_probe"       // Real GPU/runtime readback from psionic-inkling-serve /v1/telemetry/stream
  | "live_runtime_telemetry"  // Real SSE, /health, /metrics, OpenAgentsEngine, and IPC observations
  | "architectural_schematic" // Structural animation paced by live runtime telemetry (explicitly badged)

export type InferencePhase =
  | "idle"
  | "booting"
  | "prefill"
  | "reasoning"
  | "tool_call"
  | "tool_exec"
  | "streaming"
  | "verifying"
  | "aborted"
  | "error"

export interface InferenceTelemetryFrame {
  readonly schemaVersion: 1
  readonly seq: number
  readonly tsMs: number
  readonly conversationId: string | null
  readonly providerId: "psionic" | "openagents" | string
  readonly modelId: string
  readonly provenance: TelemetryProvenance
  readonly phase: InferencePhase

  // Hardware & memory (from LocalModelSnapshot + InkMemoryBudget)
  readonly hardware: {
    readonly archetype: "unified" | "gpu" | "cpu" | "cloud"
    readonly deviceName: string
    readonly backend: string
    readonly weightsMb: number
    readonly kvCacheMb: number
    readonly scratchMb: number
    readonly totalMb: number
    readonly headroomMb: number
  }

  // Real-time stream & cache metrics (Phase A — available immediately)
  readonly runtime: {
    readonly promptTokens: number
    readonly cachedTokens: number
    readonly cacheHitRate: number       // 0..1
    readonly completionTokens: number
    readonly reasoningTokens: number
    readonly ctxLimit: number
    readonly instantTokPerSec: number   // 500ms sliding window
    readonly turnAvgTokPerSec: number
    readonly lastItlMs: number
    readonly prefillMs: number
    readonly dsparkEnabled: boolean
    readonly dsparkActive: boolean
    readonly costUsd: number            // 0 for local Psionic; USD for cloud
    readonly activeChannel: "none" | "thinking" | "text" | "tool_json" | "tool_text"
    readonly lastTokenPreview: string   // bounded <= 16 chars
  }

  // OpenCode SDK & Harness state (Phase A — available immediately)
  readonly pipeline: {
    readonly harnessObsMaskTriggered: boolean
    readonly harnessCtxFraction: number // 0..1 (65% threshold for psionic)
    readonly activeTools: ReadonlyArray<{
      readonly id: string
      readonly name: string
      readonly state: "running" | "done" | "error"
      readonly elapsedMs: number
    }>
    readonly subagents: ReadonlyArray<{
      readonly id: string
      readonly label: string
      readonly status: "running" | "completed" | "failed"
      readonly toolCount: number
    }>
    readonly hybridOffload: {
      readonly localOffloadCount: number
      readonly cloudFallbackCount: number
      readonly lastRoute: "local" | "cloud" | "none"
    }
    readonly stageLatencyMs: {
      readonly gpuStepMs: number
      readonly sseParseMs: number
      readonly sdkDispatchMs: number
      readonly ipcHopMs: number
    }
  }

  // Optional deep tensor probe sample (Phase B — populated ONLY when /v1/telemetry/stream is live)
  readonly tensorProbe: TensorProbeSample | null
}

export interface TensorProbeSample {
  readonly stepPos: number              // current KV sequence position
  readonly tokenId: number
  readonly tokenPiece: string
  readonly loopCount: number            // 3 for Inkling 2 Mini
  readonly slotCount: number            // 48 logical slots (6 prelude + 12*3 loop + 6 postlude)
  readonly activeSlot: number           // 0..47 or -1 for full-step aggregate
  /** Per-slot residual L2 delta norm (compact Float32 array, len <= 48). */
  readonly slotDeltaNorms: ReadonlyArray<number>
  /** Sampled MoE layer top-8 active experts & normalized routing weights. */
  readonly moeSample: {
    readonly slot: number
    readonly pass: number               // 0=prelude/postlude, 1..3=loop pass
    readonly expertIds: ReadonlyArray<number>    // length 8, values 0..127
    readonly expertWeights: ReadonlyArray<number> // length 8, sum ~ 1.0
  } | null
  /** Real DSpark speculative draft/verify step result, if DSpark ran on this step. */
  readonly dsparkStep: {
    readonly draftedIds: ReadonlyArray<number>
    readonly acceptedCount: number
    readonly draftMs: number
    readonly verifyMs: number
  } | null
  /** Top-8 post-softcap logit probabilities & Shannon entropy from ink_logits(). */
  readonly logitsTopK: {
    readonly entropyBits: number
    readonly candidates: ReadonlyArray<{
      readonly tokenId: number
      readonly piece: string
      readonly prob: number
      readonly chosen: boolean
    }>
  } | null
  /** Per-stage GPU kernel timings in microseconds (Metal/CUDA command buffer timestamps). */
  readonly kernelUs: {
    readonly embedUs: number
    readonly attnUs: number
    readonly moeRouterUs: number
    readonly moeFfnUs: number
    readonly lmHeadUs: number
    readonly dsparkUs: number
  }
}
```

### 6.2 Phase A: Live Runtime Telemetry (Zero C Changes Required)
Already wire-ready by extending three existing TypeScript hooks:
1. **`psionicProviderPlugin.ts` (`wrapPsionicResponseForTelemetry`):** Today it captures every SSE chunk (`choices[0].delta.{reasoning_content,content,tool_calls}`) and invokes `onTelemetry` only once at `[DONE]`. Add an optional `onStreamTick?: (tick: PsionicStreamTick) => void` throttled to **30 Hz** emitting `phase`, `activeChannel`, sliding-window `instantTokPerSec`, `lastItlMs`, `tokenCountSoFar`, and `lastTokenPreview`.
2. **`OpenAgentsEngine.ts` + `HybridOffloadRouter.ts`:** Forward `turn_started`, `thought`, `command`, `view`, `reply`, `subagent_*`, `usage`, and offload route decisions into `InferenceTelemetryHub` in `apps/desktop/src/main/desktop.ts`.
3. **`PsionicProcessSupervisor`:** When the right pane is open, poll `GET /metrics` (already implemented in `psionic/platform/inkling-serve.c:1623,3757`!) at 2 Hz for cumulative Prometheus ITL histogram buckets, prefix cache hit/query counts, and `m_spec_draft_tokens`. Stop polling immediately when the right pane closes.

### 6.3 Phase B: Zero-Overhead Opt-In C Tensor Probe (`GET /v1/telemetry/stream`)
Add a dedicated loopback-only NDJSON/SSE endpoint `GET /v1/telemetry/stream` in `psionic/platform/inkling-serve.c` paired with a lightweight readback hook in `inkling-engine.h` / `inkling-metal.c` / `inkling-cuda.c`:
- **Zero cost when nobody is watching:** Guard every probe site with a single relaxed atomic check:
  ```c
  if (__builtin_expect(atomic_load_explicit(&sv->telemetry_clients, memory_order_relaxed) == 0, 1)) {
      /* hot path: zero GPU readbacks, zero allocations, zero syscalls */
  }
  ```
- **< 1% tok/s impact when subscribed:**
  - Sample deep tensor readbacks at most **once every `K` decode steps** (default `K = 4`, configurable via `?stride=4&max_hz=20`), so a 45 tok/s Metal decode performs ~11 tiny asynchronous readbacks per second (`< 4 KB` total per sample from unified memory / pinned host buffer — **no `MTLCommandBuffer` pipeline flush** on un-sampled steps!).
  - **What is read back (tiny fixed buffers):**
    - `exp_slots` & `exp_wts` for 1 rotating layer slot per sampled step (16 × 4 B = 64 B) — cycling across prelude, loop pass 1, loop pass 2, loop pass 3, and postlude so all 48 slots stay continuously updated.
    - Residual L2 norm scalar per slot written by existing `K_MIX_RMSNORM` / `K_ADD` reduction (48 × 4 B = 192 B).
    - Top-8 logits already on CPU inside `ink_sample()` / `ink_logits()` (0 extra GPU work!).
    - DSpark `drafted_ids[0..7]` + `accepted_count` already on CPU inside `ink_verify_draft()` (0 extra GPU work!).
    - `InkMemoryBudget` snapshot once on stream open (0 per-token cost!).
  - **Strict Loopback & Bounded Client Cap:** Allows at most 2 concurrent loopback subscribers; drops oldest frame in a 64-slot ring buffer if a consumer stalls so slow UI rendering **can never backpressure or block GPU inference**.

---

## 7. OpenAgents Desktop Right-Pane UX & Electron Integration

### 7.1 Unified Optional Right Split Pane (`web/src/client/BareApp.ts` & `web/src/styles.bare.css`)

Commit `612c98c51b` already established `.oa-bare-content-split` hosting `<main class="oa-bare-shell">` on the left and `.oa-subagent-pane` on the right (`440px`, `max-width: 48%`, `min-width: 320px`). Rather than stacking multiple competing drawers, generalize this slot into a single **Optional Right Split Pane (`.oa-right-pane`)**:

- **Two Coexisting Modes (never stacked side-by-side):**
  1. **`inference` (3D Inference HUD):** `@openagentsinc/effect-3d` WebGPU `<canvas>` filling 100% of the pane with crisp cut-corner HUD overlays.
  2. **`subagent` (Subagent Transcript):** The existing live subagent transcript & steer pane from `612c98c51b`.
  - When both are active, a minimal 28 px Institute Noir mode strip at the top of the right pane lets the user flip seamlessly between `3D Inference HUD` and `Subagents (N)` (or pop out the 3D Inference HUD into a second Electron window in a future milestone).
- **Resizable Split & Full-Width Expand:**
  - 4 px draggable splitter handle (`380px` default, `340px` min, `60%` max, persisted in `DesktopPrefs.inferenceViewerWidthPx`).
  - One-click **Expand / Restore** button inside the HUD top-right rail temporarily expands the 3D viewer to 75% width for deep Tier 3 tensor inspection without losing chat scroll position.
- **Pop-Open Behavior As the User Talks:**
  - Add persisted preference `inferenceViewerMode: "manual" | "auto_on_stream" | "off"` in `DesktopPrefs` (`apps/desktop/src/main/storage.ts`):
    - **`manual` (default on first launch, non-intrusive):** Subtle monochrome header toggle pill next to the subagents pill (cube/grid icon + live `42.3 tok/s` micro-readout while streaming; shortcut `Cmd+Shift+I` / `Ctrl+Shift+I`).
    - **`auto_on_stream` ("Pop open while talking"):** As soon as the user submits a message (`turn_started`), the right pane smoothly opens (`220ms cubic-bezier(0.22, 1, 0.36, 1)`) without stealing keyboard focus from the chat composer. If the user manually closes it during a turn, it respects that dismissal for the remainder of the turn.
    - **`off`:** Hides the header toggle pill and disables all telemetry hub work completely.
  - Also expose a toggle in **Settings → Local Models (Psionic) / Appearance**: `"Auto-open 3D Inference HUD while streaming"`.

### 7.2 Electron Main-Process & IPC Contract (`apps/desktop/src/`)

- **New IPC channels (`apps/desktop/src/shared/ipc.ts`):**
  - `OA_IPC.INFERENCE_TELEMETRY: "oa:desktop:inference-telemetry"` — dedicated main → renderer push channel for `InferenceTelemetryFrame` (coalesced at ≤ 30 Hz in main process; **completely suppressed when renderer sends `inferenceViewerSetSubscribed({ subscribed: false })`**).
  - New `ideInvoke` methods on `OA_IPC.IDE_INVOKE`:
    - `inferenceViewerSetSubscribed({ subscribed: boolean, wantTensorProbe: boolean })` — activates/deactivates `InferenceTelemetryHub` streaming, `/metrics` 2 Hz polling, and Phase 3 `/v1/telemetry/stream` sideband subscription.
    - `inferenceViewerSetPrefs({ mode, widthPx, accentMode, defaultTier })` — persists viewer preferences in `desktop.db`.
- **SQLite Preferences Extension (`apps/desktop/src/main/storage.ts`):**
  ```ts
  readonly inferenceViewerMode: "manual" | "auto_on_stream" | "off" // default: "manual"
  readonly inferenceViewerWidthPx: number                            // default: 460
  readonly inferenceViewerAccent: "mono" | "cyan"                    // default: "cyan"
  readonly inferenceViewerDefaultTier: 1 | 2 | 3 | 4 | 5             // default: 1
  ```
- **Electron 45 WebGPU Readiness (`apps/desktop/src/main/windows/early.ts`):**
  - Electron 45 ships Chromium with WebGPU enabled by default on macOS (Metal), Windows (D3D12), and Linux (Vulkan) inside sandboxed renderers (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`).
  - On first viewer mount, `@openagentsinc/effect-3d` tries `BrowserWebGpuLayer` (`powerPreference: "low-power"` when local Psionic inference is active to minimize GPU queue contention, or default adapter on single-GPU Apple Silicon); if `navigator.gpu` or adapter creation fails, it falls back seamlessly to `BrowserCanvasLayer` (crisp 2D projected wireframe + full HUD!) and notes `CANVAS2D FALLBACK` in the bottom metadata strip.
- **Lifecycle & Zero Idle Cost:**
  - Closing the right pane calls `inferenceViewerSetSubscribed({ subscribed: false })` and closes the `@openagentsinc/effect-3d` Effect `Scope` (`vramAllocatedBytes() === 0`).
  - `document.visibilityState === "hidden"` or Electron `win.on("minimize")` / `win.on("blur")` automatically drops the render loop to `0 FPS` (hidden) or `15 FPS` (unfocused idle), immediately resuming `60 FPS` on active inference or pointer interaction.

---

## 8. Performance, Memory & Quality Budgets

Because the primary local target is running a **17.6 GB looped MoE model (`psionic-inkling-serve`)** simultaneously on the **same GPU**, strict quantitative budgets are mandatory:

| Resource / Metric | Hard Budget | Enforcement Mechanism |
| --- | --- | --- |
| **WebGPU VRAM footprint** | **≤ 64 MB** (target `< 24 MB`) | Passed directly to `GpuBackendConfig.vramBudgetBytes = 64 * 1024 * 1024`; exceeded allocations fail cleanly with typed `OutOfVramError` and downgrade to low-memory tier. |
| **GPU frame time (at 460×900 pane)** | **≤ 1.5 ms** (WebGPU active) | Analytical fragment grid (1 draw), instanced SDF stroke batch (1 draw), instanced monolith/pylon/tensor batches (≤ 8 draws), ≤ 4-level Kawase bloom; **total ≤ 18 draw calls/frame**. |
| **Impact on Psionic decode `tok/s`** | **< 2.0% regression** (open vs. closed) | Auto-cap DPR at `1.5×` while `phase !== "idle"`, cap telemetry stream at 30 Hz, throttle Phase 3 GPU readback stride `K = 4`, disable bloom automatically if GPU frame time exceeds `4 ms` for 10 consecutive frames. |
| **JS Heap / GC pressure** | **0 per-frame object allocations** in hot render loop | Pre-allocated `Float32Array` instance/stroke/HUD staging buffers and fixed-capacity `TelemetryRingBuffer`; verified via Vitest microbenchmark & Chrome heap snapshot. |
| **Scope close leak ceiling** | **0 live GPU resources, 0 bytes VRAM** | Verified across 50 consecutive mount/unmount cycles in automated browser + headless tests. |
| **Bundle size impact on `apps/desktop`** | **≤ 120 KB gzipped** (code + MSDF atlas) | Zero Three.js, zero React, zero `@webgpu/types` runtime deps; lazy-loaded via dynamic `import()` only when the user opens the Inference HUD pane so cold Electron startup time (`rendererAssetsServed`) regresses by **0 ms**. |

---

## 9. Phased Implementation Plan & Acceptance Gates

### Phase 1 — `@openagentsinc/effect-3d` Sci-Fi HUD & Grid Graphics Primitives (`v0.2.0`)
**Target:** `web/packages/effect-3d/`  
**Deliverables:**
- [ ] Upgrade `src/gpu.ts` + add `src/render-graph.ts`: multi-pass HDR `rgba16float` render graph, quadratic-knee `BloomPass` matching `metaverse/engine/render/shade/post.coax`, exponential tone mapping, straight-alpha `HudOverlayPass`, and on-demand `PickPass`.
- [ ] Add `src/stroke.ts`: GPU-instanced analytical SDF glowing stroke renderer (3D & 2D, solid/dashed/pulse, near-plane clipped).
- [ ] Add `src/prefabs/{grid-plane,monolith,pylon,node-graph,tensor-viz}.ts`: `<GridPlane>`, `<MonolithBox>`, `<PylonMesh>` (`unified`/`gpu`/`cpu`/`cloud`/`subagent` + beam + climbing spark + floor receipt rings), `<NodeGraph>` + `<DataConduit>`, `<TensorMatrix>`, `<ExpertField>`, `<AttentionArcs>`, `<RingCylinder>`, `<BarSpectrum>`.
- [ ] Add `src/hud.ts` & `src/msdf-text.ts`: `GRID_MONOCHROME_THEME` / `GRID_CYAN_ACCENT_THEME`, `<HudFrame>` (6-edge 45° cuts + bright corner arms), `<Reticle>`, `<TelemetryTrace>`, `<SegmentedMeter>`, `<LeaderCallout>`, and bundled monochrome `<MsdfText>`.
- [ ] Add `src/camera.ts`, `src/picking.ts`, `src/stream.ts`: damped `OrbitCamera` + bookmark `flyTo`, entity picking stream, zero-alloc `TelemetryRingBuffer` + `ReplayController`.
- [ ] Ship an interactive standalone showcase in `web/packages/effect-3d/examples/grid-hud.tsx` demonstrating The Grid, animated Pylons, 128-expert MoE routing field, and cut-corner monochrome HUD.

**Phase 1 Acceptance Gate:**
1. `pnpm --dir web/packages/effect-3d test` + `pack:check`: 100% pass, strict `tsc --noEmit`, zero external runtime deps beyond peer `effect`.
2. Real headless Chrome WebGPU E2E (`coax/web/tool.sh shot`) against `examples/grid-hud.html` verifies `backend=webgpu`, ≤ 18 draw calls, HDR bloom active, MSDF text legible, Canvas2D fallback renders cleanly when `navigator.gpu` is stubbed absent, and Scope teardown leaves `vramBytes === 0` and `liveResources === 0`.

### Phase 2 — OpenAgents Desktop Right-Pane Integration & Live Runtime Telemetry (Phase A Data)
**Target:** `web/src/shared/inference-telemetry.ts`, `web/src/client/inference-hud/`, `web/src/client/BareApp.ts`, `web/src/opencode/`, `apps/desktop/src/`  
**Deliverables:**
- [ ] Add `web/src/shared/inference-telemetry.ts` Effect `Schema` contract and `InferenceTelemetryHub` in `apps/desktop/src/main/` coalescing live events from `psionicProviderPlugin` (30 Hz stream ticks), `OpenAgentsEngine` (`thought`/`command`/`view`/`reply`/`subagent_*`), `HybridOffloadRouter`, and `PsionicProcessSupervisor` (`/health` + 2 Hz `/metrics`).
- [ ] Extend `apps/desktop/src/shared/ipc.ts` & `storage.ts` with `OA_IPC.INFERENCE_TELEMETRY`, subscription toggle, and `inferenceViewer*` prefs.
- [ ] Generalize `.oa-subagent-pane` in `BareApp.ts` + `styles.bare.css` into unified resizable `.oa-right-pane` supporting `3D Inference HUD` and `Subagents` modes, header toggle pill (`Cmd+Shift+I`), and `auto_on_stream` pop-open behavior (lazy-loaded bundle, 0 ms cold-boot impact).
- [ ] Implement the 5-tier scene definitions in `web/src/client/inference-hud/` (`Tier1Overview`, `Tier2LoopCore`, `Tier3TensorMath`, `Tier4SdkPipeline`, `Tier5Constellation`) driven 100% by real runtime telemetry, with honest `LIVE RUNTIME TELEMETRY` / `SCHEMATIC` provenance badges.

**Phase 2 Acceptance Gate:**
1. `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test` and `pnpm --dir web test -- BareApp PsionicProvider OpenCodeEngine`: 100% green, verifying Web/iOS/Android show zero regressions and Electron cold boot does not import `effect-3d` until opened.
2. **Real installed Desktop E2E with live Inkling 2 Mini & Cloud Neon turns:**
   - Enable `auto_on_stream`, send a real multi-tool coding prompt: right pane smoothly pops open without stealing composer focus; Pylon beam, KV cache fill, SSE conduit packets, tool outrigger pulses, and terminal receipt rings animate from live real turn data; switching tiers `1`–`5` glides smoothly; clicking a live subagent pylon jumps to its transcript; closing the pane drops GPU usage to 0% and releases 100% of VRAM (verified over 50 open/close cycles).

### Phase 3 — Native Psionic Low-Level Tensor Probe (`GET /v1/telemetry/stream`)
**Target:** `psionic/platform/inkling-{engine.h,serve.c,metal.c,cuda.c}` + `apps/desktop/src/main/psionic/`  
**Deliverables:**
- [ ] Add atomic-guarded telemetry sampling hook in `inkling-engine.h` and implement lightweight strided readbacks (`stride=4`, `< 4 KB/sample`) in `inkling-metal.c` and `inkling-cuda.c` capturing real:
  - Per-slot residual L2 delta norms across all 48 logical slots (Prelude, Loop Pass 1/2/3, Postlude)
  - Real Top-8 MoE expert IDs & weights (`exp_slots`, `exp_wts`)
  - Real DSpark draft IDs, acceptance mask, and draft/verify timings
  - Real Top-8 post-softcap logit candidates, probabilities, and Shannon entropy
  - Real per-stage Metal/CUDA kernel microsecond timings and `InkMemoryBudget`
- [ ] Expose loopback-only `GET /v1/telemetry/stream` in `inkling-serve.c` (max 2 clients, non-blocking drop-oldest 64-slot ring).
- [ ] Wire `InferenceTelemetryHub` in Electron main process to attach to `/v1/telemetry/stream` only when the Inference HUD pane is open, flipping Tier 2 & Tier 3 HUD badges honestly to **`LIVE TENSOR PROBE`**.

**Phase 3 Acceptance Gate:**
1. **Zero unsubscribed overhead:** Benchmark `psionic-inkling-serve` on Apple Silicon Metal 4 and NVIDIA CUDA with 0 subscribers: `<= 0.1%` difference vs. pre-change baseline (within measurement noise); all existing `--verify-prefill-decode` and `verify_spec_parity` (`0.00e+00`, 0 ULP) tests remain 100% bit-exact.
2. **< 2% live E2E overhead:** Measure sustained decode tok/s on real `Inkling-2-Mini-IQ4_NL.gguf` with the Electron 3D Inference HUD open in Tier 3 (`LIVE TENSOR PROBE`) vs. closed: decode tok/s delta `< 2%`, WebGPU VRAM `<= 64 MB`, GPU frame time `<= 1.5 ms`.
3. **Real tensor fidelity test:** Verify that switching prompt domain (e.g., Python code vs. prose vs. JSON tool call) produces visibly distinct, reproducible Top-8 MoE expert activations and real top-K logit probabilities matching `ink_logits()`.

### Phase 4 — Replay Scrubbing, Multi-Window Pop-Out & Polish
**Deliverables:**
- [ ] Interactive timeline scrubber (`Space` freeze + drag back 20 s of real inference frames to inspect exact loop-pass norms, MoE routing, DSpark rejection, or tool-call JSON tokens).
- [ ] Exportable `.oa-trace.json` replay capture bundled inside `ideExportDiagnostics` for offline post-mortem visualization in the standalone `@openagentsinc/effect-3d` viewer.
- [ ] Optional pop-out detached Electron HUD window (`Cmd+Shift+Opt+I`) for multi-monitor setups.

---

## 10. Open Decisions & Defaults Recommended

| # | Decision | Recommended Default | Alternative |
| --- | --- | --- | --- |
| 1 | **Default `inferenceViewerMode` on first launch** | `"manual"` (one-click header pill + `Cmd+Shift+I`) with prominent 1-click `"Auto-open while talking"` toggle inside the HUD header and Settings. | `"auto_on_stream"` enabled by default on machines with ≥ 32 GB RAM / ≥ 12 GB VRAM. |
| 2 | **Default Accent Mode** | Monochrome + sparse **Grid Cyan** `(0.216, 0.851, 0.851)` for active selection & live signal flow (`M` toggles pure 100% monochrome B&W). | Pure 100% B&W default with cyan opt-in via `M`. |
| 3 | **Phase 3 Tensor Probe Readback Stride** | `stride = 4` (every 4th decode token, ~10–15 real tensor samples/sec, `< 1%` GPU overhead) with `"1:1 Exact"` toggle (`stride = 1`) when user zooms into Tier 3 Microscope. | Fixed `stride = 1` always (risks ~3–5% tok/s drop on high-speed DSpark decode). |
| 4 | **Cloud-Only Sessions (`Gemini 4 Neon`)** | Supported natively in Tiers 1, 4, and 5 using `LIVE RUNTIME TELEMETRY` (Cloud Spire, OpenCode Hub, tool outriggers, subagent constellation, streaming SSE & IPC pipeline); Tier 2/3 deep silicon views honestly report `"Local Psionic GPU required for live tensor probe"`. | Hide 3D Inference HUD completely unless local Psionic model is active. |
