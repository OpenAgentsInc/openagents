// Firm reason: 6 (Extracted Qwen4 companion row and context tier helpers for Local Models view #14360).
import { Html } from "effect/ui/html"
import { formatContextCompact } from "@openagentsinc/ui/ai"
import { Button, type RingGlyphOptions } from "@openagentsinc/ui/primitives"
import { Switch } from "@openagentsinc/ui/primitives"
import { SettingsRow } from "@openagentsinc/ui/workbench"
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

/** A status ring that names its state, so a test or a screen reader can read it. */
export const namedRing = (
  state: "ok" | "working" | "warn" | "alert" | "idle",
  label: string,
  testId?: string
): RingGlyphOptions => ({
  ...(state === "working"
    ? { state: "working" as const }
    : state === "idle"
      ? {}
      : { state: "semantic" as const, tone: state }),
  label,
  decorative: false,
  ...(testId !== undefined ? { testId } : {})
})

/**
 * A companion file of Qwen4 (turbo decode, vision) as fold rows: the row with
 * its ring, Install or Remove and its switch, then a progress line while busy.
 */
export const renderQwen4CompanionRows = (
  h: Html.H<AppMsg>,
  opts: {
    readonly companion: AppLocalModelCompanion
    readonly companionId: AppQwen4CompanionId
    readonly testIdPrefix: string
    /** At most 4 words. */
    readonly label: string
    readonly switchAriaLabel: string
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

  const ring = isDownloading
    ? namedRing("working", "Downloading", `${testIdPrefix}-badge`)
    : isVerifying
      ? namedRing("working", "Verifying", `${testIdPrefix}-badge`)
      : companion.active
        ? namedRing("ok", "Active", `${testIdPrefix}-badge`)
        : companion.installed
          ? companion.enabled
            ? namedRing("ok", "Installed", `${testIdPrefix}-badge`)
            : namedRing("idle", "Installed (Off)", `${testIdPrefix}-badge`)
          : companion.state === "error"
            ? namedRing("alert", "Error", `${testIdPrefix}-badge`)
            : namedRing("idle", "Not installed", `${testIdPrefix}-badge`)

  return [
    SettingsRow(h, {
      key: testIdPrefix,
      ring,
      pair: { primary: opts.label, muted: formatLocalBytes(companion.expectedBytes) },
      testId: testIdPrefix,
      control: h.span.class("oa-settings-value").children(
        isBusy
          ? Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": `${testIdPrefix}-cancel-btn` },
              onClick: AppMsg.LocalModelClickedCancel(),
              children: "Cancel"
            })
          : companion.installed
            ? Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: opts.actionBusy,
                attrs: { "data-testid": `${testIdPrefix}-remove-btn` },
                onClick: AppMsg.LocalModelClickedRemoveQwen4Companion({ companionId }),
                children: "Remove"
              })
            : Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: !opts.hwSupported || opts.otherDownloadBusy || opts.actionBusy,
                attrs: { "data-testid": `${testIdPrefix}-install-btn` },
                onClick: AppMsg.LocalModelClickedInstallQwen4Companion({ companionId }),
                children: "Install"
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
    }),
    isBusy
      ? SettingsRow(h, {
          key: `${testIdPrefix}-progress`,
          ring: { state: "working" },
          title: progressLabel,
          testId: `${testIdPrefix}-progress`,
          mainTestId: `${testIdPrefix}-progress-text`
        })
      : null
  ]
}
