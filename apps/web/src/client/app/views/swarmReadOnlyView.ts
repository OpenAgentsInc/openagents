// Firm reason: 6 (Read-only swarm monitor for web and mobile: flat host and transfer rows with rings, raw detail on demand #14372, Darklit #14433).
import { Html } from "effect/ui/html"
import type {
  DesktopHostSwarmSourceMix,
  DesktopHostSwarmSummary,
  DesktopHostSwarmTorrentRow
} from "@openagentsinc/shared/desktop-host.ts"
import { Advanced, PanelHeader, Row, RowList } from "@openagentsinc/ui"
import { SwarmEmpty, swarmTransferRing } from "@openagentsinc/ui/desktop-kit"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, CopyButton } from "@openagentsinc/ui/primitives"
import { formatLocalBytes, formatLocalSpeed } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"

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
  if (secs < 60) return { label: `Last updated ${secs}s ago`, stale: false }
  return { label: `Last updated ${Math.floor(secs / 60)}m ago`, stale: false }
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

export interface SwarmReadOnlyMonitorOptions<Msg> {
  readonly hosts: ReadonlyArray<SwarmMonitorHostEntry>
  readonly selectedHostId: string | null
  /** Open rows. `advanced:<hostId>` opens that host's Advanced section. */
  readonly expandedIds: ReadonlyArray<string>
  readonly nowMs?: number | undefined
  readonly onSelectHost: (hostId: string) => Msg
  readonly onToggleRow: (torrentId: string) => Msg
  readonly onRefresh?: (() => Msg) | undefined
}

export const renderSwarmReadOnlyMonitor = <Msg>(
  h: Html.H<Msg>,
  opts: SwarmReadOnlyMonitorOptions<Msg>
) => {
  const { hosts, expandedIds, onSelectHost, onToggleRow, onRefresh } = opts
  const nowMs = opts.nowMs ?? Date.now()
  if (hosts.length === 0) {
    return SwarmEmpty(h, { words: "No desktops", testId: "swarm-readonly-empty" })
  }

  const activeHost =
    (opts.selectedHostId ? hosts.find((e) => e.id === opts.selectedHostId) : undefined) ??
    hosts.find((e) => e.online) ??
    hosts[0]!
  const sw = activeHost.swarmSummary
  const staleness = formatHostStalenessLabel(activeHost, nowMs)
  const powerLabel = sw.pausedOnBattery ? "Battery Paused" : sw.pausedAll || !sw.enabled ? "Paused" : "AC"
  const advancedKey = `advanced:${activeHost.id}`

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
            testId: "swarm-readonly-throughput"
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
            children: sw.torrents.map((row) => {
              const pct = rowPct(row)
              const expanded = expandedIds.includes(row.id)
              const copyHash = row.btmh || row.btih || ""
              const merkleOk =
                row.merkleVerified === true ||
                (row.state === "seeding" && row.totalBytes > 0 && row.verifiedBytes >= row.totalBytes)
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
                    control: Button(h, {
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
      })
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
