// Firm reason: 6 (Approved packages/ui @effect/ui component — Agent Q split inference/execution Brain & Tools pills, provenance strip & inline failover #14393 Wave S4).
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"

export const SplitRoutingHostOptionSchema = Schema.Struct({
  hostId: Schema.String,
  hostLabel: Schema.String,
  hostname: Schema.optional(Schema.String),
  os: Schema.optional(Schema.String),
  baseUrl: Schema.String,
  tailnetIpv4: Schema.optional(Schema.String),
  directP2p: Schema.optional(Schema.Boolean),
  rttMs: Schema.optional(Schema.Number),
  online: Schema.Boolean,
  state: Schema.String,
  backend: Schema.Literals(["cuda", "metal", "none"]),
  gpuName: Schema.optional(Schema.String),
  contextTokens: Schema.optional(Schema.Number),
  mtpReady: Schema.optional(Schema.Boolean),
  visionReady: Schema.optional(Schema.Boolean),
  measuredTokPerSec: Schema.optional(Schema.Number),
  queueDepth: Schema.optional(Schema.Number)
})
export type SplitRoutingHostOption = typeof SplitRoutingHostOptionSchema.Type

export const formatSplitHostReadiness = (
  host: Pick<SplitRoutingHostOption, "online" | "state" | "queueDepth">
): {
  readonly label: string
  readonly color: "success" | "warning" | "danger" | "secondary"
} => {
  if (!host.online || host.state === "stopped") {
    return { label: "Offline", color: "secondary" }
  }
  if (host.state === "error") {
    return { label: "Needs infer grant", color: "danger" }
  }
  if (host.state === "idle_unloaded") {
    return { label: "Idle — wakes on send", color: "secondary" }
  }
  if (host.state === "busy") {
    const q = host.queueDepth ?? 0
    return { label: q > 0 ? `Busy (${q} queued)` : "Busy", color: "warning" }
  }
  if (host.state === "starting") {
    return { label: "Starting…", color: "warning" }
  }
  return { label: "Ready", color: "success" }
}

export const formatSplitProvenanceStrip = (input: {
  readonly inferenceTarget: string
  readonly inferenceHost?: SplitRoutingHostOption | null | undefined
  readonly executionTarget: string
  readonly executionCwd?: string | undefined
}): string => {
  const isLocalInf = !input.inferenceTarget || input.inferenceTarget === "local"
  const infLabel = isLocalInf
    ? "This Computer"
    : (input.inferenceHost?.hostLabel ?? input.inferenceTarget)
  const infDetails: Array<string> = []
  if (!isLocalInf) {
    infDetails.push(input.inferenceHost?.directP2p === false ? "Tailscale DERP" : "Tailscale")
  }
  if (input.inferenceHost?.backend && input.inferenceHost.backend !== "none") {
    infDetails.push(input.inferenceHost.backend.toUpperCase())
  }
  if (
    input.inferenceHost?.measuredTokPerSec !== undefined &&
    input.inferenceHost.measuredTokPerSec > 0
  ) {
    infDetails.push(`${Math.round(input.inferenceHost.measuredTokPerSec)} tok/s`)
  }
  if (input.inferenceHost?.rttMs !== undefined) {
    infDetails.push(`${input.inferenceHost.rttMs.toFixed(1)} ms RTT`)
  }
  const infDetailStr = infDetails.length > 0 ? ` (${infDetails.join(" · ")})` : ""
  const execLabel =
    !input.executionTarget || input.executionTarget === "local"
      ? "This Computer"
      : input.executionTarget
  const cwdPart = input.executionCwd ? ` (${input.executionCwd})` : ""
  return `Inference: ${infLabel}${infDetailStr} → Tools: ${execLabel}${cwdPart} · $0.00`
}

export const formatRemoteToolHostBadge = (hostLabel: string, summary: string): string => {
  const cleanHost = hostLabel.trim()
  if (!cleanHost || cleanHost === "local" || cleanHost === "This Computer") return summary
  return `[${cleanHost}] ${summary}`
}

export interface SplitRoutingPillsRenderProps<Msg> {
  readonly visible: boolean
  readonly inferenceTarget: string
  readonly executionTarget: string
  readonly executionCwd?: string | undefined
  readonly hosts: ReadonlyArray<SplitRoutingHostOption>
  readonly openMenu: "none" | "brain" | "tools"
  readonly qualifyingHostId?: string | null | undefined
  readonly onToggleBrain: Msg
  readonly onToggleTools: Msg
  readonly onRefreshHosts: Msg
  readonly onSelectInference: (target: string) => Msg
  readonly onSelectExecution: (target: string) => Msg
  readonly onQualifyHost: (hostId: string) => Msg
}

