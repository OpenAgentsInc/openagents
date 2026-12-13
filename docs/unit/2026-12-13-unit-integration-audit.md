# Unit Integration Audit — History, Current Codebase & Path Forward

- **Date:** 2026-12-13
- **Status:** Canonical audit (documentation only; no code changes)
- **Reference repo:** `https://github.com/samuelmtimbo/unit` cloned read-only to `~/work/projects/repos/unit` at `d3d96fca` (`@_unit/unit` `v1.0.144`, MIT License, Copyright 2021 UNIT IO, Inc)
- **Baseline OpenAgents `origin/main`:** `ddd266ef5d`

---

## 1. Executive Summary

OpenAgents has investigated, prototyped, and rebuilt **Unit-inspired 2D dataflow graphs four distinct times** across three years of repository history (Dec 2023 → Dec 2025 → Jun–Jul 2026 → Oct 2026), spanning React/Livewire, Effuse, Effect + Foldkit (`@openagentsinc/arbiter-effect`), Effect Native (`GraphFigure` / Sarah Blueprint Map), Elixir HEEx (`openagents.com` `OpenAgentsWeb.UI.Graph`), and Rust/GPUI WebGPU (`crates/agent-graph`).

Every serious architectural review since June 2026 converged on the same conclusion — and a fresh inspection of upstream `samuelmtimbo/unit` at **`v1.0.144` (`d3d96fca`)** confirms it still holds:

1. **Do NOT adopt `@_unit/unit` as a runtime dependency.** Upstream now ships `1,029` `spec.json` stdlib units, a `61,725`-line custom Shadow-DOM `Editor/Component.ts`, an uncommitted build/codegen step, and a separate reactive FSM runtime that conflicts with Effect v4 / `@effect/ui` and violates Darklit v2 visual/wordiness rules. Keep `~/work/projects/repos/unit` strictly as a **read-only reference repo** (never execute its scripts).
2. **DO retain and reuse Unit's core conceptual grammar (clean-room, MIT-credited, zero copied code):**
   - Multi-Input Multi-Output (**MIMO**) **units** with named, **typed input/output pins**
   - **Composite/nested graph units** (`parent` containment — a graph is itself a unit)
   - First-class **typed links** (merges) including **feedback loops**
   - Serializable **JSON `GraphSpec`** bundling structure and optional layout positions
   - **Direct manipulation** (writable pins / approval gates / bidirectional spec edits) and **inline live datum / moving edge packets**
   - **OpenAgents' own non-negotiable addition:** **evidence-bound edge lighting ("no receipt, no light")** — edges and status rings light only from dereferenceable execution receipts, never synthetic UI state.
3. **Current `origin/main` has zero Unit code or typed-pin 2D dataflow graph — yet sits closer than ever to needing one.** We already ship:
   - **`@openagentsinc/ui` `SplineGraph`** (`packages/ui/src/SplineGraph.ts`) — Darklit v2 deterministic 2D SVG radial/tree topology graph (untyped nodes & edges; no pins, no nesting, no direct manipulation)
   - **`@openagentsinc/ui/desktop-kit` `PirateFaceSwarmPyramid`** — tiered read-only SVG flow diagram for BEP 52 swarm weights
   - **`@openagentsinc/effect-3d` `NodeGraph` / `DataConduit` / `DataPacketSystem`** (`packages/effect-3d/src/prefabs/node-graph.ts`) — WebGPU/WebGL 3D telemetry conduits powering Qwen4 Viz, Behavioral Surgery 3D Studio, and `/status`
   - **High-leverage ungraphed Effect v4 dataflow domains:** Durable multi-provider workflows (`effect/workflow` in `apps/web/src/server/workflows/` + `packages/shared/src/workflows.ts`), live subagent causal trees (`packages/agent/src/engine/subagentTracker.ts`, explicitly tracked as `ACTIVE (#54, #55)` in `apps/web/docs/2026-11-29-master-three-app-scope.md`), 4-plane Model Mesh + MoA arbiter (`MeshService.ts` / `meshMoaCoordinator.ts`), and RSI / Behavioral Surgery Gate 1–6 pipelines.

Because Desktop (`apps/desktop`), Web (`apps/web`), iOS (`apps/ios` WKWebView, zero `.wasm`), and Android (`apps/android`) now share **one unified Effect v4 + `@effect/ui` workspace**, any future Unit-inspired 2D dataflow layer belongs as a **pure Effect `Schema` + stateless Darklit v2 SVG primitive alongside `SplineGraph` in `@openagentsinc/ui`** — zero new runtime, zero WASM, zero third-party graph framework.

---

