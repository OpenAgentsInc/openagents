import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { Icon, type IconName } from "./Icon.ts"
import { Input } from "./Input.ts"

export const TopologyNodeStatus = Schema.Literals(["in_use", "standby", "offline"])
export type TopologyNodeStatus = typeof TopologyNodeStatus.Type

export const TopologyTargetNode = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["cloud", "desktop"]),
  label: Schema.String,
  subtitle: Schema.String,
  status: TopologyNodeStatus,
  routeLabel: Schema.String,
  hostname: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  arch: Schema.optional(Schema.String),
  environmentCount: Schema.optional(Schema.Number),
  repoCount: Schema.optional(Schema.Number),
  activeEnvName: Schema.optional(Schema.String),
  capabilities: Schema.Array(Schema.String),
  workspaceRoots: Schema.Array(Schema.String)
})
export type TopologyTargetNode = typeof TopologyTargetNode.Type

export const EnvironmentsTopologyMapProps = Schema.Struct({
  clientLabel: Schema.String,
  clientKind: Schema.Literals(["browser", "desktop"]),
  targets: Schema.Array(TopologyTargetNode),
  filterQuery: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type EnvironmentsTopologyMapProps = typeof EnvironmentsTopologyMapProps.Type

export const EnvironmentsTopologyMapEvents = UiSchema.TaggedEnum({
  SelectedTarget: { id: Schema.String, kind: Schema.Literals(["cloud", "desktop"]) },
  ChangedFilter: { query: Schema.String }
})
export type EnvironmentsTopologyMapEvents = typeof EnvironmentsTopologyMapEvents.Type

const EnvironmentsTopologyMapModel = Schema.Struct({
  query: Schema.String,
  zoomPct: Schema.Number,
  selectedId: Schema.NullOr(Schema.String)
})

const EnvironmentsTopologyMapMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  ClearedQuery: {},
  ClickedZoomIn: {},
  ClickedZoomOut: {},
  ClickedZoomReset: {},
  ClickedNode: { id: Schema.String },
  ClearedSelection: {}
})

const MIN_ZOOM_PCT = 70
const MAX_ZOOM_PCT = 140
const ZOOM_STEP_PCT = 10

const CANVAS_WIDTH = 720
const NODE_HEIGHT = 76
const NODE_GAP_Y = 18
const PAD_Y = 24
const CLIENT_X = 24
const CLIENT_W = 204
const TARGET_X = 416
const TARGET_W = 280

