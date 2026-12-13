/**
 * Darklit v2 Precision Vector SVG Topology & Throughput Sparkline (`openagents#14690`, `#14697`).
 *
 * Projects live `StatusSnapshot` telemetry into `@openagentsinc/ui` `DataflowGraph`
 * (`openagents.dataflow-graph.v1`):
 *   - Column 0: Ingress sources (`API`, `Web Chat`, `Desktop`, `Playground`, `Agents`, `Voice`)
 *   - Column 1: `Router` MIMO hub (`tok/s` + spillover status)
 *   - Column 2: 4 nested composite Compute Plane containers (`Plane 0..3`) enclosing live Device units
 *   - Evidence-bound conduits scaled strictly by live `tok/s` (zero animation when `tok/s === 0`)
 *
 * Also renders the live SVG Throughput Sparkline (`API` vs `Products` `tok/s`).
 */
import type { Html } from "effect/ui/html"
import {
  DATAFLOW_GRAPH_INITIAL_STATE,
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  DataflowGraph,
  type DataflowGraphSpec,
  type DataflowLink,
  type DataflowRing,
  type DataflowUnit
} from "@openagentsinc/ui"
import {
  formatCompactTps,
  type DevicePressureState,
  type PlaneProvisioningState,
  type StatusSnapshot,
  type StatusSurface
} from "@openagentsinc/shared/status.ts"

const deviceRingKind = (pressure: DevicePressureState): DataflowRing => {
  switch (pressure) {
    case "overwhelmed":
    case "degraded":
      return "alert"
    case "under_provisioned":
    case "warming":
      return "warn"
    case "balanced":
      return "ok"
    case "underutilized":
      return "info"
    case "offline":
      return "idle"
  }
}

const planeRingKind = (state: PlaneProvisioningState): DataflowRing => {
  switch (state) {
    case "overwhelmed":
      return "alert"
    case "under_provisioned":
    case "scaling_up":
      return "warn"
    case "balanced":
      return "ok"
    case "over_provisioned":
      return "info"
    case "offline":
      return "idle"
  }
}

