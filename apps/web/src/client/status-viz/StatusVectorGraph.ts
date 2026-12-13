/**
 * Darklit v2 Precision Vector SVG Topology & Throughput Sparkline (`openagents#14690`).
 *
 * Renders:
 *   1. Interactive 3-tier SVG flow topology (Ingress Surfaces -> Router Core -> 4 Compute Planes
 *      -> Online/Offline Devices) with cubic Bezier conduits, pressure rings, focus dimming, and
 *      click-to-inspect.
 *   2. Live SVG Throughput Sparkline (`API` vs `Products` `tok/s` over the selected window).
 *
 * Tokens-only styling (zero hardcoded colors; uses CSS custom properties from Darklit v2).
 */
import type { Html } from "effect/ui/html"
import {
  formatCompactTps,
  type DevicePressureState,
  type PlaneProvisioningState,
  type StatusDeviceNode,
  type StatusSnapshot,
  type StatusSurface
} from "@openagentsinc/shared/status.ts"

const pressureStrokeVar = (pressure: DevicePressureState): string => {
  switch (pressure) {
    case "overwhelmed":
    case "degraded":
      return "var(--oa-sem-alert)"
    case "under_provisioned":
    case "warming":
      return "var(--oa-sem-warn)"
    case "balanced":
      return "var(--oa-sem-ok)"
    case "underutilized":
      return "var(--oa-sem-info)"
    case "offline":
      return "var(--oa-ink-faint)"
  }
}

const planeStrokeVar = (state: PlaneProvisioningState): string => {
  switch (state) {
    case "overwhelmed":
      return "var(--oa-sem-alert)"
    case "under_provisioned":
    case "scaling_up":
      return "var(--oa-sem-warn)"
    case "balanced":
      return "var(--oa-sem-ok)"
    case "over_provisioned":
      return "var(--oa-sem-info)"
    case "offline":
      return "var(--oa-ink-faint)"
  }
}

