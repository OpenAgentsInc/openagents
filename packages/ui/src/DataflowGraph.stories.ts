import { Effect } from "effect"
import { control, defineStories } from "./library/story.ts"
import {
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  DataflowGraph,
  DataflowGraphInspector,
  dataflowInspectorRing,
  type DataflowGraphSpec,
  type DataflowGraphState,
  type DataflowInspectorDetail
} from "./DataflowGraph.ts"
import { projectSwarmPlanesToDataflowGraph } from "./desktop-kit/meshDataflowProjection.ts"

const STATUS_NETWORK_FIXTURE: DataflowGraphSpec = {
  schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
  id: "status-network",
  title: "Status",
  units: [
    {
      id: "api",
      label: "API",
      subtitle: "8.4k",
      kind: "source",
      ring: "info",
      column: 0,
      outputs: [{ id: "out", name: "Out", type: "tok/s" }]
    },
    {
      id: "chat",
      label: "Chat",
      subtitle: "4.1k",
      kind: "source",
      ring: "ok",
      column: 0,
      outputs: [{ id: "out", name: "Out", type: "tok/s" }]
    },
    {
      id: "router",
      label: "Router",
      subtitle: "12.5k",
      kind: "process",
      ring: "working",
      column: 1,
      inputs: [{ id: "in", name: "In", type: "tok/s" }],
      outputs: [
        { id: "p1", name: "TEE", type: "tok/s" },
        { id: "p2", name: "TPU", type: "tok/s" },
        { id: "p3", name: "Swarm", type: "tok/s" }
      ]
    },
    {
      id: "plane-1",
      label: "TEE",
      kind: "composite",
      ring: "alert",
      column: 2,
      inputs: [{ id: "in", name: "In", type: "tok/s" }],
      datum: [{ label: "94%", value: "1/1" }]
    },
    {
      id: "gpu-01",
      label: "H100",
      subtitle: "31/32",
      parent: "plane-1",
      kind: "sink",
      ring: "alert",
      inputs: [{ id: "in", name: "In", type: "tok/s" }]
    },
    {
      id: "plane-2",
      label: "TPU",
      kind: "composite",
      ring: "warn",
      column: 2,
      inputs: [{ id: "in", name: "In", type: "tok/s" }],
      outputs: [{ id: "spill", name: "Spill", type: "signal" }],
      datum: [{ label: "78%", value: "1/1" }]
    },
    {
      id: "tpu-01",
      label: "v5e",
      subtitle: "98/128",
      parent: "plane-2",
      kind: "sink",
      ring: "warn",
      inputs: [{ id: "in", name: "In", type: "tok/s" }]
    },
    {
      id: "plane-3",
      label: "Swarm",
      kind: "composite",
      ring: "ok",
      column: 2,
      inputs: [{ id: "in", name: "In", type: "tok/s" }],
      datum: [{ label: "35%", value: "2/2" }]
    },
    {
      id: "pylon-01",
      label: "East-01",
      subtitle: "6/16",
      parent: "plane-3",
      kind: "sink",
      ring: "ok",
      inputs: [{ id: "in", name: "In", type: "tok/s" }]
    }
  ],
  links: [
    {
      id: "api-router",
      from: { unitId: "api", pinId: "out" },
      to: { unitId: "router", pinId: "in" },
      flowRate: 8400,
      evidenceRefs: ["bucket:api"]
    },
    {
      id: "chat-router",
      from: { unitId: "chat", pinId: "out" },
      to: { unitId: "router", pinId: "in" },
      flowRate: 4100,
      evidenceRefs: ["bucket:chat"]
    },
    {
      id: "router-tee",
      from: { unitId: "router", pinId: "p1" },
      to: { unitId: "plane-1", pinId: "in" },
      status: "blocked",
      flowRate: 6200,
      blockerRefs: ["pressure:overwhelmed"]
    },
    {
      id: "router-tpu",
      from: { unitId: "router", pinId: "p2" },
      to: { unitId: "plane-2", pinId: "in" },
      status: "warn",
      flowRate: 4000
    },
    {
      id: "router-swarm",
      from: { unitId: "router", pinId: "p3" },
      to: { unitId: "plane-3", pinId: "in" },
      flowRate: 2300,
      evidenceRefs: ["plane:p3"]
    },
    {
      id: "spill-p2-p3",
      from: { unitId: "plane-2", pinId: "spill" },
      to: { unitId: "plane-3", pinId: "in" },
      status: "warn",
      feedback: true,
      flowRate: 80
    }
  ]
}

