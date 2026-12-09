// Firm reason: 6 (Swarm primitives: transfer rows, empty state, and the monochrome throughput, piece-map and source details #14371, #14433).
import type { Html } from "effect/ui/html"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { type MenuActionItem, MoreMenu } from "../Menu.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"
import {
  SplineGraph,
  type SplineGraphEdge,
  type SplineGraphNode,
  type SplineGraphState
} from "../SplineGraph.ts"
import type { UiSlot } from "../types.ts"

export interface SwarmSparklineSample {
  readonly downBps: number
  readonly upBps: number
}

export interface SwarmThroughputSparklineOptions {
  readonly samples: ReadonlyArray<SwarmSparklineSample>
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly testId?: string | undefined
}

const buildSparklinePath = (
  values: ReadonlyArray<number>,
  maxVal: number,
  width: number,
  height: number,
  padY = 3
): { readonly line: string; readonly area: string } => {
  const count = values.length
  if (count === 0) return { line: "", area: "" }
  const usableH = Math.max(4, height - padY * 2)
  const pts = values.map((v, i) => {
    const x = count === 1 ? width : (i / (count - 1)) * width
    const ratio = maxVal > 0 ? Math.min(1, Math.max(0, v / maxVal)) : 0
    const y = height - padY - ratio * usableH
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) }
  })
  const first = pts[0]!
  const last = pts[pts.length - 1]!
  const line = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ")
  const area = `${line} L${last.x},${height} L${first.x},${height} Z`
  return { line, area }
}

export const SwarmThroughputSparkline = <Msg>(
  h: Html.H<Msg>,
  options: SwarmThroughputSparklineOptions
) => {
  const width = options.width ?? 156
  const height = options.height ?? 32
  const padded: ReadonlyArray<SwarmSparklineSample> =
    options.samples.length >= 2
      ? options.samples
      : [
          { downBps: 0, upBps: 0 },
          ...(options.samples.length === 1 ? options.samples : [{ downBps: 0, upBps: 0 }])
        ]
  let peak = 1024 * 64 // minimum 64 KB/s scale so idle stays flat at baseline
  for (const s of padded) {
    if (s.downBps > peak) peak = s.downBps
    if (s.upBps > peak) peak = s.upBps
  }
  const downPaths = buildSparklinePath(
    padded.map((s) => s.downBps),
    peak,
    width,
    height
  )
  const upPaths = buildSparklinePath(
    padded.map((s) => s.upBps),
    peak,
    width,
    height
  )

  return h.svg
    .class("oa-swarm-sparkline shrink-0")
    .attrs({
      viewBox: `0 0 ${width} ${height}`,
      width: String(width),
      height: String(height),
      role: "img",
      "aria-label": "Throughput",
      "data-testid": options.testId ?? "swarm-throughput-sparkline"
    })
    .children(
      downPaths.line
        ? h.path.attrs({
            class: "oa-swarm-sparkline-down",
            d: downPaths.line,
            fill: "none",
            "stroke-width": "1.5",
            "stroke-linecap": "round",
            "stroke-linejoin": "round"
          })
        : null,
      upPaths.line
        ? h.path.attrs({
            class: "oa-swarm-sparkline-up",
            d: upPaths.line,
            fill: "none",
            "stroke-width": "1.5",
            "stroke-linecap": "round",
            "stroke-linejoin": "round"
          })
        : null
    )
}

export interface SwarmPieceActiveEntry {
  readonly index: number
  readonly source: "swarm" | "hf"
  readonly receivedBlocks: number
  readonly totalBlocks: number
}

export type SwarmPieceVisualState = "verified" | "swarm" | "hf" | "missing"

export interface SwarmPieceMapGridOptions {
  readonly pieceCount: number
  readonly bitfieldHex: string
  readonly activePieces: ReadonlyArray<SwarmPieceActiveEntry>
  readonly maxCells?: number | undefined
  readonly testId?: string | undefined
}

export const decodeBitfieldPieceVerified = (
  bitfieldHex: string,
  pieceIndex: number
): boolean => {
  if (pieceIndex < 0) return false
  const byteIndex = pieceIndex >> 3
  const hexOffset = byteIndex * 2
  if (hexOffset + 2 > bitfieldHex.length) return false
  const byteVal = Number.parseInt(bitfieldHex.slice(hexOffset, hexOffset + 2), 16)
  if (!Number.isFinite(byteVal)) return false
  const mask = 0x80 >> (pieceIndex & 7)
  return (byteVal & mask) !== 0
}

