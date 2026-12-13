import { control, defineStories } from "./library/story.ts"
import {
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  DataflowGraph,
  DataflowGraphInspector,
  dataflowInspectorRing,
  type DataflowGraphSpec,
  type DataflowGraphState
} from "./DataflowGraph.ts"

const NETWORK_FIXTURE: DataflowGraphSpec = {
  schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
  id: "network-flow",
  title: "Network",
  units: [
    {
      id: "api",
      label: "API",
      kind: "source",
      ring: "ok",
      column: 0,
      outputs: [{ id: "out", name: "Out", type: "tok/s" }],
      datum: [{ label: "TPS", value: "8.4k" }]
    },
    {
      id: "chat",
      label: "Chat",
      kind: "source",
      ring: "ok",
      column: 0,
      outputs: [{ id: "out", name: "Out", type: "tok/s" }],
      datum: [{ label: "TPS", value: "4.1k" }]
    },
    {
      id: "router",
      label: "Router",
      subtitle: "Spillover",
      kind: "process",
      ring: "working",
      column: 1,
      inputs: [{ id: "in", name: "In", type: "tok/s" }],
      outputs: [
        { id: "p1", name: "P1", type: "tok/s" },
        { id: "p3", name: "P3", type: "tok/s" }
      ]
    },
    {
      id: "plane-1",
      label: "TEE",
      kind: "composite",
      ring: "alert",
      column: 2,
      datum: [{ label: "Load", value: "94%" }]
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
      id: "plane-3",
      label: "Swarm",
      kind: "composite",
      ring: "ok",
      column: 2,
      datum: [{ label: "Up", value: "12" }]
    },
    {
      id: "pylon-01",
      label: "Pylon",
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
      evidenceRefs: ["bucket:api-10s"]
    },
    {
      id: "chat-router",
      from: { unitId: "chat", pinId: "out" },
      to: { unitId: "router", pinId: "in" },
      flowRate: 4100,
      evidenceRefs: ["bucket:chat-10s"]
    },
    {
      id: "router-gpu",
      from: { unitId: "router", pinId: "p1" },
      to: { unitId: "gpu-01", pinId: "in" },
      status: "blocked",
      flowRate: 9200,
      blockerRefs: ["pressure:overwhelmed"]
    },
    {
      id: "router-pylon",
      from: { unitId: "router", pinId: "p3" },
      to: { unitId: "pylon-01", pinId: "in" },
      flowRate: 3300,
      evidenceRefs: ["receipt:pylon-01"]
    }
  ]
}

const WORKFLOW_FIXTURE: DataflowGraphSpec = {
  schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
  id: "durable-workflow",
  title: "Workflow",
  units: [
    {
      id: "trigger",
      label: "Trigger",
      subtitle: "PR",
      kind: "source",
      ring: "ok",
      outputs: [{ id: "payload", name: "In", type: "payload" }]
    },
    {
      id: "analyze",
      label: "Review",
      subtitle: "Qwen 4",
      kind: "process",
      ring: "ok",
      inputs: [{ id: "diff", name: "In", type: "payload" }],
      outputs: [{ id: "patch", name: "Out", type: "schema" }],
      evidenceRefs: ["activity:analyze-1"]
    },
    {
      id: "approve",
      label: "Gate",
      subtitle: "Waiting",
      kind: "gate",
      ring: "warn",
      inputs: [{ id: "patch", name: "In", type: "schema", writable: true }],
      outputs: [
        { id: "approved", name: "Ok", type: "approval" },
        { id: "revise", name: "Retry", type: "feedback" }
      ]
    },
    {
      id: "deploy",
      label: "Ship",
      subtitle: "Pending",
      kind: "sink",
      ring: "idle",
      inputs: [{ id: "approved", name: "In", type: "approval" }]
    }
  ],
  links: [
    {
      id: "t-a",
      from: { unitId: "trigger", pinId: "payload" },
      to: { unitId: "analyze", pinId: "diff" },
      evidenceRefs: ["activity:trigger-1"]
    },
    {
      id: "a-g",
      from: { unitId: "analyze", pinId: "patch" },
      to: { unitId: "approve", pinId: "patch" },
      evidenceRefs: ["activity:analyze-1"]
    },
    {
      id: "g-d",
      from: { unitId: "approve", pinId: "approved" },
      to: { unitId: "deploy", pinId: "approved" },
      flowRate: 0
    },
    {
      id: "g-revise",
      from: { unitId: "approve", pinId: "revise" },
      to: { unitId: "analyze", pinId: "diff" },
      feedback: true,
      flowRate: 0
    }
  ]
}

const FIXTURES = {
  network: NETWORK_FIXTURE,
  workflow: WORKFLOW_FIXTURE
} as const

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
    fixture: control.select(["network", "workflow"] as const, "network"),
    state: control.text("graph||")
  },
  render: (h, args, ctx) => {
    const spec = FIXTURES[args.fixture]
    const state = readState(args.state)
    const selected = spec.units.find((u) => u.id === state.selectedId)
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
                        : (["Ready"] as const)
                  }
                })
              : undefined,
          testId: `story-dataflow-${args.fixture}`
        })
      )
  },
  stories: {
    Network: { args: { fixture: "network", state: "graph||" } },
    WorkflowGate: { args: { fixture: "workflow", state: "graph|approve|approve" } },
    ListView: { args: { fixture: "network", state: "list||" } }
  }
})
