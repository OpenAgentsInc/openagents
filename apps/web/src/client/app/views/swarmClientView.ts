// Firm reason: 6 (Desktop swarm client: a panel header, flat transfer rows with rings, an on-demand inspector, and Advanced settings #14371, Darklit #14433).
import { Html } from "effect/ui/html"
import {
  Advanced,
  InspectorCard,
  type MenuActionItem,
  MoreMenu,
  RingGlyph,
  type RingGlyphOptions,
  Row,
  RowList,
  type RowOptions,
  WordSwitcher
} from "@openagentsinc/ui"
import {
  PirateFaceSwarmPyramid,
  SWARM_TOPOLOGY_SELF_ID,
  SwarmEmpty,
  SwarmTopologyGraph,
  SwarmThroughputSparkline,
  SwarmTransferList,
  type PirateFaceGroup,
  type SwarmTransferItem
} from "@openagentsinc/ui/desktop-kit"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, Input, Select, Switch } from "@openagentsinc/ui/primitives"
import { graphFitWidth, narrowViewport } from "../../components/graphPage.ts"
import { formatLocalBytes, formatLocalSpeed } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type {
  AppModel,
  AppSwarmFilterTab,
  AppSwarmSortColumn,
  AppSwarmTorrentRow
} from "../schemas.ts"
import { renderSwarmDetailInspector } from "./swarmInspectorView.ts"
import { computeSwarmProgressRatio, swarmRowActionMsg, swarmRowActions } from "./swarmRowActions.ts"
import { renderSwarmActiveModal } from "./swarmModalsView.ts"
import { groupSwarmTorrentRows } from "./swarmShardGrouping.ts"
import { SwarmXpRewardsPanel } from "../../components/SwarmXpRewardsPanel.ts"

const UPLOAD_LIMIT_ITEMS = [
  { value: "2", label: "2 MB/s" },
  { value: "10", label: "10 MB/s" },
  { value: "50", label: "50 MB/s" },
  { value: "0", label: "No limit" }
]

const DOWNLOAD_LIMIT_ITEMS = [
  { value: "5", label: "5 MB/s" },
  { value: "25", label: "25 MB/s" },
  { value: "100", label: "100 MB/s" },
  { value: "0", label: "No limit" }
]

const FILTER_ITEMS: ReadonlyArray<{ readonly value: AppSwarmFilterTab; readonly label: string }> = [
  { value: "all", label: "All" },
  { value: "downloading", label: "Downloading" },
  { value: "seeding", label: "Seeding" },
  { value: "paused", label: "Paused" },
  { value: "completed", label: "Completed" }
]

const SORT_ITEMS: ReadonlyArray<{ readonly value: AppSwarmSortColumn; readonly label: string }> = [
  { value: "name", label: "Name" },
  { value: "size", label: "Size" },
  { value: "progress", label: "Progress" },
  { value: "downSpeed", label: "Download speed" },
  { value: "upSpeed", label: "Upload speed" },
  { value: "peers", label: "Peers" },
  { value: "uploaded", label: "Uploaded" },
  { value: "ratio", label: "Share ratio" }
]

const PANE_MENU_ITEMS: ReadonlyArray<MenuActionItem> = [
  { value: "search", label: "Find models" },
  { value: "publish", label: "Publish model" },
  { value: "pauseAll", label: "Pause all", separatorBefore: true },
  { value: "resumeAll", label: "Resume all" }
]

/** With nothing to pause, the menu keeps what an empty pane can still do. */
const EMPTY_PANE_MENU_ITEMS: ReadonlyArray<MenuActionItem> = [
  { value: "search", label: "Find models" },
  { value: "publish", label: "Publish model" },
  { value: "advanced", label: "Advanced", separatorBefore: true }
]

const computeShareRatio = (row: AppSwarmTorrentRow): number => {
  const denom = Math.max(1, row.verifiedBytes || row.totalBytes)
  return row.uploadedBytes / denom
}

const matchesFilterTab = (row: AppSwarmTorrentRow, tab: AppSwarmFilterTab): boolean => {
  switch (tab) {
    case "all":
      return true
    case "downloading":
      return row.state === "downloading" || row.state === "verifying"
    case "seeding":
      return row.state === "seeding"
    case "paused":
      return row.state === "paused"
    case "completed":
      return (
        row.state === "seeding" ||
        (row.totalBytes > 0 && row.verifiedBytes >= row.totalBytes)
      )
  }
}

