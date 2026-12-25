import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import { Advanced } from "./Advanced.ts"
import { ButtonLink } from "./Button.ts"
import { GlyphTile } from "./GlyphTile.ts"
import {
  GPU_GRAPH_LAYER_THRESHOLD,
  GPU_GRAPH_MAX_NODES,
  GRAPH_INSTANCE_FLOATS,
  GpuGraphLayer,
  graphToneToCode,
  type GraphEdgeInput,
  type GraphNodeInput,
  type GraphToneName,
  type PackedGraphInstances,
  packGraphInstances,
  shouldUseGpuGraphLayer
} from "./gpu/GpuGraphLayer.ts"
import { Input } from "./Input.ts"
import { InspectorCard, type InspectorCardOptions } from "./InspectorCard.ts"
import { Menu } from "./Menu.ts"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"
import { Row, RowList } from "./Row.ts"
import type { UiSlot } from "./types.ts"

/**
 * The spline graph (docs/design/DESIGN-SYSTEM.md §5.4,
 * docs/design/COMPONENT-LIBRARY.md §4.27).
 *
 * One graph for every relationship surface: machines, teams, projects, swarms.
 * A black canvas, a central Ring, 1px Bezier splines and ring nodes. Selecting
 * a node opens the caller's `InspectorCard` at the right. The layout is a pure
 * function of the nodes and edges: no physics, no clock, no randomness.
 *
 * It holds no state of its own. The caller keeps a `SplineGraphState` in its
 * model and applies the state `onState` hands back.
 */

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

/** The node's state, drawn as a ring. `current` is the bright ring. */
export const SplineGraphRing = Schema.Literals([
  "idle",
  "working",
  "ok",
  "alert",
  "warn",
  "info",
  "current"
])
export type SplineGraphRing = typeof SplineGraphRing.Type

/** A `person` is a small filled dot. An `agent` and a `thing` are rings. */
export const SplineGraphKind = Schema.Literals(["person", "agent", "thing"])
export type SplineGraphKind = typeof SplineGraphKind.Type

export const SplineGraphNode = Schema.Struct({
  id: Schema.String,
  /** The name on the canvas. 1 to 3 words. */
  label: Schema.String,
  /** Defaults to `idle`. */
  ring: Schema.optional(SplineGraphRing),
  /** Defaults to `thing`. */
  kind: Schema.optional(SplineGraphKind),
  /** Siblings of one group sit together. */
  group: Schema.optional(Schema.String),
  /** The state in words, for assistive technology. Defaults to a name for the ring. */
  stateLabel: Schema.optional(Schema.String),
  /** Shows the label on hover and focus only, as members of a team do. */
  quiet: Schema.optional(Schema.Boolean)
})
export type SplineGraphNode = typeof SplineGraphNode.Type

export const SplineGraphEdge = Schema.Struct({
  from: Schema.String,
  to: Schema.String
})
export type SplineGraphEdge = typeof SplineGraphEdge.Type

export const SplineGraphLayoutKind = Schema.Literals(["radial", "tree"])
export type SplineGraphLayoutKind = typeof SplineGraphLayoutKind.Type

/** What the caller keeps in its model. */
export const SplineGraphState = Schema.Struct({
  selectedId: Schema.NullOr(Schema.String),
  focusedId: Schema.NullOr(Schema.String),
  view: Schema.Literals(["graph", "list"]),
  /** What the list view's filter field holds. */
  query: Schema.optional(Schema.String)
})
export type SplineGraphState = typeof SplineGraphState.Type

export const SPLINE_GRAPH_INITIAL_STATE: SplineGraphState = {
  selectedId: null,
  focusedId: null,
  view: "graph"
}

/** Above this many nodes, labels hide while work runs. */
export const SPLINE_GRAPH_LABELS_ON_DEMAND_ABOVE = 7
/** Above this many nodes, the graph offers a list with a filter field, so a node can be found by name. */
export const SPLINE_GRAPH_FIND_ABOVE = 12
/** The widest a label draws, in px. Longer names end in an ellipsis. */
export const SPLINE_GRAPH_LABEL_WIDTH = 132
/** The dot grid's pitch in px. It matches `--oa-grid-pitch`. */
export const SPLINE_GRAPH_GRID_PITCH = 24

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export type SplineGraphLabelSide = "right" | "left" | "above" | "below"

export interface SplineGraphPlacedNode {
  readonly node: SplineGraphNode
  readonly x: number
  readonly y: number
  /** 0 for the center. */
  readonly depth: number
  readonly parentId: string | null
  readonly labelSide: SplineGraphLabelSide
  /** False when the label waits for hover or focus. */
  readonly labelShown: boolean
  /** The widest the label draws, in px. Set only by a layout that fits a width. */
  readonly labelWidth?: number | undefined
  /** How far the label moves sideways to stay in the frame, in px. */
  readonly labelShift?: number | undefined
}

export interface SplineGraphPlacedEdge {
  readonly id: string
  readonly from: string
  readonly to: string
  /** A cubic Bezier path. */
  readonly d: string
}

export interface SplineGraphLayout {
  readonly kind: SplineGraphLayoutKind
  readonly width: number
  readonly height: number
  readonly rootId: string | null
  readonly center: { readonly x: number; readonly y: number }
  /** The radius of each ring of a radial layout, nearest first. */
  readonly rings: ReadonlyArray<number>
  readonly nodes: ReadonlyArray<SplineGraphPlacedNode>
  readonly edges: ReadonlyArray<SplineGraphPlacedEdge>
}

export interface SplineGraphLayoutInput {
  readonly nodes: ReadonlyArray<SplineGraphNode>
  readonly edges: ReadonlyArray<SplineGraphEdge>
  /** The center of a radial layout, or the root of a tree. Defaults to the first node. */
  readonly rootId?: string | undefined
  readonly layout?: SplineGraphLayoutKind | undefined
  /** Work is running: above 7 nodes, labels wait for hover or focus. */
  readonly running?: boolean | undefined
  /** A tighter first ring and margin, so a small graph fits a phone. */
  readonly compact?: boolean | undefined
  /**
   * The width the graph must fit, in px. The ring narrows and labels shorten or
   * move so nothing passes the frame. A compact graph fits 288px by default.
   */
  readonly fitWidth?: number | undefined
}

const round = (value: number): number => Math.round(value * 10) / 10

const EVEN_RING_NODES = 8
const SATELLITE = 52
const RING_ONE = 132
const RING_ONE_COMPACT = 96
const PAD_COMPACT = 10
const LABEL_PITCH = 26
const DOT_PITCH = 18
const SIDE_SPREAD = 0.9
const LABEL_GAP = 14
const PAD = 28
const TREE_COLUMN = 200
const TREE_ROW = 28
/** The width a compact graph fits when the caller gives none: a 320px screen less its margins. */
export const SPLINE_GRAPH_FIT_COMPACT = 288
const FIT_EDGE = 4
const FIT_SQUASH_FLOOR = 0.6
const FIT_LABEL_FLOOR = 48
const FIT_LABEL_WANT = 96
const DEMAND_PILL = 18

