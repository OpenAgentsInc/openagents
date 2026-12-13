import { describe, expect, it } from "vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import {
  computeDataflowGraphLayout,
  DATAFLOW_GRAPH_INITIAL_STATE,
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  DataflowGraph,
  DataflowGraphInspector,
  DataflowGraphSpec,
  dataflowGraphKey,
  dataflowGraphList,
  dataflowInspectorRing,
  dataflowLinkStatusForRefs,
  isDereferenceableDataflowRef,
  type DataflowGraphSpec as DataflowGraphSpecType,
  type DataflowGraphState
} from "./DataflowGraph.ts"

const sampleSpec: DataflowGraphSpecType = {
  schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
  id: "sample-pipeline",
  title: "Sample pipeline",
  units: [
    {
      id: "ingress",
      label: "API Ingress",
      kind: "source",
      ring: "ok",
      outputs: [{ id: "req", name: "Requests", type: "tok/s" }],
      datum: [{ label: "Rate", value: 1200, unit: "tok/s" }]
    },
    {
      id: "router",
      label: "Router Core",
      kind: "process",
      ring: "working",
      inputs: [{ id: "in", name: "Ingress", type: "tok/s" }],
      outputs: [
        { id: "p1", name: "Plane 1", type: "tok/s" },
        { id: "retry", name: "Retry", type: "signal" }
      ]
    },
    {
      id: "plane-1",
      label: "Plane 1",
      kind: "composite",
      ring: "warn",
      inputs: [{ id: "in", name: "Traffic", type: "tok/s" }],
      datum: [{ label: "Online", value: "2/2" }]
    },
    {
      id: "dev-a",
      label: "H100 US-01",
      subtitle: "28/32 slots",
      parent: "plane-1",
      kind: "sink",
      ring: "warn",
      inputs: [{ id: "in", name: "Batch", type: "tok/s" }],
      outputs: [{ id: "receipt", name: "Receipt", type: "receipt" }],
      testId: "custom-dev-a"
    },
    {
      id: "dev-b",
      label: "H100 US-02",
      subtitle: "12/32 slots",
      parent: "plane-1",
      kind: "sink",
      ring: "ok",
      inputs: [{ id: "in", name: "Batch", type: "tok/s" }]
    }
  ],
  links: [
    {
      id: "l-in-router",
      from: { unitId: "ingress", pinId: "req" },
      to: { unitId: "router", pinId: "in" },
      flowRate: 1200,
      evidenceRefs: ["receipt:bucket-001"]
    },
    {
      id: "l-router-p1",
      from: { unitId: "router", pinId: "p1" },
      to: { unitId: "dev-a", pinId: "in" },
      flowRate: 900
    },
    {
      id: "l-router-idle",
      from: { unitId: "router", pinId: "p1" },
      to: { unitId: "dev-b", pinId: "in" },
      flowRate: 0
    },
    {
      id: "l-feedback",
      from: { unitId: "dev-a", pinId: "receipt" },
      to: { unitId: "router", pinId: "in" },
      feedback: true,
      evidenceRefs: ["receipt:feedback-1"]
    }
  ]
}