const sortTorrentRows = (
  rows: ReadonlyArray<AppSwarmTorrentRow>,
  col: AppSwarmSortColumn,
  dir: "asc" | "desc"
): ReadonlyArray<AppSwarmTorrentRow> => {
  const sign = dir === "asc" ? 1 : -1
  return [...rows].sort((a, b) => {
    let cmp = 0
    switch (col) {
      case "name":
        cmp = formatSwarmRowName(a).localeCompare(formatSwarmRowName(b))
        break
      case "size":
        cmp = a.totalBytes - b.totalBytes
        break
      case "progress":
        cmp = computeSwarmProgressRatio(a) - computeSwarmProgressRatio(b)
        break
      case "downSpeed":
        cmp = a.downloadBytesPerSec - b.downloadBytesPerSec
        break
      case "upSpeed":
        cmp = a.uploadBytesPerSec - b.uploadBytesPerSec
        break
      case "peers":
        cmp = a.connectedPeers - b.connectedPeers || a.seeders - b.seeders
        break
      case "uploaded":
        cmp = a.uploadedBytes - b.uploadedBytes
        break
      case "ratio":
        cmp = computeShareRatio(a) - computeShareRatio(b)
        break
    }
    return cmp !== 0 ? cmp * sign : a.displayName.localeCompare(b.displayName)
  })
}

const GENERIC_SWARM_BASENAMES = new Set([
  "model.safetensors",
  "adapter_model.safetensors",
  "tokenizer.json",
  "mtp.safetensors",
  "fp8_scales.safetensors"
])

/** Disambiguates generic filenames (e.g. `model.safetensors`) with their parent folder from `filePath`. */
export const formatSwarmRowName = (row: AppSwarmTorrentRow): string => {
  const rawName = row.displayName.trim()
  if (rawName.includes("/") || rawName.includes("\\")) {
    return rawName
  }
  if (!GENERIC_SWARM_BASENAMES.has(rawName.toLowerCase())) {
    return rawName
  }
  const parts = row.filePath.replace(/\\/g, "/").split("/").filter((seg) => seg.length > 0)
  if (parts.length >= 2) {
    const parent = parts[parts.length - 2]!
    const base = rawName || parts[parts.length - 1]!
    if (parent && parent !== "." && parent !== "..") {
      return `${parent}/${base}`
    }
  }
  return rawName
}

/** One muted value for a row: progress while it moves, otherwise its size. */
export const swarmRowValue = (row: AppSwarmTorrentRow): string => {
  if (row.state === "error") return "Failed"
  const pct = Math.round(computeSwarmProgressRatio(row) * 100)
  return pct >= 100 ? formatLocalBytes(row.totalBytes) : `${pct}%`
}

/** Clear secondary status line on every transfer row (state, peers/seeders/leechers, rate or error). */
export const swarmRowSubtitle = (row: AppSwarmTorrentRow): string => {
  const err = row.error.trim()
  if (err.length > 0) {
    return `Error: ${err}`
  }
  if (row.state === "error") {
    return "Error: Transfer failed"
  }
  if (row.state === "paused") {
    return `Paused · ${formatLocalBytes(row.totalBytes)}`
  }
  if (row.state === "verifying") {
    const pct = Math.round(computeSwarmProgressRatio(row) * 100)
    return `Verifying ${pct}% · ${formatLocalBytes(row.totalBytes)}`
  }
  if (row.state === "downloading") {
    const pct = Math.round(computeSwarmProgressRatio(row) * 100)
    const parts = [
      `Downloading ${pct}%`,
      `${row.connectedPeers} ${row.connectedPeers === 1 ? "peer" : "peers"}`
    ]
    if (row.downloadBytesPerSec > 0) {
      parts.push(`↓ ${formatLocalSpeed(row.downloadBytesPerSec)}`)
    } else if (row.seeders > 0) {
      parts.push(`${row.seeders} ${row.seeders === 1 ? "seeder" : "seeders"}`)
    }
    return parts.join(" · ")
  }
  const parts = [
    "Seeding",
    `${row.seeders} ${row.seeders === 1 ? "seeder" : "seeders"}`,
    `${row.leechers} ${row.leechers === 1 ? "leecher" : "leechers"}`
  ]
  if (row.uploadBytesPerSec > 0) {
    parts.push(`↑ ${formatLocalSpeed(row.uploadBytesPerSec)}`)
  } else if (row.uploadedBytes > 0) {
    parts.push(`${formatLocalBytes(row.uploadedBytes)} uploaded`)
  }
  return parts.join(" · ")
}

const pickPaneMenu = (value: string) => {
  switch (value) {
    case "search":
    case "publish":
      return AppMsg.SwarmOpenedModal({ modal: value })
    case "pauseAll":
    case "resumeAll":
      return AppMsg.SwarmClickedAction({ action: value })
    default:
      return undefined
  }
}

const advancedRow = (
  h: Html.H<AppMsg>,
  key: string,
  label: string,
  control: RowOptions<AppMsg>["control"],
  ring?: RingGlyphOptions
) => Row(h, { key, label, control, ring, size: "settings" })

