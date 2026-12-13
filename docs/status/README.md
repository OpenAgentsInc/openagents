# `/status` — OpenAgents Live Network & Capacity Status Page Specification

**Status:** Proposed specification (ready for implementation)
**Date:** 2026-12-13
**Route:** `GET /status` (public, unauthenticated by default; optional personal-device overlay when logged in)
**Companion contract:** [TELEMETRY-CONTRACT.md](./TELEMETRY-CONTRACT.md)
**Design system:** [Darklit v2 (`DESIGN-BIBLE.md`)](../design/DESIGN-BIBLE.md) · [Copy & Icon Playbook](../design/COPY-AND-ICON-PLAYBOOK.md)

---

## 1. Purpose & Non-Goals

OpenAgents runs inference and agent workloads across four compute planes — user-owned local machines (`Plane 0`), confidential cloud TEE GPUs (`Plane 1`), cloud TPU pods (`Plane 2`), and the verified Pylon Swarm (`Plane 3`) — serving both public developer APIs and first-party products (Web Chat, Desktop, iOS/Mobile, Playground, Managed Agents/Routines, Slack, and Voice).

`/status` is our **live, truthful network observatory**: a public webpage that lets anyone see, in real time:

1. **The shape of the network** — how traffic flows from API and product surfaces through the router into each compute plane and device.
2. **Tokens per second (`tok/s`)** — live prefill, decode, and combined throughput across API endpoints and every OpenAgents product, with rolling history.
3. **Devices online** — visual representation of every active cloud accelerator, verified Pylon, and anonymized local runtime online right now.
4. **Provisioning & pressure health** — immediate visual identification of which devices and planes are **overwhelmed**, **under-provisioned**, **warming/spilling over**, **balanced**, **underutilized**, or **degraded/offline**, alongside demand-wakeup state.

### Hard Rules

- **No UI that lies (`AGENTS.md`):** Never synthesize placeholder `tok/s`, fake online devices, or synthetic packet bursts when telemetry is empty or stale. If an upstream probe is stale or degraded, show the exact age (`Stale · 42s`) with an amber ring.
- **Zero PII & zero infrastructure secret leaks:** Public `/status` never exposes raw hostnames, user emails, account IDs, IP/Tailnet addresses, internal URLs, repo paths, prompts, or API keys.
- **Darklit v2 strict compliance:** Pure `#000000` ground, `Inter Variable` only (`tabular-nums` for numbers), zero ALL-CAPS UI labels, zero chrome monospace, zero boxes-inside-boxes, zero drop shadows or color-filled pills, and `<= 35` words per inspector view.
- **v1.0 USD-only / zero crypto branding:** Zero `sats`, `Bitcoin`, `Lightning`, or `Wallet` references anywhere on `/status` or its JSON payloads.
- **Real accessibility parity:** Every 3D and SVG graph exposes the exact same live data in a keyboard-navigable `List` view and screen-reader tree (`DESIGN-BIBLE.md` Part 7).

---

## 2. System Topology & Live Data Flow

`/status` aggregates telemetry from existing OpenAgents control-plane subsystems plus one new bounded rolling token-throughput bucket table (`statusTokenBuckets`):

```mermaid
flowchart LR
  subgraph Ingress["API & Product Ingress"]
    API["Public & Mesh API\n/api/v1/*, /api/mesh/v1/*"]
    Chat["Web Chat & Mobile"]
    Desktop["Desktop / Agent Q"]
    Playground["Playground"]
    Agents["Managed Agents,\nRoutines, Slack, Voice"]
  end

  subgraph Control["Control Plane & Telemetry Sources"]
    Buckets["statusTokenBuckets\n(10s rolling Convex buckets)"]
    FleetHealth["fleetBackendHealth\n(fleetHealthSwr 15s SWR)"]
    Pylons["meshSwarmPylons\n(AT-1..4 gossip & load)"]
    Wakeup["fleetTcoWakeupState\n(Schmitt wakeup & overflow)"]
    Hosts["desktopHosts\n(NIP-HOST telemetry)"]
  end

  subgraph StatusAPI["Status Aggregation Service"]
    Agg["StatusTelemetryService\n(Redaction + Pressure Scoring)"]
    REST["GET /api/status/snapshot"]
    SSE["GET /api/status/stream\n(2s coalesced SSE)"]
  end

  subgraph Client["/status Page (Effect UI)"]
    Store["StatusPage Model\n+ TelemetryRingBuffer"]
    Stage3D["3D Stage\n@openagentsinc/effect-3d\n(WebGPU -> Canvas2D)"]
    StageSVG["Vector Stage\nDarklit SVG\n(DataflowGraph + Conduits)"]
    ListView["Accessible List\n+ InspectorCard"]
  end

  Ingress --> Buckets
  Buckets --> Agg
  FleetHealth --> Agg
  Pylons --> Agg
  Wakeup --> Agg
  Hosts --> Agg
  Agg --> REST
  Agg --> SSE
  REST --> Store
  SSE --> Store
  Store --> Stage3D
  Store --> StageSVG
  Store --> ListView
```

