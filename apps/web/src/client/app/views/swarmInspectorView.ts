// Firm reason: 6 (4-tab BEP 52 Swarm Client detail inspector: General & Piece Map, Connected Peers, Trackers & Discovery, and Files #14371).
import { Html } from "effect/ui/html"
import {
  SwarmPieceMapGrid,
  SwarmSourceBreakdownBar
} from "@openagentsinc/ui/desktop-kit"
import { Icon } from "@openagentsinc/ui/icons"
import { Badge, Button, EmptyMessage } from "@openagentsinc/ui/primitives"
import { formatLocalBytes, formatLocalSpeed } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import {
  type AppModel,
  type AppSwarmDiscovery,
  type AppSwarmInspectorTab,
  type AppSwarmPeer,
  type AppSwarmTorrentRow,
  type AppSwarmTracker,
  redactClientTrackerUrl
} from "../schemas.ts"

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

const renderCopyFieldCard = (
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
  const isCopied = opts.copiedKey === opts.keyId
  return h.div
    .key(opts.keyId)
    .class("oa-swarm-kv-card")
    .attrs({ "data-testid": opts.testId })
    .children(
      h.div.class("flex flex-col gap-0.5 min-w-0").children(
        h.span.class("text-[11px] uppercase tracking-wide text-tertiary").children(opts.label),
        h.span
          .class("font-mono text-xs text-primary truncate")
          .attrs({ title: hasVal ? opts.value : undefined })
          .children(hasVal ? truncateHash(opts.value, 14, 10) : "Unavailable")
      ),
      Button(h, {
        size: "xs",
        variant: "outline",
        color: isCopied ? "success" : "secondary",
        disabled: !hasVal,
        attrs: { "data-testid": `${opts.testId}-copy` },
        onClick: AppMsg.SwarmCopiedValue({ key: opts.keyId, text: opts.value }),
        children: [
          Icon(h, { name: isCopied ? "check" : "copy", size: 12 }),
          h.span(isCopied ? "Copied" : "Copy")
        ]
      })
    )
}

const renderGeneralTab = (
  h: Html.H<AppMsg>,
  torrent: AppSwarmTorrentRow,
  copiedKey: string | null
) => {
  const gateBadge: {
    readonly label: string
    readonly color: "success" | "warning" | "danger" | "secondary"
  } =
    torrent.headerGate === "admitted"
      ? { label: "Piece-0 GGUF/Safetensors Gate: Admitted", color: "success" }
      : torrent.headerGate === "pending"
        ? { label: "Piece-0 Header Gate: Awaiting Piece 0", color: "warning" }
        : torrent.headerGate === "rejected"
          ? { label: "Piece-0 Header Gate: Rejected", color: "danger" }
          : { label: "Piece-0 Gate: Raw Checkpoint", color: "secondary" }

  return h.div
    .class("flex flex-col gap-3")
    .attrs({ "data-testid": "swarm-inspector-general" })
    .children(
      h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
        h.div.class("flex items-center gap-2 flex-wrap").children(
          h.span.class("text-xs font-semibold text-primary").children("BEP 52 Merkle Piece Map"),
          Badge(h, {
            size: "sm",
            variant: "soft",
            color: gateBadge.color,
            pill: true,
            attrs: { "data-testid": "swarm-header-gate-badge" },
            children: gateBadge.label
          }),
          torrent.pieceLength > 0
            ? h.span
                .class("text-xs font-mono text-tertiary")
                .children(
                  `${torrent.pieceCount} pieces × ${formatLocalBytes(torrent.pieceLength)} (16 KiB SHA-256 leaves)`
                )
            : null
        ),
        torrent.error
          ? Badge(h, {
              size: "sm",
              variant: "soft",
              color: "danger",
              children: torrent.error
            })
          : null
      ),
      SwarmPieceMapGrid(h, {
        pieceCount: torrent.pieceCount,
        bitfieldHex: torrent.bitfieldHex,
        activePieces: torrent.activePieces,
        testId: "swarm-inspector-piece-map"
      }),
      h.div.class("flex flex-col gap-1").children(
        h.span.class("text-xs font-semibold text-primary").children("Byte Source Breakdown"),
        SwarmSourceBreakdownBar(h, {
          swarmBytes: torrent.swarmBytes,
          lanBytes: torrent.lanBytes,
          hfBytes: torrent.hfBytes,
          formatBytes: formatLocalBytes,
          testId: "swarm-inspector-source-bar"
        })
      ),
      h.div.class("oa-swarm-kv-grid").children(
        renderCopyFieldCard(h, {
          keyId: `root-${torrent.id}`,
          label: "BEP 52 pieces_root",
          value: torrent.piecesRoot,
          copiedKey,
          testId: "swarm-copy-pieces-root"
        }),
        renderCopyFieldCard(h, {
          keyId: `btmh-${torrent.id}`,
          label: "Infohash v2 (btmh)",
          value: torrent.btmh,
          copiedKey,
          testId: "swarm-copy-btmh"
        }),
        renderCopyFieldCard(h, {
          keyId: `btih-${torrent.id}`,
          label: "Infohash v1 (btih)",
          value: torrent.btih,
          copiedKey,
          testId: "swarm-copy-btih"
        }),
        renderCopyFieldCard(h, {
          keyId: `magnet-${torrent.id}`,
          label: "Public Magnet URI",
          value: torrent.magnet,
          copiedKey,
          testId: "swarm-copy-magnet"
        })
      )
    )
}

