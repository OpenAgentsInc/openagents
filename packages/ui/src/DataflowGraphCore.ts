/**
 * Pure Effect v4 core for `DataflowGraph` (`openagents.dataflow-graph.v1`).
 *
 * Clean-room implementation inspired by Unit (`samuelmtimbo/unit`, MIT License,
 * Copyright 2021 UNIT IO, Inc), Arbiter (`openagents.arbiter.graph_spec.v0`),
 * and AgentGraph (`openagents.agent-graph.v1`). Zero Unit code is copied.
 *
 * Core primitives:
 *  - MIMO units with named, typed input & output pins (`DataflowPin`)
 *  - Nested / composite graph units via `parent` containment
 *  - First-class typed pin-to-pin links with `feedback` return loops
 *  - Evidence-bound edge lighting ("no receipt & no live flow => no light")
 *  - Pure deterministic layered DAG layout (no physics, no clock, no randomness)
 */
import { Schema } from "effect"
import { splineGraphStateLabel } from "./SplineGraph.ts"

export const DATAFLOW_GRAPH_SCHEMA_VERSION = "openagents.dataflow-graph.v1" as const

/** Node status ring, aligned with Darklit v2 `RingGlyph` and `SplineGraphRing`. */
export const DataflowRing = Schema.Literals([
  "idle",
  "working",
  "ok",
  "alert",
  "warn",
  "info",
  "current"
])
export type DataflowRing = typeof DataflowRing.Type

/** Semantic role of a unit in the dataflow pipeline. */
export const DataflowUnitKind = Schema.Literals([
  "source",
  "process",
  "gate",
  "composite",
  "sink"
])
export type DataflowUnitKind = typeof DataflowUnitKind.Type

/** Evidence-backed status of a directed link between two pins. */
export const DataflowLinkStatus = Schema.Literals([
  "inactive",
  "active",
  "blocked",
  "evidence_backed",
  "warn"
])
export type DataflowLinkStatus = typeof DataflowLinkStatus.Type

export const DataflowPin = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** Typed wire/domain kind (e.g. `tok/s`, `payload`, `approval`, `receipt`). */
  type: Schema.String,
  /** Writable control pin (e.g. human approval gate, pause/run trigger). */
  writable: Schema.optional(Schema.Boolean)
})
export type DataflowPin = typeof DataflowPin.Type

export const DataflowDatumValue = Schema.Union([Schema.String, Schema.Number, Schema.Boolean])
export type DataflowDatumValue = typeof DataflowDatumValue.Type

export const DataflowDatum = Schema.Struct({
  label: Schema.String,
  value: DataflowDatumValue,
  unit: Schema.optional(Schema.String)
})
export type DataflowDatum = typeof DataflowDatum.Type

export const DataflowUnit = Schema.Struct({
  id: Schema.String,
  /** Short name shown on the canvas (1-4 words). */
  label: Schema.String,
  /** Optional muted secondary line shown under the label. */
  subtitle: Schema.optional(Schema.String),
  kind: Schema.optional(DataflowUnitKind),
  ring: Schema.optional(DataflowRing),
  /** Optional parent composite unit ID for nested graph containment. */
  parent: Schema.optional(Schema.String),
  /** Optional deterministic column hint (0-indexed left-to-right). */
  column: Schema.optional(Schema.Number),
  inputs: Schema.optional(Schema.Array(DataflowPin)),
  outputs: Schema.optional(Schema.Array(DataflowPin)),
  datum: Schema.optional(Schema.Array(DataflowDatum)),
  tags: Schema.optional(Schema.Array(Schema.String)),
  evidenceRefs: Schema.optional(Schema.Array(Schema.String)),
  blockerRefs: Schema.optional(Schema.Array(Schema.String)),
  /** Accessible state description; defaults to a label for `ring`. */
  stateLabel: Schema.optional(Schema.String),
  /** Optional explicit `data-testid` override for product-specific selectors. */
  testId: Schema.optional(Schema.String)
})
export type DataflowUnit = typeof DataflowUnit.Type

export const DataflowPinRef = Schema.Struct({
  unitId: Schema.String,
  pinId: Schema.String
})
export type DataflowPinRef = typeof DataflowPinRef.Type