const SWARM_PLANES = [
  { id: "hub", label: "Router", ring: "current" as const },
  { id: "plane-0", label: "Local", ring: "ok" as const },
  { id: "plane-1", label: "TEE", ring: "working" as const },
  { id: "plane-2", label: "TPU", ring: "ok" as const },
  { id: "plane-3", label: "Swarm", ring: "info" as const }
]

const SWARM_LIVE_FIXTURE = projectSwarmPlanesToDataflowGraph({
  planes: SWARM_PLANES,
  isLive: true,
  onlineNodes: 14,
  seededModels: 6
})

const SWARM_BASELINE_FIXTURE = projectSwarmPlanesToDataflowGraph({
  planes: SWARM_PLANES,
  isLive: false
})

const AGENTS_FIXTURE: DataflowGraphSpec = {
  schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
  id: "agent-causal-tree",
  title: "Agents",
  units: [
    {
      id: "session",
      label: "Session",
      kind: "source",
      ring: "current",
      column: 0,
      outputs: [{ id: "task", name: "Task", type: "prompt" }]
    },
    {
      id: "team",
      label: "Subagents",
      kind: "composite",
      ring: "working",
      column: 1,
      inputs: [{ id: "in", name: "Task", type: "prompt" }],
      outputs: [{ id: "diff", name: "Diff", type: "patch" }]
    },
    {
      id: "research",
      label: "Research",
      subtitle: "Done",
      parent: "team",
      kind: "process",
      ring: "ok",
      inputs: [{ id: "in", name: "In", type: "prompt" }],
      outputs: [{ id: "out", name: "Out", type: "notes" }]
    },
    {
      id: "build",
      label: "Builder",
      subtitle: "Running",
      parent: "team",
      kind: "process",
      ring: "working",
      inputs: [{ id: "in", name: "In", type: "notes" }],
      outputs: [{ id: "out", name: "Out", type: "patch" }]
    },
    {
      id: "guard",
      label: "Verifier",
      subtitle: "Gate",
      kind: "gate",
      ring: "info",
      column: 2,
      inputs: [{ id: "in", name: "Diff", type: "patch", writable: true }],
      outputs: [{ id: "retry", name: "Retry", type: "signal" }]
    }
  ],
  links: [
    {
      id: "s-t",
      from: { unitId: "session", pinId: "task" },
      to: { unitId: "team", pinId: "in" },
      flowRate: 1,
      evidenceRefs: ["session:root"]
    },
    {
      id: "t-g",
      from: { unitId: "team", pinId: "diff" },
      to: { unitId: "guard", pinId: "in" },
      flowRate: 1,
      evidenceRefs: ["subagent:build"]
    },
    {
      id: "g-retry",
      from: { unitId: "guard", pinId: "retry" },
      to: { unitId: "team", pinId: "in" },
      feedback: true,
      flowRate: 0
    }
  ]
}

const EMPTY_FIXTURE: DataflowGraphSpec = {
  schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
  id: "empty-dataflow",
  title: "Empty",
  units: [],
  links: []
}