---

## 3. What `/status` Displays (Information Architecture)

Following **Darklit v2 Layer 0 / Layer 1 discipline**, Layer 0 shows only live posture, throughput, spatial topology, and pressure hotspots. Technical detail appears on selection inside a single `InspectorCard` (`<= 35` words) with `Advanced` disclosure.

### 3.1 Top Telemetry Header (Layer 0)

Mounted inside standard public navigation (`LandingHeader` + `LandingFooter`), directly on `#000000`:

- **Network Posture Ring & Headline** (`<= 4` words):
  - `○` green: `All systems operational`
  - `○` amber: `Elevated network pressure` (when any plane is `under_provisioned` or `scaling_up`, or wakeup is armed)
  - `○` coral: `Capacity constrained` / `Partial disruption` (when any active plane/device is `overwhelmed` or `degraded`)
- **Four Primary `InlinePair` Live Counters** (`Inter Variable`, `tabular-nums`, zero cards/boxes):
  - `Throughput` — e.g. `14,820 tok/s` (hover/focus hint splits `prefill` vs `decode`)
  - `Devices online` — e.g. `42 online` (with count of overloaded/under-provisioned highlighted only when `> 0`)
  - `Queue` — e.g. `6 waiting` (amber if `>= 8`, coral if SLA breached)
  - `Median TTFT` — e.g. `410 ms`
- **View Switcher (Word Switcher, `SegmentedControl`):**
  - `3D` | `Vector` | `List`
  - Default: `3D` on desktop when WebGPU or fast Canvas2D is available and `prefers-reduced-motion` is false; automatically defaults to `Vector` on mobile (`< 768px`), low-power environments, or `prefers-reduced-motion: reduce`.
- **Window & Replay Controls (compact toolbar):**
  - Time window chip: `Live` | `15m` | `1h` | `24h`
  - Live stream state ring (`◠` Live / `○` Paused) + `Freeze` / scrub slider over the client's 5-minute `TelemetryRingBuffer` (150 snapshots at 2s cadence).

### 3.2 Hero Visualization Stage: Visual Network + Devices + Pressure

Occupies the primary viewport canvas (`min-height: 520px` desktop, `360px` mobile, pure `#000000` void with subtle 1 px hairline frame — no box-inside-box).

Both `3D` and `Vector` render the exact same canonical scene graph derived from `StatusSnapshot`:

1. **Left / Outer Ring — Product & API Ingress Nodes (6 sources):**
   - `API` (`/api/v1/*`, `/api/mesh/v1/*`)
   - `Web Chat`
   - `Desktop`
   - `Playground`
   - `Agents` (Managed Agents, Routines, Slack, Briefings)
   - `Voice`
2. **Center — OpenAgents Router Core:**
   - Central `Monolith` / Power-Mark ring hub representing the unified router and Schmitt-trigger overflow controller (`tpuOverflowPct`, wakeup state).
   - Emits an expanding `GridPulseRing` whenever a demand-wakeup beacon (`kind: 31991`) fires or spillover shifts from Plane 2 → Plane 3 / Flex-Start.
3. **Four Spatial Sectors — Compute Planes & Online Devices:**
   - **Plane 0 · Local** (`owned-local` / Apple Silicon & CUDA workstations — `unified` / `gpu` / `cpu` archetypes)
   - **Plane 1 · Confidential Cloud** (`h100-sxm-80gb-cc`, `rtx-pro-6000-96gb-sev` — `cloud` spires with TEE lock glyph)
   - **Plane 2 · Cloud TPU** (`tpu-v5litepod-8` US, `tpu-v6e-8` Asia — tall `cloud` spires with spillover indicator)
   - **Plane 3 · Pylon Swarm** (Verified community/operator Pylons, `AT-1..4` — `subagent` / `gpu` / `unified` cluster)
4. **Live Flow Conduits:**
   - Bezier / spline conduits connect Ingress → Router Core → Plane Hubs → Devices.
   - Moving data packets (3D instanced packets or SVG stroke-dash pulses) scale directly with real `tok/s` on that edge — **zero packets when `tok/s === 0`**.
   - Conduit color & state reflect real congestion:
     - Active nominal: monochrome white / subtle ice-blue (`#7AA2C4`)
     - Congested / Under-provisioned / Spillover: amber (`#F59E0B`)
     - Overwhelmed / SLA breach / Error: coral (`#F06458`)
     - Idle: faint hairline (`#48484D`)

### 3.3 Tokens / Second Breakdown (Across API & Products)