const bezierPath = (x1: number, y1: number, x2: number, y2: number): string => {
  const mx = (x1 + x2) / 2
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${mx.toFixed(1)} ${y1.toFixed(1)}, ${mx.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
}

const tpsToStrokeWidth = (tps: number): number => {
  if (tps <= 0) return 1
  return Math.min(3.2, 1.1 + Math.log10(tps + 1) * 0.45)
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
  const width = 1040
  const height = 460
  const ingressX = 118
  const routerX = 360
  const routerY = height / 2
  const planeX = 555
  const deviceXBase = 710

  const surfaceCount = Math.max(1, snapshot.surfaces.length)
  const surfacePos = new Map<StatusSurface, { readonly x: number; readonly y: number }>()
  snapshot.surfaces.forEach((s, idx) => {
    const y = 66 + (idx * (height - 132)) / Math.max(1, surfaceCount - 1)
    surfacePos.set(s.surface, { x: ingressX, y })
  })

  const planePos = new Map<number, { readonly x: number; readonly y: number }>()
  snapshot.planes.forEach((p, idx) => {
    const y = 78 + (idx * (height - 156)) / Math.max(1, snapshot.planes.length - 1)
    planePos.set(p.plane, { x: planeX, y })
  })

  const devicePositions: Array<{
    readonly device: StatusDeviceNode
    readonly x: number
    readonly y: number
  }> = []

  for (const plane of snapshot.planes) {
    const hub = planePos.get(plane.plane) ?? { x: planeX, y: routerY }
    const members = snapshot.devices.filter((d) => d.plane === plane.plane)
    const count = members.length
    members.forEach((dev, idx) => {
      const spreadY = count <= 1 ? 0 : (idx - (count - 1) / 2) * Math.min(28, 86 / Math.max(1, count - 1))
      const colOffset = (idx % 2) * 34
      devicePositions.push({
        device: dev,
        x: deviceXBase + colOffset,
        y: Math.max(30, Math.min(height - 30, hub.y + spreadY))
      })
    })
  }

  const hasFocus = selectedNodeId !== null || activeSurfaceFilter !== null

  return h.svg
    .class("oa-status-vector-svg")
    .attrs({
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": "Network topology showing API and product flow into compute planes and devices",
      "data-testid": "status-vector-svg"
    })
    .children(
      // Ingress -> Router conduits
      ...snapshot.surfaces.map((surface) => {
        const pos = surfacePos.get(surface.surface)!
        const highlighted = activeSurfaceFilter === null || activeSurfaceFilter === surface.surface
        const isFlowing = surface.totalTps > 0
        return h.path.attrs({
          d: bezierPath(pos.x + 14, pos.y, routerX - 24, routerY),
          fill: "none",
          stroke:
            surface.surface === "api"
              ? "var(--oa-sem-info)"
              : isFlowing
                ? "var(--oa-ink-primary)"
                : "var(--oa-hairline)",
          "stroke-width": String(tpsToStrokeWidth(surface.totalTps)),
          "stroke-dasharray": isFlowing ? "6 6" : "none",
          class: isFlowing ? "oa-status-svg-flow" : undefined,
          opacity: highlighted ? (isFlowing ? "0.78" : "0.3") : "0.12"
        })
      }),

      // Router -> Plane conduits
      ...snapshot.planes.map((plane) => {
        const hub = planePos.get(plane.plane)!
        const active = plane.onlineDevices > 0
        const dimmed = selectedNodeId !== null && !snapshot.devices.some((d) => d.nodeId === selectedNodeId && d.plane === plane.plane)
        return h.path.attrs({
          d: bezierPath(routerX + 24, routerY, hub.x - 16, hub.y),
          fill: "none",
          stroke: planeStrokeVar(plane.provisioning),
          "stroke-width": String(tpsToStrokeWidth(plane.totalTps)),
          "stroke-dasharray": active && plane.totalTps > 0 ? "7 6" : "none",
          class: active && plane.totalTps > 0 ? "oa-status-svg-flow" : undefined,
          opacity: dimmed ? "0.14" : active ? "0.8" : "0.25"
        })
      }),

      // Spillover arc Plane 2 -> Plane 3 when wakeup armed (curves cleanly left of labels)
      snapshot.wakeup.armed
        ? (() => {
            const p2 = planePos.get(2)!
            const p3 = planePos.get(3)!
            return h.path.attrs({
              d: `M ${p2.x - 16} ${p2.y + 6} C ${p2.x - 74} ${p2.y + 24}, ${p3.x - 74} ${p3.y - 24}, ${p3.x - 16} ${p3.y - 6}`,
              fill: "none",
              stroke: "var(--oa-sem-warn)",
              "stroke-width": "1.5",
              "stroke-dasharray": "4 4",
              class: "oa-status-svg-flow"
            })
          })()
        : null,

      // Plane -> Device conduits
      ...devicePositions.map(({ device, x, y }) => {
        const hub = planePos.get(device.plane)!
        const isSelected = selectedNodeId === device.nodeId
        const dimmed = selectedNodeId !== null && !isSelected
        return h.path.attrs({
          d: bezierPath(hub.x + 16, hub.y, x - 12, y),
          fill: "none",
          stroke: pressureStrokeVar(device.pressure),
          "stroke-width": isSelected ? "2.4" : String(Math.max(1, tpsToStrokeWidth(device.totalTps) * 0.72)),
          opacity: dimmed ? "0.12" : device.online ? "0.7" : "0.2"
        })
      }),

      // Ingress Surface Nodes
      ...snapshot.surfaces.map((surface) => {
        const pos = surfacePos.get(surface.surface)!
        const isActive = activeSurfaceFilter === surface.surface
        const dimmed = activeSurfaceFilter !== null && !isActive
        return h.g
          .class("oa-status-svg-node")
          .attrs({
            role: "button",
            tabindex: "0",
            "aria-label": `${surface.label} ${formatCompactTps(surface.totalTps)}`,
            opacity: dimmed ? "0.25" : "1"
          })
          .on("click", () => options.onSelectSurface(isActive ? null : surface.surface))
          .children(
            h.circle.attrs({
              cx: String(pos.x),
              cy: String(pos.y),
              r: "8",
              fill: "var(--oa-void)",
              stroke:
                surface.surface === "api"
                  ? "var(--oa-sem-info)"
                  : surface.totalTps > 0
                    ? "var(--oa-ink-primary)"
                    : "var(--oa-ink-faint)",
              "stroke-width": isActive ? "2.4" : "1.5"
            }),
            h.svgText
              .class("oa-status-svg-label")
              .attrs({ x: String(pos.x - 16), y: String(pos.y - 2), "text-anchor": "end" })
              .children(surface.label),
            h.svgText
              .class("oa-status-svg-meta")
              .attrs({ x: String(pos.x - 16), y: String(pos.y + 13), "text-anchor": "end" })
              .children(formatCompactTps(surface.totalTps))
          )
      }),

      // Router Core Hub
      h.g.children(
        snapshot.wakeup.armed
          ? h.circle.attrs({
              cx: String(routerX),
              cy: String(routerY),
              r: "30",
              fill: "none",
              stroke: "var(--oa-sem-warn)",
              "stroke-width": "1",
              "stroke-dasharray": "4 4",
              opacity: "0.7"
            })
          : null,
        h.circle.attrs({
          cx: String(routerX),
          cy: String(routerY),
          r: "22",
          fill: "var(--oa-void)",
          stroke: "var(--oa-ink-primary)",
          "stroke-width": "1.8"
        }),
        h.svgText
          .class("oa-status-svg-label")
          .attrs({ x: String(routerX), y: String(routerY + 38), "text-anchor": "middle" })
          .children("Router"),
        h.svgText
          .class("oa-status-svg-meta")
          .attrs({ x: String(routerX), y: String(routerY + 53), "text-anchor": "middle" })
          .children(formatCompactTps(snapshot.totals.totalTps))
      ),

      // 4 Compute Plane Hubs
      ...snapshot.planes.map((plane) => {
        const hub = planePos.get(plane.plane)!
        const stroke = planeStrokeVar(plane.provisioning)
        const pct = Math.round(plane.utilizationBps / 100)
        return h.g.children(
          h.circle.attrs({
            cx: String(hub.x),
            cy: String(hub.y),
            r: "14",
            fill: "var(--oa-void)",
            stroke,
            "stroke-width": "1.8"
          }),
          h.svgText
            .class("oa-status-svg-label")
            .attrs({ x: String(hub.x), y: String(hub.y - 22), "text-anchor": "middle" })
            .children(plane.name),
          h.svgText
            .class("oa-status-svg-meta")
            .attrs({ x: String(hub.x), y: String(hub.y + 30), "text-anchor": "middle" })
            .children(`${plane.onlineDevices}/${plane.totalDevices} · ${pct}%`)
        )
      }),

      // Device Ring Nodes (clickable -> opens InspectorCard)
      ...devicePositions.map(({ device, x, y }) => {
        const isSelected = selectedNodeId === device.nodeId
        const dimmed = hasFocus && selectedNodeId !== null && !isSelected
        const stroke = pressureStrokeVar(device.pressure)
        const r = 9
        const circumference = 2 * Math.PI * r
        const dashFill = Math.max(2, (device.utilizationBps / 10_000) * circumference)
        return h.g
          .class("oa-status-svg-node")
          .attrs({
            role: "button",
            tabindex: "0",
            "data-testid": `status-vector-node-${device.nodeId}`,
            "aria-label": `${device.label} ${device.pressureReason}`,
            opacity: dimmed ? "0.18" : "1"
          })
          .on("click", () => options.onSelectDevice(device.nodeId))
          .children(
            h.circle.attrs({
              cx: String(x),
              cy: String(y),
              r: String(r),
              fill: "var(--oa-void)",
              stroke: "var(--oa-hairline-strong)",
              "stroke-width": "1.5"
            }),
            h.circle.attrs({
              cx: String(x),
              cy: String(y),
              r: String(r),
              fill: "none",
              stroke,
              "stroke-width": isSelected ? "2.6" : "2",
              "stroke-dasharray": `${dashFill.toFixed(1)} ${circumference.toFixed(1)}`,
              transform: `rotate(-90 ${x} ${y})`
            }),
            device.ownedByViewer
              ? h.circle.attrs({
                  cx: String(x),
                  cy: String(y),
                  r: "2.6",
                  fill: "var(--oa-ink-primary)"
                })
              : null,
            h.svgText
              .class("oa-status-svg-device-label")
              .attrs({ x: String(x + 15), y: String(y + 4) })
              .children(device.label)
          )
      })
    )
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
  const maxVal = Math.max(
    1,
    ...points.map((p) => p.totalTps)
  )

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
      // Hairline reference rules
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
