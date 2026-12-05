// Firm reason: 6 (Touch-friendly monochrome @effect/ui Read-Only Swarm Monitor for Mobile & Web connected Desktop hosts #14372).
import { Html } from "effect/ui/html"
import type {
  DesktopHostSwarmSourceMix,
  DesktopHostSwarmSummary,
  DesktopHostSwarmTorrentRow
} from "@openagentsinc/shared/desktop-host.ts"
import { Icon } from "@openagentsinc/ui/icons"
import { Badge, Button, CopyButton, EmptyMessage } from "@openagentsinc/ui/primitives"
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

const formatSourceMixBadge = (mix: DesktopHostSwarmSourceMix): string =>
  mix === "lan"
    ? "LAN"
    : mix === "swarm"
      ? "PirateFace Swarm"
      : mix === "swarm+hf"
        ? "Swarm + HF"
        : "HF"

const formatStateLabel = (state: DesktopHostSwarmTorrentRow["state"]): string =>
  state === "downloading"
    ? "Downloading"
    : state === "verifying"
      ? "Verifying"
      : state === "seeding"
        ? "Seeding"
        : state === "paused"
          ? "Paused"
          : "Error"

const formatShareRatio = (uploadedBytes: number, totalBytes: number): string =>
  totalBytes <= 0 || uploadedBytes <= 0 ? "0.00x" : `${(uploadedBytes / totalBytes).toFixed(2)}x`

const hudStatCard = <Msg>(
  h: Html.H<Msg>,
  label: string,
  value: string,
  testId: string
) =>
  h.div.class("rounded-md border border-subtle bg-surface px-2.5 py-2").children(
    h.div.class("text-[11px] text-tertiary").children(label),
    h.div.class("font-mono text-xs font-medium text-primary pt-0.5").attrs({ "data-testid": testId }).children(value)
  )

const monoPill = <Msg>(h: Html.H<Msg>, text: string, color: "secondary" | "warning" = "secondary") =>
  Badge(h, { color, variant: "soft", size: "sm", pill: true, children: text })