export const DataflowLink = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
  from: DataflowPinRef,
  to: DataflowPinRef,
  status: Schema.optional(DataflowLinkStatus),
  /** Feedback/return loop routed cleanly outside forward flow. */
  feedback: Schema.optional(Schema.Boolean),
  /** Live throughput/flow scalar (`<= 0` means still, zero packet animation). */
  flowRate: Schema.optional(Schema.Number),
  evidenceRefs: Schema.optional(Schema.Array(Schema.String)),
  blockerRefs: Schema.optional(Schema.Array(Schema.String))
})
export type DataflowLink = typeof DataflowLink.Type

export const DataflowPoint = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number
})
export type DataflowPoint = typeof DataflowPoint.Type

export const DataflowGraphSpec = Schema.Struct({
  schemaVersion: Schema.Literal(DATAFLOW_GRAPH_SCHEMA_VERSION),
  id: Schema.String,
  title: Schema.String,
  units: Schema.Array(DataflowUnit),
  links: Schema.Array(DataflowLink),
  positions: Schema.optional(Schema.Record(Schema.String, DataflowPoint))
})
export type DataflowGraphSpec = typeof DataflowGraphSpec.Type

export const DataflowGraphViewMode = Schema.Literals(["graph", "list"])
export type DataflowGraphViewMode = typeof DataflowGraphViewMode.Type

/** Stateless caller-owned UI state for `DataflowGraph`. */
export const DataflowGraphState = Schema.Struct({
  selectedId: Schema.NullOr(Schema.String),
  focusedId: Schema.NullOr(Schema.String),
  view: DataflowGraphViewMode,
  query: Schema.optional(Schema.String)
})
export type DataflowGraphState = typeof DataflowGraphState.Type

export const DATAFLOW_GRAPH_INITIAL_STATE: DataflowGraphState = {
  selectedId: null,
  focusedId: null,
  view: "graph"
}

export const DATAFLOW_PIN_RADIUS = 4.5
export const DATAFLOW_FIND_ABOVE = 12

// ---------------------------------------------------------------------------
// Evidence-Bound Lighting ("No Receipt, No Light")
// ---------------------------------------------------------------------------

const FORBIDDEN_REF_PATTERN =
  /(?:^\/(?:Users|home|var|etc|tmp|private)\/|[A-Za-z]:\\|^file:\/\/|\b(?:Bearer\s+|sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|eyJ[A-Za-z0-9_-]{10,})|[^\s@]+@[^\s@]+\.[^\s@]+)/i

const COUNTER_ONLY_REF_PATTERN = /^(?:count\s*[:=]\s*)?\d+(?:\s*(?:items?|nodes?|runs?|steps?|tok\/s|%|ms))?$/i

const STRUCTURED_REF_PATTERN = /^(?:[a-z][a-z0-9._-]{1,31}:[^\s]{1,200}|https?:\/\/[^\s]{4,240})$/i

/**
 * Public-safe evidence ref check (ported from Arbiter discipline).
 * Rejects local filesystem paths, credentials, emails, and bare counters.
 */
export const isDereferenceableDataflowRef = (ref: string): boolean => {
  const trimmed = ref.trim()
  if (trimmed.length < 3 || trimmed.length > 256) return false
  if (FORBIDDEN_REF_PATTERN.test(trimmed)) return false
  if (COUNTER_ONLY_REF_PATTERN.test(trimmed)) return false
  return STRUCTURED_REF_PATTERN.test(trimmed)
}

/**
 * Derives truthful link status from blockers, dereferenceable evidence refs,
 * and positive live flow rate. Without a real receipt or `flowRate > 0`, a
 * link stays `"inactive"`.
 */
export const dataflowLinkStatusForRefs = (
  link: Pick<DataflowLink, "status" | "evidenceRefs" | "blockerRefs" | "flowRate">
): DataflowLinkStatus => {
  const hasBlocker = (link.blockerRefs ?? []).some(isDereferenceableDataflowRef)
  if (link.status === "blocked" || hasBlocker) return "blocked"
  if (link.status === "warn") return "warn"
  const hasEvidence = (link.evidenceRefs ?? []).some(isDereferenceableDataflowRef)
  if (hasEvidence) return "evidence_backed"
  if ((link.flowRate ?? 0) > 0) return "active"
  return "inactive"
}