export const SwarmPieceMapGrid = <Msg>(
  h: Html.H<Msg>,
  options: SwarmPieceMapGridOptions
) => {
  const totalPieces = Math.max(0, Math.trunc(options.pieceCount))
  const maxCells = Math.max(16, Math.min(256, options.maxCells ?? 192))
  const cellCount = totalPieces === 0 ? 0 : Math.min(totalPieces, maxCells)

  const activeByPiece = new Map<number, SwarmPieceActiveEntry>()
  for (const ap of options.activePieces) {
    activeByPiece.set(ap.index, ap)
  }

  let verifiedPiecesCount = 0
  for (let p = 0; p < totalPieces; p++) {
    if (decodeBitfieldPieceVerified(options.bitfieldHex, p)) {
      verifiedPiecesCount += 1
    }
  }

  const cells = Array.from({ length: cellCount }, (_, cellIdx) => {
    const startPiece = Math.floor((cellIdx * totalPieces) / cellCount)
    const endPiece = Math.max(
      startPiece + 1,
      Math.floor(((cellIdx + 1) * totalPieces) / cellCount)
    )
    let state: SwarmPieceVisualState = "missing"
    let allVerified = true
    let anySwarm = false
    let anyHf = false
    let detailSuffix = ""

    for (let p = startPiece; p < endPiece; p++) {
      const active = activeByPiece.get(p)
      if (active) {
        if (active.source === "swarm") {
          anySwarm = true
          detailSuffix = ` (${active.receivedBlocks}/${active.totalBlocks} blocks)`
        } else {
          anyHf = true
        }
      }
      if (!decodeBitfieldPieceVerified(options.bitfieldHex, p)) {
        allVerified = false
      }
    }

    if (anySwarm) state = "swarm"
    else if (anyHf) state = "hf"
    else if (allVerified) state = "verified"

    const rangeLabel =
      endPiece - startPiece === 1
        ? `Piece #${startPiece}`
        : `Pieces #${startPiece}–${endPiece - 1}`
    const stateLabel =
      state === "verified"
        ? "Verified"
        : state === "swarm"
          ? `From peers${detailSuffix}`
          : state === "hf"
            ? "From mirror"
            : "Missing"

    return h.span
      .key(`pm-${cellIdx}`)
      .class(`oa-swarm-piece-cell oa-swarm-piece-cell--${state}`)
      .attrs({
        "data-piece-state": state,
        title: `${rangeLabel} · ${stateLabel}`
      })
  })

  return h.div
    .class("oa-swarm-piece-map-wrap")
    .attrs({
      "data-testid": options.testId ?? "swarm-piece-map",
      "data-total-pieces": String(totalPieces),
      "data-verified-pieces": String(verifiedPiecesCount)
    })
    .children(
      cellCount > 0
        ? h.div.class("oa-swarm-piece-grid").children(...cells)
        : h.div
            .class("oa-swarm-piece-empty")
            .children("No pieces yet"),
      h.div.class("oa-swarm-piece-legend").children(
        h.span.class("oa-swarm-piece-legend-item").children(
          h.span.class("oa-swarm-piece-dot oa-swarm-piece-cell--verified"),
          h.span(`Verified ${verifiedPiecesCount}/${totalPieces}`)
        ),
        h.span.class("oa-swarm-piece-legend-item").children(
          h.span.class("oa-swarm-piece-dot oa-swarm-piece-cell--swarm"),
          h.span("Peers")
        ),
        h.span.class("oa-swarm-piece-legend-item").children(
          h.span.class("oa-swarm-piece-dot oa-swarm-piece-cell--hf"),
          h.span("Mirror")
        ),
        h.span.class("oa-swarm-piece-legend-item").children(
          h.span.class("oa-swarm-piece-dot oa-swarm-piece-cell--missing"),
          h.span("Missing")
        )
      )
    )
}

export interface SwarmSourceBreakdownBarOptions {
  readonly swarmBytes: number
  readonly lanBytes: number
  readonly hfBytes: number
  readonly formatBytes: (bytes: number) => string
  readonly testId?: string | undefined
}