const buildDenseDataflowFixture = (unitCount: number): DataflowGraphSpec => {
  const cols = 10
  const rings = ["ok", "working", "info", "warn", "alert", "idle"] as const
  const units: Array<DataflowGraphSpec["units"][number]> = []
  const links: Array<DataflowGraphSpec["links"][number]> = []
  for (let i = 0; i < unitCount; i += 1) {
    const col = i % cols
    units.push({
      id: `u-${i}`,
      label: `Unit ${i + 1}`,
      subtitle: `${(i % 9) + 1}k`,
      kind: col === 0 ? "source" : col === cols - 1 ? "sink" : "process",
      ring: rings[i % rings.length]!,
      column: col,
      inputs: col > 0 ? [{ id: "in", name: "In", type: "tok/s" }] : undefined,
      outputs: col < cols - 1 ? [{ id: "out", name: "Out", type: "tok/s" }] : undefined
    })
    if (col > 0 && i >= 1) {
      const prevIdx = i - 1
      links.push({
        id: `l-${prevIdx}-${i}`,
        from: { unitId: `u-${prevIdx}`, pinId: "out" },
        to: { unitId: `u-${i}`, pinId: "in" },
        flowRate: i % 3 === 0 ? 400 : 0,
        evidenceRefs: i % 4 === 0 ? [`plane:u-${prevIdx}`] : undefined
      })
    }
  }
  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: `dense-${unitCount}`,
    title: "Mesh",
    units,
    links
  }
}

let cachedDense250: DataflowGraphSpec | null = null
const getDense250Fixture = (): DataflowGraphSpec => {
  if (cachedDense250 === null) {
    cachedDense250 = buildDenseDataflowFixture(250)
  }
  return cachedDense250
}

const FIXTURES = {
  status: STATUS_NETWORK_FIXTURE,
  swarm: SWARM_LIVE_FIXTURE,
  baseline: SWARM_BASELINE_FIXTURE,
  agents: AGENTS_FIXTURE,
  empty: EMPTY_FIXTURE
} as const

type FixtureKey = keyof typeof FIXTURES | "dense250"

const readState = (text: string): DataflowGraphState => {
  const [view, selectedId, focusedId] = text.split("|")
  return {
    view: view === "list" ? "list" : "graph",
    selectedId: selectedId ? selectedId : null,
    focusedId: focusedId ? focusedId : null
  }
}

const writeState = (state: DataflowGraphState): string =>
  `${state.view}|${state.selectedId ?? ""}|${state.focusedId ?? ""}`

