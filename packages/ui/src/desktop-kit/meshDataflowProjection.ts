/**
 * Pure projections mapping `/mesh` and `/swarm` topology state into
 * `@openagentsinc/ui` `DataflowGraphSpec` (`openagents.dataflow-graph.v1`, #14698).
 *
 * Strictly enforces:
 *  - Evidence-bound edge lighting ("no receipt / no live online telemetry => no light")
 *  - v1.0 USD-only copy (zero crypto/wallet branding)
 */
import {
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  type DataflowGraphSpec,
  type DataflowLink,
  type DataflowRing,
  type DataflowUnit
} from "../DataflowGraphCore.ts"
import type { SplineGraphEdge, SplineGraphNode } from "../SplineGraph.ts"
import type { MeshFleetDeviceItem, MeshNetworkNodeMeta } from "./meshWorkspaceTypes.ts"

export interface MeshNetworkDataflowInput {
  readonly nodes: ReadonlyArray<SplineGraphNode>
  readonly edges: ReadonlyArray<SplineGraphEdge>
  readonly rootId?: string | null | undefined
  readonly running?: boolean | undefined
  readonly nodeMeta: Readonly<Record<string, MeshNetworkNodeMeta>>
  readonly fleetDevices?: ReadonlyArray<MeshFleetDeviceItem> | undefined
}

const mapSplineRing = (ring: SplineGraphNode["ring"]): DataflowRing => ring ?? "idle"

export const projectMeshNetworkToDataflowGraph = (
  input: MeshNetworkDataflowInput
): DataflowGraphSpec => {
  const rootId = input.rootId ?? input.nodes[0]?.id ?? "mesh-router"
  const units: Array<DataflowUnit> = []
  const links: Array<DataflowLink> = []

  // Column 0: Client & API ingress
  units.push({
    id: "mesh-ingress",
    label: "Requests",
    subtitle: input.running ? "Routing" : "Idle",
    kind: "source",
    ring: input.running ? "ok" : "idle",
    column: 0,
    outputs: [{ id: "req", name: "Prompt", type: "request" }]
  })

  const rootNode = input.nodes.find((n) => n.id === rootId)
  const rootMeta = input.nodeMeta[rootId]
  const peerNodes = input.nodes.filter((n) => n.id !== rootId)

  // Column 1: Root / Model Mesh Router
  units.push({
    id: rootId,
    label: rootNode?.label ?? "Router",
    subtitle: rootMeta?.bullets[0] ?? "Mesh hub",
    kind: "process",
    ring: rootNode ? mapSplineRing(rootNode.ring) : input.running ? "working" : "idle",
    column: 1,
    inputs: [
      { id: "in", name: "Ingress", type: "request" },
      { id: "receipt", name: "Receipt", type: "receipt" }
    ],
    outputs:
      peerNodes.length > 0
        ? peerNodes.map((peer) => ({
            id: `to-${peer.id}`,
            name: peer.label,
            type: "tok/s"
          }))
        : [{ id: "out", name: "Route", type: "tok/s" }]
  })

  links.push({
    id: "link-ingress-root",
    from: { unitId: "mesh-ingress", pinId: "req" },
    to: { unitId: rootId, pinId: "in" },
    flowRate: input.running ? 1 : 0,
    evidenceRefs: input.running ? [`mesh:root-${rootId}`] : []
  })

  // Column 2: Group peer nodes by `group` (composite containers when multiple groups exist)
  const grouped = new Map<string, Array<SplineGraphNode>>()
  for (const peer of peerNodes) {
    const key = peer.group ?? "nodes"
    const bucket = grouped.get(key) ?? []
    bucket.push(peer)
    grouped.set(key, bucket)
  }

  const useContainers = grouped.size > 1
  for (const [groupKey, members] of grouped.entries()) {
    const containerId = `group:${groupKey}`
    if (useContainers) {
      const onlineCount = members.filter((m) => m.ring === "ok" || m.ring === "working").length
      units.push({
        id: containerId,
        label: groupKey.charAt(0).toUpperCase() + groupKey.slice(1),
        kind: "composite",
        ring: onlineCount > 0 ? "ok" : "idle",
        column: 2,
        datum: [{ label: "Up", value: `${onlineCount}/${members.length}` }]
      })
    }

    for (const peer of members) {
      const meta = input.nodeMeta[peer.id]
      const isOnline = peer.ring === "ok" || peer.ring === "working"
      const isBlocked = peer.ring === "alert"
      const isWarn = peer.ring === "warn"

      units.push({
        id: peer.id,
        label: peer.label,
        subtitle: meta?.bullets[0],
        parent: useContainers ? containerId : undefined,
        kind: "sink",
        ring: mapSplineRing(peer.ring),
        column: useContainers ? undefined : 2,
        inputs: [{ id: "in", name: "Work", type: "tok/s" }],
        outputs: [{ id: "receipt", name: "Receipt", type: "receipt" }],
        stateLabel: peer.stateLabel
      })

      links.push({
        id: `link-root-${peer.id}`,
        from: { unitId: rootId, pinId: `to-${peer.id}` },
        to: { unitId: peer.id, pinId: "in" },
        status: isBlocked ? "blocked" : isWarn ? "warn" : undefined,
        flowRate: isOnline && input.running ? 1 : 0,
        evidenceRefs: isOnline ? [`mesh:node-${peer.id}`] : [],
        blockerRefs: isBlocked ? [`mesh:alert-${peer.id}`] : []
      })
    }
  }

  // Optional non-root edges from topology
  for (const edge of input.edges) {
    if (edge.from === rootId || edge.to === rootId) continue
    const fromNode = input.nodes.find((n) => n.id === edge.from)
    const toNode = input.nodes.find((n) => n.id === edge.to)
    if (!fromNode || !toNode) continue
    const live = (fromNode.ring === "ok" || fromNode.ring === "working") && (toNode.ring === "ok" || toNode.ring === "working")
    links.push({
      id: `link-edge-${edge.from}-${edge.to}`,
      from: { unitId: edge.from, pinId: "receipt" },
      to: { unitId: edge.to, pinId: "in" },
      feedback: true,
      flowRate: live && input.running ? 1 : 0,
      evidenceRefs: live ? [`mesh:edge-${edge.from}-${edge.to}`] : []
    })
  }

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: "openagents-mesh-dataflow",
    title: "Mesh dataflow",
    units,
    links
  }
}

