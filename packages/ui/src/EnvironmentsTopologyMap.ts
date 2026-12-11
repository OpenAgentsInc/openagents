import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import type { InspectorCardAction } from "./InspectorCard.ts"
import {
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraph,
  type SplineGraphEdge,
  SplineGraphInspector,
  type SplineGraphInspectorDetail,
  type SplineGraphInspectorMenuItem,
  splineGraphInspectorRing,
  type SplineGraphNode,
  type SplineGraphRing,
  SplineGraphState
} from "./SplineGraph.ts"
import type { UiSlot } from "./types.ts"
import { WordSwitcher } from "./WordSwitcher.ts"

/**
 * The Environments map (docs/design/DESIGN-SYSTEM.md §5.4, roadmap 6.2).
 *
 * You at the center, with your machines, sandboxes and accounts as ring nodes
 * on one `SplineGraph`. Selecting a node opens its inspector: the name, at
 * most 4 facts, one state button, a `···` menu and a closed `Details` block
 * for internals. The web page and the app pane both draw this.
 */

/**
 * A node's state. `running` is a green ring, `stopped` a dim ring, `starting`
 * the working arc, `failed` a coral ring, `waiting` an amber ring and
 * `current` the bright ring of the one in use.
 */
export const TopologyNodeStatus = Schema.Literals([
  "running",
  "stopped",
  "starting",
  "failed",
  "waiting",
  "current"
])
export type TopologyNodeStatus = typeof TopologyNodeStatus.Type

export const TopologyNodeKind = Schema.Literals(["machine", "sandbox", "account"])
export type TopologyNodeKind = typeof TopologyNodeKind.Type

export const TopologyMapMode = Schema.Literals(["all", "machines", "sandboxes"])
export type TopologyMapMode = typeof TopologyMapMode.Type

/** What the caller keeps in its model. */
export const TopologyMapState = Schema.Struct({
  graph: SplineGraphState,
  mode: TopologyMapMode,
  detailsOpen: Schema.Boolean
})
export type TopologyMapState = typeof TopologyMapState.Type

export const TOPOLOGY_MAP_INITIAL_STATE: TopologyMapState = {
  graph: SPLINE_GRAPH_INITIAL_STATE,
  mode: "all",
  detailsOpen: false
}

type UpTo4<T> =
  | readonly []
  | readonly [T]
  | readonly [T, T]
  | readonly [T, T, T]
  | readonly [T, T, T, T]

export interface TopologyItem<Msg> {
  readonly id: string
  readonly kind: TopologyNodeKind
  /** The name. 1 to 3 words. */
  readonly label: string
  readonly status: TopologyNodeStatus
  /** The state in one or two words: `Running`, `Offline`, `In use`. */
  readonly stateLabel: string
  /** At most 4 facts of at most 5 words. */
  readonly facts?: UpTo4<string> | undefined
  /** The one state button. */
  readonly action?: InspectorCardAction<Msg> | undefined
  /** The state button as a link, when the action leaves the page. */
  readonly link?: { readonly label: string; readonly href: string; readonly testId?: string | undefined } | undefined
  /** Every other action, behind `···`. */
  readonly menu?: ReadonlyArray<SplineGraphInspectorMenuItem<Msg>> | undefined
  /** Internals: addresses, paths, versions. Closed until asked for. */
  readonly details?: ReadonlyArray<SplineGraphInspectorDetail> | undefined
}

export interface EnvironmentsTopologyMapOptions<Msg, R = never> {
  /** A prefix for the keys of the components inside. */
  readonly key: string
  /** The center. Defaults to `You`. */
  readonly centreLabel?: string | undefined
  readonly items: ReadonlyArray<TopologyItem<Msg>>
  readonly state: TopologyMapState
  readonly onState: (state: TopologyMapState) => Msg
  /** Glyph tiles or a menu for the top right corner, such as `+`. */
  readonly corner?: UiSlot<Msg, R> | undefined
  /** A tighter layout for a phone. */
  readonly compact?: boolean | undefined
  /** The width the map must fit, in px. */
  readonly fitWidth?: number | undefined
  readonly testId?: string | undefined
}

export const TOPOLOGY_CENTRE_ID = "you"