/** An estimate of a label's drawn width at 12px Inter. */
export const SPLINE_GRAPH_LABEL_WIDTH_COMPACT = 72

/** The width a label takes. A compact graph cuts long labels short so a ring fits a phone. */
export const splineGraphLabelWidth = (label: string, compact = false): number =>
  Math.min(
    compact ? SPLINE_GRAPH_LABEL_WIDTH_COMPACT : SPLINE_GRAPH_LABEL_WIDTH,
    Math.ceil(label.length * 6.6) + 4
  )

/** The most room a label can need when a layout sets its width: a generous estimate plus its padding. */
const labelRoom = (label: string): number => Math.min(SPLINE_GRAPH_LABEL_WIDTH, Math.ceil(label.length * 7.2) + 12)

interface TreeNode {
  readonly node: SplineGraphNode
  readonly depth: number
  readonly parentId: string | null
  readonly children: Array<TreeNode>
}

/**
 * A spanning tree from the root, breadth first. Children keep the order of
 * `nodes`, with one group's members together. A node no edge reaches hangs
 * from the root.
 */
const spanningTree = (
  nodes: ReadonlyArray<SplineGraphNode>,
  edges: ReadonlyArray<SplineGraphEdge>,
  rootId: string
): TreeNode => {
  const order = new Map(nodes.map((node, index) => [node.id, index] as const))
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  const neighbors = new Map<string, Array<string>>()
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to) || edge.from === edge.to) continue
    let fromList = neighbors.get(edge.from)
    if (fromList === undefined) {
      fromList = []
      neighbors.set(edge.from, fromList)
    }
    fromList.push(edge.to)
    let toList = neighbors.get(edge.to)
    if (toList === undefined) {
      toList = []
      neighbors.set(edge.to, toList)
    }
    toList.push(edge.from)
  }
  const groupOrder = new Map<string, number>()
  for (const node of nodes) {
    const group = node.group ?? ""
    if (!groupOrder.has(group)) groupOrder.set(group, groupOrder.size)
  }
  const sortChildren = (ids: ReadonlyArray<string>): Array<string> =>
    [...new Set(ids)].sort((a, b) => {
      const ga = groupOrder.get(byId.get(a)?.group ?? "") ?? 0
      const gb = groupOrder.get(byId.get(b)?.group ?? "") ?? 0
      return ga !== gb ? ga - gb : (order.get(a) ?? 0) - (order.get(b) ?? 0)
    })
  const rootNode = byId.get(rootId) as SplineGraphNode
  const root: TreeNode = { node: rootNode, depth: 0, parentId: null, children: [] }
  const seen = new Set<string>([rootId])
  let frontier: Array<TreeNode> = [root]
  while (frontier.length > 0) {
    const next: Array<TreeNode> = []
    for (const parent of frontier) {
      for (const id of sortChildren(neighbors.get(parent.node.id) ?? [])) {
        if (seen.has(id)) continue
        seen.add(id)
        const child: TreeNode = {
          node: byId.get(id) as SplineGraphNode,
          depth: parent.depth + 1,
          parentId: parent.node.id,
          children: []
        }
        parent.children.push(child)
        next.push(child)
      }
    }
    frontier = next
  }
  const loose = sortChildren(nodes.filter((node) => !seen.has(node.id)).map((node) => node.id))
  for (const id of loose) {
    root.children.push({ node: byId.get(id) as SplineGraphNode, depth: 1, parentId: rootId, children: [] })
  }
  return root
}

const walk = (tree: TreeNode, visit: (node: TreeNode) => void): void => {
  const stack: Array<TreeNode> = [tree]
  while (stack.length > 0) {
    const cur = stack.pop()!
    visit(cur)
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stack.push(cur.children[i]!)
    }
  }
}

const emptyLayout = (kind: SplineGraphLayoutKind): SplineGraphLayout => ({
  kind,
  width: 0,
  height: 0,
  rootId: null,
  center: { x: 0, y: 0 },
  rings: [],
  nodes: [],
  edges: []
})

interface Satellites {
  readonly radius: number
  readonly step: number
}

/** How a node's children fan out around it: the arc's radius and the angle between two of them. */
const satellitesOf = (count: number, labeled: boolean): Satellites => {
  const pitch = labeled ? LABEL_PITCH + 4 : DOT_PITCH
  const step = count <= 1 ? 0 : Math.min(Math.PI / 6, (Math.PI * 5) / 6 / (count - 1))
  const radius = step === 0 ? SATELLITE : Math.max(SATELLITE, pitch / (2 * Math.sin(step / 2)))
  return { radius, step }
}

/** The room a first-ring node needs along its ring, in label rows. */
const weightOf = (node: TreeNode, shown: (node: SplineGraphNode) => boolean): number => {
  if (node.children.length === 0) return 1
  const { radius, step } = satellitesOf(node.children.length, node.children.some((child) => shown(child.node)))
  const half = Math.min(Math.PI / 2, (step * (node.children.length - 1)) / 2)
  return Math.max(2, Math.ceil((2 * radius * Math.sin(half) + DOT_PITCH) / LABEL_PITCH) + 1)
}