const renderPeersTab = (
  h: Html.H<AppMsg>,
  torrent: AppSwarmTorrentRow,
  allPeers: ReadonlyArray<AppSwarmPeer>
) => {
  const peers = allPeers.filter((p) => !p.torrentId || p.torrentId === torrent.id)
  if (peers.length === 0) {
    return h.div
      .class("py-4")
      .attrs({ "data-testid": "swarm-inspector-peers-empty" })
      .children(
        EmptyMessage(h, {
          icon: "users",
          title: "No active peer wire connections for this swarm",
          description:
            "Listening on TCP & LAN LSD multicast; peers connect on demand when leechers request 16 KiB Merkle blocks."
        })
      )
  }

  return h.div
    .attrs({ "data-testid": "swarm-inspector-peers" })
    .children(
      h.table.class("oa-swarm-table").children(
        h.thead.children(
          h.tr.children(
            h.th("Endpoint"),
            h.th("Scope"),
            h.th("Client"),
            h.th("Protocol"),
            h.th("Flags"),
            h.th("Pipeline"),
            h.th("Down"),
            h.th("Up"),
            h.th("Transferred")
          )
        ),
        h.tbody.children(
          ...peers.map((peer) =>
            h.tr
              .key(peer.id)
              .attrs({ "data-testid": "swarm-peer-row" })
              .children(
                h.td.class("font-mono text-xs text-primary").children(peer.endpoint),
                h.td.children(
                  Badge(h, {
                    size: "sm",
                    variant: "soft",
                    color: peer.isLan ? "success" : "info",
                    pill: true,
                    children: peer.isLan ? "LAN" : "WAN"
                  })
                ),
                h.td.class("text-xs text-primary").children(peer.client),
                h.td.class("font-mono text-xs text-secondary").children(peer.protocol),
                h.td
                  .class("font-mono text-xs text-tertiary")
                  .attrs({ title: "d/D=interested/unchoked down, u/U=peer interested/unchoked up, 2/1=BEP52/v1, L/W=LAN/WAN" })
                  .children(formatPeerFlags(peer)),
                h.td.class("font-mono text-xs tabular-nums").children(`${peer.pipelineDepth} blks`),
                h.td
                  .class("font-mono text-xs tabular-nums text-secondary")
                  .children(formatLocalSpeed(peer.downloadBytesPerSec)),
                h.td
                  .class("font-mono text-xs tabular-nums text-secondary")
                  .children(formatLocalSpeed(peer.uploadBytesPerSec)),
                h.td
                  .class("font-mono text-xs tabular-nums text-tertiary")
                  .children(
                    `↓ ${formatLocalBytes(peer.downloadedBytes)} / ↑ ${formatLocalBytes(peer.uploadedBytes)}`
                  )
              )
          )
        )
      )
    )
}

