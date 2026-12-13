# Plan: Unit-Inspired `DataflowGraph` in `@openagentsinc/ui` & Unified Status, Swarm, Workflow & Graph Pages

- **Date:** 2026-12-13
- **Epic:** [#14695](https://github.com/OpenAgentsInc/openagents/issues/14695)
- **Prerequisite Audit:** [2026-12-13-unit-integration-audit.md](2026-12-13-unit-integration-audit.md)
- **Synced With:** `/status` MVP ([#14690](https://github.com/OpenAgentsInc/openagents/issues/14690), `ac81a1ee7d`, [docs/status/README.md](../status/README.md)) and Darklit v2 ([DESIGN-BIBLE.md](../design/DESIGN-BIBLE.md), [COMPONENT-LIBRARY.md](../design/COMPONENT-LIBRARY.md))

---

## 1. Objective

Port the highest-value visual and structural primitives from [Unit](https://github.com/samuelmtimbo/unit) (MIT, read-only reference at `~/work/projects/repos/unit`), Arbiter (`openagents.arbiter.graph_spec.v0`), and AgentGraph (`openagents.agent-graph.v1`) cleanly into **`@openagentsinc/ui`** as a single stateless, Darklit v2, Effect v4 SVG component — **`DataflowGraph`** — and then upgrade our live product surfaces onto it in strict order:

1. **`@openagentsinc/ui` (`packages/ui/`)** — Core `DataflowGraph` schema, deterministic layered DAG layout, receipt-bound lighting, SVG renderer, Darklit v2 CSS, Vitest suite, and `/library` stories.
2. **`/status` (`#14690`)** — Replace bespoke hand-rolled topology SVG in `StatusVectorGraph.ts` with `DataflowGraph` while preserving live `tok/s` sparklines, 3D stage sync, and Darklit v2 invariants.
3. **`/swarm` & `/mesh` (Web & Electron Desktop)** — Add a live MIMO `Dataflow` view alongside `SplineGraph` (`Topology` / `Compute planes`) and `PirateFaceSwarmPyramid` (`PirateFace`).
4. **Workflows, Routines & Shared Graph Pages** — Project durable `effect/workflow` definitions/runs/approval gates and project routines into `DataflowGraph`, add a `Graph | List` toggle to `ProjectWorkspacePage.ts` `routinesTab`, and keep `graphPage.ts` clean across graph modes.

---

## 2. Design Principles & Non-Negotiable Constraints

- **Clean-room, zero Unit runtime dependency:** Zero code copied from `~/work/projects/repos/unit` (MIT-credited in doc comments). No `@_unit/unit`, no `d3`, no React, no WASM.
- **Darklit v2 strict compliance:** `#000000` void ground, `Inter Variable` + `tabular-nums`, `1px` hairlines (`var(--oa-hairline*)`), zero hardcoded hex colors outside token files, zero drop shadows or filled color pills, `RingGlyph` states, `15%` hover/selection focus dimming (`DESIGN-BIBLE.md` Principle 12), `<= 35` visible words per `InspectorCard`, `Advanced` disclosure for technical fields, and `prefers-reduced-motion` static parity.
- **Evidence-bound edge lighting ("no receipt, no light"):** Links only enter `"evidence_backed"` / `"active"` states from dereferenceable refs (`isDereferenceableDataflowRef`) or real positive telemetry (`flowRate > 0`). Raw secrets, credentials, local paths, and counter-only strings are rejected on public projections.
- **Deterministic layered layout:** Pure function `(spec, options) => DataflowGraphLayout` with topological columns, composite `parent` containment boxes, feedback return arcs, optional persisted position overrides, and `fitWidth` / `compact` phone fitting (never overflows 390px).
- **Real accessibility parity:** Keyboard arrow-key traversal (`dataflowGraphKey`), `Graph | List` view mode (with search filter above 12 units), and screen-reader mirror.
- **v1.0 USD-only UI:** Zero `sats`, `Bitcoin`, `Lightning`, or `Wallet` strings in any UI or fixture.

---

## 3. Architecture

### 3.1 Core Data Contract (`packages/ui/src/DataflowGraphCore.ts`, `openagents.dataflow-graph.v1`)

```text
DataflowGraphSpec
├── schemaVersion: "openagents.dataflow-graph.v1"
├── id, title
├── units: DataflowUnit[]
│   ├── id, label, subtitle?
│   ├── kind: "source" | "process" | "gate" | "composite" | "sink"
│   ├── ring: "idle" | "working" | "ok" | "alert" | "warn" | "info" | "current"
│   ├── parent?: string                (nested graph unit containment)
│   ├── column?: number                (optional deterministic column hint)
│   ├── inputs: DataflowPin[]          ({ id, name, type, writable? })
│   ├── outputs: DataflowPin[]         ({ id, name, type, writable? })
│   ├── datum: DataflowDatum[]         ({ label, value, unit? })
│   ├── tags?: string[]
│   ├── evidenceRefs?: string[]
│   ├── blockerRefs?: string[]
│   └── testId?: string
├── links: DataflowLink[]
│   ├── id, label?
│   ├── from: { unitId, pinId }
│   ├── to: { unitId, pinId }
│   ├── status?: "inactive" | "active" | "blocked" | "evidence_backed" | "warn"
│   ├── feedback?: boolean             (return loop routed outside forward flow)
│   ├── flowRate?: number              (>0 enables stroke scaling & dash flow; 0 = still)
│   ├── evidenceRefs?: string[]
│   └── blockerRefs?: string[]
└── positions?: Record<string, { x, y }>
```

### 3.2 Renderer & Inspector (`packages/ui/src/DataflowGraph.ts`)

- **`DataflowGraph(h, options)`:** Stateless `@effect/ui` SVG canvas + `Graph | List` toggle + optional search filter (>12 units) + focus dimming + keyboard handler + `inspector` slot.
- **`DataflowGraphInspector(h, options)`:** Wraps `InspectorCard` (`<= 35` words at rest: unit name, `RingGlyph`, up to 4 `InlinePair` bullets, 1 primary action button for writable gate/control actions, optional `···` menu, and closed `Advanced` disclosure holding typed pins, evidence refs, and IDs).

---

## 4. Ordered Implementation Roadmap & GitHub Issues

| Step | Issue | Deliverables | Verification Gate |
| --- | --- | --- | --- |
| **DG-1** | [#14696](https://github.com/OpenAgentsInc/openagents/issues/14696) | `packages/ui/src/DataflowGraphCore.ts`, `DataflowGraph.ts`, `DataflowGraph.test.ts`, `DataflowGraph.stories.ts`, exports in `packages/ui/src/index.ts`, tokens-only `.oa-dataflow-*` CSS in `packages/ui/styles/darklit-primitives.css`, `docs/design/COMPONENT-LIBRARY.md` §4.28 | `pnpm --dir packages/ui check && pnpm --dir packages/ui test && pnpm audit:wordiness:check && pnpm design:lint:check` |
| **DG-2** | [#14697](https://github.com/OpenAgentsInc/openagents/issues/14697) | Migrate `apps/web/src/client/status-viz/StatusVectorGraph.ts` onto `projectStatusSnapshotToDataflowGraph` + `@openagentsinc/ui` `DataflowGraph`; sync selection/filter/inspector in `StatusPage.ts`; update `docs/status/README.md`, `docs/design/screens/status.md`, and `StatusPage.test.ts` | `pnpm --dir apps/web test -- StatusPage && pnpm --dir apps/web check:ui` |
| **DG-3** | [#14698](https://github.com/OpenAgentsInc/openagents/issues/14698) | Add `packages/ui/src/desktop-kit/meshDataflowProjection.ts` + tests; wire `Dataflow` view alongside `SplineGraph` & `PirateFaceSwarmPyramid` in `SwarmShowcasePage.ts` (`/swarm`), `meshWorkspaceSupplyTabs.ts`, and `MeshPage.ts` (`/mesh` Web & Desktop) | `pnpm --dir packages/ui test && pnpm --dir apps/web test -- SwarmShowcasePage MeshWorkspaceClient` |
| **DG-4** | [#14699](https://github.com/OpenAgentsInc/openagents/issues/14699) | Add `packages/ui/src/workflowDataflowProjection.ts` + tests (projecting `effect/workflow` runs/approval gates + project routines); add `Graph \| List` toggle to `ProjectWorkspacePage.ts` `routinesTab`; keep `graphPage.ts` unified; run full verification + `pnpm --dir apps/web shots` visual review | `pnpm check:packages && pnpm test:packages && pnpm audit:wordiness:check && pnpm design:lint:check && pnpm --dir apps/web verify && pnpm --dir apps/web check:ui && pnpm --dir apps/web shots` |

---

## 5. Rollout & Verification Checklist

- Execute **DG-1 → DG-2 → DG-3 → DG-4** strictly in order, committing and verifying each issue cleanly on `origin/main` and closing each GitHub issue only when all acceptance checks pass.
- Inspect rendered screenshots from `pnpm --dir apps/web shots` at `1440x900` and `390x844` for every touched web screen before closing Epic `#14695`.