## 2. Upstream Unit Snapshot (`~/work/projects/repos/unit`)

Cloned cleanly from `https://github.com/samuelmtimbo/unit.git` to `~/work/projects/repos/unit` (inspected statically; no scripts run).

| Property | Measured Value (`2026-12-13`) |
| --- | --- |
| Upstream HEAD | `d3d96fca` (`v1.0.144`) |
| Package / License | `@_unit/unit`, MIT License (`LICENCE`: Copyright 2021 UNIT IO, Inc), single author (Samuel Timbó) |
| Commits since last OpenAgents read (`7d55830db7`, `2026-10-14`) | `71` commits (`v1.0.137` → `v1.0.144`) |
| Standard-library `spec.json` count | `1,029` files (up from ~850 in June 2026) |
| Key file line counts | `src/Pin.ts` (`347`), `src/types/GraphSpec.ts` (`18`), `src/client/simulation.ts` (`355`), `src/Class/Unit/index.ts` (`1,422`), `src/Class/Graph/index.ts` (`6,580`), `src/system/platform/component/app/Editor/Component.ts` (`61,725`) |
| Platform adapters (`src/client/platform/`) | `web/`, `node/`, `worker/`, `none/` (plus `bin.unit` → `./lib/server/index.js`) |
| Async facade (`src/types/interface/async/`) | `AsyncGraph.ts`, `AsyncG.ts` (22 KB), `AsyncU.ts` (5.8 KB), `AsyncC.ts`, `AsyncCH.ts`, etc. (`44` `$*` / `Async*` interfaces) |

### What changed upstream since Oct 2026 (`7d55830db7..d3d96fca`)

- **Trimmed Node server dependencies:** dropped `express` (`66526332`), `commander` (`a5975c90`), `fuzzy` (`41d1d50b`), `@types/chrome` (`9672e182`); added `--server` CLI mode (`c93b6baa`) and remote-graph WebSocket open gating (`13c5c54a`).
- **System/Channel & Editor fixes:** `system` as channel `CH` (`c2651743`), `destroy system to destroy all graphs` (`d0afc503`), exposing units as outputs (`4e8c9014`), pasted bundle spec registration (`fc962ba6`), `functional` input drop semantics (`0dabcec3`).
- **Unchanged structural trade-offs:** `npm run setup` still requires generating/building `lib/` and system bundles (`src/script/build/{system,client,web,html}.ts`); `Editor/Component.ts` remains a 61.7k-line bespoke DOM/SVG Shadow-DOM web-OS; all 1,029 units resolve dynamically by UUID from a global registry (poor tree-shaking); and Unit owns its own reactive scheduler separate from Effect.

---

## 3. Complete Commit-History Archaeology (Dec 2023 – Dec 2026)

Every prior vision, prototype, and shipped artifact in this repository's git history falls into **five eras**:

| Era | Dates | Name / Concept | Stack | Outcome | Key Commits |
| --- | --- | --- | --- | --- | --- |
| **0** | Dec 2023 – Feb 2024 | Original `AgentGraph` (Episodes 038–073) | React + `litegraph.js` → Laravel Livewire | Built draggable node/edge inspectability pages; later replaced/pruned | `4a28d0bd89`, `722df6e63c`, `a632967b09` |
| **1** | Dec 8, 2025 | **Effuse Visual Language** (Unit primitive harvest) | Effect + Effuse UI + SVG physics | 4,455 lines of research & implementation plans; never shipped; retired in desktop cleanup | `65b5dc2ba3`, `6ec8bb66e8`, `f67561483c`, `a010327166`, `714ea04717` |
| **2** | Jun 30 – Jul 12, 2026 | **Direct Unit Embed → `Arbiter` (`@openagentsinc/arbiter-effect`) → Sarah Blueprint Map & Live Agent Graph** | Effect Schema + Foldkit SVG; Effect Native `GraphFigure`; Electron IPC | **Shipped** in Khala Code Desktop Gym pane, Web/Desktop QA Swarm board, Sarah `/sarah` Blueprint Map, and CUT-11 `live_agent_graph.v1`; retired pre-Nuke | `dc71c1bb74`, `2463494817`, `ba3299933b`, `a6ff96321b`, `5c64b20b3b`, `9f415110ea`, `38347f6128`, `4fb1ec6ba7`, `9ee02315f5`, `0f475ce89b`, `f1d7029554`, `e1fbd1c185`, `dabc08102f` |
| **2b** | Aug 20, 2026 *(sibling repo)* | **SCV Swarm Visualization** (`openagents.com`) | Elixir Phoenix HEEx SVG | **Shipped** as `OpenAgentsWeb.UI.Graph` (`components/graph.ex`), adopting Unit's visual constants with deterministic staged layout (recorded in `4e5398b190`) | `openagents.com` `docs/2026-08-20-scv-swarm-visualization-unit-audit.md` |
| **3** | Oct 19–20, 2026 | **`AgentGraph` after Unit** (`openagents.agent-graph.v1`) | Pure Rust (`crates/agent-graph`) + GPUI WebGPU WASM + Desktop Agent Lab | **Shipped** end-to-end: `/agent/foreman`, `/agent/{id}/{graph,definition}.json`, live event link lighting, a11y, `/lander7` & `/lander9`, and bidirectional Desktop Agent Lab editing; wiped in Oct 27 Nuke | `b6418fdc6f`, `91cd57a4c4`, `7150d98373`, `2f5b8c89d1`, `732f289e82`, `4e5398b190`, `e5d9a41b55`, `4faa966360`, `8f881c44ea`, `d3b447cad5`, `5ff268db4a`, `9ef6fdbea9`, `b0921551c9`, `0b401561a0` |
| **4** | Oct 27 – Dec 13, 2026 | **Current `origin/main`** (Darklit v2 + Unified Effect v4 workspace) | `@openagentsinc/ui` (`SplineGraph`), `@openagentsinc/effect-3d` (`NodeGraph`/`DataConduit`), `effect/workflow` | Zero Unit code; `SplineGraph` covers untyped 2D topology and `effect-3d` covers 3D telemetry; typed-pin 2D dataflow & live `AgentGraph` (`#54`, `#55`) remain open | `a09e1bcefd`, `6e629453c0`, `17256fccd5`, `181c51dcf1` |