const renderTrackersTab = (
  h: Html.H<AppMsg>,
  torrent: AppSwarmTorrentRow,
  trackers: ReadonlyArray<AppSwarmTracker>,
  discovery: AppSwarmDiscovery | undefined,
  busy: boolean
) => {
  const okTrackers = trackers.filter((t) => t.status === "ok" || t.status === "announcing").length
  return h.div
    .class("flex flex-col gap-3")
    .attrs({ "data-testid": "swarm-inspector-trackers" })
    .children(
      h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
        h.div
          .class("flex items-center gap-3 flex-wrap text-xs font-mono text-secondary")
          .attrs({ "data-testid": "swarm-inspector-discovery-sources" })
          .children(
            h.span(`Trackers: ${okTrackers}/${trackers.length} active`),
            h.span("·"),
            h.span(
              discovery?.lsdEnabled
                ? `BEP 14 LAN LSD: port ${discovery.lsdPort} · ${discovery.lsdAnnounces} announces · ${discovery.lsdPeerHits} hits`
                : "BEP 14 LAN LSD: disabled"
            ),
            h.span("·"),
            h.span(
              discovery?.dhtEnabled
                ? `Mainline DHT: ${discovery.dhtStatus} (${discovery.dhtNodes} bootstrap nodes · ${discovery.dhtPeerHits} hits)`
                : "Mainline DHT: disabled"
            ),
            h.span("·"),
            h.span
              .attrs({ "data-testid": "swarm-inspector-pylon-summary" })
              .children(
                discovery?.pylonEnabled
                  ? `NIP-PYLON Nostr: kind 30200/30210 (${discovery.pylonRelays ?? 1} relays · ${discovery.pylonBeacons ?? 0} beacons · ${discovery.pylonPeerHits ?? 0} btmh hits)`
                  : "NIP-PYLON Nostr: disabled"
              )
          ),
        Button(h, {
          size: "xs",
          variant: "outline",
          color: "primary",
          disabled: busy,
          attrs: { "data-testid": "swarm-inspector-reannounce-btn" },
          onClick: AppMsg.SwarmClickedAction({
            action: "reannounce",
            torrentId: torrent.id
          }),
          children: [
            Icon(h, { name: "refresh", size: 12 }),
            h.span("Re-announce")
          ]
        })
      ),
      trackers.length === 0
        ? h.div
            .class("text-xs text-tertiary py-3")
            .children("No trackers configured (running in local-only / explicit-peer mode).")
        : h.table.class("oa-swarm-table").children(
            h.thead.children(
              h.tr.children(
                h.th("Tier"),
                h.th("Tracker URL (Redacted)"),
                h.th("Proto"),
                h.th("Status"),
                h.th("Seeds"),
                h.th("Leechers"),
                h.th("Interval"),
                h.th("Last Announce"),
                h.th("Next Announce")
              )
            ),
            h.tbody.children(
              ...trackers.map((tr, idx) => {
                const safeUrl = redactClientTrackerUrl(tr.url)
                const statusColor: "success" | "info" | "danger" | "secondary" =
                  tr.status === "ok"
                    ? "success"
                    : tr.status === "announcing"
                      ? "info"
                      : tr.status === "error"
                        ? "danger"
                        : "secondary"
                return h.tr
                  .key(`${safeUrl}-${idx}`)
                  .attrs({ "data-testid": "swarm-tracker-row" })
                  .children(
                    h.td.class("font-mono text-xs text-tertiary").children(`#${tr.tier}`),
                    h.td
                      .class("font-mono text-xs text-primary")
                      .attrs({ "data-testid": "swarm-tracker-url" })
                      .children(safeUrl),
                    h.td.class("font-mono text-xs uppercase text-secondary").children(tr.protocol),
                    h.td.children(
                      Badge(h, {
                        size: "sm",
                        variant: "soft",
                        color: statusColor,
                        pill: true,
                        children: tr.status
                      })
                    ),
                    h.td.class("font-mono text-xs tabular-nums").children(String(tr.seeders)),
                    h.td.class("font-mono text-xs tabular-nums").children(String(tr.leechers)),
                    h.td
                      .class("font-mono text-xs tabular-nums text-tertiary")
                      .children(tr.intervalSec > 0 ? `${tr.intervalSec}s` : "—"),
                    h.td
                      .class("font-mono text-xs text-tertiary")
                      .children(formatRelativeTimer(tr.lastAnnounceMs)),
                    h.td
                      .class("font-mono text-xs text-tertiary")
                      .children(formatRelativeTimer(tr.nextAnnounceMs))
                  )
              })
            )
          )
    )
}