export function renderSplitRoutingPillsBar<Msg>(
  h: Html.H<Msg>,
  props: SplitRoutingPillsRenderProps<Msg>
) {
  if (!props.visible) return null

  const activeInfHost =
    props.hosts.find(
      (x) =>
        x.hostId === props.inferenceTarget ||
        x.hostLabel === props.inferenceTarget ||
        x.baseUrl === props.inferenceTarget
    ) ?? null
  const brainLabel =
    !props.inferenceTarget || props.inferenceTarget === "local"
      ? "This Computer"
      : (activeInfHost?.hostLabel ?? props.inferenceTarget)
  const toolsLabel =
    !props.executionTarget || props.executionTarget === "local"
      ? "This Computer"
      : props.executionTarget
  const isSplit =
    (props.inferenceTarget && props.inferenceTarget !== "local") ||
    (props.executionTarget && props.executionTarget !== "local")

  return h.div
    .attrs({ "data-testid": "split-routing-bar" })
    .class("mb-1.5 flex flex-col gap-1.5")
    .children(
      h.div
        .class("flex flex-wrap items-center gap-1.5 text-[11px]")
        .children(
          Button(h, {
            color: props.inferenceTarget !== "local" ? "primary" : "secondary",
            variant: "outline",
            size: "xs",
            attrs: {
              "data-testid": "split-brain-pill",
              "aria-expanded": props.openMenu === "brain" ? "true" : "false"
            },
            onClick: props.onToggleBrain,
            children: [
              Icon(h, { name: "zap", size: 11 }),
              h.span(`Brain: ${brainLabel}`),
              activeInfHost?.backend && activeInfHost.backend !== "none"
                ? Badge(h, {
                    color: "secondary",
                    variant: "soft",
                    size: "sm",
                    children: activeInfHost.backend.toUpperCase()
                  })
                : null,
              Badge(h, { color: "success", variant: "soft", size: "sm", children: "$0.00" })
            ]
          }),
          Button(h, {
            color: props.executionTarget !== "local" ? "primary" : "secondary",
            variant: "outline",
            size: "xs",
            attrs: {
              "data-testid": "split-tools-pill",
              "aria-expanded": props.openMenu === "tools" ? "true" : "false"
            },
            onClick: props.onToggleTools,
            children: [
              Icon(h, { name: "terminal", size: 11 }),
              h.span(`Tools: ${toolsLabel}`)
            ]
          }),
          isSplit
            ? h.span
                .attrs({ "data-testid": "split-provenance-strip" })
                .class("truncate font-mono text-[10px] text-tertiary")
                .children(
                  formatSplitProvenanceStrip({
                    inferenceTarget: props.inferenceTarget,
                    inferenceHost: activeInfHost,
                    executionTarget: props.executionTarget,
                    executionCwd: props.executionCwd
                  })
                )
            : null
        ),

      props.openMenu !== "none"
        ? h.div
            .attrs({ "data-testid": `split-menu-${props.openMenu}` })
            .class(
              "rounded-lg border border-default bg-surface p-2 shadow-lg flex flex-col gap-1.5 text-xs"
            )
            .children(
              h.div
                .class("flex items-center justify-between px-1")
                .children(
                  h.span
                    .class("font-medium text-secondary")
                    .children(
                      props.openMenu === "brain"
                        ? "Agent Q Inference Host (Brain · $0.00)"
                        : "Tool Execution Computer (Tools)"
                    ),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    attrs: { "data-testid": "split-refresh-hosts-btn" },
                    onClick: props.onRefreshHosts,
                    children: [Icon(h, { name: "refresh", size: 11 }), h.span("Refresh")]
                  })
                ),

              // Local host row
              h.div
                .class(
                  "flex items-center justify-between rounded-md border border-subtle px-2 py-1.5 hover:bg-surface-hover"
                )
                .children(
                  h.div
                    .class("flex flex-col")
                    .children(
                      h.span.class("font-medium text-primary").children("This Computer"),
                      h.span
                        .class("text-[11px] text-tertiary")
                        .children(
                          props.openMenu === "brain"
                            ? "Local loopback Psionic Qwen4 · $0.00"
                            : `Local workspace (${props.executionCwd || "current repo"})`
                        )
                    ),
                  Button(h, {
                    color:
                      (props.openMenu === "brain"
                        ? props.inferenceTarget === "local"
                        : props.executionTarget === "local")
                        ? "primary"
                        : "secondary",
                    variant: "soft",
                    size: "xs",
                    attrs: { "data-testid": `split-host-option-local` },
                    onClick:
                      props.openMenu === "brain"
                        ? props.onSelectInference("local")
                        : props.onSelectExecution("local"),
                    children:
                      (props.openMenu === "brain"
                        ? props.inferenceTarget === "local"
                        : props.executionTarget === "local")
                        ? "Selected"
                        : "Use Local"
                  })
                ),

              // Connected Tailscale host cards
              ...props.hosts.map((host) => {
                const readiness = formatSplitHostReadiness(host)
                const isSelected =
                  props.openMenu === "brain"
                    ? props.inferenceTarget === host.hostId ||
                      props.inferenceTarget === host.hostLabel ||
                      props.inferenceTarget === host.baseUrl
                    : props.executionTarget === host.hostId ||
                      props.executionTarget === host.hostLabel
                const isQualifying = props.qualifyingHostId === host.hostId
                const metaParts: Array<string> = []
                if (host.gpuName) metaParts.push(host.gpuName)
                if (host.backend !== "none") metaParts.push(host.backend.toUpperCase())
                if (host.contextTokens) metaParts.push(`${Math.round(host.contextTokens / 1024)}K ctx`)
                if (host.measuredTokPerSec) metaParts.push(`${host.measuredTokPerSec.toFixed(1)} tok/s`)
                if (host.rttMs !== undefined) {
                  metaParts.push(
                    `${host.rttMs.toFixed(1)} ms ${host.directP2p === false ? "DERP" : "Direct"}`
                  )
                }
                return h.div
                  .key(`split-host-${host.hostId}`)
                  .attrs({ "data-testid": `split-host-card-${host.hostLabel}` })
                  .class(
                    "flex items-center justify-between gap-2 rounded-md border border-subtle px-2 py-1.5"
                  )
                  .children(
                    h.div
                      .class("flex min-w-0 flex-col gap-0.5")
                      .children(
                        h.div
                          .class("flex flex-wrap items-center gap-1.5")
                          .children(
                            h.span.class("font-medium text-primary").children(host.hostLabel),
                            Badge(h, {
                              color: readiness.color,
                              variant: "soft",
                              size: "sm",
                              children: readiness.label
                            }),
                            Badge(h, { color: "success", variant: "soft", size: "sm", children: "$0.00" })
                          ),
                        h.span
                          .class("truncate font-mono text-[10px] text-tertiary")
                          .children(metaParts.join(" · ") || host.baseUrl)
                      ),
                    h.div
                      .class("flex shrink-0 items-center gap-1")
                      .children(
                        props.openMenu === "brain"
                          ? Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              disabled: isQualifying,
                              attrs: { "data-testid": `split-qualify-btn-${host.hostLabel}` },
                              onClick: props.onQualifyHost(host.hostId),
                              children: isQualifying ? "Testing…" : "Test & Qualify"
                            })
                          : null,
                        Button(h, {
                          color: isSelected ? "primary" : "secondary",
                          variant: "soft",
                          size: "xs",
                          attrs: { "data-testid": `split-host-option-${host.hostLabel}` },
                          onClick:
                            props.openMenu === "brain"
                              ? props.onSelectInference(host.hostLabel)
                              : props.onSelectExecution(host.hostLabel),
                          children: isSelected ? "Selected" : "Select"
                        })
                      )
                  )
              })
            )
        : null
    )
}