export const dataflowFlowStrokeWidth = (flowRate: number | undefined): number => {
  if (flowRate === undefined || !Number.isFinite(flowRate) || flowRate <= 0) return 1.15
  return Math.min(3.0, 1.2 + Math.log10(flowRate + 1) * 0.42)
}

// ---------------------------------------------------------------------------
// Deterministic Layered Layout
// ---------------------------------------------------------------------------

export interface DataflowPlacedPin {
  readonly pin: DataflowPin
  readonly direction: "input" | "output"
  readonly x: number
  readonly y: number
}

export interface DataflowPlacedUnit {
  readonly unit: DataflowUnit
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly column: number
  readonly isContainer: boolean
  readonly parentId: string | null
  readonly childIds: ReadonlyArray<string>
  readonly inputs: ReadonlyArray<DataflowPlacedPin>
  readonly outputs: ReadonlyArray<DataflowPlacedPin>
}

export interface DataflowPlacedLink {
  readonly link: DataflowLink
  readonly status: DataflowLinkStatus
  readonly fromX: number
  readonly fromY: number
  readonly toX: number
  readonly toY: number
  readonly d: string
  readonly strokeWidth: number
  readonly flowing: boolean
}

export interface DataflowGraphLayout {
  readonly width: number
  readonly height: number
  readonly containers: ReadonlyArray<DataflowPlacedUnit>
  readonly units: ReadonlyArray<DataflowPlacedUnit>
  readonly allUnits: ReadonlyArray<DataflowPlacedUnit>
  readonly links: ReadonlyArray<DataflowPlacedLink>
}

export interface DataflowLayoutOptions {
  readonly compact?: boolean | undefined
  readonly fitWidth?: number | undefined
}

const PIN_PITCH = 16
const CONTAINER_HEADER_H = 34
const CONTAINER_PAD_X = 14
const CONTAINER_PAD_BOTTOM = 14
const CHILD_GAP_Y = 10
const CHILD_GAP_X = 14

const leafDimensions = (
  unit: DataflowUnit,
  compact: boolean
): { readonly width: number; readonly height: number } => {
  const inCount = unit.inputs?.length ?? 0
  const outCount = unit.outputs?.length ?? 0
  const maxPins = Math.max(inCount, outCount)
  const hasSubtitle = Boolean(unit.subtitle && unit.subtitle.trim().length > 0)
  const hasDatum = (unit.datum?.length ?? 0) > 0
  const baseWidth = compact ? 152 : 182
  const textHeight = 24 + (hasSubtitle ? 16 : 0) + (hasDatum ? 16 : 0)
  const pinHeight = maxPins > 0 ? maxPins * PIN_PITCH + 16 : 0
  const minHeight = compact ? 48 : 54
  return {
    width: baseWidth,
    height: Math.max(minHeight, textHeight + 12, pinHeight)
  }
}

const placeUnitPins = (
  unit: DataflowUnit,
  x: number,
  y: number,
  width: number,
  height: number,
  isContainer: boolean
): {
  readonly inputs: ReadonlyArray<DataflowPlacedPin>
  readonly outputs: ReadonlyArray<DataflowPlacedPin>
} => {
  const ins = unit.inputs ?? []
  const outs = unit.outputs ?? []
  const pinSpanTop = isContainer ? y + 17 : y + height / 2
  const placeSide = (
    pins: ReadonlyArray<DataflowPin>,
    direction: "input" | "output"
  ): ReadonlyArray<DataflowPlacedPin> => {
    const px = direction === "input" ? x : x + width
    if (pins.length === 0) return []
    if (pins.length === 1) {
      return [{ pin: pins[0]!, direction, x: px, y: pinSpanTop }]
    }
    const total = (pins.length - 1) * PIN_PITCH
    const startY = isContainer ? y + CONTAINER_HEADER_H + 8 : y + (height - total) / 2
    return pins.map((pin, idx) => ({
      pin,
      direction,
      x: px,
      y: startY + idx * PIN_PITCH
    }))
  }
  return {
    inputs: placeSide(ins, "input"),
    outputs: placeSide(outs, "output")
  }
}

