// Firm reason: 6 (First-class Desktop BitTorrent v1+v2 BEP 52 Swarm & Torrent Client main view: Top HUD, Transfer Table, 4-tab Inspector, and Modals #14371).
import { Html } from "effect/ui/html"
import { SwarmThroughputSparkline } from "@openagentsinc/ui/desktop-kit"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  EmptyMessage,
  Input,
  Select,
  Switch
} from "@openagentsinc/ui/primitives"
import { formatLocalBytes, formatLocalSpeed } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type {
  AppModel,
  AppSwarmFilterTab,
  AppSwarmSortColumn,
  AppSwarmTorrentRow
} from "../schemas.ts"
import { renderSwarmDetailInspector } from "./swarmInspectorView.ts"
import { renderSwarmActiveModal } from "./swarmModalsView.ts"
import {
  groupSwarmTorrentRows,
  type SwarmShardBundle,
  type SwarmShardInfo
} from "./swarmShardGrouping.ts"

const UPLOAD_LIMIT_ITEMS = [
  { value: "2", label: "Up: 2 MB/s" },
  { value: "10", label: "Up: 10 MB/s" },
  { value: "50", label: "Up: 50 MB/s" },
  { value: "0", label: "Up: Unlimited" }
]

const DOWNLOAD_LIMIT_ITEMS = [
  { value: "5", label: "Down: 5 MB/s" },
  { value: "25", label: "Down: 25 MB/s" },
  { value: "100", label: "Down: 100 MB/s" },
  { value: "0", label: "Down: Unlimited" }
]

const FILTER_TABS: ReadonlyArray<{
  readonly id: AppSwarmFilterTab
  readonly label: string
}> = [
  { id: "all", label: "All" },
  { id: "downloading", label: "Downloading" },
  { id: "seeding", label: "Seeding" },
  { id: "paused", label: "Paused" },
  { id: "completed", label: "Completed" }
]

const computeProgressRatio = (row: AppSwarmTorrentRow): number => {
  if (row.totalBytes <= 0) return row.state === "seeding" ? 1 : 0
  return Math.min(1, Math.max(0, row.verifiedBytes / row.totalBytes))
}

const computeShareRatio = (row: AppSwarmTorrentRow): number => {
  const denom = Math.max(1, row.verifiedBytes || row.totalBytes)
  return row.uploadedBytes / denom
}