export interface TopologyNodeBox {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface TopologyEdgePath {
  readonly id: string
  readonly targetId: string
  readonly status: TopologyNodeStatus
  readonly routeLabel: string
  readonly d: string
  readonly startX: number
  readonly startY: number
  readonly endX: number
  readonly endY: number
  readonly midX: number
  readonly midY: number
}

export interface TopologyLayout {
  readonly width: number
  readonly height: number
  readonly client: TopologyNodeBox
  readonly targets: ReadonlyArray<{ readonly target: TopologyTargetNode; readonly box: TopologyNodeBox }>
  readonly edges: ReadonlyArray<TopologyEdgePath>
}

export const filterTopologyTargets = (
  targets: ReadonlyArray<TopologyTargetNode>,
  rawQuery: string
): ReadonlyArray<TopologyTargetNode> => {
  const q = rawQuery.trim().toLowerCase()
  if (q.length === 0) return targets
  return targets.filter((t) => {
    const haystack = [
      t.label,
      t.subtitle,
      t.routeLabel,
      t.hostname ?? "",
      t.platform ?? "",
      t.arch ?? "",
      t.activeEnvName ?? "",
      t.status === "in_use" ? "in use online" : t.status,
      ...t.capabilities,
      ...t.workspaceRoots
    ]
      .join(" ")
      .toLowerCase()
    return haystack.includes(q)
  })
}

export const computeTopologyLayout = (
  targets: ReadonlyArray<TopologyTargetNode>
): TopologyLayout => {
  const count = Math.max(1, targets.length)
  const contentHeight = count * NODE_HEIGHT + Math.max(0, count - 1) * NODE_GAP_Y
  const height = Math.max(204, contentHeight + PAD_Y * 2)
  const clientY = Math.round((height - NODE_HEIGHT) / 2)
  const client: TopologyNodeBox = {
    id: "client",
    x: CLIENT_X,
    y: clientY,
    width: CLIENT_W,
    height: NODE_HEIGHT
  }
  const startY = Math.round((height - contentHeight) / 2)
  const placedTargets = targets.map((target, index) => ({
    target,
    box: {
      id: target.id,
      x: TARGET_X,
      y: startY + index * (NODE_HEIGHT + NODE_GAP_Y),
      width: TARGET_W,
      height: NODE_HEIGHT
    }
  }))

  const edgeStartX = client.x + client.width
  const edgeStartY = client.y + Math.round(client.height / 2)
  const edges: Array<TopologyEdgePath> = placedTargets.map(({ target, box }) => {
    const endX = box.x
    const endY = box.y + Math.round(box.height / 2)
    const dx = Math.max(48, Math.round((endX - edgeStartX) * 0.48))
    const d = `M ${edgeStartX} ${edgeStartY} C ${edgeStartX + dx} ${edgeStartY}, ${endX - dx} ${endY}, ${endX} ${endY}`
    return {
      id: `edge-${target.id}`,
      targetId: target.id,
      status: target.status,
      routeLabel: target.routeLabel,
      d,
      startX: edgeStartX,
      startY: edgeStartY,
      endX,
      endY,
      midX: Math.round((edgeStartX + endX) / 2),
      midY: Math.round((edgeStartY + endY) / 2)
    }
  })

  return {
    width: CANVAS_WIDTH,
    height,
    client,
    targets: placedTargets,
    edges
  }
}

const statusLabel = (status: TopologyNodeStatus): string => {
  switch (status) {
    case "in_use":
      return "In use"
    case "standby":
      return "Standby"
    case "offline":
      return "Offline"
  }
}

const statusBadgeColor = (
  status: TopologyNodeStatus
): "success" | "secondary" => (status === "in_use" ? "success" : "secondary")

const edgeStrokeStyle = (
  status: TopologyNodeStatus,
  emphasized: boolean,
  dimmed: boolean
): {
  readonly stroke: string
  readonly strokeWidth: string
  readonly strokeDasharray: string | undefined
  readonly opacity: string
} => {
  if (status === "in_use") {
    return {
      stroke: "var(--color-text-primary)",
      strokeWidth: emphasized ? "2.4" : "1.85",
      strokeDasharray: undefined,
      opacity: dimmed ? "0.35" : "0.92"
    }
  }
  if (status === "standby") {
    return {
      stroke: "var(--color-text-tertiary)",
      strokeWidth: emphasized ? "2" : "1.35",
      strokeDasharray: undefined,
      opacity: dimmed ? "0.25" : "0.62"
    }
  }
  return {
    stroke: "var(--color-text-tertiary)",
    strokeWidth: emphasized ? "1.8" : "1.25",
    strokeDasharray: "5 4",
    opacity: dimmed ? "0.2" : "0.48"
  }
}

const targetIcon = (kind: TopologyTargetNode["kind"]): IconName =>
  kind === "cloud" ? "cloud" : "laptop"

/**
 * Monochrome interactive Environments Topology Map.
 * Visualizes live connections from this browser/desktop client to
 * OpenAgents Cloud Run and paired desktop workstations.
 */
export const EnvironmentsTopologyMap = Html.component({
  name: "EnvironmentsTopologyMap",
  props: EnvironmentsTopologyMapProps,
  model: EnvironmentsTopologyMapModel,
  message: EnvironmentsTopologyMapMessage,
  events: EnvironmentsTopologyMapEvents
}).make({
  init: ($) => ({
    query: $.props.filterQuery ?? "",
    zoomPct: 100,
    selectedId: null
  }),
  update: {
    UpdatedQuery: ($, { value }) =>
      $.evolve({ query: value }).emit(
        EnvironmentsTopologyMapEvents.ChangedFilter({ query: value })
      ),

    ClearedQuery: ($) =>
      $.evolve({ query: "" }).emit(
        EnvironmentsTopologyMapEvents.ChangedFilter({ query: "" })
      ),

    ClickedZoomIn: ($) =>
      $.evolve({ zoomPct: Math.min(MAX_ZOOM_PCT, $.model.zoomPct + ZOOM_STEP_PCT) }),

    ClickedZoomOut: ($) =>
      $.evolve({ zoomPct: Math.max(MIN_ZOOM_PCT, $.model.zoomPct - ZOOM_STEP_PCT) }),

    ClickedZoomReset: ($) => $.evolve({ zoomPct: 100 }),

    ClickedNode: ($, { id }) => {
      const next = $.model.selectedId === id ? null : id
      const target =
        next !== null ? $.props.targets.find((t) => t.id === next) : undefined
      const step = $.evolve({ selectedId: next })
      return target
        ? step.emit(
            EnvironmentsTopologyMapEvents.SelectedTarget({
              id: target.id,
              kind: target.kind
            })
          )
        : step
    },

    ClearedSelection: ($) => $.evolve({ selectedId: null })
  },
  view: (h, model) => {
    const props = h.props
    const effectiveQuery =
      props.filterQuery !== undefined ? props.filterQuery : model.query
    const visibleTargets = filterTopologyTargets(props.targets, effectiveQuery)
    const layout = computeTopologyLayout(visibleTargets)
    const scale = model.zoomPct / 100
    const scaledWidth = Math.round(layout.width * scale)
    const scaledHeight = Math.round(layout.height * scale)

    const inUseCount = props.targets.filter((t) => t.status === "in_use").length
    const standbyCount = props.targets.filter((t) => t.status === "standby").length
    const offlineCount = props.targets.filter((t) => t.status === "offline").length

    const selectedTarget =
      model.selectedId !== null && model.selectedId !== "client"
        ? (props.targets.find((t) => t.id === model.selectedId) ?? null)
        : null
    const clientSelected = model.selectedId === "client"

    return h.section
      .attrs({
        "data-testid": props.testId ?? "environments-topology-map",
        "data-zoom-pct": String(model.zoomPct),
        "aria-label": "Environments topology map"
      })
      .class("flex flex-col gap-3 rounded-xl border border-default bg-surface p-3.5")
      .children(
        // Top Toolbar: Filter Input + Zoom Controls
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("min-w-0 flex-1 sm:max-w-xs").children(
            Input(h, {
              value: effectiveQuery,
              size: "xs",
              variant: "outline",
              placeholder: "Find a machine or environment...",
              ariaLabel: "Find a machine or environment",
              testId: "topology-search-input",
              clearable: true,
              startAdornment: Icon(h, { name: "search", size: 12 }),
              onInput: (value) => EnvironmentsTopologyMapMessage.UpdatedQuery({ value }),
              onClear: EnvironmentsTopologyMapMessage.ClearedQuery()
            })
          ),
          h.div
            .attrs({ "data-testid": "topology-zoom-controls" })
            .class("flex items-center gap-1")
            .children(
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                uniform: true,
                disabled: model.zoomPct <= MIN_ZOOM_PCT,
                attrs: {
                  "aria-label": "Zoom out topology map",
                  "data-testid": "topology-zoom-out-btn"
                },
                onClick: EnvironmentsTopologyMapMessage.ClickedZoomOut(),
                children: Icon(h, { name: "minus", size: 12 })
              }),
              h.span
                .attrs({ "data-testid": "topology-zoom-value" })
                .class(
                  "min-w-11 text-center font-mono text-[11px] font-medium text-secondary tabular-nums"
                )
                .children(`${model.zoomPct}%`),
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                uniform: true,
                disabled: model.zoomPct >= MAX_ZOOM_PCT,
                attrs: {
                  "aria-label": "Zoom in topology map",
                  "data-testid": "topology-zoom-in-btn"
                },
                onClick: EnvironmentsTopologyMapMessage.ClickedZoomIn(),
                children: Icon(h, { name: "plus", size: 12 })
              }),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: model.zoomPct === 100,
                attrs: {
                  "aria-label": "Reset topology zoom",
                  "data-testid": "topology-zoom-reset-btn"
                },
                onClick: EnvironmentsTopologyMapMessage.ClickedZoomReset(),
                children: "Reset"
              })
            )
        ),

        // Interactive Monochrome SVG + HTML Topology Canvas
        h.div
          .attrs({ "data-testid": "topology-canvas" })
          .class(
            "relative overflow-x-auto rounded-lg border border-subtle bg-surface-secondary"
          )
          .style({
            backgroundImage:
              "radial-gradient(circle, var(--color-border-subtle) 1px, transparent 1px)",
            backgroundSize: "16px 16px"
          })
          .children(
            visibleTargets.length === 0
              ? h.div
                  .attrs({ "data-testid": "topology-empty-filter" })
                  .class(
                    "flex min-h-44 flex-col items-center justify-center gap-2 px-4 py-8 text-center"
                  )
                  .children(
                    Icon(h, { name: "search", size: 16, className: "text-tertiary" }),
                    h.p.class("text-xs text-secondary").children(
                      `No machines or environments match "${effectiveQuery.trim()}".`
                    ),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      onClick: EnvironmentsTopologyMapMessage.ClearedQuery(),
                      children: "Clear filter"
                    })
                  )
              : h.div
                  .class("relative mx-auto")
                  .style({
                    width: `${scaledWidth}px`,
                    height: `${scaledHeight}px`
                  })
                  .children(
                    h.div
                      .class("relative")
                      .style({
                        width: `${layout.width}px`,
                        height: `${layout.height}px`,
                        transform: `scale(${scale})`,
                        transformOrigin: "top left"
                      })
                      .children(
                        // SVG Edges Layer
                        h.svg
                          .attrs({
                            viewBox: `0 0 ${layout.width} ${layout.height}`,
                            width: String(layout.width),
                            height: String(layout.height),
                            "aria-hidden": "true",
                            "data-testid": "topology-edges-svg"
                          })
                          .class("pointer-events-none absolute inset-0")
                          .children(
                            ...layout.edges.map((edge) => {
                              const emphasized =
                                model.selectedId === edge.targetId || clientSelected
                              const dimmed =
                                model.selectedId !== null &&
                                !clientSelected &&
                                model.selectedId !== edge.targetId
                              const strokeStyle = edgeStrokeStyle(
                                edge.status,
                                emphasized,
                                dimmed
                              )
                              return h.g
                                .key(edge.id)
                                .attrs({
                                  "data-edge-target": edge.targetId,
                                  "data-edge-status": edge.status
                                })
                                .children(
                                  h.path.attrs({
                                    d: edge.d,
                                    fill: "none",
                                    stroke: strokeStyle.stroke,
                                    "stroke-width": strokeStyle.strokeWidth,
                                    "stroke-dasharray": strokeStyle.strokeDasharray,
                                    "stroke-linecap": "round",
                                    opacity: strokeStyle.opacity
                                  }),
                                  h.circle.attrs({
                                    cx: String(edge.startX),
                                    cy: String(edge.startY),
                                    r: "3",
                                    fill: strokeStyle.stroke,
                                    opacity: strokeStyle.opacity
                                  }),
                                  h.circle.attrs({
                                    cx: String(edge.endX),
                                    cy: String(edge.endY),
                                    r: edge.status === "in_use" ? "3.5" : "2.75",
                                    fill:
                                      edge.status === "offline"
                                        ? "var(--color-surface-secondary)"
                                        : strokeStyle.stroke,
                                    stroke: strokeStyle.stroke,
                                    "stroke-width": "1.5",
                                    opacity: strokeStyle.opacity
                                  })
                                )
                            })
                          ),

                        // Route Label Pills centered along edges
                        ...layout.edges.map((edge) =>
                          h.span
                            .key(`route-pill-${edge.id}`)
                            .attrs({ "data-route-status": edge.status })
                            .class(
                              edge.status === "in_use"
                                ? "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-strong bg-surface px-2 py-0.5 font-mono text-[10px] font-medium text-primary"
                                : edge.status === "offline"
                                  ? "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed border-default bg-surface px-2 py-0.5 font-mono text-[10px] text-tertiary"
                                  : "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-default bg-surface px-2 py-0.5 font-mono text-[10px] text-secondary"
                            )
                            .style({
                              left: `${edge.midX}px`,
                              top: `${edge.midY}px`
                            })
                            .children(edge.routeLabel)
                        ),

                        // Left Client Node ("This browser" or "Desktop App")
                        h.button
                          .attrs({
                            type: "button",
                            "data-testid": "topology-node-client",
                            "data-selected": clientSelected ? "true" : "false",
                            "aria-pressed": clientSelected ? "true" : "false"
                          })
                          .class(
                            clientSelected
                              ? "absolute flex cursor-pointer items-center gap-2.5 rounded-xl border border-strong bg-surface px-3.5 py-2.5 text-left shadow-sm transition-colors"
                              : "absolute flex cursor-pointer items-center gap-2.5 rounded-xl border border-default bg-surface px-3.5 py-2.5 text-left transition-colors hover:border-strong"
                          )
                          .style({
                            left: `${layout.client.x}px`,
                            top: `${layout.client.y}px`,
                            width: `${layout.client.width}px`,
                            height: `${layout.client.height}px`
                          })
                          .on("click", () =>
                            EnvironmentsTopologyMapMessage.ClickedNode({ id: "client" })
                          )
                          .children(
                            h.span
                              .class(
                                "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-subtle bg-surface-secondary text-primary"
                              )
                              .children(
                                Icon(h, {
                                  name: props.clientKind === "desktop" ? "laptop" : "globe",
                                  size: 15
                                })
                              ),
                            h.div.class("flex min-w-0 flex-1 flex-col gap-0.5").children(
                              h.span
                                .class("truncate text-xs font-semibold text-primary")
                                .children(props.clientLabel),
                              h.span
                                .class("truncate font-mono text-[11px] text-tertiary tabular-nums")
                                .children(`${inUseCount} active · ${props.targets.length} targets`)
                            )
                          ),

                        // Right Column Target Nodes (Cloud Run + Paired Desktop Hosts)
                        ...layout.targets.map(({ target, box }) => {
                          const isSelected = model.selectedId === target.id
                          const isOffline = target.status === "offline"
                          const cardBorder = isSelected
                            ? "border-strong bg-surface shadow-sm"
                            : isOffline
                              ? "border-dashed border-default bg-surface/80 opacity-80 hover:opacity-100"
                              : "border-default bg-surface hover:border-strong"
                          return h.button
                            .key(`node-${target.id}`)
                            .attrs({
                              type: "button",
                              "data-testid": `topology-node-${target.id}`,
                              "data-kind": target.kind,
                              "data-status": target.status,
                              "data-selected": isSelected ? "true" : "false",
                              "aria-pressed": isSelected ? "true" : "false"
                            })
                            .class(
                              `absolute flex cursor-pointer items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${cardBorder}`
                            )
                            .style({
                              left: `${box.x}px`,
                              top: `${box.y}px`,
                              width: `${box.width}px`,
                              height: `${box.height}px`
                            })
                            .on("click", () =>
                              EnvironmentsTopologyMapMessage.ClickedNode({ id: target.id })
                            )
                            .children(
                              h.span
                                .class(
                                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-subtle bg-surface-secondary text-primary"
                                )
                                .children(Icon(h, { name: targetIcon(target.kind), size: 15 })),
                              h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
                                h.div.class("flex items-center justify-between gap-2").children(
                                  h.span
                                    .class("truncate text-xs font-semibold text-primary")
                                    .children(target.label),
                                  Badge(h, {
                                    color: statusBadgeColor(target.status),
                                    variant: target.status === "in_use" ? "soft" : "outline",
                                    size: "sm",
                                    pill: true,
                                    children: statusLabel(target.status)
                                  })
                                ),
                                h.div.class("flex items-center justify-between gap-2").children(
                                  h.span
                                    .class("truncate font-mono text-[11px] text-tertiary")
                                    .children(target.subtitle),
                                  target.capabilities.length > 0
                                    ? h.span
                                        .class(
                                          "shrink-0 font-mono text-[10px] text-secondary"
                                        )
                                        .children(target.capabilities.slice(0, 3).join(" · "))
                                    : null
                                )
                              )
                            )
                        })
                      )
                  )
          ),

        // Monochrome Legend Bar ("In use · Standby · Offline")
        h.div
          .attrs({ "data-testid": "topology-legend" })
          .class(
            "flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-2.5 text-[11px] text-tertiary"
          )
          .children(
            h.div.class("flex flex-wrap items-center gap-4").children(
              h.span.class("inline-flex items-center gap-1.5 text-secondary").children(
                h.svg
                  .attrs({ width: "22", height: "8", viewBox: "0 0 22 8", "aria-hidden": "true" })
                  .children(
                    h.path.attrs({
                      d: "M 1 4 L 21 4",
                      stroke: "var(--color-text-primary)",
                      "stroke-width": "2",
                      "stroke-linecap": "round"
                    })
                  ),
                h.span(`In use (${inUseCount})`)
              ),
              h.span.class("inline-flex items-center gap-1.5").children(
                h.svg
                  .attrs({ width: "22", height: "8", viewBox: "0 0 22 8", "aria-hidden": "true" })
                  .children(
                    h.path.attrs({
                      d: "M 1 4 L 21 4",
                      stroke: "var(--color-text-tertiary)",
                      "stroke-width": "1.35",
                      "stroke-linecap": "round",
                      opacity: "0.65"
                    })
                  ),
                h.span(`Standby (${standbyCount})`)
              ),
              h.span.class("inline-flex items-center gap-1.5").children(
                h.svg
                  .attrs({ width: "22", height: "8", viewBox: "0 0 22 8", "aria-hidden": "true" })
                  .children(
                    h.path.attrs({
                      d: "M 1 4 L 21 4",
                      stroke: "var(--color-text-tertiary)",
                      "stroke-width": "1.25",
                      "stroke-dasharray": "4 3",
                      "stroke-linecap": "round",
                      opacity: "0.55"
                    })
                  ),
                h.span(`Offline (${offlineCount})`)
              )
            ),
            h.span.class("font-mono tabular-nums").children(
              `${visibleTargets.length} of ${props.targets.length} shown · click a node for details`
            )
          ),

        // Click-to-Select Details Panel
        selectedTarget !== null
          ? h.div
              .attrs({
                "data-testid": "topology-selected-details",
                "data-selected-id": selectedTarget.id
              })
              .class(
                "flex flex-col gap-2.5 rounded-lg border border-default bg-surface-secondary p-3.5"
              )
              .children(
                h.div.class("flex items-start justify-between gap-2").children(
                  h.div.class("flex min-w-0 items-center gap-2").children(
                    Icon(h, { name: targetIcon(selectedTarget.kind), size: 15 }),
                    h.span
                      .class("truncate text-sm font-semibold text-primary")
                      .children(selectedTarget.label),
                    Badge(h, {
                      color: statusBadgeColor(selectedTarget.status),
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      children: statusLabel(selectedTarget.status)
                    })
                  ),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    uniform: true,
                    attrs: {
                      "aria-label": "Close node details",
                      "data-testid": "topology-details-close-btn"
                    },
                    onClick: EnvironmentsTopologyMapMessage.ClearedSelection(),
                    children: Icon(h, { name: "x", size: 12 })
                  })
                ),
                h.dl
                  .class(
                    "grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2"
                  )
                  .children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.dt.class("text-tertiary").children("Route"),
                      h.dd.class("font-mono text-primary").children(selectedTarget.routeLabel)
                    ),
                    selectedTarget.hostname
                      ? h.div.class("flex items-center justify-between gap-2").children(
                          h.dt.class("text-tertiary").children("Hostname"),
                          h.dd.class("truncate font-mono text-primary").children(
                            selectedTarget.hostname
                          )
                        )
                      : null,
                    selectedTarget.activeEnvName
                      ? h.div.class("flex items-center justify-between gap-2").children(
                          h.dt.class("text-tertiary").children("Active environment"),
                          h.dd.class("truncate font-mono text-primary").children(
                            selectedTarget.activeEnvName
                          )
                        )
                      : null,
                    selectedTarget.environmentCount !== undefined
                      ? h.div.class("flex items-center justify-between gap-2").children(
                          h.dt.class("text-tertiary").children("Sandbox environments"),
                          h.dd.class("font-mono text-primary tabular-nums").children(
                            `${selectedTarget.environmentCount} envs · ${selectedTarget.repoCount ?? 0} repos`
                          )
                        )
                      : null,
                    selectedTarget.platform
                      ? h.div.class("flex items-center justify-between gap-2").children(
                          h.dt.class("text-tertiary").children("Platform"),
                          h.dd.class("font-mono text-primary").children(
                            selectedTarget.arch
                              ? `${selectedTarget.platform}/${selectedTarget.arch}`
                              : selectedTarget.platform
                          )
                        )
                      : null
                  ),
                selectedTarget.capabilities.length > 0
                  ? h.div.class("flex flex-wrap items-center gap-1.5 pt-0.5").children(
                      h.span.class("text-[11px] text-tertiary").children("Capabilities:"),
                      ...selectedTarget.capabilities.map((cap) =>
                        Badge(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          children: cap
                        }).key(`cap-${cap}`)
                      )
                    )
                  : null,
                selectedTarget.workspaceRoots.length > 0
                  ? h.div.class("flex flex-wrap items-center gap-1.5 pt-0.5").children(
                      h.span.class("text-[11px] text-tertiary").children("Roots:"),
                      ...selectedTarget.workspaceRoots.slice(0, 4).map((root) =>
                        h.code
                          .key(`root-${root}`)
                          .class(
                            "rounded border border-subtle bg-surface px-1.5 py-0.5 font-mono text-[11px] text-secondary"
                          )
                          .children(root)
                      )
                    )
                  : null
              )
          : clientSelected
            ? h.div
                .attrs({
                  "data-testid": "topology-selected-details",
                  "data-selected-id": "client"
                })
                .class(
                  "flex items-center justify-between gap-3 rounded-lg border border-default bg-surface-secondary p-3.5 text-xs"
                )
                .children(
                  h.div.class("flex flex-col gap-0.5").children(
                    h.span.class("font-semibold text-primary").children(props.clientLabel),
                    h.span.class("text-secondary").children(
                      `Connected to ${inUseCount} active target${inUseCount === 1 ? "" : "s"} (${standbyCount} standby, ${offlineCount} offline).`
                    )
                  ),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    uniform: true,
                    attrs: {
                      "aria-label": "Close client details",
                      "data-testid": "topology-details-close-btn"
                    },
                    onClick: EnvironmentsTopologyMapMessage.ClearedSelection(),
                    children: Icon(h, { name: "x", size: 12 })
                  })
                )
            : null
      )
  }
})
