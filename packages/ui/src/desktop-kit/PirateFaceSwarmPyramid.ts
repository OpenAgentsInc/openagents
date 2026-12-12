// Firm reason: 6 (Pure Effect UI / SVG port of pirateface/swarm-graph renderer for OpenAgents Desktop Swarm #14599).
import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import { Button } from "../Button.ts"
import { RingGlyph } from "../RingGlyph.ts"
import type { UiSlot } from "../types.ts"

// ---------------------------------------------------------------------------
// Effect Schemas matching pirateface/swarm-graph SimpleView (v1)
// ---------------------------------------------------------------------------

export const PirateFaceGroupKind = Schema.Literals([
  "tracker",
  "dht-band",
  "peer-state",
  "category"
])
export type PirateFaceGroupKind = typeof PirateFaceGroupKind.Type

export const PirateFaceFlowKind = Schema.Literals(["tracker", "dht", "swarm"])
export type PirateFaceFlowKind = typeof PirateFaceFlowKind.Type

export const PirateFaceGroupCountSources = Schema.Struct({
  tracker: Schema.Number,
  dht: Schema.Number,
  both: Schema.Number
})
export type PirateFaceGroupCountSources = typeof PirateFaceGroupCountSources.Type

export const PirateFaceGroupCount = Schema.Struct({
  state: Schema.String,
  peers: Schema.Number,
  sources: PirateFaceGroupCountSources
})
export type PirateFaceGroupCount = typeof PirateFaceGroupCount.Type

export const PirateFaceGroupDetails = Schema.Struct({
  lines: Schema.optional(Schema.Array(Schema.String)),
  topModels: Schema.optional(Schema.Array(Schema.String)),
  models: Schema.optional(Schema.Number),
  counts: Schema.optional(Schema.Array(PirateFaceGroupCount))
})
export type PirateFaceGroupDetails = typeof PirateFaceGroupDetails.Type

export const PirateFaceGroup = Schema.Struct({
  id: Schema.String,
  kind: PirateFaceGroupKind,
  label: Schema.String,
  x: Schema.Number,
  y: Schema.Number,
  color: Schema.String,
  details: Schema.optional(PirateFaceGroupDetails)
})
export type PirateFaceGroup = typeof PirateFaceGroup.Type

export const PirateFaceFlow = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: PirateFaceFlowKind,
  count: Schema.Number,
  color: Schema.String
})
export type PirateFaceFlow = typeof PirateFaceFlow.Type

export const PirateFaceLegendItem = Schema.Struct({
  color: Schema.String,
  label: Schema.String
})
export type PirateFaceLegendItem = typeof PirateFaceLegendItem.Type

export const PirateFaceTotals = Schema.Struct({
  models: Schema.Number,
  peers: Schema.Number,
  categories: Schema.Number
})
export type PirateFaceTotals = typeof PirateFaceTotals.Type

export const PirateFaceSimpleView = Schema.Struct({
  version: Schema.Number,
  generatedAt: Schema.String,
  hours: Schema.Number,
  totals: PirateFaceTotals,
  groups: Schema.Array(PirateFaceGroup),
  flows: Schema.Array(PirateFaceFlow),
  legend: Schema.Array(PirateFaceLegendItem)
})
export type PirateFaceSimpleView = typeof PirateFaceSimpleView.Type

export interface PirateFacePulse {
  readonly id: string
  readonly text?: string | undefined
  readonly color?: string | undefined
  /** Normalized progress in [0, 1); omit to animate continuously via CSS. */
  readonly progress?: number | undefined
}

export interface PirateFaceSwarmPyramidOptions<Msg> {
  readonly view: PirateFaceSimpleView | null
  readonly loading?: boolean | undefined
  readonly error?: string | null | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  /** Canvas background color. Defaults to Darklit `"transparent"`. */
  readonly background?: string | undefined
  /** Label ink color. Defaults to `"var(--oa-ink-body)"`. */
  readonly textColor?: string | undefined
  /** Label font family. Defaults to `"var(--font-sans, 'Inter Variable', Inter, sans-serif)"`. */
  readonly font?: string | undefined
  /** Label size in px. Defaults to `12`. */
  readonly fontSize?: number | undefined
  /** Padding in px between the drawing (labels included) and container edge. Defaults to `44`. */
  readonly fitPadding?: number | undefined
  /** Slant of category labels in degrees. Defaults to `45`. */
  readonly labelAngle?: number | undefined
  /** Opacity of everything outside the hovered/focused group's neighborhood. Defaults to `0.15`. */
  readonly hoverFade?: number | undefined
  /** `"ring"` draws 10% fill + 1.5px stroke; `"dot"` draws a solid circle. Defaults to `"ring"`. */
  readonly nodeStyle?: "dot" | "ring" | undefined
  /** Render DHT bands as 10px ticks on one vertical bar with left-side labels, omitting band-to-band DHT flows. Defaults to `true`. */
  readonly bandBar?: boolean | undefined
  /** Bow of each flow as a fraction of its length, away from the graph's vertical center line. Defaults to `0.1`. */
  readonly flowCurve?: number | undefined
  /** Halo color drawn behind labels so flow lines do not cut through glyphs. Defaults to `"rgba(0, 0, 0, 0.85)"`. */
  readonly labelHalo?: string | undefined
  /** Text rendered above marked groups. Defaults to `"You"`. */
  readonly markText?: string | undefined
  readonly marked?: ((group: PirateFaceGroup) => boolean) | undefined
  readonly label?: ((group: PirateFaceGroup) => string) | undefined
  readonly groupColor?: ((group: PirateFaceGroup) => string) | undefined
  readonly groupStroke?: ((group: PirateFaceGroup) => string) | undefined
  /** Dot area (radius grows with sqrt(size) * 4 + 1); defaults to 8 for tracker, 6 otherwise. */
  readonly size?: ((group: PirateFaceGroup) => number) | undefined
  readonly flowColor?: ((flow: PirateFaceFlow) => string) | undefined
  readonly flowWidth?: ((flow: PirateFaceFlow) => number) | undefined
  readonly flowGradient?:
    | ((flow: PirateFaceFlow) => readonly [string, string] | undefined)
    | undefined
  readonly flowLabel?: ((flow: PirateFaceFlow) => string) | undefined
  /** Active pulses (fading ring + rising `+N` text). */
  readonly pulses?: ReadonlyArray<PirateFacePulse> | undefined
  readonly hoveredId?: string | null | undefined
  readonly selectedId?: string | null | undefined
  readonly onHover?: ((id: string | null) => Msg) | undefined
  readonly onGroupClick?: ((group: PirateFaceGroup) => Msg) | undefined
  readonly onRetry?: Msg | undefined
  /** Disable zoom/pan interaction and zoom controls (matches swarm-graph's `locked` option). */
  readonly locked?: boolean | undefined
  /** Render the legend strip below the SVG. Defaults to `true`. */
  readonly showLegend?: boolean | undefined
  readonly testId?: string | undefined
}