const formatSourceMixBadge = (
  row: AppSwarmTorrentRow
): {
  readonly label: string
  readonly color: "success" | "info" | "secondary"
} => {
  if (row.lanBytes > 0 && row.lanBytes >= row.swarmBytes / 2) {
    return { label: "LAN", color: "success" }
  }
  if (row.swarmBytes > 0 && row.hfBytes > 0) {
    return { label: "Swarm + HF", color: "info" }
  }
  if (row.hfBytes > 0 && row.swarmBytes === 0) {
    return { label: "HF", color: "secondary" }
  }
  return { label: "PirateFace Swarm", color: "success" }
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
        cmp = a.displayName.localeCompare(b.displayName)
        break
      case "size":
        cmp = a.totalBytes - b.totalBytes
        break
      case "progress":
        cmp = computeProgressRatio(a) - computeProgressRatio(b)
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

const renderSortHeader = (
  h: Html.H<AppMsg>,
  model: AppModel,
  col: AppSwarmSortColumn,
  label: string
) => {
  const active = model.swarm.sortColumn === col
  return h.th.children(
    Button(h, {
      size: "xs",
      variant: "ghost",
      color: "secondary",
      className: "oa-swarm-sort-btn",
      attrs: {
        "data-testid": `swarm-sort-${col}`,
        "aria-label": `Sort by ${label}`
      },
      onClick: () => AppMsg.SwarmSortColumnClicked({ column: col }),
      children: [
        h.span(label),
        Icon(h, {
          name: active
            ? model.swarm.sortDir === "asc"
              ? "chevron-up"
              : "chevron-down"
            : "chevrons-up-down",
          size: 11
        })
      ]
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
  const activeCount = swarm?.activeTorrents ?? allTorrents.length
  const totalPeers = swarm?.connectedPeers ?? 0
  const lanPeers = swarm?.lanPeers ?? 0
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
            r.piecesRoot.toLowerCase().includes(query) ||
            r.btmh.toLowerCase().includes(query) ||
            r.btih.toLowerCase().includes(query)
        )
  const sortedRows = sortTorrentRows(
    textFiltered,
    model.swarm.sortColumn,
    model.swarm.sortDir
  )
  const groupedItems = groupSwarmTorrentRows(sortedRows)
  const selectedTorrent =
    allTorrents.find((t) => t.id === model.swarm.selectedTorrentId) ??
    sortedRows[0] ??
    allTorrents[0] ??
    null

  const renderTorrentTableRow = (
    row: AppSwarmTorrentRow,
    shardInfo: SwarmShardInfo | null,
    indented: boolean
  ) => {
    const pct = Math.round(computeProgressRatio(row) * 100)
    const ratio = computeShareRatio(row)
    const mix = formatSourceMixBadge(row)
    const isSelected = selectedTorrent?.id === row.id
    const isPaused = row.state === "paused"
    const stateColor:
      | "success"
      | "info"
      | "warning"
      | "danger"
      | "secondary" =
      row.state === "seeding"
        ? "success"
        : row.state === "downloading" || row.state === "verifying"
          ? "info"
          : row.state === "paused"
            ? "warning"
            : row.state === "error"
              ? "danger"
              : "secondary"

    const selectRow = () =>
      AppMsg.SwarmSelectedTorrent({ torrentId: row.id })

    return h.tr
      .key(row.id)
      .attrs({
        "data-selected": isSelected ? "true" : "false",
        "data-testid": "swarm-transfer-row",
        "data-torrent-id": row.id
      })
      .children(
        h.td.on("click", selectRow).children(
          h.div.class(`flex items-center gap-2 min-w-0${indented ? " pl-5" : ""}`).children(
            shardInfo
              ? Badge(h, {
                  size: "sm",
                  variant: "outline",
                  color: "secondary",
                  pill: true,
                  attrs: { "data-testid": `swarm-row-shard-badge-${row.id}` },
                  children: `Shard ${shardInfo.shardIndex}/${shardInfo.expectedShards}`
                })
              : null,
            h.span
              .class("font-medium text-primary truncate max-w-[260px]")
              .attrs({ title: row.filePath })
              .children(row.displayName),
            Badge(h, {
              size: "sm",
              variant: "soft",
              color: stateColor,
              pill: true,
              children: row.state
            })
          )
        ),
        h.td
          .class("font-mono tabular-nums text-secondary whitespace-nowrap")
          .on("click", selectRow)
          .children(formatLocalBytes(row.totalBytes)),
        h.td.on("click", selectRow).children(
          h.div.class("flex items-center gap-2 min-w-[120px]").children(
            h.div.class("oa-swarm-progress-track").children(
              h.div
                .class(
                  `oa-swarm-progress-fill${
                    row.state === "downloading"
                      ? " oa-swarm-progress-fill--downloading"
                      : row.state === "paused"
                        ? " oa-swarm-progress-fill--paused"
                        : row.state === "error"
                          ? " oa-swarm-progress-fill--error"
                          : ""
                  }`
                )
                .style({ width: `${pct}%` })
            ),
            h.span
              .class("font-mono tabular-nums text-xs text-tertiary w-9 text-right")
              .children(`${pct}%`)
          )
        ),
        h.td.on("click", selectRow).children(
          Badge(h, {
            size: "sm",
            variant: "soft",
            color: mix.color,
            pill: true,
            children: mix.label
          })
        ),
        h.td
          .class("font-mono tabular-nums text-secondary whitespace-nowrap")
          .on("click", selectRow)
          .children(formatLocalSpeed(row.downloadBytesPerSec)),
        h.td
          .class("font-mono tabular-nums text-secondary whitespace-nowrap")
          .on("click", selectRow)
          .children(formatLocalSpeed(row.uploadBytesPerSec)),
        h.td
          .class("font-mono tabular-nums text-secondary whitespace-nowrap")
          .on("click", selectRow)
          .children(`${row.connectedPeers} (${row.seeders})`),
        h.td
          .class("font-mono tabular-nums text-tertiary whitespace-nowrap")
          .on("click", selectRow)
          .children(
            `${formatLocalBytes(row.uploadedBytes)} · ${ratio.toFixed(2)}x`
          ),
        h.td.children(
          h.div.class("flex items-center gap-1").children(
            Button(h, {
              size: "xs",
              variant: "outline",
              color: "secondary",
              attrs: {
                "data-testid": `swarm-row-${isPaused ? "resume" : "pause"}-${row.id}`
              },
              onClick: AppMsg.SwarmClickedAction({
                action: isPaused ? "resume" : "pause",
                torrentId: row.id,
                filePath: row.filePath
              }),
              children: isPaused ? "Resume" : "Pause"
            }),
            row.state === "seeding" || row.state === "paused"
              ? Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  attrs: {
                    title: "Re-verify BEP 52 Merkle roots on disk (O_RDONLY)",
                    "data-testid": `swarm-row-verify-${row.id}`
                  },
                  onClick: AppMsg.SwarmClickedAction({
                    action: "verify",
                    torrentId: row.id
                  }),
                  children: Icon(h, { name: "shield", size: 12 })
                })
              : null,
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              attrs: {
                title: "Re-announce to trackers, LAN LSD & NIP-PYLON",
                "data-testid": `swarm-row-reannounce-${row.id}`
              },
              onClick: AppMsg.SwarmClickedAction({
                action: "reannounce",
                torrentId: row.id
              }),
              children: Icon(h, { name: "refresh", size: 12 })
            }),
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              attrs: {
                title: "Reveal in Finder",
                "data-testid": `swarm-row-reveal-${row.id}`
              },
              onClick: AppMsg.SwarmClickedAction({
                action: "revealInFinder",
                torrentId: row.id,
                filePath: row.filePath
              }),
              children: Icon(h, { name: "folder", size: 12 })
            }),
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              attrs: {
                title: "Detach from seeding (keeps weights on disk)",
                "data-testid": `swarm-row-detach-${row.id}`
              },
              onClick: AppMsg.SwarmClickedAction({
                action: "detach",
                torrentId: row.id,
                filePath: row.filePath
              }),
              children: Icon(h, { name: "x", size: 12 })
            })
          )
        )
      )
  }

  const renderBundleHeaderRow = (bundle: SwarmShardBundle) => {
    const collapsed = model.swarm.collapsedBundles.includes(bundle.bundleKey)
    const pct = Math.round(bundle.progressRatio * 100)
    const ratio = bundle.uploadedBytes / Math.max(1, bundle.verifiedBytes || bundle.totalBytes)
    const toggle = () => AppMsg.SwarmToggledBundle({ bundleKey: bundle.bundleKey })
    return h.tr
      .key(`bundle-${bundle.bundleKey}`)
      .class("bg-surface-secondary/50")
      .attrs({
        "data-testid": "swarm-bundle-row",
        "data-bundle-key": bundle.bundleKey,
        "data-collapsed": collapsed ? "true" : "false"
      })
      .children(
        h.td.children(
          h.div.class("flex items-center gap-2 min-w-0").children(
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              attrs: {
                "aria-expanded": collapsed ? "false" : "true",
                "aria-label": `${collapsed ? "Expand" : "Collapse"} ${bundle.bundleLabel} shards`,
                "data-testid": `swarm-bundle-toggle-${bundle.bundleKey}`
              },
              onClick: toggle,
              children: Icon(h, {
                name: collapsed ? "chevron-right" : "chevron-down",
                size: 12
              })
            }),
            h.span
              .class("font-semibold text-primary truncate max-w-[240px]")
              .children(bundle.bundleLabel),
            Badge(h, {
              size: "sm",
              variant: "soft",
              color: "info",
              pill: true,
              attrs: { "data-testid": `swarm-bundle-shard-badge-${bundle.bundleKey}` },
              children: `${bundle.presentShards}/${bundle.expectedShards} shards`
            })
          )
        ),
        h.td
          .class("font-mono tabular-nums font-medium text-primary whitespace-nowrap")
          .attrs({ "data-testid": `swarm-bundle-size-${bundle.bundleKey}` })
          .children(formatLocalBytes(bundle.totalBytes)),
        h.td.children(
          h.div.class("flex items-center gap-2 min-w-[120px]").children(
            h.div.class("oa-swarm-progress-track").children(
              h.div
                .class(
                  `oa-swarm-progress-fill${
                    bundle.state === "downloading" ? " oa-swarm-progress-fill--downloading" : ""
                  }`
                )
                .style({ width: `${pct}%` })
            ),
            h.span
              .class("font-mono tabular-nums text-xs font-medium text-secondary w-9 text-right")
              .attrs({ "data-testid": `swarm-bundle-pct-${bundle.bundleKey}` })
              .children(`${pct}%`)
          )
        ),
        h.td.children(
          Badge(h, {
            size: "sm",
            variant: "outline",
            color: "secondary",
            pill: true,
            children: "Multi-Shard GGUF"
          })
        ),
        h.td
          .class("font-mono tabular-nums text-secondary whitespace-nowrap")
          .children(formatLocalSpeed(bundle.downloadBytesPerSec)),
        h.td
          .class("font-mono tabular-nums text-secondary whitespace-nowrap")
          .children(formatLocalSpeed(bundle.uploadBytesPerSec)),
        h.td
          .class("font-mono tabular-nums text-secondary whitespace-nowrap")
          .children(`${bundle.connectedPeers} (${bundle.maxSeeders})`),
        h.td
          .class("font-mono tabular-nums text-tertiary whitespace-nowrap")
          .children(`${formatLocalBytes(bundle.uploadedBytes)} · ${ratio.toFixed(2)}x`),
        h.td.children(
          h.span.class("text-xs text-tertiary font-mono").children("Per-shard Merkle")
        )
      )
  }

  return h.div
    .class("oa-swarm-pane")
    .attrs({ "data-testid": "app-swarm-client-pane" })
    .children(
      // 1. Top Transfer Bar & Throughput HUD:
      h.header
        .class("oa-swarm-hud")
        .attrs({ "data-testid": "swarm-client-hud" })
        .children(
          h.div.class("oa-swarm-hud-top").children(
            h.div.class("oa-swarm-hud-rates").children(
              h.div.class("flex items-center gap-2").children(
                Icon(h, { name: "globe", size: 16 }),
                h.span.class("text-sm font-semibold text-primary").children("Swarm & Torrents"),
                Badge(h, {
                  size: "sm",
                  variant: "soft",
                  color: "info",
                  pill: true,
                  children: "BEP 52 v1+v2"
                })
              ),
              h.div
                .class("oa-swarm-rate-card")
                .attrs({ "data-testid": "swarm-hud-down-speed" })
                .children(
                  h.span.class("text-[11px] uppercase text-tertiary").children("Down"),
                  h.span
                    .class("font-mono text-xs font-semibold text-primary tabular-nums")
                    .children(formatLocalSpeed(downBps))
                ),
              h.div
                .class("oa-swarm-rate-card")
                .attrs({ "data-testid": "swarm-hud-up-speed" })
                .children(
                  h.span.class("text-[11px] uppercase text-tertiary").children("Up"),
                  h.span
                    .class("font-mono text-xs font-semibold text-primary tabular-nums")
                    .children(formatLocalSpeed(upBps))
                ),
              SwarmThroughputSparkline(h, {
                samples: model.swarm.throughputHistory,
                testId: "swarm-hud-sparkline"
              }),
              h.div
                .class("flex items-center gap-2 flex-wrap text-xs font-mono text-secondary")
                .attrs({ "data-testid": "swarm-hud-counters" })
                .children(
                  h.span(`${activeCount} swarms`),
                  h.span("·"),
                  h.span(`${totalPeers} peers (${lanPeers} LAN)`),
                  h.span("·"),
                  h.span(`↑ ${formatLocalBytes(swarm?.uploadedBytesTotal ?? 0)}`)
                )
            ),
            h.div
              .class("flex items-center gap-1.5 flex-wrap")
              .attrs({ "data-testid": "swarm-hud-discovery-pills" })
              .children(
                Badge(h, {
                  size: "sm",
                  variant: "outline",
                  color: listenPort > 0 ? "success" : "secondary",
                  pill: true,
                  attrs: { "data-testid": "swarm-pill-port" },
                  children: listenPort > 0 ? `TCP :${listenPort}` : "TCP idle"
                }),
                Badge(h, {
                  size: "sm",
                  variant: "soft",
                  color: discovery?.lsdEnabled ? "success" : "secondary",
                  pill: true,
                  attrs: { "data-testid": "swarm-pill-lsd" },
                  children: discovery?.lsdEnabled
                    ? `LSD (${discovery.lsdPeerHits})`
                    : "LSD off"
                }),
                Badge(h, {
                  size: "sm",
                  variant: "soft",
                  color: discovery?.dhtEnabled ? "success" : "secondary",
                  pill: true,
                  attrs: { "data-testid": "swarm-pill-dht" },
                  children: discovery?.dhtEnabled
                    ? `DHT (${discovery.dhtNodes})`
                    : "DHT off"
                }),
                Badge(h, {
                  size: "sm",
                  variant: "soft",
                  color: okTrackers > 0 ? "success" : "secondary",
                  pill: true,
                  attrs: { "data-testid": "swarm-pill-trackers" },
                  children: `Trackers (${okTrackers}/${trackers.length})`
                }),
                Badge(h, {
                  size: "sm",
                  variant: "soft",
                  color: discovery?.pylonEnabled ? "success" : "secondary",
                  pill: true,
                  attrs: { "data-testid": "swarm-pill-pylon" },
                  children: discovery?.pylonEnabled
                    ? `NIP-PYLON (${discovery.pylonPeerHits ?? 0})`
                    : "NIP-PYLON off"
                }),
                Badge(h, {
                  size: "sm",
                  variant: "soft",
                  color: swarm?.pausedOnBattery ? "warning" : "secondary",
                  pill: true,
                  attrs: { "data-testid": "swarm-pill-power" },
                  children: swarm?.pausedOnBattery ? "Battery (Paused)" : "AC Power"
                })
              )
          ),
          h.div.class("oa-swarm-hud-controls").children(
            h.div.class("flex items-center gap-2 flex-wrap").children(
              Select(h, {
                key: "swarm-hud-upload-limit",
                props: {
                  value: uploadLimitValue,
                  items: UPLOAD_LIMIT_ITEMS,
                  size: "xs",
                  variant: "outline",
                  ariaLabel: "Global upload speed limit",
                  testId: "swarm-hud-upload-limit"
                },
                onEmit: {
                  Picked: ({ value }) => AppMsg.LocalModelSelectedSwarmUploadLimit({ value })
                }
              }),
              Select(h, {
                key: "swarm-hud-download-limit",
                props: {
                  value: downloadLimitValue,
                  items: DOWNLOAD_LIMIT_ITEMS,
                  size: "xs",
                  variant: "outline",
                  ariaLabel: "Global download speed limit",
                  testId: "swarm-hud-download-limit"
                },
                onEmit: {
                  Picked: ({ value }) => AppMsg.SwarmSelectedDownloadLimit({ value })
                }
              }),
              h.div.class("flex items-center gap-1.5 text-xs text-secondary px-1").children(
                Switch(h, {
                  checked: swarm?.enabled !== false,
                  ariaLabel: "Enable read-only background seeding",
                  testId: "swarm-hud-seed-switch",
                  onCheckedChange: (checked) =>
                    AppMsg.LocalModelToggledSwarmSeed({ enabled: checked })
                }),
                h.span("Seed")
              ),
              Button(h, {
                size: "xs",
                variant: "outline",
                color: "secondary",
                disabled: model.swarm.busy,
                attrs: { "data-testid": "swarm-hud-pause-all-btn" },
                onClick: AppMsg.SwarmClickedAction({ action: "pauseAll" }),
                children: "Pause All"
              }),
              Button(h, {
                size: "xs",
                variant: "outline",
                color: "secondary",
                disabled: model.swarm.busy,
                attrs: { "data-testid": "swarm-hud-resume-all-btn" },
                onClick: AppMsg.SwarmClickedAction({ action: "resumeAll" }),
                children: "Resume All"
              })
            ),
            h.div.class("flex items-center gap-2 flex-wrap").children(
              Button(h, {
                size: "xs",
                variant: "solid",
                color: "primary",
                attrs: { "data-testid": "swarm-open-search-btn" },
                onClick: AppMsg.SwarmOpenedModal({ modal: "search" }),
                children: [
                  Icon(h, { name: "search", size: 12 }),
                  h.span("Search PirateFace")
                ]
              }),
              Button(h, {
                size: "xs",
                variant: "outline",
                color: "primary",
                attrs: { "data-testid": "swarm-open-add-btn" },
                onClick: AppMsg.SwarmOpenedModal({ modal: "add" }),
                children: [
                  Icon(h, { name: "plus", size: 12 }),
                  h.span("Add Magnet / .torrent")
                ]
              }),
              Button(h, {
                size: "xs",
                variant: "outline",
                color: "secondary",
                attrs: { "data-testid": "swarm-open-publish-btn" },
                onClick: AppMsg.SwarmOpenedModal({ modal: "publish" }),
                children: [
                  Icon(h, { name: "upload", size: 12 }),
                  h.span("Publish Local Model")
                ]
              })
            )
          ),
          model.swarm.notice || model.swarm.error
            ? Alert(h, {
                color: model.swarm.error ? "danger" : "success",
                variant: "soft",
                attrs: { "data-testid": "swarm-status-banner" },
                title: model.swarm.error ? "Swarm Error" : "Swarm Updated",
                description: model.swarm.error ?? model.swarm.notice ?? "",
                actions: Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  onClick: AppMsg.SwarmDismissedBanner(),
                  children: "Dismiss"
                })
              })
            : null
        ),

      // 2. Filter Tabs + Search Input:
      h.div.class("oa-swarm-toolbar").children(
        h.div
          .class("flex items-center gap-1 flex-wrap")
          .attrs({ role: "tablist", "aria-label": "Filter torrents" })
          .children(
            ...FILTER_TABS.map((tab) => {
              const cnt = allTorrents.filter((r) => matchesFilterTab(r, tab.id)).length
              const active = model.swarm.filterTab === tab.id
              return Button(h, {
                key: `flt-${tab.id}`,
                size: "xs",
                variant: active ? "solid" : "ghost",
                color: active ? "primary" : "secondary",
                attrs: { "data-testid": `swarm-filter-${tab.id}` },
                onClick: AppMsg.SwarmFilterTabSelected({ tab: tab.id }),
                children: `${tab.label} (${cnt})`
              })
            })
          ),
        h.div.class("w-64 max-w-full").children(
          Input(h, {
            size: "xs",
            value: model.swarm.searchFilter,
            placeholder: "Filter by name, pieces_root, btmh, btih…",
            ariaLabel: "Filter transfer table",
            testId: "swarm-table-filter-input",
            onInput: (value) => AppMsg.SwarmSearchFilterChanged({ value })
          })
        )
      ),

      // 3. Split Transfer Table + 4-Tab Detail Inspector:
      h.div.class("oa-swarm-split").children(
        h.div
          .class("oa-swarm-table-wrap")
          .attrs({ "data-testid": "swarm-transfer-table-wrap" })
          .children(
            sortedRows.length === 0
              ? h.div.class("p-6").children(
                  EmptyMessage(h, {
                    icon: "globe",
                    title:
                      allTorrents.length === 0
                        ? "No active local model swarms yet"
                        : "No torrents match the current filter",
                    description:
                      allTorrents.length === 0
                        ? "Search PirateFace, add a magnet:? / .torrent, or install a local model to begin zero-copy BEP 52 seeding."
                        : "Switch filter tabs or clear the search box above."
                  })
                )
              : h.table
                  .class("oa-swarm-table")
                  .attrs({ "data-testid": "swarm-transfer-table" })
                  .children(
                    h.thead.children(
                      h.tr.children(
                        renderSortHeader(h, model, "name", "Name"),
                        renderSortHeader(h, model, "size", "Size"),
                        renderSortHeader(h, model, "progress", "Progress"),
                        h.th("Source"),
                        renderSortHeader(h, model, "downSpeed", "Down"),
                        renderSortHeader(h, model, "upSpeed", "Up"),
                        renderSortHeader(h, model, "peers", "Peers (Seeds)"),
                        renderSortHeader(h, model, "uploaded", "Uploaded / Ratio"),
                        h.th("Actions")
                      )
                    ),
                    h.tbody.children(
                      ...groupedItems.flatMap((item) => {
                        if (item.kind === "single") {
                          return [renderTorrentTableRow(item.row, item.shardInfo, false)]
                        }
                        const collapsed = model.swarm.collapsedBundles.includes(
                          item.bundle.bundleKey
                        )
                        return [
                          renderBundleHeaderRow(item.bundle),
                          ...(collapsed
                            ? []
                            : item.bundle.shards.map((member) =>
                                renderTorrentTableRow(
                                  member.row,
                                  {
                                    bundleKey: item.bundle.bundleKey,
                                    bundleLabel: item.bundle.bundleLabel,
                                    shardIndex: member.shardIndex,
                                    expectedShards: member.expectedShards
                                  },
                                  true
                                )
                              ))
                        ]
                      })
                    )
                  )
          ),
        renderSwarmDetailInspector(h, model, selectedTorrent)
      ),
      renderSwarmActiveModal(h, model)
    )
}