export default defineStories({
  group: "Patterns",
  title: "DataflowGraph",
  covers: ["DataflowGraphInspector"],
  spec: "COMPONENT-LIBRARY.md#430-dataflowgraph",
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-ink-faint",
    "--oa-sem-ok",
    "--oa-sem-warn",
    "--oa-sem-alert",
    "--oa-sem-info"
  ],
  args: {
    fixture: control.select(
      ["status", "swarm", "baseline", "agents", "dense250", "empty"] as ReadonlyArray<FixtureKey>,
      "status"
    ),
    state: control.text("graph||"),
    detailsOpen: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const key = args.fixture as FixtureKey
    const spec =
      key === "dense250" ? getDense250Fixture() : (FIXTURES[key] ?? STATUS_NETWORK_FIXTURE)
    const state = readState(args.state)
    const selected = spec.units.find((u) => u.id === state.selectedId)
    const isGate = selected?.kind === "gate"

    const details: Array<DataflowInspectorDetail> = selected
      ? [
          { label: "Unit", value: selected.id },
          ...(selected.inputs && selected.inputs.length > 0
            ? [{ label: "In", value: selected.inputs.map((p) => p.type).join(", ") }]
            : []),
          ...(selected.outputs && selected.outputs.length > 0
            ? [{ label: "Out", value: selected.outputs.map((p) => p.type).join(", ") }]
            : []),
          ...(selected.evidenceRefs && selected.evidenceRefs.length > 0
            ? [{ label: "Receipt", value: selected.evidenceRefs[0]! }]
            : []),
          ...(selected.blockerRefs && selected.blockerRefs.length > 0
            ? [{ label: "Blocker", value: selected.blockerRefs[0]! }]
            : [])
        ]
      : []

    return h.div
      .style({ width: "100%", minHeight: "360px" })
      .children(
        DataflowGraph(h, {
          label: spec.title,
          spec,
          state,
          compact: ctx.viewport === 390,
          allowListToggle: true,
          onState: (next) => ctx.set("state", writeState(next)),
          inspector:
            selected !== undefined
              ? DataflowGraphInspector(h, {
                  key: `${ctx.key}-${selected.id}`,
                  card: {
                    name: selected.label,
                    ring: dataflowInspectorRing(selected),
                    bullets:
                      selected.subtitle !== undefined
                        ? ([selected.subtitle] as const)
                        : (["Ready"] as const),
                    ...(isGate
                      ? {
                          action: {
                            label: "Approve",
                            onPress: ctx.action("Approve", selected.id)
                          }
                        }
                      : {})
                  },
                  details,
                  detailsOpen: args.detailsOpen,
                  onDetailsOpen: (open) => ctx.set("detailsOpen", open),
                  testId: `story-dataflow-inspect-${args.fixture}`
                })
              : undefined,
          testId: `story-dataflow-${args.fixture}`
        })
      )
  },
  stories: {
    StatusNetwork: {
      args: { fixture: "status", state: "graph||", detailsOpen: false },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("story-dataflow-status-svg")).toExist()
          yield* play.expect(Locator.testId("story-dataflow-status-unit-plane-1")).toExist()
          yield* play.click(Locator.testId("story-dataflow-status-unit-gpu-01"))
          yield* play.expect(Locator.testId("story-dataflow-status-inspector")).toExist()
        })
    },
    SwarmLive: {
      args: { fixture: "swarm", state: "graph||", detailsOpen: false },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("story-dataflow-swarm-svg")).toExist()
          yield* play.expect(Locator.testId("story-dataflow-swarm-link-link-swarm-ingress-hub")).toHaveAttribute(
            "data-status",
            "evidence_backed"
          )
        })
    },
    SwarmBaseline: {
      args: { fixture: "baseline", state: "graph||", detailsOpen: false },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("story-dataflow-baseline-svg")).toExist()
          yield* play.expect(Locator.testId("story-dataflow-baseline-link-link-swarm-ingress-hub")).toHaveAttribute(
            "data-status",
            "inactive"
          )
        })
    },
    AgentCausalTree: {
      args: { fixture: "agents", state: "graph||", detailsOpen: false },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("story-dataflow-agents-svg")).toExist()
          yield* play.expect(Locator.testId("story-dataflow-agents-unit-team")).toExist()
        })
    },
    ListAndKeyboard: {
      args: { fixture: "status", state: "list||", detailsOpen: false },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("story-dataflow-status-list")).toExist()
          yield* play.click(Locator.testId("story-dataflow-status-view"))
          yield* play.expect(Locator.testId("story-dataflow-status-svg")).toExist()
          yield* play.focus(Locator.testId("story-dataflow-status-canvas"))
          yield* play.keydown(Locator.testId("story-dataflow-status-canvas"), "ArrowRight")
          yield* play.keydown(Locator.testId("story-dataflow-status-canvas"), "Enter")
          yield* play.expect(Locator.testId("story-dataflow-status-inspector")).toExist()
          yield* play.keydown(Locator.testId("story-dataflow-status-canvas"), "Escape")
          yield* play.expect(Locator.testId("story-dataflow-status-inspector")).toBeAbsent()
        })
    },
    Empty: {
      args: { fixture: "empty", state: "graph||", detailsOpen: false },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-dataflow-empty-canvas")).toExist()
    },
    GpuDense250: {
      args: { fixture: "dense250", state: "graph|u-0|u-0", detailsOpen: false },
      budget: { words: 24 },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("story-dataflow-dense250")).toHaveAttribute(
            "data-gpu-layer",
            "active"
          )
          yield* play.expect(Locator.testId("story-dataflow-dense250-gpu-layer")).toExist()
          yield* play.expect(Locator.testId("story-dataflow-dense250-inspector")).toExist()
        })
    }
  }
})