/** Darklit two-tone info row: label + muted value together on the left, never split across the row. */
const advancedInfoRow = (
  h: Html.H<AppMsg>,
  key: string,
  primary: string,
  value: string,
  valueTestId?: string,
  ring?: RingGlyphOptions
) =>
  Row(h, {
    key,
    pair: { primary, muted: value, mutedTestId: valueTestId },
    ring,
    size: "settings"
  })

const renderGraphInspector = (h: Html.H<AppMsg>, model: AppModel) => {
  const swarm = model.localModel?.swarmSeeding
  const selectedId = model.swarm.graph.selectedId
  if (selectedId === null) return undefined
  const torrents = swarm?.torrents ?? []
  const peers = swarm?.peers ?? []
  if (selectedId === SWARM_TOPOLOGY_SELF_ID) {
    const pausedAll = swarm?.pausedAll === true
    const peerCount = swarm?.connectedPeers ?? peers.length
    return InspectorCard(h, {
      name: "You",
      ring: { state: "active", label: "You" },
      bullets: [
        `${peerCount} ${peerCount === 1 ? "peer" : "peers"}`,
        `${torrents.length} ${torrents.length === 1 ? "transfer" : "transfers"}`,
        `${formatLocalSpeed(swarm?.downloadBytesPerSec ?? 0)} down`,
        `${formatLocalSpeed(swarm?.uploadBytesPerSec ?? 0)} up`
      ],
      summary: pausedAll ? "Every transfer is paused." : "This machine shares with every peer shown.",
      action: {
        label: pausedAll ? "Resume all" : "Pause all",
        disabled: model.swarm.busy,
        onPress: AppMsg.SwarmClickedAction({ action: pausedAll ? "resumeAll" : "pauseAll" })
      },
      testId: "swarm-node-card"
    })
  }
  const peer = peers.find((p) => p.id === selectedId)
  if (peer === undefined) return undefined
  const torrent = torrents.find((t) => t.id === peer.torrentId)
  const active = peer.downloadBytesPerSec > 0 || peer.uploadBytesPerSec > 0
  return InspectorCard(h, {
    name: peer.client || "Peer",
    ring: active
      ? { state: "working", label: "Transferring" }
      : peer.isLan
        ? { state: "semantic", tone: "ok", label: "Local network" }
        : { state: "idle", label: "Connected" },
    bullets: [
      peer.isLan ? "Local network" : "Internet",
      `${formatLocalSpeed(peer.downloadBytesPerSec)} down`,
      `${formatLocalSpeed(peer.uploadBytesPerSec)} up`,
      `${formatLocalBytes(peer.downloadedBytes + peer.uploadedBytes)} moved`
    ],
    summary: torrent ? (active ? "Sharing a transfer with you now." : "Shares a transfer with you.") : "Connected to you.",
    ...(torrent
      ? {
          action: {
            label: "Show transfer",
            onPress: AppMsg.SwarmGraphOpenedTransfer({ torrentId: torrent.id })
          }
        }
      : {}),
    testId: "swarm-node-card"
  })
}

const CATEGORY_STOP_WORDS = new Set([
  "and",
  "the",
  "for",
  "with",
  "other",
  "llms",
  "text",
  "image",
  "video",
  "models",
  "unknown"
])

const isLocalTorrentMatchingGroup = (
  group: PirateFaceGroup,
  torrents: ReadonlyArray<AppSwarmTorrentRow>
): boolean => {
  if (torrents.length === 0) return false
  if (group.id === "s:seeder") {
    return torrents.some((t) => t.state === "seeding")
  }
  if (group.id === "s:downloading") {
    return torrents.some((t) => t.state === "downloading" || t.state === "verifying")
  }
  if (group.kind !== "category") return false

  const haystacks = torrents.map((t) =>
    `${t.displayName} ${t.filePath}`.toLowerCase()
  )
  const labelTokens = group.label
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 3 && !CATEGORY_STOP_WORDS.has(tok))
  for (const tok of labelTokens) {
    if (haystacks.some((h) => h.includes(tok))) return true
  }
  for (const topModel of group.details?.topModels ?? []) {
    const modelBase = topModel.split("/").pop()?.toLowerCase() ?? ""
    if (modelBase.length >= 4 && haystacks.some((h) => h.includes(modelBase))) {
      return true
    }
  }
  return false
}

