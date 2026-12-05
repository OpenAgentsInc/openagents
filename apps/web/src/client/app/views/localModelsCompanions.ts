// Firm reason: 6 (Extracted Qwen4 companion row and context tier helpers for Local Models view #14360).
import { Html } from "effect/ui/html"
import { formatContextCompact } from "@openagentsinc/ui/ai"
import { Badge } from "@openagentsinc/ui/primitives"
import { Button } from "@openagentsinc/ui/primitives"
import { Icon, type IconName } from "@openagentsinc/ui/icons"
import { Switch } from "@openagentsinc/ui/primitives"
import {
  type AppLocalModelCompanion,
  type AppLocalModelQwen4,
  type AppLocalModelSnapshot,
  type AppQwen4CompanionId
} from "../schemas.ts"
import {
  formatLocalBytes,
  formatLocalEta,
  formatLocalSpeed
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"

const QWEN4_CTX_TIERS: ReadonlyArray<{ readonly tokens: number; readonly label: string }> = [
  { tokens: 32_768, label: "32K (32,768)" },
  { tokens: 65_536, label: "64K (65,536)" },
  { tokens: 131_072, label: "128K (131,072)" },
  { tokens: 262_144, label: "256K (262,144)" },
  { tokens: 1_048_576, label: "1M (1,048,576)" }
]

export const buildQwen4ContextSelectItems = (
  q4: Pick<AppLocalModelQwen4, "recommendedCtx" | "maxContextTokens" | "contextTokens">
): Array<{ readonly value: string; readonly label: string }> => {
  const autoCompact = formatContextCompact(q4.recommendedCtx) || "256K"
  const items: Array<{ readonly value: string; readonly label: string }> = [
    { value: "0", label: `Auto (${autoCompact})` }
  ]
  for (const tier of QWEN4_CTX_TIERS) {
    if (tier.tokens <= q4.maxContextTokens || tier.tokens === q4.contextTokens) {
      items.push({ value: String(tier.tokens), label: tier.label })
    }
  }
  return items
}

export const renderQwen4CompanionRow = (
  h: Html.H<AppMsg>,
  opts: {
    readonly companion: AppLocalModelCompanion
    readonly companionId: AppQwen4CompanionId
    readonly testIdPrefix: string
    readonly icon: IconName
    readonly title: string
    readonly installLabel: string
    readonly removeLabel: string
    readonly switchAriaLabel: string
    readonly activeCopy: string
    readonly installedCopy: string
    readonly installedOffCopy: string
    readonly notInstalledCopy: string
    readonly lm: AppLocalModelSnapshot
    readonly hwSupported: boolean
    readonly otherDownloadBusy: boolean
    readonly actionBusy: boolean
    readonly qwen4ServerStarting: boolean
  }
) => {
  const { companion, companionId, lm, testIdPrefix } = opts
  const dlMatches = lm.download.variantId === companionId
  const isDownloading =
    companion.state === "downloading" || (dlMatches && lm.download.phase === "downloading")
  const isVerifying =
    companion.state === "verifying" || (dlMatches && lm.download.phase === "verifying")
  const isBusy = isDownloading || isVerifying
  const downloadedBytes = dlMatches ? lm.download.downloadedBytes : companion.downloadedBytes
  const totalBytes = dlMatches && lm.download.totalBytes > 0
    ? lm.download.totalBytes
    : companion.expectedBytes
  const progressPct = isVerifying
    ? Math.max(0, Math.min(100, Math.round(dlMatches ? lm.download.verifyPct : companion.verifyPct)))
    : dlMatches
      ? Math.max(0, Math.min(100, Math.round(lm.download.pct)))
      : totalBytes > 0
        ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
        : 0
  const etaText = dlMatches ? formatLocalEta(lm.download.etaSeconds) : ""
  const progressLabel = isVerifying
    ? `Verifying ${companion.fileName} SHA-256… ${progressPct}%`
    : `${formatLocalBytes(downloadedBytes)} / ${formatLocalBytes(totalBytes)}${dlMatches && lm.download.bytesPerSec > 0 ? ` · ${formatLocalSpeed(lm.download.bytesPerSec)}` : ""}${etaText ? ` · ETA ${etaText}` : ""}`

  const badge: {
    readonly label: string
    readonly color: "secondary" | "success" | "warning" | "danger" | "info"
  } = isDownloading
    ? { label: "Downloading", color: "info" }
    : isVerifying
      ? { label: "Verifying", color: "info" }
      : companion.active
        ? { label: "Active", color: "success" }
        : companion.installed
          ? companion.enabled
            ? { label: "Installed", color: "success" }
            : { label: "Installed (Off)", color: "secondary" }
          : companion.state === "error"
            ? { label: "Error", color: "danger" }
            : { label: "Not installed", color: "secondary" }

  return h.div
    .key(testIdPrefix)
    .class("oa-app-local-dspark-row")
    .attrs({ "data-testid": testIdPrefix })
    .children(
      h.div.class("flex flex-col gap-1 min-w-0 flex-1").children(
        h.div.class("flex items-center gap-2 flex-wrap").children(
          Icon(h, { name: opts.icon, size: 13 }),
          h.span.class("text-xs font-medium text-primary").children(opts.title),
          Badge(h, {
            color: badge.color,
            variant: "soft",
            size: "sm",
            pill: true,
            attrs: { "data-testid": `${testIdPrefix}-badge` },
            children: badge.label
          })
        ),
        h.span.class("text-xs text-tertiary").children(
          companion.active
            ? opts.activeCopy
            : companion.installed
              ? companion.enabled
                ? opts.installedCopy
                : opts.installedOffCopy
              : opts.notInstalledCopy
        ),
        isBusy
          ? h.div
              .class("oa-app-local-progress")
              .attrs({ "data-testid": `${testIdPrefix}-progress` })
              .children(
                h.div
                  .class("oa-app-local-progress-track")
                  .attrs({
                    role: "progressbar",
                    "aria-valuemin": "0",
                    "aria-valuemax": "100",
                    "aria-valuenow": String(progressPct),
                    "aria-label": isVerifying
                      ? `${opts.title} verification progress`
                      : `${opts.title} download progress`
                  })
                  .children(
                    h.div
                      .class("oa-app-local-progress-fill")
                      .style({ width: `${progressPct}%` })
                  ),
                h.div
                  .class("oa-app-local-progress-meta")
                  .attrs({ "data-testid": `${testIdPrefix}-progress-text` })
                  .children(progressLabel)
              )
          : null
      ),
      h.div.class("flex items-center gap-2 shrink-0").children(
        isBusy
          ? Button(h, {
              color: "danger",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": `${testIdPrefix}-cancel-btn` },
              onClick: AppMsg.LocalModelClickedCancel(),
              children: "Cancel"
            })
          : companion.installed
            ? Button(h, {
                color: "danger",
                variant: "ghost",
                size: "xs",
                disabled: opts.actionBusy,
                attrs: { "data-testid": `${testIdPrefix}-remove-btn` },
                onClick: AppMsg.LocalModelClickedRemoveQwen4Companion({ companionId }),
                children: opts.removeLabel
              })
            : Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                disabled: !opts.hwSupported || opts.otherDownloadBusy || opts.actionBusy,
                attrs: { "data-testid": `${testIdPrefix}-install-btn` },
                onClick: AppMsg.LocalModelClickedInstallQwen4Companion({ companionId }),
                children: [Icon(h, { name: "download", size: 12 }), h.span(opts.installLabel)]
              }),
        Switch(h, {
          checked: companion.installed && companion.enabled,
          disabled: !opts.hwSupported || opts.actionBusy || opts.qwen4ServerStarting,
          ariaLabel: opts.switchAriaLabel,
          testId: `${testIdPrefix}-switch`,
          onCheckedChange: (checked) =>
            AppMsg.LocalModelToggledQwen4Companion({ companionId, enabled: checked })
        })
      )
    )
}
