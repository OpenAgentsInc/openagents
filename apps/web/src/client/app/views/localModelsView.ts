import { Html } from "effect/ui/html"
import { formatContextCompact } from "@openagentsinc/ui/ai"
import { Alert } from "@openagentsinc/ui/primitives"
import { Badge } from "@openagentsinc/ui/primitives"
import { Button } from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import { Input } from "@openagentsinc/ui/primitives"
import { LoadingIndicator } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import { Switch } from "@openagentsinc/ui/primitives"
import {
  type AppLocalModelSnapshot,
  type AppLocalModelVariant,
  type AppModel
} from "../schemas.ts"
import {
  formatContextK,
  formatDecimalGb,
  formatLocalBytes,
  formatLocalEta,
  formatLocalHardwareSummary,
  formatLocalSpeed,
  formatPleMemorySplitSubtitle,
  formatServerEngineLabel,
  isPsionicQwen4Model
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import {
  buildQwen4ContextSelectItems,
  renderQwen4CompanionRow
} from "./localModelsCompanions.ts"
import {
  formatDownloadSourceBadge,
  renderLocalModelSwarmAdvancedControls,
  renderLocalModelSwarmSection
} from "./localModelsSwarmView.ts"

export { buildQwen4ContextSelectItems }

export const renderLocalModelsSettingsCard = (
  h: Html.H<AppMsg>,
  model: AppModel,
  lm: AppLocalModelSnapshot
) => {
  const hw = lm.hardware
  const inklingVariants: ReadonlyArray<AppLocalModelVariant> = lm.variants.filter(
    (v) => v.modelFamily !== "qwen4-35b-a3b"
  )
  const qwen4Variants: ReadonlyArray<AppLocalModelVariant> = lm.variants.filter(
    (v) => v.modelFamily === "qwen4-35b-a3b"
  )
  const q4 = lm.qwen4 ?? null

  const activeVariant =
    inklingVariants.find((v) => v.id === lm.activeVariantId) ?? inklingVariants[0] ?? null
  const activeQwen4Variant =
    q4 !== null
      ? (qwen4Variants.find((v) => v.id === q4.activeVariantId) ?? qwen4Variants[0] ?? null)
      : (qwen4Variants[0] ?? null)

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

  const variantItems = inklingVariants.map((v) => {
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

  const activeError =
    model.localModelError ??
    activeVariant?.error ??
    activeQwen4Variant?.error ??
    lm.dspark.error ??
    q4?.mtp.error ??
    q4?.mmproj.error ??
    null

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

  const anyStoreDownloadActive =
    lm.download.phase === "downloading" || lm.download.phase === "verifying"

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
    anyStoreDownloadActive ||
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
  const swarm = lm.swarmSeeding ?? null
  const activeSourceBadge = dlMatchesActive ? formatDownloadSourceBadge(lm.download) : null
  const q4SourceBadge =
    q4 !== null && activeQwen4Variant !== null && lm.download.variantId === activeQwen4Variant.id
      ? formatDownloadSourceBadge(lm.download)
      : null

  const freeDiskHint =
    hw.freeDiskBytes > 0 ? ` · ${formatLocalBytes(hw.freeDiskBytes)} free` : ""

  const selectedIsQwen4 = isPsionicQwen4Model(model.selectedModel)
  const calloutVariant = selectedIsQwen4 ? activeQwen4Variant : activeVariant
  const calloutInstalled = selectedIsQwen4
    ? Boolean(q4?.installed ?? activeQwen4Variant?.installed)
    : Boolean(activeVariant?.installed)
  const calloutModelTitle = selectedIsQwen4 ? "Qwen4 35B-A3B" : "Inkling 2 Mini"

  return h.section
    .key("app-settings-local-models")
    .class("oa-app-local-card")
    .attrs({
      "data-testid": "app-settings-local-models",
      "data-highlighted": model.localModelHighlight ? "true" : "false"
    })
    .children(
      // Header
      h.div.class("oa-app-local-header").children(
        h.div.class("flex flex-col gap-0.5 min-w-0").children(
          h.div.class("flex items-center gap-2").children(
            h.h3.class("text-sm font-semibold text-primary").children("Local Models (Psionic)"),
            Badge(h, {
              color: "secondary",
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "app-local-model-cost-badge" },
              children: "$0.00 (Local)"
            })
          ),
          h.p
            .class("text-xs text-secondary")
            .children(
              q4 !== null
                ? "Run Inkling 2 Mini and Qwen4 35B-A3B locally on your GPU with zero cloud inference cost ($0.00)."
                : "Run Inkling 2 Mini locally on your GPU with zero cloud inference cost."
            )
        )
      ),

      // Hardware row + live re-probe + VRAM contention / driver diagnostics (#14358)
      !hw.probed
        ? h.div
            .class("oa-app-local-hw-row")
            .attrs({ "data-testid": "app-local-model-hardware" })
            .children(
              LoadingIndicator(h, { size: 12, label: "Probing hardware" }),
              h.span.class("text-xs text-secondary").children("Checking local GPU and memory…")
            )
        : hw.supported && !hw.temporarilyBlocked
          ? h.div
              .class("oa-app-local-hw-row")
              .attrs({ "data-testid": "app-local-model-hardware" })
              .children(
                h.div.class("flex items-center gap-2 min-w-0").children(
                  Icon(h, { name: "laptop", size: 14 }),
                  h.span
                    .class("text-xs text-primary truncate")
                    .children(
                      `${formatLocalHardwareSummary(hw)}${hw.driverVersion ? ` · Driver ${hw.driverVersion}` : ""}${freeDiskHint}`
                    )
                ),
                h.div.class("flex items-center gap-1.5 shrink-0").children(
                  Badge(h, {
                    color: "success",
                    variant: "soft",
                    size: "sm",
                    pill: true,
                    children:
                      hw.devices && hw.devices.length > 1
                        ? `Supported (${hw.devices.length} GPUs)`
                        : "Supported"
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "app-local-model-reprobe-btn" },
                    onClick: AppMsg.LocalModelClickedReprobeHardware(),
                    children: "Re-probe"
                  })
                )
              )
          : hw.verdict === "LM_HW_VRAM_CONTENTION" || hw.temporarilyBlocked
            ? h.div.class("flex flex-col gap-2").children(
                Alert(h, {
                  color: "warning",
                  variant: "soft",
                  title: "GPU memory temporarily occupied by another process",
                  description:
                    hw.reason ||
                    "Your GPU has enough total capacity, but free VRAM is currently occupied. Close other GPU apps and click Re-probe Hardware.",
                  attrs: { "data-testid": "app-local-model-vram-contention" }
                }),
                h.div.class("flex items-center justify-end").children(
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "app-local-model-reprobe-btn" },
                    onClick: AppMsg.LocalModelClickedReprobeHardware(),
                    children: "Re-probe Hardware"
                  })
                )
              )
            : h.div.class("flex flex-col gap-2").children(
                Alert(h, {
                  color: "warning",
                  variant: "soft",
                  title:
                    hw.verdict === "LM_HW_DRIVER_TOO_OLD"
                      ? "GPU driver update required for local inference"
                      : "Local inference unavailable on this device",
                  description:
                    hw.reason ||
                    "Requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM. OpenAgents Cloud remains available.",
                  attrs: { "data-testid": "app-local-model-unsupported" }
                }),
                h.div.class("flex items-center justify-end").children(
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "app-local-model-reprobe-btn" },
                    onClick: AppMsg.LocalModelClickedReprobeHardware(),
                    children: "Re-probe Hardware"
                  })
                )
              ),

      // Transactional rollback notice (#14360)
      lm.rollbackNotice
        ? Alert(h, {
            color: "warning",
            variant: "soft",
            title: `Rolled back to ${lm.rollbackNotice.restoredVariantId}`,
            description: `Activating ${lm.rollbackNotice.failedVariantId} failed (${lm.rollbackNotice.reason}). Your previous verified local model remains active.`,
            attrs: { "data-testid": "app-local-model-rollback-alert" }
          })
        : null,

      // Instant-start bootstrap status banner (#14360)
      lm.bootstrap &&
      lm.bootstrap.phase !== "idle" &&
      lm.bootstrap.phase !== "ready" &&
      lm.bootstrap.statusText
        ? Alert(h, {
            color: lm.bootstrap.phase === "failed" ? "danger" : "info",
            variant: "soft",
            title:
              lm.bootstrap.phase === "failed"
                ? "Starter-to-Qwen4 upgrade failed"
                : "Instant-Start Local Upgrade",
            description: lm.bootstrap.statusText,
            attrs: { "data-testid": "app-local-model-bootstrap-banner" }
          })
        : null,

      // Highlight callout when user picks local model before weights are downloaded
      model.localModelHighlight && calloutVariant && !calloutInstalled && hw.supported
        ? Alert(h, {
            color: "info",
            variant: "soft",
            title: "Download required for local inference",
            description: `Download ${calloutVariant.name} (${formatLocalBytes(calloutVariant.expectedBytes)}) below to run ${calloutModelTitle} locally at $0.00.`,
            attrs: { "data-testid": "app-local-model-download-callout" }
          })
        : null,

      // Inkling 2 Mini variant selector + primary action buttons
      inklingVariants.length > 0
        ? h.div
            .class("oa-app-local-section")
            .attrs({ "data-testid": "app-local-model-variant-row" })
            .children(
              h.div.class("flex items-center justify-between gap-2").children(
                h.span.class("text-xs font-medium text-secondary").children(
                  q4 !== null ? "Inkling 2 Mini — Model Variant" : "Model Variant"
                ),
                Badge(h, {
                  color: variantBadge.color,
                  variant: "soft",
                  size: "sm",
                  pill: true,
                  attrs: { "data-testid": "app-local-model-variant-badge" },
                  children: variantBadge.label
                })
              ),
              h.div.class("oa-app-local-controls").children(
                h.div.class("min-w-0 flex-1").children(
                  Select(h, {
                    key: "app-local-model-variant-select",
                    props: {
                      value: activeVariant?.id ?? lm.activeVariantId,
                      items: variantItems,
                      size: "sm",
                      variant: "outline",
                      block: true,
                      disabled: isDownloading || isVerifying,
                      ariaLabel: "Local model variant",
                      testId: "app-local-model-variant-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => AppMsg.LocalModelSelectedVariant({ variantId: value })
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
                          attrs: { "data-testid": "app-local-model-pause-btn" },
                          onClick: AppMsg.LocalModelClickedPause(),
                          children: "Pause"
                        }),
                        Button(h, {
                          color: "danger",
                          variant: "ghost",
                          size: "xs",
                          attrs: { "data-testid": "app-local-model-cancel-btn" },
                          onClick: AppMsg.LocalModelClickedCancel(),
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
                            attrs: { "data-testid": "app-local-model-verifying-btn" },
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
                              disabled: anyStoreDownloadActive || dsparkBusy || model.localModelActionBusy,
                              attrs: { "data-testid": "app-local-model-resume-btn" },
                              onClick: AppMsg.LocalModelClickedResume({
                                variantId: activeVariant?.id
                              }),
                              children: "Resume"
                            }),
                            Button(h, {
                              color: "danger",
                              variant: "ghost",
                              size: "xs",
                              disabled: anyStoreDownloadActive || dsparkBusy || model.localModelActionBusy,
                              attrs: { "data-testid": "app-local-model-cancel-btn" },
                              onClick: AppMsg.LocalModelClickedCancel(),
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
                                attrs: { "data-testid": "app-local-model-verify-btn" },
                                onClick: AppMsg.LocalModelClickedVerify({
                                  variantId: activeVariant.id
                                }),
                                children: "Verify SHA-256"
                              }),
                              Button(h, {
                                color: "danger",
                                variant: "ghost",
                                size: "xs",
                                disabled: model.localModelActionBusy,
                                attrs: { "data-testid": "app-local-model-delete-btn" },
                                onClick: AppMsg.LocalModelClickedDelete({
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
                                  attrs: { "data-testid": "app-local-model-import-primary-btn" },
                                  onClick: AppMsg.LocalModelClickedImportGguf(),
                                  children: "Import .gguf…"
                                })
                              ]
                            : [
                                Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  disabled: downloadDisabled,
                                  attrs: { "data-testid": "app-local-model-download-btn" },
                                  onClick: AppMsg.LocalModelClickedDownload({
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
                    attrs: { "data-testid": "app-local-model-hf-notice" }
                  })
                : null,

              // Live download / verify progress bar
              showProgress
                ? h.div
                    .class("oa-app-local-progress")
                    .attrs({ "data-testid": "app-local-model-progress" })
                    .children(
                      h.div
                        .class("oa-app-local-progress-track")
                        .attrs({
                          role: "progressbar",
                          "aria-valuemin": "0",
                          "aria-valuemax": "100",
                          "aria-valuenow": String(progressPct),
                          "aria-label": isVerifying ? "Verification progress" : "Download progress"
                        })
                        .children(
                          h.div
                            .class("oa-app-local-progress-fill")
                            .style({ width: `${progressPct}%` })
                        ),
                      h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
                        h.div
                          .class("oa-app-local-progress-meta")
                          .attrs({ "data-testid": "app-local-model-progress-text" })
                          .children(progressLabel),
                        activeSourceBadge
                          ? Badge(h, {
                              color: activeSourceBadge.color,
                              variant: "soft",
                              size: "sm",
                              pill: true,
                              attrs: { "data-testid": "app-local-model-download-source-badge" },
                              children: activeSourceBadge.label
                            })
                          : null
                      )
                    )
                : null
            )
        : null,

      // Fast Decode (DSpark, +640 MB) 1-click companion control row for Inkling 2 Mini
      inklingVariants.length > 0
        ? h.div
            .class("oa-app-local-dspark-row")
            .attrs({ "data-testid": "app-local-model-dspark" })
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
                    attrs: { "data-testid": "app-local-model-dspark-badge" },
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
                      .class("oa-app-local-progress")
                      .attrs({ "data-testid": "app-local-model-dspark-progress" })
                      .children(
                        h.div
                          .class("oa-app-local-progress-track")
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
                              .class("oa-app-local-progress-fill")
                              .style({ width: `${dsparkProgressPct}%` })
                          ),
                        h.div
                          .class("oa-app-local-progress-meta")
                          .attrs({ "data-testid": "app-local-model-dspark-progress-text" })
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
                      attrs: { "data-testid": "app-local-model-dspark-cancel-btn" },
                      onClick: AppMsg.LocalModelClickedCancel(),
                      children: "Cancel"
                    })
                  : lm.dspark.installed
                    ? Button(h, {
                        color: "danger",
                        variant: "ghost",
                        size: "xs",
                        disabled: model.localModelActionBusy,
                        attrs: { "data-testid": "app-local-model-dspark-remove-btn" },
                        onClick: AppMsg.LocalModelClickedRemoveDspark(),
                        children: "Remove DSpark"
                      })
                    : Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        disabled:
                          !hw.supported || anyStoreDownloadActive || model.localModelActionBusy,
                        attrs: { "data-testid": "app-local-model-dspark-install-btn" },
                        onClick: AppMsg.LocalModelClickedInstallDspark(),
                        children: [Icon(h, { name: "download", size: 12 }), h.span("Install DSpark")]
                      }),
                Switch(h, {
                  checked: lm.dspark.installed && lm.dspark.enabled,
                  disabled: !hw.supported || model.localModelActionBusy || lm.server.state === "starting",
                  ariaLabel: "Enable Fast Decode (DSpark)",
                  testId: "app-local-model-dspark-switch",
                  onCheckedChange: (checked) => AppMsg.LocalModelToggledDspark({ enabled: checked })
                })
              )
            )
        : null,

      // Qwen4 35B-A3B (MoE + QSA + PLE) section with variants, PLE memory split, MTP & Vision companions, and 256K/1M context
      q4 !== null && qwen4Variants.length > 0
        ? (() => {
            const q4DlMatches =
              activeQwen4Variant !== null && lm.download.variantId === activeQwen4Variant.id
            const q4Downloading =
              activeQwen4Variant?.state === "downloading" ||
              (q4DlMatches && lm.download.phase === "downloading")
            const q4Verifying =
              activeQwen4Variant?.state === "verifying" ||
              (q4DlMatches && lm.download.phase === "verifying")
            const q4Paused =
              !q4Downloading &&
              !q4Verifying &&
              (activeQwen4Variant?.state === "paused" ||
                (q4DlMatches && lm.download.phase === "paused"))
            const q4ShowProgress = q4Downloading || q4Verifying || q4Paused
            const q4DlBytes = q4DlMatches
              ? lm.download.downloadedBytes
              : (activeQwen4Variant?.downloadedBytes ?? 0)
            const q4TotalBytes = q4DlMatches
              ? lm.download.totalBytes
              : (activeQwen4Variant?.expectedBytes ?? 0)
            const q4Pct = q4DlMatches
              ? q4Verifying
                ? lm.download.verifyPct
                : lm.download.pct
              : q4TotalBytes > 0
                ? Math.min(100, Math.round((q4DlBytes / q4TotalBytes) * 100))
                : 0
            const q4EtaText = q4DlMatches ? formatLocalEta(lm.download.etaSeconds) : ""
            const q4ProgressLabel = q4Verifying
              ? `Verifying Qwen4 SHA-256… ${q4Pct}%`
              : q4Paused
                ? `Paused · ${formatLocalBytes(q4DlBytes)} / ${formatLocalBytes(q4TotalBytes)} (${q4Pct}%)`
                : `${formatLocalBytes(q4DlBytes)} / ${formatLocalBytes(q4TotalBytes)} · ${formatLocalSpeed(lm.download.bytesPerSec)}${q4EtaText ? ` · ETA ${q4EtaText}` : ""}`

            const q4VariantItems = qwen4Variants.map((v) => {
              const sizeText = v.expectedBytes > 0 ? formatLocalBytes(v.expectedBytes) : "Local .gguf"
              const pleText = formatPleMemorySplitSubtitle(v)
              const floorText = `${v.minRamGB} GB Mac / ${v.minVramGB} GB CUDA`
              const readySuffix = v.installed ? " · Ready" : ""
              return {
                value: v.id,
                label: pleText
                  ? `${v.name} · ${pleText} · ${floorText}${readySuffix}`
                  : `${v.name} · ${sizeText} · ${floorText}${readySuffix}`
              }
            })

            const q4Badge: {
              readonly label: string
              readonly color: "secondary" | "success" | "warning" | "danger" | "info"
            } =
              activeQwen4Variant === null
                ? { label: "Unavailable", color: "secondary" }
                : q4Downloading
                  ? { label: "Downloading", color: "info" }
                  : q4Verifying
                    ? { label: "Verifying", color: "info" }
                    : q4Paused
                      ? { label: "Paused", color: "warning" }
                      : activeQwen4Variant.state === "error"
                        ? { label: "Error", color: "danger" }
                        : activeQwen4Variant.installed
                          ? q4.binaryAvailable
                            ? { label: "Ready", color: "success" }
                            : { label: "Weights ready (sidecar missing)", color: "warning" }
                          : !activeQwen4Variant.supportedOnHardware && hw.probed
                            ? { label: "Unsupported", color: "warning" }
                            : { label: "Not downloaded", color: "secondary" }

            const activePleSplit = activeQwen4Variant
              ? formatPleMemorySplitSubtitle(activeQwen4Variant)
              : null
            const shardSuffix =
              activeQwen4Variant?.shardCount && activeQwen4Variant.shardCount > 1
                ? ` (${activeQwen4Variant.shardCount} shards)`
                : ""
            const pleSubtitleText = activePleSplit
              ? `Memory split: ${activePleSplit}${shardSuffix} · ${activeQwen4Variant!.minRamGB} GB+ Mac / ${activeQwen4Variant!.minVramGB} GB CUDA`
              : "Memory split: GPU-resident MoE + QSA weights + disk-mapped Per-Layer Embedding (PLE) n-gram table"

            const q4DownloadDisabled =
              !hw.supported ||
              !activeQwen4Variant ||
              !activeQwen4Variant.supportedOnHardware ||
              activeQwen4Variant.isCustom ||
              anyStoreDownloadActive ||
              model.localModelActionBusy

            const mtpSizeLabel = formatDecimalGb(q4.mtp.expectedBytes || 1_288_913_120)
            const mmprojSizeLabel = formatDecimalGb(q4.mmproj.expectedBytes || 902_822_368)
            const q4CtxItems = buildQwen4ContextSelectItems(q4)

            return h.div
              .key("app-local-model-qwen4-section")
              .class("flex flex-col gap-2.5 pt-2 border-t border-subtle")
              .attrs({ "data-testid": "app-local-model-qwen4-section" })
              .children(
                // Qwen4 variant selector + PLE memory split
                h.div.class("oa-app-local-section").children(
                  h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
                    h.div.class("flex items-center gap-2 flex-wrap").children(
                      h.span
                        .class("text-xs font-semibold text-primary")
                        .children("Qwen4 35B-A3B (Local)"),
                      Badge(h, {
                        color: "secondary",
                        variant: "soft",
                        size: "sm",
                        pill: true,
                        attrs: { "data-testid": "app-local-model-qwen4-cost-badge" },
                        children: "Local · Free ($0.00)"
                      })
                    ),
                    Badge(h, {
                      color: q4Badge.color,
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      attrs: { "data-testid": "app-local-model-qwen4-badge" },
                      children: q4Badge.label
                    })
                  ),
                  h.div.class("oa-app-local-controls").children(
                    h.div.class("min-w-0 flex-1").children(
                      Select(h, {
                        key: "app-local-model-qwen4-variant-select",
                        props: {
                          value: activeQwen4Variant?.id ?? q4.activeVariantId,
                          items: q4VariantItems,
                          size: "sm",
                          variant: "outline",
                          block: true,
                          disabled: q4Downloading || q4Verifying,
                          ariaLabel: "Qwen4 35B-A3B local model variant",
                          testId: "app-local-model-qwen4-variant-select"
                        },
                        onEmit: {
                          Picked: ({ value }) =>
                            AppMsg.LocalModelSelectedVariant({ variantId: value })
                        }
                      })
                    ),
                    h.div.class("flex items-center gap-1.5 shrink-0").children(
                      q4Downloading
                        ? [
                            Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              attrs: { "data-testid": "app-local-model-qwen4-pause-btn" },
                              onClick: AppMsg.LocalModelClickedPause(),
                              children: "Pause"
                            }),
                            Button(h, {
                              color: "danger",
                              variant: "ghost",
                              size: "xs",
                              attrs: { "data-testid": "app-local-model-qwen4-cancel-btn" },
                              onClick: AppMsg.LocalModelClickedCancel(),
                              children: "Cancel"
                            })
                          ]
                        : q4Verifying
                          ? [
                              Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "xs",
                                disabled: true,
                                attrs: { "data-testid": "app-local-model-qwen4-verifying-btn" },
                                children: [
                                  LoadingIndicator(h, { size: 12, label: "Verifying Qwen4" }),
                                  h.span("Verifying…")
                                ]
                              })
                            ]
                          : q4Paused
                            ? [
                                Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  disabled: anyStoreDownloadActive || model.localModelActionBusy,
                                  attrs: { "data-testid": "app-local-model-qwen4-resume-btn" },
                                  onClick: AppMsg.LocalModelClickedResume({
                                    variantId: activeQwen4Variant?.id
                                  }),
                                  children: "Resume"
                                }),
                                Button(h, {
                                  color: "danger",
                                  variant: "ghost",
                                  size: "xs",
                                  disabled: anyStoreDownloadActive || model.localModelActionBusy,
                                  attrs: { "data-testid": "app-local-model-qwen4-cancel-btn" },
                                  onClick: AppMsg.LocalModelClickedCancel(),
                                  children: "Cancel"
                                })
                              ]
                            : activeQwen4Variant?.installed
                              ? [
                                  Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.localModelActionBusy,
                                    attrs: { "data-testid": "app-local-model-qwen4-qualify-btn" },
                                    onClick: AppMsg.LocalModelClickedQualify({
                                      variantId: activeQwen4Variant.id
                                    }),
                                    children: "Verify Capabilities"
                                  }),
                                  Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.localModelActionBusy,
                                    attrs: { "data-testid": "app-local-model-qwen4-verify-btn" },
                                    onClick: AppMsg.LocalModelClickedVerify({
                                      variantId: activeQwen4Variant.id
                                    }),
                                    children: "Verify SHA-256"
                                  }),
                                  Button(h, {
                                    color: "danger",
                                    variant: "ghost",
                                    size: "xs",
                                    disabled: model.localModelActionBusy,
                                    attrs: { "data-testid": "app-local-model-qwen4-delete-btn" },
                                    onClick: AppMsg.LocalModelClickedDelete({
                                      variantId: activeQwen4Variant.id
                                    }),
                                    children: "Delete"
                                  })
                                ]
                              : activeQwen4Variant?.isCustom
                                ? [
                                    Button(h, {
                                      color: "primary",
                                      variant: "solid",
                                      size: "xs",
                                      disabled: !hw.supported || model.localModelActionBusy,
                                      attrs: { "data-testid": "app-local-model-qwen4-import-btn" },
                                      onClick: AppMsg.LocalModelClickedImportCustomVariant({
                                        customVariantId: activeQwen4Variant.id
                                      }),
                                      children: "Import .gguf…"
                                    })
                                  ]
                                : [
                                    Button(h, {
                                      color: "primary",
                                      variant: "solid",
                                      size: "xs",
                                      disabled: q4DownloadDisabled,
                                      attrs: { "data-testid": "app-local-model-qwen4-download-btn" },
                                      onClick: AppMsg.LocalModelClickedDownload({
                                        variantId: activeQwen4Variant?.id
                                      }),
                                      children: [
                                        Icon(h, { name: "download", size: 12 }),
                                        h.span(
                                          activeQwen4Variant && activeQwen4Variant.expectedBytes > 0
                                            ? `Download (${formatLocalBytes(activeQwen4Variant.expectedBytes)})`
                                            : "Download"
                                        )
                                      ]
                                    })
                                  ]
                    )
                  ),
                  h.p
                    .class("text-xs text-tertiary")
                    .attrs({ "data-testid": "app-local-model-qwen4-memory-split" })
                    .children(
                      `${pleSubtitleText}${
                        activeQwen4Variant?.estimatedDeviceGiB !== undefined
                          ? ` · Est. ${activeQwen4Variant.estimatedDeviceGiB.toFixed(1)} GiB GPU / ${(activeQwen4Variant.estimatedHostGiB ?? 0).toFixed(1)} GiB Host`
                          : ""
                      }${
                        activeQwen4Variant?.measuredTokPerSec !== undefined
                          ? ` · Verified ${Math.round(activeQwen4Variant.measuredTokPerSec)} tok/s${activeQwen4Variant.verifiedTools ? " · Tools ✓" : ""}${activeQwen4Variant.verifiedVision ? " · Vision ✓" : ""}`
                          : ""
                      }`
                    ),
                  activeQwen4Variant &&
                  hw.supported &&
                  !activeQwen4Variant.supportedOnHardware &&
                  activeQwen4Variant.hardwareReason.length > 0
                    ? h.p
                        .class("text-xs text-tertiary")
                        .attrs({ "data-testid": "app-local-model-qwen4-hw-reason" })
                        .children(activeQwen4Variant.hardwareReason)
                    : null,
                  q4ShowProgress
                    ? h.div
                        .class("oa-app-local-progress")
                        .attrs({ "data-testid": "app-local-model-qwen4-progress" })
                        .children(
                          h.div
                            .class("oa-app-local-progress-track")
                            .attrs({
                              role: "progressbar",
                              "aria-valuemin": "0",
                              "aria-valuemax": "100",
                              "aria-valuenow": String(q4Pct),
                              "aria-label": q4Verifying
                                ? "Qwen4 verification progress"
                                : "Qwen4 download progress"
                            })
                            .children(
                              h.div
                                .class("oa-app-local-progress-fill")
                                .style({ width: `${q4Pct}%` })
                            ),
                          h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
                            h.div
                              .class("oa-app-local-progress-meta")
                              .attrs({ "data-testid": "app-local-model-qwen4-progress-text" })
                              .children(q4ProgressLabel),
                            q4SourceBadge
                              ? Badge(h, {
                                  color: q4SourceBadge.color,
                                  variant: "soft",
                                  size: "sm",
                                  pill: true,
                                  attrs: {
                                    "data-testid": "app-local-model-qwen4-download-source-badge"
                                  },
                                  children: q4SourceBadge.label
                                })
                              : null
                          )
                        )
                    : null
                ),

                // Companion 1: Qwen4 MTP Turbo Decode (1.29 GB)
                renderQwen4CompanionRow(h, {
                  companion: q4.mtp,
                  companionId: "qwen4-mtp-q4km",
                  testIdPrefix: "app-local-model-qwen4-mtp",
                  icon: "zap",
                  title: `Turbo Decode (MTP, +${mtpSizeLabel})`,
                  installLabel: "Install MTP",
                  removeLabel: "Remove MTP",
                  switchAriaLabel: "Enable Qwen4 Turbo Decode (MTP)",
                  activeCopy: `${q4.mtp.fileName} (${mtpSizeLabel}) active for Multi-Token Prediction speculative decoding.`,
                  installedCopy: `${q4.mtp.fileName} (${mtpSizeLabel}) verified on disk (activates when Qwen4 35B-A3B runs).`,
                  installedOffCopy: `${q4.mtp.fileName} installed on disk (disabled).`,
                  notInstalledCopy: `Optional ${q4.mtp.fileName} (${mtpSizeLabel}) SHA-256 verified speculative draft head.`,
                  lm,
                  hwSupported: hw.supported,
                  otherDownloadBusy: anyStoreDownloadActive,
                  actionBusy: model.localModelActionBusy,
                  qwen4ServerStarting: q4.server.state === "starting"
                }),

                // Companion 2: Qwen4 BF16 Vision Encoder (0.90 GB)
                renderQwen4CompanionRow(h, {
                  companion: q4.mmproj,
                  companionId: "qwen4-mmproj-bf16",
                  testIdPrefix: "app-local-model-qwen4-mmproj",
                  icon: "eye",
                  title: `Vision Encoder (BF16, +${mmprojSizeLabel})`,
                  installLabel: "Install Vision",
                  removeLabel: "Remove Vision",
                  switchAriaLabel: "Enable Qwen4 Vision Encoder",
                  activeCopy: `${q4.mmproj.fileName} (${mmprojSizeLabel}) active — multimodal image attachments enabled.`,
                  installedCopy: `${q4.mmproj.fileName} (${mmprojSizeLabel}) verified on disk (enables Vision when Qwen4 35B-A3B is installed).`,
                  installedOffCopy: `${q4.mmproj.fileName} installed on disk (vision disabled).`,
                  notInstalledCopy: `Optional ${q4.mmproj.fileName} (${mmprojSizeLabel}) BF16 multimodal vision projector for image input.`,
                  lm,
                  hwSupported: hw.supported,
                  otherDownloadBusy: anyStoreDownloadActive,
                  actionBusy: model.localModelActionBusy,
                  qwen4ServerStarting: q4.server.state === "starting"
                }),

                // Hardware-gated Qwen4 Context Window selector (up to 256K / 1M)
                h.div
                  .class("oa-app-local-adv-row")
                  .attrs({ "data-testid": "app-local-model-qwen4-ctx-row" })
                  .children(
                    h.div.class("flex flex-col gap-0.5 min-w-0").children(
                      h.span
                        .class("text-xs font-medium text-primary")
                        .children("Qwen4 Context Window"),
                      h.span
                        .class("text-xs text-tertiary")
                        .children(
                          `QSA compressed KV cache up to ${formatContextCompact(q4.maxContextTokens)} (${q4.maxContextTokens.toLocaleString()} tokens) on this hardware.`
                        )
                    ),
                    Select(h, {
                      key: "app-local-model-qwen4-ctx-select",
                      props: {
                        value: String(q4.contextTokens),
                        items: q4CtxItems,
                        size: "xs",
                        variant: "outline",
                        ariaLabel: "Qwen4 context window",
                        testId: "app-local-model-qwen4-ctx-select"
                      },
                      onEmit: {
                        Picked: ({ value }) => AppMsg.LocalModelSelectedQwen4Context({ value })
                      }
                    })
                  )
              )
          })()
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
              onClick: AppMsg.LocalModelDismissedError(),
              children: "Dismiss"
            }),
            attrs: { "data-testid": "app-local-model-error" }
          })
        : null,

      // Server status row
      h.div
        .class("oa-app-local-server-row")
        .attrs({ "data-testid": "app-local-model-server" })
        .children(
          h.div.class("flex flex-col gap-1 min-w-0").children(
            h.div.class("flex items-center gap-2 flex-wrap").children(
              h.span.class("text-xs font-medium text-primary").children("Inference Server"),
              Badge(h, {
                color: serverBadge.color,
                variant: "soft",
                size: "sm",
                pill: true,
                attrs: { "data-testid": "app-local-model-server-badge" },
                children: serverBadge.label
              })
            ),
            telemetryLine !== null
              ? h.span
                  .class("oa-app-local-telemetry")
                  .attrs({ "data-testid": "app-local-model-telemetry" })
                  .children(telemetryLine)
              : null,
            lm.server.state === "failed" && lm.server.error
              ? h.span
                  .class("text-xs text-tertiary break-words")
                  .attrs({ "data-testid": "app-local-model-server-error" })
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
                    attrs: { "data-testid": "app-local-model-server-stop" },
                    onClick: AppMsg.LocalModelClickedServerStop(),
                    children: "Stop"
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "app-local-model-server-restart" },
                    onClick: AppMsg.LocalModelClickedServerRestart(),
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
                      attrs: { "data-testid": "app-local-model-server-retry" },
                      onClick: AppMsg.LocalModelClickedServerRestart(),
                      children: "Retry"
                    })
                  ]
                : [
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: serverStartDisabled,
                      attrs: { "data-testid": "app-local-model-server-start" },
                      onClick: AppMsg.LocalModelClickedServerStart(),
                      children: "Start"
                    })
                  ],
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": "app-local-model-open-log" },
              onClick: AppMsg.LocalModelClickedOpenLog(),
              children: "Open Log"
            })
          )
        ),

      // PirateFace BitTorrent v2 Swarm Seeding & Bandwidth Controls (#14369)
      renderLocalModelSwarmSection(h, swarm),

      // Collapsible Advanced drawer
      h.div.class("oa-app-local-advanced-wrap").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          attrs: {
            "data-testid": "app-local-model-advanced-toggle",
            "aria-expanded": model.localModelAdvancedOpen ? "true" : "false"
          },
          onClick: AppMsg.LocalModelToggledAdvanced(),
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
              .class("oa-app-local-advanced")
              .attrs({ "data-testid": "app-local-model-advanced" })
              .children(
                // Context window (Inkling 2 Mini)
                h.div.class("oa-app-local-adv-row").children(
                  h.div.class("flex flex-col gap-0.5 min-w-0").children(
                    h.span.class("text-xs font-medium text-primary").children("Context Window"),
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Tokens allocated to KV cache for local Inkling 2 Mini.")
                  ),
                  Select(h, {
                    key: "app-local-model-ctx-select",
                    props: {
                      value: String(lm.contextTokens),
                      items: ctxItems,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Local context window",
                      testId: "app-local-model-ctx-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => AppMsg.LocalModelSelectedContext({ value })
                    }
                  })
                ),

                // Reasoning effort
                h.div.class("oa-app-local-adv-row").children(
                  h.div.class("flex flex-col gap-0.5 min-w-0").children(
                    h.span.class("text-xs font-medium text-primary").children("Reasoning Effort"),
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Controls thinking depth on local turns.")
                  ),
                  Select(h, {
                    key: "app-local-model-effort-select",
                    props: {
                      value: lm.reasoningEffort,
                      items: effortItems,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Local reasoning effort",
                      testId: "app-local-model-effort-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => AppMsg.LocalModelSelectedReasoningEffort({ value })
                    }
                  })
                ),

                // Prewarm on startup
                h.div.class("oa-app-local-adv-row").children(
                  h.div.class("flex flex-col gap-0.5 min-w-0").children(
                    h.span.class("text-xs font-medium text-primary").children("Prewarm Server"),
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Warm Inkling 2 Mini in the background when local mode is selected.")
                  ),
                  Switch(h, {
                    checked: lm.prewarm,
                    ariaLabel: "Prewarm local model server",
                    testId: "app-local-model-prewarm-switch",
                    onCheckedChange: (checked) =>
                      AppMsg.LocalModelToggledPrewarm({ enabled: checked })
                  })
                ),

                ...renderLocalModelSwarmAdvancedControls(h, model, swarm),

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
                          attrs: { "data-testid": "app-local-model-hf-saved-badge" },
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
                        testId: "app-local-model-hf-input",
                        onInput: (value) => AppMsg.LocalModelHfTokenDraftChanged({ value })
                      })
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      disabled:
                        model.localModelHfTokenDraft.trim().length === 0 ||
                        model.localModelActionBusy,
                      attrs: { "data-testid": "app-local-model-hf-save" },
                      onClick: AppMsg.LocalModelClickedSaveHfToken(),
                      children: "Save"
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: !lm.hfTokenConfigured || model.localModelActionBusy,
                      attrs: { "data-testid": "app-local-model-hf-clear" },
                      onClick: AppMsg.LocalModelClickedClearHfToken(),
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
                    attrs: { "data-testid": "app-local-model-import-btn" },
                    onClick: AppMsg.LocalModelClickedImportGguf(),
                    children: [Icon(h, { name: "upload", size: 12 }), h.span("Import Local .gguf…")]
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "app-local-model-reveal-btn" },
                    onClick: AppMsg.LocalModelClickedRevealDir(),
                    children: [Icon(h, { name: "folder", size: 12 }), h.span("Reveal Models Folder")]
                  })
                )
              )
          : null
      )
    )
}