const renderGraphTab = (
  h: Html.H<AppMsg>,
  model: AppModel,
  allTorrents: ReadonlyArray<AppSwarmTorrentRow>
) => {
  const swarm = model.localModel?.swarmSeeding
  const pyramid = model.swarm.pfPyramid
  const isGlobal = model.swarm.graphMode === "global"

  return h.div
    .class("oa-swarm-graph-shell")
    .attrs({ "data-testid": "swarm-graph-shell", "data-graph-mode": model.swarm.graphMode })
    .children(
      h.div.class("oa-swarm-graph-bar").children(
        h.div
          .class("oa-swarm-graph-mode-tabs")
          .attrs({
            role: "tablist",
            "aria-label": "Graph mode",
            "data-testid": "swarm-graph-mode"
          })
          .children(
            Button(h, {
              size: "xs",
              variant: isGlobal ? "solid" : "ghost",
              color: isGlobal ? "primary" : "secondary",
              attrs: {
                role: "tab",
                "aria-selected": isGlobal ? "true" : "false",
                "data-testid": "swarm-graph-mode-global"
              },
              onClick: AppMsg.SwarmGraphModeSelected({ mode: "global" }),
              children: "Global Swarm"
            }),
            Button(h, {
              size: "xs",
              variant: !isGlobal ? "solid" : "ghost",
              color: !isGlobal ? "primary" : "secondary",
              attrs: {
                role: "tab",
                "aria-selected": !isGlobal ? "true" : "false",
                "data-testid": "swarm-graph-mode-local"
              },
              onClick: AppMsg.SwarmGraphModeSelected({ mode: "local" }),
              children: "Local Peers"
            })
          ),
        isGlobal
          ? h.div.class("oa-swarm-graph-meta").children(
              pyramid
                ? h.span
                    .class("oa-swarm-graph-stats")
                    .attrs({ "data-testid": "swarm-pyramid-stats" })
                    .children(
                      `${pyramid.totals.categories} categories · ${pyramid.totals.peers.toLocaleString("en-US")} peers (${pyramid.hours}h)`
                    )
                : null,
              Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                loading: model.swarm.pfPyramidLoading,
                disabled: model.swarm.pfPyramidLoading,
                attrs: { "data-testid": "swarm-pyramid-refresh" },
                onClick: AppMsg.SwarmPiratefacePyramidRequested(),
                children: model.swarm.pfPyramidLoading ? "Refreshing…" : "Refresh"
              })
            )
          : null
      ),
      isGlobal
        ? PirateFaceSwarmPyramid(h, {
            view: pyramid,
            loading: model.swarm.pfPyramidLoading,
            error: model.swarm.pfPyramidError,
            nodeStyle: "ring",
            bandBar: true,
            flowCurve: 0.1,
            marked: (group) => isLocalTorrentMatchingGroup(group, allTorrents),
            hoveredId: model.swarm.pfPyramidHoveredId,
            selectedId: model.swarm.pfPyramidSelectedId,
            onHover: (groupId) => AppMsg.SwarmPiratefacePyramidHovered({ groupId }),
            onGroupClick: (group) =>
              AppMsg.SwarmPiratefacePyramidSelected({ groupId: group.id }),
            onRetry: AppMsg.SwarmPiratefacePyramidRequested(),
            testId: "swarm-pirateface-pyramid"
          })
        : SwarmTopologyGraph(h, {
            peers: (swarm?.peers ?? []).map((peer) => ({
              id: peer.id,
              label: peer.client || "Peer",
              active: peer.downloadBytesPerSec > 0 || peer.uploadBytesPerSec > 0,
              lan: peer.isLan
            })),
            state: model.swarm.graph,
            onState: (state) => AppMsg.SwarmGraphChanged({ state }),
            inspector: renderGraphInspector(h, model),
            compact: narrowViewport(),
            fitWidth: graphFitWidth(48),
            testId: "swarm-graph"
          })
    )
}

