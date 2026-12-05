// Firm reason: 6 (Reusable @effect/ui BEP 52 Swarm telemetry primitives: dual-rate rolling sparkline, bounded Merkle piece-map grid, and byte-source breakdown bar #14371).
import type { Html } from "effect/ui/html"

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
      "aria-label": "Rolling download and upload throughput sparkline",
      "data-testid": options.testId ?? "swarm-throughput-sparkline"
    })
    .children(
      downPaths.area
        ? h.path.attrs({
            d: downPaths.area,
            fill: "rgba(16, 185, 129, 0.16)",
            stroke: "none"
          })
        : null,
      upPaths.area
        ? h.path.attrs({
            d: upPaths.area,
            fill: "rgba(56, 189, 248, 0.14)",
            stroke: "none"
          })
        : null,
      downPaths.line
        ? h.path.attrs({
            d: downPaths.line,
            fill: "none",
            stroke: "#10b981",
            "stroke-width": "1.6",
            "stroke-linecap": "round",
            "stroke-linejoin": "round"
          })
        : null,
      upPaths.line
        ? h.path.attrs({
            d: upPaths.line,
            fill: "none",
            stroke: "#38bdf8",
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
        ? "Verified BEP 52 Merkle"
        : state === "swarm"
          ? `In-flight BitTorrent Swarm${detailSuffix}`
          : state === "hf"
            ? "In-flight Hugging Face HTTPS Range"
            : "Pending"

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
            .class("text-xs text-tertiary py-2")
            .children("Awaiting BEP 52 Merkle piece tree metadata…"),
      h.div.class("oa-swarm-piece-legend").children(
        h.span.class("oa-swarm-piece-legend-item").children(
          h.span.class("oa-swarm-piece-dot oa-swarm-piece-cell--verified"),
          h.span(`Verified (${verifiedPiecesCount}/${totalPieces})`)
        ),
        h.span.class("oa-swarm-piece-legend-item").children(
          h.span.class("oa-swarm-piece-dot oa-swarm-piece-cell--swarm"),
          h.span("In-flight Swarm")
        ),
        h.span.class("oa-swarm-piece-legend-item").children(
          h.span.class("oa-swarm-piece-dot oa-swarm-piece-cell--hf"),
          h.span("In-flight HF Range")
        ),
        h.span.class("oa-swarm-piece-legend-item").children(
          h.span.class("oa-swarm-piece-dot oa-swarm-piece-cell--missing"),
          h.span("Remaining")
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
    .class("flex flex-col gap-1.5")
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
      h.div.class("flex items-center gap-4 flex-wrap text-xs text-secondary font-mono").children(
        h.span(`Swarm (WAN): ${options.formatBytes(wanSwarm)}`),
        h.span(`LAN LSD: ${options.formatBytes(lan)}`),
        h.span(`Hugging Face: ${options.formatBytes(hf)}`)
      )
    )
}