export function renderStreamInterruptedFailoverBanner<Msg>(
  h: Html.H<Msg>,
  props: {
    readonly hostLabel: string
    readonly detail?: string | undefined
    readonly onRetryRemote: Msg
    readonly onSwitchToLocal: Msg
  }
) {
  return h.div
    .attrs({ "data-testid": "split-failover-banner" })
    .class(
      "mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning bg-surface px-3 py-2 text-xs"
    )
    .children(
      h.div
        .class("flex flex-col")
        .children(
          h.span
            .class("font-medium text-primary")
            .children(`Inference stream interrupted on ${props.hostLabel}`),
          h.span
            .class("text-[11px] text-secondary")
            .children(
              props.detail ??
                "Your local repository is untouched. Retry on the remote GPU or switch inference to This Computer ($0.00)."
            )
        ),
      h.div
        .class("flex items-center gap-1.5")
        .children(
          Button(h, {
            color: "primary",
            variant: "soft",
            size: "xs",
            attrs: { "data-testid": "split-failover-retry-btn" },
            onClick: props.onRetryRemote,
            children: `Retry on ${props.hostLabel}`
          }),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: { "data-testid": "split-failover-local-btn" },
            onClick: props.onSwitchToLocal,
            children: "Switch to This Computer"
          })
        )
    )
}
