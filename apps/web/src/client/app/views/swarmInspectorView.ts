// Firm reason: 6 (Swarm transfer inspector: a 260px on-demand card with one state button, and raw pieces, hashes, peers, trackers and files under Details #14371, Darklit #14433).
import { Html } from "effect/ui/html"
import { Advanced, InspectorCard, MoreMenu, Row, RowList } from "@openagentsinc/ui"
import {
  SwarmPieceMapGrid,
  SwarmSourceBreakdownBar,
  swarmTransferRing
} from "@openagentsinc/ui/desktop-kit"
import { Icon } from "@openagentsinc/ui/icons"
import { Button } from "@openagentsinc/ui/primitives"
import { formatLocalBytes, formatLocalSpeed } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import {
  type AppModel,
  type AppSwarmPeer,
  type AppSwarmTorrentRow,
  redactClientTrackerUrl
} from "../schemas.ts"
import {
  computeSwarmProgressRatio,
  swarmRowActionMsg,
  swarmRowActions
} from "./swarmRowActions.ts"

const truncateHash = (value: string, head = 12, tail = 8): string => {
  if (!value) return "—"
  if (value.length <= head + tail + 3) return value
  return `${value.slice(0, head)}…${value.slice(-tail)}`
}

const formatRelativeTimer = (targetMs: number, nowMs = Date.now()): string => {
  if (!targetMs || targetMs <= 0) return "—"
  const diffSec = Math.round((targetMs - nowMs) / 1000)
  if (Math.abs(diffSec) < 2) return "now"
  if (diffSec > 0) {
    const mins = Math.floor(diffSec / 60)
    const secs = diffSec % 60
    return mins > 0 ? `in ${mins}m ${secs}s` : `in ${secs}s`
  }
  const ago = Math.abs(diffSec)
  const mins = Math.floor(ago / 60)
  const secs = ago % 60
  return mins > 0 ? `${mins}m ${secs}s ago` : `${secs}s ago`
}

const formatPeerFlags = (peer: AppSwarmPeer): string => {
  const d = peer.amInterested ? (peer.peerChoking ? "d" : "D") : "."
  const u = peer.peerInterested ? (peer.amChoking ? "u" : "U") : "."
  const v2 = peer.protocol.includes("v2") || peer.protocol === "Hybrid" ? "2" : "1"
  const lan = peer.isLan ? "L" : "W"
  return `${d}${u}${v2}${lan}`
}

const EDITION_RAW: Readonly<Record<string, string>> = {
  hybrid: "BEP 52 hybrid v1+v2",
  v2: "BEP 52 v2",
  v1: "BitTorrent v1"
}

const HEADER_GATE_RAW: Readonly<Record<string, string>> = {
  admitted: "Piece-0 GGUF/Safetensors gate: admitted",
  pending: "Piece-0 header gate: awaiting piece 0",
  rejected: "Piece-0 header gate: rejected"
}

const raw = (h: Html.H<AppMsg>, value: string, testId?: string) =>
  h.span.class("oa-swarm-raw font-mono").attrs({ "data-testid": testId, title: value }).children(value)

const heading = (h: Html.H<AppMsg>, word: string) =>
  h.h4.class("oa-swarm-details-heading").children(word)

const copyRow = (
  h: Html.H<AppMsg>,
  opts: {
    readonly keyId: string
    readonly label: string
    readonly value: string
    readonly copiedKey: string | null
    readonly testId: string
  }
) => {
  const hasVal = opts.value.trim().length > 0
  const copied = opts.copiedKey === opts.keyId
  return h.div
    .key(opts.keyId)
    .class("oa-swarm-raw-block")
    .attrs({ "data-testid": opts.testId })
    .children(
      Row(h, {
        label: opts.label,
        control: Button(h, {
          size: "xs",
          variant: "ghost",
          color: "secondary",
          uniform: true,
          disabled: !hasVal,
          attrs: {
            "aria-label": copied ? "Copied" : `Copy ${opts.label}`,
            "data-testid": `${opts.testId}-copy`
          },
          onClick: AppMsg.SwarmCopiedValue({ key: opts.keyId, text: opts.value }),
          children: Icon(h, { name: copied ? "check" : "copy", size: 14 })
        })
      }),
      raw(h, hasVal ? truncateHash(opts.value, 14, 10) : "—")
    )
}