### Era 0: Pre-Unit `AgentGraph` Roots (Dec 2023 – Feb 2024)

Before Unit entered the picture, OpenAgents established the core product thesis for **AgentGraph** in Episodes 038–073 (`docs/transcripts/038.md`, `docs/transcripts/230.md`): *"visual step-by-step agent execution"* so anyone can open an agent and see *"exactly what's powering"* it (validate → embed → search → answer), edit it, and share it.

- `4a28d0bd89` (Dec 28, 2023): Converted `litegraph.js` prototype into custom React `resources/js/agentgraph/{Canvas,Node,TitleBar}.tsx`.
- `722df6e63c` (Feb 19, 2024): Rebuilt `AgentGraph` in Laravel Livewire (`app/Livewire/{Graph,Node,Edge}.php`) with draggable nodes, pin offsets, and dot grid after removing React (`a632967b09`).

### Era 1: Effuse Visual Language & Unit Primitive Harvest (Dec 8, 2025)

In December 2025, three large design documents targeted harvesting Unit's internals (`~/code/unit`) into OpenAgents' then-active **Effuse** Effect-native UI framework:

- `65b5dc2ba3` (`docs/claude/plans/unit.md`, 532 lines) & `6ec8bb66e8` / `bc9888d9ab` / `f67561483c` (`docs/research/unit.md`, ~3,050 lines): Deep-dive into three Unit subsystems — `src/Pin.ts` (`data`/`ref`/`constant` pins, `idle → start → data → drop → end` lifecycle, `take`/`pull`/`peak`, snapshot/restore for HMR), `src/Class/Graph/index.ts` (`_unit`, `_merge`, parent-child containment, slots), and `src/spec/{fromSpec,stringify}.ts` (`GraphSpec` JSON serialization) — proposing Effect-native adapters (`EffusePin`, `EffuseGraph`, `ComponentSpec`) and a future *"Factorio-Inspired Agent Factory."*
- `a010327166` (`docs/claude/plans/unit-effuse.md`, 1,337 lines): Plan to replace a Three.js agent visualization with an interactive SVG force-directed physics graph harvested from Unit, displaying static ATIF agent trajectory nodes with pan/zoom and Factorio styling.
- **Outcome:** Planning only; no Unit harvest code landed before Effuse was retired in `714ea04717` (`Cleanup OpenAgents to desktop foundation (#1515)`).

### Era 2: Direct Embed → `Arbiter` (`@openagentsinc/arbiter-effect`) → Sarah Blueprint Map (Jun 30 – Jul 12, 2026)

This was the most influential architectural arc — moving from **"embed Unit"** to **"rebuild Unit's 7 primitives cleanly in Effect + Blueprint evidence law"** within a single day, and shipping real production code across three surfaces:

