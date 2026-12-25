/**
 * Darklit v2 `DataflowGraph` (`@openagentsinc/ui`).
 *
 * Stateless `@effect/ui` 2D SVG renderer for Unit-inspired MIMO typed-pin
 * dataflow graphs (`openagents.dataflow-graph.v1`):
 *  - `#000000` void ground, `Inter Variable` with `tabular-nums`, `1px` hairlines
 *  - Nested composite unit containers (`parent`) + leaf units with edge-mounted typed pins
 *  - Evidence-bound cubic Bézier conduits + feedback return arcs (`flowRate > 0` only)
 *  - 15% focus dimming on selection (`DESIGN-BIBLE.md` Principle 12)
 *  - Keyboard arrow traversal (`dataflowGraphKey`), `Graph | List` toggle, SR outline
 *  - Layer-1 `DataflowGraphInspector` (`InspectorCard` <= 35 words + `Advanced` fold)
 */
import type { Html } from "effect/ui/html"
import {
  computeDataflowGraphLayout,
  DATAFLOW_FIND_ABOVE,
  DATAFLOW_PIN_RADIUS,
  dataflowGraphKey,
  dataflowGraphList,
  dataflowGraphPress,
  dataflowUnitStateLabel,
  isDataflowGraphKey,
  type DataflowGraphLayout,
  type DataflowGraphSpec,
  type DataflowGraphState,
  type DataflowLinkStatus,
  type DataflowPlacedLink,
  type DataflowPlacedUnit,
  type DataflowRing,
  type DataflowUnit
} from "./DataflowGraphCore.ts"
import { GlyphTile } from "./GlyphTile.ts"
import {
  GPU_GRAPH_LAYER_THRESHOLD,
  GPU_GRAPH_MAX_INSTANCES,
  GPU_GRAPH_MAX_NODES,
  GRAPH_INSTANCE_FLOATS,
  GpuGraphLayer,
  graphToneToCode,
  type GraphBoxInput,
  type GraphEdgeInput,
  type GraphNodeInput,
  type GraphToneName,
  type PackedGraphInstances,
  packGraphInstances,
  shouldUseGpuGraphLayer
} from "./gpu/GpuGraphLayer.ts"
import { Input } from "./Input.ts"
import type { RingGlyphOptions } from "./RingGlyph.ts"
import { Row, RowList } from "./Row.ts"
import {
  SplineGraphInspector,
  type SplineGraphInspectorDetail,
  type SplineGraphInspectorMenuItem,
  type SplineGraphInspectorOptions
} from "./SplineGraph.ts"
import type { UiSlot } from "./types.ts"

export * from "./DataflowGraphCore.ts"

// ---------------------------------------------------------------------------
// Ring & Token Helpers
// ---------------------------------------------------------------------------

const ringStrokeVar = (ring: DataflowRing | undefined): string => {
  switch (ring ?? "idle") {
    case "ok":
      return "var(--_sem-ok)"
    case "alert":
      return "var(--_sem-alert)"
    case "warn":
      return "var(--_sem-warn)"
    case "info":
      return "var(--_sem-info)"
    case "current":
    case "working":
      return "var(--_ink-primary)"
    case "idle":
      return "var(--_ink-faint)"
  }
}

const linkStrokeVar = (status: DataflowLinkStatus): string => {
  switch (status) {
    case "evidence_backed":
      return "var(--_sem-ok)"
    case "active":
      return "var(--_ink-primary)"
    case "warn":
      return "var(--_sem-warn)"
    case "blocked":
      return "var(--_sem-alert)"
    case "inactive":
      return "var(--_hairline-strong)"
  }
}

const unitRingTone = (ring: DataflowRing | undefined, highlighted: boolean): GraphToneName => {
  if (highlighted) return "accent"
  switch (ring ?? "idle") {
    case "ok":
      return "ok"
    case "alert":
      return "alert"
    case "warn":
      return "warn"
    case "info":
      return "info"
    case "current":
    case "working":
      return "primary"
    case "idle":
      return "muted"
  }
}

const linkStatusTone = (status: DataflowLinkStatus): GraphToneName => {
  switch (status) {
    case "evidence_backed":
      return "ok"
    case "active":
      return "primary"
    case "warn":
      return "warn"
    case "blocked":
      return "alert"
    case "inactive":
      return "faint"
  }
}

const ringOptionsOf = (unit: DataflowUnit, decorative: boolean): RingGlyphOptions => {
  const size = 10
  const label = decorative ? undefined : dataflowUnitStateLabel(unit)
  switch (unit.ring ?? "idle") {
    case "idle":
      return { state: "idle", size, decorative, label }
    case "working":
      return { state: "working", size, decorative, label }
    case "current":
      return { state: "active", activeForm: "ring", size, decorative, label }
    case "ok":
      return { state: "semantic", tone: "ok", size, decorative, label }
    case "alert":
      return { state: "semantic", tone: "alert", size, decorative, label }
    case "warn":
      return { state: "semantic", tone: "warn", size, decorative, label }
    case "info":
      return { state: "semantic", tone: "info", size, decorative, label }
  }
}

