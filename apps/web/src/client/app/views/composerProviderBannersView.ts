// Firm reason: 6 (Extracted composer provider setup banners from mainShellView.ts to keep every module safely below 1,500 lines #14371).
import { Html } from "effect/ui/html"
import { cleanStatusText } from "@openagentsinc/ui/ai"
import { Button, MoreMenu } from "@openagentsinc/ui/primitives"
import { ActiveSurgicalLoraComposerCard } from "@openagentsinc/ui/rsi"
import { ComposerStatusBanner } from "@openagentsinc/ui/workbench"
import { isElectronLocalModelHost } from "../bridge.ts"
import {
  formatLocalBytes,
  formatLocalEta,
  formatLocalSpeed,
  formatServerEngineLabel,
  isConfidentialCloudModel
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"

const bannerButton = (
  h: Html.H<AppMsg>,
  testId: string,
  label: string,
  onClick: AppMsg
) =>
  Button(h, {
    color: "primary",
    variant: "solid",
    size: "xs",
    attrs: { "data-testid": testId },
    onClick,
    children: label
  })

/** A provider that has a key or a server but fails its check: Settings, and Retry under `···`. */
const retryMenu = (h: Html.H<AppMsg>, key: string, busy: boolean, onRetry: AppMsg) =>
  MoreMenu(h, {
    key,
    label: "More",
    align: "end",
    side: "top",
    disabled: busy,
    testId: key,
    items: [{ value: "retry", label: "Retry" }],
    onPick: (value) => (value === "retry" ? onRetry : undefined)
  })

export const renderComposerProviderSetupBanner = (
  h: Html.H<AppMsg>,
  model: AppModel,
  opts: {
    readonly localCloudBlocked: boolean
    readonly activeModelIsFireworks: boolean
    readonly activeModelIsErgo: boolean
    readonly activeModelIsSubq: boolean
  }
) => {
  if (opts.localCloudBlocked) {
    const selectedCloudName =
      model.availableModels.find((m) => m.id === model.selectedModel)?.name ??
      model.selectedModel
    return ComposerStatusBanner(h, {
      key: "app-local-cloud-auth-banner",
      testId: "app-local-cloud-auth-banner",
      ring: { state: "semantic", tone: "warn" },
      title: `${selectedCloudName} needs login`,
      detail: isConfidentialCloudModel(model.selectedModel)
        ? "Confidential Cloud"
        : "OpenAgents Cloud",
      action: bannerButton(h, "app-local-cloud-signin-btn", "Log in", AppMsg.RequestedSignInFromLocalOnly()),
      more: MoreMenu(h, {
        key: "app-local-cloud-more",
        label: "More",
        align: "end",
        side: "top",
        testId: "app-local-cloud-more",
        items: [{ value: "local", label: "Use Agent Q" }],
        onPick: (value) =>
          value === "local"
            ? AppMsg.SettingsSelectedModel({ model: "agent-q/agent-q" })
            : undefined
      })
    })
  }
  if (opts.activeModelIsFireworks && isElectronLocalModelHost()) {
    const fw = model.fireworksStatus
    const readyOrPending = Boolean(
      fw?.reachable || (fw?.hasApiKey && fw.checkedAtMs === 0)
    )
    if (!readyOrPending && !model.fireworksActionBusy) {
      const failed = Boolean(fw && fw.hasApiKey)
      return ComposerStatusBanner(h, {
        key: "app-fireworks-setup-banner",
        testId: "app-fireworks-setup-banner",
        ring: { state: "semantic", tone: failed ? "alert" : "warn" },
        title: failed ? "Fireworks key failed" : "Fireworks needs key",
        detail: failed ? (fw?.error ?? undefined) : undefined,
        action: bannerButton(
          h,
          "app-fireworks-configure-btn",
          failed ? "Settings" : "Add key",
          AppMsg.RequestedOpenFireworksSettings()
        ),
        more: failed
          ? retryMenu(h, "app-fireworks-more", model.fireworksActionBusy, AppMsg.FireworksClickedTest())
          : undefined
      })
    }
    return null
  }
  if (opts.activeModelIsErgo && isElectronLocalModelHost()) {
    const es = model.ergoStatus
    if (!es || !es.reachable) {
      const failed = Boolean(es && es.configured)
      return ComposerStatusBanner(h, {
        key: "app-ergo-setup-banner",
        testId: "app-ergo-setup-banner",
        ring: { state: "semantic", tone: failed ? "alert" : "warn" },
        title: failed ? "Ergo unreachable" : "Ergo needs server",
        detail: failed && es ? `${es.url}${es.error ? ` (${es.error})` : ""}` : undefined,
        action: bannerButton(
          h,
          "app-ergo-configure-btn",
          failed ? "Settings" : "Set up",
          AppMsg.RequestedOpenErgoSettings()
        ),
        more: failed
          ? retryMenu(h, "app-ergo-more", model.ergoActionBusy, AppMsg.ErgoClickedTest())
          : undefined
      })
    }
    return null
  }
  if (opts.activeModelIsSubq && isElectronLocalModelHost()) {
    const sq = model.subqStatus
    if (!sq || !sq.configured || (sq.error && !sq.reachable)) {
      const failed = Boolean(sq && sq.configured)
      return ComposerStatusBanner(h, {
        key: "app-subq-setup-banner",
        testId: "app-subq-setup-banner",
        ring: { state: "semantic", tone: failed ? "alert" : "warn" },
        title: failed ? "SubQ check failed" : "SubQ needs key",
        detail: failed ? (sq?.error ?? "unreachable") : undefined,
        action: bannerButton(
          h,
          "app-subq-configure-btn",
          failed ? "Settings" : "Add key",
          AppMsg.RequestedOpenSubqSettings()
        ),
        more: failed
          ? retryMenu(h, "app-subq-more", model.subqActionBusy, AppMsg.SubqClickedTest())
          : undefined
      })
    }
    return null
  }
  return undefined
}

const formatContentionDetail = (model: AppModel): string => {
  const hw = model.localModel?.hardware
  if (!hw) return "Close other GPU apps and retry."
  const dev = hw.devices?.find((d) => d.contentionWarning) ?? hw.devices?.[0]
  const freeMb = dev?.vramFreeMB ?? hw.gpuVramFreeMB
  const usedByOthersMb = dev?.vramUsedByOthersMB ?? 0
  const devName = dev?.name || hw.deviceName || "GPU"
  if (typeof freeMb === "number" && freeMb > 0) {
    const freeGb = (freeMb / 1024).toFixed(1)
    const usedPart =
      usedByOthersMb > 512
        ? ` (~${(usedByOthersMb / 1024).toFixed(1)} GB used by another app)`
        : ""
    return `${devName} has ${freeGb} GB free${usedPart}. Close GPU apps and retry.`
  }
  return hw.reason || "Low free GPU memory. Close GPU apps and retry."
}

/**
 * Proactive pre-send readiness banner for Agent Q and local Psionic models so
 * missing weights, VRAM contention, and startup failures are visible BEFORE
 * the user sends a message.
 */
export const renderActiveSurgicalLoraBanner = (
  h: Html.H<AppMsg>,
  model: AppModel,
  opts: {
    readonly activeModelIsAgentQ: boolean
    readonly activeModelIsQwen4: boolean
  }
) => {
  if (!opts.activeModelIsQwen4 && !opts.activeModelIsAgentQ) {
    return null
  }
  const srv = model.localModel?.qwen4?.server
  if (!srv || !srv.activeSurgicalScorecard) {
    return null
  }
  return ActiveSurgicalLoraComposerCard(h, {
    scorecard: srv.activeSurgicalScorecard,
    activeLoraPath: srv.activeLoraPath,
    testId: "app-surgical-lora-banner",
    onInspect3d: AppMsg.OpenedSurgeryStudio({ mode: "surface" })
  })
}

export const renderLocalAgentQReadinessBanner = (
  h: Html.H<AppMsg>,
  model: AppModel,
  opts: {
    readonly isLocalOnly: boolean
    readonly activeModelIsAgentQ: boolean
    readonly activeModelIsQwen4: boolean
    readonly activeModelIsLocal: boolean
    readonly showLocalOnlyHomeWidget: boolean
    readonly suppressUnpromptedLocalSetup?: boolean
  }
) => {
  if (
    (!opts.activeModelIsLocal && !opts.activeModelIsQwen4 && !opts.activeModelIsAgentQ) ||
    model.localModel === null
  ) {
    return null
  }
  // When Cloud is available, unavailable Agent Q switches directly to Cloud with a toast
  // instead of sticking a "Local unavailable · Cloud" banner next to the input.
  if (opts.activeModelIsAgentQ && !opts.isLocalOnly) {
    return null
  }
  const lm = model.localModel
  const isQwen4Track = opts.activeModelIsQwen4 || opts.activeModelIsAgentQ
  const cloudFallbackAvailable = opts.activeModelIsAgentQ && !opts.isLocalOnly
  const serverState = isQwen4Track ? (lm.qwen4?.server.state ?? "idle") : lm.server.state
  const serverError = isQwen4Track ? (lm.qwen4?.server.error ?? null) : lm.server.error

  // 1. Server warming / loading weights
  if (serverState === "starting") {
    const loadingModelName = opts.activeModelIsAgentQ
      ? "Agent Q"
      : opts.activeModelIsQwen4
        ? "Qwen4 35B-A3B"
        : "Inkling 2 Mini"
    const srvEngine = isQwen4Track ? (lm.qwen4?.server.engine ?? null) : lm.server.engine
    const startupPhase = isQwen4Track ? (lm.qwen4?.server.startupPhase ?? null) : null
    const startupDetail = isQwen4Track ? (lm.qwen4?.server.startupDetail ?? null) : null
    const engineLabel = formatServerEngineLabel(srvEngine, lm.hardware.backend)
    const rawPhase = startupPhase ? cleanStatusText(startupPhase) : ""
    const rawDetail = startupDetail ? cleanStatusText(startupDetail) : ""
    const title = rawPhase.length > 0 ? rawPhase : `Starting ${loadingModelName}`
    const detail =
      rawDetail.length > 0
        ? rawDetail
        : rawPhase.length > 0
          ? `${loadingModelName} · ${engineLabel}`
          : `Loading local weights on ${engineLabel}`
    return ComposerStatusBanner(h, {
      key: "app-local-warmup",
      testId: "app-local-warmup-banner",
      ring: { state: "working" },
      title,
      detail
    })
  }

  // 2. Server startup failed (e.g., VRAM shortfall, OOM, corrupt weights) — visible before sending!
  if (serverState === "failed" && serverError) {
    const isVramIssue = /VRAM|GPU.*memory|out of memory/i.test(serverError)
    const moreItems = [
      { value: "reprobe", label: "Re-check GPU" },
      ...(opts.isLocalOnly ? [{ value: "signin", label: "Log in for Cloud" }] : []),
      { value: "settings", label: "Local models" }
    ]
    return ComposerStatusBanner(h, {
      key: "app-local-model-error-banner",
      testId: "app-local-model-error-banner",
      ring: { state: "semantic", tone: cloudFallbackAvailable ? "warn" : "alert" },
      title: cloudFallbackAvailable
        ? isVramIssue
          ? "GPU busy · Cloud"
          : "Local unavailable · Cloud"
        : isVramIssue
          ? "Low free GPU memory"
          : "Weights load failed",
      detail: serverError,
      action: Button(h, {
        color: "primary",
        variant: "solid",
        size: "xs",
        disabled: model.localModelActionBusy,
        attrs: { "data-testid": "app-local-error-retry-btn" },
        onClick: AppMsg.LocalModelClickedServerStart(),
        children: cloudFallbackAvailable ? "Retry local" : "Retry"
      }),
      more: MoreMenu(h, {
        key: "app-local-error-more",
        label: "More",
        align: "end",
        side: "top",
        disabled: model.localModelActionBusy,
        testId: "app-local-error-more",
        items: moreItems,
        onPick: (value) =>
          value === "reprobe"
            ? AppMsg.LocalModelClickedReprobeHardware()
            : value === "signin"
              ? AppMsg.RequestedSignInFromLocalOnly()
              : value === "settings"
                ? AppMsg.RequestedOpenLocalModelsSettings()
                : undefined
      })
    })
  }

  // 3. Proactive GPU VRAM contention detected by --probe-hw before any message is sent
  const hw = lm.hardware
  const hasVramContention =
    hw.probed &&
    serverState !== "ready" &&
    (hw.verdict === "LM_HW_VRAM_CONTENTION" ||
      hw.temporarilyBlocked === true ||
      Boolean(hw.devices?.some((d) => d.contentionWarning)))
  if (hasVramContention) {
    const moreItems = [
      ...(opts.isLocalOnly ? [{ value: "signin", label: "Log in for Cloud" }] : []),
      { value: "settings", label: "Local models" }
    ]
    return ComposerStatusBanner(h, {
      key: "app-local-vram-contention-banner",
      testId: "app-local-vram-contention-banner",
      ring: { state: "semantic", tone: cloudFallbackAvailable ? "warn" : "alert" },
      title: cloudFallbackAvailable ? "GPU busy · Cloud" : "Low free GPU memory",
      detail: formatContentionDetail(model),
      action: Button(h, {
        color: "primary",
        variant: "solid",
        size: "xs",
        disabled: model.localModelActionBusy,
        attrs: { "data-testid": "app-local-vram-reprobe-btn" },
        onClick: AppMsg.LocalModelClickedReprobeHardware(),
        children: "Re-check GPU"
      }),
      more: MoreMenu(h, {
        key: "app-local-vram-more",
        label: "More",
        align: "end",
        side: "top",
        disabled: model.localModelActionBusy,
        testId: "app-local-vram-more",
        items: moreItems,
        onPick: (value) =>
          value === "signin"
            ? AppMsg.RequestedSignInFromLocalOnly()
            : value === "settings"
              ? AppMsg.RequestedOpenLocalModelsSettings()
              : undefined
      })
    })
  }

  // 4. Active download / verification / pause
  const activeVariant = isQwen4Track
    ? (lm.qwen4
        ? lm.variants.find((v) => v.id === lm.qwen4?.activeVariantId) ?? null
        : lm.variants.find((v) => v.modelFamily === "qwen4-35b-a3b") ?? null)
    : (lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null)
  const dl = lm.download
  if (dl.phase === "downloading" || dl.phase === "verifying" || dl.phase === "paused") {
    const isCompanionDl =
      dl.variantId === "dspark-mtp" ||
      dl.variantId === "qwen4-mtp-q4km" ||
      dl.variantId === "qwen4-mmproj-bf16"
    if (opts.showLocalOnlyHomeWidget && !isCompanionDl) {
      return null
    }
    const dlLabel =
      dl.variantId === "dspark-mtp"
        ? "Fast Decode (DSpark)"
        : dl.variantId === "qwen4-mtp-q4km"
          ? "Qwen4 Turbo Decode (MTP)"
          : dl.variantId === "qwen4-mmproj-bf16"
            ? "Qwen4 Vision Encoder"
            : (lm.variants.find((v) => v.id === dl.variantId)?.name ??
                (isQwen4Track ? "Qwen4 35B-A3B" : "Inkling 2 Mini"))
    const pct =
      dl.phase === "verifying"
        ? Math.max(0, Math.min(100, Math.round(dl.verifyPct)))
        : Math.max(0, Math.min(100, Math.round(dl.pct)))
    const etaText = formatLocalEta(dl.etaSeconds)
    const detail =
      dl.phase === "verifying"
        ? `Verifying ${dlLabel}`
        : dl.phase === "paused"
          ? `${dlLabel} · ${formatLocalBytes(dl.downloadedBytes)} of ${formatLocalBytes(dl.totalBytes)}`
          : `${formatLocalSpeed(dl.bytesPerSec)}${etaText ? ` · ${etaText} left` : ""}`
    return ComposerStatusBanner(h, {
      key: "app-local-download-banner",
      testId: "app-local-download-banner",
      ring: dl.phase === "paused" ? { state: "idle" } : { state: "working" },
      title:
        dl.phase === "verifying"
          ? `Verifying ${pct}%`
          : dl.phase === "paused"
            ? `Paused ${pct}%`
            : `${dlLabel} ${pct}%`,
      detail,
      action:
        dl.phase === "downloading"
          ? isCompanionDl
            ? Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                attrs: { "data-testid": "app-local-composer-cancel-btn" },
                onClick: AppMsg.LocalModelClickedCancel(),
                children: "Cancel"
              })
            : Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                attrs: { "data-testid": "app-local-composer-pause-btn" },
                onClick: AppMsg.LocalModelClickedPause(),
                children: "Pause"
              })
          : dl.phase === "paused"
            ? Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                attrs: { "data-testid": "app-local-composer-resume-btn" },
                onClick: AppMsg.LocalModelClickedResume({
                  variantId: dl.variantId || activeVariant?.id
                }),
                children: "Resume"
              })
            : undefined,
      more: MoreMenu(h, {
        key: "app-local-composer-more",
        label: "More",
        align: "end",
        side: "top",
        testId: "app-local-composer-more",
        items: [{ value: "settings", label: "Local models" }],
        onPick: (value) =>
          value === "settings" ? AppMsg.RequestedOpenLocalModelsSettings() : undefined
      })
    })
  }

  // 5. Weights not installed / unsupported local hardware — visible before sending!
  const variantInstalled = isQwen4Track
    ? Boolean(lm.qwen4?.installed ?? activeVariant?.installed)
    : Boolean(activeVariant?.installed)
  if (activeVariant && !variantInstalled) {
    if (opts.showLocalOnlyHomeWidget || opts.suppressUnpromptedLocalSetup) return null
    const supported = isQwen4Track
      ? Boolean(lm.qwen4?.supported ?? lm.hardware.supported)
      : lm.hardware.supported
    const downloadError = model.localModelError ?? activeVariant.error ?? null
    return ComposerStatusBanner(h, {
      key: "app-local-download-banner",
      testId: "app-local-download-banner",
      ring: downloadError
        ? { state: "semantic", tone: "alert" }
        : supported
          ? { state: "idle" }
          : { state: "semantic", tone: cloudFallbackAvailable ? "warn" : "alert" },
      title: downloadError
        ? "Download failed"
        : cloudFallbackAvailable
          ? supported
            ? "Weights missing · Cloud"
            : "No GPU · Cloud"
          : supported
            ? `${activeVariant.name} · ${formatLocalBytes(activeVariant.expectedBytes)}`
            : "No local hardware",
      detail: downloadError
        ? downloadError
        : supported
          ? cloudFallbackAvailable
            ? `${activeVariant.name} (${formatLocalBytes(activeVariant.expectedBytes)})`
            : undefined
          : activeVariant.hardwareReason ||
            "Requires Apple Silicon (12+ GB) or NVIDIA GPU (8+ GB).",
      action: supported
        ? Button(h, {
            color: "primary",
            variant: "solid",
            size: "xs",
            disabled: model.localModelActionBusy,
            attrs: { "data-testid": "app-local-composer-download-btn" },
            onClick: AppMsg.LocalModelClickedDownload({
              variantId: activeVariant.id
            }),
            children: downloadError ? "Retry download" : "Download"
          })
        : Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: { "data-testid": "app-local-composer-settings-btn" },
            onClick: AppMsg.RequestedOpenLocalModelsSettings(),
            children: "Local models"
          }),
      more: MoreMenu(h, {
        key: "app-local-composer-more",
        label: "More",
        align: "end",
        side: "top",
        testId: "app-local-composer-more",
        items: [
          ...(opts.isLocalOnly ? [{ value: "signin", label: "Log in for Cloud" }] : []),
          { value: "settings", label: "Local models" }
        ],
        onPick: (value) =>
          value === "signin"
            ? AppMsg.RequestedSignInFromLocalOnly()
            : value === "settings"
              ? AppMsg.RequestedOpenLocalModelsSettings()
              : undefined
      })
    })
  }
  return null
}