describe("DataflowGraphCore & DataflowGraph (#14696)", () => {
  it("decodes DataflowGraphSpec cleanly via Effect Schema", () => {
    const decoded = Schema.decodeUnknownSync(DataflowGraphSpec)(sampleSpec)
    expect(decoded.schemaVersion).toBe(DATAFLOW_GRAPH_SCHEMA_VERSION)
    expect(decoded.units).toHaveLength(5)
    expect(decoded.links).toHaveLength(4)
  })

  it("enforces evidence-bound lighting ('no receipt, no light') and rejects unsafe refs", () => {
    expect(isDereferenceableDataflowRef("receipt:abc-123")).toBe(true)
    expect(isDereferenceableDataflowRef("activity:step-verify")).toBe(true)
    expect(isDereferenceableDataflowRef("https://openagents.com/runs/1")).toBe(true)

    // Forbidden: local paths, tokens, emails, bare counters
    expect(isDereferenceableDataflowRef("/Users/chris/secret.txt")).toBe(false)
    expect(isDereferenceableDataflowRef("file:///etc/passwd")).toBe(false)
    expect(isDereferenceableDataflowRef("Bearer eyJhbGciOiJIUzI1NiJ9")).toBe(false)
    expect(isDereferenceableDataflowRef("sk-1234567890abcdef")).toBe(false)
    expect(isDereferenceableDataflowRef("alice@example.com")).toBe(false)
    expect(isDereferenceableDataflowRef("42")).toBe(false)
    expect(isDereferenceableDataflowRef("count:12")).toBe(false)

    // No receipt & zero flow => inactive even if caller passed optimistic status
    expect(
      dataflowLinkStatusForRefs({
        status: "active",
        flowRate: 0,
        evidenceRefs: ["count:5"]
      })
    ).toBe("inactive")

    // Positive flow without receipt => active
    expect(dataflowLinkStatusForRefs({ flowRate: 250 })).toBe("active")

    // Dereferenceable receipt => evidence_backed
    expect(
      dataflowLinkStatusForRefs({ flowRate: 0, evidenceRefs: ["activity:plan-1"] })
    ).toBe("evidence_backed")

    // Blocker wins over evidence
    expect(
      dataflowLinkStatusForRefs({
        flowRate: 500,
        evidenceRefs: ["activity:plan-1"],
        blockerRefs: ["gate:approval-pending"]
      })
    ).toBe("blocked")
  })

  it("computes deterministic left-to-right layout with nested containers and feedback arcs", () => {
    const first = computeDataflowGraphLayout(sampleSpec)
    const second = computeDataflowGraphLayout(sampleSpec)
    expect(first).toEqual(second)
    expect(first.width).toBeGreaterThan(400)
    expect(first.height).toBeGreaterThan(150)

    expect(first.containers).toHaveLength(1)
    const container = first.containers[0]!
    expect(container.unit.id).toBe("plane-1")
    expect(container.childIds).toEqual(["dev-a", "dev-b"])

    const ingress = first.allUnits.find((u) => u.unit.id === "ingress")!
    const router = first.allUnits.find((u) => u.unit.id === "router")!
    const devA = first.allUnits.find((u) => u.unit.id === "dev-a")!
    expect(ingress.x).toBeLessThan(router.x)
    expect(router.x).toBeLessThan(container.x)

    // Child unit sits strictly inside its parent composite container
    expect(devA.x).toBeGreaterThan(container.x)
    expect(devA.y).toBeGreaterThan(container.y)
    expect(devA.x + devA.width).toBeLessThanOrEqual(container.x + container.width)
    expect(devA.y + devA.height).toBeLessThanOrEqual(container.y + container.height)

    // Idle link does not flow; active/evidence links with flowRate > 0 flow
    const idleLink = first.links.find((l) => l.link.id === "l-router-idle")!
    expect(idleLink.status).toBe("inactive")
    expect(idleLink.flowing).toBe(false)

    const liveLink = first.links.find((l) => l.link.id === "l-in-router")!
    expect(liveLink.status).toBe("evidence_backed")
    expect(liveLink.flowing).toBe(true)

    const feedbackLink = first.links.find((l) => l.link.id === "l-feedback")!
    expect(feedbackLink.d).toContain("M ")
  })

  it("supports keyboard traversal and builds an accessible flat list mirror", () => {
    const layout = computeDataflowGraphLayout(sampleSpec)
    let state: DataflowGraphState = { ...DATAFLOW_GRAPH_INITIAL_STATE, focusedId: "ingress" }
    state = dataflowGraphKey(layout, state, "ArrowRight")
    expect(state.focusedId).toBe("router")

    state = dataflowGraphKey(layout, state, "Enter")
    expect(state.selectedId).toBe("router")

    state = dataflowGraphKey(layout, state, "Escape")
    expect(state.selectedId).toBeNull()

    const list = dataflowGraphList(layout)
    expect(list.length).toBe(5)
    const devItem = list.find((item) => item.id === "dev-a")!
    expect(devItem.parentLabel).toBe("Plane 1")
    expect(devItem.level).toBe(2)
    expect(devItem.connections).toContain("Router Core")
  })

  it("renders DataflowGraph and DataflowGraphInspector to HTML cleanly", async () => {
    const TestMsg = UiSchema.TaggedEnum({ Noop: {} })
    const selected = sampleSpec.units[3]!
    const Harness = Html.component({
      name: "DataflowGraphTestHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: TestMsg,
      restore: false
    }).make({
      init: () => ({}),
      update: { Noop: ($) => $.model },
      view: (h) =>
        DataflowGraph(h, {
          label: "Sample network",
          spec: sampleSpec,
          state: { ...DATAFLOW_GRAPH_INITIAL_STATE, selectedId: "dev-a" },
          onState: () => TestMsg.Noop(),
          svgTestId: "sample-svg",
          inspector: DataflowGraphInspector(h, {
            key: "sample-inspect",
            card: {
              name: selected.label,
              ring: dataflowInspectorRing(selected),
              bullets: ["Slots 28/32"]
            },
            details: [{ label: "Unit ID", value: selected.id }],
            detailsOpen: false,
            onDetailsOpen: () => TestMsg.Noop()
          })
        })
    })
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Harness, {}))
    expect(html).toContain('data-testid="sample-svg"')
    expect(html).toContain('data-testid="custom-dev-a"')
    expect(html).toContain('data-status="evidence_backed"')
    expect(html).toContain('data-status="inactive"')
    expect(html).toContain("H100 US-01")
    expect(html).toContain("Slots 28/32")
  })
})
