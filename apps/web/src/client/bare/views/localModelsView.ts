import { Html } from "effect/ui/html"
import { Alert } from "@openagentsinc/ui/primitives"
import { Badge } from "@openagentsinc/ui/primitives"
import { Button } from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import { Input } from "@openagentsinc/ui/primitives"
import { LoadingIndicator } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import { Switch } from "@openagentsinc/ui/primitives"
import { type BareLocalModelSnapshot, type BareModel } from "../schemas.ts"
import {
  formatContextK,
  formatLocalBytes,
  formatLocalEta,
  formatLocalHardwareSummary,
  formatLocalSpeed,
  formatServerEngineLabel
} from "../helpers.ts"
import { BareMsg } from "../msg.ts"

export const renderLocalModelsSettingsCard = (
  h: Html.H<BareMsg>,
  model: BareModel,
  lm: BareLocalModelSnapshot
) => {
  const hw = lm.hardware
  const activeVariant =
    lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null
  const dlMatchesActive = activeVariant !== null && lm.download.variantId === activeVariant.id
  const isDownloading =
    activeVariant?.state === "downloading" ||
    (dlMatchesActive && lm.download.phase === "downloading")
  const isVerifying =
    activeVariant?.state === "verifying" ||
    (dlMatchesActive && lm.download.phase === "verifying")
  const isPaused =
    !isDownloading &&
    !isVerifying &&
    (activeVariant?.state === "paused" || (dlMatchesActive && lm.download.phase === "paused"))
  const showProgress = isDownloading || isVerifying || isPaused
  const variantDownloadedBytes = dlMatchesActive
    ? lm.download.downloadedBytes
    : activeVariant?.downloadedBytes ?? 0
  const variantTotalBytes = dlMatchesActive
    ? lm.download.totalBytes
    : activeVariant?.expectedBytes ?? 0
  const progressPct = dlMatchesActive
    ? isVerifying
      ? lm.download.verifyPct
      : lm.download.pct
    : variantTotalBytes > 0
      ? Math.min(100, Math.round((variantDownloadedBytes / variantTotalBytes) * 100))
      : 0
  const etaText = dlMatchesActive ? formatLocalEta(lm.download.etaSeconds) : ""
  const progressLabel = isVerifying
    ? `Verifying SHA-256… ${progressPct}%`
    : isPaused
      ? `Paused · ${formatLocalBytes(variantDownloadedBytes)} / ${formatLocalBytes(variantTotalBytes)} (${progressPct}%)`
      : `${formatLocalBytes(variantDownloadedBytes)} / ${formatLocalBytes(variantTotalBytes)} · ${formatLocalSpeed(lm.download.bytesPerSec)}${etaText ? ` · ETA ${etaText}` : ""}`

  const variantItems = lm.variants.map((v) => {
    const sizeText = v.expectedBytes > 0 ? formatLocalBytes(v.expectedBytes) : "Local file"
    const floorText = `${v.minRamGB} GB Mac / ${v.minVramGB} GB CUDA`
    const readySuffix = v.installed ? " · Ready" : ""
    return {
      value: v.id,
      label: `${v.name} · ${sizeText} · ${floorText}${readySuffix}`
    }
  })

  const variantBadge: {
    readonly label: string
    readonly color: "secondary" | "success" | "warning" | "danger" | "info"
  } =
    activeVariant === null
      ? { label: "Unavailable", color: "secondary" }
      : activeVariant.state === "ready" || activeVariant.installed
        ? { label: "Ready", color: "success" }
        : activeVariant.state === "downloading"
          ? { label: "Downloading", color: "info" }
          : activeVariant.state === "verifying"
            ? { label: "Verifying", color: "info" }
            : activeVariant.state === "paused"
              ? { label: "Paused", color: "warning" }
              : activeVariant.state === "error"
                ? { label: "Error", color: "danger" }
                : { label: "Not downloaded", color: "secondary" }

  const engineLabel = formatServerEngineLabel(lm.server.engine, hw.backend)
  const ctxLabel = formatContextK(lm.server.ctx ?? lm.effectiveContextTokens)
  const portSuffix = lm.server.port !== null ? ` · :${lm.server.port}` : ""
  const serverBadge: {
    readonly label: string
    readonly color: "secondary" | "success" | "danger" | "info"
  } =
    lm.server.state === "ready"
      ? {
          label: `Running · ${engineLabel}${ctxLabel ? ` · ${ctxLabel}` : ""}${portSuffix}`,
          color: "success"
        }
      : lm.server.state === "starting"
        ? { label: "Loading model…", color: "info" }
        : lm.server.state === "failed"
          ? { label: "Error", color: "danger" }
          : { label: "Idle", color: "secondary" }

  const activeError = model.localModelError ?? activeVariant?.error ?? lm.dspark.error ?? null
  const dsparkState = lm.dspark.state ?? (lm.dspark.installed ? "ready" : "not_installed")
  const dsparkDownloading =
    dsparkState === "downloading" ||
    (lm.download.variantId === "dspark-mtp" && lm.download.phase === "downloading")
  const dsparkVerifying =
    dsparkState === "verifying" ||
    (lm.download.variantId === "dspark-mtp" && lm.download.phase === "verifying")
  const dsparkBusy = dsparkDownloading || dsparkVerifying
  const dsparkActive = lm.dspark.active === true || lm.server.dsparkActive === true
  const dsparkSizeLabel = formatLocalBytes(lm.dspark.expectedBytes ?? 635_801_416)
  const dsparkDlActive = lm.download.variantId === "dspark-mtp"
  const dsparkDownloadedBytes = dsparkDlActive
    ? lm.download.downloadedBytes
    : (lm.dspark.downloadedBytes ?? 0)
  const dsparkTotalBytes = dsparkDlActive
    ? lm.download.totalBytes
    : (lm.dspark.expectedBytes ?? 635_801_416)
  const dsparkProgressPct = dsparkVerifying
    ? Math.max(
        0,
        Math.min(
          100,
          Math.round(dsparkDlActive ? lm.download.verifyPct : (lm.dspark.verifyPct ?? 0))
        )
      )
    : dsparkDlActive
      ? Math.max(0, Math.min(100, Math.round(lm.download.pct)))
      : dsparkTotalBytes > 0
        ? Math.min(100, Math.round((dsparkDownloadedBytes / dsparkTotalBytes) * 100))
        : 0
  const dsparkEtaText = dsparkDlActive ? formatLocalEta(lm.download.etaSeconds) : ""
  const dsparkProgressLabel = dsparkVerifying
    ? `Verifying DSpark SHA-256… ${dsparkProgressPct}%`
    : `${formatLocalBytes(dsparkDownloadedBytes)} / ${formatLocalBytes(dsparkTotalBytes)}${dsparkDlActive && lm.download.bytesPerSec > 0 ? ` · ${formatLocalSpeed(lm.download.bytesPerSec)}` : ""}${dsparkEtaText ? ` · ETA ${dsparkEtaText}` : ""}`
  const dsparkBadge: {
    readonly label: string
    readonly color: "secondary" | "success" | "warning" | "danger" | "info"
  } = dsparkDownloading
    ? { label: "Downloading", color: "info" }
    : dsparkVerifying
      ? { label: "Verifying", color: "info" }
      : dsparkActive
        ? { label: "Active", color: "success" }
        : lm.dspark.installed
          ? lm.dspark.enabled
            ? { label: "Installed", color: "success" }
            : { label: "Installed (Off)", color: "secondary" }
          : { label: "Not installed", color: "secondary" }
  const telemetry = lm.telemetry ?? null
  const telemetryLine =
    telemetry !== null
      ? `Last turn: ${telemetry.decodeTokPerSec.toFixed(1)} tok/s · ${Math.round(telemetry.cacheHitRate * 100)}% prefix cache hit · $0.00${telemetry.dsparkActive ? " · DSpark" : ""}`
      : null
  const downloadDisabled =
    !hw.supported ||
    !activeVariant ||
    !activeVariant.supportedOnHardware ||
    activeVariant.isCustom ||
    dsparkBusy ||
    model.localModelActionBusy
  const serverStartDisabled =
    !hw.supported ||
    !activeVariant ||
    !activeVariant.installed ||
    !activeVariant.supportedOnHardware ||
    model.localModelActionBusy

  const ctxItems = [
    { value: "0", label: `Auto (${Math.round(hw.recommendedCtx / 1024)}K)` },
    { value: "8192", label: "8K" },
    { value: "16384", label: "16K" },
    { value: "32768", label: "32K" }
  ]
  const effortItems = [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" }
  ]

  const freeDiskHint =
    hw.freeDiskBytes > 0 ? ` · ${formatLocalBytes(hw.freeDiskBytes)} free` : ""

  return h.section
    .key("bare-settings-local-models")
    .class("oa-bare-local-card")
    .attrs({
      "data-testid": "bare-settings-local-models",
      "data-highlighted": model.localModelHighlight ? "true" : "false"
    })
    .children(
      // Header
      h.div.class("oa-bare-local-header").children(
        h.div.class("flex flex-col gap-0.5 min-w-0").children(
          h.div.class("flex items-center gap-2").children(
            h.h3.class("text-sm font-semibold text-primary").children("Local Models (Psionic)"),
            Badge(h, {
              color: "secondary",
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "bare-local-model-cost-badge" },
              children: "$0.00 (Local)"
            })
          ),
          h.p
            .class("text-xs text-secondary")
            .children("Run Inkling 2 Mini locally on your GPU with zero cloud inference cost.")
        )
      ),

      // Hardware row
      !hw.probed
        ? h.div
            .class("oa-bare-local-hw-row")
            .attrs({ "data-testid": "bare-local-model-hardware" })
            .children(
              LoadingIndicator(h, { size: 12, label: "Probing hardware" }),
              h.span.class("text-xs text-secondary").children("Checking local GPU and memory…")
            )
        : hw.supported
          ? h.div
              .class("oa-bare-local-hw-row")
              .attrs({ "data-testid": "bare-local-model-hardware" })
              .children(
                h.div.class("flex items-center gap-2 min-w-0").children(
                  Icon(h, { name: "laptop", size: 14 }),
                  h.span
                    .class("text-xs text-primary truncate")
                    .children(`${formatLocalHardwareSummary(hw)}${freeDiskHint}`)
                ),
                Badge(h, {
                  color: "success",
                  variant: "soft",
                  size: "sm",
                  pill: true,
                  children: "Supported"
                })
              )
          : Alert(h, {
              color: "warning",
              variant: "soft",
              title: "Local inference unavailable on this device",
              description:
                "Requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM. OpenAgents Cloud remains available.",
              attrs: { "data-testid": "bare-local-model-unsupported" }
            }),

      // Highlight callout when user picks local model before weights are downloaded
      model.localModelHighlight && activeVariant && !activeVariant.installed && hw.supported
        ? Alert(h, {
            color: "info",
            variant: "soft",
            title: "Download required for local inference",
            description: `Download ${activeVariant.name} (${formatLocalBytes(activeVariant.expectedBytes)}) below to run Inkling 2 Mini locally at $0.00.`,
            attrs: { "data-testid": "bare-local-model-download-callout" }
          })
        : null,

      // Variant selector + primary action buttons
      h.div
        .class("oa-bare-local-section")
        .attrs({ "data-testid": "bare-local-model-variant-row" })
        .children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.span.class("text-xs font-medium text-secondary").children("Model Variant"),
            Badge(h, {
              color: variantBadge.color,
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "bare-local-model-variant-badge" },
              children: variantBadge.label
            })
          ),
          h.div.class("oa-bare-local-controls").children(
            h.div.class("min-w-0 flex-1").children(
              Select(h, {
                key: "bare-local-model-variant-select",
                props: {
                  value: lm.activeVariantId,
                  items: variantItems,
                  size: "sm",
                  variant: "outline",
                  block: true,
                  disabled: isDownloading || isVerifying,
                  ariaLabel: "Local model variant",
                  testId: "bare-local-model-variant-select"
                },
                onEmit: {
                  Picked: ({ value }) => BareMsg.LocalModelSelectedVariant({ variantId: value })
                }
              })
            ),
            h.div.class("flex items-center gap-1.5 shrink-0").children(
              isDownloading
                ? [
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      attrs: { "data-testid": "bare-local-model-pause-btn" },
                      onClick: BareMsg.LocalModelClickedPause(),
                      children: "Pause"
                    }),
                    Button(h, {
                      color: "danger",
                      variant: "ghost",
                      size: "xs",
                      attrs: { "data-testid": "bare-local-model-cancel-btn" },
                      onClick: BareMsg.LocalModelClickedCancel(),
                      children: "Cancel"
                    })
                  ]
                : isVerifying
                  ? [
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        disabled: true,
                        attrs: { "data-testid": "bare-local-model-verifying-btn" },
                        children: [
                          LoadingIndicator(h, { size: 12, label: "Verifying" }),
                          h.span("Verifying…")
                        ]
                      })
                    ]
                  : isPaused
                    ? [
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "xs",
                          disabled: dsparkBusy || model.localModelActionBusy,
                          attrs: { "data-testid": "bare-local-model-resume-btn" },
                          onClick: BareMsg.LocalModelClickedResume({
                            variantId: activeVariant?.id
                          }),
                          children: "Resume"
                        }),
                        Button(h, {
                          color: "danger",
                          variant: "ghost",
                          size: "xs",
                          disabled: dsparkBusy || model.localModelActionBusy,
                          attrs: { "data-testid": "bare-local-model-cancel-btn" },
                          onClick: BareMsg.LocalModelClickedCancel(),
                          children: "Cancel"
                        })
                      ]
                    : activeVariant?.installed
                      ? [
                          Button(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "xs",
                            disabled: model.localModelActionBusy,
                            attrs: { "data-testid": "bare-local-model-verify-btn" },
                            onClick: BareMsg.LocalModelClickedVerify({
                              variantId: activeVariant.id
                            }),
                            children: "Verify SHA-256"
                          }),
                          Button(h, {
                            color: "danger",
                            variant: "ghost",
                            size: "xs",
                            disabled: model.localModelActionBusy,
                            attrs: { "data-testid": "bare-local-model-delete-btn" },
                            onClick: BareMsg.LocalModelClickedDelete({
                              variantId: activeVariant.id
                            }),
                            children: "Delete"
                          })
                        ]
                      : activeVariant?.isCustom
                        ? [
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              disabled: !hw.supported || model.localModelActionBusy,
                              attrs: { "data-testid": "bare-local-model-import-primary-btn" },
                              onClick: BareMsg.LocalModelClickedImportGguf(),
                              children: "Import .gguf…"
                            })
                          ]
                        : [
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              disabled: downloadDisabled,
                              attrs: { "data-testid": "bare-local-model-download-btn" },
                              onClick: BareMsg.LocalModelClickedDownload({
                                variantId: activeVariant?.id
                              }),
                              children: [
                                Icon(h, { name: "download", size: 12 }),
                                h.span(
                                  activeVariant && activeVariant.expectedBytes > 0
                                    ? `Download (${formatLocalBytes(activeVariant.expectedBytes)})`
                                    : "Download"
                                )
                              ]
                            })
                          ]
            )
          ),

          activeVariant &&
          hw.supported &&
          !activeVariant.supportedOnHardware &&
          activeVariant.hardwareReason.length > 0
            ? h.p.class("text-xs text-tertiary").children(activeVariant.hardwareReason)
            : null,

          activeVariant && activeVariant.requiresHFToken && !lm.hfTokenConfigured && !activeVariant.installed
            ? Alert(h, {
                color: "info",
                variant: "soft",
                title: "Hugging Face token required",
                description:
                  "This gated variant requires a Hugging Face read token. Open Advanced below to save your token.",
                attrs: { "data-testid": "bare-local-model-hf-notice" }
              })
            : null,

          // Live download / verify progress bar
          showProgress
            ? h.div
                .class("oa-bare-local-progress")
                .attrs({ "data-testid": "bare-local-model-progress" })
                .children(
                  h.div
                    .class("oa-bare-local-progress-track")
                    .attrs({
                      role: "progressbar",
                      "aria-valuemin": "0",
                      "aria-valuemax": "100",
                      "aria-valuenow": String(progressPct),
                      "aria-label": isVerifying ? "Verification progress" : "Download progress"
                    })
                    .children(
                      h.div
                        .class("oa-bare-local-progress-fill")
                        .style({ width: `${progressPct}%` })
                    ),
                  h.div
                    .class("oa-bare-local-progress-meta")
                    .attrs({ "data-testid": "bare-local-model-progress-text" })
                    .children(progressLabel)
                )
            : null,

          activeError !== null
            ? Alert(h, {
                color: "danger",
                variant: "soft",
                title: "Local model notice",
                description: activeError,
                actions: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  onClick: BareMsg.LocalModelDismissedError(),
                  children: "Dismiss"
                }),
                attrs: { "data-testid": "bare-local-model-error" }
              })
            : null
        ),

      // Fast Decode (DSpark, +640 MB) 1-click companion control row
      h.div
        .class("oa-bare-local-dspark-row")
        .attrs({ "data-testid": "bare-local-model-dspark" })
        .children(
          h.div.class("flex flex-col gap-1 min-w-0 flex-1").children(
            h.div.class("flex items-center gap-2 flex-wrap").children(
              Icon(h, { name: "zap", size: 13 }),
              h.span
                .class("text-xs font-medium text-primary")
                .children("Fast Decode (DSpark, +640 MB)"),
              Badge(h, {
                color: dsparkBadge.color,
                variant: "soft",
                size: "sm",
                pill: true,
                attrs: { "data-testid": "bare-local-model-dspark-badge" },
                children: dsparkBadge.label
              })
            ),
            h.span.class("text-xs text-tertiary").children(
              dsparkActive
                ? `${lm.dspark.fileName} active for bit-exact speculative code decoding.`
                : lm.dspark.installed
                  ? lm.dspark.enabled
                    ? `${lm.dspark.fileName} (${dsparkSizeLabel}) verified alongside base weights.`
                    : `${lm.dspark.fileName} installed on disk (disabled via INK_DSPARK=0).`
                  : `Downloads ${lm.dspark.fileName} (${dsparkSizeLabel}) with SHA-256 verification for 1.5–2.6× faster decode.`
            ),
            dsparkBusy
              ? h.div
                  .class("oa-bare-local-progress")
                  .attrs({ "data-testid": "bare-local-model-dspark-progress" })
                  .children(
                    h.div
                      .class("oa-bare-local-progress-track")
                      .attrs({
                        role: "progressbar",
                        "aria-valuemin": "0",
                        "aria-valuemax": "100",
                        "aria-valuenow": String(dsparkProgressPct),
                        "aria-label": dsparkVerifying
                          ? "DSpark verification progress"
                          : "DSpark download progress"
                      })
                      .children(
                        h.div
                          .class("oa-bare-local-progress-fill")
                          .style({ width: `${dsparkProgressPct}%` })
                      ),
                    h.div
                      .class("oa-bare-local-progress-meta")
                      .attrs({ "data-testid": "bare-local-model-dspark-progress-text" })
                      .children(dsparkProgressLabel)
                  )
              : null
          ),
          h.div.class("flex items-center gap-2 shrink-0").children(
            dsparkBusy
              ? Button(h, {
                  color: "danger",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": "bare-local-model-dspark-cancel-btn" },
                  onClick: BareMsg.LocalModelClickedCancel(),
                  children: "Cancel"
                })
              : lm.dspark.installed
                ? Button(h, {
                    color: "danger",
                    variant: "ghost",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-dspark-remove-btn" },
                    onClick: BareMsg.LocalModelClickedRemoveDspark(),
                    children: "Remove DSpark"
                  })
                : Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: !hw.supported || isDownloading || isVerifying || model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-dspark-install-btn" },
                    onClick: BareMsg.LocalModelClickedInstallDspark(),
                    children: [Icon(h, { name: "download", size: 12 }), h.span("Install DSpark")]
                  }),
            Switch(h, {
              checked: lm.dspark.installed && lm.dspark.enabled,
              disabled: !hw.supported || model.localModelActionBusy || lm.server.state === "starting",
              ariaLabel: "Enable Fast Decode (DSpark)",
              testId: "bare-local-model-dspark-switch",
              onCheckedChange: (checked) => BareMsg.LocalModelToggledDspark({ enabled: checked })
            })
          )
        ),

      // Server status row
      h.div
        .class("oa-bare-local-server-row")
        .attrs({ "data-testid": "bare-local-model-server" })
        .children(
          h.div.class("flex flex-col gap-1 min-w-0").children(
            h.div.class("flex items-center gap-2 flex-wrap").children(
              h.span.class("text-xs font-medium text-primary").children("Inference Server"),
              Badge(h, {
                color: serverBadge.color,
                variant: "soft",
                size: "sm",
                pill: true,
                attrs: { "data-testid": "bare-local-model-server-badge" },
                children: serverBadge.label
              })
            ),
            telemetryLine !== null
              ? h.span
                  .class("oa-bare-local-telemetry")
                  .attrs({ "data-testid": "bare-local-model-telemetry" })
                  .children(telemetryLine)
              : null,
            lm.server.state === "failed" && lm.server.error
              ? h.span
                  .class("text-xs text-tertiary break-words")
                  .attrs({ "data-testid": "bare-local-model-server-error" })
                  .children(lm.server.error)
              : null
          ),
          h.div.class("flex items-center gap-1.5 shrink-0").children(
            lm.server.state === "ready" || lm.server.state === "starting"
              ? [
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-server-stop" },
                    onClick: BareMsg.LocalModelClickedServerStop(),
                    children: "Stop"
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-server-restart" },
                    onClick: BareMsg.LocalModelClickedServerRestart(),
                    children: "Restart"
                  })
                ]
              : lm.server.state === "failed"
                ? [
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      disabled: serverStartDisabled,
                      attrs: { "data-testid": "bare-local-model-server-retry" },
                      onClick: BareMsg.LocalModelClickedServerRestart(),
                      children: "Retry"
                    })
                  ]
                : [
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: serverStartDisabled,
                      attrs: { "data-testid": "bare-local-model-server-start" },
                      onClick: BareMsg.LocalModelClickedServerStart(),
                      children: "Start"
                    })
                  ],
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": "bare-local-model-open-log" },
              onClick: BareMsg.LocalModelClickedOpenLog(),
              children: "Open Log"
            })
          )
        ),

      // Collapsible Advanced drawer
      h.div.class("oa-bare-local-advanced-wrap").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          attrs: {
            "data-testid": "bare-local-model-advanced-toggle",
            "aria-expanded": model.localModelAdvancedOpen ? "true" : "false"
          },
          onClick: BareMsg.LocalModelToggledAdvanced(),
          children: [
            Icon(h, {
              name: model.localModelAdvancedOpen ? "chevron-up" : "chevron-down",
              size: 13
            }),
            h.span("Advanced")
          ]
        }),
        model.localModelAdvancedOpen
          ? h.div
              .class("oa-bare-local-advanced")
              .attrs({ "data-testid": "bare-local-model-advanced" })
              .children(
                // Context window
                h.div.class("oa-bare-local-adv-row").children(
                  h.div.class("flex flex-col gap-0.5 min-w-0").children(
                    h.span.class("text-xs font-medium text-primary").children("Context Window"),
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Tokens allocated to KV cache for local Inkling 2 Mini.")
                  ),
                  Select(h, {
                    key: "bare-local-model-ctx-select",
                    props: {
                      value: String(lm.contextTokens),
                      items: ctxItems,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Local context window",
                      testId: "bare-local-model-ctx-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => BareMsg.LocalModelSelectedContext({ value })
                    }
                  })
                ),

                // Reasoning effort
                h.div.class("oa-bare-local-adv-row").children(
                  h.div.class("flex flex-col gap-0.5 min-w-0").children(
                    h.span.class("text-xs font-medium text-primary").children("Reasoning Effort"),
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Controls thinking depth on local turns.")
                  ),
                  Select(h, {
                    key: "bare-local-model-effort-select",
                    props: {
                      value: lm.reasoningEffort,
                      items: effortItems,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Local reasoning effort",
                      testId: "bare-local-model-effort-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => BareMsg.LocalModelSelectedReasoningEffort({ value })
                    }
                  })
                ),

                // Prewarm on startup
                h.div.class("oa-bare-local-adv-row").children(
                  h.div.class("flex flex-col gap-0.5 min-w-0").children(
                    h.span.class("text-xs font-medium text-primary").children("Prewarm Server"),
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Warm Inkling 2 Mini in the background when local mode is selected.")
                  ),
                  Switch(h, {
                    checked: lm.prewarm,
                    ariaLabel: "Prewarm local model server",
                    testId: "bare-local-model-prewarm-switch",
                    onCheckedChange: (checked) =>
                      BareMsg.LocalModelToggledPrewarm({ enabled: checked })
                  })
                ),

                // Hugging Face token
                h.div.class("flex flex-col gap-1.5").children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.span
                      .class("text-xs font-medium text-primary")
                      .children("Hugging Face Token"),
                    lm.hfTokenConfigured
                      ? Badge(h, {
                          color: "success",
                          variant: "soft",
                          size: "sm",
                          pill: true,
                          attrs: { "data-testid": "bare-local-model-hf-saved-badge" },
                          children: "Configured"
                        })
                      : null
                  ),
                  h.div.class("flex items-center gap-1.5").children(
                    h.div.class("min-w-0 flex-1").children(
                      Input(h, {
                        type: "password",
                        size: "xs",
                        value: model.localModelHfTokenDraft,
                        placeholder: lm.hfTokenConfigured
                          ? "Token configured (paste new token to replace)"
                          : "hf_… (optional, for gated variants)",
                        ariaLabel: "Hugging Face token",
                        testId: "bare-local-model-hf-input",
                        onInput: (value) => BareMsg.LocalModelHfTokenDraftChanged({ value })
                      })
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      disabled:
                        model.localModelHfTokenDraft.trim().length === 0 ||
                        model.localModelActionBusy,
                      attrs: { "data-testid": "bare-local-model-hf-save" },
                      onClick: BareMsg.LocalModelClickedSaveHfToken(),
                      children: "Save"
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: !lm.hfTokenConfigured || model.localModelActionBusy,
                      attrs: { "data-testid": "bare-local-model-hf-clear" },
                      onClick: BareMsg.LocalModelClickedClearHfToken(),
                      children: "Clear"
                    })
                  )
                ),

                // Import & Folder actions
                h.div.class("flex items-center gap-2 flex-wrap pt-1").children(
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-import-btn" },
                    onClick: BareMsg.LocalModelClickedImportGguf(),
                    children: [Icon(h, { name: "upload", size: 12 }), h.span("Import Local .gguf…")]
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "bare-local-model-reveal-btn" },
                    onClick: BareMsg.LocalModelClickedRevealDir(),
                    children: [Icon(h, { name: "folder", size: 12 }), h.span("Reveal Models Folder")]
                  })
                )
              )
          : null
      )
    )
}