1. **Initial Direct-Embed Proposal (`dc71c1bb74`, Jun 30, 2026 — `docs/unit/2026-06-30-unit-2d-visual-layer-integration-audit.md`):**
   - Framed Unit (`@_unit/unit` `v1.0.124`) as the orthogonal **2D structure & control** axis next to `three-effect`'s **3D spectacle** Verse.
   - Proposed consuming the prebuilt npm package via `renderBundle(rootEl, bundle)` (Shadow DOM isolation) + `AsyncGraph` across three ranked targets: (1) Khala Code fleet graph (`Khala → Pylon → Codex/Claude`), (2) 2D Verse schematic overlay in `autopilot-desktop`, and (3) `openagents.com` static JSON + browser sharing (noting Cloudflare Workers incompatibility).
2. **Same-Day Pivot to `unit-effect` → `Arbiter` (`2463494817`, `ba3299933b`, `a6ff96321b` — `docs/unit/2026-06-30-arbiter-effect-2d-dataflow-graph-audit.md`):**
   - **Rejected adopting `@_unit/unit`** due to multi-MB unshakeable bundle, ~850 stdlib units, 61k-line bespoke DOM framework, uncommitted codegen, and fighting Effect/Foldkit with a second reactive scheduler.
   - Named the owned library **`@openagentsinc/arbiter-effect`** (Protoss control-plane ship; avoiding `"unit"` collisions) and distilled **7 primitives worth rebuilding**:
     1. MIMO nodes with named, typed pins
     2. First-class addressable links (merges)
     3. Plain JSON `GraphSpec` with positions in metadata
     4. Small force/spring auto-layout (no `d3`)
     5. Direct manipulation (writable pins → pause, approve, reroute)
     6. Inline live datum inspection
     7. **Evidence-bound edge lighting** — *"a link only lights on a real, dereferenceable receipt"*
   - **Aligned 1:1 with Blueprint governance:** Mapped Arbiter nodes ↔ Business Objects / Program Types, typed pins ↔ Program Signatures, links ↔ Relationships / plan→write→verify composition, and lit edges ↔ Trust Receipts — realizing Blueprint's deferred **Blueprint Map** surface.
3. **Shipped Implementations (Jun 30 – Jul 12, 2026):**
   - **`packages/arbiter-effect` (`5c64b20b3b`, `9f415110ea`):** Dual-entry Effect package (`./core` with `openagents.arbiter.graph_spec.v0` Effect Schemas: `GraphNode`, `GraphPin`, `GraphDatum`, `GraphLink`, `GraphSpec`, public-safety ref gate `isDereferenceableGraphRef()`, counter-only rejection `graphCounterOnlyRefPattern`, bezier path geometry; `./foldkit` read-only SVG renderer with reduced-motion and accessible text mirror).
   - **Khala Code Desktop Gym Pane (`8ab6bddb21`, `c1d5641f36`, `4f97d470ec`):** Rendered `khala.fleet.delegate → Pylon → Codex worker → closeout/proof refs` and `GD-0 → Mutalisk → OpenAgents Gym → admission → Action Submission` from public-safe bridge proofs.
   - **QA Swarm Arbiter Board (`9f415110ea`, `#8149`):** Shared `packages/arbiter-effect/src/qa-swarm.ts` projection rendered in both `apps/openagents.com/apps/web/src/page/qa-swarm.ts` and `clients/khala-code-desktop/src/ui/qa-swarm-panel.ts`.
   - **Episode 250 Fleet Overview (`docs/transcripts/250.md`):** Applied "Arbiter discipline" status dots (lit only from decoded fresh evidence receipts) to the desktop fleet screen.
   - **Sarah Split-Screen Blueprint Map (`38347f6128`, `4fb1ec6ba7`, `9ee02315f5`, `b3048b7a0b`, Epic `#8626`, BM-1..BM-5):** Live 50/50 split screen (video left, Blueprint map canvas right) fed by `blueprint_delta` SSE events (`fact_added`, `draft_revision`, `contact_linked`, `account_linked`) rendering over Effect Native's `GraphFigure` (catalog v19, upstream `effect-native#37`). Unknown fact slots rendered honestly as pending/idle nodes; semantic offering matches lit edges from `matchedNeedTurnIds` provenance.
   - **Canonical Live Agent Graph (`0f475ce89b`, `f1d7029554`, CUT-11 `#8691`):** Deterministic reducer (`openagents.live_agent_graph.v1`) folding Claude root turns + Codex delegate children + tool edges into validated, permutation-convergent live graph post-images over Electron IPC (`openagents:live-agent-graph:{update,snapshot}`).
   - **Retirement:** `packages/arbiter-effect` and Khala/Tassadar docs were retired in `e1fbd1c185` / `fae80bde79` / `dabc08102f`.

### Era 3: Rust/GPUI `AgentGraph` After Unit (Oct 19–20, 2026)