const radialLayout = (
  tree: TreeNode,
  total: number,
  running: boolean,
  compact: boolean,
  fit: number | undefined
): SplineGraphLayout => {
  const ringOne = compact ? RING_ONE_COMPACT : RING_ONE
  const pad = compact ? PAD_COMPACT : PAD
  const onDemand = running && total > SPLINE_GRAPH_LABELS_ON_DEMAND_ABOVE
  const shown = (node: SplineGraphNode) => !onDemand && node.quiet !== true
  const ring = tree.children
  const angles = new Map<string, number>()
  const weights = ring.map((node) => weightOf(node, shown))
  const hasSatellites = ring.some((node) => node.children.length > 0)
  let radius = hasSatellites ? ringOne + 16 : ringOne

  if (ring.length <= EVEN_RING_NODES) {
    // A few nodes: an even ring. Two sit left and right, the rest start at the top.
    const start = ring.length === 2 ? Math.PI : -Math.PI / 2
    ring.forEach((node, index) => {
      angles.set(node.node.id, start + (index * 2 * Math.PI) / Math.max(1, ring.length))
    })
    const most = Math.max(1, ...weights)
    if (ring.length > 1) {
      radius = Math.max(radius, (most * LABEL_PITCH * 0.5) / Math.sin(Math.PI / ring.length))
    }
  } else {
    // Many nodes: two fans, spaced evenly top to bottom, so side labels never collide.
    const all = weights.reduce((sum, weight) => sum + weight, 0)
    let split = 0
    let before = 0
    while (split < ring.length && before + (weights[split] ?? 0) / 2 < all / 2) {
      before += weights[split] ?? 0
      split += 1
    }
    const place = (from: number, to: number, left: boolean) => {
      const side = weights.slice(from, to).reduce((sum, weight) => sum + weight, 0)
      radius = Math.max(radius, (LABEL_PITCH * side) / (2 * SIDE_SPREAD))
      let cursor = 0
      for (let index = from; index < to; index++) {
        const weight = weights[index] ?? 1
        const rise = side === 0 ? 0 : -SIDE_SPREAD + (2 * SIDE_SPREAD * (cursor + weight / 2)) / side
        cursor += weight
        const node = ring[index] as TreeNode
        angles.set(node.node.id, left ? Math.PI - Math.asin(-rise) : Math.asin(rise))
      }
    }
    place(0, split, false)
    place(split, ring.length, true)
  }
  radius = Math.ceil(radius)

  const raw: Array<{
    readonly tree: TreeNode
    x: number
    readonly y: number
    side: SplineGraphLabelSide
    width?: number
    shift?: number
    /** The direction the node points away from its parent. */
    readonly out: number
    readonly reach: number
  }> = [{ tree, x: 0, y: 0, side: "below", out: 0, reach: 0 }]
  const sideOf = (angle: number, parent: boolean): SplineGraphLabelSide => {
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    // A node with satellites keeps its label out of their fan.
    if (parent) return Math.abs(cos) >= 0.5 ? (sin < 0 ? "above" : "below") : cos >= 0 ? "right" : "left"
    if (Math.abs(cos) < 0.2) return sin < 0 ? "above" : "below"
    return cos > 0 ? "right" : "left"
  }
  let reachMost = radius
  const fan = (rootParent: TreeNode, rootPx: number, rootPy: number, rootOut: number): void => {
    const stack: Array<{
      readonly parent: TreeNode
      readonly px: number
      readonly py: number
      readonly out: number
      index: number
      satellites: Satellites | null
    }> = [{ parent: rootParent, px: rootPx, py: rootPy, out: rootOut, index: 0, satellites: null }]
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!
      const count = top.parent.children.length
      if (count === 0 || top.index >= count) {
        stack.pop()
        continue
      }
      if (top.satellites === null) {
        top.satellites = satellitesOf(count, top.parent.children.some((child) => shown(child.node)))
      }
      const idx = top.index
      top.index += 1
      const child = top.parent.children[idx]!
      const angle = top.out + (idx - (count - 1) / 2) * top.satellites.step
      const x = top.px + top.satellites.radius * Math.cos(angle)
      const y = top.py + top.satellites.radius * Math.sin(angle)
      raw.push({
        tree: child,
        x,
        y,
        side: sideOf(angle, child.children.length > 0),
        out: angle,
        reach: top.satellites.radius
      })
      reachMost = Math.max(reachMost, Math.hypot(x, y))
      if (child.children.length > 0) {
        stack.push({ parent: child, px: x, py: y, out: angle, index: 0, satellites: null })
      }
    }
  }
  for (const node of ring) {
    const angle = angles.get(node.node.id) ?? 0
    const x = radius * Math.cos(angle)
    const y = radius * Math.sin(angle)
    raw.push({ tree: node, x, y, side: sideOf(angle, node.children.length > 0), out: angle, reach: radius })
    fan(node, x, y, angle)
  }

  const isSideways = (side: SplineGraphLabelSide) => side === "left" || side === "right"
  // Fitting a width: the ring narrows sideways, then each label takes the room
  // left for it. A label with no room beside its node goes above or below it
  // and slides in from the edge.
  let squash = 1
  if (fit !== undefined) {
    const edge = Math.max(96, fit / 2) - FIT_EDGE
    let most = 0
    let wanted = 1
    for (const entry of raw) {
      const reach = Math.abs(entry.x)
      most = Math.max(most, reach)
      if (reach > 0 && isSideways(entry.side) && shown(entry.tree.node)) {
        const want = Math.min(FIT_LABEL_WANT, labelRoom(entry.tree.node.label))
        wanted = Math.min(wanted, (edge - LABEL_GAP - want) / reach)
      }
    }
    squash = Math.min(1, Math.max(FIT_SQUASH_FLOOR, wanted), most > 0 ? (edge - 12) / most : 1)
    for (const entry of raw) {
      entry.x *= squash
      const label = entry.tree.node.label
      const demand = entry.tree.depth === 0 ? onDemand : !shown(entry.tree.node)
      const chrome = demand ? DEMAND_PILL : 0
      const natural = labelRoom(label) + chrome
      const reach = Math.abs(entry.x)
      if (isSideways(entry.side)) {
        const room = edge - LABEL_GAP - reach
        if (room >= Math.min(natural, FIT_LABEL_FLOOR + chrome)) {
          entry.width = Math.floor(Math.min(natural, room))
          continue
        }
        entry.side = entry.y < 0 ? "above" : "below"
      }
      const width = Math.min(natural, 2 * edge)
      const over = reach + width / 2 - edge
      entry.width = Math.floor(width)
      entry.shift = over > 0 ? round(entry.x > 0 ? -over : over) : 0
    }
  }

  // The canvas is symmetric about the center, so the central Ring stays in the middle.
  let halfWidth = compact ? 64 : 96
  let halfHeight = 72
  for (const { tree: node, x, y, side, width: fitted } of raw) {
    const width = shown(node.node) ? fitted ?? splineGraphLabelWidth(node.node.label, compact) : 0
    const sideways = isSideways(side)
    halfWidth = Math.max(halfWidth, Math.abs(x) + (sideways ? LABEL_GAP + width : Math.max(12, width / 2)))
    // A fitted graph leaves room for a label that waits above or below its node, so showing it never scrolls.
    const stacked = !sideways && (width > 0 || fitted !== undefined)
    halfHeight = Math.max(halfHeight, Math.abs(y) + (stacked ? LABEL_GAP + (width > 0 ? 20 : 26) : 12))
  }
  const cx = fit !== undefined
    ? Math.min(Math.ceil(halfWidth) + pad, Math.floor(Math.max(192, fit) / 2))
    : Math.ceil(halfWidth) + pad
  const cy = Math.ceil(halfHeight) + pad
  const placed: Array<SplineGraphPlacedNode> = raw.map(({ tree: node, x, y, side, width, shift }) => ({
    node: node.node,
    x: round(cx + x),
    y: round(cy + y),
    depth: node.depth,
    parentId: node.parentId,
    labelSide: side,
    labelShown: node.depth === 0 ? !onDemand : shown(node.node),
    ...(width !== undefined ? { labelWidth: width } : {}),
    ...(shift !== undefined && shift !== 0 ? { labelShift: shift } : {})
  }))
  const at = new Map(placed.map((node) => [node.node.id, node] as const))
  const outOf = new Map(raw.map((entry) => [entry.tree.node.id, entry] as const))
  const edges: Array<SplineGraphPlacedEdge> = []
  for (const child of placed) {
    if (child.parentId === null) continue
    const parent = at.get(child.parentId)
    const entry = outOf.get(child.node.id)
    if (parent === undefined || entry === undefined) continue
    const ux = Math.cos(entry.out) * squash
    const uy = Math.sin(entry.out)
    const reach = entry.reach * 0.42
    // From the center: leave flat, arrive along the spoke. From a parent: leave
    // along the parent's own direction, arrive straight.
    const parentOut = outOf.get(parent.node.id)?.out ?? 0
    const fromX = parent.depth === 0 ? ux : Math.cos(parentOut) * squash
    const fromY = parent.depth === 0 ? uy * 0.35 : Math.sin(parentOut)
    const ease = parent.depth === 0 ? 1 : 0.6
    edges.push({
      id: `${parent.node.id}->${child.node.id}`,
      from: parent.node.id,
      to: child.node.id,
      d: `M ${parent.x} ${parent.y} C ${round(parent.x + fromX * reach)} ${round(parent.y + fromY * reach)}, ${
        round(child.x - ux * reach * ease)
      } ${round(child.y - uy * reach * ease)}, ${child.x} ${child.y}`
    })
  }
  return {
    kind: "radial",
    width: cx * 2,
    height: cy * 2,
    rootId: tree.node.id,
    center: { x: cx, y: cy },
    rings: [radius, ...(reachMost > radius ? [Math.ceil(reachMost)] : [])],
    nodes: placed,
    edges
  }
}