const renderFilesTab = (h: Html.H<AppMsg>, torrent: AppSwarmTorrentRow) =>
  h.div
    .attrs({ "data-testid": "swarm-inspector-files" })
    .children(
      h.table.class("oa-swarm-table").children(
        h.thead.children(
          h.tr.children(
            h.th("File"),
            h.th("Size"),
            h.th("SHA-256"),
            h.th("BEP 52 pieces_root"),
            h.th("Integrity"),
            h.th("Action")
          )
        ),
        h.tbody.children(
          ...torrent.files.map((f) =>
            h.tr
              .key(f.path)
              .attrs({ "data-testid": "swarm-file-row" })
              .children(
                h.td.class("font-mono text-xs text-primary").children(f.relativePath || f.path),
                h.td
                  .class("font-mono text-xs tabular-nums text-secondary")
                  .children(formatLocalBytes(f.bytes)),
                h.td
                  .class("font-mono text-xs text-tertiary")
                  .attrs({ title: f.sha256 || undefined })
                  .children(f.sha256 ? truncateHash(f.sha256, 10, 8) : "—"),
                h.td
                  .class("font-mono text-xs text-tertiary")
                  .attrs({ title: f.piecesRoot || undefined })
                  .children(f.piecesRoot ? truncateHash(f.piecesRoot, 10, 8) : "—"),
                h.td.children(
                  Badge(h, {
                    size: "sm",
                    variant: "soft",
                    color: f.verified ? "success" : "warning",
                    pill: true,
                    children: f.verified ? "Merkle Verified" : "In Progress"
                  })
                ),
                h.td.children(
                  Button(h, {
                    size: "xs",
                    variant: "outline",
                    color: "secondary",
                    attrs: { "data-testid": "swarm-file-reveal-btn" },
                    onClick: AppMsg.SwarmClickedAction({
                      action: "revealInFinder",
                      torrentId: torrent.id,
                      filePath: f.path
                    }),
                    children: [
                      Icon(h, { name: "folder", size: 12 }),
                      h.span("Reveal in Finder")
                    ]
                  })
                )
              )
          )
        )
      )
    )

const INSPECTOR_TABS: ReadonlyArray<{
  readonly id: AppSwarmInspectorTab
  readonly label: string
}> = [
  { id: "general", label: "General & Piece Map" },
  { id: "peers", label: "Peers" },
  { id: "trackers", label: "Trackers & Discovery" },
  { id: "files", label: "Files" }
]

export const renderSwarmDetailInspector = (
  h: Html.H<AppMsg>,
  model: AppModel,
  selected: AppSwarmTorrentRow | null
) => {
  const swarm = model.localModel?.swarmSeeding
  const peers = swarm?.peers ?? []
  const trackers = swarm?.trackers ?? []
  const discovery = swarm?.discovery
  const activeTab = model.swarm.inspectorTab
  const peerCountForSelected = selected
    ? peers.filter((p) => !p.torrentId || p.torrentId === selected.id).length
    : 0

  return h.section
    .class("oa-swarm-inspector")
    .attrs({
      "aria-label": "Selected torrent detail inspector",
      "data-testid": "swarm-detail-inspector"
    })
    .children(
      h.div.class("oa-swarm-inspector-header").children(
        h.div.class("flex items-center gap-1.5 flex-wrap").children(
          ...INSPECTOR_TABS.map((t) => {
            const countSuffix =
              t.id === "peers" && selected
                ? ` (${peerCountForSelected})`
                : t.id === "trackers"
                  ? ` (${trackers.length})`
                  : t.id === "files" && selected
                    ? ` (${selected.files.length})`
                    : ""
            return Button(h, {
              key: `insp-tab-${t.id}`,
              size: "xs",
              variant: activeTab === t.id ? "solid" : "ghost",
              color: activeTab === t.id ? "primary" : "secondary",
              attrs: { "data-testid": `swarm-inspector-tab-${t.id}` },
              onClick: AppMsg.SwarmInspectorTabSelected({ tab: t.id }),
              children: `${t.label}${countSuffix}`
            })
          })
        ),
        selected
          ? h.div.class("flex items-center gap-2 text-xs text-tertiary font-mono truncate").children(
              h.span.class("text-primary font-medium truncate").children(selected.displayName),
              Badge(h, {
                size: "sm",
                variant: "soft",
                color: selected.edition === "hybrid" ? "info" : "success",
                pill: true,
                children:
                  selected.edition === "hybrid"
                    ? "BEP 52 Hybrid v1+v2"
                    : selected.edition === "v2"
                      ? "BEP 52 Pure v2"
                      : "BitTorrent v1"
              })
            )
          : null
      ),
      h.div.class("oa-swarm-inspector-body").children(
        selected === null
          ? EmptyMessage(h, {
              icon: "layers",
              title: "Select a torrent above to inspect its BEP 52 Merkle piece map, peers, trackers, and files",
              description: "Every downloaded and seeded checkpoint is verified in 16 KiB SHA-256 leaves."
            })
          : activeTab === "general"
            ? renderGeneralTab(h, selected, model.swarm.copiedKey)
            : activeTab === "peers"
              ? renderPeersTab(h, selected, peers)
              : activeTab === "trackers"
                ? renderTrackersTab(h, selected, trackers, discovery, model.swarm.busy)
                : renderFilesTab(h, selected)
      )
    )
}