The most complete **interactive + editable** realization of Unit's dataflow model in OpenAgents' history — built in Rust + GPUI right before the Oct 27 Nuke (`0b401561a0`):

- **Model & Schema (`b6418fdc6f` — `crates/agent-graph`, `openagents.agent-graph.v1`):**
  - `GraphSpec { schema, id, title, description, units, links }`
  - `Unit { id, title, line, accent, parent: Option<String>, inputs: Vec<Pin>, outputs: Vec<Pin>, tags, details }` — explicitly adopting Unit's **typed pins** and **nested graph units (`parent`)**, MIT-credited with zero copied code.
  - `Link` matching output-pin to input-pin of the same data kind, plus `feedback` loops.
  - **Key architectural shift:** Replaced Unit's force simulation with a **deterministic left-to-right layered layout** (`crates/agent-graph/src/layout.rs`, 439 lines) so every agent graph opens identically and legibly every time (matching `openagents.com`'s Aug 20, 2026 HEEx audit).
  - Derived graphs directly from any Agent Lab template (`lab::of`), plus Foreman's lessons/measures (`foreman.rs`) and full-definition export (`2f5b8c89d1`, `openagents.agent-definition-export` v1).
- **Web GPUI Canvas & Public Routes (`91cd57a4c4`, `7150d98373`, `732f289e82`):**
  - `apps/openagents/web/agent-graph` (WebGPU WASM, 1.51 MB brotli): rounded units, radius-5 edge pins (`PIN_RADIUS` from Unit), nested graph containers, animated data packets traveling along curved links (chosen over beside-pin datum bubbles for legibility at distance), pan/zoom/drag/select, side inspector panel, fullscreen/Copy JSON/Download JSON toolbar, and server-rendered no-JS/no-GPU fallback at `/agent/foreman`, `/agent/{id}`, `/agent/{id}/graph.json`, `/agent/{id}/definition.json`.
- **Live Events, Accessibility, Landers & Bidirectional Desktop Editing:**
  - `e5d9a41b55` (`#12229`): `crates/agent-graph/src/events.rs` lighting links from real agent execution events.
  - `4faa966360` (`#12230`): Keyboard navigation & screen-reader DOM mirror (`accessibility.rs`).
  - `8f881c44ea` / `d3b447cad5`: `/lander7` (live AgentGraph wrapped around demo chat) and `/lander9` (hand tracking).
  - `5ff268db4a` & `9ef6fdbea9` (`#12231`): Extracted shared `crates/agent-graph-view` for web + desktop and shipped a **Graph tab inside Desktop Agent Lab** with bidirectional edits (`agent_graph::edit::plan` translating graph edits — check-ins, standing authority, stall window, adding/removing tools, places, and skills — through the exact same validated `Lab` actions as the form).
- **Audit Record:** `4e5398b190` + `b0921551c9` (`docs/audits/2026-10-19-agentgraph-unit.md`).
- **Retirement:** Removed in the Oct 27, 2026 repository reset (`0b401561a0`). All source remains inspectable via `git show 0b401561a0^:crates/agent-graph/...` and `git show 0b401561a0^:apps/openagents/crates/agent-graph-view/...`.

---

## 4. Audit of the Current Codebase (`origin/main` @ `ddd266ef5d`)

### 4.1 What does NOT exist on `origin/main`

- **Zero Unit dependency or vendor code:** `@_unit/unit` is not referenced in any `package.json`, workspace package, or source file.
- **Zero retired graph packages:** Neither `packages/arbiter-effect`, `crates/agent-graph`, `openagents.live_agent_graph.v1`, nor `docs/unit/` existed on `origin/main` prior to this audit.
- **No 2D typed-pin dataflow graph component or interactive node editor:** None of the current UI packages support MIMO typed pins, nested graph containers, edge dataflow/feedback loops, pan/zoom node dragging, or writable-pin direct manipulation.

### 4.2 Relevant Graph & Visualization Assets Currently on `origin/main`