export const projectStatusSnapshotToDataflowGraph = (
  snapshot: StatusSnapshot
): DataflowGraphSpec => {
  const units: Array<DataflowUnit> = []
  const links: Array<DataflowLink> = []

  // Column 0: API & product ingress units
  for (const surface of snapshot.surfaces) {
    const unitId = `surface:${surface.surface}`
    units.push({
      id: unitId,
      label: surface.label,
      subtitle: formatCompactTps(surface.totalTps),
      kind: "source",
      ring:
        surface.surface === "api"
          ? "info"
          : surface.totalTps > 0
            ? "ok"
            : "idle",
      column: 0,
      outputs: [{ id: "out", name: "Tokens", type: "tok/s" }],
      testId: `status-vector-surface-${surface.surface}`
    })
    links.push({
      id: `link-${surface.surface}-router`,
      from: { unitId, pinId: "out" },
      to: { unitId: "router-core", pinId: "in" },
      flowRate: surface.totalTps,
      evidenceRefs: surface.totalTps > 0 ? [`bucket:${surface.surface}`] : []
    })
  }

  // Column 1: Unified Router Core
  units.push({
    id: "router-core",
    label: "Router",
    subtitle: formatCompactTps(snapshot.totals.totalTps),
    kind: "process",
    ring: snapshot.wakeup.armed
      ? "warn"
      : snapshot.totals.totalTps > 0
        ? "working"
        : "idle",
    column: 1,
    inputs: [{ id: "in", name: "Ingress", type: "tok/s" }],
    outputs: snapshot.planes.map((plane) => ({
      id: `p${plane.plane}`,
      name: plane.name,
      type: "tok/s"
    })),
    datum: snapshot.wakeup.armed
      ? [{ label: "Overflow", value: `${snapshot.wakeup.tpuOverflowPct}%` }]
      : []
  })

  // Column 2: 4 nested composite Compute Plane units enclosing their online/offline Devices
  for (const plane of snapshot.planes) {
    const planeId = `plane:${plane.plane}`
    const pct = Math.round(plane.utilizationBps / 100)
    units.push({
      id: planeId,
      label: plane.name,
      kind: "composite",
      ring: planeRingKind(plane.provisioning),
      column: 2,
      inputs: [{ id: "in", name: "Route", type: "tok/s" }],
      outputs:
        plane.plane === 2 && snapshot.wakeup.armed
          ? [{ id: "spill", name: "Spillover", type: "signal" }]
          : [],
      datum: [{ label: `${plane.onlineDevices}/${plane.totalDevices}`, value: `${pct}%` }],
      testId: `status-vector-plane-${plane.plane}`
    })

    links.push({
      id: `link-router-plane-${plane.plane}`,
      from: { unitId: "router-core", pinId: `p${plane.plane}` },
      to: { unitId: planeId, pinId: "in" },
      status:
        plane.provisioning === "overwhelmed"
          ? "blocked"
          : plane.provisioning === "under_provisioned" || plane.provisioning === "scaling_up"
            ? "warn"
            : undefined,
      flowRate: plane.onlineDevices > 0 ? plane.totalTps : 0,
      evidenceRefs:
        plane.onlineDevices > 0 && plane.totalTps > 0
          ? [`plane:p${plane.plane}`]
          : [],
      blockerRefs:
        plane.provisioning === "overwhelmed"
          ? [`pressure:plane-${plane.plane}`]
          : []
    })

    const members = snapshot.devices.filter((d) => d.plane === plane.plane)
    for (const dev of members) {
      units.push({
        id: dev.nodeId,
        label: dev.label,
        subtitle: `${dev.activeSlots}/${dev.maxSlots} · ${formatCompactTps(dev.totalTps)}`,
        parent: planeId,
        kind: "sink",
        ring: deviceRingKind(dev.pressure),
        inputs: [{ id: "in", name: "Batch", type: "tok/s" }],
        stateLabel: dev.pressureReason,
        testId: `status-vector-node-${dev.nodeId}`
      })
    }
  }

  // Spillover arc Plane 2 -> Plane 3 when Schmitt wakeup is armed
  if (
    snapshot.wakeup.armed &&
    snapshot.planes.some((p) => p.plane === 2) &&
    snapshot.planes.some((p) => p.plane === 3)
  ) {
    links.push({
      id: "link-spillover-p2-p3",
      from: { unitId: "plane:2", pinId: "spill" },
      to: { unitId: "plane:3", pinId: "in" },
      status: "warn",
      feedback: true,
      flowRate: Math.max(1, snapshot.wakeup.tpuOverflowPct)
    })
  }

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: "openagents-status-network",
    title: "Network dataflow",
    units,
    links
  }
}

export interface StatusVectorGraphOptions<Msg> {
  readonly snapshot: StatusSnapshot
  readonly selectedNodeId: string | null
  readonly activeSurfaceFilter: StatusSurface | null
  readonly onSelectDevice: (nodeId: string) => Msg
  readonly onSelectSurface: (surface: StatusSurface | null) => Msg
}

