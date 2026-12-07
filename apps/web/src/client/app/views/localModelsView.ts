import { Html } from "effect/ui/html"
import { formatContextCompact } from "@openagentsinc/ui/ai"
import type { UiSlot } from "@openagentsinc/ui"
import { Button, MoreMenu } from "@openagentsinc/ui/primitives"
import { Input } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import { Switch } from "@openagentsinc/ui/primitives"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  SettingsSection
} from "@openagentsinc/ui/workbench"
import { SettingsRowAction } from "../../settings/settingsSections.ts"
import {
  type AppLocalModelHardware,
  type AppLocalModelSnapshot,
  type AppLocalModelVariant,
  type AppModel
} from "../schemas.ts"
import {
  formatContextK,
  formatLocalBytes,
  formatLocalEta,
  formatLocalHardwareSummary,
  formatLocalSpeed,
  formatPleMemorySplitSubtitle,
  formatServerEngineLabel,
  isAgentQModel,
  isPsionicQwen4Model
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import {
  buildQwen4ContextSelectItems,
  namedRing,
  renderQwen4CompanionRows
} from "./localModelsCompanions.ts"
import {
  formatDownloadSource,
  renderLocalModelSwarmKeyField,
  renderLocalModelSwarmRows
} from "./localModelsSwarmView.ts"

export { buildQwen4ContextSelectItems }

/** The id of the Local models Advanced fold in `settingsAdvancedOpen`. */
export const LOCAL_MODELS_ADVANCED_ID = "local-models"

/** `This Mac` on Apple silicon, else the GPU's short name. */
const hardwareShortName = (hw: AppLocalModelHardware): string => {
  if (hw.backend === "metal") return "This Mac"
  if (hw.backend === "cuda") {
    const short = hw.deviceName
      .replace(/^NVIDIA\s+/i, "")
      .replace(/^GeForce\s+/i, "")
      .trim()
    return short.length > 0 ? short : "This GPU"
  }
  return "This device"
}

/** Free GPU memory when the probe reports it, else the memory size. */
const hardwareMemoryLabel = (hw: AppLocalModelHardware): string | undefined => {
  const parts: Array<string> = []
  if (hw.devices && hw.devices.length > 1) parts.push(`${hw.devices.length} GPUs`)
  if (hw.gpuVramFreeMB !== undefined && hw.gpuVramFreeMB > 0) {
    parts.push(`${Math.round(hw.gpuVramFreeMB / 1024)} GB free`)
  } else if (hw.backend === "metal" && hw.systemRamGB > 0) {
    parts.push(`${hw.systemRamGB} GB memory`)
  } else if (hw.gpuVramTotalGB > 0) {
    parts.push(`${hw.gpuVramTotalGB} GB memory`)
  }
  return parts.length > 0 ? parts.join(" · ") : undefined
}

interface DownloadView {
  readonly downloading: boolean
  readonly verifying: boolean
  readonly paused: boolean
  readonly pct: number
  readonly label: string
}

/** Download state of one variant, from the variant and the shared download slot. */
const downloadView = (
  lm: AppLocalModelSnapshot,
  variant: AppLocalModelVariant | null,
  verifyingPrefix: string
): DownloadView => {
  const matches = variant !== null && lm.download.variantId === variant.id
  const downloading =
    variant?.state === "downloading" || (matches && lm.download.phase === "downloading")
  const verifying =
    variant?.state === "verifying" || (matches && lm.download.phase === "verifying")
  const paused =
    !downloading &&
    !verifying &&
    (variant?.state === "paused" || (matches && lm.download.phase === "paused"))
  const done = matches ? lm.download.downloadedBytes : (variant?.downloadedBytes ?? 0)
  const total = matches ? lm.download.totalBytes : (variant?.expectedBytes ?? 0)
  const pct = matches
    ? verifying
      ? lm.download.verifyPct
      : lm.download.pct
    : total > 0
      ? Math.min(100, Math.round((done / total) * 100))
      : 0
  const eta = matches ? formatLocalEta(lm.download.etaSeconds) : ""
  const label = verifying
    ? `${verifyingPrefix}… ${pct}%`
    : paused
      ? `Paused · ${formatLocalBytes(done)} / ${formatLocalBytes(total)} (${pct}%)`
      : `${formatLocalBytes(done)} / ${formatLocalBytes(total)} · ${formatLocalSpeed(lm.download.bytesPerSec)}${eta ? ` · ETA ${eta}` : ""}`
  return { downloading, verifying, paused, pct, label }
}

const ghostButton = (
  h: Html.H<AppMsg>,
  label: string,
  testId: string,
  onClick: AppMsg,
  disabled = false
) =>
  Button(h, {
    color: "secondary",
    variant: "ghost",
    size: "xs",
    disabled,
    attrs: { "data-testid": testId },
    onClick,
    children: label
  })

/** The accessible name of a row's `···` menu. */
const MORE_LABEL = "More"

/** A row's one primary action: a ghost text button, like every other row. */
const outlineButton = ghostButton

export const renderLocalModelsSettingsCard = (
  h: Html.H<AppMsg>,
  model: AppModel,
  lm: AppLocalModelSnapshot,
  slots: {
    /** A last row of the group, after the model rows. */
    readonly afterRows?: UiSlot<AppMsg> | undefined
  } = {}
) => {
  const hw = lm.hardware
  const busy = model.localModelActionBusy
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

  const ink = downloadView(lm, activeVariant, "Verifying SHA-256")
  const anyStoreDownloadActive =
    lm.download.phase === "downloading" || lm.download.phase === "verifying"

  const dsparkState = lm.dspark.state ?? (lm.dspark.installed ? "ready" : "not_installed")
  const dsparkDlActive = lm.download.variantId === "dspark-mtp"
  const dsparkDownloading =
    dsparkState === "downloading" || (dsparkDlActive && lm.download.phase === "downloading")
  const dsparkVerifying =
    dsparkState === "verifying" || (dsparkDlActive && lm.download.phase === "verifying")
  const dsparkBusy = dsparkDownloading || dsparkVerifying
  const dsparkActive = lm.dspark.active === true || lm.server.dsparkActive === true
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

  const activeError =
    model.localModelError ??
    activeVariant?.error ??
    activeQwen4Variant?.error ??
    lm.dspark.error ??
    q4?.mtp.error ??
    q4?.mmproj.error ??
    null

  const downloadDisabled =
    !hw.supported ||
    !activeVariant ||
    !activeVariant.supportedOnHardware ||
    activeVariant.isCustom ||
    anyStoreDownloadActive ||
    dsparkBusy ||
    busy
  const serverStartDisabled =
    !hw.supported ||
    !activeVariant ||
    !activeVariant.installed ||
    !activeVariant.supportedOnHardware ||
    busy

  const selectedIsQwen4 =
    isPsionicQwen4Model(model.selectedModel) || isAgentQModel(model.selectedModel)
  const calloutVariant = selectedIsQwen4 ? activeQwen4Variant : activeVariant
  const calloutInstalled = selectedIsQwen4
    ? Boolean(q4?.installed ?? activeQwen4Variant?.installed)
    : Boolean(activeVariant?.installed)
  const calloutModelTitle = selectedIsQwen4 ? "Qwen4 35B-A3B" : "Inkling 2 Mini"

  const contention = hw.verdict === "LM_HW_VRAM_CONTENTION" || hw.temporarilyBlocked === true
  const downloadSource = formatDownloadSource(lm.download)

  // ---------------------------------------------------------------------------
  // At rest: the hardware, then one row per model.
  // ---------------------------------------------------------------------------

  const hardwareRow = !hw.probed
    ? SettingsRow(h, {
        key: "app-local-model-hardware",
        ring: { state: "working" },
        label: "Checking hardware",
        testId: "app-local-model-hardware"
      })
    : SettingsRow(h, {
        key: "app-local-model-hardware",
        ring: hw.supported && !contention
          ? { state: "semantic", tone: "ok" }
          : contention || hw.verdict === "LM_HW_DRIVER_TOO_OLD"
            ? { state: "semantic", tone: "warn" }
            : {},
        pair: { primary: hardwareShortName(hw), muted: hardwareMemoryLabel(hw) },
        testId: "app-local-model-hardware",
        control: MoreMenu<AppMsg>(h, {
          key: "app-local-model-hardware-menu",
          label: MORE_LABEL,
          align: "end",
          disabled: busy,
          testId: "app-local-model-hardware-menu",
          items: [
            { value: "reprobe", label: "Recheck", testId: "app-local-model-reprobe-btn" }
          ],
          onPick: () => AppMsg.LocalModelClickedReprobeHardware()
        })
      })

  const serverRunning = lm.server.state === "ready" || lm.server.state === "starting"
  const inklingRow =
    inklingVariants.length > 0
      ? SettingsRow(h, {
          key: "app-local-model-variant-row",
          ring:
            activeVariant === null
              ? namedRing("idle", "Unavailable", "app-local-model-variant-badge")
              : activeVariant.state === "error" || lm.server.state === "failed"
                ? namedRing("alert", "Error", "app-local-model-variant-badge")
                : ink.downloading
                  ? namedRing("working", "Downloading", "app-local-model-variant-badge")
                  : ink.verifying
                    ? namedRing("working", "Verifying", "app-local-model-variant-badge")
                    : ink.paused
                      ? namedRing("warn", "Paused", "app-local-model-variant-badge")
                      : lm.server.state === "starting"
                        ? namedRing("working", "Loading", "app-local-model-variant-badge")
                        : activeVariant.state === "ready" || activeVariant.installed
                          ? namedRing("ok", "Ready", "app-local-model-variant-badge")
                          : hw.probed && !activeVariant.supportedOnHardware
                            ? namedRing("warn", "Low memory", "app-local-model-variant-badge")
                            : namedRing("idle", "Not downloaded", "app-local-model-variant-badge"),
          pair: {
            primary: "Inkling 2 Mini",
            muted: ink.downloading || ink.verifying || ink.paused
              ? `${ink.pct}%`
              : activeVariant?.installed
                ? "Local"
                : activeVariant !== null && activeVariant.expectedBytes > 0
                  ? formatLocalBytes(activeVariant.expectedBytes)
                  : undefined,
            testId: "app-local-model-cost-badge"
          },
          testId: "app-local-model-variant-row",
          control: ink.downloading
            ? ghostButton(h, "Pause", "app-local-model-pause-btn", AppMsg.LocalModelClickedPause())
            : ink.verifying
              ? undefined
              : ink.paused
                ? outlineButton(
                    h,
                    "Resume",
                    "app-local-model-resume-btn",
                    AppMsg.LocalModelClickedResume({ variantId: activeVariant?.id }),
                    anyStoreDownloadActive || dsparkBusy || busy
                  )
                : activeVariant?.installed
                  ? serverRunning
                    ? outlineButton(
                        h,
                        "Stop",
                        "app-local-model-server-stop",
                        AppMsg.LocalModelClickedServerStop(),
                        busy
                      )
                    : lm.server.state === "failed"
                      ? outlineButton(
                          h,
                          "Retry",
                          "app-local-model-server-retry",
                          AppMsg.LocalModelClickedServerRestart(),
                          serverStartDisabled
                        )
                      : outlineButton(
                          h,
                          "Start",
                          "app-local-model-server-start",
                          AppMsg.LocalModelClickedServerStart(),
                          serverStartDisabled
                        )
                  : activeVariant?.isCustom
                    ? outlineButton(
                        h,
                        "Import",
                        "app-local-model-import-primary-btn",
                        AppMsg.LocalModelClickedImportGguf(),
                        !hw.supported || busy
                      )
                    : outlineButton(
                        h,
                        "Download",
                        "app-local-model-download-btn",
                        AppMsg.LocalModelClickedDownload({ variantId: activeVariant?.id }),
                        downloadDisabled
                      )
        })
      : null

  const q4View = downloadView(lm, activeQwen4Variant, "Verifying Qwen4 SHA-256")
  const q4DownloadDisabled =
    !hw.supported ||
    !activeQwen4Variant ||
    !activeQwen4Variant.supportedOnHardware ||
    activeQwen4Variant.isCustom ||
    anyStoreDownloadActive ||
    busy
  const showQwen4 = q4 !== null && qwen4Variants.length > 0
  const qwen4Row = showQwen4
    ? SettingsRow(h, {
        key: "app-local-model-qwen4-section",
        ring:
          activeQwen4Variant === null
            ? namedRing("idle", "Unavailable", "app-local-model-qwen4-badge")
            : q4View.downloading
              ? namedRing("working", "Downloading", "app-local-model-qwen4-badge")
              : q4View.verifying
                ? namedRing("working", "Verifying", "app-local-model-qwen4-badge")
                : q4View.paused
                  ? namedRing("warn", "Paused", "app-local-model-qwen4-badge")
                  : activeQwen4Variant.state === "error"
                    ? namedRing("alert", "Error", "app-local-model-qwen4-badge")
                    : activeQwen4Variant.installed
                      ? q4.binaryAvailable
                        ? namedRing("ok", "Ready", "app-local-model-qwen4-badge")
                        : namedRing("warn", "Needs server", "app-local-model-qwen4-badge")
                      : !activeQwen4Variant.supportedOnHardware && hw.probed
                        ? namedRing("warn", "Low memory", "app-local-model-qwen4-badge")
                        : namedRing("idle", "Not downloaded", "app-local-model-qwen4-badge"),
        pair: {
          primary: "Qwen4 35B-A3B",
          muted: q4View.downloading || q4View.verifying || q4View.paused
            ? `${q4View.pct}%`
            : activeQwen4Variant?.installed
              ? "Local"
              : activeQwen4Variant !== null && activeQwen4Variant.expectedBytes > 0
                ? formatLocalBytes(activeQwen4Variant.expectedBytes)
                : undefined,
          testId: "app-local-model-qwen4-cost-badge"
        },
        testId: "app-local-model-qwen4-section",
        control: q4View.downloading
          ? ghostButton(h, "Pause", "app-local-model-qwen4-pause-btn", AppMsg.LocalModelClickedPause())
          : q4View.verifying
            ? undefined
            : q4View.paused
              ? outlineButton(
                  h,
                  "Resume",
                  "app-local-model-qwen4-resume-btn",
                  AppMsg.LocalModelClickedResume({ variantId: activeQwen4Variant?.id }),
                  anyStoreDownloadActive || busy
                )
              : activeQwen4Variant?.installed
                ? MoreMenu<AppMsg>(h, {
                    key: "app-local-model-qwen4-menu",
                    label: MORE_LABEL,
                    align: "end",
                    disabled: busy,
                    testId: "app-local-model-qwen4-menu",
                    items: [
                      {
                        value: "remove",
                        label: "Remove",
                        danger: true,
                        testId: "app-local-model-qwen4-delete-btn"
                      }
                    ],
                    onPick: () =>
                      AppMsg.LocalModelClickedDelete({ variantId: activeQwen4Variant.id })
                  })
                : activeQwen4Variant?.isCustom
                  ? outlineButton(
                      h,
                      "Import",
                      "app-local-model-qwen4-import-btn",
                      AppMsg.LocalModelClickedImportCustomVariant({
                        customVariantId: activeQwen4Variant.id
                      }),
                      !hw.supported || busy
                    )
                  : outlineButton(
                      h,
                      "Download",
                      "app-local-model-qwen4-download-btn",
                      AppMsg.LocalModelClickedDownload({ variantId: activeQwen4Variant?.id }),
                      q4DownloadDisabled
                    )
      })
    : null

  // ---------------------------------------------------------------------------
  // Notes under the rows: one sentence each, only when true.
  // ---------------------------------------------------------------------------

  const hardwareNote = !hw.probed
    ? null
    : contention
      ? SettingsNote(h, {
          text: "Low free GPU memory. Close GPU apps and retry.",
          testId: "app-local-model-vram-contention"
        })
      : !hw.supported
        ? SettingsNote(h, {
            text:
              hw.verdict === "LM_HW_DRIVER_TOO_OLD"
                ? "Update your GPU driver, then recheck."
                : hw.reason || "This device can't run local models.",
            testId: "app-local-model-unsupported"
          })
        : null

  const notes = [
    hardwareNote,
    lm.rollbackNotice
      ? SettingsNote(h, {
          text: "The update failed, so we kept your previous model.",
          tone: "alert",
          testId: "app-local-model-rollback-alert"
        })
      : null,
    lm.bootstrap &&
    lm.bootstrap.phase !== "idle" &&
    lm.bootstrap.phase !== "ready" &&
    lm.bootstrap.statusText
      ? SettingsNote(h, {
          text: lm.bootstrap.statusText,
          tone: lm.bootstrap.phase === "failed" ? "alert" : "muted",
          testId: "app-local-model-bootstrap-banner"
        })
      : null,
    model.localModelHighlight && calloutVariant && !calloutInstalled && hw.supported
      ? SettingsNote(h, {
          text: `Download ${calloutModelTitle} to run it here.`,
          testId: "app-local-model-download-callout"
        })
      : null,
    activeVariant && activeVariant.requiresHFToken && !lm.hfTokenConfigured && !activeVariant.installed
      ? SettingsNote(h, {
          text: "This model needs a Hugging Face token.",
          testId: "app-local-model-hf-notice"
        })
      : null,
    activeError !== null
      ? h.div
          .class("oa-settings-value")
          .attrs({ "data-testid": "app-local-model-error" })
          .children(
            SettingsNote(h, { text: activeError, tone: "alert" }),
            SettingsRowAction(h, {
              label: "Dismiss",
              onClick: AppMsg.LocalModelDismissedError()
            })
          )
      : null
  ]

  // ---------------------------------------------------------------------------
  // Advanced: every technical field, setting and secondary action.
  // ---------------------------------------------------------------------------

  const engineLabel = formatServerEngineLabel(lm.server.engine, hw.backend)
  const ctxLabel = formatContextK(lm.server.ctx ?? lm.effectiveContextTokens)
  const portSuffix = lm.server.port !== null ? ` · :${lm.server.port}` : ""
  const serverLabel =
    lm.server.state === "ready"
      ? `Running · ${engineLabel}${ctxLabel ? ` · ${ctxLabel}` : ""}${portSuffix}`
      : lm.server.state === "starting"
        ? "Loading model"
        : lm.server.state === "failed"
          ? "Error"
          : "Idle"
  const telemetry = lm.telemetry ?? null
  const telemetryLine =
    telemetry !== null
      ? `Last turn: ${telemetry.decodeTokPerSec.toFixed(1)} tok/s · ${Math.round(telemetry.cacheHitRate * 100)}% prefix cache hit · $0.00${telemetry.dsparkActive ? " · DSpark" : ""}`
      : null
  const freeDisk = hw.freeDiskBytes > 0 ? ` · ${formatLocalBytes(hw.freeDiskBytes)} disk free` : ""

  // The picker shows the file and its size. The row says the memory it needs.
  const fileItem = (v: AppLocalModelVariant) => {
    const sizeText = v.expectedBytes > 0 ? formatLocalBytes(v.expectedBytes) : "Local file"
    const readySuffix = v.installed ? " · Ready" : ""
    return { value: v.id, label: `${v.quantization || v.name} · ${sizeText}${readySuffix}` }
  }
  const variantItems = inklingVariants.map(fileItem)

  const progressRows = (
    view: DownloadView,
    prefix: string,
    sourceTestId: string,
    matches: boolean
  ) => [
    view.downloading || view.verifying || view.paused
      ? SettingsRow(h, {
          key: `${prefix}-progress`,
          ring: view.paused ? { state: "semantic", tone: "warn" } : { state: "working" },
          title: view.label,
          testId: `${prefix}-progress`,
          mainTestId: `${prefix}-progress-text`
        })
      : null,
    matches && downloadSource !== null
      ? SettingsRow(h, {
          key: sourceTestId,
          icon: "globe",
          title: downloadSource,
          mainTestId: sourceTestId
        })
      : null
  ]

  const inklingFoldRows =
    inklingVariants.length > 0
      ? [
          SettingsRow(h, {
            key: "app-local-model-variant",
            pair: {
              primary: "Inkling file",
              muted: activeVariant !== null
                ? `${activeVariant.minRamGB} GB Mac / ${activeVariant.minVramGB} GB CUDA`
                : undefined
            },
            control: Select(h, {
              key: "app-local-model-variant-select",
              props: {
                value: activeVariant?.id ?? lm.activeVariantId,
                items: variantItems,
                size: "xs",
                variant: "outline",
                disabled: ink.downloading || ink.verifying,
                ariaLabel: "Local model variant",
                testId: "app-local-model-variant-select"
              },
              onEmit: {
                Picked: ({ value }) => AppMsg.LocalModelSelectedVariant({ variantId: value })
              }
            })
          }),
          ...progressRows(
            ink,
            "app-local-model",
            "app-local-model-download-source-badge",
            activeVariant !== null && lm.download.variantId === activeVariant.id
          ),
          activeVariant &&
          hw.supported &&
          !activeVariant.supportedOnHardware &&
          activeVariant.hardwareReason.length > 0
            ? SettingsRow(h, {
                key: "app-local-model-hw-reason",
                ring: { state: "semantic", tone: "warn" },
                title: activeVariant.hardwareReason
              })
            : null,
          ink.downloading || ink.paused
            ? SettingsRow(h, {
                key: "app-local-model-cancel",
                label: "Inkling download",
                control: ghostButton(
                  h,
                  "Cancel",
                  "app-local-model-cancel-btn",
                  AppMsg.LocalModelClickedCancel(),
                  ink.paused && (anyStoreDownloadActive || dsparkBusy || busy)
                )
              })
            : null,
          activeVariant?.installed
            ? SettingsRow(h, {
                key: "app-local-model-files",
                label: "Inkling files",
                control: h.span.class("oa-settings-value").children(
                  ghostButton(
                    h,
                    "Verify",
                    "app-local-model-verify-btn",
                    AppMsg.LocalModelClickedVerify({ variantId: activeVariant.id }),
                    busy
                  ),
                  ghostButton(
                    h,
                    "Delete",
                    "app-local-model-delete-btn",
                    AppMsg.LocalModelClickedDelete({ variantId: activeVariant.id }),
                    busy
                  )
                )
              })
            : null,
          SettingsRow(h, {
            key: "app-local-model-dspark",
            ring: dsparkDownloading
              ? namedRing("working", "Downloading", "app-local-model-dspark-badge")
              : dsparkVerifying
                ? namedRing("working", "Verifying", "app-local-model-dspark-badge")
                : dsparkActive
                  ? namedRing("ok", "Active", "app-local-model-dspark-badge")
                  : lm.dspark.installed
                    ? lm.dspark.enabled
                      ? namedRing("ok", "Installed", "app-local-model-dspark-badge")
                      : namedRing("idle", "Installed (Off)", "app-local-model-dspark-badge")
                    : namedRing("idle", "Not installed", "app-local-model-dspark-badge"),
            pair: {
              primary: "DSpark fast decode",
              muted: formatLocalBytes(lm.dspark.expectedBytes ?? 635_801_416)
            },
            testId: "app-local-model-dspark",
            control: h.span.class("oa-settings-value").children(
              dsparkBusy
                ? ghostButton(
                    h,
                    "Cancel",
                    "app-local-model-dspark-cancel-btn",
                    AppMsg.LocalModelClickedCancel()
                  )
                : lm.dspark.installed
                  ? ghostButton(
                      h,
                      "Remove",
                      "app-local-model-dspark-remove-btn",
                      AppMsg.LocalModelClickedRemoveDspark(),
                      busy
                    )
                  : ghostButton(
                      h,
                      "Install",
                      "app-local-model-dspark-install-btn",
                      AppMsg.LocalModelClickedInstallDspark(),
                      !hw.supported || anyStoreDownloadActive || busy
                    ),
              Switch(h, {
                checked: lm.dspark.installed && lm.dspark.enabled,
                disabled: !hw.supported || busy || lm.server.state === "starting",
                ariaLabel: "Enable Fast Decode (DSpark)",
                testId: "app-local-model-dspark-switch",
                onCheckedChange: (checked) => AppMsg.LocalModelToggledDspark({ enabled: checked })
              })
            )
          }),
          dsparkBusy
            ? SettingsRow(h, {
                key: "app-local-model-dspark-progress",
                ring: { state: "working" },
                title: dsparkProgressLabel,
                testId: "app-local-model-dspark-progress",
                mainTestId: "app-local-model-dspark-progress-text"
              })
            : null
        ]
      : []

  const qwen4FoldRows = (() => {
    if (!showQwen4 || q4 === null) return []
    const q4VariantItems = qwen4Variants.map(fileItem)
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
    const memorySplit = `${pleSubtitleText}${
      activeQwen4Variant?.estimatedDeviceGiB !== undefined
        ? ` · Est. ${activeQwen4Variant.estimatedDeviceGiB.toFixed(1)} GiB GPU / ${(activeQwen4Variant.estimatedHostGiB ?? 0).toFixed(1)} GiB Host`
        : ""
    }${
      activeQwen4Variant?.measuredTokPerSec !== undefined
        ? ` · Verified ${Math.round(activeQwen4Variant.measuredTokPerSec)} tok/s${activeQwen4Variant.verifiedTools ? " · Tools" : ""}${activeQwen4Variant.verifiedVision ? " · Vision" : ""}`
        : ""
    }`
    const companionCommon = {
      lm,
      hwSupported: hw.supported,
      otherDownloadBusy: anyStoreDownloadActive,
      actionBusy: busy,
      qwen4ServerStarting: q4.server.state === "starting"
    }
    return [
      SettingsRow(h, {
        key: "app-local-model-qwen4-variant",
        label: "Qwen4 file",
        control: Select(h, {
          key: "app-local-model-qwen4-variant-select",
          props: {
            value: activeQwen4Variant?.id ?? q4.activeVariantId,
            items: q4VariantItems,
            size: "xs",
            variant: "outline",
            disabled: q4View.downloading || q4View.verifying,
            ariaLabel: "Qwen4 35B-A3B local model variant",
            testId: "app-local-model-qwen4-variant-select"
          },
          onEmit: {
            Picked: ({ value }) => AppMsg.LocalModelSelectedVariant({ variantId: value })
          }
        })
      }),
      SettingsRow(h, {
        key: "app-local-model-qwen4-memory-split",
        icon: "cpu",
        title: memorySplit,
        mainTestId: "app-local-model-qwen4-memory-split"
      }),
      activeQwen4Variant &&
      hw.supported &&
      !activeQwen4Variant.supportedOnHardware &&
      activeQwen4Variant.hardwareReason.length > 0
        ? SettingsRow(h, {
            key: "app-local-model-qwen4-hw-reason",
            ring: { state: "semantic", tone: "warn" },
            title: activeQwen4Variant.hardwareReason,
            mainTestId: "app-local-model-qwen4-hw-reason"
          })
        : null,
      ...progressRows(
        q4View,
        "app-local-model-qwen4",
        "app-local-model-qwen4-download-source-badge",
        activeQwen4Variant !== null && lm.download.variantId === activeQwen4Variant.id
      ),
      q4View.downloading || q4View.paused
        ? SettingsRow(h, {
            key: "app-local-model-qwen4-cancel",
            label: "Qwen4 download",
            control: ghostButton(
              h,
              "Cancel",
              "app-local-model-qwen4-cancel-btn",
              AppMsg.LocalModelClickedCancel(),
              q4View.paused && (anyStoreDownloadActive || busy)
            )
          })
        : null,
      activeQwen4Variant?.installed
        ? SettingsRow(h, {
            key: "app-local-model-qwen4-files",
            label: "Qwen4 files",
            control: h.span.class("oa-settings-value").children(
              ghostButton(
                h,
                "Test",
                "app-local-model-qwen4-qualify-btn",
                AppMsg.LocalModelClickedQualify({ variantId: activeQwen4Variant.id }),
                busy
              ),
              ghostButton(
                h,
                "Verify",
                "app-local-model-qwen4-verify-btn",
                AppMsg.LocalModelClickedVerify({ variantId: activeQwen4Variant.id }),
                busy
              )
            )
          })
        : null,
      ...renderQwen4CompanionRows(h, {
        ...companionCommon,
        companion: q4.mtp,
        companionId: "qwen4-mtp-q4km",
        testIdPrefix: "app-local-model-qwen4-mtp",
        label: "MTP turbo decode",
        switchAriaLabel: "Enable Qwen4 Turbo Decode (MTP)"
      }),
      ...renderQwen4CompanionRows(h, {
        ...companionCommon,
        companion: q4.mmproj,
        companionId: "qwen4-mmproj-bf16",
        testIdPrefix: "app-local-model-qwen4-mmproj",
        label: "Vision encoder",
        switchAriaLabel: "Enable Qwen4 Vision Encoder"
      }),
      SettingsRow(h, {
        key: "app-local-model-qwen4-ctx-row",
        pair: {
          primary: "Qwen4 context",
          muted: `max ${formatContextCompact(q4.maxContextTokens)}`
        },
        testId: "app-local-model-qwen4-ctx-row",
        control: Select(h, {
          key: "app-local-model-qwen4-ctx-select",
          props: {
            value: String(q4.contextTokens),
            items: buildQwen4ContextSelectItems(q4),
            size: "xs",
            variant: "outline",
            ariaLabel: "Qwen4 context window",
            testId: "app-local-model-qwen4-ctx-select"
          },
          onEmit: {
            Picked: ({ value }) => AppMsg.LocalModelSelectedQwen4Context({ value })
          }
        })
      })
    ]
  })()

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

  const advanced = SettingsAdvanced(h, {
    id: LOCAL_MODELS_ADVANCED_ID,
    openIds: model.settingsAdvancedOpen,
    onToggle: (id, open) => AppMsg.SettingsToggledAdvanced({ id, open }),
    testId: "app-local-model-advanced",
    rows: [
      hw.probed
        ? SettingsRow(h, {
            key: "app-local-model-hardware-detail",
            icon: "laptop",
            title: `${formatLocalHardwareSummary(hw)}${hw.driverVersion ? ` · Driver ${hw.driverVersion}` : ""}${freeDisk}`,
            mainTestId: "app-local-model-hardware-detail"
          })
        : null,
      hw.probed && (contention || !hw.supported) && hw.reason
        ? SettingsRow(h, {
            key: "app-local-model-hardware-reason",
            ring: { state: "semantic", tone: "warn" },
            title: hw.reason
          })
        : null,
      SettingsRow(h, {
        key: "app-local-model-server",
        ring: lm.server.state === "ready"
          ? { state: "semantic", tone: "ok" }
          : lm.server.state === "starting"
            ? { state: "working" }
            : lm.server.state === "failed"
              ? { state: "semantic", tone: "alert" }
              : {},
        pair: { primary: "Server", muted: serverLabel, testId: "app-local-model-server-badge" },
        testId: "app-local-model-server",
        control: h.span.class("oa-settings-value").children(
          serverRunning
            ? ghostButton(
                h,
                "Restart",
                "app-local-model-server-restart",
                AppMsg.LocalModelClickedServerRestart(),
                busy
              )
            : null,
          ghostButton(h, "Open log", "app-local-model-open-log", AppMsg.LocalModelClickedOpenLog())
        )
      }),
      lm.server.state === "failed" && lm.server.error
        ? SettingsRow(h, {
            key: "app-local-model-server-error",
            ring: { state: "semantic", tone: "alert" },
            title: lm.server.error,
            mainTestId: "app-local-model-server-error"
          })
        : null,
      telemetryLine !== null
        ? SettingsRow(h, {
            key: "app-local-model-telemetry",
            icon: "zap",
            title: telemetryLine,
            mainTestId: "app-local-model-telemetry"
          })
        : null,
      ...inklingFoldRows,
      ...qwen4FoldRows,
      SettingsRow(h, {
        key: "app-local-model-ctx",
        label: "Inkling context",
        control: Select(h, {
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
      }),
      SettingsRow(h, {
        key: "app-local-model-effort",
        label: "Reasoning effort",
        control: Select(h, {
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
      }),
      SettingsRow(h, {
        key: "app-local-model-prewarm",
        label: "Start with the app",
        hint: {
          id: "app-local-model-prewarm-hint",
          sentence: "Loads Inkling in the background when you pick a local model."
        },
        control: Switch(h, {
          checked: lm.prewarm,
          ariaLabel: "Prewarm local model server",
          testId: "app-local-model-prewarm-switch",
          onCheckedChange: (checked) => AppMsg.LocalModelToggledPrewarm({ enabled: checked })
        })
      }),
      ...renderLocalModelSwarmRows(h, swarm),
      SettingsRow(h, {
        key: "app-local-model-files-actions",
        label: "Model files",
        control: h.span.class("oa-settings-value").children(
          ghostButton(
            h,
            "Import .gguf",
            "app-local-model-import-btn",
            AppMsg.LocalModelClickedImportGguf(),
            busy
          ),
          ghostButton(h, "Show folder", "app-local-model-reveal-btn", AppMsg.LocalModelClickedRevealDir())
        )
      })
    ],
    children: [
      h.div.class("oa-settings-value").children(
        h.div.class("min-w-0 flex-1").children(
          Input(h, {
            type: "password",
            size: "xs",
            value: model.localModelHfTokenDraft,
            placeholder: lm.hfTokenConfigured ? "Token saved" : "Hugging Face token",
            ariaLabel: "Hugging Face token",
            testId: "app-local-model-hf-input",
            onInput: (value) => AppMsg.LocalModelHfTokenDraftChanged({ value })
          })
        ),
        lm.hfTokenConfigured
          ? h.span
              .class("oa-settings-note")
              .attrs({ "data-testid": "app-local-model-hf-saved-badge" })
              .children("Configured")
          : null,
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "xs",
          disabled: model.localModelHfTokenDraft.trim().length === 0 || busy,
          attrs: { "data-testid": "app-local-model-hf-save" },
          onClick: AppMsg.LocalModelClickedSaveHfToken(),
          children: "Save"
        }),
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          disabled: !lm.hfTokenConfigured || busy,
          attrs: { "data-testid": "app-local-model-hf-clear" },
          onClick: AppMsg.LocalModelClickedClearHfToken(),
          children: "Clear"
        })
      ),
      renderLocalModelSwarmKeyField(h, model, swarm)
    ]
  })

  const dict = model.dictation
  const dictSelectedInstalled =
    dict.modelId === "cohere-transcribe-2-2b" ? dict.bigInstalled : dict.nanoInstalled
  const dictDownloading = dict.status === "downloading"
  const dictationRow = SettingsRow(h, {
    key: "app-local-dictation-row",
    testId: "app-local-dictation-row",
    ring: dictDownloading
      ? namedRing("working", "Downloading", "app-local-dictation-badge")
      : dict.status === "error"
        ? namedRing("alert", "Error", "app-local-dictation-badge")
        : dictSelectedInstalled
          ? namedRing("ok", "Ready", "app-local-dictation-badge")
          : namedRing("idle", "Not downloaded", "app-local-dictation-badge"),
    pair: {
      primary: "Cohere Transcribe 2",
      muted: dictDownloading
        ? `${dict.downloadPercent ?? 0}%`
        : dictSelectedInstalled
          ? `${dict.modelId === "cohere-transcribe-2-2b" ? "2B" : "Nano 450M"} · ${dict.mode === "clean" ? "Clean" : "Verbatim"} · ${dict.language === "auto" ? "Auto" : dict.language.toUpperCase()}`
          : dict.modelId === "cohere-transcribe-2-2b"
            ? "4.29 GB"
            : "912 MB"
    },
    control: h.div.class("flex flex-wrap items-center gap-1.5").children(
      Select(h, {
        key: "app-dictation-model-select",
        props: {
          size: "xs",
          variant: "outline",
          ariaLabel: "Dictation model",
          testId: "app-dictation-model-select",
          value: dict.modelId,
          items: [
            {
              value: "cohere-transcribe-2-nano",
              label: dict.nanoInstalled ? "Nano · 450M (Installed)" : "Nano · 450M (912 MB)"
            },
            {
              value: "cohere-transcribe-2-2b",
              label: dict.bigInstalled ? "2B · High Accuracy (Installed)" : "2B · High Accuracy (4.29 GB)"
            }
          ]
        },
        onEmit: {
          Picked: ({ value }) => AppMsg.LocalDictationConfigChanged({ modelId: value })
        }
      }),
      Select(h, {
        key: "app-dictation-mode-select",
        props: {
          size: "xs",
          variant: "outline",
          ariaLabel: "Dictation mode",
          testId: "app-dictation-mode-select",
          value: dict.mode,
          items: [
            { value: "clean", label: "Clean" },
            { value: "verbatim", label: "Verbatim" }
          ]
        },
        onEmit: {
          Picked: ({ value }) =>
            AppMsg.LocalDictationConfigChanged({
              mode: value === "verbatim" ? "verbatim" : "clean"
            })
        }
      }),
      Select(h, {
        key: "app-dictation-lang-select",
        props: {
          size: "xs",
          variant: "outline",
          ariaLabel: "Dictation language",
          testId: "app-dictation-lang-select",
          value: dict.language,
          items: [
            { value: "auto", label: "Auto" },
            { value: "en", label: "English" },
            { value: "es", label: "Spanish" },
            { value: "fr", label: "French" },
            { value: "de", label: "German" },
            { value: "it", label: "Italian" },
            { value: "pt", label: "Portuguese" },
            { value: "nl", label: "Dutch" },
            { value: "pl", label: "Polish" },
            { value: "el", label: "Greek" },
            { value: "zh", label: "Chinese" },
            { value: "ja", label: "Japanese" },
            { value: "ko", label: "Korean" },
            { value: "vi", label: "Vietnamese" },
            { value: "ar", label: "Arabic" }
          ]
        },
        onEmit: {
          Picked: ({ value }) => AppMsg.LocalDictationConfigChanged({ language: value })
        }
      }),
      !dictSelectedInstalled
        ? Button(h, {
            color: "primary",
            variant: "solid",
            size: "xs",
            disabled: dictDownloading,
            attrs: { "data-testid": "app-dictation-download-btn" },
            onClick: AppMsg.LocalDictationDownloadRequested({ modelId: dict.modelId }),
            children: dictDownloading ? `${dict.downloadPercent ?? 0}%` : "Download"
          })
        : null
    )
  })

  return SettingsSection(h, {
    key: "app-settings-local-models",
    title: "Local models",
    testId: "app-settings-local-models",
    attrs: { "data-highlighted": model.localModelHighlight ? "true" : "false" },
    rows: [hardwareRow, inklingRow, qwen4Row, dictationRow],
    after: [slots.afterRows ?? null, ...notes, advanced]
  })
}