/** The summary line: at most 12 words, always true for the state. */
const summaryFor = (torrent: AppSwarmTorrentRow): string => {
  const peers = torrent.connectedPeers
  const peerWord = peers === 1 ? "peer" : "peers"
  switch (torrent.state) {
    case "downloading":
      return `Downloading from ${peers} ${peerWord}.`
    case "verifying":
      return "Checking pieces on disk."
    case "seeding":
      return `Sharing with ${peers} ${peerWord}.`
    case "paused":
      return "Paused."
    case "error":
      return "This transfer stopped with an error."
    default:
      return "Waiting for peers."
  }
}

const renderDetails = (
  h: Html.H<AppMsg>,
  model: AppModel,
  torrent: AppSwarmTorrentRow
) => {
  const swarm = model.localModel?.swarmSeeding
  const peers = (swarm?.peers ?? []).filter((p) => !p.torrentId || p.torrentId === torrent.id)
  const trackers = swarm?.trackers ?? []
  const discovery = swarm?.discovery
  const okTrackers = trackers.filter((t) => t.status === "ok" || t.status === "announcing").length
  const copiedKey = model.swarm.copiedKey

  return h.div.class("oa-swarm-details").children(
    // Pieces and sources
    h.section.class("oa-swarm-raw-block").attrs({ "data-testid": "swarm-inspector-general" }).children(
      heading(h, "Pieces"),
      SwarmPieceMapGrid(h, {
        pieceCount: torrent.pieceCount,
        bitfieldHex: torrent.bitfieldHex,
        activePieces: torrent.activePieces,
        testId: "swarm-inspector-piece-map"
      }),
      raw(
        h,
        HEADER_GATE_RAW[torrent.headerGate] ?? "Piece-0 gate: raw checkpoint",
        "swarm-header-gate-badge"
      ),
      torrent.pieceLength > 0
        ? raw(
            h,
            `${torrent.pieceCount} pieces × ${formatLocalBytes(torrent.pieceLength)} (16 KiB SHA-256 leaves)`
          )
        : null,
      raw(h, EDITION_RAW[torrent.edition] ?? torrent.edition),
      torrent.error ? raw(h, torrent.error, "swarm-inspector-error") : null
    ),
    h.section.class("oa-swarm-raw-block").children(
      heading(h, "Sources"),
      SwarmSourceBreakdownBar(h, {
        swarmBytes: torrent.swarmBytes,
        lanBytes: torrent.lanBytes,
        hfBytes: torrent.hfBytes,
        formatBytes: formatLocalBytes,
        testId: "swarm-inspector-source-bar"
      }),
      raw(
        h,
        `↓ ${formatLocalSpeed(torrent.downloadBytesPerSec)} ↑ ${formatLocalSpeed(torrent.uploadBytesPerSec)} · ${torrent.connectedPeers} (${torrent.seeders}) · ${formatLocalBytes(torrent.uploadedBytes)}`
      )
    ),
    // Hashes
    h.section.class("oa-swarm-raw-block").children(
      heading(h, "Hashes"),
      copyRow(h, {
        keyId: `root-${torrent.id}`,
        label: "pieces_root",
        value: torrent.piecesRoot,
        copiedKey,
        testId: "swarm-copy-pieces-root"
      }),
      copyRow(h, {
        keyId: `btmh-${torrent.id}`,
        label: "btmh",
        value: torrent.btmh,
        copiedKey,
        testId: "swarm-copy-btmh"
      }),
      copyRow(h, {
        keyId: `btih-${torrent.id}`,
        label: "btih",
        value: torrent.btih,
        copiedKey,
        testId: "swarm-copy-btih"
      }),
      copyRow(h, {
        keyId: `magnet-${torrent.id}`,
        label: "Magnet",
        value: torrent.magnet,
        copiedKey,
        testId: "swarm-copy-magnet"
      })
    ),
    // Peers
    h.section.class("oa-swarm-raw-block").attrs({ "data-testid": "swarm-inspector-peers" }).children(
      heading(h, "Peers"),
      peers.length === 0
        ? h.span.class("oa-swarm-raw font-mono").attrs({ "data-testid": "swarm-inspector-peers-empty" }).children("—")
        : RowList(h, {
            label: "Peers",
            children: peers.map((peer) =>
              h.div
                .key(peer.id)
                .class("oa-swarm-raw-block")
                .attrs({ "data-testid": "swarm-peer-row" })
                .children(
                  Row(h, {
                    label: peer.client,
                    ring: peer.isLan
                      ? { state: "semantic", tone: "ok", label: "LAN" }
                      : { state: "idle", label: "WAN" }
                  }),
                  raw(h, peer.endpoint),
                  raw(
                    h,
                    `${peer.protocol} ${formatPeerFlags(peer)} ${peer.pipelineDepth} blks ↓ ${formatLocalSpeed(peer.downloadBytesPerSec)} ↑ ${formatLocalSpeed(peer.uploadBytesPerSec)} · ${formatLocalBytes(peer.downloadedBytes)} / ${formatLocalBytes(peer.uploadedBytes)}`
                  )
                )
            )
          })
    ),
    // Trackers and discovery
    h.section.class("oa-swarm-raw-block").attrs({ "data-testid": "swarm-inspector-trackers" }).children(
      heading(h, "Trackers"),
      h.div.class("oa-swarm-raw-block").attrs({ "data-testid": "swarm-inspector-discovery-sources" }).children(
        raw(h, `Trackers: ${okTrackers}/${trackers.length} active`),
        raw(
          h,
          discovery?.lsdEnabled
            ? `BEP 14 LSD: port ${discovery.lsdPort} · ${discovery.lsdAnnounces} announces · ${discovery.lsdPeerHits} hits`
            : "BEP 14 LSD: off"
        ),
        raw(
          h,
          discovery?.dhtEnabled
            ? `DHT: ${discovery.dhtStatus} · ${discovery.dhtNodes} nodes · ${discovery.dhtPeerHits} hits`
            : "DHT: off"
        ),
        raw(
          h,
          discovery?.pylonEnabled
            ? `NIP-PYLON: kind 30200/30210 (${discovery.pylonRelays ?? 1} relays · ${discovery.pylonBeacons ?? 0} beacons · ${discovery.pylonPeerHits ?? 0} btmh hits)`
            : "NIP-PYLON: off",
          "swarm-inspector-pylon-summary"
        )
      ),
      ...trackers.map((tr, idx) => {
        const safeUrl = redactClientTrackerUrl(tr.url)
        return h.div
          .key(`${safeUrl}-${idx}`)
          .class("oa-swarm-raw-block")
          .attrs({ "data-testid": "swarm-tracker-row" })
          .children(
            Row(h, {
              label: `Tier ${tr.tier}`,
              ring:
                tr.status === "ok"
                  ? { state: "semantic", tone: "ok", label: "Connected" }
                  : tr.status === "announcing"
                    ? { state: "working", label: "Announcing" }
                    : tr.status === "error"
                      ? { state: "semantic", tone: "alert", label: "Failed" }
                      : { state: "idle" }
            }),
            raw(h, safeUrl, "swarm-tracker-url"),
            raw(
              h,
              `${tr.protocol} ${tr.status} · ${tr.seeders}/${tr.leechers} · ${tr.intervalSec > 0 ? `${tr.intervalSec}s` : "—"} · ${formatRelativeTimer(tr.lastAnnounceMs)} · ${formatRelativeTimer(tr.nextAnnounceMs)}`
            )
          )
      })
    ),
    // Files
    h.section.class("oa-swarm-raw-block").attrs({ "data-testid": "swarm-inspector-files" }).children(
      heading(h, "Files"),
      ...torrent.files.map((f) =>
        h.div
          .key(f.path)
          .class("oa-swarm-raw-block")
          .attrs({ "data-testid": "swarm-file-row" })
          .children(
            Row(h, {
              label: formatLocalBytes(f.bytes),
              ring: f.verified
                ? { state: "semantic", tone: "ok", label: "Verified" }
                : { state: "working", label: "Checking" },
              control: Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                attrs: { "data-testid": "swarm-file-reveal-btn" },
                onClick: AppMsg.SwarmClickedAction({
                  action: "revealInFinder",
                  torrentId: torrent.id,
                  filePath: f.path
                }),
                children: "Open folder"
              })
            }),
            raw(h, f.relativePath || f.path),
            raw(h, `sha256 ${f.sha256 ? truncateHash(f.sha256, 10, 8) : "—"}`),
            raw(h, `pieces_root ${f.piecesRoot ? truncateHash(f.piecesRoot, 10, 8) : "—"}`)
          )
      )
    )
  )
}

