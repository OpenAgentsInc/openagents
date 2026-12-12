// Firm reason: 6 (Unified Web & Mobile Swarm monitor with live PirateFaceSwarmPyramid, catalog search, shard grouping, and remote DesktopHostHub seeding #14372, #14671).
import { Html } from "effect/ui/html"
import type {
  DesktopHostSwarmSourceMix,
  DesktopHostSwarmSummary,
  DesktopHostSwarmTorrentRow
} from "@openagentsinc/shared/desktop-host.ts"
import type {
  MeshPirateFacePyramidResponse,
  MeshPirateFaceSearchItem,
  MeshRemoteSwarmControlOp
} from "@openagentsinc/shared/mesh.ts"
import { Advanced, PanelHeader, Row, RowList } from "@openagentsinc/ui"
import {
  PirateFaceSearchSheet,
  PirateFaceSwarmPyramid,
  SwarmEmpty,
  SwarmThroughputSparkline,
  swarmTransferRing,
  type PirateFaceSimpleView
} from "@openagentsinc/ui/desktop-kit"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, ButtonLink, CopyButton } from "@openagentsinc/ui/primitives"
import { formatLocalBytes, formatLocalSpeed } from "../helpers.ts"
import swarmContent from "../../content/swarm.json" with { type: "json" }
import { AppMsg } from "../msg.ts"
import type { AppModel, AppSwarmTorrentRow } from "../schemas.ts"
import { groupSwarmTorrentRows } from "./swarmShardGrouping.ts"

export const SWARM_HOST_STALE_MS = 120_000 as const

export interface SwarmMonitorHostEntry {
  readonly id: string
  readonly label: string
  readonly hostname: string
  readonly platform: string
  readonly arch: string
  readonly online: boolean
  readonly lastSeenMs: number
  readonly swarmSummary: DesktopHostSwarmSummary
}

export const selectSwarmMonitorHosts = <
  T extends {
    readonly id: string
    readonly label: string
    readonly hostname: string
    readonly platform: string
    readonly arch: string
    readonly online: boolean
    readonly lastSeenMs: number
    readonly swarmSummary?: DesktopHostSwarmSummary | undefined
  }
>(
  hosts: ReadonlyArray<T>
): ReadonlyArray<SwarmMonitorHostEntry> =>
  hosts
    .filter(
      (h): h is T & { readonly swarmSummary: DesktopHostSwarmSummary } =>
        h.swarmSummary !== undefined
    )
    .map((h) => ({
      id: h.id,
      label: h.label || h.hostname || h.id.slice(0, 12),
      hostname: h.hostname,
      platform: h.platform,
      arch: h.arch,
      online: h.online,
      lastSeenMs: h.lastSeenMs,
      swarmSummary: h.swarmSummary
    }))

export const hasActiveHostSwarmActivity = (hosts: ReadonlyArray<SwarmMonitorHostEntry>): boolean =>
  hosts.some((h) => {
    const sw = h.swarmSummary
    return (
      h.online &&
      (sw.downloadingCount > 0 ||
        sw.seedingCount > 0 ||
        sw.activeTorrents > 0 ||
        sw.downloadBytesPerSec > 0 ||
        sw.uploadBytesPerSec > 0)
    )
  })

export const formatRemoteSwarmSidebarBadge = (
  hosts: ReadonlyArray<SwarmMonitorHostEntry>
): string | null => {
  const onlineHosts = hosts.filter((h) => h.online)
  const pool = onlineHosts.length > 0 ? onlineHosts : hosts
  if (pool.length === 0) return null
  let dlTotal = 0
  let dlVerified = 0
  let dlCount = 0
  let activeCount = 0
  let liveBps = 0
  for (const h of pool) {
    const sw = h.swarmSummary
    dlCount += sw.downloadingCount
    activeCount += sw.activeTorrents
    liveBps += sw.downloadBytesPerSec + sw.uploadBytesPerSec
    for (const row of sw.torrents) {
      if ((row.state === "downloading" || row.state === "verifying") && row.totalBytes > 0) {
        dlTotal += row.totalBytes
        dlVerified += Math.min(row.totalBytes, row.verifiedBytes)
      }
    }
  }
  if (dlCount > 0 && dlTotal > 0) {
    return `${Math.min(100, Math.max(0, Math.round((dlVerified / dlTotal) * 100)))}%`
  }
  if (liveBps > 0) return formatLocalSpeed(liveBps)
  return activeCount > 0 ? String(activeCount) : null
}