export interface SwarmReadOnlyMonitorOptions<Msg> {
  readonly hosts: ReadonlyArray<SwarmMonitorHostEntry>
  readonly selectedHostId: string | null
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
    return h.div.class("p-4").attrs({ "data-testid": "swarm-readonly-empty" }).children(
      EmptyMessage(h, {
        icon: "globe",
        title: "No connected desktop swarm hosts",
        description:
          "Sign in on OpenAgents Desktop or connect a Linux workstation to view live BEP 52 model downloads and seeding health here."
      })
    )
  }

  const activeHost =
    (opts.selectedHostId ? hosts.find((e) => e.id === opts.selectedHostId) : undefined) ??
    hosts.find((e) => e.online) ??
    hosts[0]!
  const sw = activeHost.swarmSummary
  const staleness = formatHostStalenessLabel(activeHost, nowMs)
  const powerLabel = sw.pausedOnBattery ? "Battery Paused" : sw.pausedAll || !sw.enabled ? "Paused" : "AC"

  return h.section
    .class("flex flex-col gap-3")
    .attrs({
      "data-testid": "swarm-readonly-monitor",
      "data-host-id": activeHost.id,
      "data-host-stale": staleness.stale ? "true" : "false"
    })
    .children(
      h.div.class("flex flex-col gap-2.5 rounded-lg border border-subtle bg-surface-secondary p-3").children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex flex-wrap items-center gap-2").children(
            Badge(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "swarm-readonly-badge" },
              children: `Read-only · ${activeHost.label}`
            }),
            Badge(h, {
              color: staleness.stale ? "warning" : "secondary",
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "swarm-readonly-staleness" },
              children: staleness.label
            })
          ),
          onRefresh
            ? Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                attrs: { "data-testid": "swarm-readonly-refresh-btn", "aria-label": "Refresh host swarm status" },
                onClick: onRefresh(),
                children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
              })
            : null
        ),
        hosts.length > 1
          ? h.div
              .class("flex flex-wrap items-center gap-1.5 pt-0.5")
              .attrs({
                role: "tablist",
                "aria-label": "Connected swarm hosts",
                "data-testid": "swarm-readonly-host-switcher"
              })
              .children(
                ...hosts.map((entry) => {
                  const selected = entry.id === activeHost.id
                  return Button(h, {
                    key: `swarm-host-pill-${entry.id}`,
                    size: "xs",
                    variant: selected ? "solid" : "outline",
                    color: selected ? "primary" : "secondary",
                    attrs: {
                      role: "tab",
                      "aria-selected": selected ? "true" : "false",
                      "data-testid": `swarm-readonly-host-pill-${entry.id}`
                    },
                    onClick: onSelectHost(entry.id),
                    children: [
                      Icon(h, { name: "laptop", size: 11 }),
                      h.span(entry.label),
                      !entry.online ? h.span.class("text-tertiary").children("(offline)") : null
                    ]
                  })
                })
              )
          : null,
        h.div.class("grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1").attrs({ "data-testid": "swarm-readonly-hud" }).children(
          hudStatCard(
            h,
            "Throughput",
            `↓ ${formatLocalSpeed(sw.downloadBytesPerSec)} · ↑ ${formatLocalSpeed(sw.uploadBytesPerSec)}`,
            "swarm-readonly-throughput"
          ),
          hudStatCard(
            h,
            "Swarms",
            `${sw.activeTorrents} (${sw.downloadingCount} dl · ${sw.seedingCount} seed)`,
            "swarm-readonly-counts"
          ),
          hudStatCard(h, "Peers (LAN)", `${sw.connectedPeers} (${sw.lanPeers} LAN)`, "swarm-readonly-peers"),
          hudStatCard(h, "Total Uploaded", formatLocalBytes(sw.uploadedBytesTotal), "swarm-readonly-uploaded")
        ),
        h.div.class("flex flex-wrap items-center gap-1.5 pt-0.5").attrs({ "data-testid": "swarm-readonly-discovery-pills" }).children(
          monoPill(h, `DHT · ${sw.dhtNodes} nodes`),
          monoPill(h, `LSD · ${sw.lsdPeerHits} hits`),
          sw.nipPylonPeerHits !== undefined ? monoPill(h, `NIP-PYLON · ${sw.nipPylonPeerHits} hits`) : null,
          monoPill(h, `Trackers · ${sw.trackersOk}/${sw.trackersTotal}`),
          monoPill(h, powerLabel, sw.pausedOnBattery ? "warning" : "secondary")
        )
      ),
      sw.torrents.length === 0
        ? h.div.class("rounded-lg border border-subtle bg-surface-secondary p-4").attrs({ "data-testid": "swarm-readonly-no-torrents" }).children(
            EmptyMessage(h, {
              icon: "download",
              title: sw.enabled ? "Swarm idle on this host" : "Swarm seeding disabled on host",
              description: sw.enabled
                ? "No active BEP 52 model downloads or seeded checkpoints reported yet."
                : "Enable Swarm Distribution on the desktop host to seed verified checkpoints."
            })
          )
        : h.div.class("flex flex-col gap-2").attrs({ "data-testid": "swarm-readonly-list" }).children(
            ...sw.torrents.map((row) => {
              const pct =
                row.totalBytes > 0
                  ? Math.min(100, Math.max(0, Math.round((row.verifiedBytes / row.totalBytes) * 100)))
                  : row.state === "seeding"
                    ? 100
                    : 0
              const expanded = expandedIds.includes(row.id)
              const copyHash = row.btmh || row.btih || ""
              const merkleOk =
                row.merkleVerified === true ||
                (row.state === "seeding" && row.totalBytes > 0 && row.verifiedBytes >= row.totalBytes)
              const fillVariant =
                row.state === "downloading" || row.state === "verifying"
                  ? " oa-swarm-progress-fill--downloading"
                  : row.state === "paused"
                    ? " oa-swarm-progress-fill--paused"
                    : row.state === "error"
                      ? " oa-swarm-progress-fill--error"
                      : ""

              return h.article
                .key(`swarm-ro-row-${row.id}`)
                .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-secondary p-3")
                .attrs({ "data-testid": `swarm-readonly-row-${row.id}`, "data-state": row.state })
                .children(
                  h.div.class("flex items-start justify-between gap-2").children(
                    h.div.class("min-w-0 flex-1 flex flex-col gap-1").children(
                      h.div.class("flex flex-wrap items-center gap-1.5").children(
                        h.span
                          .class("font-mono text-xs font-medium text-primary break-all")
                          .attrs({ "data-testid": `swarm-readonly-name-${row.id}` })
                          .children(row.displayName),
                        Badge(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          pill: true,
                          children: formatStateLabel(row.state)
                        }),
                        Badge(h, {
                          color: "secondary",
                          variant: "soft",
                          size: "sm",
                          pill: true,
                          attrs: { "data-testid": `swarm-readonly-source-${row.id}` },
                          children: formatSourceMixBadge(row.sourceMix)
                        }),
                        monoPill(h, row.edition.toUpperCase())
                      ),
                      h.div.class("flex flex-wrap items-center gap-3 font-mono text-[11px] text-secondary").children(
                        h.span(`${formatLocalBytes(row.verifiedBytes)} / ${formatLocalBytes(row.totalBytes)} (${pct}%)`),
                        h.span(`↓ ${formatLocalSpeed(row.downloadBytesPerSec)} · ↑ ${formatLocalSpeed(row.uploadBytesPerSec)}`),
                        h.span(`Peers ${row.connectedPeers} (${row.seeders} seed)`),
                        h.span(`Ratio ${formatShareRatio(row.uploadedBytes, row.totalBytes)}`)
                      )
                    ),
                    Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: "secondary",
                      attrs: {
                        "aria-expanded": expanded ? "true" : "false",
                        "aria-label": expanded ? "Hide details" : "Show details",
                        "data-testid": `swarm-readonly-expand-${row.id}`
                      },
                      onClick: onToggleRow(row.id),
                      children: [
                        h.span(expanded ? "Less" : "Details"),
                        Icon(h, { name: expanded ? "chevron-up" : "chevron-down", size: 12 })
                      ]
                    })
                  ),
                  h.div
                    .class("oa-swarm-progress-track")
                    .attrs({
                      role: "progressbar",
                      "aria-label": `${row.displayName} progress`,
                      "aria-valuemin": "0",
                      "aria-valuemax": "100",
                      "aria-valuenow": String(pct)
                    })
                    .children(h.div.class(`oa-swarm-progress-fill${fillVariant}`).style({ width: `${pct}%` })),
                  expanded
                    ? h.div
                        .class(
                          "flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-2 text-[11px] font-mono text-secondary"
                        )
                        .attrs({ "data-testid": `swarm-readonly-details-${row.id}` })
                        .children(
                          h.div.class("flex flex-wrap items-center gap-3").children(
                            h.span(merkleOk ? "Merkle: Verified (BEP 52)" : "Merkle: Verifying pieces"),
                            row.pieceCount !== undefined && row.pieceCount > 0
                              ? h.span(`Pieces: ${row.pieceCount}`)
                              : null,
                            h.span(`Uploaded: ${formatLocalBytes(row.uploadedBytes)}`),
                            copyHash
                              ? h.span
                                  .class("text-tertiary truncate max-w-[200px]")
                                  .children(`${row.btmh ? "btmh" : "btih"}: ${copyHash.slice(0, 16)}…`)
                              : null
                          ),
                          copyHash
                            ? CopyButton(h, {
                                key: `copy-ro-hash-${row.id}`,
                                props: {
                                  copyValue: copyHash,
                                  label: row.btmh ? "Copy BTMH" : "Copy BTIH",
                                  copiedLabel: "Copied",
                                  size: "xs",
                                  variant: "outline",
                                  color: "secondary",
                                  testId: `swarm-readonly-copy-${row.id}`
                                }
                              })
                            : null
                        )
                    : null
                )
            })
          )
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
        h.div.class("flex flex-col gap-1 pb-1").children(
          h.h2.class("text-lg font-semibold text-primary").children("Swarm Monitor"),
          h.p
            .class("text-xs text-secondary")
            .children(
              "Live read-only BEP 52 model distribution status reported by your connected desktop workstations."
            )
        ),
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