const treeLayout = (tree: TreeNode, total: number, running: boolean): SplineGraphLayout => {
  const onDemand = running && total > SPLINE_GRAPH_LABELS_ON_DEMAND_ABOVE
  let row = 0
  let depthMost = 0
  const ys = new Map<string, number>()
  const settle = (rootNode: TreeNode): void => {
    const stack: Array<{ readonly node: TreeNode; entered: boolean }> = [
      { node: rootNode, entered: false }
    ]
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!
      const node = top.node
      if (!top.entered) {
        top.entered = true
        depthMost = Math.max(depthMost, node.depth)
        if (node.children.length === 0) {
          const y = PAD + row * TREE_ROW + TREE_ROW / 2
          row += 1
          ys.set(node.node.id, y)
          stack.pop()
        } else {
          for (let i = node.children.length - 1; i >= 0; i -= 1) {
            stack.push({ node: node.children[i]!, entered: false })
          }
        }
      } else {
        const firstChild = node.children[0]!
        const lastChild = node.children[node.children.length - 1]!
        ys.set(node.node.id, ((ys.get(firstChild.node.id) ?? 0) + (ys.get(lastChild.node.id) ?? 0)) / 2)
        stack.pop()
      }
    }
  }
  settle(tree)
  const placed: Array<SplineGraphPlacedNode> = []
  walk(tree, (node) => {
    placed.push({
      node: node.node,
      x: PAD + 8 + node.depth * TREE_COLUMN,
      y: round(ys.get(node.node.id) ?? 0),
      depth: node.depth,
      parentId: node.parentId,
      labelSide: node.depth === 0 ? "below" : "right",
      labelShown: !onDemand && node.node.quiet !== true
    })
  })
  const at = new Map(placed.map((node) => [node.node.id, node] as const))
  const edges: Array<SplineGraphPlacedEdge> = []
  for (const child of placed) {
    if (child.parentId === null) continue
    const parent = at.get(child.parentId)
    if (parent === undefined) continue
    const bend = TREE_COLUMN * 0.5
    edges.push({
      id: `${parent.node.id}->${child.node.id}`,
      from: parent.node.id,
      to: child.node.id,
      d: `M ${parent.x} ${parent.y} C ${parent.x + bend} ${parent.y}, ${child.x - bend} ${child.y}, ${child.x} ${child.y}`
    })
  }
  const rootY = ys.get(tree.node.id) ?? 0
  return {
    kind: "tree",
    width: PAD * 2 + 16 + depthMost * TREE_COLUMN + LABEL_GAP + SPLINE_GRAPH_LABEL_WIDTH,
    height: PAD * 2 + Math.max(1, row) * TREE_ROW,
    rootId: tree.node.id,
    center: { x: PAD + 8, y: round(rootY) },
    rings: [],
    nodes: placed,
    edges
  }
}

interface CachedSplineLayoutEntry {
  readonly edgesRef: ReadonlyArray<SplineGraphEdge>
  readonly nodesLen: number
  readonly edgesLen: number
  readonly layout: SplineGraphLayout
}

const splineLayoutCache = new WeakMap<
  ReadonlyArray<SplineGraphNode>,
  Map<string, CachedSplineLayoutEntry>
>()

/** Places every node and edge. The same input always gives the same output. */
export const computeSplineGraphLayout = (input: SplineGraphLayoutInput): SplineGraphLayout => {
  const kind = input.layout ?? "radial"
  const effFit = input.fitWidth ?? (input.compact === true ? SPLINE_GRAPH_FIT_COMPACT : undefined)
  const cacheKey = `${kind}:${input.rootId ?? ""}:${input.running === true ? 1 : 0}:${input.compact === true ? 1 : 0}:${effFit ?? -1}`
  let byKey = splineLayoutCache.get(input.nodes)
  const hit = byKey?.get(cacheKey)
  if (
    hit !== undefined &&
    hit.edgesRef === input.edges &&
    hit.nodesLen === input.nodes.length &&
    hit.edgesLen === input.edges.length
  ) {
    return hit.layout
  }

  const seen = new Set<string>()
  const nodes = input.nodes.filter((node) => (seen.has(node.id) ? false : (seen.add(node.id), true)))
  const first = nodes[0]
  if (first === undefined) return emptyLayout(kind)
  const rootId = input.rootId !== undefined && seen.has(input.rootId) ? input.rootId : first.id
  const tree = spanningTree(nodes, input.edges, rootId)
  const computed = kind === "tree"
    ? treeLayout(tree, nodes.length, input.running === true)
    : radialLayout(
      tree,
      nodes.length,
      input.running === true,
      input.compact === true,
      effFit
    )
  if (byKey === undefined) {
    byKey = new Map()
    splineLayoutCache.set(input.nodes, byKey)
  }
  byKey.set(cacheKey, {
    edgesRef: input.edges,
    nodesLen: input.nodes.length,
    edgesLen: input.edges.length,
    layout: computed
  })
  return computed
}

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------

const KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Escape", "Home"] as const

export const isSplineGraphKey = (key: string): boolean => (KEYS as ReadonlyArray<string>).includes(key)

const directions: Record<string, readonly [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0]
}

/**
 * The next state for a key. Arrow keys move along edges to the connected node
 * that lies in that direction, then between siblings. Enter selects, Escape
 * clears and Home returns to the center.
 */
interface SplineNavIndex {
  readonly at: Map<string, SplineGraphPlacedNode>
  readonly nodeIdxById: Map<string, number>
  readonly connectedByNode: Map<string, ReadonlyArray<string>>
  readonly edgeIndicesByNode: Map<string, ReadonlyArray<number>>
  readonly siblingsByParent: Map<string, ReadonlyArray<string>>
}

const splineNavCache = new WeakMap<SplineGraphLayout, SplineNavIndex>()