export const dataflowInspectorRing = (unit: DataflowUnit): RingGlyphOptions =>
  ringOptionsOf(unit, false)

const formatDatumLine = (unit: DataflowUnit): string | null => {
  const first = unit.datum?.[0]
  if (!first) return null
  const val = String(first.value)
  return first.unit ? `${first.label} ${val} ${first.unit}` : `${first.label} ${val}`
}

const truncateLabel = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : `${text.slice(0, Math.max(1, maxChars - 1))}…`

const windowedGraphSlice = <T>(
  items: ReadonlyArray<T>,
  getId: (item: T) => string,
  primaryId: string | null,
  secondaryId: string | null,
  limit: number
): ReadonlyArray<T> => {
  if (items.length <= limit) return items
  const anchorId = primaryId ?? secondaryId
  let anchorIdx = 0
  if (anchorId !== null) {
    for (let i = 0; i < items.length; i += 1) {
      if (getId(items[i]!) === anchorId) {
        anchorIdx = i
        break
      }
    }
  }
  const start = Math.max(0, Math.min(items.length - limit, anchorIdx - Math.floor(limit / 2)))
  const end = start + limit
  const slice = items.slice(start, end)
  const extraId = primaryId !== null && secondaryId !== null && primaryId !== secondaryId ? secondaryId : null
  if (extraId === null) return slice
  let extraIdx = -1
  for (let i = 0; i < items.length; i += 1) {
    if (getId(items[i]!) === extraId) {
      extraIdx = i
      break
    }
  }
  if (extraIdx < 0 || (extraIdx >= start && extraIdx < end)) return slice
  const extraItem = items[extraIdx]!
  if (extraIdx < start) {
    return [extraItem, ...slice.slice(0, Math.max(0, limit - 1))]
  }
  return [...slice.slice(slice.length === limit ? 1 : 0), extraItem]
}

interface DataflowGpuLayoutCache {
  readonly placedById: Map<string, DataflowPlacedUnit>
  readonly unitIdxById: Map<string, number>
  readonly incidentLinkIndicesByUnit: Map<string, ReadonlyArray<number>>
  readonly baseNodes: ReadonlyArray<GraphNodeInput>
  readonly basePacked: PackedGraphInstances
  readonly boxCount: number
  readonly edgeSegStart: number
  readonly edgeSegLinkIdx: Int32Array
  readonly pinStart: number
  readonly pinUnitIdx: Int32Array
  readonly nodeStart: number
  readonly workBuffers: [Float32Array, Float32Array]
  bufToggle: number
}

const dataflowGpuCacheMap = new WeakMap<DataflowGraphLayout, DataflowGpuLayoutCache>()