export const SwarmSourceBreakdownBar = <Msg>(
  h: Html.H<Msg>,
  options: SwarmSourceBreakdownBarOptions
) => {
  const lan = Math.max(0, options.lanBytes)
  const wanSwarm = Math.max(0, options.swarmBytes - lan)
  const hf = Math.max(0, options.hfBytes)
  const total = Math.max(1, lan + wanSwarm + hf)
  const lanPct = Number(((lan / total) * 100).toFixed(1))
  const wanPct = Number(((wanSwarm / total) * 100).toFixed(1))
  const hfPct = Number(((hf / total) * 100).toFixed(1))

  return h.div
    .class("oa-swarm-breakdown")
    .attrs({ "data-testid": options.testId ?? "swarm-source-breakdown" })
    .children(
      h.div.class("oa-swarm-breakdown-track").children(
        lan > 0
          ? h.div
              .class("oa-swarm-breakdown-seg oa-swarm-breakdown-seg--lan")
              .style({ width: `${lanPct}%` })
          : null,
        wanSwarm > 0
          ? h.div
              .class("oa-swarm-breakdown-seg oa-swarm-breakdown-seg--swarm")
              .style({ width: `${wanPct}%` })
          : null,
        hf > 0
          ? h.div
              .class("oa-swarm-breakdown-seg oa-swarm-breakdown-seg--hf")
              .style({ width: `${hfPct}%` })
          : null
      ),
      h.div.class("oa-swarm-breakdown-legend").children(
        h.span(`Peers ${options.formatBytes(wanSwarm)}`),
        h.span(`LAN ${options.formatBytes(lan)}`),
        h.span(`Mirror ${options.formatBytes(hf)}`)
      )
    )
}

/** The states a transfer can be in. */
export type SwarmTransferState =
  | "downloading"
  | "verifying"
  | "seeding"
  | "paused"
  | "error"
  | "idle"
  | (string & {})

/**
 * The ring for a transfer (docs/design/DESIGN-BIBLE.md §3.5): working while
 * bytes move, green when complete or seeding, amber when paused, coral on
 * error, and idle otherwise.
 */
export const swarmTransferRing = (state: SwarmTransferState): RingGlyphOptions => {
  switch (state) {
    case "downloading":
      return { state: "working", label: "Downloading" }
    case "verifying":
      return { state: "working", label: "Checking" }
    case "seeding":
      return { state: "semantic", tone: "ok", label: "Seeding" }
    case "paused":
      return { state: "semantic", tone: "warn", label: "Paused" }
    case "error":
      return { state: "semantic", tone: "alert", label: "Failed" }
    default:
      return { state: "idle" }
  }
}

export interface SwarmTransferItem {
  readonly id: string
  /** `group` is a bundle of shards. It opens and closes instead of selecting. */
  readonly kind: "transfer" | "group"
  readonly name: string
  readonly state: SwarmTransferState
  /** One muted value: progress or size. */
  readonly value: string
  /** Secondary status line: state, peers/seeders/leechers, rate, or error. */
  readonly subtitle?: string | undefined
  readonly selected?: boolean | undefined
  /** A shard inside an open group. */
  readonly nested?: boolean | undefined
  /** Whether a group is open. */
  readonly open?: boolean | undefined
  /** The row's `···` actions. Destructive items go last. */
  readonly actions?: ReadonlyArray<MenuActionItem> | undefined
}

export interface SwarmTransferListOptions<Msg> {
  readonly label?: string | undefined
  readonly items: ReadonlyArray<SwarmTransferItem>
  /** A transfer row was pressed. */
  readonly onSelect: (id: string) => Msg
  /** A group row was pressed. */
  readonly onToggle: (id: string) => Msg
  /** A `···` item was picked. */
  readonly onPick: (id: string, action: string) => Msg | undefined
  readonly testId?: string | undefined
}

/**
 * The transfer list: flat rows with a ring, a name and size/progress, clear
 * secondary status metadata, and every other action behind `···`
 * (docs/design/COMPONENT-LIBRARY.md §4.3).
 */
export const SwarmTransferList = <Msg>(h: Html.H<Msg>, options: SwarmTransferListOptions<Msg>) =>
  RowList(h, {
    label: options.label ?? "Transfers",
    className: "oa-swarm-list",
    testId: options.testId,
    children: options.items.map((item) =>
      item.kind === "group"
        ? Row(h, {
          key: `group-${item.id}`,
          ring: swarmTransferRing(item.state),
          pair: { primary: item.name, muted: item.value },
          size: "settings",
          className: "oa-swarm-row oa-swarm-row-group",
          onSelect: options.onToggle(item.id),
          testId: `swarm-group-${item.id}`,
          control: Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            uniform: true,
            attrs: {
              "aria-expanded": item.open ? "true" : "false",
              "aria-label": item.open ? "Hide shards" : "Show shards",
              "data-testid": `swarm-group-toggle-${item.id}`
            },
            onClick: options.onToggle(item.id),
            children: Icon(h, { name: item.open ? "chevron-down" : "chevron-right", size: 14 })
          })
        })
        : Row(h, {
          key: `transfer-${item.id}`,
          ring: swarmTransferRing(item.state),
          pair: { primary: item.name, muted: item.value },
          subtitle: item.subtitle,
          subtitleTestId: item.subtitle ? `swarm-row-meta-${item.id}` : undefined,
          subtitleTone: item.state === "error" ? "alert" : "muted",
          size: "settings",
          selected: item.selected === true,
          className: item.nested
            ? item.subtitle
              ? "oa-swarm-row oa-swarm-row-nested oa-swarm-row--rich"
              : "oa-swarm-row oa-swarm-row-nested"
            : item.subtitle
              ? "oa-swarm-row oa-swarm-row--rich"
              : "oa-swarm-row",
          onSelect: options.onSelect(item.id),
          testId: `swarm-row-${item.id}`,
          control: item.actions !== undefined && item.actions.length > 0
            // The menu's items are not visible until it opens.
            ? h.span.attr("data-words", "skip").children(
              MoreMenu(h, {
                key: `swarm-row-more-${item.id}`,
                label: `More for ${item.name}`,
                items: item.actions,
                onPick: (action) => options.onPick(item.id, action),
                testId: `swarm-row-more-${item.id}`
              })
            )
            : undefined
        })
    )
  })