// ---------------------------------------------------------------------------
// Pure Geometry & Layout Solver (ported faithfully from pirateface/swarm-graph)
// ---------------------------------------------------------------------------

export const PIRATEFACE_PYRAMID_DEFAULTS = {
  width: 920,
  height: 540,
  background: "transparent",
  textColor: "var(--oa-ink-body)",
  font: "var(--font-sans, 'Inter Variable', Inter, sans-serif)",
  fontSize: 12,
  hoverFade: 0.15,
  fitPadding: 44,
  labelAngle: 45,
  markText: "You",
  nodeStyle: "ring" as const,
  bandBar: true,
  flowCurve: 0.1,
  labelHalo: "rgba(0, 0, 0, 0.85)"
} as const

/** Escape text for HTML contexts (matches swarm-graph's exported `escapeHtml`). */
export const escapePirateFaceHtml = (text: string): string =>
  String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** HTML legend helper matching swarm-graph's `legendHtml(view)`. */
export const pirateFaceLegendHtml = (view: PirateFaceSimpleView): string =>
  view.legend
    .map(
      (item) =>
        `<span class="swarm-graph-legend-item"><span class="swarm-graph-swatch" style="background:${escapePirateFaceHtml(item.color)}"></span>${escapePirateFaceHtml(item.label)}</span>`
    )
    .join(" ")

const estimateTextWidth = (value: string, fontSize: number): number =>
  Math.max(fontSize * 0.6, value.length * fontSize * 0.56)

const defaultGroupSize = (g: PirateFaceGroup): number => (g.kind === "tracker" ? 8 : 6)

/** Matches force-graph's `r = sqrt(val) * 4 + 1` used in swarm-graph/src/index.mjs. */
export const pirateFaceGroupRadius = (
  g: PirateFaceGroup,
  sizeFn?: (group: PirateFaceGroup) => number
): number => Math.sqrt(Math.max(1, sizeFn ? sizeFn(g) : defaultGroupSize(g))) * 4 + 1

/** Matches swarm-graph's default `1 + Math.log2(count)` width scaling. */
export const pirateFaceFlowWidth = (
  f: PirateFaceFlow,
  widthFn?: (flow: PirateFaceFlow) => number
): number => (widthFn ? widthFn(f) : 1 + Math.log2(Math.max(1, f.count)))

export interface ComputedPyramidLayout {
  readonly width: number
  readonly height: number
  readonly centreX: number
  readonly centreY: number
  readonly scale: number
  readonly projectX: (gx: number) => number
  readonly projectY: (gy: number) => number
  readonly visibleFlows: ReadonlyArray<PirateFaceFlow>
  readonly dhtBands: ReadonlyArray<PirateFaceGroup>
}

export const computePirateFacePyramidLayout = (
  view: PirateFaceSimpleView,
  options: {
    readonly width: number
    readonly height: number
    readonly fontSize: number
    readonly fitPadding: number
    readonly labelAngle: number
    readonly bandBar: boolean
    readonly marked?: ((group: PirateFaceGroup) => boolean) | undefined
    readonly label?: ((group: PirateFaceGroup) => string) | undefined
    readonly size?: ((group: PirateFaceGroup) => number) | undefined
  }
): ComputedPyramidLayout => {
  const { width, height, fontSize, fitPadding, labelAngle, bandBar } = options
  const labelOf = (g: PirateFaceGroup) => options.label?.(g) ?? g.label
  const isBand = (g: PirateFaceGroup) => bandBar && g.kind === "dht-band"
  const groups = view.groups

  const xsAll = groups.map((g) => g.x)
  const centreX = xsAll.length > 0 ? (Math.min(...xsAll) + Math.max(...xsAll)) / 2 : 0
  const angleRad = (labelAngle * Math.PI) / 180
  const lineH = fontSize * 1.2
  const room = (size: number) => Math.max(1, size - 2 * fitPadding)

  const boundsAt = (k: number) => {
    const xs: Array<number> = []
    const ys: Array<number> = []
    for (const g of groups) {
      const r = isBand(g) ? 0 : pirateFaceGroupRadius(g, options.size)
      const w = estimateTextWidth(labelOf(g), fontSize) / k
      const h = lineH / k
      xs.push(g.x - r, g.x + r)
      ys.push(g.y - r, g.y + r)
      if (options.marked?.(g)) {
        ys.push(g.y - r - 3 / k - h)
      }
      if (g.kind === "category") {
        xs.push(g.x + w * Math.cos(angleRad) + h / 2)
        ys.push(g.y + r + 3 / k + w * Math.sin(angleRad) + h / 2)
      } else if (isBand(g)) {
        xs.push(g.x - 9 / k - w)
      } else {
        xs.push(g.x - w / 2, g.x + w / 2)
        ys.push(g.y + r + 2 / k + h)
      }
    }
    if (xs.length === 0 || ys.length === 0) {
      return { x0: -1, x1: 1, y0: -1, y1: 1 }
    }
    return {
      x0: Math.min(...xs),
      x1: Math.max(...xs),
      y0: Math.min(...ys),
      y1: Math.max(...ys)
    }
  }

  let k = 1
  if (groups.length > 0) {
    for (let round = 0; round < 8; round++) {
      const b = boundsAt(k)
      const spanW = 2 * Math.max(centreX - b.x0, b.x1 - centreX) || 1
      const spanH = b.y1 - b.y0 || 1
      k = Math.min(room(width) / spanW, room(height) / spanH)
      if (!Number.isFinite(k) || k <= 0) {
        k = 1
        break
      }
    }
  }

  const finalBounds = boundsAt(k)
  const centreY = (finalBounds.y0 + finalBounds.y1) / 2
  const projectX = (gx: number) => width / 2 + (gx - centreX) * k
  const projectY = (gy: number) => height / 2 + (gy - centreY) * k

  const visibleFlows = view.flows.filter(
    (f) => !(bandBar && f.kind === "dht" && f.from.startsWith("b:") && f.to.startsWith("b:"))
  )
  const dhtBands = groups.filter((g) => g.kind === "dht-band")

  return {
    width,
    height,
    centreX,
    centreY,
    scale: k,
    projectX,
    projectY,
    visibleFlows,
    dhtBands
  }
}

