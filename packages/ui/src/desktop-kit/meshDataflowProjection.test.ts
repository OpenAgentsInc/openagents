import { describe, expect, it } from "vitest"
import { computeDataflowGraphLayout, DATAFLOW_GRAPH_SCHEMA_VERSION } from "../DataflowGraphCore.ts"
import {
  projectMeshNetworkToDataflowGraph,
  projectSwarmPlanesToDataflowGraph
} from "./meshDataflowProjection.ts"

describe("meshDataflowProjection (#14698)", () => {
  it("projects authenticated Mesh topology into grouped composite DataflowGraph with truthful lighting", () => {
    const spec = projectMeshNetworkToDataflowGraph({
      rootId: "router",
      running: true,
      nodes: [
        { id: "router", label: "Router", ring: "current" },
        { id: "mac-1", label: "Mac Studio", ring: "ok", group: "local" },
        { id: "pylon-1", label: "Pylon East", ring: "idle", group: "swarm" }
      ],
      edges: [
        { from: "router", to: "mac-1" },
        { from: "router", to: "pylon-1" }
      ],
      nodeMeta: {
        router: { id: "router", name: "Router", bullets: ["2 online"], summary: "Hub", details: [] },
        "mac-1": { id: "mac-1", name: "Mac Studio", bullets: ["8/16 slots"], summary: "Local", details: [] },
        "pylon-1": { id: "pylon-1", name: "Pylon East", bullets: ["Offline"], summary: "Swarm", details: [] }
      }
    })

    expect(spec.schemaVersion).toBe(DATAFLOW_GRAPH_SCHEMA_VERSION)
    const layout = computeDataflowGraphLayout(spec)
    expect(layout.containers).toHaveLength(2)

    const macLink = layout.links.find((l) => l.link.id === "link-root-mac-1")!
    expect(macLink.status).toBe("evidence_backed")
    expect(macLink.flowing).toBe(true)

    // Idle peer stays inactive & non-flowing
    const pylonLink = layout.links.find((l) => l.link.id === "link-root-pylon-1")!
    expect(pylonLink.status).toBe("inactive")
    expect(pylonLink.flowing).toBe(false)
  })

  it("keeps Swarm Dataflow links inactive on baseline and lights them on live telemetry", () => {
    const planes = [
      { id: "hub", label: "OpenAgents", ring: "current" as const },
      { id: "plane-0", label: "Plane 0 Local", ring: "ok" as const },
      { id: "plane-1", label: "Plane 1 TEE", ring: "working" as const },
      { id: "plane-2", label: "Plane 2 TPU", ring: "ok" as const },
      { id: "plane-3", label: "Plane 3 Swarm", ring: "info" as const }
    ]

    const baseline = computeDataflowGraphLayout(
      projectSwarmPlanesToDataflowGraph({ planes, isLive: false })
    )
    expect(baseline.links.every((l) => l.status === "inactive" && !l.flowing)).toBe(true)

    const live = computeDataflowGraphLayout(
      projectSwarmPlanesToDataflowGraph({
        planes,
        isLive: true,
        onlineNodes: 14,
        seededModels: 6
      })
    )
    expect(live.links.some((l) => l.status === "evidence_backed" && l.flowing)).toBe(true)
    expect(live.links.some((l) => l.link.feedback === true)).toBe(true)
    expect(JSON.stringify(live).toLowerCase()).not.toMatch(/\b(sats?|bitcoin|lightning|wallet)\b/)
  })
})