export interface SwarmEmptyOptions<Msg> {
  /** Two words: `No transfers`. */
  readonly words: string
  /** At most one button, such as `+` to add. */
  readonly action?: { readonly label: string; readonly onPress: Msg } | undefined
  readonly testId?: string | undefined
}

/** The empty state (DESIGN-BIBLE Part 5): an idle ring, two words, and at most one button. */
export const SwarmEmpty = <Msg>(h: Html.H<Msg>, options: SwarmEmptyOptions<Msg>) =>
  h.div
    .class("oa-swarm-empty")
    .attrs({ "data-testid": options.testId })
    .children(
      RingGlyph(h, { decorative: true, size: 14 }),
      h.span.class("oa-swarm-empty-words").children(options.words),
      options.action !== undefined
        ? Button(h, {
          size: "sm",
          variant: "ghost",
          color: "secondary",
          uniform: true,
          attrs: { "aria-label": options.action.label },
          onClick: options.action.onPress,
          children: Icon(h, { name: "plus", size: 14 })
        })
        : null
    )

/** The id of the centre node of the swarm graph: this machine. */
export const SWARM_TOPOLOGY_SELF_ID = "you"

export interface SwarmTopologyPeer {
  readonly id: string
  /** 1 to 3 words: the peer's client name. */
  readonly label: string
  /** Bytes are moving to or from this peer now. */
  readonly active: boolean
  /** The peer is on the local network. */
  readonly lan: boolean
}

/** The swarm as a graph: this machine at the centre, each peer a ring around it. */
export const swarmTopology = (
  peers: ReadonlyArray<SwarmTopologyPeer>
): { readonly nodes: ReadonlyArray<SplineGraphNode>; readonly edges: ReadonlyArray<SplineGraphEdge> } => ({
  nodes: [
    { id: SWARM_TOPOLOGY_SELF_ID, label: "You", kind: "person", ring: "current" },
    ...peers.map((peer): SplineGraphNode => ({
      id: peer.id,
      label: peer.label,
      ring: peer.active ? "working" : peer.lan ? "ok" : "idle",
      group: peer.lan ? "lan" : "wan",
      stateLabel: peer.active ? "Transferring" : peer.lan ? "Local network" : "Connected"
    }))
  ],
  edges: peers.map((peer) => ({ from: SWARM_TOPOLOGY_SELF_ID, to: peer.id }))
})

export interface SwarmTopologyGraphOptions<Msg> {
  readonly peers: ReadonlyArray<SwarmTopologyPeer>
  readonly state: SplineGraphState
  readonly onState: (state: SplineGraphState) => Msg
  /** The `InspectorCard` of the selected node. */
  readonly inspector?: UiSlot<Msg> | undefined
  readonly compact?: boolean | undefined
  /** The width the graph must fit, in px. */
  readonly fitWidth?: number | undefined
  readonly testId?: string | undefined
}

/**
 * The swarm topology (docs/design/COMPONENT-LIBRARY.md §4.27): you at the
 * centre, peers as ring nodes, working arcs while bytes move, and labels on
 * demand once the graph is busy.
 */
export const SwarmTopologyGraph = <Msg>(h: Html.H<Msg>, options: SwarmTopologyGraphOptions<Msg>) => {
  const { nodes, edges } = swarmTopology(options.peers)
  return SplineGraph(h, {
    label: "Swarm",
    nodes,
    edges,
    rootId: SWARM_TOPOLOGY_SELF_ID,
    state: options.state,
    onState: options.onState,
    running: options.peers.some((peer) => peer.active),
    compact: options.compact,
    fitWidth: options.fitWidth,
    inspector: options.inspector,
    testId: options.testId ?? "swarm-graph"
  })
}