/** Computes straight or quadratic Bezier SVG path for a flow, bowing away from `centreX`. */
export const computeFlowSvgPath = (
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  centreScreenX: number,
  flowCurve: number,
  rawDx: number,
  rawDy: number
): string => {
  const f = (n: number) => Number(n.toFixed(1))
  if (flowCurve && Math.abs(rawDx) > 20 && Math.abs(rawDy) > 20) {
    const dx = x1 - x0
    const dy = y1 - y0
    const len = Math.hypot(dx, dy)
    if (len > 0) {
      let nx = -dy / len
      let ny = dx / len
      const mx = (x0 + x1) / 2
      const my = (y0 + y1) / 2
      if (Math.sign(nx) !== Math.sign(mx - centreScreenX || 1)) {
        nx = -nx
        ny = -ny
      }
      const cx = mx + nx * flowCurve * len
      const cy = my + ny * flowCurve * len
      return `M ${f(x0)} ${f(y0)} Q ${f(cx)} ${f(cy)} ${f(x1)} ${f(y1)}`
    }
  }
  return `M ${f(x0)} ${f(y0)} L ${f(x1)} ${f(y1)}`
}

const sanitizeId = (raw: string): string => raw.replace(/[^a-zA-Z0-9_-]/g, "_")

// ---------------------------------------------------------------------------
// Interactive 60fps SVG Pan & Zoom Controller (WeakMap-scoped per stage DOM)
// ---------------------------------------------------------------------------

interface PyramidCameraState {
  tx: number
  ty: number
  scale: number
  width: number
  height: number
  locked: boolean
  dragging: boolean
  dragMoved: boolean
  pointerId: number | null
  startClientX: number
  startClientY: number
  startTx: number
  startTy: number
  suppressNextClick: boolean
}

const PYRAMID_MIN_SCALE = 0.4
const PYRAMID_MAX_SCALE = 8
const pyramidCameras = new WeakMap<HTMLElement, PyramidCameraState>()

const fmtCam = (n: number): string => String(Math.round(n * 100) / 100)

const clampPyramidScale = (s: number): number =>
  Math.max(PYRAMID_MIN_SCALE, Math.min(PYRAMID_MAX_SCALE, s))

const applyPyramidCamera = (stage: HTMLElement, cam: PyramidCameraState): void => {
  const viewport = stage.querySelector<SVGGElement>(".oa-pf-pyramid-viewport")
  if (viewport) {
    viewport.setAttribute(
      "transform",
      `translate(${fmtCam(cam.tx)} ${fmtCam(cam.ty)}) scale(${fmtCam(cam.scale)})`
    )
  }
  const readout = stage.querySelector<HTMLElement>(".oa-pf-pyramid-zoom-readout")
  if (readout) {
    readout.textContent = `${Math.round(cam.scale * 100)}%`
  }
  stage.setAttribute("data-zoom-scale", fmtCam(cam.scale))
  stage.setAttribute(
    "data-zoomed",
    cam.scale !== 1 || Math.abs(cam.tx) > 0.5 || Math.abs(cam.ty) > 0.5 ? "true" : "false"
  )
}

const clientToSvgPoint = (
  stage: HTMLElement,
  cam: PyramidCameraState,
  clientX: number,
  clientY: number
): { x: number; y: number } => {
  const svg = stage.querySelector<SVGSVGElement>(".oa-pf-pyramid-svg")
  const rect = svg ? svg.getBoundingClientRect() : stage.getBoundingClientRect()
  const rw = rect.width || cam.width || 1
  const rh = rect.height || cam.height || 1
  return {
    x: ((clientX - rect.left) / rw) * cam.width,
    y: ((clientY - rect.top) / rh) * cam.height
  }
}

const zoomPyramidAround = (
  stage: HTMLElement,
  cam: PyramidCameraState,
  factor: number,
  svgX: number,
  svgY: number
): void => {
  const nextScale = clampPyramidScale(cam.scale * factor)
  if (Math.abs(nextScale - cam.scale) < 1e-4) return
  const ratio = nextScale / cam.scale
  cam.tx = svgX - (svgX - cam.tx) * ratio
  cam.ty = svgY - (svgY - cam.ty) * ratio
  cam.scale = nextScale
  applyPyramidCamera(stage, cam)
}