const ringOfStatus: Record<TopologyNodeStatus, SplineGraphRing> = {
  running: "ok",
  stopped: "idle",
  starting: "working",
  failed: "alert",
  waiting: "warn",
  current: "current"
}

const groupOfKind: Record<TopologyNodeKind, string> = {
  machine: "machines",
  sandbox: "sandboxes",
  account: "accounts"
}

/** The items a mode shows. Accounts belong to `all`. */
export const filterTopologyItems = <Item extends { readonly kind: TopologyNodeKind }>(
  items: ReadonlyArray<Item>,
  mode: TopologyMapMode
): ReadonlyArray<Item> =>
  mode === "all"
    ? items
    : items.filter((item) => item.kind === (mode === "machines" ? "machine" : "sandbox"))

/** The graph of a set of items: you at the center, one spoke to each. */
export const topologyGraph = (
  items: ReadonlyArray<{
    readonly id: string
    readonly kind: TopologyNodeKind
    readonly label: string
    readonly status: TopologyNodeStatus
    readonly stateLabel: string
  }>,
  centreLabel = "You"
): { readonly nodes: ReadonlyArray<SplineGraphNode>; readonly edges: ReadonlyArray<SplineGraphEdge> } => {
  // Machines, then sandboxes, then accounts, so each kind sits together.
  const ordered = (["machine", "sandbox", "account"] as const).flatMap((kind) =>
    items.filter((item) => item.kind === kind)
  )
  return {
    nodes: [
      { id: TOPOLOGY_CENTRE_ID, label: centreLabel, kind: "person", stateLabel: "This device" },
      ...ordered.map((item): SplineGraphNode => ({
        id: item.id,
        label: item.label,
        ring: ringOfStatus[item.status],
        kind: "thing",
        group: groupOfKind[item.kind],
        stateLabel: item.stateLabel
      }))
    ],
    edges: ordered.map((item) => ({ from: TOPOLOGY_CENTRE_ID, to: item.id }))
  }
}

export const EnvironmentsTopologyMap = <Msg, R = never>(
  h: Html.H<Msg>,
  options: EnvironmentsTopologyMapOptions<Msg, R>
) => {
  const state = options.state
  const prefix = options.testId ?? "environments-map"
  const hasMachines = options.items.some((item) => item.kind === "machine")
  const hasSandboxes = options.items.some((item) => item.kind === "sandbox")
  const mode: TopologyMapMode = hasMachines && hasSandboxes ? state.mode : "all"
  const items = filterTopologyItems(options.items, mode)
  const graph = topologyGraph(items, options.centreLabel)
  const selected = items.find((item) => item.id === state.graph.selectedId)
  const selectedNode = graph.nodes.find((node) => node.id === selected?.id)
  return SplineGraph(h, {
    label: "Environments",
    nodes: graph.nodes,
    edges: graph.edges,
    rootId: TOPOLOGY_CENTRE_ID,
    running: items.some((item) => item.status === "starting"),
    compact: options.compact,
    fitWidth: options.fitWidth,
    state: state.graph,
    // A new selection starts with its details closed.
    onState: (next) =>
      options.onState({
        ...state,
        graph: next,
        detailsOpen: next.selectedId === state.graph.selectedId ? state.detailsOpen : false
      }),
    rail: hasMachines && hasSandboxes
      ? WordSwitcher(h, {
        key: `${options.key}-mode`,
        label: "Show",
        words: [
          { value: "all", word: "All" },
          { value: "machines", word: "Machines" },
          { value: "sandboxes", word: "Sandboxes" }
        ],
        value: mode,
        onSelect: (value) => options.onState({ ...state, mode: value }),
        testId: `${prefix}-mode`
      })
      : undefined,
    corner: options.corner,
    inspector: selected !== undefined && selectedNode !== undefined
      ? SplineGraphInspector(h, {
        key: `${options.key}-inspector-${selected.id}`,
        card: {
          name: selected.label,
          ring: splineGraphInspectorRing(selectedNode),
          bullets: selected.facts,
          summary: selected.stateLabel,
          action: selected.action
        },
        link: selected.link,
        menu: selected.menu,
        details: selected.details,
        detailsOpen: state.detailsOpen,
        onDetailsOpen: (open) => options.onState({ ...state, detailsOpen: open }),
        testId: `${prefix}-inspector`
      })
      : undefined,
    testId: prefix
  })
}