export const formatHostStalenessLabel = (
  host: Pick<SwarmMonitorHostEntry, "online" | "lastSeenMs" | "swarmSummary">,
  nowMs: number
): { readonly label: string; readonly stale: boolean } => {
  const refMs = Math.max(host.lastSeenMs || 0, host.swarmSummary.updatedAtMs || 0)
  const ageMs = refMs > 0 ? Math.max(0, nowMs - refMs) : Number.POSITIVE_INFINITY
  if (!host.online || ageMs > SWARM_HOST_STALE_MS) return { label: "Host offline", stale: true }
  const secs = Math.max(0, Math.floor(ageMs / 1000))
  if (secs <= 2) return { label: "Updated just now", stale: false }
  if (secs < 60) return { label: `Updated ${secs}s ago`, stale: false }
  return { label: `Updated ${Math.floor(secs / 60)}m ago`, stale: false }
}

const formatSourceMix = (mix: DesktopHostSwarmSourceMix): string =>
  mix === "lan"
    ? "LAN"
    : mix === "swarm"
      ? "PirateFace Swarm"
      : mix === "swarm+hf"
        ? "Swarm + HF"
        : "HF"

const formatShareRatio = (uploadedBytes: number, totalBytes: number): string =>
  totalBytes <= 0 || uploadedBytes <= 0 ? "0.00x" : `${(uploadedBytes / totalBytes).toFixed(2)}x`

const raw = <Msg>(h: Html.H<Msg>, value: string, testId?: string) =>
  h.span.class("oa-swarm-raw font-mono").attrs({ "data-testid": testId, title: value }).children(value)

const rowPct = (row: DesktopHostSwarmTorrentRow): number =>
  row.totalBytes > 0
    ? Math.min(100, Math.max(0, Math.round((row.verifiedBytes / row.totalBytes) * 100)))
    : row.state === "seeding"
      ? 100
      : 0

export const DEFAULT_PIRATEFACE_SIMPLE_VIEW: PirateFaceSimpleView =
  swarmContent.baselinePyramid as unknown as PirateFaceSimpleView