const resetPyramidCamera = (stage: HTMLElement, cam: PyramidCameraState): void => {
  cam.tx = 0
  cam.ty = 0
  cam.scale = 1
  applyPyramidCamera(stage, cam)
}

let pyramidDelegationInstalled = false

const getOrCreatePyramidCamera = (stage: HTMLElement): PyramidCameraState => {
  const width = Number(stage.getAttribute("data-vb-w")) || PIRATEFACE_PYRAMID_DEFAULTS.width
  const height = Number(stage.getAttribute("data-vb-h")) || PIRATEFACE_PYRAMID_DEFAULTS.height
  const locked = stage.getAttribute("data-interactive") !== "true"
  const existing = pyramidCameras.get(stage)
  if (existing) {
    existing.width = width
    existing.height = height
    existing.locked = locked
    return existing
  }
  const cam: PyramidCameraState = {
    tx: 0,
    ty: 0,
    scale: 1,
    width,
    height,
    locked,
    dragging: false,
    dragMoved: false,
    pointerId: null,
    startClientX: 0,
    startClientY: 0,
    startTx: 0,
    startTy: 0,
    suppressNextClick: false
  }
  pyramidCameras.set(stage, cam)
  return cam
}

const syncMountedPyramids = (): void => {
  if (typeof document === "undefined") return
  const stages = document.querySelectorAll<HTMLElement>(".oa-pf-pyramid-stage")
  for (const stage of stages) {
    const existing = pyramidCameras.get(stage)
    if (existing) {
      applyPyramidCamera(stage, existing)
    }
  }
}

const ensurePyramidPanZoomDelegation = (): void => {
  if (typeof document === "undefined") return
  queueMicrotask(syncMountedPyramids)
  if (pyramidDelegationInstalled) return
  pyramidDelegationInstalled = true

  let activeDragStage: HTMLElement | null = null

  document.addEventListener(
    "wheel",
    (event) => {
      const target = event.target as HTMLElement | null
      const stage = target?.closest<HTMLElement>(".oa-pf-pyramid-stage[data-interactive='true']")
      if (!stage) return
      const cam = getOrCreatePyramidCamera(stage)
      if (cam.locked) return
      event.preventDefault()
      const pt = clientToSvgPoint(stage, cam, event.clientX, event.clientY)
      const step = event.ctrlKey ? -event.deltaY * 0.01 : -event.deltaY * 0.0022
      const factor = Math.exp(Math.max(-0.5, Math.min(0.5, step)))
      zoomPyramidAround(stage, cam, factor, pt.x, pt.y)
    },
    { passive: false }
  )

  document.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    const stage = target?.closest<HTMLElement>(".oa-pf-pyramid-stage[data-interactive='true']")
    if (!stage || target?.closest(".oa-pf-pyramid-controls, .oa-pf-pyramid-tooltip")) return
    const cam = getOrCreatePyramidCamera(stage)
    if (cam.locked) return
    cam.dragging = true
    cam.dragMoved = false
    cam.pointerId = event.pointerId
    cam.startClientX = event.clientX
    cam.startClientY = event.clientY
    cam.startTx = cam.tx
    cam.startTy = cam.ty
    activeDragStage = stage
    try {
      stage.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic pointer events in tests may not have an active pointerId.
    }
  })

  document.addEventListener("pointermove", (event) => {
    const stage = activeDragStage
    if (!stage) return
    const cam = pyramidCameras.get(stage)
    if (!cam || !cam.dragging || (cam.pointerId !== null && event.pointerId !== cam.pointerId)) {
      return
    }
    const dxPx = event.clientX - cam.startClientX
    const dyPx = event.clientY - cam.startClientY
    if (!cam.dragMoved && Math.hypot(dxPx, dyPx) > 3) {
      cam.dragMoved = true
      stage.setAttribute("data-panning", "true")
    }
    if (!cam.dragMoved) return
    const svg = stage.querySelector<SVGSVGElement>(".oa-pf-pyramid-svg")
    const rect = svg ? svg.getBoundingClientRect() : stage.getBoundingClientRect()
    const scaleX = cam.width / (rect.width || cam.width || 1)
    const scaleY = cam.height / (rect.height || cam.height || 1)
    cam.tx = cam.startTx + dxPx * scaleX
    cam.ty = cam.startTy + dyPx * scaleY
    applyPyramidCamera(stage, cam)
  })

  const endDrag = (event: PointerEvent) => {
    const stage = activeDragStage
    if (!stage) return
    const cam = pyramidCameras.get(stage)
    activeDragStage = null
    if (!cam || !cam.dragging) return
    const moved = cam.dragMoved
    cam.dragging = false
    cam.dragMoved = false
    if (cam.pointerId !== null) {
      try {
        stage.releasePointerCapture(cam.pointerId)
      } catch {
        // Ignore if not captured.
      }
      cam.pointerId = null
    }
    stage.removeAttribute("data-panning")
    if (moved) {
      cam.suppressNextClick = true
      setTimeout(() => {
        cam.suppressNextClick = false
      }, 0)
      event.preventDefault()
    }
  }

  document.addEventListener("pointerup", endDrag)
  document.addEventListener("pointercancel", endDrag)

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target as HTMLElement | null
      const stage = target?.closest<HTMLElement>(".oa-pf-pyramid-stage[data-interactive='true']")
      if (!stage) return
      const cam = getOrCreatePyramidCamera(stage)
      const zoomBtn = target?.closest<HTMLElement>("[data-zoom-action]")
      if (zoomBtn && !cam.locked) {
        event.stopPropagation()
        const action = zoomBtn.getAttribute("data-zoom-action")
        if (action === "in") {
          zoomPyramidAround(stage, cam, 1.3, cam.width / 2, cam.height / 2)
        } else if (action === "out") {
          zoomPyramidAround(stage, cam, 1 / 1.3, cam.width / 2, cam.height / 2)
        } else if (action === "reset") {
          resetPyramidCamera(stage, cam)
        }
        return
      }
      if (cam.suppressNextClick) {
        cam.suppressNextClick = false
        event.stopPropagation()
        event.preventDefault()
      }
    },
    true
  )

  document.addEventListener("dblclick", (event) => {
    const target = event.target as HTMLElement | null
    const stage = target?.closest<HTMLElement>(".oa-pf-pyramid-stage[data-interactive='true']")
    if (!stage || target?.closest(".oa-pf-pyramid-controls, .oa-pf-pyramid-tooltip")) return
    const cam = getOrCreatePyramidCamera(stage)
    if (cam.locked) return
    resetPyramidCamera(stage, cam)
  })
}