export interface SwarmPlaneEntry {
  readonly id: string
  readonly label: string
  readonly ring: DataflowRing
  readonly summary?: string | undefined
}

export interface SwarmPlanesDataflowInput {
  readonly planes: ReadonlyArray<SwarmPlaneEntry>
  readonly isLive: boolean
  readonly onlineNodes?: number | undefined
  readonly seededModels?: number | undefined
}

export const projectSwarmPlanesToDataflowGraph = (
  input: SwarmPlanesDataflowInput
): DataflowGraphSpec => {
  const hub = input.planes.find((p) => p.id === "hub")
  const computePlanes = input.planes.filter((p) => p.id !== "hub")
  const units: Array<DataflowUnit> = []
  const links: Array<DataflowLink> = []

  // Column 0: Ingress & BEP 52 Weights sources
  units.push({
    id: "swarm-ingress",
    label: "Ingress",
    subtitle: "API · Chat",
    kind: "source",
    ring: input.isLive ? "ok" : "idle",
    column: 0,
    outputs: [{ id: "req", name: "Prompt", type: "tok/s" }]
  })

  units.push({
    id: "swarm-weights",
    label: "BEP 52",
    subtitle: input.seededModels !== undefined ? `${input.seededModels} models` : "Merkle",
    kind: "source",
    ring: input.isLive ? "info" : "idle",
    column: 0,
    outputs: [{ id: "pieces", name: "Weights", type: "btmh" }]
  })

  // Column 1: OpenAgents Router / MoA Arbiter
  units.push({
    id: hub?.id ?? "hub",
    label: hub?.label ?? "Router",
    subtitle: input.onlineNodes !== undefined ? `${input.onlineNodes} online` : "4 planes",
    kind: "process",
    ring: hub?.ring ?? "current",
    column: 1,
    inputs: [
      { id: "in", name: "Prompt", type: "tok/s" },
      { id: "receipt", name: "Receipt", type: "receipt" }
    ],
    outputs: computePlanes.map((p) => ({
      id: `out-${p.id}`,
      name: p.label,
      type: "tok/s"
    }))
  })

  links.push({
    id: "link-swarm-ingress-hub",
    from: { unitId: "swarm-ingress", pinId: "req" },
    to: { unitId: hub?.id ?? "hub", pinId: "in" },
    flowRate: input.isLive ? Math.max(1, input.onlineNodes ?? 1) : 0,
    evidenceRefs: input.isLive ? ["telemetry:mesh-overview"] : []
  })

  // Column 2: 4 Compute Planes
  for (const plane of computePlanes) {
    const isPlane3 = plane.id === "plane-3"
    units.push({
      id: plane.id,
      label: plane.label,
      kind: "sink",
      ring: plane.ring,
      column: 2,
      inputs: isPlane3
        ? [
            { id: "in", name: "Route", type: "tok/s" },
            { id: "weights", name: "Weights", type: "btmh" }
          ]
        : [{ id: "in", name: "Route", type: "tok/s" }],
      outputs: [{ id: "receipt", name: "Receipt", type: "receipt" }]
    })

    links.push({
      id: `link-hub-${plane.id}`,
      from: { unitId: hub?.id ?? "hub", pinId: `out-${plane.id}` },
      to: { unitId: plane.id, pinId: "in" },
      flowRate: input.isLive ? Math.max(1, input.onlineNodes ?? 1) : 0,
      evidenceRefs: input.isLive ? [`telemetry:${plane.id}`] : []
    })

    if (isPlane3) {
      links.push({
        id: "link-weights-plane-3",
        from: { unitId: "swarm-weights", pinId: "pieces" },
        to: { unitId: plane.id, pinId: "weights" },
        flowRate: input.isLive && (input.seededModels ?? 0) > 0 ? input.seededModels : 0,
        evidenceRefs: input.isLive ? ["telemetry:pirateface-bep52"] : []
      })
      links.push({
        id: "link-receipt-plane-3-hub",
        from: { unitId: plane.id, pinId: "receipt" },
        to: { unitId: hub?.id ?? "hub", pinId: "receipt" },
        feedback: true,
        flowRate: input.isLive ? 1 : 0,
        evidenceRefs: input.isLive ? ["receipt:swarm-settlement"] : []
      })
    }
  }

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: "openagents-swarm-dataflow",
    title: "Swarm dataflow",
    units,
    links
  }
}