const getDataflowGpuLayoutCache = (
  layout: DataflowGraphLayout,
  useGpu: boolean
): DataflowGpuLayoutCache => {
  const existing = dataflowGpuCacheMap.get(layout)
  if (existing !== undefined && (!useGpu || existing.baseNodes.length > 0 || layout.allUnits.length === 0)) {
    return existing
  }

  const placedById = new Map<string, DataflowPlacedUnit>()
  const unitIdxById = new Map<string, number>()
  layout.allUnits.forEach((u, idx) => {
    placedById.set(u.unit.id, u)
    unitIdxById.set(u.unit.id, idx)
  })

  const incidentMutable = new Map<string, Array<number>>()
  layout.links.forEach((l, linkIdx) => {
    const a = l.link.from.unitId
    const b = l.link.to.unitId
    let listA = incidentMutable.get(a)
    if (listA === undefined) {
      listA = []
      incidentMutable.set(a, listA)
    }
    listA.push(linkIdx)
    if (b !== a) {
      let listB = incidentMutable.get(b)
      if (listB === undefined) {
        listB = []
        incidentMutable.set(b, listB)
      }
      listB.push(linkIdx)
    }
  })

  if (!useGpu) {
    const light: DataflowGpuLayoutCache = {
      placedById,
      unitIdxById,
      incidentLinkIndicesByUnit: incidentMutable,
      baseNodes: [],
      basePacked: packGraphInstances([]),
      boxCount: 0,
      edgeSegStart: 0,
      edgeSegLinkIdx: new Int32Array(0),
      pinStart: 0,
      pinUnitIdx: new Int32Array(0),
      nodeStart: 0,
      workBuffers: [new Float32Array(0), new Float32Array(0)],
      bufToggle: 0
    }
    dataflowGpuCacheMap.set(layout, light)
    return light
  }

  const cappedUnits =
    layout.allUnits.length > GPU_GRAPH_MAX_NODES
      ? layout.allUnits.slice(0, GPU_GRAPH_MAX_NODES)
      : layout.allUnits
  const maxNonNode = Math.max(0, GPU_GRAPH_MAX_INSTANCES - cappedUnits.length)

  const baseBoxes: Array<GraphBoxInput> = cappedUnits.map((placed) => ({
    id: placed.unit.id,
    x: placed.x,
    y: placed.y,
    width: placed.width,
    height: placed.height,
    cornerRadius: placed.isContainer ? 12 : 8,
    isContainer: placed.isContainer,
    tone: placed.isContainer ? "faint" : unitRingTone(placed.unit.ring, false),
    strokeWidth: 1.1,
    dimmed: false
  }))

  const cappedLinks =
    layout.links.length > GPU_GRAPH_MAX_NODES * 2
      ? layout.links.slice(0, GPU_GRAPH_MAX_NODES * 2)
      : layout.links
  const baseEdges: Array<GraphEdgeInput> = cappedLinks.map((placedLink) => ({
    id: placedLink.link.id,
    d: placedLink.d,
    tone: linkStatusTone(placedLink.status),
    strokeWidth: placedLink.strokeWidth,
    flowing: placedLink.flowing,
    dashed: placedLink.link.feedback === true,
    dimmed: false
  }))

  const basePins: Array<GraphNodeInput> = []
  const pinUnitOwners: Array<number> = []
  const maxPinBudget = Math.max(0, maxNonNode - baseBoxes.length - baseEdges.length * 2)
  for (let uIdx = 0; uIdx < cappedUnits.length && basePins.length < maxPinBudget; uIdx += 1) {
    const placed = cappedUnits[uIdx]!
    for (const p of placed.inputs) {
      if (basePins.length >= maxPinBudget) break
      basePins.push({
        id: `pin-${placed.unit.id}-in-${p.pin.id}`,
        x: p.x,
        y: p.y,
        radius: DATAFLOW_PIN_RADIUS,
        tone: p.pin.writable === true ? "warn" : "muted",
        strokeWidth: p.pin.writable === true ? 1.5 : 1.15,
        interactive: false
      })
      pinUnitOwners.push(uIdx)
    }
    for (const p of placed.outputs) {
      if (basePins.length >= maxPinBudget) break
      basePins.push({
        id: `pin-${placed.unit.id}-out-${p.pin.id}`,
        x: p.x,
        y: p.y,
        radius: DATAFLOW_PIN_RADIUS,
        tone: p.pin.writable === true ? "warn" : "muted",
        strokeWidth: p.pin.writable === true ? 1.5 : 1.15,
        interactive: false
      })
      pinUnitOwners.push(uIdx)
    }
  }

  const baseNodes: Array<GraphNodeInput> = cappedUnits.map((placed) => {
    const hasSub = Boolean(placed.unit.subtitle || formatDatumLine(placed.unit))
    const ringY = placed.isContainer
      ? placed.y + 17
      : hasSub
        ? placed.y + 18
        : placed.y + placed.height / 2
    return {
      id: placed.unit.id,
      x: placed.x + (placed.isContainer ? 16 : 15),
      y: ringY,
      radius: 4.5,
      kind: placed.unit.ring === "current" ? "dot" : "ring",
      working: placed.unit.ring === "working",
      tone: unitRingTone(placed.unit.ring, false),
      strokeWidth: 1.4,
      hitX: placed.x,
      hitY: placed.y,
      hitWidth: placed.width,
      hitHeight: placed.height
    }
  })

  const basePacked = packGraphInstances({
    nodes: baseNodes,
    pins: basePins,
    edges: baseEdges,
    boxes: baseBoxes
  })

  // Map each emitted cubic segment in basePacked back to its link index for O(E) dimming
  const edgeSegStart = basePacked.boxCount
  const edgeSegLinkIdx = new Int32Array(basePacked.edgeSegmentCount)
  let segCursor = 0
  for (let lIdx = 0; lIdx < cappedLinks.length && segCursor < basePacked.edgeSegmentCount; lIdx += 1) {
    const d = cappedLinks[lIdx]!.d
    let cubicCount = 0
    for (let ci = 0; ci < d.length; ci += 1) {
      const ch = d.charCodeAt(ci)
      if (ch === 67 || ch === 99) cubicCount += 1
    }
    const segs = Math.max(1, cubicCount)
    for (let s = 0; s < segs && segCursor < basePacked.edgeSegmentCount; s += 1) {
      edgeSegLinkIdx[segCursor] = lIdx
      segCursor += 1
    }
  }

  const pinStart = edgeSegStart + basePacked.edgeSegmentCount
  const nodeStart = basePacked.instanceCount - basePacked.nodeCount
  const emittedPinCount = Math.max(0, nodeStart - pinStart)
  const pinUnitIdx = new Int32Array(emittedPinCount)
  for (let i = 0; i < emittedPinCount; i += 1) {
    pinUnitIdx[i] = pinUnitOwners[i] ?? 0
  }

  const len = basePacked.buffer.length
  const full: DataflowGpuLayoutCache = {
    placedById,
    unitIdxById,
    incidentLinkIndicesByUnit: incidentMutable,
    baseNodes,
    basePacked,
    boxCount: basePacked.boxCount,
    edgeSegStart,
    edgeSegLinkIdx,
    pinStart,
    pinUnitIdx,
    nodeStart,
    workBuffers: [new Float32Array(len), new Float32Array(len)],
    bufToggle: 0
  }
  dataflowGpuCacheMap.set(layout, full)
  return full
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface DataflowGraphOptions<Msg, R = never> {
  /** Accessible name of the graph, e.g. `Network dataflow`, `Workflow`. */
  readonly label: string
  readonly spec: DataflowGraphSpec
  readonly state: DataflowGraphState
  readonly onState: (state: DataflowGraphState) => Msg
  /** Optional custom unit click hook (e.g. syncing an external page selection). */
  readonly onSelectUnit?: ((unitId: string | null) => Msg) | undefined
  readonly compact?: boolean | undefined
  readonly fitWidth?: number | undefined
  /** Optional external highlight set (non-members dim to 15% when set). */
  readonly highlightedUnitIds?: ReadonlySet<string> | undefined
  /** Show the Graph/List toggle button in the top-right corner (default: true when > 8 units). */
  readonly allowListToggle?: boolean | undefined
  /** Optional Layer-1 `DataflowGraphInspector` shown when a unit is selected. */
  readonly inspector?: UiSlot<Msg, R> | undefined
  /** Optional top-right corner controls rendered beside the view toggle. */
  readonly corner?: UiSlot<Msg, R> | undefined
  /** Explicit `data-testid` for the inner `<svg>` element. */
  readonly svgTestId?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const DataflowGraph = <Msg, R = never>(
  h: Html.H<Msg>,
  options: DataflowGraphOptions<Msg, R>
) => {
  const layout = computeDataflowGraphLayout(options.spec, {
    compact: options.compact,
    fitWidth: options.fitWidth
  })
  const useGpu = shouldUseGpuGraphLayer(layout.allUnits.length)
  const gpuCache = getDataflowGpuLayoutCache(layout, useGpu)
  const state = options.state
  const prefix = options.testId ?? "dataflow"
  const unitDomId = (id: string) => `${prefix}-unit-${id}`
  const selectedUnit =
    state.selectedId !== null ? (gpuCache.placedById.get(state.selectedId) ?? null) : null
  const selectedId = selectedUnit?.unit.id ?? null
  const focusedId =
    state.focusedId !== null && gpuCache.placedById.has(state.focusedId)
      ? state.focusedId
      : null

  const findOffered = layout.allUnits.length > DATAFLOW_FIND_ABOVE
  const listOffered =
    options.allowListToggle === true ||
    (options.allowListToggle !== false && (layout.allUnits.length > 8 || state.view === "list"))
  const view = state.view
  const query = findOffered ? (state.query ?? "").trim().toLowerCase() : ""
  const listed =
    query.length === 0
      ? layout.allUnits
      : layout.allUnits.filter(
          (u) =>
            u.unit.label.toLowerCase().includes(query) ||
            (u.unit.subtitle ?? "").toLowerCase().includes(query)
        )
  const items = dataflowGraphList(layout)

  // Compute focus neighborhood for 15% dimming (DESIGN-BIBLE Principle 12) in O(degree).
  const hasSelection = selectedId !== null
  const hasExternalHighlight =
    options.highlightedUnitIds !== undefined && options.highlightedUnitIds.size > 0
  const nearUnits = new Set<string>()
  const nearLinkIndices = new Set<number>()
  const nearLinks = new Set<string>()

  if (selectedId !== null) {
    nearUnits.add(selectedId)
    const sel = selectedUnit!
    if (sel.parentId) nearUnits.add(sel.parentId)
    for (const cid of sel.childIds) nearUnits.add(cid)
    const directFocus = [...nearUnits]
    for (const fid of directFocus) {
      const inc = gpuCache.incidentLinkIndicesByUnit.get(fid)
      if (inc === undefined) continue
      for (const linkIdx of inc) {
        const placedLink = layout.links[linkIdx]
        if (placedLink === undefined) continue
        nearLinkIndices.add(linkIdx)
        nearLinks.add(placedLink.link.id)
        nearUnits.add(placedLink.link.from.unitId)
        nearUnits.add(placedLink.link.to.unitId)
      }
    }
  }

  const isUnitNear = (id: string): boolean => {
    if (hasSelection) return nearUnits.has(id)
    if (hasExternalHighlight) return options.highlightedUnitIds!.has(id)
    return true
  }

  const isLinkNear = (placed: DataflowPlacedLink): boolean => {
    if (hasSelection) return nearLinks.has(placed.link.id)
    if (hasExternalHighlight) {
      return (
        options.highlightedUnitIds!.has(placed.link.from.unitId) ||
        options.highlightedUnitIds!.has(placed.link.to.unitId)
      )
    }
    return true
  }

  const emitSelect = (unitId: string): Msg => {
    if (options.onSelectUnit !== undefined) {
      return options.onSelectUnit(selectedId === unitId ? null : unitId)
    }
    return options.onState(dataflowGraphPress(state, unitId))
  }

  const renderStatusRingSvg = (placed: DataflowPlacedUnit, cx: number, cy: number) => {
    const stroke = ringStrokeVar(placed.unit.ring)
    const isWorking = placed.unit.ring === "working"
    const isCurrent = placed.unit.ring === "current"
    if (isWorking) {
      return h.circle.class("oa-dataflow-ring-working").attrs({
        cx: cx.toFixed(1),
        cy: cy.toFixed(1),
        r: "4.5",
        fill: "none",
        stroke,
        "stroke-width": "1.4",
        "stroke-dasharray": "18 10"
      })
    }
    return h.circle.attrs({
      cx: cx.toFixed(1),
      cy: cy.toFixed(1),
      r: "4.5",
      fill: isCurrent ? stroke : "none",
      stroke,
      "stroke-width": "1.35"
    })
  }

  const renderPins = (placed: DataflowPlacedUnit) => {
    const allPins = [...placed.inputs, ...placed.outputs]
    return allPins.map((p) =>
      h.g
        .key(`pin-${placed.unit.id}-${p.direction}-${p.pin.id}`)
        .class("oa-dataflow-pin")
        .attrs({
          "data-direction": p.direction,
          "data-pin": p.pin.id,
          "data-pin-type": p.pin.type,
          "data-writable": p.pin.writable === true ? "true" : undefined,
          "aria-label": `${p.pin.name} (${p.pin.type})`
        })
        .children(
          h.circle.attrs({
            cx: p.x.toFixed(1),
            cy: p.y.toFixed(1),
            r: String(DATAFLOW_PIN_RADIUS),
            fill: "var(--_void)",
            stroke:
              p.pin.writable === true ? "var(--_sem-warn)" : "var(--_ink-muted)",
            "stroke-width": p.pin.writable === true ? "1.5" : "1.15"
          })
        )
    )
  }

  const renderContainer = (placed: DataflowPlacedUnit) => {
    const near = isUnitNear(placed.unit.id)
    const isSelected = selectedId === placed.unit.id
    const isFocused = focusedId === placed.unit.id
    const datumText = formatDatumLine(placed.unit)
    return h.g
      .key(`container-${placed.unit.id}`)
      .class("oa-dataflow-container")
      .attrs({
        id: unitDomId(placed.unit.id),
        role: "button",
        tabindex: "0",
        "aria-label": `${placed.unit.label}, ${dataflowUnitStateLabel(placed.unit)}`,
        "aria-pressed": isSelected ? "true" : "false",
        "data-selected": isSelected ? "true" : undefined,
        "data-focused": isFocused ? "true" : undefined,
        "data-near": near ? "true" : "false",
        "data-testid": placed.unit.testId ?? unitDomId(placed.unit.id)
      })
      .on("click", () => emitSelect(placed.unit.id))
      .children(
        h.rect.class("oa-dataflow-container-box").attrs({
          x: placed.x.toFixed(1),
          y: placed.y.toFixed(1),
          width: placed.width.toFixed(1),
          height: placed.height.toFixed(1),
          rx: "12"
        }),
        renderStatusRingSvg(placed, placed.x + 16, placed.y + 17),
        h.svgText.class("oa-dataflow-container-label").attrs({
          x: (placed.x + 28).toFixed(1),
          y: (placed.y + 21).toFixed(1)
        }).children(truncateLabel(placed.unit.label, 24)),
        datumText !== null
          ? h.svgText.class("oa-dataflow-container-datum").attrs({
              x: (placed.x + placed.width - 12).toFixed(1),
              y: (placed.y + 21).toFixed(1),
              "text-anchor": "end"
            }).children(truncateLabel(datumText, 18))
          : null,
        ...renderPins(placed)
      )
  }

  const renderLeafUnit = (placed: DataflowPlacedUnit) => {
    const near = isUnitNear(placed.unit.id)
    const isSelected = selectedId === placed.unit.id
    const isFocused = focusedId === placed.unit.id
    const datumText = formatDatumLine(placed.unit)
    const maxChars = options.compact ? 17 : 21
    const subLine = placed.unit.subtitle ?? datumText
    const thirdLine = placed.unit.subtitle !== undefined && datumText !== null ? datumText : null
    const titleY = subLine ? placed.y + 22 : placed.y + placed.height / 2 + 4

    return h.g
      .key(`unit-${placed.unit.id}`)
      .class("oa-dataflow-unit")
      .attrs({
        id: unitDomId(placed.unit.id),
        role: "button",
        tabindex: "0",
        "aria-label": `${placed.unit.label}, ${dataflowUnitStateLabel(placed.unit)}`,
        "aria-pressed": isSelected ? "true" : "false",
        "data-kind": placed.unit.kind ?? "process",
        "data-ring": placed.unit.ring ?? "idle",
        "data-selected": isSelected ? "true" : undefined,
        "data-focused": isFocused ? "true" : undefined,
        "data-near": near ? "true" : "false",
        "data-testid": placed.unit.testId ?? unitDomId(placed.unit.id)
      })
      .on("click", () => emitSelect(placed.unit.id))
      .children(
        h.rect.class("oa-dataflow-unit-box").attrs({
          x: placed.x.toFixed(1),
          y: placed.y.toFixed(1),
          width: placed.width.toFixed(1),
          height: placed.height.toFixed(1),
          rx: "8"
        }),
        renderStatusRingSvg(placed, placed.x + 15, titleY - 4),
        h.svgText.class("oa-dataflow-unit-label").attrs({
          x: (placed.x + 27).toFixed(1),
          y: titleY.toFixed(1)
        }).children(truncateLabel(placed.unit.label, maxChars)),
        subLine !== null
          ? h.svgText.class("oa-dataflow-unit-sub").attrs({
              x: (placed.x + 27).toFixed(1),
              y: (titleY + 15).toFixed(1)
            }).children(truncateLabel(subLine, maxChars + 3))
          : null,
        thirdLine !== null
          ? h.svgText.class("oa-dataflow-unit-datum").attrs({
              x: (placed.x + 27).toFixed(1),
              y: (titleY + 30).toFixed(1)
            }).children(truncateLabel(thirdLine, maxChars + 3))
          : null,
        ...renderPins(placed)
      )
  }

  const listedSlice = useGpu
    ? windowedGraphSlice(listed, (u) => u.unit.id, focusedId, selectedId, GPU_GRAPH_LAYER_THRESHOLD)
    : listed
  const outlineItems = useGpu
    ? windowedGraphSlice(items, (it) => it.id, focusedId, selectedId, GPU_GRAPH_LAYER_THRESHOLD)
    : items

  let activeGpuPacked: PackedGraphInstances = gpuCache.basePacked
  if (useGpu) {
    const needsDynamicPatch =
      hasSelection || hasExternalHighlight || focusedId !== null || selectedId !== null
    if (needsDynamicPatch) {
      gpuCache.bufToggle = gpuCache.bufToggle === 0 ? 1 : 0
      const work = gpuCache.workBuffers[gpuCache.bufToggle]!
      work.set(gpuCache.basePacked.buffer)

      if (hasSelection || hasExternalHighlight) {
        const cappedCount = gpuCache.baseNodes.length
        for (let uIdx = 0; uIdx < cappedCount; uIdx += 1) {
          const uid = gpuCache.baseNodes[uIdx]!.id
          if (!isUnitNear(uid)) {
            if (uIdx < gpuCache.boxCount) {
              work[uIdx * GRAPH_INSTANCE_FLOATS + 11] = 0.15
            }
            work[(gpuCache.nodeStart + uIdx) * GRAPH_INSTANCE_FLOATS + 11] = 0.15
          }
        }
        const segCount = gpuCache.edgeSegLinkIdx.length
        for (let s = 0; s < segCount; s += 1) {
          const linkIdx = gpuCache.edgeSegLinkIdx[s]!
          const nearEdge = hasSelection
            ? nearLinkIndices.has(linkIdx)
            : isLinkNear(layout.links[linkIdx]!)
          if (!nearEdge) {
            work[(gpuCache.edgeSegStart + s) * GRAPH_INSTANCE_FLOATS + 11] = 0.15
          }
        }
        const pinCount = gpuCache.pinUnitIdx.length
        for (let p = 0; p < pinCount; p += 1) {
          const ownerIdx = gpuCache.pinUnitIdx[p]!
          const uid = gpuCache.baseNodes[ownerIdx]?.id
          if (uid !== undefined && !isUnitNear(uid)) {
            work[(gpuCache.pinStart + p) * GRAPH_INSTANCE_FLOATS + 11] = 0.15
          }
        }
      }

      const highlightAccent = (uid: string | null) => {
        if (uid === null) return
        const uIdx = gpuCache.unitIdxById.get(uid)
        if (uIdx === undefined || uIdx >= gpuCache.baseNodes.length) return
        const accentTone = graphToneToCode("accent")
        if (uIdx < gpuCache.boxCount) {
          const boxBase = uIdx * GRAPH_INSTANCE_FLOATS
          work[boxBase + 9] = accentTone
          work[boxBase + 10] = 1.65
        }
        const nodeBase = (gpuCache.nodeStart + uIdx) * GRAPH_INSTANCE_FLOATS
        work[nodeBase + 9] = accentTone
        work[nodeBase + 10] = 1.8
      }
      highlightAccent(focusedId)
      highlightAccent(selectedId)

      activeGpuPacked = {
        ...gpuCache.basePacked,
        buffer: work
      }
    }
  }

  const gpuOverlayUnits: ReadonlyArray<DataflowPlacedUnit> = (() => {
    if (!useGpu || layout.allUnits.length === 0) return []
    if (layout.allUnits.length <= 256) return layout.allUnits
    const pickedIds = new Set<string>()
    const overlay: Array<DataflowPlacedUnit> = []
    const pushUnit = (u: DataflowPlacedUnit | undefined) => {
      if (u === undefined || pickedIds.has(u.unit.id)) return
      pickedIds.add(u.unit.id)
      overlay.push(u)
    }
    pushUnit(layout.allUnits[0])
    if (focusedId !== null) pushUnit(gpuCache.placedById.get(focusedId))
    if (selectedId !== null) pushUnit(gpuCache.placedById.get(selectedId))
    if (selectedId !== null) {
      let nearAdded = 0
      for (const nid of nearUnits) {
        if (nearAdded >= 12) break
        pushUnit(gpuCache.placedById.get(nid))
        nearAdded += 1
      }
    }
    const anchorIdx =
      (focusedId !== null ? gpuCache.unitIdxById.get(focusedId) : undefined) ??
      (selectedId !== null ? gpuCache.unitIdxById.get(selectedId) : undefined) ??
      0
    const winStart = Math.max(0, Math.min(layout.allUnits.length - 32, anchorIdx - 16))
    const winEnd = Math.min(layout.allUnits.length, winStart + 32)
    for (let i = winStart; i < winEnd; i += 1) {
      pushUnit(layout.allUnits[i])
    }
    return overlay
  })()

  const canvas = h.div
    .class("oa-dataflow-canvas")
    .attrs({
      tabindex: "0",
      role: "group",
      "aria-label": options.label,
      "aria-activedescendant": focusedId !== null ? unitDomId(focusedId) : undefined,
      "data-testid": `${prefix}-canvas`
    })
    .on("keydown", (event) => {
      const ke = event as unknown as {
        readonly key: string
        readonly preventDefault?: (() => void) | undefined
      }
      if (!isDataflowGraphKey(ke.key)) return undefined
      ke.preventDefault?.()
      const next = dataflowGraphKey(layout, state, ke.key)
      if (
        options.onSelectUnit !== undefined &&
        next.selectedId !== state.selectedId
      ) {
        return options.onSelectUnit(next.selectedId)
      }
      return options.onState(next)
    })
    .children(
      layout.allUnits.length === 0
        ? h.p.class("oa-dataflow-empty").children("Empty")
        : useGpu
          ? h.div
              .class("oa-dataflow-gpu-sheet")
              .style({
                position: "relative",
                width: `${layout.width}px`,
                height: `${layout.height}px`
              })
              .children(
                GpuGraphLayer(h, {
                  key: `${prefix}-gpu`,
                  width: layout.width,
                  height: layout.height,
                  nodes: gpuCache.baseNodes,
                  packed: activeGpuPacked,
                  selectionActive: hasSelection || hasExternalHighlight,
                  onSelectNode: (unitId) => emitSelect(unitId),
                  testId: `${prefix}-gpu-layer`
                }),
                h.svg
                  .class("oa-dataflow-svg oa-dataflow-svg-overlay")
                  .style({
                    position: "relative",
                    pointerEvents: "none"
                  })
                  .attrs({
                    viewBox: `0 0 ${layout.width} ${layout.height}`,
                    role: "img",
                    "aria-label": options.label,
                    "data-testid": options.svgTestId ?? `${prefix}-svg`
                  })
                  .children(
                    ...gpuOverlayUnits.map((u) =>
                      u.isContainer ? renderContainer(u) : renderLeafUnit(u)
                    )
                  )
              )
          : h.svg
              .class("oa-dataflow-svg")
              .attrs({
                viewBox: `0 0 ${layout.width} ${layout.height}`,
                role: "img",
                "aria-label": options.label,
                "data-testid": options.svgTestId ?? `${prefix}-svg`
              })
              .children(
                // 1. Nested composite unit containers
                ...layout.containers.map(renderContainer),
                // 2. Typed links & feedback loops
                ...layout.links.map((placedLink) => {
                  const near = isLinkNear(placedLink)
                  return h.path
                    .key(`link-${placedLink.link.id}`)
                    .class(
                      placedLink.flowing
                        ? "oa-dataflow-link oa-dataflow-link-flowing"
                        : "oa-dataflow-link"
                    )
                    .attrs({
                      d: placedLink.d,
                      fill: "none",
                      stroke: linkStrokeVar(placedLink.status),
                      "stroke-width": placedLink.strokeWidth.toFixed(2),
                      "stroke-dasharray": placedLink.flowing
                        ? "6 6"
                        : placedLink.link.feedback === true
                          ? "3 4"
                          : undefined,
                      "data-status": placedLink.status,
                      "data-feedback": placedLink.link.feedback === true ? "true" : undefined,
                      "data-near": near ? "true" : "false",
                      "data-testid": `${prefix}-link-${placedLink.link.id}`
                    })
                }),
                // 3. Leaf units & edge pins
                ...layout.units.map(renderLeafUnit)
              )
    )

  const listRows = RowList(h, {
    label: options.label,
    children: listedSlice.map((placed) =>
      Row(h, {
        key: `list-${placed.unit.id}`,
        ring: ringOptionsOf(placed.unit, true),
        pair: {
          primary: placed.unit.label,
          muted:
            placed.unit.subtitle ??
            formatDatumLine(placed.unit) ??
            dataflowUnitStateLabel(placed.unit)
        },
        size: "nav",
        selected: selectedId === placed.unit.id,
        onSelect: emitSelect(placed.unit.id),
        testId: `${prefix}-list-${placed.unit.id}`
      })
    )
  }) as unknown as UiSlot<Msg, never>

  const list = h.div
    .class("oa-dataflow-list")
    .attrs({ "data-testid": `${prefix}-list` })
    .children(
      findOffered
        ? (Input(h, {
            value: state.query ?? "",
            placeholder: "Filter",
            size: "sm",
            variant: "outline",
            attrs: { "data-testid": `${prefix}-filter` },
            onInput: (value) => options.onState({ ...state, query: value })
          }) as unknown as UiSlot<Msg, never>)
        : null,
      listed.length === 0 ? h.p.class("oa-dataflow-empty").children("None") : listRows
    )

  const viewToggle = GlyphTile(h, {
    icon: view === "list" ? "rings" : "rows",
    label: view === "list" ? "Graph" : "List",
    size: "dock",
    onPress: options.onState({ ...state, view: view === "list" ? "graph" : "list" }),
    testId: `${prefix}-view`
  }) as unknown as UiSlot<Msg, never>

  return h.div
    .class(options.className ? `oa-dataflow-graph ${options.className}` : "oa-dataflow-graph")
    .attrs({
      "data-view": view,
      "data-selected": selectedId !== null ? "true" : undefined,
      "data-compact": options.compact === true ? "true" : undefined,
      "data-units": String(layout.allUnits.length),
      "data-links": String(layout.links.length),
      "data-gpu-layer": useGpu ? "active" : undefined,
      "data-testid": options.testId
    })
    .children(
      h.div.class("oa-dataflow-stage").children(
        view === "list" ? list : canvas,
        // Accessible screen-reader mirror of every unit & connection.
        view === "list"
          ? null
          : h.ul
              .class("oa-sr-only")
              .attrs({
                "aria-label": options.label,
                "data-testid": `${prefix}-outline`
              })
              .children(
                ...outlineItems.map((item) =>
                  h.li
                    .key(`outline-${item.id}`)
                    .attrs({ "data-level": String(item.level) })
                    .children(
                      item.connections.length > 0
                        ? `${item.label}, ${item.stateLabel}: ${item.connections.join(", ")}`
                        : `${item.label}, ${item.stateLabel}`
                    )
                )
              ),
        listOffered || options.corner !== undefined
          ? h.div.class("oa-dataflow-corner").children(
              options.corner ?? null,
              listOffered ? viewToggle : null
            )
          : null,
        selectedId !== null && options.inspector !== undefined
          ? h.div
              .class("oa-dataflow-inspector")
              .attrs({ "data-testid": `${prefix}-inspector` })
              .children(options.inspector)
          : null
      )
    )
}

// ---------------------------------------------------------------------------
// Layer-1 Inspector (shares Darklit v2 SplineGraphInspector surface)
// ---------------------------------------------------------------------------

export type DataflowInspectorMenuItem<Msg> = SplineGraphInspectorMenuItem<Msg>
export type DataflowInspectorDetail = SplineGraphInspectorDetail
export type DataflowGraphInspectorOptions<Msg> = SplineGraphInspectorOptions<Msg>

export const DataflowGraphInspector = <Msg>(
  h: Html.H<Msg>,
  options: DataflowGraphInspectorOptions<Msg>
) => SplineGraphInspector(h, options)