Directly below the hero stage, constrained to balanced Darklit columns (`max-width: 1120px`, two balanced sub-columns — never screen-wide label/value chasms):

1. **Throughput Over Time (SVG Sparkline Area + Scrub Cursor):**
   - Total `tok/s` curve across the selected window (`Live 5m` / `15m` / `1h` / `24h`), with toggleable stacked split: `API` vs `Products`, or `Prefill` vs `Decode`.
   - Reuses/extends `@openagentsinc/ui` `BentoMetricSpark` primitives with hairline axes and `tabular-nums` hover readout.
2. **Surface Breakdown (`RowList`):**
   - Flat hairline rows for `API`, `Web Chat`, `Desktop`, `Playground`, `Agents`, and `Voice`:
     - `RingGlyph` (active / idle) + Surface name + live `tok/s` + share `%` + inline sparkline.
     - Clicking a surface filters/dims unrelated conduits in the 3D/SVG stage (`DESIGN-BIBLE.md` Principle 12: "Focus dims the rest").
3. **Model Family Breakdown (`RowList`):**
   - Flat rows for `Qwen 4`, `Inkling 2 Mini`, `Inkling 2 Mini Base`, and `Routed External` showing live `tok/s`, active slots, and median TTFT.

### 3.4 Capacity, Overwhelmed & Under-Provisioned Strip

A dedicated, scannable diagnostic section highlighting provisioning posture across planes and individual devices — directly answering *"which devices are overwhelmed or under provisioned"*:

- **Plane Provisioning Summary (4 flat rows, one per Compute Plane):**
  - Plane name, status `RingGlyph`, `online / total` devices, `active / max` slots, utilization `%`, queue depth, live `tok/s`, and deterministic provisioning verdict:
    - `Balanced` (`#4ADE80`)
    - `Under-provisioned` (`#F59E0B`) — e.g. utilization `>= 75%`, wakeup armed, or `< 20%` spare slot headroom with zero standby failover
    - `Overwhelmed` (`#F06458`) — e.g. utilization `>= 90%`, `queueDepth >= 8`, or P99 TTFT `> 3000 ms` / P99 ITL `> 50 ms`
    - `Scaling up` (`#F59E0B`, working arc `◠`) — `wakingFromBackfill`, `WAKING_SPILLOVER`, or `wake_pylons_first` / `provision_flex_start` active
    - `Underutilized` (`#7AA2C4` / dim) — online with `< 15%` utilization and ample reserve headroom
    - `Offline` (`#48484D`)
- **Attention Queue (Hotspots First):**
  - Automatically bubbles any **Overwhelmed**, **Under-provisioned**, or **Degraded** device to the top with a 1-line deterministic reason (e.g., `Slots 31/32 · queue 11`, `TTFT p95 3.4s`, `Disk 6.2 GB free`, `Wakeup armed · +2 nodes needed`).
  - Clicking any row focuses the camera on that exact device in the 3D/SVG stage and opens its Layer-1 `InspectorCard`.
- **Full Device Directory (Filterable):**
  - Word-switcher filter: `All` | `Overwhelmed` | `Under-provisioned` | `Balanced` | `Idle` | `Offline` (plus `Your devices` when logged in).
  - Compact 4-column max layout (`DESIGN-BIBLE.md` §5.2: never a table with more than 4 columns): Device + Ring, Plane/Hardware, Load (`slots` + `tok/s`), Pressure State.

### 3.5 Layer-1 Device / Plane Inspector (`InspectorCard`)

Appears on click/selection of any node in 3D, SVG, or List (dims unrelated scene nodes to 15% per Principle 12):

- **Budget:** `<= 35` visible words at rest.
- **Content:**
  - `○ <Device label>` (e.g. `Cloud TPU US-01` or `Pylon US-East-04`)
  - Up to 4 `InlinePair` bullets:
    - `Load` — `28 / 32 slots (88%)`
    - `Throughput` — `1,940 tok/s`
    - `Latency` — `380 ms TTFT`
    - `Posture` — `Under-provisioned` (or exact pressure reason)
  - `Advanced` disclosure (Layer 1 depth):
    - Hardware archetype, region, privacy/attestation tier (`tee`, `AT-4`, etc.), model family, warm LoRAs, queue depth, prefill vs decode TPS, GPU/RAM/Disk metrics (where reported), and last heartbeat age.

---

## 4. Graphics & Visualization Engine Architecture

We ship **two first-class renderers** backed by one shared pure scene layout & telemetry model (`packages/shared/src/status.ts` + `apps/web/src/client/status-viz/`):

### 4.1 Primary 3D Renderer (`@openagentsinc/effect-3d`)

Directly reuses and composes existing prefabs in `packages/effect-3d/` — zero Three.js, zero React, zero VDOM diffing, deterministic `Scope` VRAM cleanup:

| Visual Element | `@openagentsinc/effect-3d` Primitive | Telemetry Mapping |
|---|---|---|
| Void & spatial floor | `GridPlane` (`packages/effect-3d/src/prefabs/grid-plane.ts`) | `#000000` clear color, monochrome white/graphite hairlines, radial fog falloff; `triggerPulseRing()` fires on wakeup beacons and spillover shifts. |
| Router hub | `Monolith` + `RingGeometry` (`src/prefabs/monolith.ts`, `src/geometry.ts`) | Height & core luminance reflect aggregate network `tok/s`; outer ring color mirrors overall network posture. |
| Online devices | `PylonMesh` (`src/prefabs/pylon.ts`) | `archetype` mapped from hardware (`cloud` for TPU/H100/RTX PRO 6000, `gpu` for discrete GPU workstations, `unified` for Apple Silicon, `cpu` for CPU-only, `subagent` for Pylon Swarm nodes). `load` (`0..1`) drives vertical beam height (`computePylonBeamHeight`). `sparkRate` scales with device `tok/s`. `plinthRings` render slot utilization (ring 1) and VRAM/memory pressure (ring 2). `status` maps `online \| busy \| draining \| stale \| offline`. |
| Overwhelmed / Under-provisioned visual cue | `PylonMesh` tint + `StrokeBatch` halo + `triggerReceiptRing()` | **Overwhelmed:** coral (`#F06458`) crown/beam + pulsing warning ring + congested incoming conduit. **Under-provisioned:** amber (`#F59E0B`) plinth perimeter + dashed reserve-deficit outline around the plane sector. **Underutilized:** cool faint white/ice-blue (`#7AA2C4`) low beam. |
| Token traffic flows | `NodeGraph` / `Conduit` + `DataPacketSystem` (`src/prefabs/node-graph.ts`) | Bezier arcs from Ingress nodes → Router → Planes → Devices. Up to `4096` zero-GC instanced packets (`diamond` for API, `square` for Products, `chevron` for Spillover/Wakeup). Packet velocity & spawn cadence scale monotonically with live `tok/s`. `ConduitState` switches `"active" \| "idle" \| "congested" \| "error"`. |
| Camera & picking | `createCameraRig`, `attachCameraControls`, `createPickService` (`src/camera.ts`, `src/picking.ts`) | Smooth damped orbit/pan/zoom + keyboard bookmarks (`1` Overview, `2` Planes, `3` Hotspots, `4` Ingress Flow, `R` Reset). Clicking any pylon or plane picks its `EntityId` and opens `InspectorCard`. |
| Live replay & scrub | `TelemetryRingBuffer` + `ReplayController` (`src/stream.ts`) | Records every 2s `StatusSnapshot` (up to 150 frames = 5 minutes). Users can freeze live updates and scrub backward to watch a traffic spike or failover event unfold in 3D. |
| Backend resilience | `BrowserWebGpuLayer` → `BrowserCanvasLayer` → SVG fallback (`surgery-viz` pattern) | Automatic WebGPU → Canvas2D fallback on `GpuUnavailableError` / `ShaderCompileError` / `OutOfVramError`. Strict `64 MB` VRAM cap, `DPR <= 2` (`<= 2M` pixels), `visibilitychange` pause when tab hidden. |
| CI & headless testing | `NativeHeadlessGpuLayer` (`src/gpu.ts`) | Deterministic offscreen rasterization + `.ppm` snapshot assertions + zero-VRAM-leak `Scope` tests in Vitest without a browser. |

#### Handling Scale (Device Aggregation / Clustering)

