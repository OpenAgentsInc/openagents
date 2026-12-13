import { Effect } from "effect"
import {
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  DataflowGraph,
  DataflowGraphInspector,
  dataflowInspectorRing,
  type DataflowGraphSpec,
  type DataflowGraphState
} from "../DataflowGraph.ts"
import { projectSwarmPlanesToDataflowGraph } from "../desktop-kit/meshDataflowProjection.ts"
import { InlinePair } from "../InlinePair.ts"
import { control, defineStories } from "../library/story.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { SegmentedControl } from "../SegmentedControl.ts"
import {
  projectProjectRoutinesToDataflowGraph,
  projectWorkflowRunToDataflowGraph
} from "../workflowDataflowProjection.ts"

const STATUS_SPEC: DataflowGraphSpec = {
  schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
  id: "screen-status",
  title: "Status",
  units: [
    { id: "api", label: "API", subtitle: "9.5k", kind: "source", ring: "info", column: 0, outputs: [{ id: "out", name: "Out", type: "tok/s" }] },
    { id: "chat", label: "Chat", subtitle: "5.3k", kind: "source", ring: "ok", column: 0, outputs: [{ id: "out", name: "Out", type: "tok/s" }] },
    { id: "router", label: "Router", subtitle: "14.8k", kind: "process", ring: "working", column: 1, inputs: [{ id: "in", name: "In", type: "tok/s" }], outputs: [{ id: "p1", name: "P1", type: "tok/s" }, { id: "p3", name: "P3", type: "tok/s" }] },
    { id: "p1", label: "TEE", kind: "composite", ring: "alert", column: 2, inputs: [{ id: "in", name: "In", type: "tok/s" }] },
    { id: "gpu", label: "H100", subtitle: "31/32", parent: "p1", kind: "sink", ring: "alert", inputs: [{ id: "in", name: "In", type: "tok/s" }] },
    { id: "p3", label: "Swarm", kind: "composite", ring: "ok", column: 2, inputs: [{ id: "in", name: "In", type: "tok/s" }] },
    { id: "pylon", label: "Pylon", subtitle: "6/16", parent: "p3", kind: "sink", ring: "ok", inputs: [{ id: "in", name: "In", type: "tok/s" }] }
  ],
  links: [
    { id: "l1", from: { unitId: "api", pinId: "out" }, to: { unitId: "router", pinId: "in" }, flowRate: 9500, evidenceRefs: ["bucket:api"] },
    { id: "l2", from: { unitId: "chat", pinId: "out" }, to: { unitId: "router", pinId: "in" }, flowRate: 5300, evidenceRefs: ["bucket:chat"] },
    { id: "l3", from: { unitId: "router", pinId: "p1" }, to: { unitId: "p1", pinId: "in" }, status: "blocked", flowRate: 9000, blockerRefs: ["pressure:p1"] },
    { id: "l4", from: { unitId: "router", pinId: "p3" }, to: { unitId: "p3", pinId: "in" }, flowRate: 5800, evidenceRefs: ["plane:p3"] }
  ]
}

const SWARM_SPEC = projectSwarmPlanesToDataflowGraph({
  planes: [
    { id: "hub", label: "Router", ring: "current" },
    { id: "plane-0", label: "Local", ring: "ok" },
    { id: "plane-1", label: "TEE", ring: "working" },
    { id: "plane-3", label: "Swarm", ring: "info" }
  ],
  isLive: true,
  onlineNodes: 12,
  seededModels: 6
})

const WORKFLOW_SPEC = projectWorkflowRunToDataflowGraph({
  workflow: {
    workflowId: "wf-ship",
    projectId: "p1",
    name: "Ship",
    version: 1,
    description: "Ship",
    enabled: true,
    concurrency: 1,
    triggers: [{ id: "pr", kind: "github_pr", label: "PR" }],
    asks: {},
    createdAtMs: 1,
    updatedAtMs: 2
  },
  steps: [
    { kind: "agent", name: "Test", model: "Qwen4" },
    { kind: "ask", name: "Gate", title: "Ship?" }
  ]
})