const getSplineNavIndex = (layout: SplineGraphLayout): SplineNavIndex => {
  const cached = splineNavCache.get(layout)
  if (cached !== undefined) return cached
  const at = new Map<string, SplineGraphPlacedNode>()
  const nodeIdxById = new Map<string, number>()
  const siblingsMut = new Map<string, Array<string>>()
  layout.nodes.forEach((placed, idx) => {
    at.set(placed.node.id, placed)
    nodeIdxById.set(placed.node.id, idx)
    if (placed.parentId !== null) {
      let sibs = siblingsMut.get(placed.parentId)
      if (sibs === undefined) {
        sibs = []
        siblingsMut.set(placed.parentId, sibs)
      }
      sibs.push(placed.node.id)
    }
  })
  const connMut = new Map<string, Array<string>>()
  const edgeIdxMut = new Map<string, Array<number>>()
  layout.edges.forEach((edge, eIdx) => {
    let cf = connMut.get(edge.from)
    if (cf === undefined) {
      cf = []
      connMut.set(edge.from, cf)
    }
    cf.push(edge.to)
    let ct = connMut.get(edge.to)
    if (ct === undefined) {
      ct = []
      connMut.set(edge.to, ct)
    }
    ct.push(edge.from)

    let ef = edgeIdxMut.get(edge.from)
    if (ef === undefined) {
      ef = []
      edgeIdxMut.set(edge.from, ef)
    }
    ef.push(eIdx)
    if (edge.to !== edge.from) {
      let et = edgeIdxMut.get(edge.to)
      if (et === undefined) {
        et = []
        edgeIdxMut.set(edge.to, et)
      }
      et.push(eIdx)
    }
  })
  const built: SplineNavIndex = {
    at,
    nodeIdxById,
    connectedByNode: connMut,
    edgeIndicesByNode: edgeIdxMut,
    siblingsByParent: siblingsMut
  }
  splineNavCache.set(layout, built)
  return built
}

export const splineGraphKey = (
  layout: SplineGraphLayout,
  state: SplineGraphState,
  key: string
): SplineGraphState => {
  if (layout.rootId === null) return state
  const nav = getSplineNavIndex(layout)
  const focused = state.focusedId !== null ? nav.at.get(state.focusedId) : undefined
  if (key === "Escape") return state.selectedId === null ? state : { ...state, selectedId: null }
  if (key === "Home") return { ...state, focusedId: layout.rootId }
  if (key === "Enter" || key === " ") {
    if (focused === undefined) return { ...state, focusedId: layout.rootId }
    return { ...state, selectedId: state.selectedId === focused.node.id ? null : focused.node.id }
  }
  const direction = directions[key]
  if (direction === undefined) return state
  if (focused === undefined) return { ...state, focusedId: state.selectedId ?? layout.rootId }
  const maxSpan = Math.max(100_000, Math.hypot(layout.width, layout.height) * 4)
  const best = (ids: ReadonlyArray<string>): string | undefined => {
    let winner: string | undefined
    let score = 0.25
    for (const id of ids) {
      const node = nav.at.get(id)
      if (node === undefined || id === focused.node.id) continue
      const dx = node.x - focused.x
      const dy = node.y - focused.y
      const length = Math.hypot(dx, dy)
      if (length === 0) continue
      const along = (dx * direction[0] + dy * direction[1]) / length
      // Nearer wins a tie in direction across arbitrary canvas radii (up to 50k+ nodes).
      const value = along - length / maxSpan
      if (along > 0.25 && value > score) {
        score = value
        winner = id
      }
    }
    return winner
  }
  const connected = nav.connectedByNode.get(focused.node.id) ?? []
  const siblings = focused.parentId !== null ? (nav.siblingsByParent.get(focused.parentId) ?? []) : []
  const next = best(connected) ?? best(siblings)
  return next === undefined ? state : { ...state, focusedId: next }
}

/** The next state for a press on a node: focus it, and select it or clear it. */
export const splineGraphPress = (state: SplineGraphState, id: string): SplineGraphState => ({
  ...state,
  focusedId: id,
  selectedId: state.selectedId === id ? null : id
})

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const ringStateLabels: Record<SplineGraphRing, string> = {
  idle: "Idle",
  working: "Working",
  ok: "Running",
  alert: "Failed",
  warn: "Waiting",
  info: "Subagent",
  current: "Current"
}

/** The state of a node in words. */
export const splineGraphStateLabel = (node: SplineGraphNode): string =>
  node.stateLabel ?? (node.kind === "person" ? "Person" : ringStateLabels[node.ring ?? "idle"])

/** The accessible name of a node: its name, then its state. */
export const splineGraphNodeName = (node: SplineGraphNode): string =>
  `${node.label}, ${splineGraphStateLabel(node)}`

const ringOf = (node: SplineGraphNode, center: boolean): RingGlyphOptions => {
  const size = center ? 14 : 10
  if (node.kind === "person") return { state: "person", size, decorative: true }
  switch (node.ring ?? "idle") {
    case "idle":
      return { state: "idle", size, decorative: true }
    case "working":
      return { state: "working", size, decorative: true }
    case "current":
      return { state: "active", activeForm: "ring", size, decorative: true }
    case "ok":
      return { state: "semantic", tone: "ok", size, decorative: true }
    case "alert":
      return { state: "semantic", tone: "alert", size, decorative: true }
    case "warn":
      return { state: "semantic", tone: "warn", size, decorative: true }
    case "info":
      return { state: "semantic", tone: "info", size, decorative: true }
  }
}

/** The ring a node's inspector shows: the node's own state, with a name. */
export const splineGraphInspectorRing = (node: SplineGraphNode): RingGlyphOptions => ({
  ...ringOf(node, false),
  size: 10,
  decorative: false,
  label: splineGraphStateLabel(node)
})

export interface SplineGraphListItem {
  readonly id: string
  readonly name: string
  readonly level: number
  /** The names of the nodes it connects to. */
  readonly connections: ReadonlyArray<string>
}

const splineListCache = new WeakMap<SplineGraphLayout, ReadonlyArray<SplineGraphListItem>>()

/** The graph as a flat, ordered list: the same data, for assistive technology and the list view. */
export const splineGraphList = (layout: SplineGraphLayout): ReadonlyArray<SplineGraphListItem> => {
  const cached = splineListCache.get(layout)
  if (cached !== undefined) return cached
  const names = new Map(layout.nodes.map((node) => [node.node.id, node.node.label] as const))
  const byNode = new Map<string, Array<string>>()
  for (const edge of layout.edges) {
    let fromArr = byNode.get(edge.from)
    if (fromArr === undefined) {
      fromArr = []
      byNode.set(edge.from, fromArr)
    }
    fromArr.push(names.get(edge.to) ?? "")
    let toArr = byNode.get(edge.to)
    if (toArr === undefined) {
      toArr = []
      byNode.set(edge.to, toArr)
    }
    toArr.push(names.get(edge.from) ?? "")
  }
  const list = layout.nodes.map((placed) => ({
    id: placed.node.id,
    name: splineGraphNodeName(placed.node),
    level: placed.depth + 1,
    connections: byNode.get(placed.node.id) ?? []
  }))
  splineListCache.set(layout, list)
  return list
}