export const renderSwarmDetailInspector = (
  h: Html.H<AppMsg>,
  model: AppModel,
  torrent: AppSwarmTorrentRow
) => {
  const pct = Math.round(computeSwarmProgressRatio(torrent) * 100)
  const paused = torrent.state === "paused"
  const speed =
    torrent.downloadBytesPerSec > 0
      ? `${formatLocalSpeed(torrent.downloadBytesPerSec)} down`
      : `${formatLocalSpeed(torrent.uploadBytesPerSec)} up`
  const actions = swarmRowActions(torrent).slice(1)
  return h.div
    .class("oa-swarm-raw-block")
    .attrs({ "data-testid": "swarm-detail-inspector" })
    .children(
      InspectorCard(h, {
        name: torrent.displayName,
        ring: swarmTransferRing(torrent.state),
        bullets: [
          formatLocalBytes(torrent.totalBytes),
          `${pct}% verified`,
          speed,
          `${torrent.connectedPeers} ${torrent.connectedPeers === 1 ? "peer" : "peers"}`
        ],
        summary: summaryFor(torrent),
        action: {
          label: paused ? "Resume" : "Pause",
          disabled: model.swarm.busy,
          onPress: AppMsg.SwarmClickedAction({
            action: paused ? "resume" : "pause",
            torrentId: torrent.id,
            filePath: torrent.filePath
          })
        },
        testId: "swarm-inspector-card"
      }),
      // Details open on the left; the other actions and Close keep the right edge.
      h.div.class("oa-swarm-inspect-more").children(
        Advanced(h, {
          key: `swarm-details-${torrent.id}`,
          label: "Details",
          open: model.swarm.detailsOpen,
          onOpenChange: (open) => AppMsg.SwarmToggledDetails({ open }),
          testId: "swarm-inspector-details",
          children: renderDetails(h, model, torrent)
        }),
        h.div.class("oa-swarm-control-row").children(
          MoreMenu(h, {
            key: `swarm-inspector-more-${torrent.id}`,
            label: `More for ${torrent.displayName}`,
            items: actions,
            onPick: (action) => swarmRowActionMsg(torrent, action),
            testId: "swarm-inspector-more"
          }),
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            uniform: true,
            attrs: { "aria-label": "Close", "data-testid": "swarm-inspector-close" },
            onClick: AppMsg.SwarmClosedInspector(),
            children: Icon(h, { name: "x", size: 14 })
          })
        )
      )
    )
}