| Asset | Path | What It Does Today | Comparison to Unit / Arbiter / AgentGraph |
| --- | --- | --- | --- |
| **`SplineGraph`** *(canonical 2D graph)* | `packages/ui/src/SplineGraph.ts` (+ `EnvironmentsTopologyMap.ts`, `apps/web/src/client/components/graphPage.ts`) | Darklit v2 stateless `@effect/ui` 2D SVG graph (`radial` & `tree` deterministic layouts, `RingGlyph` nodes, 1px cubic Bézier splines, 15% hover dimming, arrow-key traversal + SR list mirror, `InspectorCard`, mobile `fitWidth`, list filter >12 nodes). Powers `/mesh` & `/swarm` (`MeshPage.ts`, `MeshSlice.ts`, `SwarmShowcasePage.ts`) and `PublicProjectsPage.ts`. | **Closest living 2D foundation.** Shares deterministic layout, SVG/DOM accessibility, and Darklit v2 tokens. **Missing:** typed input/output pins, nested composite units, directed dataflow/feedback edges, live datum/packet flow, receipt-backed edge gating, and drag/edit interactivity. |
| **`PirateFaceSwarmPyramid`** | `packages/ui/src/desktop-kit/PirateFaceSwarmPyramid.ts` | Pure Effect UI / SVG multi-tier flow diagram (`tracker` → `dht-band` → `peer-state` → `category`) with `PirateFaceFlow` + `PirateFacePulse` animations for BitTorrent v2 BEP 52 swarm weights. | Specialized read-only tiered flow chart; proves animated SVG pulse flows work cleanly in `@effect/ui`. |
| **`@openagentsinc/effect-3d` `NodeGraph` & `DataConduit`** | `packages/effect-3d/src/prefabs/node-graph.ts` | WebGPU/WebGL 3D `NodeGraph`, `DataConduit` (`bezier` / `manhattan` / `ground` paths; `active` / `idle` / `congested` / `error` states), and `DataPacketSystem` (up to `4,096` zero-GC instanced packets). Used live in `apps/web/src/client/qwen4-viz/`, `apps/web/src/client/surgery-viz/` (Behavioral Surgery 3D Studio), and specified for `/status` (`docs/status/README.md`). | **Successor to `three-effect` (3D spectacle / telemetry axis).** Not suitable as a 2D structural editor (WebGL text/a11y/forms/mobile WKWebView constraints). Complementary to 2D graphs, exactly as the June 2026 audit established. |
| **`RsiLoopPrimitives`** | `packages/ui/src/RsiLoopPrimitives.ts` | Darklit 4-primitive RSI UI (`RsiOnboardingCalibrationCard`, `RsiPromotionReceiptCard`, `RsiChatInfoSection`) with strict USD-micros & scorecard receipts. | Strong receipt-grounded UI discipline, but card-only — no visual graph of RSI experiment rungs or levers (`L-A`..`L-F`). |

### 4.3 Live Domain Data Models Ready for 2D Dataflow Visualization (Currently Lists/Tables Only)

The current codebase already has **four strongly-typed Effect v4 domain models** that are literally MIMO dataflow graphs under the hood, yet lack a 2D dataflow graph surface:

1. **Durable Multi-Provider Workflows (`effect/workflow`):**
   - **Files:** `packages/shared/src/workflows.ts`, `apps/web/src/server/workflows/{WorkflowEngine,WorkflowPrimitives,WorkflowService,WorkflowStore,WorkflowAgentBridge,WebhookSandbox}.ts`, `apps/web/confect/tables/{projectWorkflows,workflowRuns,workflowSignals,workflowKv}.ts`.
   - **Graph shape:** Triggers (`cron`, `webhook`, `github_pr`, `github_issue`) → memoized `step` / `agent` nodes (with per-step `provider`, `model`, `effort`, `executionTarget: cloud|desktop`, `worktree`, typed Effect `Schema` `returns`) → human **`ask` approval gates** (`DurableDeferred`) → `wait`/`signal` channels → `sleep` timers → `within` concurrency pools → child `invoke` runs (`parentRunId`, `childRunId`).
   - **Unit/Arbiter fit:** Almost 1:1. Every completed `Activity` exit persisted in `WorkflowEngine.ts` is already a real durable receipt that can light edges; every `ask` step is a natural **writable pin / Arbiter control gate**.
2. **Live Subagents & Delegated Causal Trees (`ACTIVE #54, #55`):**
   - **Files:** `packages/agent/src/engine/subagentTracker.ts`, `packages/agent/src/delegates/{claudeDelegateManager,antigravityDelegateManager}.ts`, `apps/web/src/client/app/subagentsAndJobsReducer.ts`, `apps/web/src/client/app/views/subagentsAndJobsViews.ts`, and `apps/web/docs/2026-11-29-master-three-app-scope.md` (Section 5 explicitly tracks **`Live AgentGraph / subagent causal tree & child-transcript inspection`** as `ACTIVE (#54, #55)`).
   - **Graph shape:** Root session → nested subagents (`parentSessionId`, `agent`, `status`, `waitingPermission`, `toolCount`, `currentAction`) + background jobs + MCP tool calls + Fire Loop / loop-breaker guards.
   - **Current UI:** Flat scrollable status lists (`subagentsAndJobsViews.ts`), not an inspectable causal graph.