const splineRingTone = (
  ring: SplineGraphRing | undefined,
  center: boolean,
  highlighted: boolean
): GraphToneName => {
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
      return center ? "accent" : "primary"
    case "working":
      return "primary"
    case "idle":
      return center ? "primary" : "muted"
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export interface SplineGraphOptions<Msg, R = never> {
  /** The accessible name of the graph: `Machines`, `Teams`. */
  readonly label: string
  readonly nodes: ReadonlyArray<SplineGraphNode>
  readonly edges: ReadonlyArray<SplineGraphEdge>
  readonly rootId?: string | undefined
  /** `radial` (default) or `tree`. */
  readonly layout?: SplineGraphLayoutKind | undefined
  readonly state: SplineGraphState
  readonly onState: (state: SplineGraphState) => Msg
  /** Work is running. Above 7 nodes, labels wait for hover or focus. */
  readonly running?: boolean | undefined
  /** A tighter radial layout for a phone. */
  readonly compact?: boolean | undefined
  /** The width the graph must fit, in px: nothing passes it and the canvas does not pan sideways. */
  readonly fitWidth?: number | undefined
  /** The `InspectorCard` of the selected node. Drawn only while a node is selected. */
  readonly inspector?: UiSlot<Msg, R> | undefined
  /** The mode rail at the left: a `WordSwitcher` or a `ConnectorTree` of at most 5 one-word modes. */
  readonly rail?: UiSlot<Msg, R> | undefined
  /** Glyph tiles in the top right corner, such as `+`. */
  readonly corner?: UiSlot<Msg, R> | undefined
  /** Draws the halo behind the center. Defaults to true for a radial layout. */
  readonly halo?: boolean | undefined
  /**
   * Forces the dot grid on or off. By default the grid shows only while the
   * canvas scrolls, where the browser can tell.
   */
  readonly pans?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

const windowedSplineSlice = <T>(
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
  return extraIdx < start
    ? [extraItem, ...slice.slice(0, Math.max(0, limit - 1))]
    : [...slice.slice(slice.length === limit ? 1 : 0), extraItem]
}

interface SplineGpuCache {
  readonly haloRadius: number
  readonly baseNodes: ReadonlyArray<GraphNodeInput>
  readonly basePacked: PackedGraphInstances
  readonly edgeStart: number
  readonly nodeStart: number
  readonly workBuffers: [Float32Array, Float32Array]
  bufToggle: number
}

const splineGpuCacheMap = new WeakMap<SplineGraphLayout, SplineGpuCache>()

const getSplineGpuCache = (layout: SplineGraphLayout, haloRadius: number): SplineGpuCache => {
  const existing = splineGpuCacheMap.get(layout)
  if (existing !== undefined && existing.haloRadius === haloRadius) return existing
  const capped = layout.nodes.length > GPU_GRAPH_MAX_NODES ? layout.nodes.slice(0, GPU_GRAPH_MAX_NODES) : layout.nodes
  const baseNodes: Array<GraphNodeInput> = capped.map((placed) => {
    const node = placed.node
    const center = placed.depth === 0
    return {
      id: node.id,
      x: placed.x,
      y: placed.y,
      radius: center ? 7 : node.kind === "person" ? 3.5 : 5,
      kind: center ? "center" : node.kind === "person" ? "person" : "ring",
      working: node.ring === "working",
      tone: splineRingTone(node.ring, center, false),
      strokeWidth: center ? 1.65 : 1.4
    }
  })
  const baseEdges: Array<GraphEdgeInput> = layout.edges.map((edge) => ({
    id: edge.id,
    d: edge.d,
    tone: "faint",
    strokeWidth: 1.0
  }))
  const basePacked = packGraphInstances({
    nodes: baseNodes,
    edges: baseEdges,
    halo: haloRadius > 0 ? { x: layout.center.x, y: layout.center.y, radius: haloRadius } : null
  })
  const edgeStart = haloRadius > 0 ? 1 : 0
  const nodeStart = basePacked.instanceCount - basePacked.nodeCount
  const len = basePacked.buffer.length
  const created: SplineGpuCache = {
    haloRadius,
    baseNodes,
    basePacked,
    edgeStart,
    nodeStart,
    workBuffers: [new Float32Array(len), new Float32Array(len)],
    bufToggle: 0
  }
  splineGpuCacheMap.set(layout, created)
  return created
}

export const SplineGraph = <Msg, R = never>(h: Html.H<Msg>, options: SplineGraphOptions<Msg, R>) => {
  const layoutKind = options.layout ?? "radial"
  const layout = computeSplineGraphLayout({
    nodes: options.nodes,
    edges: options.edges,
    rootId: options.rootId,
    layout: layoutKind,
    running: options.running,
    compact: options.compact,
    fitWidth: options.fitWidth
  })
  const nav = getSplineNavIndex(layout)
  const state = options.state
  const prefix = options.testId ?? "graph"
  const nodeId = (id: string) => `${prefix}-node-${id}`
  const selected = state.selectedId !== null ? nav.at.get(state.selectedId) : undefined
  const selectedId = selected?.node.id ?? null
  const focusedId = state.focusedId !== null && nav.at.has(state.focusedId) ? state.focusedId : null
  const findOffered = layout.nodes.length > SPLINE_GRAPH_FIND_ABOVE
  const listOffered = findOffered || state.view === "list"
  const query = findOffered ? (state.query ?? "").trim().toLowerCase() : ""
  const listed = query.length === 0
    ? layout.nodes
    : layout.nodes.filter((placed) => placed.node.label.toLowerCase().includes(query))
  const view = state.view
  const items = splineGraphList(layout)
  const useGpu = shouldUseGpuGraphLayer(layout.nodes.length)
  const listedSlice = useGpu
    ? windowedSplineSlice(listed, (p) => p.node.id, focusedId, selectedId, GPU_GRAPH_LAYER_THRESHOLD)
    : listed
  const outlineItems = useGpu
    ? windowedSplineSlice(items, (it) => it.id, focusedId, selectedId, GPU_GRAPH_LAYER_THRESHOLD)
    : items
  const touches = (edge: SplineGraphPlacedEdge) => edge.from === selectedId || edge.to === selectedId
  const activeEdgeIndices = new Set<number>(
    selectedId === null ? [] : (nav.edgeIndicesByNode.get(selectedId) ?? [])
  )
  const near = new Set<string>(
    selectedId === null ? [] : [selectedId, ...(nav.connectedByNode.get(selectedId) ?? [])]
  )

  const renderDomPlacedNode = (placed: SplineGraphPlacedNode, gpuOverlayOnly: boolean) => {
    const node = placed.node
    const center = placed.depth === 0
    const isSelected = node.id === selectedId
    const isFocused = node.id === focusedId
    const showLabel = gpuOverlayOnly ? center || isSelected || isFocused : placed.labelShown
    return h.div
      .key(`node-${node.id}`)
      .class("oa-spline-graph-node")
      .attrs({
        id: nodeId(node.id),
        role: "button",
        "aria-label": splineGraphNodeName(node),
        "aria-pressed": isSelected ? "true" : "false",
        "data-kind": node.kind ?? "thing",
        "data-ring": node.ring ?? "idle",
        "data-center": center ? "true" : undefined,
        "data-selected": isSelected ? "true" : undefined,
        "data-focused": isFocused ? "true" : undefined,
        "data-near": selectedId === null ? undefined : near.has(node.id) ? "true" : "false",
        "data-label-side": placed.labelSide,
        "data-label": showLabel ? "shown" : "demand",
        "data-testid": nodeId(node.id)
      })
      .style({ left: `${placed.x}px`, top: `${placed.y}px` })
      .on("click", options.onState(splineGraphPress({ ...state, selectedId, focusedId }, node.id)))
      .children(
        RingGlyph(h, ringOf(node, center)),
        placed.labelWidth !== undefined
          ? h.span
            .class("oa-spline-graph-label")
            .style({
              maxWidth: `${placed.labelWidth}px`,
              ...(placed.labelShift !== undefined ? { translate: `${placed.labelShift}px 0` } : {})
            })
            .children(node.label)
          : h.span.class("oa-spline-graph-label").children(node.label)
      )
  }

  const haloRadius =
    layoutKind === "radial" && options.halo !== false && layout.rings.length > 0
      ? Math.min(88, Math.round((layout.rings[0] ?? 0) * 0.56))
      : 0

  let activeGpuNodes: ReadonlyArray<GraphNodeInput> = []
  let activeGpuPacked: PackedGraphInstances | undefined
  if (useGpu) {
    const gpuCache = getSplineGpuCache(layout, haloRadius)
    activeGpuNodes = gpuCache.baseNodes
    activeGpuPacked = gpuCache.basePacked
    if (selectedId !== null || focusedId !== null) {
      gpuCache.bufToggle = gpuCache.bufToggle === 0 ? 1 : 0
      const work = gpuCache.workBuffers[gpuCache.bufToggle]!
      work.set(gpuCache.basePacked.buffer)
      if (selectedId !== null) {
        const cappedLen = gpuCache.baseNodes.length
        for (let i = 0; i < cappedLen; i += 1) {
          if (!near.has(gpuCache.baseNodes[i]!.id)) {
            work[(gpuCache.nodeStart + i) * GRAPH_INSTANCE_FLOATS + 11] = 0.15
          }
        }
        const segLen = gpuCache.basePacked.edgeSegmentCount
        for (let eIdx = 0; eIdx < segLen; eIdx += 1) {
          const base = (gpuCache.edgeStart + eIdx) * GRAPH_INSTANCE_FLOATS
          if (activeEdgeIndices.has(eIdx)) {
            work[base + 9] = graphToneToCode("primary")
            work[base + 10] = 1.55
            work[base + 11] = 1.0
          } else {
            work[base + 11] = 0.15
          }
        }
      }
      const patchNodeAccent = (id: string | null) => {
        if (id === null) return
        const idx = nav.nodeIdxById.get(id)
        if (idx === undefined || idx >= gpuCache.baseNodes.length) return
        const base = (gpuCache.nodeStart + idx) * GRAPH_INSTANCE_FLOATS
        work[base + 9] = graphToneToCode("accent")
        work[base + 10] = 1.85
      }
      patchNodeAccent(focusedId)
      patchNodeAccent(selectedId)
      activeGpuPacked = { ...gpuCache.basePacked, buffer: work }
    }
  }

  const gpuDomOverlayNodes: ReadonlyArray<SplineGraphPlacedNode> = (() => {
    if (!useGpu || layout.nodes.length === 0) return []
    const seenIds = new Set<string>()
    const out: Array<SplineGraphPlacedNode> = []
    const pushPlaced = (p: SplineGraphPlacedNode | undefined) => {
      if (p === undefined || seenIds.has(p.node.id)) return
      seenIds.add(p.node.id)
      out.push(p)
    }
    pushPlaced(layout.nodes[0])
    if (focusedId !== null) pushPlaced(nav.at.get(focusedId))
    if (selectedId !== null) pushPlaced(nav.at.get(selectedId))
    if (selectedId !== null && near.size <= 12) {
      for (const nid of near) pushPlaced(nav.at.get(nid))
    }
    return out
  })()

  const canvas = h.div
    .class("oa-spline-graph-canvas")
    .attrs({
      role: "application",
      tabindex: "0",
      "aria-label": options.label,
      "aria-roledescription": "graph",
      "aria-activedescendant": focusedId !== null ? nodeId(focusedId) : undefined,
      "data-testid": `${prefix}-canvas`
    })
    .on("keydown", ({ key, alt, ctrl, meta }) =>
      !alt && !ctrl && !meta && isSplineGraphKey(key)
        ? options.onState(splineGraphKey(layout, { ...state, selectedId, focusedId }, key))
        : undefined, { preventDefault: true })
    .children(
      h.div.class("oa-spline-graph-plane").children(
        // The dot grid. The stylesheet shows it only while the canvas pans.
        h.svg
          .class("oa-spline-graph-grid")
          .attrs({ width: "100%", height: "100%", "aria-hidden": "true" })
          .children(
            h.defs.children(
              h.pattern
                .attrs({
                  id: `${prefix}-dots`,
                  width: String(SPLINE_GRAPH_GRID_PITCH),
                  height: String(SPLINE_GRAPH_GRID_PITCH),
                  patternUnits: "userSpaceOnUse"
                })
                .children(h.circle.attrs({ class: "oa-spline-graph-dot", cx: "1", cy: "1", r: "0.75" }))
            ),
            h.rect.attrs({ width: "100%", height: "100%", fill: `url(#${prefix}-dots)` })
          ),
        h.div
        .class("oa-spline-graph-sheet")
        .style({ width: `${layout.width}px`, height: `${layout.height}px` })
        .children(
          useGpu
            ? GpuGraphLayer(h, {
                key: `${prefix}-gpu`,
                width: layout.width,
                height: layout.height,
                nodes: activeGpuNodes,
                packed: activeGpuPacked,
                selectionActive: selectedId !== null,
                onSelectNode: (id) =>
                  options.onState(splineGraphPress({ ...state, selectedId, focusedId }, id)),
                testId: `${prefix}-gpu-layer`
              })
            : h.svg
                .class("oa-spline-graph-edges")
                .attrs({
                  viewBox: `0 0 ${layout.width} ${layout.height}`,
                  width: String(layout.width),
                  height: String(layout.height),
                  fill: "none",
                  "aria-hidden": "true"
                })
                .children(
                  haloRadius > 0
                    ? h.circle.attrs({
                        class: "oa-spline-graph-halo",
                        cx: String(layout.center.x),
                        cy: String(layout.center.y),
                        r: String(haloRadius)
                      })
                    : null,
                  ...layout.edges.map((edge) =>
                    h.path.key(edge.id).attrs({
                      class: "oa-spline-graph-edge",
                      d: edge.d,
                      "data-near": selectedId === null ? undefined : touches(edge) ? "true" : "false"
                    })
                  )
                ),
          ...(useGpu
            ? gpuDomOverlayNodes.map((placed) => renderDomPlacedNode(placed, true))
            : layout.nodes.map((placed) => renderDomPlacedNode(placed, false)))
        )
      )
    )

  // `Row` and `GlyphTile` type their slots loosely. Nothing here needs a service.
  const rows = RowList(h, {
    label: options.label,
    testId: `${prefix}-list`,
    children: listedSlice.map((placed) =>
      Row(h, {
        key: `row-${placed.node.id}`,
        label: placed.node.label,
        ring: { ...ringOf(placed.node, false), decorative: false, label: splineGraphStateLabel(placed.node) },
        size: "nav",
        selected: placed.node.id === selectedId,
        onSelect: options.onState(splineGraphPress({ ...state, selectedId, focusedId }, placed.node.id)),
        testId: `${prefix}-row-${placed.node.id}`
      })
    )
  }) as unknown as UiSlot<Msg, never>
  // The list finds a node by name once there are too many to scan.
  const list = h.div.class("oa-spline-graph-list").children(
    findOffered
      ? Input(h, {
        value: state.query ?? "",
        placeholder: "Filter",
        size: "sm",
        ariaLabel: `Filter ${options.label.toLowerCase()}`,
        testId: `${prefix}-filter`,
        onInput: (value) => options.onState({ ...state, query: value })
      }) as unknown as UiSlot<Msg, never>
      : null,
    listed.length === 0 ? h.p.class("oa-spline-graph-none").children("No matches") : rows
  )

  const viewToggle = GlyphTile(h, {
    icon: view === "list" ? "rings" : "rows",
    label: view === "list" ? "Graph" : "List",
    size: "dock",
    onPress: options.onState({ ...state, view: view === "list" ? "graph" : "list" }),
    testId: `${prefix}-view`
  }) as unknown as UiSlot<Msg, never>

  return h.div
    .class(options.className ? `oa-spline-graph ${options.className}` : "oa-spline-graph")
    .attrs({
      "data-layout": layoutKind,
      "data-view": view,
      "data-selected": selectedId !== null ? "true" : undefined,
      "data-compact": options.compact === true ? "true" : undefined,
      "data-fit": options.fitWidth !== undefined || options.compact === true ? "true" : undefined,
      "data-pans": options.pans === undefined ? undefined : options.pans ? "true" : "false",
      "data-nodes": String(layout.nodes.length),
      "data-gpu-layer": useGpu ? "active" : undefined,
      "data-testid": options.testId
    })
    .children(
      options.rail !== undefined
        ? h.div.class("oa-spline-graph-rail").children(options.rail)
        : null,
      h.div.class("oa-spline-graph-stage").children(
        view === "list" ? list : canvas,
        // The same data as a list, for assistive technology.
        view === "list" ? null : h.ul
          .class("oa-sr-only")
          .attrs({ "aria-label": `${options.label} list`, "data-testid": `${prefix}-outline` })
          .children(
            ...outlineItems.map((item) =>
              h.li.key(`outline-${item.id}`).attrs({ "data-level": String(item.level) }).children(
                item.connections.length > 0
                  ? `${item.name}. Connects to ${item.connections.join(", ")}.`
                  : `${item.name}.`
              )
            )
          ),
        listOffered || options.corner !== undefined
          ? h.div.class("oa-spline-graph-corner").children(
            options.corner ?? null,
            listOffered ? viewToggle : null
          )
          : null,
        selectedId !== null && options.inspector !== undefined
          ? h.div
            .class("oa-spline-graph-inspector")
            .attrs({ "data-testid": `${prefix}-inspector` })
            .children(options.inspector)
          : null
      )
    )
}

// ---------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------

export interface SplineGraphInspectorMenuItem<Msg> {
  readonly value: string
  /** At most 3 words. */
  readonly label: string
  readonly danger?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly testId?: string | undefined
  readonly onPick: Msg
}

export interface SplineGraphInspectorDetail {
  readonly label: string
  readonly value: string
}

export interface SplineGraphInspectorOptions<Msg> {
  /** A prefix for the keys of the menu and the details block. */
  readonly key: string
  /** Layer 0 of the node: name, ring, at most 4 facts, one state button. */
  readonly card: InspectorCardOptions<Msg>
  /** The state button as a link, when the action leaves the page. */
  readonly link?: { readonly label: string; readonly href: string; readonly testId?: string | undefined } | undefined
  /** Every other action, behind `···`. */
  readonly menu?: ReadonlyArray<SplineGraphInspectorMenuItem<Msg>> | undefined
  /** IDs, paths and other internals. Closed until asked for. */
  readonly details?: ReadonlyArray<SplineGraphInspectorDetail> | undefined
  readonly detailsOpen?: boolean | undefined
  readonly onDetailsOpen?: ((open: boolean) => Msg) | undefined
  readonly testId?: string | undefined
}

/**
 * The inspector of a graph node: an `InspectorCard`, then a `···` menu for the
 * other actions and a closed `Details` block for internals. Pass it to
 * `SplineGraph` as `inspector`.
 */
export const SplineGraphInspector = <Msg>(h: Html.H<Msg>, options: SplineGraphInspectorOptions<Msg>) => {
  const menu = options.menu ?? []
  const details = options.details ?? []
  const prefix = options.testId ?? "inspector"
  return h.div
    .class("oa-spline-graph-inspect")
    .attrs({ "data-testid": options.testId })
    .children(
      InspectorCard(h, { ...options.card, testId: options.card.testId ?? `${prefix}-card` }),
      options.link !== undefined
        ? ButtonLink(h, {
          href: options.link.href,
          color: "secondary",
          variant: "outline",
          size: "sm",
          block: true,
          attrs: { "data-testid": options.link.testId },
          children: options.link.label
        })
        : null,
      menu.length > 0 || details.length > 0
        ? h.div.class("oa-spline-graph-more").children(
          details.length > 0 && options.onDetailsOpen !== undefined
            ? Advanced(h, {
              key: `${options.key}-details`,
              open: options.detailsOpen === true,
              onOpenChange: options.onDetailsOpen,
              label: "Details",
              testId: `${prefix}-details`,
              children: h.dl.class("oa-spline-graph-details").children(
                ...details.map((detail, index) =>
                  h.div.key(`detail-${index}`).children(h.dt(detail.label), h.dd(detail.value))
                )
              )
            })
            : h.span(),
          menu.length > 0
            ? Menu(h, {
              key: `${options.key}-menu`,
              props: {
                triggerLabel: "More",
                iconOnly: true,
                triggerIcon: "more-horizontal",
                triggerVariant: "ghost",
                triggerSize: "sm",
                side: "bottom",
                align: "end",
                testId: `${prefix}-more`,
                items: menu.map((item) => ({
                  value: item.value,
                  label: item.label,
                  ...(item.danger !== undefined ? { danger: item.danger } : {}),
                  ...(item.disabled !== undefined ? { disabled: item.disabled } : {}),
                  ...(item.testId !== undefined ? { testId: item.testId } : {})
                }))
              },
              onEmit: {
                Picked: ({ value }) => menu.find((item) => item.value === value)?.onPick
              }
            })
            : null
        )
        : null
    )
}