export const DEFAULT_PIRATEFACE_CATALOG_ITEMS: ReadonlyArray<MeshPirateFaceSearchItem> = [
  {
    id: "qwen4-35b-a3b-q4",
    name: "Qwen4-35B-A3B v15 Q4_K_M",
    repoId: "OpenAgentsInc/Qwen4-35B-A3B-v15-GGUF",
    category: "reasoning",
    piecesRoot: "d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c",
    btmh: "urn:btmh:1220d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c",
    magnet:
      "magnet:?xt=urn:btmh:1220d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c&dn=Qwen4-35B-A3B-v15",
    sizeLabel: "36.0 GB",
    expectedBytes: 36_007_915_136,
    seeders: 18,
    leechers: 4,
    quants: ["Q4_K_M", "UD-IQ2_XS"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  },
  {
    id: "inkling-2-mini-iq4",
    name: "Inkling-2-Mini IQ4_NL",
    repoId: "OpenAgentsInc/Inkling-2-Mini-GGUF",
    category: "coding",
    piecesRoot: "d42ed89f2fcc53c10eb110b9f240b3a651f45c0ecf316181e31a040a73744727",
    btmh: "urn:btmh:1220d42ed89f2fcc53c10eb110b9f240b3a651f45c0ecf316181e31a040a73744727",
    magnet:
      "magnet:?xt=urn:btmh:1220d42ed89f2fcc53c10eb110b9f240b3a651f45c0ecf316181e31a040a73744727&dn=Inkling-2-Mini",
    sizeLabel: "17.6 GB",
    expectedBytes: 17_627_940_768,
    seeders: 14,
    leechers: 3,
    quants: ["IQ4_NL", "Q8_0"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  },
  {
    id: "qwen4-v15-l11-24-lora",
    name: "Qwen4 v15 LoRA",
    repoId: "OpenAgentsInc/Qwen4-v15-L11-24-Surgical-LoRA",
    category: "adapters",
    piecesRoot: "7e9c4a1d2b6f8035a9c1e74f2d8b6a30519c4e7a2f8d0b63e1a9c5f74d2b8e01",
    btmh: "urn:btmh:12207e9c4a1d2b6f8035a9c1e74f2d8b6a30519c4e7a2f8d0b63e1a9c5f74d2b8e01",
    magnet:
      "magnet:?xt=urn:btmh:12207e9c4a1d2b6f8035a9c1e74f2d8b6a30519c4e7a2f8d0b63e1a9c5f74d2b8e01&dn=Qwen4-v15-LoRA",
    sizeLabel: "90 MB",
    expectedBytes: 90_177_536,
    seeders: 12,
    leechers: 3,
    quants: ["BF16-LoRA"],
    psigVerified: true,
    manifestKind: "psionic-tensor-manifest-v1"
  }
]

const toAppSwarmTorrentRow = (row: DesktopHostSwarmTorrentRow): AppSwarmTorrentRow => ({
  id: row.id,
  displayName: row.displayName,
  filePath: row.displayName,
  edition: row.edition,
  totalBytes: row.totalBytes,
  verifiedBytes: row.verifiedBytes,
  pieceLength: 4_194_304,
  pieceCount: row.pieceCount ?? 0,
  bitfieldHex: "",
  activePieces: [],
  headerGate: row.merkleVerified === true ? "admitted" : "pending",
  state: row.state,
  downloadBytesPerSec: row.downloadBytesPerSec,
  uploadBytesPerSec: row.uploadBytesPerSec,
  uploadedBytes: row.uploadedBytes,
  swarmBytes: row.sourceMix === "swarm" || row.sourceMix === "swarm+hf" ? row.verifiedBytes : 0,
  hfBytes: row.sourceMix === "hf" ? row.verifiedBytes : 0,
  lanBytes: row.sourceMix === "lan" ? row.verifiedBytes : 0,
  piecesRoot: row.btmh ?? "",
  btih: row.btih ?? "",
  btmh: row.btmh ?? "",
  sha256: "",
  magnet: "",
  seeders: row.seeders,
  leechers: 0,
  connectedPeers: row.connectedPeers,
  lanPeers: 0,
  error: "",
  files: []
})

export interface SwarmReadOnlyMonitorOptions<Msg> {
  readonly hosts: ReadonlyArray<SwarmMonitorHostEntry>
  readonly selectedHostId: string | null
  /** Open rows. `advanced:<hostId>` opens that host's Advanced section. */
  readonly expandedIds: ReadonlyArray<string>
  readonly nowMs?: number | undefined
  readonly onSelectHost: (hostId: string) => Msg
  readonly onToggleRow: (torrentId: string) => Msg
  readonly onRefresh?: (() => Msg) | undefined
  readonly pyramidView?: PirateFaceSimpleView | MeshPirateFacePyramidResponse | null | undefined
  readonly pyramidLoading?: boolean | undefined
  readonly catalogQuery?: string | undefined
  readonly catalogResults?: ReadonlyArray<MeshPirateFaceSearchItem> | undefined
  readonly catalogBusy?: boolean | undefined
  readonly catalogError?: string | null | undefined
  readonly onCatalogQueryChange?: ((value: string) => Msg) | undefined
  readonly onCatalogSearch?: Msg | undefined
  readonly onPairDevice?: Msg | undefined
  readonly pairDeviceHref?: string | undefined
  readonly remoteControlBusyId?: string | null | undefined
  readonly onRemoteControl?: (input: {
    readonly hostId: string
    readonly op: MeshRemoteSwarmControlOp
    readonly torrentId?: string | undefined
    readonly btmh?: string | undefined
    readonly magnet?: string | undefined
    readonly name?: string | undefined
  }) => Msg
}

const renderGlobalPirateFaceExplorer = <Msg>(
  h: Html.H<Msg>,
  opts: SwarmReadOnlyMonitorOptions<Msg>,
  activeHost: SwarmMonitorHostEntry | null
) => {
  const pyramidView: PirateFaceSimpleView = opts.pyramidView ?? DEFAULT_PIRATEFACE_SIMPLE_VIEW
  const catalogItems =
    opts.catalogResults && opts.catalogResults.length > 0
      ? opts.catalogResults
      : DEFAULT_PIRATEFACE_CATALOG_ITEMS
  const canRemoteSeed = activeHost !== null && activeHost.online && opts.onRemoteControl !== undefined

  return h.section
    .class("oa-swarm-global")
    .attrs({ "data-testid": "swarm-global-pirateface", "aria-label": "PirateFace swarm" })
    .children(
      RowList(h, {
        label: "PirateFace",
        children: [
          Row(h, {
            key: "pf-global-header",
            ring: { state: "semantic", tone: "ok", size: 10, decorative: true },
            pair: {
              primary: "PirateFace",
              muted: `${pyramidView.totals.models} models, ${pyramidView.totals.peers} peers`
            },
            size: "settings",
            control:
              activeHost === null
                ? opts.onPairDevice !== undefined
                  ? Button(h, {
                      size: "xs",
                      variant: "solid",
                      color: "primary",
                      attrs: { "data-testid": "swarm-pair-device-btn" },
                      onClick: opts.onPairDevice,
                      children: "Pair device"
                    })
                  : ButtonLink(h, {
                      href: opts.pairDeviceHref ?? "/mesh/network",
                      size: "xs",
                      variant: "solid",
                      color: "primary",
                      attrs: { "data-testid": "swarm-pair-device-link" },
                      children: "Pair device"
                    })
                : undefined
          })
        ]
      }),
      PirateFaceSwarmPyramid(h, {
        view: pyramidView,
        loading: opts.pyramidLoading === true,
        height: 360,
        fontSize: 12,
        font: "var(--font-sans, 'Inter Variable', Inter, sans-serif)",
        testId: "swarm-readonly-pyramid"
      }),
      opts.onCatalogQueryChange !== undefined || opts.onCatalogSearch !== undefined
        ? PirateFaceSearchSheet(h, {
            query: opts.catalogQuery ?? "",
            results: catalogItems.map((item) => ({
              repoId: item.repoId,
              sizeLabel: item.sizeLabel,
              seeders: item.seeders
            })),
            busy: opts.catalogBusy === true,
            error: opts.catalogError ?? null,
            onQueryChange: opts.onCatalogQueryChange,
            onSearch: opts.onCatalogSearch,
            onDownloadRepo: canRemoteSeed
              ? (repoId) => {
                  const found = catalogItems.find((item) => item.repoId === repoId)
                  return opts.onRemoteControl!({
                    hostId: activeHost!.id,
                    op: "seed",
                    torrentId: found?.id ?? repoId,
                    btmh: found?.btmh,
                    magnet: found?.magnet,
                    name: found?.name ?? repoId
                  })
                }
              : undefined,
            testId: "swarm-readonly-search-sheet"
          })
        : null,
      RowList(h, {
        label: "Open weights",
        testId: "swarm-readonly-catalog",
        children: catalogItems.map((item) =>
          Row(h, {
            key: `pf-cat-${item.id}`,
            ring: { state: item.seeders > 0 ? "semantic" : "idle", tone: "ok", size: 10, decorative: true },
            pair: {
              primary: item.name,
              muted: `${item.sizeLabel}, ${item.seeders} seeders`
            },
            size: "settings",
            testId: `swarm-catalog-row-${item.id}`,
            control: h.div.class("oa-swarm-control-row").children(
              CopyButton(h, {
                key: `copy-magnet-${item.id}`,
                props: {
                  copyValue: item.magnet,
                  label: "Copy magnet",
                  copiedLabel: "Copied",
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  testId: `swarm-copy-magnet-${item.id}`
                }
              }),
              canRemoteSeed
                ? Button(h, {
                    size: "xs",
                    variant: "solid",
                    color: "primary",
                    loading: opts.remoteControlBusyId === item.id,
                    attrs: { "data-testid": `swarm-remote-seed-${item.id}` },
                    onClick: opts.onRemoteControl!({
                      hostId: activeHost!.id,
                      op: "seed",
                      torrentId: item.id,
                      btmh: item.btmh,
                      magnet: item.magnet,
                      name: item.name
                    }),
                    children: "Seed"
                  })
                : null
            )
          })
        )
      })
    )
}

export const renderSwarmReadOnlyMonitor = <Msg>(
  h: Html.H<Msg>,
  opts: SwarmReadOnlyMonitorOptions<Msg>
) => {
  const { hosts, expandedIds, onSelectHost, onToggleRow, onRefresh } = opts
  const nowMs = opts.nowMs ?? Date.now()
  if (hosts.length === 0) {
    return h.section
      .class("oa-swarm-monitor")
      .attrs({
        "data-testid": "swarm-readonly-monitor",
        "aria-label": "PirateFace global swarm"
      })
      .children(renderGlobalPirateFaceExplorer(h, opts, null))
  }

  const activeHost =
    (opts.selectedHostId ? hosts.find((e) => e.id === opts.selectedHostId) : undefined) ??
    hosts.find((e) => e.online) ??
    hosts[0]!
  const sw = activeHost.swarmSummary
  const staleness = formatHostStalenessLabel(activeHost, nowMs)
  const powerLabel = sw.pausedOnBattery ? "Battery Paused" : sw.pausedAll || !sw.enabled ? "Paused" : "AC"
  const advancedKey = `advanced:${activeHost.id}`
  const groupedTransfers = groupSwarmTorrentRows(sw.torrents.map(toAppSwarmTorrentRow))
  const byId = new Map(sw.torrents.map((row) => [row.id, row]))
  const sparklineSamples = [
    { downBps: Math.round(sw.downloadBytesPerSec * 0.4), upBps: Math.round(sw.uploadBytesPerSec * 0.5) },
    { downBps: Math.round(sw.downloadBytesPerSec * 0.75), upBps: Math.round(sw.uploadBytesPerSec * 0.8) },
    { downBps: sw.downloadBytesPerSec, upBps: sw.uploadBytesPerSec }
  ]

  const renderTransferRow = (row: DesktopHostSwarmTorrentRow) => {
    const pct = rowPct(row)
    const expanded = expandedIds.includes(row.id)
    const copyHash = row.btmh || row.btih || ""
    const merkleOk =
      row.merkleVerified === true ||
      (row.state === "seeding" && row.totalBytes > 0 && row.verifiedBytes >= row.totalBytes)
    const isPaused = row.state === "paused"
    const canRemote = activeHost.online && opts.onRemoteControl !== undefined
    return h.div
      .key(`swarm-ro-row-${row.id}`)
      .class("oa-swarm-monitor-item")
      .attrs({ "data-testid": `swarm-readonly-row-${row.id}`, "data-state": row.state })
      .children(
        Row(h, {
          ring: swarmTransferRing(row.state),
          pair: {
            primary: row.displayName,
            muted: row.state === "error" ? "Failed" : pct >= 100 ? formatLocalBytes(row.totalBytes) : `${pct}%`
          },
          size: "settings",
          onSelect: onToggleRow(row.id),
          testId: `swarm-readonly-name-${row.id}`,
          control: h.div.class("oa-swarm-control-row").children(
            canRemote
              ? Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  loading: opts.remoteControlBusyId === row.id,
                  attrs: {
                    "data-testid": isPaused
                      ? `swarm-remote-resume-${row.id}`
                      : `swarm-remote-pause-${row.id}`
                  },
                  onClick: opts.onRemoteControl!({
                    hostId: activeHost.id,
                    op: isPaused ? "resume" : "pause",
                    torrentId: row.id,
                    btmh: row.btmh,
                    name: row.displayName
                  }),
                  children: isPaused ? "Resume" : "Pause"
                })
              : null,
            Button(h, {
              size: "sm",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              attrs: {
                "aria-expanded": expanded ? "true" : "false",
                "aria-label": expanded ? "Hide details" : "Show details",
                "data-testid": `swarm-readonly-expand-${row.id}`
              },
              onClick: onToggleRow(row.id),
              children: Icon(h, { name: expanded ? "chevron-down" : "chevron-right", size: 14 })
            })
          )
        }),
        expanded
          ? h.div
              .class("oa-swarm-monitor-details")
              .attrs({ "data-testid": `swarm-readonly-details-${row.id}` })
              .children(
                raw(h, `Source: ${formatSourceMix(row.sourceMix)}`, `swarm-readonly-source-${row.id}`),
                raw(h, `${formatLocalBytes(row.verifiedBytes)} / ${formatLocalBytes(row.totalBytes)} (${pct}%)`),
                raw(h, `↓ ${formatLocalSpeed(row.downloadBytesPerSec)} · ↑ ${formatLocalSpeed(row.uploadBytesPerSec)}`),
                raw(h, `Peers ${row.connectedPeers} (${row.seeders} seed) · ratio ${formatShareRatio(row.uploadedBytes, row.totalBytes)}`),
                raw(h, `${row.edition.toUpperCase()} · ${merkleOk ? "Merkle: verified (BEP 52)" : "Merkle: verifying pieces"}`),
                row.pieceCount !== undefined && row.pieceCount > 0
                  ? raw(h, `Pieces: ${row.pieceCount}`)
                  : null,
                raw(h, `Uploaded: ${formatLocalBytes(row.uploadedBytes)}`),
                copyHash
                  ? h.div.class("oa-swarm-control-row").children(
                      raw(h, `${row.btmh ? "btmh" : "btih"}: ${copyHash.slice(0, 16)}…`),
                      CopyButton(h, {
                        key: `copy-ro-hash-${row.id}`,
                        props: {
                          copyValue: copyHash,
                          label: "Copy",
                          copiedLabel: "Copied",
                          size: "xs",
                          variant: "ghost",
                          color: "secondary",
                          testId: `swarm-readonly-copy-${row.id}`
                        }
                      })
                    )
                  : null
              )
          : null
      )
  }

  const hostRow = (entry: SwarmMonitorHostEntry) => {
    const entryStale = formatHostStalenessLabel(entry, nowMs)
    const selected = entry.id === activeHost.id
    return Row(h, {
      key: `swarm-host-${entry.id}`,
      ring: entryStale.stale
        ? { state: "semantic", tone: "warn", label: entryStale.label }
        : { state: "semantic", tone: "ok", label: entryStale.label },
      pair: { primary: entry.label, muted: entryStale.label },
      size: "settings",
      selected,
      ...(hosts.length > 1 ? { onSelect: onSelectHost(entry.id) } : {}),
      testId: hosts.length > 1 ? `swarm-readonly-host-pill-${entry.id}` : "swarm-readonly-host",
      control:
        selected && onRefresh
          ? Button(h, {
              size: "sm",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              attrs: { "aria-label": "Refresh", "data-testid": "swarm-readonly-refresh-btn" },
              onClick: onRefresh(),
              children: Icon(h, { name: "refresh", size: 14 })
            })
          : undefined
    })
  }

  return h.section
    .class("oa-swarm-monitor")
    .attrs({
      "data-testid": "swarm-readonly-monitor",
      "data-host-id": activeHost.id,
      "data-host-stale": staleness.stale ? "true" : "false",
      "aria-label": `${activeHost.label}, read-only`
    })
    .children(
      RowList(h, {
        label: "Desktops",
        testId: "swarm-readonly-host-switcher",
        children: hosts.map(hostRow)
      }),
      RowList(h, {
        label: "Totals",
        testId: "swarm-readonly-hud",
        children: [
          Row(h, {
            key: "down",
            pair: { primary: "Download", muted: formatLocalSpeed(sw.downloadBytesPerSec) },
            testId: "swarm-readonly-throughput",
            control: SwarmThroughputSparkline(h, {
              samples: sparklineSamples,
              width: 120,
              height: 24,
              testId: "swarm-readonly-sparkline"
            })
          }),
          Row(h, {
            key: "up",
            pair: { primary: "Upload", muted: formatLocalSpeed(sw.uploadBytesPerSec) }
          }),
          Row(h, {
            key: "peers",
            pair: { primary: "Peers", muted: String(sw.connectedPeers) },
            testId: "swarm-readonly-peers"
          })
        ]
      }),
      sw.torrents.length === 0
        ? SwarmEmpty(h, {
            words: sw.enabled ? "Swarm idle" : "Seeding off",
            testId: "swarm-readonly-no-torrents"
          })
        : RowList(h, {
            label: "Transfers",
            testId: "swarm-readonly-list",
            children: groupedTransfers.map((item) => {
              if (item.kind === "single") {
                const orig = byId.get(item.row.id)
                return orig ? renderTransferRow(orig) : null
              }
              const bundleKey = `bundle:${item.bundle.bundleKey}`
              const bundleExpanded = expandedIds.includes(bundleKey)
              const bundlePct = Math.round(item.bundle.progressRatio * 100)
              return h.div
                .key(`swarm-ro-bundle-${item.bundle.bundleKey}`)
                .class("oa-swarm-monitor-item")
                .attrs({ "data-testid": `swarm-readonly-bundle-${item.bundle.bundleKey}` })
                .children(
                  Row(h, {
                    ring: swarmTransferRing(item.bundle.state),
                    pair: {
                      primary: item.bundle.bundleLabel,
                      muted: `${item.bundle.presentShards}/${item.bundle.expectedShards} shards, ${bundlePct}%`
                    },
                    size: "settings",
                    onSelect: onToggleRow(bundleKey),
                    control: Button(h, {
                      size: "sm",
                      variant: "ghost",
                      color: "secondary",
                      uniform: true,
                      attrs: {
                        "aria-expanded": bundleExpanded ? "true" : "false",
                        "aria-label": bundleExpanded ? "Hide shards" : "Show shards"
                      },
                      onClick: onToggleRow(bundleKey),
                      children: Icon(h, { name: bundleExpanded ? "chevron-down" : "chevron-right", size: 14 })
                    })
                  }),
                  bundleExpanded
                    ? h.div.class("oa-swarm-monitor-details").children(
                        ...item.bundle.shards.map((shard) => {
                          const orig = byId.get(shard.row.id)
                          return orig ? renderTransferRow(orig) : null
                        })
                      )
                    : null
                )
            })
          }),
      Advanced(h, {
        key: `swarm-readonly-advanced-${activeHost.id}`,
        open: expandedIds.includes(advancedKey),
        onOpenChange: () => onToggleRow(advancedKey),
        testId: "swarm-readonly-advanced",
        children: h.div
          .class("oa-swarm-monitor-details")
          .attrs({ "data-testid": "swarm-readonly-discovery-pills" })
          .children(
            raw(h, `${sw.activeTorrents} swarms (${sw.downloadingCount} dl · ${sw.seedingCount} seed)`, "swarm-readonly-counts"),
            raw(h, `${sw.lanPeers} LAN peers`),
            raw(h, `Uploaded ${formatLocalBytes(sw.uploadedBytesTotal)}`, "swarm-readonly-uploaded"),
            raw(h, `DHT · ${sw.dhtNodes} nodes`),
            raw(h, `LSD · ${sw.lsdPeerHits} hits`),
            sw.nipPylonPeerHits !== undefined ? raw(h, `NIP-PYLON · ${sw.nipPylonPeerHits} hits`) : null,
            raw(h, `Trackers · ${sw.trackersOk}/${sw.trackersTotal}`),
            raw(h, `Power · ${powerLabel}`)
          )
      }),
      renderGlobalPirateFaceExplorer(h, opts, activeHost)
    )
}

export const renderSwarmReadOnlyPane = (h: Html.H<AppMsg>, model: AppModel) => {
  const hosts = selectSwarmMonitorHosts(model.env.hosts)
  return h.main
    .key("app-swarm-readonly-view")
    .class("oa-app-settings-scroll")
    .attrs({ "data-testid": "app-swarm-readonly-view" })
    .children(
      h.div.class("oa-app-settings-inner").children(
        PanelHeader(h, { icon: "globe", title: "Swarm" }),
        renderSwarmReadOnlyMonitor(h, {
          hosts,
          selectedHostId: model.swarm.readOnlyHostId,
          expandedIds: model.swarm.readOnlyExpandedIds,
          onSelectHost: (hostId) => AppMsg.SwarmReadOnlySelectedHost({ hostId }),
          onToggleRow: (torrentId) => AppMsg.SwarmReadOnlyToggledRow({ torrentId }),
          onRefresh: () => AppMsg.EnvRefreshedAll()
        })
      )
    )
}