// ---------------------------------------------------------------------------
// Legend & Inspector Sub-views
// ---------------------------------------------------------------------------

export const PirateFaceSwarmLegend = <Msg>(
  h: Html.H<Msg>,
  view: PirateFaceSimpleView,
  testId = "pirateface-swarm-legend"
) =>
  h.div
    .class("oa-pf-pyramid-legend")
    .attrs({ "data-testid": testId, role: "list", "aria-label": "Swarm pyramid legend" })
    .children(
      ...view.legend.map((item) =>
        h.span
          .class("oa-pf-pyramid-legend-item swarm-graph-legend-item")
          .attrs({ role: "listitem" })
          .children(
            h.span
              .class("oa-pf-pyramid-swatch swarm-graph-swatch")
              .style({ backgroundColor: item.color }),
            h.span(item.label)
          )
      )
    )

const renderGroupInspectorCard = <Msg>(
  h: Html.H<Msg>,
  group: PirateFaceGroup,
  label: string,
  testId: string
) => {
  const lines = group.details?.lines ?? []
  const topModels = group.details?.topModels ?? []
  return h.aside
    .class("oa-pf-pyramid-tooltip")
    .attrs({
      "data-testid": `${testId}-inspector`,
      "data-group-id": group.id,
      role: "status",
      "aria-live": "polite"
    })
    .children(
      h.div.class("oa-pf-pyramid-tooltip-head").children(
        h.span
          .class("oa-pf-pyramid-swatch")
          .style({ backgroundColor: group.color || "var(--oa-ink-primary)" }),
        h.strong.class("oa-pf-pyramid-tooltip-title").children(label),
        h.span.class("oa-pf-pyramid-tooltip-kind").children(group.kind)
      ),
      ...lines.map((line) => h.p.class("oa-pf-pyramid-tooltip-line").children(line)),
      topModels.length > 0
        ? h.div.class("oa-pf-pyramid-tooltip-models").children(
            h.div.class("oa-pf-pyramid-tooltip-subhead").children("Busiest models"),
            h.ul
              .class("oa-pf-pyramid-tooltip-list")
              .children(...topModels.map((modelName) => h.li(modelName)))
          )
        : null
    )
}

// ---------------------------------------------------------------------------
// Main Effect UI Component
// ---------------------------------------------------------------------------