export const renderStatusVectorGraph = <Msg>(
  h: Html.H<Msg>,
  options: StatusVectorGraphOptions<Msg>
) => {
  const { snapshot, selectedNodeId, activeSurfaceFilter } = options
  const spec = projectStatusSnapshotToDataflowGraph(snapshot)

  const highlightedUnitIds =
    activeSurfaceFilter !== null
      ? new Set<string>([
          `surface:${activeSurfaceFilter}`,
          "router-core",
          ...snapshot.planes.map((p) => `plane:${p.plane}`),
          ...snapshot.devices.map((d) => d.nodeId)
        ])
      : undefined

  const resolveClick = (unitId: string | null): Msg => {
    if (unitId === null) {
      return options.onSelectSurface(null)
    }
    if (unitId.startsWith("surface:")) {
      const surface = unitId.slice("surface:".length) as StatusSurface
      return options.onSelectSurface(activeSurfaceFilter === surface ? null : surface)
    }
    if (unitId.startsWith("plane:")) {
      const planeNum = Number(unitId.slice("plane:".length))
      const firstMember = snapshot.devices.find((d) => d.plane === planeNum)
      if (firstMember) {
        return options.onSelectDevice(firstMember.nodeId)
      }
      return options.onSelectSurface(null)
    }
    if (unitId === "router-core") {
      return options.onSelectSurface(null)
    }
    return options.onSelectDevice(unitId)
  }

  return DataflowGraph(h, {
    label: "Network topology",
    spec,
    state: {
      ...DATAFLOW_GRAPH_INITIAL_STATE,
      selectedId: selectedNodeId,
      focusedId: selectedNodeId
    },
    onState: (next) => resolveClick(next.selectedId),
    onSelectUnit: resolveClick,
    highlightedUnitIds,
    allowListToggle: false,
    svgTestId: "status-vector-svg",
    testId: "status-vector"
  })
}

export const renderThroughputSparkline = <Msg>(
  h: Html.H<Msg>,
  snapshot: StatusSnapshot
) => {
  const width = 560
  const height = 132
  const padX = 8
  const padTop = 12
  const padBottom = 18
  const plotW = width - padX * 2
  const plotH = height - padTop - padBottom

  const points = snapshot.series
  const maxVal = Math.max(1, ...points.map((p) => p.totalTps))

  const buildPolyline = (pick: (p: StatusSnapshot["series"][number]) => number): string =>
    points
      .map((pt, idx) => {
        const x = padX + (idx * plotW) / Math.max(1, points.length - 1)
        const y = padTop + plotH - (pick(pt) / maxVal) * plotH
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(" ")

  const totalLine = buildPolyline((p) => p.totalTps)
  const apiLine = buildPolyline((p) => p.apiTps)
  const areaPoints =
    points.length > 0
      ? `${padX},${padTop + plotH} ${totalLine} ${padX + plotW},${padTop + plotH}`
      : ""

  return h.svg
    .class("oa-status-spark-svg")
    .attrs({
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": `Throughput trend peaking at ${formatCompactTps(maxVal)}`,
      "data-testid": "status-throughput-sparkline"
    })
    .children(
      h.line.attrs({
        x1: String(padX),
        y1: String(padTop),
        x2: String(width - padX),
        y2: String(padTop),
        stroke: "var(--oa-hairline-subtle)",
        "stroke-width": "1"
      }),
      h.line.attrs({
        x1: String(padX),
        y1: String(padTop + plotH / 2),
        x2: String(width - padX),
        y2: String(padTop + plotH / 2),
        stroke: "var(--oa-hairline-subtle)",
        "stroke-width": "1"
      }),
      h.line.attrs({
        x1: String(padX),
        y1: String(padTop + plotH),
        x2: String(width - padX),
        y2: String(padTop + plotH),
        stroke: "var(--oa-hairline)",
        "stroke-width": "1"
      }),
      areaPoints.length > 0
        ? h.polygon.attrs({
            points: areaPoints,
            fill: "var(--oa-surface-2)",
            opacity: "0.55"
          })
        : null,
      points.length > 0
        ? h.polyline.attrs({
            points: totalLine,
            fill: "none",
            stroke: "var(--oa-ink-primary)",
            "stroke-width": "1.6"
          })
        : null,
      points.length > 0
        ? h.polyline.attrs({
            points: apiLine,
            fill: "none",
            stroke: "var(--oa-sem-info)",
            "stroke-width": "1.3",
            "stroke-dasharray": "4 3"
          })
        : null,
      h.svgText
        .class("oa-status-svg-meta")
        .attrs({ x: String(width - padX), y: String(padTop + 12), "text-anchor": "end" })
        .children(`Peak ${formatCompactTps(maxVal)}`)
    )
}