3. **4-Plane Model Mesh & MoA Arbiter:**
   - **Files:** `apps/web/src/server/MeshService.ts`, `apps/web/src/server/lib/meshMoaCoordinator.ts` (`MoaArbiterVerdict`), `apps/web/src/client/pages/MeshPage.ts`, `packages/ui/src/desktop-kit/MeshWorkspaceView.ts`.
   - **Current UI:** Already renders `SplineGraph` (4 compute planes) + `PirateFaceSwarmPyramid` (BEP 52 weights), but untyped edges cannot show request fan-out, consensus vs reducer escalation (`arbiter=consensus|reducer`), or settlement receipts.
4. **RSI Loops & Behavioral Surgery Gate 1–6 Pipelines:**
   - **Files:** `packages/shared/src/behavioral-surgery.ts`, `packages/ui/src/RsiLoopPrimitives.ts`, `apps/web/src/client/surgery-viz/` (3D view exists; no compact 2D pipeline/gate inspector).

---

## 5. Enduring Lessons & Architectural Verdict

Synthesizing all four historical eras against the Dec 2026 unified Effect v4 / Darklit v2 stack yields five firm architectural decisions:

1. **Keep `samuelmtimbo/unit` read-only at `~/work/projects/repos/unit` — never add `@_unit/unit` as a dependency.**
   - Every reason from June & October 2026 still applies at `v1.0.144` (1,029 stdlib specs, 61.7k-line custom DOM editor, codegen step, rival reactive runtime), plus an even stronger Dec 2026 reason: OpenAgents now enforces **Darklit v2** (`docs/design/DESIGN-BIBLE.md`: `#000000` OLED ground, `Inter Variable` only, ring-only semantic accents, `<= 35` words per inspector, zero ALL-CAPS/chrome monospace) and ships a single `@effect/ui` bundle to Desktop, Web, iOS (`WKWebView`, zero `.wasm`), and Android. Embedding Unit's Shadow-DOM editor would break Darklit v2, iOS bundle budgets, and Effect's Elm state model simultaneously.
2. **Preserve the 2D / 3D split:**
   - **3D spectacle & high-volume telemetry** stays in `@openagentsinc/effect-3d` (`NodeGraph`, `DataConduit`, `DataPacketSystem`).
   - **2D structure, inspectability & control** stays pure SVG/HTML in `@openagentsinc/ui` (`effect/ui/html` `Html.H<Msg>`), sharing `SplineGraph`'s Darklit v2 tokens, `RingGlyph`, `InspectorCard`, keyboard navigation, and screen-reader list mirror.
3. **Deterministic layered layout beats unconstrained force physics for product UI.**
   - Three independent OpenAgents implementations (`openagents.com` HEEx `Graph`, Oct 2026 Rust `crates/agent-graph/src/layout.rs`, and Dec 2026 `packages/ui/src/SplineGraph.ts`) all converged on **pure deterministic layout** (no physics clock, no randomness). Deterministic layout gives stable visual screenshots (`pnpm --dir apps/web shots`), zero jitter on mobile (`fitWidth`), and predictable keyboard traversal. If drag repositioning is added later, store explicit user overrides in `metadata.positions` on top of the deterministic base layout.
4. **Keep the "no receipt, no light" invariant from Arbiter.**
   - Edges and status rings must derive strictly from real persisted/decoded evidence (e.g., `WorkflowEngine` journaled `Activity` exits, `SubagentTracker` live tool/session events, `SurgeryScorecardDisplaySummary` Gate 1–6 verdicts, or `MeshService` receipts) and reject raw secrets/paths via public-safe ref validation when rendered on shared/public views.
5. **Do NOT recreate a separate package prematurely.**
   - Unlike June 2026 (Foldkit + multi-repo git pins) or October 2026 (Rust GPUI WASM), our current root pnpm workspace already shares `@openagentsinc/shared` (Effect `Schema` contracts) and `@openagentsinc/ui` (stateless `@effect/ui` components) across all four client platforms. Start as a clean module pair — e.g. `DataflowGraph` schema in `@openagentsinc/shared` + `DataflowGraph` SVG component next to `SplineGraph` in `@openagentsinc/ui` — and only extract a standalone package if external consumers emerge.

---

## 6. Recommended Integration Roadmap (When Prioritized)

If and when we build a Unit-inspired 2D dataflow layer on `main`, target concrete shipped gaps in priority order rather than building an abstract visual programming language:

### Phase 1 — Shared Effect `Schema` & Deterministic Layered Layout (`openagents.dataflow-graph.v1`)
- Define a small, framework-agnostic Effect `Schema` in `@openagentsinc/shared` combining the best of `arbiter-effect` (`evidenceRefs`, receipt-derived link status, public-safe ref guards) and Oct 2026 `crates/agent-graph` (nested `parent` graph units, typed input/output `Pin`s, `feedback` links, deterministic left-to-right layered DAG layout).
- Pure layout function: `(spec, { fitWidth?, compact? }) => PlacedDataflowGraph` (zero DOM, zero physics, 100% unit-testable with Vitest / `@anomaly/tear` property tests).

### Phase 2 — Stateless Darklit v2 `DataflowGraph` Component in `@openagentsinc/ui`
- Build alongside `packages/ui/src/SplineGraph.ts` using `Html.H<Msg>` SVG + `RingGlyph` + `InspectorCard`:
  - `#000000` void canvas, `Inter Variable` labels, `1px` hairlines (`--oa-hairline-strong`), radius-4/5 edge pins on unit surfaces, nested container boxes for composite units, cubic Bézier links with optional moving packets (respecting `prefers-reduced-motion`), 15% hover focus dimming, arrow-key navigation + screen-reader list mirror, and `<= 35` words in the `InspectorCard`.
  - Pass `pnpm audit:wordiness:check && pnpm design:lint:check` and `pnpm --dir apps/web shots`.

### Phase 3 — First Two High-Leverage Product Projections (Read-Only First)
1. **Durable Workflows (`effect/workflow`) Graph View:** Project `projectWorkflows` definitions and live `workflowRuns` journals into `DataflowGraph`: triggers → `agent`/`step`/`sleep`/`ask` units with typed input/output pins, edges lit only by journaled `Activity` exits, and clicking an `ask` node opens the inline approval `InspectorCard` (turning the first writable pin into a real Arbiter control gate).
2. **Live Subagent Causal `AgentGraph` (`#54`, `#55`):** Project `subagentTracker.ts` + `subagentsAndJobsReducer.ts` into a live nested `DataflowGraph` inside the chat/desktop right pane so delegated subagents, parent-child causality, waiting-permission gates, and child transcripts are inspectable visually.

### Phase 4 — Bidirectional Editing (Following Oct 2026 `#12231` Pattern)
- Expose typed `DataflowEdit` intents (add/remove/rewire workflow step, toggle approval gate, edit agent tool/model pin) dispatched through the host app's existing `@effect/ui` `Msg` / validated backend mutation — never letting the graph canvas own divergent state-of-record.

---

## 7. Reference Index

### Cloned Unit Reference (`~/work/projects/repos/unit`, read-only @ `d3d96fca`)
- `src/Pin.ts` — MIMO pin lifecycle (`data`/`ref`/`constant`, `push`/`pull`/`take`/`peak`, snapshot)
- `src/Class/Unit/index.ts` & `src/Class/Graph/index.ts` — unit & nested graph composition, merges, move ops
- `src/types/GraphSpec.ts` & `src/bundle.ts` — JSON spec & bundle serialization
- `src/types/interface/async/AsyncG.ts` — transport-agnostic async graph drive facade
- `src/client/simulation.ts` — dependency-free force layout reference
- `src/system/platform/component/app/Editor/Component.ts` — visual geometry constants (`PIN_RADIUS`, surface links, zoom math)

### Current OpenAgents `origin/main` Touchpoints
- `packages/ui/src/SplineGraph.ts` — canonical Darklit v2 2D SVG radial/tree graph
- `packages/ui/src/EnvironmentsTopologyMap.ts` & `apps/web/src/client/components/graphPage.ts` — shared graph page frame
- `packages/ui/src/desktop-kit/PirateFaceSwarmPyramid.ts` — tiered SVG flow + pulse renderer
- `packages/effect-3d/src/prefabs/node-graph.ts` — 3D `NodeGraph` / `DataConduit` / `DataPacketSystem`
- `packages/shared/src/workflows.ts` & `apps/web/src/server/workflows/WorkflowEngine.ts` — durable `effect/workflow` schemas & receipt journal
- `packages/agent/src/engine/subagentTracker.ts` & `apps/web/src/client/app/subagentsAndJobsReducer.ts` — live subagent causal tree state
- `apps/web/docs/2026-11-29-master-three-app-scope.md` — Section 5 (`Live AgentGraph`, `ACTIVE #54, #55`)
- `docs/design/DESIGN-BIBLE.md`, `docs/design/DESIGN-SYSTEM.md` (§5.4), `docs/design/COMPONENT-LIBRARY.md` (§4.27) — Darklit v2 & `SplineGraph` visual rules