const ROUTINES_SPEC = projectProjectRoutinesToDataflowGraph([
  { id: "r1", name: "Eval", scheduleLabel: "Daily", cronExpression: "0 9 * * *", enabled: true, lastStatus: "completed" },
  { id: "r2", name: "Triage", scheduleLabel: "Hourly", cronExpression: "0 * * * *", enabled: true, lastStatus: "running" }
])

const SPECS = {
  status: { title: "Status", kpiPrimary: "14.8k", kpiMuted: "Live", spec: STATUS_SPEC },
  swarm: { title: "Swarm", kpiPrimary: "12 online", kpiMuted: "BEP 52", spec: SWARM_SPEC },
  workflow: { title: "Workflow", kpiPrimary: "2 steps", kpiMuted: "Gate", spec: WORKFLOW_SPEC },
  routines: { title: "Routines", kpiPrimary: "2 active", kpiMuted: "Cron", spec: ROUTINES_SPEC }
} as const

type SurfaceKey = keyof typeof SPECS

export default defineStories({
  group: "Screens",
  title: "Dataflow surfaces",
  covers: [],
  spec: "COMPONENT-LIBRARY.md#430-dataflowgraph",
  status: "stable",
  tokens: ["--oa-void", "--oa-surface-0", "--oa-hairline", "--oa-ink-primary", "--oa-ink-muted"],
  args: {
    surface: control.select(["status", "swarm", "workflow", "routines"] as ReadonlyArray<SurfaceKey>, "status"),
    selected: control.text("")
  },
  render: (h, args, ctx) => {
    const surfaceKey = (args.surface as SurfaceKey) in SPECS ? (args.surface as SurfaceKey) : "status"
    const entry = SPECS[surfaceKey]
    const state: DataflowGraphState = {
      view: "graph",
      selectedId: args.selected ? args.selected : null,
      focusedId: args.selected ? args.selected : null
    }
    const sel = entry.spec.units.find((u) => u.id === state.selectedId)
    return h.div
      .style({ width: "100%", display: "flex", flexDirection: "column", gap: "12px", padding: "16px", background: "var(--oa-void)" })
      .attrs({ "data-testid": `screen-dataflow-${surfaceKey}` })
      .children(
        h.div
          .style({ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "10px" }).children(
              RingGlyph(h, { state: "semantic", tone: "ok", size: 12, decorative: true }),
              InlinePair(h, { primary: entry.kpiPrimary, muted: entry.kpiMuted })
            ),
            SegmentedControl(h, {
              key: `${ctx.key}-surface`,
              value: surfaceKey,
              size: "sm",
              pill: true,
              ariaLabel: "Surface",
              testId: "screen-dataflow-switch",
              options: [
                { value: "status", label: "Status" },
                { value: "swarm", label: "Swarm" },
                { value: "workflow", label: "Workflow" },
                { value: "routines", label: "Routines" }
              ],
              onChange: (value) =>
                value === "status" || value === "swarm" || value === "workflow" || value === "routines"
                  ? ctx.set("surface", value)
                  : undefined
            })
          ),
        DataflowGraph(h, {
          label: entry.title,
          spec: entry.spec,
          state,
          compact: ctx.viewport === 390,
          allowListToggle: false,
          onState: (next) => ctx.set("selected", next.selectedId ?? ""),
          inspector:
            sel !== undefined
              ? DataflowGraphInspector(h, {
                  key: `${ctx.key}-insp`,
                  card: {
                    name: sel.label,
                    ring: dataflowInspectorRing(sel),
                    bullets: sel.subtitle ? ([sel.subtitle] as const) : (["Ready"] as const)
                  }
                })
              : undefined,
          testId: `screen-dataflow-graph-${surfaceKey}`
        })
      )
  },
  stories: {
    Status: {
      args: { surface: "status", selected: "" },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("screen-dataflow-graph-status-svg")).toExist()
          yield* play.click(Locator.testId("screen-dataflow-switch-swarm"))
          yield* play.expect(Locator.testId("screen-dataflow-graph-swarm-svg")).toExist()
        })
    },
    Swarm: { args: { surface: "swarm", selected: "plane-1" } },
    Workflow: { args: { surface: "workflow", selected: "" } },
    Routines: { args: { surface: "routines", selected: "r1" } }
  }
})