const buildLinkPath = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  feedback: boolean,
  feedbackLaneOffset: number
): string => {
  if (feedback || x2 <= x1 + 8) {
    const loopY = Math.min(y1, y2) - 34 - feedbackLaneOffset * 18
    const outX = x1 + 26
    const inX = x2 - 26
    return [
      `M ${x1.toFixed(1)} ${y1.toFixed(1)}`,
      `C ${outX.toFixed(1)} ${y1.toFixed(1)}, ${outX.toFixed(1)} ${loopY.toFixed(1)}, ${((x1 + x2) / 2).toFixed(1)} ${loopY.toFixed(1)}`,
      `C ${inX.toFixed(1)} ${loopY.toFixed(1)}, ${inX.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
    ].join(" ")
  }
  const dx = Math.max(28, (x2 - x1) * 0.46)
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
}

interface CachedDataflowLayoutEntry {
  readonly unitsRef: ReadonlyArray<DataflowUnit>
  readonly linksRef: ReadonlyArray<DataflowLink>
  readonly positionsRef: DataflowGraphSpec["positions"]
  readonly unitsLen: number
  readonly linksLen: number
  readonly layout: DataflowGraphLayout
}

const dataflowLayoutCache = new WeakMap<DataflowGraphSpec, Map<string, CachedDataflowLayoutEntry>>()

/**
 * Computes a pure deterministic left-to-right layered DAG layout for a
 * `DataflowGraphSpec`, including nested composite containers (`parent`),
 * edge-mounted typed pins, and feedback return arcs.
 */
export const computeDataflowGraphLayout = (
  spec: DataflowGraphSpec,
  options: DataflowLayoutOptions = {}
): DataflowGraphLayout => {
  const compact = options.compact === true || (options.fitWidth !== undefined && options.fitWidth <= 560)
  if (spec.units.length === 0) {
    return { width: 0, height: 0, containers: [], units: [], allUnits: [], links: [] }
  }

  const cacheKey = `${compact ? 1 : 0}:${options.fitWidth ?? -1}`
  let byOpts = dataflowLayoutCache.get(spec)
  const hit = byOpts?.get(cacheKey)
  if (
    hit !== undefined &&
    hit.unitsRef === spec.units &&
    hit.linksRef === spec.links &&
    hit.positionsRef === spec.positions &&
    hit.unitsLen === spec.units.length &&
    hit.linksLen === spec.links.length
  ) {
    return hit.layout
  }

  const byId = new Map<string, DataflowUnit>()
  for (const unit of spec.units) byId.set(unit.id, unit)

  const childrenByParent = new Map<string, Array<DataflowUnit>>()
  const topLevel: Array<DataflowUnit> = []

  for (const unit of spec.units) {
    if (unit.parent !== undefined && unit.parent !== unit.id && byId.has(unit.parent)) {
      const list = childrenByParent.get(unit.parent) ?? []
      list.push(unit)
      childrenByParent.set(unit.parent, list)
    } else {
      topLevel.push(unit)
    }
  }

  // Map any unit id to its top-level representative for column computation.
  const topAncestorOf = (id: string): string => {
    let cur = id
    const seen = new Set<string>()
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      const u = byId.get(cur)
      if (!u || !u.parent || !byId.has(u.parent) || u.parent === cur) return cur
      cur = u.parent
    }
    return cur
  }

  const topIds = new Set(topLevel.map((u) => u.id))
  const incoming = new Map<string, Set<string>>()
  const outgoing = new Map<string, Set<string>>()
  for (const id of topIds) {
    incoming.set(id, new Set())
    outgoing.set(id, new Set())
  }

  for (const link of spec.links) {
    if (link.feedback === true) continue
    if (!byId.has(link.from.unitId) || !byId.has(link.to.unitId)) continue
    const fromTop = topAncestorOf(link.from.unitId)
    const toTop = topAncestorOf(link.to.unitId)
    if (fromTop === toTop || !topIds.has(fromTop) || !topIds.has(toTop)) continue
    outgoing.get(fromTop)!.add(toTop)
    incoming.get(toTop)!.add(fromTop)
  }

  // Assign columns via deterministic Kahn longest-path pass, respecting explicit `column` hints.
  const colOf = new Map<string, number>()
  const indeg = new Map<string, number>()
  for (const unit of topLevel) {
    indeg.set(unit.id, incoming.get(unit.id)!.size)
    if (unit.column !== undefined && Number.isFinite(unit.column)) {
      colOf.set(unit.id, Math.max(0, Math.floor(unit.column)))
    }
  }

  const queue: Array<string> = topLevel
    .filter((u) => (indeg.get(u.id) ?? 0) === 0)
    .map((u) => u.id)
  const visited = new Set<string>()
  let qHead = 0

  while (qHead < queue.length) {
    const id = queue[qHead]!
    qHead += 1
    if (visited.has(id)) continue
    visited.add(id)
    const unit = byId.get(id)!
    const baseCol = colOf.get(id) ?? (unit.kind === "source" ? 0 : 0)
    colOf.set(id, baseCol)
    for (const next of outgoing.get(id) ?? []) {
      const nextUnit = byId.get(next)!
      if (nextUnit.column === undefined) {
        colOf.set(next, Math.max(colOf.get(next) ?? 0, baseCol + 1))
      }
      const nextDeg = (indeg.get(next) ?? 1) - 1
      indeg.set(next, nextDeg)
      if (nextDeg <= 0 && !visited.has(next)) {
        queue.push(next)
      }
    }
  }

  // Any remaining nodes in cycles receive deterministic columns from their input order.
  for (const unit of topLevel) {
    if (!colOf.has(unit.id)) {
      const parentMax = [...(incoming.get(unit.id) ?? [])].reduce(
        (max, pred) => Math.max(max, colOf.get(pred) ?? 0),
        -1
      )
      colOf.set(unit.id, Math.max(0, parentMax + 1))
    }
  }

  // Precompute top-level box sizes (including nested child grids for composite units).
  interface BoxMeasure {
    readonly width: number
    readonly height: number
    readonly isContainer: boolean
    readonly childOffsets: ReadonlyArray<{
      readonly unit: DataflowUnit
      readonly dx: number
      readonly dy: number
      readonly width: number
      readonly height: number
    }>
  }

  const measures = new Map<string, BoxMeasure>()
  for (const unit of topLevel) {
    const children = childrenByParent.get(unit.id) ?? []
    const isContainer = children.length > 0 || unit.kind === "composite"
    if (children.length === 0) {
      const dim = leafDimensions(unit, compact)
      measures.set(unit.id, {
        width: dim.width,
        height: isContainer ? Math.max(dim.height, 64) : dim.height,
        isContainer,
        childOffsets: []
      })
      continue
    }

    const childDims = children.map((child) => ({
      unit: child,
      ...leafDimensions(child, true)
    }))
    const cols = children.length >= 5 && !compact ? 2 : 1
    const rowsPerCol = Math.ceil(children.length / cols)
    const colWidths: Array<number> = Array.from({ length: cols }, () => 0)
    const colHeights: Array<number> = Array.from({ length: cols }, () => 0)
    const offsets: Array<{
      readonly unit: DataflowUnit
      readonly dx: number
      readonly dy: number
      readonly width: number
      readonly height: number
    }> = []

    for (let c = 0; c < cols; c += 1) {
      const slice = childDims.slice(c * rowsPerCol, (c + 1) * rowsPerCol)
      for (const item of slice) {
        colWidths[c] = Math.max(colWidths[c]!, item.width)
      }
    }

    let cursorX = CONTAINER_PAD_X
    for (let c = 0; c < cols; c += 1) {
      const slice = childDims.slice(c * rowsPerCol, (c + 1) * rowsPerCol)
      let cursorY = CONTAINER_HEADER_H
      for (const item of slice) {
        offsets.push({
          unit: item.unit,
          dx: cursorX,
          dy: cursorY,
          width: colWidths[c]!,
          height: item.height
        })
        cursorY += item.height + CHILD_GAP_Y
      }
      colHeights[c] = slice.length > 0 ? cursorY - CHILD_GAP_Y : CONTAINER_HEADER_H
      cursorX += colWidths[c]! + CHILD_GAP_X
    }

    const totalW = Math.max(
      compact ? 176 : 210,
      colWidths.reduce((sum, w) => sum + w, 0) + CONTAINER_PAD_X * 2 + (cols - 1) * CHILD_GAP_X
    )
    const totalH = Math.max(CONTAINER_HEADER_H + 36, ...colHeights) + CONTAINER_PAD_BOTTOM
    measures.set(unit.id, {
      width: totalW,
      height: totalH,
      isContainer: true,
      childOffsets: offsets
    })
  }

  // Group top-level units by column index.
  const columns = new Map<number, Array<DataflowUnit>>()
  for (const unit of topLevel) {
    const c = colOf.get(unit.id) ?? 0
    const bucket = columns.get(c) ?? []
    bucket.push(unit)
    columns.set(c, bucket)
  }
  const sortedColKeys = [...columns.keys()].sort((a, b) => a - b)

  const padX = compact ? 20 : 32
  const hasFeedback = spec.links.some((l) => l.feedback === true)
  const padTop = hasFeedback ? 58 : compact ? 20 : 28
  const padBottom = compact ? 20 : 28
  const colGap = compact ? 48 : 82
  const rowGap = compact ? 14 : 18

  const colHeightMap = new Map<number, number>()
  const colWidthMap = new Map<number, number>()
  let maxColHeight = 0

  for (const c of sortedColKeys) {
    const items = columns.get(c)!
    let h = 0
    let w = 0
    for (let i = 0; i < items.length; i += 1) {
      const m = measures.get(items[i]!.id)!
      w = Math.max(w, m.width)
      h += m.height + (i > 0 ? rowGap : 0)
    }
    colWidthMap.set(c, w)
    colHeightMap.set(c, h)
    maxColHeight = Math.max(maxColHeight, h)
  }

  const placedById = new Map<string, DataflowPlacedUnit>()
  const containers: Array<DataflowPlacedUnit> = []
  const leafUnits: Array<DataflowPlacedUnit> = []

  let xCursor = padX
  for (const c of sortedColKeys) {
    const items = columns.get(c)!
    const colW = colWidthMap.get(c)!
    const colH = colHeightMap.get(c)!
    let yCursor = padTop + Math.max(0, (maxColHeight - colH) / 2)

    for (const unit of items) {
      const m = measures.get(unit.id)!
      const override = spec.positions?.[unit.id]
      const ux = override ? override.x : xCursor + (colW - m.width) / 2
      const uy = override ? override.y : yCursor
      const pins = placeUnitPins(unit, ux, uy, m.width, m.height, m.isContainer)
      const placed: DataflowPlacedUnit = {
        unit,
        x: ux,
        y: uy,
        width: m.width,
        height: m.height,
        column: c,
        isContainer: m.isContainer,
        parentId: null,
        childIds: m.childOffsets.map((o) => o.unit.id),
        inputs: pins.inputs,
        outputs: pins.outputs
      }
      placedById.set(unit.id, placed)
      if (m.isContainer) {
        containers.push(placed)
      } else {
        leafUnits.push(placed)
      }

      for (const child of m.childOffsets) {
        const childOverride = spec.positions?.[child.unit.id]
        const cx = childOverride ? childOverride.x : ux + child.dx
        const cy = childOverride ? childOverride.y : uy + child.dy
        const childPins = placeUnitPins(child.unit, cx, cy, child.width, child.height, false)
        const placedChild: DataflowPlacedUnit = {
          unit: child.unit,
          x: cx,
          y: cy,
          width: child.width,
          height: child.height,
          column: c,
          isContainer: false,
          parentId: unit.id,
          childIds: [],
          inputs: childPins.inputs,
          outputs: childPins.outputs
        }
        placedById.set(child.unit.id, placedChild)
        leafUnits.push(placedChild)
      }

      yCursor += m.height + rowGap
    }

    xCursor += colW + colGap
  }

  const allUnits: Array<DataflowPlacedUnit> = [...containers, ...leafUnits]

  // Place links using exact pin anchors (falling back to unit right/left center if pin id omitted).
  const placedLinks: Array<DataflowPlacedLink> = []
  let feedbackLane = 0
  for (const link of spec.links) {
    const fromUnit = placedById.get(link.from.unitId)
    const toUnit = placedById.get(link.to.unitId)
    if (!fromUnit || !toUnit) continue
    const fromPin = fromUnit.outputs.find((p) => p.pin.id === link.from.pinId)
    const toPin = toUnit.inputs.find((p) => p.pin.id === link.to.pinId)
    const fromX = fromPin ? fromPin.x : fromUnit.x + fromUnit.width
    const fromY = fromPin ? fromPin.y : fromUnit.y + (fromUnit.isContainer ? 17 : fromUnit.height / 2)
    const toX = toPin ? toPin.x : toUnit.x
    const toY = toPin ? toPin.y : toUnit.y + (toUnit.isContainer ? 17 : toUnit.height / 2)
    const isFeedback = link.feedback === true || toX <= fromX + 8
    const lane = isFeedback ? feedbackLane++ : 0
    const status = dataflowLinkStatusForRefs(link)
    const flowing = (link.flowRate ?? 0) > 0 && status !== "inactive" && status !== "blocked"
    placedLinks.push({
      link,
      status,
      fromX,
      fromY,
      toX,
      toY,
      d: buildLinkPath(fromX, fromY, toX, toY, isFeedback, lane),
      strokeWidth: dataflowFlowStrokeWidth(link.flowRate),
      flowing
    })
  }

  let maxX = 0
  let maxY = 0
  for (const u of allUnits) {
    maxX = Math.max(maxX, u.x + u.width)
    maxY = Math.max(maxY, u.y + u.height)
  }

  const computedLayout: DataflowGraphLayout = {
    width: Math.ceil(maxX + padX),
    height: Math.ceil(maxY + padBottom),
    containers,
    units: leafUnits,
    allUnits,
    links: placedLinks
  }
  if (byOpts === undefined) {
    byOpts = new Map()
    dataflowLayoutCache.set(spec, byOpts)
  }
  byOpts.set(cacheKey, {
    unitsRef: spec.units,
    linksRef: spec.links,
    positionsRef: spec.positions,
    unitsLen: spec.units.length,
    linksLen: spec.links.length,
    layout: computedLayout
  })
  return computedLayout
}

// ---------------------------------------------------------------------------
// Keyboard Navigation & Accessible List Mirror
// ---------------------------------------------------------------------------

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Escape"])

export const isDataflowGraphKey = (key: string): boolean => NAV_KEYS.has(key)

export const dataflowGraphPress = (
  state: DataflowGraphState,
  unitId: string
): DataflowGraphState => ({
  ...state,
  focusedId: unitId,
  selectedId: state.selectedId === unitId ? null : unitId
})

interface DataflowNavIndex {
  readonly byId: Map<string, DataflowPlacedUnit>
  readonly neighborsByUnit: Map<string, ReadonlyArray<DataflowPlacedUnit>>
}

const dataflowNavCache = new WeakMap<DataflowGraphLayout, DataflowNavIndex>()

const getDataflowNavIndex = (layout: DataflowGraphLayout): DataflowNavIndex => {
  const existing = dataflowNavCache.get(layout)
  if (existing !== undefined) return existing
  const byId = new Map<string, DataflowPlacedUnit>()
  for (const u of layout.allUnits) byId.set(u.unit.id, u)
  const neighborIdsByUnit = new Map<string, Set<string>>()
  for (const l of layout.links) {
    const a = l.link.from.unitId
    const b = l.link.to.unitId
    if (a === b) continue
    let setA = neighborIdsByUnit.get(a)
    if (setA === undefined) {
      setA = new Set()
      neighborIdsByUnit.set(a, setA)
    }
    setA.add(b)
    let setB = neighborIdsByUnit.get(b)
    if (setB === undefined) {
      setB = new Set()
      neighborIdsByUnit.set(b, setB)
    }
    setB.add(a)
  }
  const neighborsByUnit = new Map<string, ReadonlyArray<DataflowPlacedUnit>>()
  for (const [uid, ids] of neighborIdsByUnit) {
    const list: Array<DataflowPlacedUnit> = []
    for (const nid of ids) {
      const target = byId.get(nid)
      if (target !== undefined) list.push(target)
    }
    neighborsByUnit.set(uid, list)
  }
  const built: DataflowNavIndex = { byId, neighborsByUnit }
  dataflowNavCache.set(layout, built)
  return built
}

export const dataflowGraphKey = (
  layout: DataflowGraphLayout,
  state: DataflowGraphState,
  key: string
): DataflowGraphState => {
  if (layout.allUnits.length === 0) return state
  if (key === "Escape") {
    return state.selectedId === null ? state : { ...state, selectedId: null }
  }
  const nav = getDataflowNavIndex(layout)
  const currentId = state.focusedId ?? state.selectedId ?? layout.allUnits[0]!.unit.id
  const current = nav.byId.get(currentId) ?? layout.allUnits[0]!

  if (key === "Enter" || key === " ") {
    return dataflowGraphPress(state, current.unit.id)
  }

  const dxDir = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0
  const dyDir = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0
  if (dxDir === 0 && dyDir === 0) return state

  const cx = current.x + current.width / 2
  const cy = current.y + current.height / 2

  const pickBest = (candidates: ReadonlyArray<DataflowPlacedUnit>): string | undefined => {
    let bestId: string | undefined
    let bestScore = Number.POSITIVE_INFINITY
    for (const candidate of candidates) {
      if (candidate.unit.id === current.unit.id) continue
      const nx = candidate.x + candidate.width / 2
      const ny = candidate.y + candidate.height / 2
      const dx = nx - cx
      const dy = ny - cy
      const along = dx * dxDir + dy * dyDir
      if (along <= 1) continue
      const perp = Math.abs(dx * dyDir - dy * dxDir)
      const score = along + perp * 2.2
      if (score < bestScore) {
        bestScore = score
        bestId = candidate.unit.id
      }
    }
    return bestId
  }

  // Prefer directly linked units first when moving horizontally; fall back to any spatial neighbor.
  const linked = nav.neighborsByUnit.get(current.unit.id) ?? []
  const nextId =
    (dxDir !== 0 ? pickBest(linked) : undefined) ?? pickBest(layout.allUnits)

  return nextId === undefined ? state : { ...state, focusedId: nextId }
}

export const dataflowUnitStateLabel = (unit: DataflowUnit): string =>
  splineGraphStateLabel({
    id: unit.id,
    label: unit.label,
    ring: unit.ring,
    stateLabel: unit.stateLabel
  })

export interface DataflowGraphListItem {
  readonly id: string
  readonly label: string
  readonly stateLabel: string
  readonly parentLabel: string | null
  readonly level: number
  readonly connections: ReadonlyArray<string>
}

const dataflowListCache = new WeakMap<DataflowGraphLayout, ReadonlyArray<DataflowGraphListItem>>()

export const dataflowGraphList = (
  layout: DataflowGraphLayout
): ReadonlyArray<DataflowGraphListItem> => {
  const cached = dataflowListCache.get(layout)
  if (cached !== undefined) return cached

  const labels = new Map<string, string>()
  for (const u of layout.allUnits) {
    labels.set(u.unit.id, u.unit.label)
  }

  const connectionsByUnit = new Map<string, Set<string>>()
  for (const l of layout.links) {
    const fromId = l.link.from.unitId
    const toId = l.link.to.unitId
    const targetLabel = labels.get(toId)
    if (targetLabel !== undefined) {
      let fromSet = connectionsByUnit.get(fromId)
      if (fromSet === undefined) {
        fromSet = new Set()
        connectionsByUnit.set(fromId, fromSet)
      }
      fromSet.add(targetLabel)
    }
    const sourceLabel = labels.get(fromId)
    if (sourceLabel !== undefined) {
      let toSet = connectionsByUnit.get(toId)
      if (toSet === undefined) {
        toSet = new Set()
        connectionsByUnit.set(toId, toSet)
      }
      toSet.add(sourceLabel)
    }
  }

  const result = layout.allUnits.map((placed) => {
    const connSet = connectionsByUnit.get(placed.unit.id)
    return {
      id: placed.unit.id,
      label: placed.unit.label,
      stateLabel: dataflowUnitStateLabel(placed.unit),
      parentLabel: placed.parentId ? (labels.get(placed.parentId) ?? null) : null,
      level: placed.parentId ? 2 : 1,
      connections: connSet !== undefined ? [...connSet] : []
    }
  })
  dataflowListCache.set(layout, result)
  return result
}