export const PirateFaceSwarmPyramid = <Msg>(
  h: Html.H<Msg>,
  options: PirateFaceSwarmPyramidOptions<Msg>
) => {
  const testId = options.testId ?? "pirateface-swarm-pyramid"
  const width = options.width ?? PIRATEFACE_PYRAMID_DEFAULTS.width
  const height = options.height ?? PIRATEFACE_PYRAMID_DEFAULTS.height
  const background = options.background ?? PIRATEFACE_PYRAMID_DEFAULTS.background
  const textColor = options.textColor ?? PIRATEFACE_PYRAMID_DEFAULTS.textColor
  const font = options.font ?? PIRATEFACE_PYRAMID_DEFAULTS.font
  const fontSize = options.fontSize ?? PIRATEFACE_PYRAMID_DEFAULTS.fontSize
  const fitPadding = options.fitPadding ?? PIRATEFACE_PYRAMID_DEFAULTS.fitPadding
  const labelAngle = options.labelAngle ?? PIRATEFACE_PYRAMID_DEFAULTS.labelAngle
  const hoverFade = options.hoverFade ?? PIRATEFACE_PYRAMID_DEFAULTS.hoverFade
  const nodeStyle = options.nodeStyle ?? PIRATEFACE_PYRAMID_DEFAULTS.nodeStyle
  const bandBar = options.bandBar ?? PIRATEFACE_PYRAMID_DEFAULTS.bandBar
  const flowCurve = options.flowCurve ?? PIRATEFACE_PYRAMID_DEFAULTS.flowCurve
  const labelHalo = options.labelHalo ?? PIRATEFACE_PYRAMID_DEFAULTS.labelHalo
  const markText = options.markText ?? PIRATEFACE_PYRAMID_DEFAULTS.markText
  const showLegend = options.showLegend ?? true

  if (options.loading && !options.view) {
    return h.div
      .class("oa-pf-pyramid oa-pf-pyramid--empty")
      .attrs({ "data-testid": testId, "data-state": "loading" })
      .children(
        RingGlyph(h, { state: "working", label: "Loading swarm pyramid" }),
        h.p.class("oa-pf-pyramid-status").children("Loading global PirateFace swarm pyramid...")
      )
  }

  if (options.error && !options.view) {
    return h.div
      .class("oa-pf-pyramid oa-pf-pyramid--empty")
      .attrs({ "data-testid": testId, "data-state": "error" })
      .children(
        RingGlyph(h, { state: "semantic", tone: "alert", label: "Swarm pyramid unavailable" }),
        h.p.class("oa-pf-pyramid-status").children(options.error),
        options.onRetry !== undefined
          ? Button(h, {
              size: "xs",
              variant: "outline",
              color: "secondary",
              attrs: { "data-testid": `${testId}-retry` },
              onClick: options.onRetry,
              children: "Retry"
            })
          : null
      )
  }

  if (!options.view || options.view.groups.length === 0) {
    return h.div
      .class("oa-pf-pyramid oa-pf-pyramid--empty")
      .attrs({ "data-testid": testId, "data-state": "empty" })
      .children(
        RingGlyph(h, { state: "idle", label: "No swarm data" }),
        h.p.class("oa-pf-pyramid-status").children("No swarm pyramid data available.")
      )
  }

  const view = options.view
  const labelOf = (g: PirateFaceGroup) => options.label?.(g) ?? g.label
  const colorOf = (g: PirateFaceGroup) => options.groupColor?.(g) ?? g.color
  const strokeOf = (g: PirateFaceGroup) => options.groupStroke?.(g) ?? colorOf(g)
  const flowColorOf = (f: PirateFaceFlow) => options.flowColor?.(f) ?? f.color
  const isBand = (g: PirateFaceGroup) => bandBar && g.kind === "dht-band"
  const drawsArrowheads =
    !options.flowWidth && flowCurve === 0 && !options.flowGradient

  const layout = computePirateFacePyramidLayout(view, {
    width,
    height,
    fontSize,
    fitPadding,
    labelAngle,
    bandBar,
    marked: options.marked,
    label: options.label,
    size: options.size
  })

  const groupById = new Map(view.groups.map((g) => [g.id, g]))
  const activeId = options.hoveredId ?? options.selectedId ?? null

  // Hover/selection focus neighborhood (matches swarm-graph neighbors())
  let focusSet: Set<string> | null = null
  if (activeId && groupById.has(activeId)) {
    focusSet = new Set<string>([activeId])
    for (const f of layout.visibleFlows) {
      if (f.from === activeId || f.to === activeId) {
        focusSet.add(f.from)
        focusSet.add(f.to)
      }
    }
  }

  const groupInFocus = (g: PirateFaceGroup) => !focusSet || focusSet.has(g.id)
  const flowInFocus = (f: PirateFaceFlow) =>
    !focusSet || (focusSet.has(f.from) && focusSet.has(f.to))

  const pulseById = new Map((options.pulses ?? []).map((p) => [p.id, p]))
  const centreScreenX = layout.projectX(layout.centreX)
  const fmt = (n: number) => Number(n.toFixed(2))

  // Build SVG <defs> for flow gradients & optional arrowheads
  const gradientDefs: Array<UiSlot<Msg, never>> = []
  const flowEls = layout.visibleFlows.map((flow, idx) => {
    const src = groupById.get(flow.from)
    const dst = groupById.get(flow.to)
    if (!src || !dst) return null

    const x0 = layout.projectX(src.x)
    const y0 = layout.projectY(src.y)
    const x1 = layout.projectX(dst.x)
    const y1 = layout.projectY(dst.y)
    const d = computeFlowSvgPath(
      x0,
      y0,
      x1,
      y1,
      centreScreenX,
      flowCurve,
      dst.x - src.x,
      dst.y - src.y
    )
    const strokeW = pirateFaceFlowWidth(flow, options.flowWidth)
    const inFocus = flowInFocus(flow)
    const opacity = inFocus ? 0.85 : hoverFade
    const gradColors = options.flowGradient?.(flow)
    let strokeAttr = flowColorOf(flow)

    if (gradColors) {
      const gradId = `oa-pf-grad-${sanitizeId(testId)}-${idx}`
      gradientDefs.push(
        h.linearGradient
          .attrs({
            id: gradId,
            gradientUnits: "userSpaceOnUse",
            x1: String(fmt(x0)),
            y1: String(fmt(y0)),
            x2: String(fmt(x1)),
            y2: String(fmt(y1))
          })
          .children(
            h.stop.attrs({ offset: "0%", "stop-color": gradColors[0] }),
            h.stop.attrs({ offset: "100%", "stop-color": gradColors[1] })
          )
      )
      strokeAttr = `url(#${gradId})`
    }

    const flowTitle = options.flowLabel ? options.flowLabel(flow) : `${flow.count}`
    return h.path
      .class("oa-pf-pyramid-flow")
      .attrs({
        d,
        fill: "none",
        stroke: strokeAttr,
        "stroke-width": String(fmt(strokeW)),
        "stroke-linecap": "round",
        "stroke-opacity": String(fmt(opacity)),
        ...(drawsArrowheads ? { "marker-end": `url(#oa-pf-arrow-${sanitizeId(testId)})` } : {}),
        "data-testid": `${testId}-flow-${sanitizeId(flow.from)}-${sanitizeId(flow.to)}`,
        "data-flow-kind": flow.kind,
        "data-in-focus": inFocus ? "true" : "false"
      })
      .children(flowTitle ? h.el("title", flowTitle) : null)
  })

  // Band vertical spine (drawn once when bandBar is enabled and >= 2 DHT bands exist)
  let bandSpineEl: UiSlot<Msg, never> = null
  if (bandBar && layout.dhtBands.length >= 2) {
    const firstBand = layout.dhtBands[0]!
    const bandYs = layout.dhtBands.map((b) => layout.projectY(b.y))
    const spineColor = strokeOf(firstBand)
    const anyBandInFocus = layout.dhtBands.some(groupInFocus)
    bandSpineEl = h.line
      .class("oa-pf-pyramid-band-spine")
      .attrs({
        x1: String(fmt(layout.projectX(firstBand.x))),
        y1: String(fmt(Math.min(...bandYs))),
        x2: String(fmt(layout.projectX(firstBand.x))),
        y2: String(fmt(Math.max(...bandYs))),
        stroke: spineColor,
        "stroke-width": "1.5",
        "stroke-opacity": String(fmt(anyBandInFocus ? 0.55 : hoverFade)),
        "data-testid": `${testId}-band-bar`
      })
  }

  // Group nodes + labels + "You" marks + pulses
  const nodeEls = view.groups.map((group) => {
    const sx = layout.projectX(group.x)
    const sy = layout.projectY(group.y)
    const rScreen = pirateFaceGroupRadius(group, options.size) * layout.scale
    const effectiveR = isBand(group) ? 0 : Math.max(2, rScreen)
    const color = colorOf(group)
    const stroke = strokeOf(group)
    const label = labelOf(group)
    const inFocus = groupInFocus(group)
    const isMarked = Boolean(options.marked?.(group))
    const isSelected = options.selectedId === group.id
    const opacity = inFocus ? 1 : hoverFade
    const pulse = pulseById.get(group.id)

    const haloAttrs = labelHalo
      ? {
          stroke: labelHalo,
          "stroke-width": "4",
          "stroke-linejoin": "round",
          style: "paint-order: stroke fill;"
        }
      : {}

    const shapeEl = isBand(group)
      ? h.line.class("oa-pf-pyramid-band-tick").attrs({
          x1: String(fmt(sx - 5)),
          y1: String(fmt(sy)),
          x2: String(fmt(sx + 5)),
          y2: String(fmt(sy)),
          stroke,
          "stroke-width": "1.5",
          "stroke-linecap": "round"
        })
      : nodeStyle === "ring"
        ? h.g.children(
            h.circle.class("oa-pf-pyramid-ring-fill").attrs({
              cx: String(fmt(sx)),
              cy: String(fmt(sy)),
              r: String(fmt(Math.max(effectiveR - 0.75, 1))),
              fill: color,
              "fill-opacity": "0.1"
            }),
            h.circle.class("oa-pf-pyramid-ring-stroke").attrs({
              cx: String(fmt(sx)),
              cy: String(fmt(sy)),
              r: String(fmt(Math.max(effectiveR - 0.75, 1))),
              fill: "none",
              stroke,
              "stroke-width": isSelected ? "2.25" : "1.5"
            })
          )
        : h.circle.class("oa-pf-pyramid-dot").attrs({
            cx: String(fmt(sx)),
            cy: String(fmt(sy)),
            r: String(fmt(Math.max(effectiveR - 1, 1))),
            fill: color
          })

    const markEl = isMarked
      ? h.svgText
          .class("oa-pf-pyramid-mark")
          .attrs({
            x: String(fmt(sx)),
            y: String(fmt(sy - effectiveR - 4)),
            "text-anchor": "middle",
            "dominant-baseline": "auto",
            fill: textColor,
            "font-size": String(fontSize),
            "font-family": font,
            "font-weight": "600",
            "data-testid": `${testId}-mark-${sanitizeId(group.id)}`,
            ...haloAttrs
          })
          .children(markText)
      : null

    const labelEl =
      group.kind === "category"
        ? h.svgText
            .class("oa-pf-pyramid-label oa-pf-pyramid-label--category")
            .attrs({
              transform: `translate(${fmt(sx)}, ${fmt(sy + effectiveR + 4)}) rotate(${labelAngle})`,
              "text-anchor": "start",
              "dominant-baseline": "middle",
              fill: textColor,
              "font-size": String(fontSize),
              "font-family": font,
              ...haloAttrs
            })
            .children(label)
        : isBand(group)
          ? h.svgText
              .class("oa-pf-pyramid-label oa-pf-pyramid-label--band")
              .attrs({
                x: String(fmt(sx - 9)),
                y: String(fmt(sy)),
                "text-anchor": "end",
                "dominant-baseline": "middle",
                fill: textColor,
                "font-size": String(fontSize),
                "font-family": font,
                ...haloAttrs
              })
              .children(label)
          : h.svgText
              .class("oa-pf-pyramid-label")
              .attrs({
                x: String(fmt(sx)),
                y: String(fmt(sy + effectiveR + 4)),
                "text-anchor": "middle",
                "dominant-baseline": "hanging",
                fill: textColor,
                "font-size": String(fontSize),
                "font-family": font,
                ...haloAttrs
              })
              .children(label)

    const pulseEl = pulse
      ? (() => {
          const t = Math.max(0, Math.min(0.99, pulse.progress ?? 0.25))
          const pColor = pulse.color ?? color
          return h.g
            .class("oa-pf-pyramid-pulse")
            .attrs({ "data-testid": `${testId}-pulse-${sanitizeId(group.id)}` })
            .children(
              h.circle.attrs({
                cx: String(fmt(sx)),
                cy: String(fmt(sy)),
                r: String(fmt(effectiveR + 6)),
                fill: pColor,
                "fill-opacity": String(fmt(0.15 * (1 - t)))
              }),
              h.circle.attrs({
                cx: String(fmt(sx)),
                cy: String(fmt(sy)),
                r: String(fmt(effectiveR + 3 + 8 * t)),
                fill: "none",
                stroke: pColor,
                "stroke-width": "1",
                "stroke-opacity": String(fmt(0.6 * (1 - t)))
              }),
              pulse.text
                ? h.svgText
                    .class("oa-pf-pyramid-pulse-text")
                    .attrs({
                      x: String(fmt(sx)),
                      y: String(fmt(sy - effectiveR - (4 + 8 * t))),
                      "text-anchor": "middle",
                      "dominant-baseline": "auto",
                      fill: textColor,
                      "font-size": String(fontSize),
                      "font-family": font,
                      "fill-opacity": String(fmt(1 - t))
                    })
                    .children(pulse.text)
                : null
            )
        })()
      : null

    let groupNode = h.g
      .class("oa-pf-pyramid-group")
      .attrs({
        opacity: String(fmt(opacity)),
        tabindex: "0",
        role: "button",
        "aria-label": label,
        "aria-pressed": isSelected ? "true" : "false",
        "data-testid": `${testId}-group-${sanitizeId(group.id)}`,
        "data-group-id": group.id,
        "data-group-kind": group.kind,
        "data-node-style": isBand(group) ? "band" : nodeStyle,
        "data-marked": isMarked ? "true" : "false",
        "data-in-focus": inFocus ? "true" : "false"
      })

    if (options.onHover) {
      const onHover = options.onHover
      groupNode = groupNode
        .on("pointerenter", () => onHover(group.id))
        .on("pointerleave", () => onHover(null))
        .on("focus", () => onHover(group.id))
        .on("blur", () => onHover(null))
    }
    if (options.onGroupClick) {
      const onGroupClick = options.onGroupClick
      groupNode = groupNode
        .on("click", () => onGroupClick(group))
        .on("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            return onGroupClick(group)
          }
          return undefined
        })
    }

    return groupNode.children(
      // Invisible hit target so band ticks and small dots are easy to click/hover
      h.circle.attrs({
        cx: String(fmt(sx)),
        cy: String(fmt(sy)),
        r: String(fmt(Math.max(effectiveR + 6, 12))),
        fill: "transparent"
      }),
      shapeEl,
      markEl,
      labelEl,
      pulseEl
    )
  })

  const locked = options.locked === true
  if (!locked) {
    ensurePyramidPanZoomDelegation()
  }
  const activeGroup = activeId ? (groupById.get(activeId) ?? null) : null

  return h.div
    .class("oa-pf-pyramid")
    .attrs({
      "data-testid": testId,
      "data-state": "ready",
      "data-node-style": nodeStyle,
      "data-band-bar": bandBar ? "true" : "false",
      "data-locked": locked ? "true" : "false"
    })
    .children(
      h.div
        .class("oa-pf-pyramid-stage")
        .style({ background })
        .attrs({
          "data-testid": `${testId}-stage`,
          "data-interactive": locked ? "false" : "true",
          "data-vb-w": String(width),
          "data-vb-h": String(height)
        })
        .children(
          h.svg
            .class("oa-pf-pyramid-svg")
            .attrs({
              viewBox: `0 0 ${width} ${height}`,
              role: "img",
              "aria-label": `PirateFace global swarm pyramid (${view.totals.categories} categories, ${view.totals.peers} peers)`,
              "data-testid": `${testId}-svg`
            })
            .children(
              gradientDefs.length > 0 || drawsArrowheads
                ? h.defs.children(
                    ...gradientDefs,
                    drawsArrowheads
                      ? h.marker
                          .attrs({
                            id: `oa-pf-arrow-${sanitizeId(testId)}`,
                            viewBox: "0 0 6 6",
                            refX: "6",
                            refY: "3",
                            markerWidth: "5",
                            markerHeight: "5",
                            orient: "auto-start-reverse"
                          })
                          .children(
                            h.path.attrs({
                              d: "M 0 0 L 6 3 L 0 6 z",
                              fill: "currentColor"
                            })
                          )
                      : null
                  )
                : null,
              h.g
                .class("oa-pf-pyramid-viewport")
                .attrs({ "data-testid": `${testId}-viewport` })
                .children(
                  h.g.class("oa-pf-pyramid-flows").children(...flowEls),
                  bandSpineEl,
                  h.g.class("oa-pf-pyramid-groups").children(...nodeEls)
                )
            ),
          !locked
            ? h.div
                .class("oa-pf-pyramid-controls")
                .attrs({
                  role: "group",
                  "aria-label": "Zoom and pan controls",
                  "data-testid": `${testId}-zoom-controls`
                })
                .children(
                  Button(h, {
                    size: "2xs",
                    variant: "ghost",
                    color: "secondary",
                    className: "oa-pf-pyramid-zoom-btn",
                    attrs: {
                      "data-zoom-action": "out",
                      "aria-label": "Zoom out",
                      "data-testid": `${testId}-zoom-out`
                    },
                    children: "−"
                  }),
                  h.span
                    .class("oa-pf-pyramid-zoom-readout")
                    .attrs({ "data-testid": `${testId}-zoom-readout` })
                    .children("100%"),
                  Button(h, {
                    size: "2xs",
                    variant: "ghost",
                    color: "secondary",
                    className: "oa-pf-pyramid-zoom-btn",
                    attrs: {
                      "data-zoom-action": "in",
                      "aria-label": "Zoom in",
                      "data-testid": `${testId}-zoom-in`
                    },
                    children: "+"
                  }),
                  Button(h, {
                    size: "2xs",
                    variant: "ghost",
                    color: "secondary",
                    className: "oa-pf-pyramid-zoom-btn oa-pf-pyramid-zoom-btn--fit",
                    attrs: {
                      "data-zoom-action": "reset",
                      "aria-label": "Reset zoom and pan",
                      "data-testid": `${testId}-zoom-reset`
                    },
                    children: "Fit"
                  })
                )
            : null,
          activeGroup
            ? renderGroupInspectorCard(h, activeGroup, labelOf(activeGroup), testId)
            : null
        ),
      showLegend && view.legend.length > 0
        ? PirateFaceSwarmLegend(h, view, `${testId}-legend`)
        : null
    )
}
