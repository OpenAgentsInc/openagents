import { Html } from "effect/ui/html"
import { parseDesktopHostTelemetry } from "@openagentsinc/shared/desktop-host.ts"
import { Row, RowList, type UiSlot } from "@openagentsinc/ui"
import { Button, Dialog } from "@openagentsinc/ui/primitives"
import type { AppDesktopHostItem, AppEnvironmentsState } from "../environmentsState.ts"

export interface MobileHostManageHandlers<Msg> {
  readonly onClose: () => Msg
  readonly onSelectCwd: (hostId: string, cwd: string) => Msg
  readonly onRenewGrant: (hostId: string) => Msg
  readonly onControl: (hostId: string, action: "drain" | "resume" | "logs") => Msg
}

export const formatHostTransportLabel = (host: AppDesktopHostItem): string | null => {
  const path = host.transportPath?.trim()
  const kex =
    host.kexMode === "hybrid_x25519_mlkem768_v2"
      ? "ML-KEM-768"
      : host.kexMode === "x25519_v1"
        ? "X25519"
        : null
  if (path === "direct_udp") {
    const rtt = host.directUdpRttMs !== undefined ? ` (${Math.round(host.directUdpRttMs)} ms)` : ""
    return kex ? `Direct UDP${rtt} · ${kex}` : `Direct UDP${rtt}`
  }
  if (path === "relay") {
    return kex ? `Relay · ${kex}` : "Relay"
  }
  if (path === "lan" || path === "tailscale") {
    return kex ? `${path === "tailscale" ? "Tailscale" : "LAN"} · ${kex}` : path === "tailscale" ? "Tailscale" : "LAN"
  }
  return kex
}

export const formatGrantExpiryLabel = (expiresAtMs: number | undefined, nowMs = Date.now()): string | null => {
  if (!expiresAtMs || expiresAtMs <= 0) return null
  const remMs = expiresAtMs - nowMs
  if (remMs <= 0) return "Expired"
  const hours = Math.round(remMs / 3_600_000)
  if (hours < 24) return `${Math.max(1, hours)}h left`
  return `${Math.round(hours / 24)}d left`
}

/**
 * Darklit Manage sheet for a connected desktop machine (#14352 folder picker + #14355 grants/controls/audit).
 */
export const renderMobileHostManageSheet = <Msg>(
  h: Html.H<Msg>,
  state: AppEnvironmentsState,
  handlers: MobileHostManageHandlers<Msg>
): UiSlot<Msg> => {
  const host = state.manageHostId
    ? (state.hosts.find((item) => item.id === state.manageHostId) ?? null)
    : null
  if (!host) {
    return Dialog(h, {
      key: "app-host-manage-sheet",
      open: false,
      onClose: handlers.onClose(),
      title: "Manage machine",
      size: "md",
      testId: "app-host-manage-sheet",
      children: null
    })
  }

  const telemetry = parseDesktopHostTelemetry(host.capabilities)
  const gpuText = telemetry.gpu
    ? telemetry.gpu.vramGb !== undefined
      ? `${telemetry.gpu.name} (${Math.round(telemetry.gpu.vramGb)} GB)`
      : telemetry.gpu.name
    : null
  const transportText = formatHostTransportLabel(host)
  const grantExpiryText = formatGrantExpiryLabel(host.nearestGrantExpiresAtMs)
  const isDraining = host.drainState === "draining" || host.drainState === "drained"
  const activeCwd =
    state.activeDesktopHostId === host.id && state.activeDesktopCwd
      ? state.activeDesktopCwd
      : (host.workspaceRoots[0] ?? null)

  return Dialog(h, {
    key: "app-host-manage-sheet",
    open: true,
    onClose: handlers.onClose(),
    title: host.label,
    description: host.online ? (isDraining ? "Draining" : "Online") : "Offline",
    size: "md",
    testId: "app-host-manage-sheet",
    children: h.div.class("flex flex-col gap-4").children(
      gpuText || transportText || grantExpiryText
        ? RowList(h, {
            label: "Machine details",
            children: [
              ...(gpuText
                ? [Row(h, { key: "detail-gpu", pair: { primary: "GPU", muted: gpuText } })]
                : []),
              ...(transportText
                ? [Row(h, { key: "detail-transport", pair: { primary: "Transport", muted: transportText } })]
                : []),
              ...(grantExpiryText
                ? [Row(h, { key: "detail-grant", pair: { primary: "Grant", muted: grantExpiryText } })]
                : [])
            ]
          })
        : null,
      host.workspaceRoots.length > 0
        ? h.div.class("flex flex-col gap-1.5").children(
            h.span.class("text-xs text-secondary").children("Folders"),
            RowList(h, {
              label: "Workspace folders",
              testId: "app-host-folder-list",
              children: host.workspaceRoots.map((root) => {
                const selected = activeCwd === root
                const name = root.split("/").filter(Boolean).pop() || root
                return Row(h, {
                  key: `cwd-${root}`,
                  pair: { primary: name, muted: root },
                  ring: {
                    state: selected ? "semantic" : "idle",
                    ...(selected ? { tone: "ok" as const } : {}),
                    decorative: true
                  },
                  selected,
                  testId: `app-host-cwd-${name}`,
                  onSelect: handlers.onSelectCwd(host.id, root)
                })
              })
            })
          )
        : null,
      h.div.class("flex flex-wrap items-center gap-2").children(
        Button(h, {
          size: "sm",
          variant: "outline",
          color: "primary",
          disabled: state.manageBusy,
          attrs: { "data-testid": "app-host-renew-grant-btn" },
          onClick: handlers.onRenewGrant(host.id),
          children: "Renew grant"
        }),
        Button(h, {
          size: "sm",
          variant: "outline",
          color: "secondary",
          disabled: state.manageBusy,
          attrs: { "data-testid": "app-host-drain-toggle-btn" },
          onClick: handlers.onControl(host.id, isDraining ? "resume" : "drain"),
          children: isDraining ? "Resume" : "Drain"
        }),
        Button(h, {
          size: "sm",
          variant: "ghost",
          color: "secondary",
          disabled: state.manageBusy,
          attrs: { "data-testid": "app-host-logs-btn" },
          onClick: handlers.onControl(host.id, "logs"),
          children: "Logs"
        })
      ),
      state.manageAudit.length > 0
        ? h.div.class("flex flex-col gap-1.5").children(
            h.span.class("text-xs text-secondary").children("Recent actions"),
            RowList(h, {
              label: "Control audit",
              testId: "app-host-audit-list",
              children: state.manageAudit.map((entry) =>
                Row(h, {
                  key: `audit-${entry.id}`,
                  pair: {
                    primary: entry.action,
                    muted: entry.summary ? `${entry.status} · ${entry.summary}` : entry.status
                  },
                  ring: {
                    state: "semantic",
                    tone: entry.status === "failed" || entry.status === "error" ? "alert" : "ok",
                    decorative: true
                  }
                })
              )
            })
          )
        : null
    )
  })
}