export const renderSwarmClientPane = (h: Html.H<AppMsg>, model: AppModel) => {
  const swarm = model.localModel?.swarmSeeding
  const allTorrents = swarm?.torrents ?? []
  const trackers = swarm?.trackers ?? []
  const discovery = swarm?.discovery
  const downBps =
    swarm?.downloadBytesPerSec ??
    allTorrents.reduce((acc, r) => acc + r.downloadBytesPerSec, 0)
  const upBps = swarm?.uploadBytesPerSec ?? 0
  const listenPort = swarm?.listenPort ?? 0
  const okTrackers = trackers.filter((t) => t.status === "ok" || t.status === "announcing").length
  const uploadLimitValue = String(
    swarm?.maxUploadMbps === 2 || swarm?.maxUploadMbps === 50 || swarm?.maxUploadMbps === 0
      ? swarm.maxUploadMbps
      : 10
  )
  const downloadLimitValue = String(
    swarm?.maxDownloadMbps === 5 ||
    swarm?.maxDownloadMbps === 25 ||
    swarm?.maxDownloadMbps === 100
      ? swarm.maxDownloadMbps
      : 0
  )

  const query = model.swarm.searchFilter.trim().toLowerCase()
  const tabFiltered = allTorrents.filter((r) => matchesFilterTab(r, model.swarm.filterTab))
  const textFiltered =
    query.length === 0
      ? tabFiltered
      : tabFiltered.filter(
          (r) =>
            r.displayName.toLowerCase().includes(query) ||
            formatSwarmRowName(r).toLowerCase().includes(query) ||
            r.piecesRoot.toLowerCase().includes(query) ||
            r.btmh.toLowerCase().includes(query) ||
            r.btih.toLowerCase().includes(query)
        )
  const sortedRows = sortTorrentRows(textFiltered, model.swarm.sortColumn, model.swarm.sortDir)
  const groupedItems = groupSwarmTorrentRows(sortedRows)
  const selectedTorrent = model.swarm.inspectorOpen
    ? (allTorrents.find((t) => t.id === model.swarm.selectedTorrentId) ?? null)
    : null
  const rowsById = new Map(allTorrents.map((row) => [row.id, row]))

  const transferItem = (row: AppSwarmTorrentRow, nested: boolean): SwarmTransferItem => ({
    id: row.id,
    kind: "transfer",
    name: formatSwarmRowName(row),
    state: row.state,
    value: swarmRowValue(row),
    subtitle: swarmRowSubtitle(row),
    selected: selectedTorrent?.id === row.id,
    nested,
    actions: swarmRowActions(row)
  })

  const items: ReadonlyArray<SwarmTransferItem> = groupedItems.flatMap((item) => {
    if (item.kind === "single") return [transferItem(item.row, false)]
    const bundle = item.bundle
    const open = !model.swarm.collapsedBundles.includes(bundle.bundleKey)
    const pct = Math.round(bundle.progressRatio * 100)
    return [
      {
        id: bundle.bundleKey,
        kind: "group" as const,
        name: bundle.bundleLabel,
        state: bundle.state,
        value: pct >= 100 ? formatLocalBytes(bundle.totalBytes) : `${pct}%`,
        open
      },
      ...(open ? bundle.shards.map((member) => transferItem(member.row, true)) : [])
    ]
  })

  const notice = model.swarm.error ?? model.swarm.notice
  const hasTransfers = allTorrents.length > 0
  const downloadingCount = allTorrents.filter(
    (r) => r.state === "downloading" || r.state === "verifying"
  ).length
  const seedingCount = allTorrents.filter((r) => r.state === "seeding").length
  const pausedCount = allTorrents.filter((r) => r.state === "paused").length
  const errorCount = allTorrents.filter((r) => r.state === "error").length
  const overallStatus: { readonly label: string; readonly ring: RingGlyphOptions } =
    swarm?.pausedAll === true || (pausedCount > 0 && downloadingCount === 0 && seedingCount === 0)
      ? { label: "Paused", ring: { state: "semantic", tone: "warn", label: "Paused" } }
      : downloadingCount > 0 && seedingCount > 0
        ? {
            label: `Downloading ${downloadingCount} · Seeding ${seedingCount}`,
            ring: { state: "working", label: "Downloading" }
          }
        : downloadingCount > 0
          ? {
              label: `Downloading ${downloadingCount}`,
              ring: { state: "working", label: "Downloading" }
            }
          : seedingCount > 0
            ? {
                label: `Seeding ${seedingCount}`,
                ring: { state: "semantic", tone: "ok", label: "Seeding" }
              }
            : errorCount > 0
              ? {
                  label: `Error ${errorCount}`,
                  ring: { state: "semantic", tone: "alert", label: "Error" }
                }
              : { label: "Idle", ring: { state: "idle", label: "Idle" } }
  const totalConnectedPeers = swarm?.connectedPeers ?? (swarm?.peers?.length ?? 0)
  const totalSeeders =
    allTorrents.reduce((acc, r) => acc + r.seeders, 0) ||
    trackers.reduce((acc, t) => Math.max(acc, t.seeders), 0)
  const totalLeechers =
    allTorrents.reduce((acc, r) => acc + r.leechers, 0) ||
    trackers.reduce((acc, t) => Math.max(acc, t.leechers), 0)
  const effectivePort =
    discovery?.externalPort && discovery.externalPort > 0 ? discovery.externalPort : listenPort
  const natLabel =
    discovery?.natMapped === true
      ? discovery.natProtocol === "upnp"
        ? "UPnP"
        : discovery.natProtocol === "nat-pmp"
          ? "NAT-PMP"
          : "NAT mapped"
      : effectivePort > 0
        ? "Behind NAT"
        : ""
  const portSummaryText =
    effectivePort > 0
      ? natLabel
        ? `Port :${effectivePort} · ${natLabel}`
        : `Port :${effectivePort}`
      : "Port idle"
  const utpTitle =
    discovery?.holepunchAttempts && discovery.holepunchAttempts > 0
      ? `uTP enabled · Holepunch ${discovery.holepunchHits ?? 0}/${discovery.holepunchAttempts}`
      : "uTP transport enabled"
  const addButton = (size: "xs" | "sm") =>
    Button(h, {
      size,
      variant: "solid",
      color: "primary",
      attrs: { "data-testid": "swarm-open-add-btn" },
      onClick: AppMsg.SwarmOpenedModal({ modal: "add" }),
      children: [Icon(h, { name: "plus", size: 14 }), h.span("Add")]
    })

  return h.div
    .class("oa-swarm-pane")
    .attrs({ "data-testid": "app-swarm-client-pane" })
    .children(
      // The window header already names the pane. The tools show once there is
      // a transfer to switch, measure or filter; an empty pane keeps one `···`.
      h.header
        .class("oa-swarm-head")
        .attrs({ "data-testid": "swarm-client-hud", "data-empty": hasTransfers ? undefined : "true" })
        .children(
          hasTransfers || model.swarm.rewardsOpen
            ? h.div.class("oa-swarm-head-lead").children(
                WordSwitcher(h, {
                  key: "swarm-view-switcher",
                  label: "View",
                  words: [
                    { value: "list", word: "List" },
                    { value: "graph", word: "Graph" },
                    { value: "rewards", word: "Rewards" }
                  ],
                  value: model.swarm.rewardsOpen ? "rewards" : model.swarm.graph.view,
                  onSelect: (view) =>
                    view === "rewards"
                      ? AppMsg.SwarmRewardsSelected({ open: true })
                      : AppMsg.SwarmGraphChanged({
                          state: { ...model.swarm.graph, view: view as "list" | "graph" }
                        }),
                  testId: "swarm-view"
                }),
                hasTransfers
                  ? h.span
                      .class("oa-swarm-rate")
                      .attrs({ "data-testid": "swarm-hud-rate", "aria-label": "Download and upload speed" })
                      .children(`↓ ${formatLocalSpeed(downBps)}  ↑ ${formatLocalSpeed(upBps)}`)
                  : null
              )
            : null,
          h.div.class("oa-swarm-head-tools").children(
            hasTransfers && !model.swarm.rewardsOpen
              ? h.div.class("oa-swarm-filter").children(
                  Input(h, {
                    size: "xs",
                    value: model.swarm.searchFilter,
                    placeholder: "Filter",
                    ariaLabel: "Filter transfers",
                    testId: "swarm-table-filter-input",
                    onInput: (value) => AppMsg.SwarmSearchFilterChanged({ value })
                  })
                )
              : null,
            hasTransfers && !model.swarm.rewardsOpen
              ? Select(h, {
                  key: "swarm-filter-select",
                  props: {
                    value: model.swarm.filterTab,
                    items: FILTER_ITEMS,
                    size: "xs",
                    variant: "ghost",
                    ariaLabel: "Show",
                    testId: "swarm-filter-select"
                  },
                  onEmit: {
                    Picked: ({ value }) => {
                      const tab = FILTER_ITEMS.find((item) => item.value === value)?.value
                      return tab ? AppMsg.SwarmFilterTabSelected({ tab }) : undefined
                    }
                  }
                })
              : null,
            hasTransfers && !model.swarm.rewardsOpen ? addButton("xs") : null,
            MoreMenu(h, {
              key: "swarm-pane-more",
              label: "More swarm actions",
              items: hasTransfers
                ? PANE_MENU_ITEMS.map((item) =>
                    item.value === "pauseAll" || item.value === "resumeAll"
                      ? { ...item, disabled: model.swarm.busy }
                      : item
                  )
                : EMPTY_PANE_MENU_ITEMS,
              onPick: (value) =>
                value === "advanced"
                  ? AppMsg.SwarmToggledAdvanced({ open: !model.swarm.advancedOpen })
                  : pickPaneMenu(value),
              testId: "swarm-pane-more"
            })
          )
        ),
      hasTransfers && !model.swarm.rewardsOpen
        ? h.div
            .class("oa-swarm-status-strip")
            .attrs({ "data-testid": "swarm-status-strip", role: "status" })
            .children(
              h.span
                .class("oa-swarm-strip-item oa-swarm-strip-item--primary")
                .attrs({ "data-testid": "swarm-summary-status" })
                .children(
                  RingGlyph(h, { decorative: true, ...overallStatus.ring }),
                  h.span(overallStatus.label)
                ),
              h.span
                .class("oa-swarm-strip-item")
                .attrs({ "data-testid": "swarm-summary-trackers" })
                .children(`Trackers ${okTrackers}/${trackers.length} ok`),
              h.span
                .class("oa-swarm-strip-item")
                .attrs({ "data-testid": "swarm-summary-peers" })
                .children(
                  `${totalConnectedPeers} ${totalConnectedPeers === 1 ? "peer" : "peers"} · ${totalSeeders} ${totalSeeders === 1 ? "seeder" : "seeders"} · ${totalLeechers} ${totalLeechers === 1 ? "leecher" : "leechers"}`
                ),
              h.span
                .class("oa-swarm-strip-item")
                .attrs({ "data-testid": "swarm-summary-port" })
                .children(
                  h.span(portSummaryText),
                  discovery?.utpEnabled === true
                    ? h.span
                        .class("oa-swarm-strip-badge")
                        .attrs({ "data-testid": "swarm-summary-utp", title: utpTitle })
                        .children("uTP")
                    : null
                ),
              h.span
                .class("oa-swarm-strip-item")
                .attrs({ "data-testid": "swarm-summary-uploaded" })
                .children(`Uploaded ${formatLocalBytes(swarm?.uploadedBytesTotal ?? 0)}`)
            )
        : null,
      h.div.class("oa-swarm-body").children(
        h.div
          .class("oa-swarm-main")
          .attrs({ "data-testid": "swarm-transfer-table-wrap", "data-empty": hasTransfers ? undefined : "true" })
          .children(
            notice
              ? h.div
                  .class("oa-swarm-notice")
                  .attrs({ role: "status", "data-testid": "swarm-status-banner" })
                  .children(
                    RingGlyph(h, {
                      state: "semantic",
                      tone: model.swarm.error ? "alert" : "ok",
                      label: model.swarm.error ? "Failed" : "Done"
                    }),
                    h.span(notice),
                    Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: "secondary",
                      attrs: { "data-testid": "swarm-status-dismiss" },
                      onClick: AppMsg.SwarmDismissedBanner(),
                      children: "Dismiss"
                    })
                  )
              : null,
            model.swarm.rewardsOpen
              ? h.div.class("oa-swarm-rewards-stage").children(
                  SwarmXpRewardsPanel(h, {
                    key: "swarm-xp-rewards-panel",
                    props: { accountId: null }
                  })
                )
              : !hasTransfers
              ? h.div
                  .class("oa-swarm-rest")
                  .attrs({ "data-testid": "swarm-empty" })
                  .children(h.p.class("oa-swarm-rest-line").children("No transfers"), addButton("sm"))
              : model.swarm.graph.view === "graph"
              ? renderGraphTab(h, model, allTorrents)
              : items.length === 0
              ? SwarmEmpty(h, { words: "No matches", testId: "swarm-empty" })
              : SwarmTransferList(h, {
                  items,
                  onSelect: (id) => AppMsg.SwarmSelectedTorrent({ torrentId: id }),
                  onToggle: (id) => AppMsg.SwarmToggledBundle({ bundleKey: id }),
                  onPick: (id, action) => {
                    const row = rowsById.get(id)
                    return row ? swarmRowActionMsg(row, action) : undefined
                  },
                  testId: "swarm-transfer-table"
                }),
            // An empty pane shows its settings only when asked through `···`.
            model.swarm.rewardsOpen || (!hasTransfers && !model.swarm.advancedOpen) ? null : Advanced(h, {
              key: "swarm-advanced",
              open: model.swarm.advancedOpen,
              onOpenChange: (open) => AppMsg.SwarmToggledAdvanced({ open }),
              testId: "swarm-advanced",
              children: h.div.class("oa-swarm-advanced-grid").children(
                RowList(h, {
                  label: "Swarm settings",
                  testId: "swarm-advanced-rows",
                  children: [
                    advancedRow(
                      h,
                      "seed",
                      "Seed",
                      Switch(h, {
                        checked: swarm?.enabled !== false,
                        ariaLabel: "Seed",
                        testId: "swarm-hud-seed-switch",
                        onCheckedChange: (checked) =>
                          AppMsg.LocalModelToggledSwarmSeed({ enabled: checked })
                      })
                    ),
                    advancedRow(
                      h,
                      "upload",
                      "Upload limit",
                      Select(h, {
                        key: "swarm-hud-upload-limit",
                        props: {
                          value: uploadLimitValue,
                          items: UPLOAD_LIMIT_ITEMS,
                          size: "xs",
                          variant: "ghost",
                          ariaLabel: "Upload limit",
                          testId: "swarm-hud-upload-limit"
                        },
                        onEmit: {
                          Picked: ({ value }) => AppMsg.LocalModelSelectedSwarmUploadLimit({ value })
                        }
                      })
                    ),
                    advancedRow(
                      h,
                      "download",
                      "Download limit",
                      Select(h, {
                        key: "swarm-hud-download-limit",
                        props: {
                          value: downloadLimitValue,
                          items: DOWNLOAD_LIMIT_ITEMS,
                          size: "xs",
                          variant: "ghost",
                          ariaLabel: "Download limit",
                          testId: "swarm-hud-download-limit"
                        },
                        onEmit: {
                          Picked: ({ value }) => AppMsg.SwarmSelectedDownloadLimit({ value })
                        }
                      })
                    ),
                    advancedRow(
                      h,
                      "sort",
                      "Sort",
                      h.div.class("oa-swarm-control-row").children(
                        Select(h, {
                          key: "swarm-sort-select",
                          props: {
                            value: model.swarm.sortColumn,
                            items: SORT_ITEMS,
                            size: "xs",
                            variant: "ghost",
                            ariaLabel: "Sort by",
                            testId: "swarm-sort-select"
                          },
                          onEmit: {
                            Picked: ({ value }) => {
                              const column = SORT_ITEMS.find((item) => item.value === value)?.value
                              return column ? AppMsg.SwarmSortColumnClicked({ column }) : undefined
                            }
                          }
                        }),
                        Button(h, {
                          size: "xs",
                          variant: "ghost",
                          color: "secondary",
                          uniform: true,
                          attrs: {
                            "aria-label": model.swarm.sortDir === "asc" ? "Ascending" : "Descending",
                            "data-testid": "swarm-sort-dir"
                          },
                          onClick: AppMsg.SwarmSortColumnClicked({ column: model.swarm.sortColumn }),
                          children: Icon(h, {
                            name: model.swarm.sortDir === "asc" ? "arrow-up" : "arrow-down",
                            size: 14
                          })
                        })
                      )
                    ),
                    advancedRow(
                      h,
                      "throughput",
                      "Throughput",
                      SwarmThroughputSparkline(h, {
                        samples: model.swarm.throughputHistory,
                        width: 120,
                        height: 24,
                        testId: "swarm-hud-sparkline"
                      })
                    )
                  ]
                }),
                RowList(h, {
                  label: "Swarm network",
                  testId: "swarm-advanced-network-rows",
                  children: [
                    advancedInfoRow(
                      h,
                      "uploaded",
                      "Uploaded",
                      formatLocalBytes(swarm?.uploadedBytesTotal ?? 0),
                      "swarm-hud-uploaded"
                    ),
                    advancedInfoRow(
                      h,
                      "port",
                      "Port",
                      listenPort > 0 ? `TCP :${listenPort}` : "TCP idle",
                      "swarm-pill-port",
                      listenPort > 0 ? { state: "semantic", tone: "ok" } : { state: "idle" }
                    ),
                    advancedInfoRow(
                      h,
                      "lsd",
                      "Local network",
                      discovery?.lsdEnabled ? `LSD (${discovery.lsdPeerHits})` : "LSD off",
                      "swarm-pill-lsd",
                      discovery?.lsdEnabled ? { state: "semantic", tone: "ok" } : { state: "idle" }
                    ),
                    advancedInfoRow(
                      h,
                      "dht",
                      "Peer table",
                      discovery?.dhtEnabled ? `DHT (${discovery.dhtNodes})` : "DHT off",
                      "swarm-pill-dht",
                      discovery?.dhtEnabled ? { state: "semantic", tone: "ok" } : { state: "idle" }
                    ),
                    advancedInfoRow(
                      h,
                      "trackers",
                      "Trackers",
                      `Trackers (${okTrackers}/${trackers.length})`,
                      "swarm-pill-trackers",
                      okTrackers > 0 ? { state: "semantic", tone: "ok" } : { state: "idle" }
                    ),
                    advancedInfoRow(
                      h,
                      "relays",
                      "Relays",
                      discovery?.pylonEnabled
                        ? `NIP-PYLON (${discovery.pylonPeerHits ?? 0})`
                        : "NIP-PYLON off",
                      "swarm-pill-pylon",
                      discovery?.pylonEnabled ? { state: "semantic", tone: "ok" } : { state: "idle" }
                    ),
                    advancedInfoRow(
                      h,
                      "power",
                      "Power",
                      swarm?.pausedOnBattery ? "Battery (Paused)" : "AC Power",
                      "swarm-pill-power",
                      swarm?.pausedOnBattery ? { state: "semantic", tone: "warn" } : { state: "idle" }
                    )
                  ]
                })
              )
            })
          ),
        selectedTorrent !== null && model.swarm.graph.view === "list"
          ? h.aside
              .class("oa-swarm-side")
              .attrs({ "data-testid": "swarm-inspector-side" })
              .children(renderSwarmDetailInspector(h, model, selectedTorrent))
          : null
      ),
      renderSwarmActiveModal(h, model)
    )
}