When a plane has `<= 24` devices, every device renders as its own individual `PylonMesh`. When a plane exceeds `24` devices (e.g., large Pylon Swarm or many Plane 0 laptops):
- All **Overwhelmed**, **Under-provisioned**, **Degraded**, and **Top-N active** devices (plus the logged-in user's own devices) always render as individual pylons.
- Remaining healthy/idle nodes cluster into regional **Squad Pylons** (e.g., `Swarm US-East · 18 nodes`) with nested plinth rings showing cluster capacity; clicking a squad pylon zooms in / expands its members in the inspector & list.

### 4.2 Vector Mode (Darklit SVG Renderer)

Toggleable anytime via the `3D | Vector | List` switcher and automatically chosen when WebGPU/Canvas is unavailable, on mobile viewports (`< 768px`), or when `prefers-reduced-motion: reduce` is set:

- **Three-column radial/flow SVG topology** (built on `@openagentsinc/ui` `SplineGraph` layout & stroke tokens):
  - Left column: API & Product ingress rings with live `tok/s` labels.
  - Center: Router core ring + Schmitt-trigger overflow arc.
  - Right arc: 4 Plane clusters with individual device rings arranged radially around each plane hub.
- **Visual pressure encoding:**
  - Ring stroke thickness & fill arc encode slot utilization (`0..100%`).
  - Color strictly follows Darklit semantics (`#4ADE80` ok, `#F59E0B` under-provisioned/warming, `#F06458` overwhelmed/degraded, `#7AA2C4` underutilized/local, `#48484D` offline).
  - Cubic Bezier splines carry stroke-dashoffset flow pulses scaled to `tok/s` (completely still under `prefers-reduced-motion`, conveying rate via spline stroke width `1px..3px` instead).
  - Full keyboard arrow-key graph traversal (`isSplineGraphKey`) + hover focus dimming (`opacity: 0.15` on non-connected paths).

---

## 5. Provisioning & Pressure Diagnostics (Overwhelmed vs. Under-Provisioned)

To avoid ambiguous or ad-hoc color states, every device and plane is classified by **pure, deterministic functions** in `packages/shared/src/status.ts` that mirror `#authority` thresholds from `runtime/gateway/tco-wakeup-policy.coax` and `apps/web/src/server/lib/fleetTcoWakeupController.ts`:

### 5.1 Per-Device Pressure Classification

Evaluated in strict priority order:

| State | Ring Tone | Deterministic Trigger Conditions |
|---|---|---|
| `offline` | Faint (`#48484D`) | `healthy === false` or heartbeat older than staleness TTL (`> 45s` fleet backend, `> expiresAtMs` Pylon, `> 90s` desktop host). |
| `degraded` | Coral (`#F06458`) | Online, but `strikes >= 2`, recent `lastCrashSummary` within 10m, `diskFreeGb < 10`, or probe error rate `>= 5%`. |
| `overwhelmed` | Coral (`#F06458`) | Online and ANY of: slot utilization `>= 90%` (`activeSlots / maxSlots >= 0.9`), `queueDepth >= 8` (`TCO_DEFAULT_QUEUE_HIGH_WATERMARK`), `p95TtftMs > 3000` (`TCO_SLA_MAX_TTFT_P99_MS`), `p99ItlMs > 50` (`TCO_SLA_MAX_ITL_P99_MS`), `gpuUtilPct >= 95` with queued work, or host `memFreeGb / memTotalGb < 0.08` / `load1m / cpus >= 1.5`. |
| `warming` | Amber (`#F59E0B`, working `◠`) | `wakingFromBackfill === true`, `asiaSupervisorMode === "WAKING_SPILLOVER"`, or `drainState === "draining"` / `updateStatus === "pending_health"`. |
| `under_provisioned` | Amber (`#F59E0B`) | Not overwhelmed, but sustained headroom squeeze: slot utilization in `[75%, 90%)` (`>= TCO_WAKEUP_ARM_UTIL_BPS`), OR `queueDepth` in `[3, 7]`, OR `p95TtftMs` in `(1800, 3000]`, OR `spareCapacity === 0` on a desktop host with active runs. |
| `balanced` | Green (`#4ADE80`) | Online, healthy, utilization in `[15%, 75%)`, `queueDepth < 3`, within TTFT/ITL SLA. |
| `underutilized` | Ice Blue (`#7AA2C4`) | Online, healthy, utilization `< 15%`, `queueDepth === 0` — available capacity ready to absorb spillover. |

### 5.2 Per-Plane Provisioning Classification

A plane can be **under-provisioned** even before individual devices hit 100% — for example, when demand wakeup is armed, failover redundancy is missing, or spare capacity cannot absorb a single node failure (N-1 headroom):

| Plane State | Deterministic Trigger Conditions | Actionable Signal Shown |
|---|---|---|
| `overwhelmed` | Aggregate plane utilization `>= 90%`, OR plane `queueDepth >= 8`, OR `slaPass === false` (P99 TTFT `> 3000ms` or P99 ITL `> 50ms`), OR `>= 50%` of online nodes in plane are `overwhelmed`. | `Saturated · spillover active` |
| `under_provisioned` | Aggregate plane utilization `>= 75%` (`TCO_WAKEUP_ARM_UTIL_BPS`), OR wakeup controller `armed === true`, OR `burstDecision !== "none"`, OR online node count `=== 1` while utilization `>= 55%` (zero N-1 failover), OR `verifiedWarmPylons === 0` on Plane 3 while spillover is demanded. | Includes estimated **capacity deficit** (e.g. `+1 H100 slot pool` or `Wake 2 standby pylons`). |
| `scaling_up` | One or more nodes in `warming` / `WAKING_SPILLOVER` or `flexStartTriggerCount` incremented in last 10m. | `Warming burst capacity` |
| `balanced` | Utilization in `[15%, 75%)`, `slaPass === true`, `>= 1` spare slot pool available. | `Healthy headroom` |
| `over_provisioned` | Online cloud-paid plane (`Plane 1` or `Plane 2`) running `< 10%` utilization continuously for `>= 15m` with `>= 2` nodes (useful signal for TCO efficiency). | `High reserve headroom` |
| `offline` | `0` online nodes in plane. | `No online nodes` |

Full mathematical definitions and edge-case rules (including `maxSlots === 0` safety and integer basis-point arithmetic) live in [TELEMETRY-CONTRACT.md](./TELEMETRY-CONTRACT.md#4-deterministic-pressure--provisioning-scoring).

---

## 6. Metering Tokens/sec Across API & Products

Today, `creditLedger` records total per-turn tokens (`inputTokens`, `outputTokens`, `cachedTokens`, `reasoningTokens`) for billed turns, `turns` stores durable turn usage, and `fleetTcoWakeupController` parses Prometheus counters (`psionic_output_tokens_total`), **but there is no unified, low-latency, cross-surface `tok/s` time-series store covering both API and free/local/product surfaces**.

### Design: Bounded 10-Second Rolling Token Buckets (`statusTokenBuckets`)

1. **Ingress instrumentation points (non-blocking, fire-and-forget into an in-process 2-second coalesced flusher):**
   - `apps/web/src/server/platformV1ChatCompletions.ts` & `inferenceRoutes.ts` → surface `"api"` (or `"playground"` when tagged by Playground origin)
   - `apps/web/src/server/session/sessionWorkerSupervisor.ts` & `directSimpleChat.ts` → surface `"web_chat"` (or `"desktop"` / `"mobile"` from `sourceDevice`)
   - `apps/web/src/server/routes/slackAgentRoutes.ts` / managed sessions / routines / briefings → surface `"agents"`
   - `apps/web/src/server/routes/voiceClusterRoutes.ts` / `proAudioRoutes.ts` → surface `"voice"`
   - `DesktopHostHub` heartbeat (`inferTokPerSec` from `desktop-host-telemetry.ts`) → contributes live Plane 0 `"desktop"` local `tok/s`
   - `fleetBackendHealth` / Psionic Prometheus deltas + `meshSwarmPylons.prefillTps` → cross-checks per-device `tok/s`
2. **Storage (`apps/web/confect/tables/statusTokenBuckets.ts`):**
   - 10-second aligned buckets (`bucketStartMs = Math.floor(nowMs / 10_000) * 10_000`) keyed by `(bucketStartMs, surface, modelFamily, plane)`.
   - Stores integer `prefillTokens`, `decodeTokens`, `cachedTokens`, `requestCount`, `errorCount`, `ttftSumMs`, `ttftCount`.
   - **Live `tok/s` calculation:** Sum over the most recent complete 30-second sliding window (3 buckets) divided by `30` (smooths 10s jitter while staying genuinely real-time), plus 1-minute / 5-minute / 1-hour / 24-hour downsampled series for the sparkline.
   - **Bounded retention:** Daily cron in `apps/web/confect/crons.ts` prunes buckets older than `25 hours` so table size stays strictly bounded (`<= ~250K` rows max even at peak diversity, typically `< 15K` rows).
3. **Zero hot-path latency penalty:**
   - Inference responses never block on telemetry persistence; the in-process `StatusTelemetryCollector` batches increments in memory every `2,000 ms` via a single `Effect.Schedule` fiber and flushes via one Convex batch mutation.

---

## 7. Security, Privacy & Redaction Boundary

`/status` is a **public** route (`GET /status`, `GET /api/status/snapshot`, `GET /api/status/stream`).

1. **Strict public projection (`sanitizeStatusNodeForPublic`):**
   - Every device gets a deterministic opaque public slug derived from plane + region + ordinal (e.g., `tpu-us-01`, `tee-h100-02`, `pylon-eu-07`, `local-apple-14`) — **never** `hostname`, `accountId`, `ownerAccountId`, `endpointUrl`, `tailnetIpv4`, `pylonPubkey`, `workspaceRoots`, or `localRepos`.
   - Public payloads strip any operator cost/billing micro figures (`grossSpendMicros`, `netSpendMicros`) so internal COGS stay private while keeping utilization, latency, overflow %, and provisioning posture transparent.
   - `Content-Type: text/event-stream` on `/api/status/stream` enforces rate limiting, max concurrent connections per IP, and a 2-second coalesced server-side broadcast (all public viewers share one cached SWR snapshot in memory — O(1) Convex read load regardless of viewer count).
2. **Optional Authenticated Overlay (`yourDevices`):**
   - If the visitor holds a valid session cookie, `/api/status/snapshot` additionally attaches `ownedHostIds` (matching only `principal.accountId`'s `desktopHosts`) so their own workstations glow as `Your device` with their private friendly labels (e.g. `Mac Studio`), visible exclusively to them (`Cache-Control: private, no-store`).
3. **Operator Drawer (Role-Gated):**
   - Authenticated operators (`operatorRoles`) can toggle an `Operator` detail drawer exposing raw `backendId`, `pylonId`, wakeup beacon audit counts, and scale-gate bits (`gpuTpEp`, `xpydDisaggregation`, `g4NetworkedKv`).

---

## 8. Darklit v2 UI & Screen Control Inventory Plan

Every UI addition conforms to `docs/design/DESIGN-BIBLE.md`:

- **Tokens only** (from `packages/ui/styles/` — zero hardcoded hex outside token files; 3D WGSL RGBA tuples sourced from a single Darklit palette bridge module matching `--oa-void`, `--oa-ink-primary`, `--oa-sem-ok`, `--oa-sem-warn`, `--oa-sem-alert`, `--oa-sem-info`).
- **Wordiness budgets:**
  - Page heading: `Network status` (2 words, `<= 4`)
  - View tabs: `3D`, `Vector`, `List` (1 word each)
  - Window chips: `Live`, `15m`, `1h`, `24h` (1 word each)
  - Descriptions at rest: `0`
  - `InspectorCard` total words: `<= 35`
  - No screen-wide label-left / value-right chasms (`InlinePair` + `max-width: 640px` / balanced 2-column grid).
- **Control Inventory:** Add `docs/design/screens/status.md` and register `"status"` in `docs/design/screens/screen-paths.json` in the implementation commit so `pnpm --dir apps/web check:ui`, `pnpm audit:wordiness:check`, and `pnpm design:lint:check` enforce every control and word budget automatically.
- **Navigation wiring:**
  - Add `{ "label": "Status", "href": "/status" }` to `apps/web/src/client/content/lander.json` (`footerColumns` under `Platform` and `Resources`, plus optional public nav link).
  - Register `Status: Route.make("/status")` in `packages/shared/src/routes.ts`, mount `StatusPage` in `apps/web/src/client/app/views/publicRouteViews.ts`, and add SSR metadata + agent-ready markdown summary (`/status.md`) in `apps/web/src/server/AgentReadyData.ts` & `PublicPageHtml.ts`.

---

## 9. Implementation File Map & Phased Rollout

### File Map

| Layer | File Path | Action | Responsibility |
|---|---|---|---|
| Shared Contracts | `packages/shared/src/status.ts` | New | Effect `Schema` snapshot/SSE types, deterministic pressure & provisioning scoring, public redaction helpers. |
| Shared Routes | `packages/shared/src/routes.ts` | Edit | Add `Status: Route.make("/status")` to `AppRoute`. |
| Convex Schema | `apps/web/confect/tables/statusTokenBuckets.ts` | New | 10-second rolling token throughput bucket table + indexes. |
| Convex Functions | `apps/web/confect/status.{spec,impl}.ts` + `apps/web/convex/status.ts` | New | `recordTokenBucketBatchInternal`, `queryStatusWindowInternal`, `pruneExpiredStatusBucketsInternal`. |
| Convex Crons | `apps/web/confect/crons.ts` | Edit | Register daily `pruneExpiredStatusBucketsInternal` job. |
| Server Telemetry | `apps/web/src/server/StatusTelemetryService.ts` | New | 2s coalesced token flusher, SWR snapshot aggregator (`fleetBackendHealth` + `meshSwarmPylons` + `fleetTcoWakeupState` + `desktopHosts` + `statusTokenBuckets`), public redaction, shared SSE broadcaster. |
| Server Routes | `apps/web/src/server/routes/statusRoutes.ts` + `routeAuth.ts` | New / Edit | `GET /api/status/snapshot` (public + optional session overlay), `GET /api/status/stream` (SSE). |
| Server Instrumentation | `platformV1ChatCompletions.ts`, `inferenceRoutes.ts`, `sessionWorkerSupervisor.ts`, `directSimpleChat.ts`, `voiceClusterRoutes.ts` | Edit | Non-blocking token-bucket increments per surface/model/plane. |
| Public SSR | `apps/web/src/server/AgentReadyData.ts`, `PublicPageHtml.ts`, `chatAuthGuard.ts` | Edit | Unauthenticated `/status` SSR shell + `/status.md` summary. |
| 3D Scene | `apps/web/src/client/status-viz/{index,layout,scene-pylons,scene-conduits,palette,types}.ts` | New | `@openagentsinc/effect-3d` 4-plane network scene (`GridPlane`, `PylonMesh`, `NodeGraph`/`Conduit`, `DataPacketSystem`, `CameraRig`, `PickService`, `ReplayController`, WebGPU→Canvas2D fallback). |
| Vector SVG | `apps/web/src/client/status-viz/StatusVectorGraph.ts` | New | Darklit SVG 2D flow topology + pressure rings + sparkline charts. |
| Web Page | `apps/web/src/client/pages/StatusPage.ts` + `publicRouteViews.ts` | New / Edit | Effect UI `/status` page (`3D \| Vector \| List`, replay scrub, product `tok/s` breakdown, hotspots, `InspectorCard`). |
| Styles & Nav | `packages/ui/styles/darklit-status.css`, `apps/web/src/client/content/lander.json` | New / Edit | Darklit tokens-only styling + footer/nav links to `/status`. |
| Design Inventory | `docs/design/screens/status.md`, `docs/design/screens/screen-paths.json` | New / Edit | Control inventory and screen-claim mapping. |

### Phased Delivery

- **Phase 1 — Telemetry & Contracts (Backend Foundation)**
  - Implement `packages/shared/src/status.ts` (schemas + deterministic pressure/provisioning scoring + redaction + Vitest/Tear property tests).
  - Add `statusTokenBuckets` table, Confect functions, cron cleanup, `StatusTelemetryService`, ingress instrumentation hooks, and `GET /api/status/snapshot` + `GET /api/status/stream`.
  - **Gate:** Unit + property tests pass; Convex staging/prod schema lockstep verified before Vercel push.
- **Phase 2 — `/status` Route, Darklit Vector SVG & Accessible List**
  - Mount `StatusPage` at `/status` with `Vector` SVG topology, `List` view, product/API `tok/s` sparkline & breakdown, plane/device pressure strip, and Layer-1 `InspectorCard`.
  - Add SSR shell, footer link, `docs/design/screens/status.md`, and `screen-paths.json`.
  - **Gate:** `pnpm check:packages`, `pnpm --dir apps/web verify`, `pnpm audit:wordiness:check && pnpm design:lint:check`, `pnpm --dir apps/web check:ui`, and `pnpm --dir apps/web shots` reviewed at 390px and 1440px.
- **Phase 3 — `@openagentsinc/effect-3d` Live 3D Network Stage**
  - Implement `apps/web/src/client/status-viz/*` composing `GridPlane`, `PylonMesh`, `NodeGraph`/`DataPacketSystem`, `PickService`, camera bookmarks, and 5-minute `ReplayController` scrub.
  - Wire WebGPU → Canvas2D → Vector SVG automatic fallback and `prefers-reduced-motion` static mode.
  - **Gate:** `NativeHeadlessGpuLayer` deterministic render & zero-VRAM-leak tests pass; real browser WebGPU & Canvas2D verification with live SSE updates and click-to-inspect verified end-to-end.
- **Phase 4 — Production Lockstep & Live Verification**
  - Deploy Convex schema/functions first (`pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production` in `openagents.com`), then deploy Vercel web.
  - Verify live `https://openagents.com/status`, live `GET /api/status/snapshot`, live SSE stream, and real token-rate movement during a live `/api/v1/chat/completions` + Chat turn.

---

## 10. Verification & Acceptance Checklist

Before `/status` is marked shipped, every box below must pass with real output:

- [ ] **Deterministic scoring:** Property tests (`@anomaly/tear/pbt/vitest`) prove every combination of `(slots, queue, ttft, itl, healthy, strikes, disk, mem, wakeup)` maps to a valid, total, monotonic `DevicePressureState` and `PlaneProvisioningState` with zero NaN/division-by-zero.
- [ ] **Zero PII leak:** Automated redaction tests assert public `/api/status/snapshot` contains zero raw hostnames, account IDs, emails, IPv4/Tailnet addresses, endpoint URLs, or forbidden crypto strings (`sats`, `bitcoin`, `lightning`, `wallet`).
- [ ] **Honest staleness:** Simulated stale Convex / failed SWR probe renders explicit `Stale` posture with real age and zero fabricated `tok/s` or fake devices.
- [ ] **3D engine safety:** `NativeHeadlessGpuLayer` test mounts `StatusVizScene`, renders 60 frames across state transitions (`balanced → under_provisioned → overwhelmed → wakeup pulse`), disposes `Scope`, and asserts `0` leaked VRAM bytes and `< 64 MB` peak budget.
- [ ] **Fallback chain:** Forced WebGPU failure falls back cleanly to `BrowserCanvasLayer`; forced canvas failure falls back cleanly to `StatusVectorGraph` SVG with zero unhandled promise rejections.
- [ ] **Darklit v2 & wordiness gates:** `pnpm audit:wordiness:check && pnpm design:lint:check && pnpm --dir apps/web check:ui` pass with zero violations; `pnpm --dir apps/web shots` screenshots at `390px` and `1440px` visually inspected and confirmed within `DESIGN-BIBLE.md` §5 budgets.
- [ ] **Real end-to-end live flow:** Sending a real request to `/api/v1/chat/completions` and a real Web Chat turn visibly increments `tok/s` on `/status` within `<= 5s` via SSE, animates packets along the matching conduit, and updates the serving device's inspector telemetry.
