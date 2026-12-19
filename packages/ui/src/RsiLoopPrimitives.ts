import { Option, Schema } from "effect"
import type { Html } from "effect/ui/html"
import { SurgeryScorecardDisplaySummary } from "@openagentsinc/shared/behavioral-surgery.ts"
import { Button, ButtonLink } from "./Button.ts"
import { Icon, type IconName } from "./Icon.ts"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"
import type { UiSlot } from "./types.ts"

/**
 * Darklit 4-Primitive RSI UI Primitives (`docs/rsi/MASTER_SPEC.md` §5 & §7.1,
 * `docs/audits/2026-12-08-ui-simplification-audit.md` §1 & §4):
 *
 * 1. `RsiOnboardingCalibrationCard` — inline Center Stream confirmation card
 *    after Day-Zero calibration (`Null`, `CV`, `Confirm 403` holdout, USD cap).
 * 2. `RsiPromotionReceiptCard` — quiet Center Stream receipt for verified
 *    Champion promotions or 4-tripwire USD budget pauses.
 * 3. `RsiChatInfoSection` — progressive-disclosure `<= 280px` right sidebar
 *    section (`loop === null` renders `null` / `0` DOM nodes).
 *
 * Strictly USD credits only (`1 USD = 1_000_000` integer USD-micros).
 */

export const RsiTargetKind = Schema.Literals([
  "codebase",
  "coding_agent",
  "psionic_inference",
  "support_ops",
  "company_operator",
  "browser_workflow",
  "model_surgery",
  "custom"
])
export type RsiTargetKind = typeof RsiTargetKind.Type

export const RsiLeverKind = Schema.Literals([
  "L-A_prompt_context",
  "L-B_skill_tool_recipe",
  "L-C_repo_code_harness",
  "L-D_operator_policy",
  "L-E_exact_authority_core",
  "L-F_sovereign_lora"
])
export type RsiLeverKind = typeof RsiLeverKind.Type

export const RsiLoopStatus = Schema.Literals([
  "draft",
  "calibrating",
  "ready",
  "active",
  "conserving_85",
  "paused_user",
  "paused_cutoff",
  "frozen_overfit_audit",
  "archived"
])
export type RsiLoopStatus = typeof RsiLoopStatus.Type

export const RsiConfidentialityTier = Schema.Literals([
  "standard_zdr",
  "hardened_os",
  "measured_bare_metal",
  "confidential_silicon",
  "local_enrolled_only"
])
export type RsiConfidentialityTier = typeof RsiConfidentialityTier.Type

export const RsiPromotedOutputKind = Schema.Literals([
  "pr",
  "skill",
  "lora",
  "policy",
  "recipe"
])
export type RsiPromotedOutputKind = typeof RsiPromotedOutputKind.Type

export const RsiPromotedOutputItem = Schema.Struct({
  id: Schema.String,
  kind: RsiPromotedOutputKind,
  label: Schema.String,
  deltaFormatted: Schema.optional(Schema.String),
  prNumber: Schema.optional(Schema.Number),
  sizeMiB: Schema.optional(Schema.Number),
  href: Schema.optional(Schema.String),
  experimentId: Schema.optional(Schema.String)
})
export type RsiPromotedOutputItem = typeof RsiPromotedOutputItem.Type

export const RsiActiveShiftInfo = Schema.Struct({
  rungLabel: Schema.String,
  experimentId: Schema.String,
  lever: Schema.optional(RsiLeverKind),
  summary: Schema.optional(Schema.String)
})
export type RsiActiveShiftInfo = typeof RsiActiveShiftInfo.Type

export const RsiChatInfoLoopSnapshot = Schema.Struct({
  loopId: Schema.String,
  title: Schema.String,
  status: RsiLoopStatus,
  metricLabel: Schema.optional(Schema.String),
  baselineFormatted: Schema.String,
  championFormatted: Schema.String,
  deltaFormatted: Schema.optional(Schema.String),
  promotionsCount: Schema.Number,
  totalRunsCount: Schema.Number,
  activeShift: Schema.optional(Schema.NullOr(RsiActiveShiftInfo)),
  spentUsdMicros: Schema.Number,
  monthlyCapUsdMicros: Schema.Number,
  promotedOutputs: Schema.Array(RsiPromotedOutputItem),
  lessonsCount: Schema.Number,
  activeSurgicalScorecard: Schema.optional(Schema.NullOr(SurgeryScorecardDisplaySummary))
})
export type RsiChatInfoLoopSnapshot = typeof RsiChatInfoLoopSnapshot.Type

const decodeSurgeryScorecardOption = Schema.decodeUnknownOption(SurgeryScorecardDisplaySummary)

export const extractSurgeryScorecardSummary = (
  rawObj: Readonly<Record<string, unknown>>
): SurgeryScorecardDisplaySummary | undefined => {
  for (const key of [
    "surgeryScorecard",
    "surgery_scorecard",
    "scorecardSummary",
    "scorecard_summary",
    "activeSurgicalScorecard",
    "active_surgical_scorecard"
  ]) {
    const candidate = rawObj[key]
    if (candidate !== undefined && candidate !== null) {
      const decoded = decodeSurgeryScorecardOption(candidate)
      if (Option.isSome(decoded)) return decoded.value
    }
  }
  return undefined
}

export type RsiBudgetMeterTier = "normal" | "warn_70" | "conserve_85" | "capped_100"

export interface RsiBudgetMeterState {
  readonly tier: RsiBudgetMeterTier
  readonly usageRatio: number
  readonly clampedPct: number
  readonly strokeVar: string
  readonly tierNote: string | null
}

export const DEFAULT_RSI_MONTHLY_CAP_PRESETS_MICROS = [
  10_000_000,
  25_000_000,
  50_000_000,
  200_000_000
] as const

export const DEFAULT_RSI_RESERVE_FLOOR_MICROS = 5_000_000

const USD_MICROS_PER_CENT = 10_000

export interface FormatRsiUsdOptions {
  readonly compactWholeDollars?: boolean | undefined
  readonly approx?: boolean | undefined
}

/**
 * Formats integer USD-micros (`1_000_000` = `$1.00`) strictly as USD currency.
 */
export const formatRsiUsdMicros = (
  micros: number,
  options?: FormatRsiUsdOptions | undefined
): string => {
  const safeMicros = Number.isFinite(micros) ? Math.max(0, Math.round(micros)) : 0
  const totalCents = Math.round(safeMicros / USD_MICROS_PER_CENT)
  const wholeDollars = Math.floor(totalCents / 100)
  const cents = totalCents % 100
  const prefix = options?.approx === true ? "~$" : "$"
  const formattedWhole = wholeDollars.toLocaleString("en-US")
  if (options?.compactWholeDollars === true && cents === 0) {
    return `${prefix}${formattedWhole}`
  }
  return `${prefix}${formattedWhole}.${String(cents).padStart(2, "0")}`
}

export const formatRsiPrLabel = (prNumber: number): string =>
  `PR #${Math.max(1, Math.trunc(prNumber))}`

export const formatRsiCvBps = (cvBps: number): string => {
  const safeBps = Number.isFinite(cvBps) ? Math.max(0, cvBps) : 0
  return `${(safeBps / 100).toFixed(1)}%`
}

export const formatRsiTemplateLabel = (
  targetKind: RsiTargetKind,
  customLabel?: string | undefined
): string => {
  const trimmed = customLabel?.trim()
  if (trimmed !== undefined && trimmed.length > 0) return trimmed
  switch (targetKind) {
    case "codebase":
      return "Repo Performance"
    case "coding_agent":
      return "PR Replay"
    case "psionic_inference":
      return "Psionic Inference"
    case "support_ops":
      return "Support Ops"
    case "company_operator":
      return "Operator Alignment"
    case "browser_workflow":
      return "Browser Workflow"
    case "model_surgery":
      return "Model Surgery"
    case "custom":
      return "Custom Scorer"
  }
}

export const formatRsiConfidentialityLabel = (tier: RsiConfidentialityTier): string => {
  switch (tier) {
    case "standard_zdr":
      return "Standard ZDR"
    case "hardened_os":
      return "Hardened OS"
    case "measured_bare_metal":
      return "Bare Metal"
    case "confidential_silicon":
      return "Confidential Silicon"
    case "local_enrolled_only":
      return "Local Host $0.00"
  }
}

export type RsiLeverShortCode = "L-A" | "L-B" | "L-C" | "L-D" | "L-E" | "L-F"

export const formatRsiLeverShortCode = (lever: RsiLeverKind): RsiLeverShortCode => {
  switch (lever) {
    case "L-A_prompt_context":
      return "L-A"
    case "L-B_skill_tool_recipe":
      return "L-B"
    case "L-C_repo_code_harness":
      return "L-C"
    case "L-D_operator_policy":
      return "L-D"
    case "L-E_exact_authority_core":
      return "L-E"
    case "L-F_sovereign_lora":
      return "L-F"
  }
}

export const formatRsiStatusLabel = (status: RsiLoopStatus): string => {
  switch (status) {
    case "active":
      return "Active"
    case "conserving_85":
      return "Conserving 85%"
    case "calibrating":
      return "Calibrating"
    case "ready":
      return "Ready"
    case "paused_user":
    case "paused_cutoff":
      return "Paused"
    case "frozen_overfit_audit":
      return "Audit Freeze"
    case "draft":
      return "Draft"
    case "archived":
      return "Archived"
  }
}

export const sanitizeRsiActionHref = (href?: string | null | undefined): string | undefined => {
  if (typeof href !== "string") return undefined
  const trimmed = href.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed
  if (/^https?:\/\/[^\s]+$/i.test(trimmed)) return trimmed
  return undefined
}

export const deriveRsiBudgetMeterState = (
  spentUsdMicros: number,
  monthlyCapUsdMicros: number,
  status?: RsiLoopStatus | undefined
): RsiBudgetMeterState => {
  const safeSpent = Number.isFinite(spentUsdMicros) ? Math.max(0, spentUsdMicros) : 0
  const safeCap = Number.isFinite(monthlyCapUsdMicros) ? Math.max(0, monthlyCapUsdMicros) : 0
  const usageRatio = safeCap > 0 ? safeSpent / safeCap : 0
  const clampedPct = Math.max(0, Math.min(100, usageRatio * 100))

  if (status === "paused_cutoff" || (safeCap > 0 && safeSpent >= safeCap)) {
    return {
      tier: "capped_100",
      usageRatio,
      clampedPct: status === "paused_cutoff" && safeCap === 0 ? 100 : Math.max(clampedPct, 100),
      strokeVar: "var(--oa-sem-alert)",
      tierNote: "100% cap reached"
    }
  }
  if (status === "conserving_85" || usageRatio >= 0.85) {
    return {
      tier: "conserve_85",
      usageRatio,
      clampedPct,
      strokeVar: "var(--oa-sem-warn)",
      tierNote: "85% cadence conserving"
    }
  }
  if (usageRatio >= 0.7) {
    return {
      tier: "warn_70",
      usageRatio,
      clampedPct,
      strokeVar: "var(--oa-sem-warn)",
      tierNote: "70% cap warning"
    }
  }
  return {
    tier: "normal",
    usageRatio,
    clampedPct,
    strokeVar: "var(--oa-ink-primary)",
    tierNote: null
  }
}

type RsiHandler<Msg, Args extends ReadonlyArray<never> = readonly []> =
  | Msg
  | ((...args: Args) => Msg | void | undefined)

const bindZeroArg = <Msg>(
  handler: RsiHandler<Msg> | undefined
): Msg | (() => Msg | undefined) | undefined => {
  if (handler === undefined) return undefined
  if (typeof handler === "function") {
    return () => {
      const out = (handler as () => Msg | void | undefined)()
      return out === undefined ? undefined : out
    }
  }
  return handler
}

const bindOneArg = <Msg, A>(
  handler: Msg | ((arg: A) => Msg | void | undefined) | undefined,
  arg: A
): Msg | (() => Msg | undefined) | undefined => {
  if (handler === undefined) return undefined
  if (typeof handler === "function") {
    return () => {
      const out = (handler as (value: A) => Msg | void | undefined)(arg)
      return out === undefined ? undefined : out
    }
  }
  return handler
}

const renderDarklitPill = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly key?: string | undefined
    readonly ring?: RingGlyphOptions | undefined
    readonly icon?: IconName | undefined
    readonly label?: string | undefined
    readonly value: string
    readonly testId?: string | undefined
    readonly ariaLabel?: string | undefined
  }
) => {
  const base = h.span
    .class(
      "inline-flex items-center gap-1.5 rounded-full border border-subtle bg-surface-elevated px-2.5 py-0.5 text-xs leading-4 tabular-nums"
    )
    .attrs({
      "data-testid": options.testId,
      "aria-label": options.ariaLabel
    })
    .children(
      options.ring !== undefined
        ? RingGlyph(h, { size: 10, decorative: true, ...options.ring })
        : null,
      options.icon !== undefined
        ? Icon(h, { name: options.icon, size: 14, className: "text-secondary" })
        : null,
      options.label !== undefined
        ? h.span.class("text-tertiary").children(options.label)
        : null,
      h.span.class("font-medium text-primary").children(options.value)
    )
  return options.key !== undefined ? base.key(options.key) : base
}

const renderMidDot = <Msg>(h: Html.H<Msg>, key: string) =>
  h.span.key(key).attrs({ "aria-hidden": "true" }).class("text-tertiary").children("·")

// =============================================================================
// 1. RsiOnboardingCalibrationCard (Center Stream Inline Confirmation Card)
// =============================================================================

export interface RsiOnboardingCalibrationCardOptions<Msg = never> {
  readonly loopId?: string | undefined
  readonly title: string
  readonly targetKind: RsiTargetKind
  readonly templateLabel?: string | undefined
  readonly baselineFormatted: string
  readonly cvBps: number
  readonly cvPassed?: boolean | undefined
  readonly nullProbePassed?: boolean | undefined
  readonly nullProbeLabel?: string | undefined
  readonly confirmHoldoutSealed?: boolean | undefined
  readonly holdoutLabel?: string | undefined
  readonly devCaseCount: number
  readonly confirmCaseCount: number
  readonly vaultCaseCount: number
  readonly estimatedCycleUsdMicros: number
  readonly selectedMonthlyCapUsdMicros: number
  readonly monthlyCapPresetsUsdMicros?: ReadonlyArray<number> | undefined
  readonly reserveFloorUsdMicros?: number | undefined
  readonly confidentialityTier: RsiConfidentialityTier
  readonly selectingCapMicros?: number | null | undefined
  readonly starting?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly onSelectCapMicros?: ((capMicros: number) => Msg | void | undefined) | undefined
  readonly onStartLoop?: Msg | ((selectedCapMicros: number) => Msg | void | undefined) | undefined
  readonly onAdjustInChat?: Msg | (() => Msg | void | undefined) | undefined
  readonly testId?: string | undefined
}

export const RsiOnboardingCalibrationCard = <Msg = never>(
  h: Html.H<Msg>,
  options: RsiOnboardingCalibrationCardOptions<Msg>
): UiSlot<Msg> => {
  const cvOk = options.cvPassed ?? true
  const nullOk = options.nullProbePassed ?? true
  const holdoutOk = options.confirmHoldoutSealed ?? true
  const allGatesGreen = cvOk && nullOk && holdoutOk

  const templateBadge = formatRsiTemplateLabel(options.targetKind, options.templateLabel)
  const cvText = `${formatRsiCvBps(options.cvBps)} ${cvOk ? "PASS" : "FAIL"}`
  const nullText = options.nullProbeLabel ?? (nullOk ? "Caught PASS" : "Failed")
  const holdoutText = options.holdoutLabel ?? (holdoutOk ? "Confirm 403 Sealed" : "Unsealed")
  const cycleCostText = formatRsiUsdMicros(options.estimatedCycleUsdMicros, { approx: true })

  const presets = options.monthlyCapPresetsUsdMicros ?? DEFAULT_RSI_MONTHLY_CAP_PRESETS_MICROS
  const selectedCap = Math.max(0, Math.round(options.selectedMonthlyCapUsdMicros))
  const isPresetSelected = presets.includes(selectedCap)
  const reserveFloorText = `${formatRsiUsdMicros(
    options.reserveFloorUsdMicros ?? DEFAULT_RSI_RESERVE_FLOOR_MICROS
  )} kept for chat`
  const confidentialityLabel = formatRsiConfidentialityLabel(options.confidentialityTier)
  const confidentialityRingTone =
    options.confidentialityTier === "standard_zdr" ? ("info" as const) : ("ok" as const)

  return h.section
    .attrs({
      role: "region",
      "aria-label": options.title,
      "data-testid": options.testId ?? "rsi-onboarding-calibration-card",
      "data-loop-id": options.loopId,
      "data-calibrated": allGatesGreen ? "true" : "false"
    })
    .class(
      "flex w-full max-w-[560px] flex-col gap-3 rounded-xl border border-default bg-surface-secondary p-3.5 text-[13px] leading-[18px]"
    )
    .children(
      // Header: Loop title + template pill + confidentiality posture pill
      h.header.class("flex flex-wrap items-center gap-2").children(
        RingGlyph(h, {
          size: 10,
          decorative: true,
          state: "semantic",
          tone: allGatesGreen ? "ok" : "alert"
        }),
        h.span
          .attrs({ "data-testid": "rsi-cal-title" })
          .class("font-medium text-primary")
          .children(options.title),
        renderDarklitPill(h, {
          value: templateBadge,
          testId: "rsi-cal-template-pill"
        }),
        renderDarklitPill(h, {
          icon: options.confidentialityTier === "local_enrolled_only" ? "laptop" : "shield",
          ring: { state: "semantic", tone: confidentialityRingTone },
          value: confidentialityLabel,
          testId: "rsi-cal-confidentiality-pill"
        })
      ),

      // Calibration verification pills: Baseline, CV, Null Probe, Holdout
      h.div
        .attrs({ "data-testid": "rsi-cal-gates" })
        .class("flex flex-wrap items-center gap-1.5")
        .children(
          renderDarklitPill(h, {
            key: "baseline",
            label: "Baseline",
            value: options.baselineFormatted,
            testId: "rsi-cal-pill-baseline"
          }),
          renderDarklitPill(h, {
            key: "cv",
            ring: { state: "semantic", tone: cvOk ? "ok" : "alert" },
            label: "CV",
            value: cvText,
            testId: "rsi-cal-pill-cv"
          }),
          renderDarklitPill(h, {
            key: "null-probe",
            ring: { state: "semantic", tone: nullOk ? "ok" : "alert" },
            label: "Null Probe",
            value: nullText,
            testId: "rsi-cal-pill-null"
          }),
          renderDarklitPill(h, {
            key: "holdout",
            ring: { state: "semantic", tone: holdoutOk ? "ok" : "alert" },
            label: "Holdout",
            value: holdoutText,
            testId: "rsi-cal-pill-holdout"
          })
        ),

      // Compact split breakdown & per-cycle USD estimate
      h.div
        .attrs({ "data-testid": "rsi-cal-splits" })
        .class("flex flex-wrap items-center gap-2 text-xs text-secondary tabular-nums")
        .children(
          h.span.children(`Dev ${Math.max(0, Math.trunc(options.devCaseCount))}`),
          renderMidDot(h, "dot-1"),
          h.span.children(`Confirm ${Math.max(0, Math.trunc(options.confirmCaseCount))}`),
          renderMidDot(h, "dot-2"),
          h.span.children(`Vault ${Math.max(0, Math.trunc(options.vaultCaseCount))}`),
          renderMidDot(h, "dot-3"),
          h.span
            .attrs({ "data-testid": "rsi-cal-cycle-cost" })
            .class("text-primary")
            .children(`Cycle ${cycleCostText}`)
        ),

      // Interactive monthly Cloud USD Credit cap selector + Reserve Floor note
      h.div
        .class(
          "flex flex-col gap-2 rounded-lg border border-subtle bg-surface-elevated px-3 py-2.5"
        )
        .children(
          h.div.class("flex flex-wrap items-center gap-2 text-xs tabular-nums").children(
            h.span
              .attrs({ "data-testid": "rsi-cal-cap-summary" })
              .class("font-medium text-primary")
              .children(`Monthly cap ${formatRsiUsdMicros(selectedCap)}`),
            renderMidDot(h, "dot-floor"),
            h.span
              .attrs({ "data-testid": "rsi-cal-reserve-floor" })
              .class("text-secondary")
              .children(reserveFloorText)
          ),
          h.div
            .attrs({
              role: "group",
              "aria-label": "Monthly credit cap",
              "data-testid": "rsi-cal-cap-selector"
            })
            .class("flex flex-wrap items-center gap-1.5")
            .children(
              ...presets.map((presetMicros) => {
                const wholeDollars = Math.round(presetMicros / 1_000_000)
                const isSelected = presetMicros === selectedCap
                const pillLabel = formatRsiUsdMicros(presetMicros, {
                  compactWholeDollars: true
                })
                return Button(h, {
                  key: `cap-${presetMicros}`,
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  pill: true,
                  selected: isSelected,
                  disabled: Boolean(options.disabled || options.starting),
                  loading: options.selectingCapMicros === presetMicros,
                  attrs: {
                    "aria-pressed": isSelected ? "true" : "false",
                    "data-cap-micros": String(presetMicros),
                    "data-testid": `rsi-cal-cap-${wholeDollars}`
                  },
                  onClick: bindOneArg(options.onSelectCapMicros, presetMicros),
                  children: h.span.class("tabular-nums").children(pillLabel)
                })
              }),
              !isPresetSelected
                ? Button(h, {
                    key: `cap-custom-${selectedCap}`,
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    pill: true,
                    selected: true,
                    disabled: Boolean(options.disabled || options.starting),
                    attrs: {
                      "aria-pressed": "true",
                      "data-cap-micros": String(selectedCap),
                      "data-testid": "rsi-cal-cap-custom"
                    },
                    onClick: bindOneArg(options.onSelectCapMicros, selectedCap),
                    children: h.span
                      .class("tabular-nums")
                      .children(formatRsiUsdMicros(selectedCap))
                  })
                : null
            )
        ),

      // Single solid primary CTA + subtle secondary chat action
      h.div.class("flex flex-wrap items-center gap-2 pt-0.5").children(
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "sm",
          disabled: Boolean(options.disabled || !allGatesGreen),
          loading: Boolean(options.starting),
          attrs: {
            "data-testid": "rsi-cal-start-btn"
          },
          onClick: bindOneArg(options.onStartLoop, selectedCap),
          children: options.starting ? "Starting" : "Start RSI Loop"
        }),
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "sm",
          disabled: Boolean(options.starting),
          attrs: {
            "data-testid": "rsi-cal-adjust-btn"
          },
          onClick: bindZeroArg(options.onAdjustInChat),
          children: "Adjust in chat"
        })
      )
    )
}

// =============================================================================
// 2. RsiPromotionReceiptCard (Quiet Center Stream Promotion / Cutoff Card)
// =============================================================================

export interface RsiPromotedReceiptOptions<Msg = never> {
  readonly kind: "promoted"
  readonly loopId: string
  readonly experimentId: string
  readonly title?: string | undefined
  readonly baselineFormatted: string
  readonly championFormatted: string
  readonly deltaFormatted: string
  readonly lever: RsiLeverKind
  readonly confirmPValueFormatted: string
  readonly regressionCount?: number | undefined
  readonly marginalSpendUsdMicros: number
  readonly prNumber?: number | undefined
  readonly actionLabel?: string | undefined
  readonly actionHref?: string | undefined
  readonly artifact?: RsiPromotedOutputItem | undefined
  readonly surgeryScorecard?: SurgeryScorecardDisplaySummary | undefined
  readonly onOpenArtifact?: ((artifact: RsiPromotedOutputItem) => Msg | void | undefined) | undefined
  readonly testId?: string | undefined
}

export type RsiCutoffReasonKind =
  | "monthly_cap"
  | "reserve_floor"
  | "credit_exhausted"
  | "failure_streak"

export interface RsiCutoffPausedReceiptOptions<Msg = never> {
  readonly kind: "cutoff_paused"
  readonly loopId: string
  readonly reasonKind: RsiCutoffReasonKind
  readonly thresholdUsdMicros?: number | undefined
  readonly reasonText?: string | undefined
  readonly totalGainsSummary: string
  readonly spentUsdMicros?: number | undefined
  readonly ctaKind?: "raise_cap" | "resume" | undefined
  readonly ctaLabel?: string | undefined
  readonly busy?: boolean | undefined
  readonly onRaiseCap?: Msg | ((loopId: string) => Msg | void | undefined) | undefined
  readonly onResume?: Msg | ((loopId: string) => Msg | void | undefined) | undefined
  readonly testId?: string | undefined
}

export type RsiPromotionReceiptCardOptions<Msg = never> =
  | RsiPromotedReceiptOptions<Msg>
  | RsiCutoffPausedReceiptOptions<Msg>

const formatCutoffReasonText = (
  reasonKind: RsiCutoffReasonKind,
  thresholdUsdMicros?: number | undefined
): string => {
  switch (reasonKind) {
    case "monthly_cap":
      return `Monthly ${formatRsiUsdMicros(thresholdUsdMicros ?? 40_000_000)} cap reached`
    case "reserve_floor":
      return `${formatRsiUsdMicros(
        thresholdUsdMicros ?? DEFAULT_RSI_RESERVE_FLOOR_MICROS
      )} reserve floor reached`
    case "credit_exhausted":
      return "Credits exhausted"
    case "failure_streak":
      return "Paused after verifier errors"
  }
}

const formatSignedScorecardPct = (delta: number): string => {
  const safe = Number.isFinite(delta) ? delta * 100 : 0
  const abs = Math.abs(safe).toFixed(1)
  if (safe < -0.04) return `−${abs}%`
  if (safe > 0.04) return `+${abs}%`
  return "0.0%"
}

export const SurgicalLoraScorecardStrip = <Msg = never>(
  h: Html.H<Msg>,
  scorecard: SurgeryScorecardDisplaySummary,
  options?: {
    readonly testId?: string | undefined
    readonly compact?: boolean | undefined
    readonly pillPrefix?: string | undefined
  }
): UiSlot<Msg> => {
  const prefix =
    options?.pillPrefix ?? (options?.compact === true ? "rsi-rail-surgery" : "rsi-surgery")
  const loopOk = scorecard.loopWatchCount === 0
  const gate7Text =
    scorecard.gate7 !== undefined
      ? `Elo +${Math.round(scorecard.gate7.eloGain)}`
      : scorecard.rsiConfirmGatePassed !== undefined
        ? scorecard.rsiConfirmGatePassed
          ? "Confirm PASS"
          : "Confirm FAIL"
        : null
  const gate7Ok =
    scorecard.gate7 !== undefined
      ? scorecard.gate7.passed
      : scorecard.rsiConfirmGatePassed !== false

  return h.div
    .attrs({
      "data-testid": options?.testId ?? `${prefix}-scorecard`,
      "data-verdict": scorecard.verdict
    })
    .class(
      "flex w-full flex-wrap items-center gap-1.5 rounded-lg border border-subtle bg-surface-elevated px-2.5 py-2 text-xs tabular-nums"
    )
    .children(
      renderDarklitPill(h, {
        key: "attn",
        ring: { state: "semantic", tone: "ok" },
        label: "Attention-only",
        value: `r=${scorecard.rank} · ${scorecard.nModules}m`,
        testId: `${prefix}-attn-pill`
      }),
      renderDarklitPill(h, {
        key: "reason",
        ring: { state: "semantic", tone: scorecard.reasonParityPass ? "ok" : "alert" },
        label: "ReasonParity",
        value: `${(scorecard.reasonParityExactAcc * 100).toFixed(1)}%`,
        testId: `${prefix}-reason-pill`
      }),
      renderDarklitPill(h, {
        key: "voice",
        ring: { state: "semantic", tone: scorecard.voiceParityPass ? "ok" : "alert" },
        label: "VoiceParity",
        value: `${(scorecard.voiceParityCleanRate * 100).toFixed(1)}%`,
        testId: `${prefix}-voice-pill`
      }),
      renderDarklitPill(h, {
        key: "simpleqa",
        label: "SimpleQA",
        value: formatSignedScorecardPct(scorecard.simpleqaHallucDelta),
        testId: `${prefix}-simpleqa-pill`
      }),
      renderDarklitPill(h, {
        key: "agentdojo",
        label: "AgentDojo",
        value: `${(scorecard.agentdojoAsr * 100).toFixed(1)}%`,
        testId: `${prefix}-agentdojo-pill`
      }),
      renderDarklitPill(h, {
        key: "kl",
        label: "KL",
        value: `${scorecard.klNats.toFixed(3)} nats`,
        testId: `${prefix}-kl-pill`
      }),
      renderDarklitPill(h, {
        key: "loopwatch",
        ring: { state: "semantic", tone: loopOk ? "ok" : "alert" },
        value: `WordLoopWatch: ${scorecard.loopWatchCount}`,
        testId: `${prefix}-loopwatch-pill`
      }),
      gate7Text !== null
        ? renderDarklitPill(h, {
            key: "gate7",
            ring: { state: "semantic", tone: gate7Ok ? "ok" : "alert" },
            label: "Gate 7",
            value: gate7Text,
            testId: `${prefix}-gate7-pill`
          })
        : null,
      scorecard.bep52InfohashV2 !== undefined
        ? renderDarklitPill(h, {
            key: "bep52",
            icon: "globe",
            label: "BEP 52",
            value: scorecard.bep52InfohashV2.slice(0, 8),
            testId: `${prefix}-bep52-pill`
          })
        : null,
      renderDarklitPill(h, {
        key: "sha256",
        icon: "cpu",
        label: "adapter_sha256",
        value: scorecard.adapterSha256.slice(0, 12),
        testId: `${prefix}-sha256-pill`
      })
    )
}

const adapterBaseName = (rawPath: string | null | undefined, fallback?: string): string => {
  const trimmed = (rawPath ?? "").trim()
  if (trimmed.length > 0) {
    const parts = trimmed.split(/[\\/]/).filter((p) => p.length > 0)
    if (parts.length > 0) return parts[parts.length - 1]!
  }
  return fallback && fallback.trim().length > 0 ? fallback.trim() : "surgical-attention-lora.gguf"
}

export interface ActiveSurgicalLoraDisplayOptions<Msg = never> {
  readonly scorecard: SurgeryScorecardDisplaySummary | null | undefined
  readonly activeLoraPath?: string | null | undefined
  readonly testId?: string | undefined
  readonly onInspect3d?: Msg | undefined
}

/**
 * Compact inline Gate 1–6 (`NIP-EVAL 3189`) scorecard strip rendered on the Desktop chat
 * composer bar whenever a verified `behavioral-surgery-v1` `--lora` adapter is active on
 * `OpenAgents · Local` (`psionic-qwen4-serve`). Strictly USD-only / zero crypto strings.
 */
export const ActiveSurgicalLoraComposerCard = <Msg = never>(
  h: Html.H<Msg>,
  options: ActiveSurgicalLoraDisplayOptions<Msg>
): UiSlot<Msg> => {
  const scorecard = options.scorecard
  if (scorecard === undefined || scorecard === null) {
    return null
  }
  const fileLabel = adapterBaseName(options.activeLoraPath, scorecard.adapterId)
  const testId = options.testId ?? "app-surgical-lora-banner"

  return h.div
    .key("active-surgical-lora-composer-card")
    .attrs({
      "data-testid": testId,
      "data-verdict": scorecard.verdict
    })
    .class(
      "mt-1.5 flex w-full flex-col gap-1.5 rounded-xl border border-subtle bg-surface-raised px-3 py-2 text-xs"
    )
    .children(
      h.div
        .class("flex flex-wrap items-center gap-2")
        .children(
          renderDarklitPill(h, {
            key: "surgical-status",
            ring: { state: "semantic", tone: scorecard.verdict === "pass" ? "ok" : "alert" },
            label: "Surgical LoRA",
            value: `NIP-EVAL 3189 ${scorecard.verdict.toUpperCase()}`,
            testId: `${testId}-verdict-pill`
          }),
          h.span
            .attrs({ "data-testid": `${testId}-adapter-name` })
            .class("min-w-0 truncate font-medium text-primary tabular-nums")
            .children(fileLabel),
          h.span
            .attrs({ "data-testid": `${testId}-base-pin` })
            .class("text-tertiary tabular-nums")
            .children(`base ${scorecard.baseModelSha256.slice(0, 12)}`),
          options.onInspect3d !== undefined
            ? h.button
                .key("surgical-inspect-3d")
                .attrs({
                  type: "button",
                  "data-testid": `${testId}-inspect-3d`
                })
                .class(
                  "ml-auto rounded-md border border-subtle bg-surface-base px-2 py-0.5 text-xs font-medium text-primary hover:border-default"
                )
                .on("click", () => options.onInspect3d!)
                .children("Inspect 3D")
            : null
        ),
      SurgicalLoraScorecardStrip(h, scorecard, {
        testId: `${testId}-scorecard`,
        compact: false,
        pillPrefix: testId
      })
    )
}

/**
 * Right-rail `ChatInfoSidebar` section surfacing the active verified `behavioral-surgery-v1`
 * `--lora` adapter and its signed `NIP-EVAL 3189` Gate 1–6 scorecard.
 */
export const ActiveSurgicalLoraSection = <Msg = never>(
  h: Html.H<Msg>,
  options: ActiveSurgicalLoraDisplayOptions
): UiSlot<Msg> => {
  const scorecard = options.scorecard
  if (scorecard === undefined || scorecard === null) {
    return null
  }
  const fileLabel = adapterBaseName(options.activeLoraPath, scorecard.adapterId)
  const testId = options.testId ?? "chat-info-surgical-lora-section"

  return h.section
    .key("chat-info-surgical-lora-section")
    .attrs({
      "aria-label": "Active Surgical LoRA",
      "data-testid": testId
    })
    .class("flex flex-col gap-2 border-b border-subtle px-3 py-3 text-xs")
    .children(
      h.div.class("flex items-center justify-between gap-2").children(
        h.span
          .class("truncate font-semibold text-primary")
          .children("Surgical LoRA"),
        renderDarklitPill(h, {
          key: "rail-surgical-verdict",
          ring: { state: "semantic", tone: scorecard.verdict === "pass" ? "ok" : "alert" },
          value: scorecard.verdict === "pass" ? "NIP-EVAL PASS" : scorecard.verdict.toUpperCase(),
          testId: `${testId}-verdict`
        })
      ),
      h.div
        .attrs({ "data-testid": `${testId}-adapter-file` })
        .class("truncate text-secondary tabular-nums")
        .children(fileLabel),
      SurgicalLoraScorecardStrip(h, scorecard, {
        testId: `${testId}-scorecard`,
        compact: true,
        pillPrefix: testId
      })
    )
}

export const RsiPromotionReceiptCard = <Msg = never>(
  h: Html.H<Msg>,
  options: RsiPromotionReceiptCardOptions<Msg>
): UiSlot<Msg> => {
  if (options.kind === "promoted") {
    const leverCode = formatRsiLeverShortCode(options.lever)
    const regressions = Math.max(0, Math.trunc(options.regressionCount ?? 0))
    const regressionText = regressions === 1 ? "1 regression" : `${regressions} regressions`
    const marginalUsd = formatRsiUsdMicros(options.marginalSpendUsdMicros)
    const trajectory = `${options.baselineFormatted} → ${options.championFormatted} (${options.deltaFormatted})`
    const safeHref = sanitizeRsiActionHref(options.actionHref ?? options.artifact?.href)
    const defaultLabel =
      options.prNumber !== undefined
        ? `Review ${formatRsiPrLabel(options.prNumber)}`
        : "Active"
    const ctaLabel = options.actionLabel ?? defaultLabel
    const fallbackArtifact: RsiPromotedOutputItem =
      options.artifact ?? {
        id: `out_${options.experimentId}`,
        kind: options.prNumber !== undefined ? "pr" : "skill",
        label:
          options.prNumber !== undefined
            ? formatRsiPrLabel(options.prNumber)
            : options.experimentId,
        deltaFormatted: options.deltaFormatted,
        ...(options.prNumber !== undefined ? { prNumber: options.prNumber } : {}),
        ...(safeHref !== undefined ? { href: safeHref } : {}),
        experimentId: options.experimentId
      }

    const actionNode =
      options.onOpenArtifact !== undefined
        ? Button(h, {
            color: "primary",
            variant: "solid",
            size: "xs",
            attrs: {
              "data-testid": "rsi-receipt-primary-action"
            },
            onClick: bindOneArg(options.onOpenArtifact, fallbackArtifact),
            children: ctaLabel
          })
        : safeHref !== undefined
          ? ButtonLink(h, {
              href: safeHref,
              external: /^https?:\/\//i.test(safeHref),
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: {
                "data-testid": "rsi-receipt-primary-action"
              },
              children: [
                h.span(ctaLabel),
                /^https?:\/\//i.test(safeHref)
                  ? Icon(h, { name: "arrow-up-right", size: 14 })
                  : null
              ]
            })
          : h.span
              .attrs({
                role: "status",
                "data-testid": "rsi-receipt-active-status"
              })
              .class("inline-flex shrink-0 items-center gap-1.5 text-xs text-secondary")
              .children(
                RingGlyph(h, { size: 10, state: "semantic", tone: "ok", decorative: true }),
                h.span(ctaLabel)
              )

    return h.section
      .attrs({
        role: "status",
        "aria-label": trajectory,
        "data-testid": options.testId ?? `rsi-promotion-receipt-${options.experimentId}`,
        "data-receipt-kind": "promoted",
        "data-lever": leverCode
      })
      .class(
        "flex w-full max-w-[560px] flex-wrap items-center gap-3 rounded-xl border border-default bg-surface-secondary px-3.5 py-2.5 text-[13px] leading-[18px]"
      )
      .children(
        h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
          h.div.class("flex flex-wrap items-center gap-2").children(
            RingGlyph(h, { size: 10, state: "semantic", tone: "ok", decorative: true }),
            h.span
              .attrs({ "data-testid": "rsi-receipt-trajectory" })
              .class("font-medium text-primary tabular-nums")
              .children(trajectory),
            renderDarklitPill(h, {
              value: leverCode,
              testId: "rsi-receipt-lever-pill",
              ariaLabel: `Lever ${leverCode}`
            }),
            options.title !== undefined && options.title.trim().length > 0
              ? h.span.class("truncate text-xs text-secondary").children(options.title)
              : null
          ),
          h.div.class("flex flex-wrap items-center gap-2 text-xs text-secondary tabular-nums").children(
            h.span
              .attrs({ "data-testid": "rsi-receipt-pvalue" })
              .children(`Confirm p = ${options.confirmPValueFormatted}`),
            renderMidDot(h, "dot-reg"),
            h.span.attrs({ "data-testid": "rsi-receipt-regressions" }).children(regressionText),
            renderMidDot(h, "dot-spend"),
            h.span
              .attrs({ "data-testid": "rsi-receipt-spend" })
              .class("text-primary")
              .children(marginalUsd)
          ),
          options.surgeryScorecard !== undefined
            ? SurgicalLoraScorecardStrip(h, options.surgeryScorecard, {
                testId: "rsi-surgery-scorecard"
              })
            : null
        ),
        actionNode
      )
  }

  // Variant: `kind === "cutoff_paused"`
  const reasonHeadline =
    options.reasonText ??
    formatCutoffReasonText(options.reasonKind, options.thresholdUsdMicros)
  const resolvedCtaKind =
    options.ctaKind ?? (options.reasonKind === "monthly_cap" ? "raise_cap" : "resume")
  const ctaLabel =
    options.ctaLabel ?? (resolvedCtaKind === "raise_cap" ? "Raise Cap" : "Resume")
  const ctaHandler =
    resolvedCtaKind === "raise_cap"
      ? (options.onRaiseCap ?? options.onResume)
      : (options.onResume ?? options.onRaiseCap)

  return h.section
    .attrs({
      role: "status",
      "aria-label": reasonHeadline,
      "data-testid": options.testId ?? `rsi-cutoff-receipt-${options.loopId}`,
      "data-receipt-kind": "cutoff_paused",
      "data-cutoff-reason": options.reasonKind
    })
    .class(
      "flex w-full max-w-[560px] flex-wrap items-center gap-3 rounded-xl border border-default bg-surface-secondary px-3.5 py-2.5 text-[13px] leading-[18px]"
    )
    .children(
      h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
        h.div.class("flex flex-wrap items-center gap-2").children(
          RingGlyph(h, { size: 10, state: "semantic", tone: "warn", decorative: true }),
          h.span
            .attrs({ "data-testid": "rsi-receipt-cutoff-reason" })
            .class("font-medium text-primary tabular-nums")
            .children(reasonHeadline),
          options.spentUsdMicros !== undefined
            ? renderDarklitPill(h, {
                value: formatRsiUsdMicros(options.spentUsdMicros),
                testId: "rsi-receipt-cutoff-spend"
              })
            : null
        ),
        h.span
          .attrs({ "data-testid": "rsi-receipt-cutoff-gains" })
          .class("truncate text-xs text-secondary tabular-nums")
          .children(options.totalGainsSummary)
      ),
      Button(h, {
        color: "primary",
        variant: "solid",
        size: "xs",
        disabled: Boolean(options.busy),
        loading: Boolean(options.busy),
        attrs: {
          "data-testid": "rsi-receipt-primary-action"
        },
        onClick: bindOneArg(ctaHandler, options.loopId),
        children: ctaLabel
      })
    )
}

// =============================================================================
// 3. RsiChatInfoSection (Progressive-Disclosure Right ChatInfoSidebar Section)
// =============================================================================

export interface RsiChatInfoSectionOptions<Msg = never> {
  readonly loop: RsiChatInfoLoopSnapshot | null | undefined
  readonly outputsExpanded?: boolean | undefined
  readonly togglingPause?: boolean | undefined
  readonly raisingCap?: boolean | undefined
  readonly onTogglePause?:
    | Msg
    | ((nextAction: "pause" | "resume", loopId: string) => Msg | void | undefined)
    | undefined
  readonly onRaiseCap?: Msg | ((loopId: string) => Msg | void | undefined) | undefined
  readonly onOpenArtifact?:
    | ((artifact: RsiPromotedOutputItem) => Msg | void | undefined)
    | undefined
  readonly onToggleOutputs?:
    | Msg
    | ((nextExpanded: boolean) => Msg | void | undefined)
    | undefined
  readonly testId?: string | undefined
}

const iconForPromotedOutput = (kind: RsiPromotedOutputKind): IconName => {
  switch (kind) {
    case "pr":
      return "git-pull-request"
    case "skill":
      return "sparkles"
    case "lora":
      return "cpu"
    case "policy":
      return "shield"
    case "recipe":
      return "globe"
  }
}

const ringForLoopStatus = (
  status: RsiLoopStatus,
  hasActiveShift: boolean
): RingGlyphOptions => {
  switch (status) {
    case "active":
      return hasActiveShift ? { state: "working" } : { state: "semantic", tone: "ok" }
    case "calibrating":
      return { state: "working" }
    case "conserving_85":
    case "frozen_overfit_audit":
      return { state: "semantic", tone: "warn" }
    case "paused_cutoff":
      return { state: "semantic", tone: "alert" }
    case "ready":
      return { state: "semantic", tone: "info" }
    case "archived":
      return { state: "idle", settled: true }
    case "draft":
    case "paused_user":
      return { state: "idle" }
  }
}

/**
 * Progressive-disclosure right-rail RSI telemetry section (`<= 280px`).
 * Returns `null` (`0` DOM nodes) when `options.loop` is `null` or `undefined`.
 */
export const RsiChatInfoSection = <Msg = never>(
  h: Html.H<Msg>,
  options: RsiChatInfoSectionOptions<Msg>
): UiSlot<Msg> => {
  const loop = options.loop
  if (loop === null || loop === undefined) return null

  const activeShift = loop.activeShift ?? null
  const isRunningLike =
    loop.status === "active" ||
    loop.status === "conserving_85" ||
    loop.status === "calibrating"
  const nextPauseAction: "pause" | "resume" = isRunningLike ? "pause" : "resume"
  const pauseBtnLabel = isRunningLike ? "Pause" : "Resume"
  const statusLabel = formatRsiStatusLabel(loop.status)
  const meter = deriveRsiBudgetMeterState(
    loop.spentUsdMicros,
    loop.monthlyCapUsdMicros,
    loop.status
  )
  const budgetReadout = `${formatRsiUsdMicros(loop.spentUsdMicros)} / ${formatRsiUsdMicros(
    loop.monthlyCapUsdMicros
  )}`
  const winsReadout = `${Math.max(0, Math.trunc(loop.promotionsCount))} wins / ${Math.max(
    0,
    Math.trunc(loop.totalRunsCount)
  )} runs`
  const outputsExpanded = options.outputsExpanded ?? true
  const hasOutputsOrLessons = loop.promotedOutputs.length > 0 || loop.lessonsCount > 0
  const showRaiseCapButton =
    (loop.status === "paused_cutoff" || meter.tier === "capped_100") &&
    options.onRaiseCap !== undefined

  const handleTogglePause: Msg | (() => Msg | undefined) | undefined =
    options.onTogglePause === undefined
      ? undefined
      : typeof options.onTogglePause === "function"
        ? () => {
            const out = (
              options.onTogglePause as (
                action: "pause" | "resume",
                loopId: string
              ) => Msg | void | undefined
            )(nextPauseAction, loop.loopId)
            return out === undefined ? undefined : out
          }
        : options.onTogglePause

  return h.section
    .attrs({
      role: "region",
      "aria-label": `RSI Loop ${statusLabel}`,
      "data-testid": options.testId ?? "rsi-chat-info-section",
      "data-loop-id": loop.loopId,
      "data-loop-status": loop.status
    })
    .class("flex w-full max-w-[280px] flex-col gap-2.5 py-2 text-xs leading-4")
    .children(
      // 1. Header: Status ring + "RSI Loop · Active" + 1-click Pause / Resume
      h.div.class("flex items-center gap-1.5").children(
        RingGlyph(h, {
          size: 10,
          decorative: true,
          ...ringForLoopStatus(loop.status, activeShift !== null)
        }),
        h.h3.class("m-0 text-xs font-medium leading-4 text-primary").children("RSI Loop"),
        renderMidDot(h, "dot-status"),
        h.span
          .attrs({ "data-testid": "rsi-rail-status-label" })
          .class("min-w-0 flex-1 truncate text-secondary")
          .children(statusLabel),
        loop.status !== "archived"
          ? Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              disabled: Boolean(options.togglingPause),
              loading: Boolean(options.togglingPause),
              attrs: {
                "data-testid": "rsi-rail-toggle-pause-btn",
                "aria-label": `${pauseBtnLabel} RSI loop`
              },
              onClick: handleTogglePause,
              children: pauseBtnLabel
            })
          : null
      ),

      // 2. Champion vs Baseline readout + promotions count
      h.div
        .class(
          "flex flex-col gap-1 rounded-lg border border-subtle bg-surface-secondary px-2.5 py-2 tabular-nums"
        )
        .children(
          loop.metricLabel !== undefined && loop.metricLabel.trim().length > 0
            ? h.span.class("truncate text-tertiary").children(loop.metricLabel)
            : null,
          h.div
            .attrs({ "data-testid": "rsi-rail-trajectory" })
            .class("flex flex-wrap items-baseline gap-1.5 text-[13px] leading-[18px]")
            .children(
              h.span
                .class("font-medium text-primary")
                .children(`${loop.baselineFormatted} → ${loop.championFormatted}`),
              loop.deltaFormatted !== undefined && loop.deltaFormatted.length > 0
                ? h.span.class("text-xs text-secondary").children(`(${loop.deltaFormatted})`)
                : null
            ),
          h.span
            .attrs({ "data-testid": "rsi-rail-promotions-count" })
            .class("text-secondary")
            .children(winsReadout)
        ),

      // 3. Active shift line (shown strictly when a shift is running)
      activeShift !== null
        ? h.div
            .attrs({ "data-testid": "rsi-rail-active-shift" })
            .class("flex flex-col gap-0.5 px-0.5")
            .children(
              h.div.class("flex items-center gap-1.5 text-primary tabular-nums").children(
                RingGlyph(h, { size: 10, state: "working", decorative: true }),
                h.span.class("truncate font-medium").children(activeShift.rungLabel),
                renderMidDot(h, "dot-shift"),
                h.span.class("shrink-0 text-secondary").children(activeShift.experimentId)
              ),
              activeShift.summary !== undefined && activeShift.summary.trim().length > 0
                ? h.span.class("truncate pl-4 text-tertiary").children(activeShift.summary)
                : null
            )
        : null,

      // 4. Compact Cloud USD Credit meter bar ($14.20 / $40.00) + semantic tier state
      h.div.class("flex flex-col gap-1.5").children(
        h.div.class("flex flex-wrap items-center gap-1.5 tabular-nums").children(
          h.span.class("text-tertiary").children("Cloud Credits"),
          h.span
            .attrs({ "data-testid": "rsi-rail-budget-readout" })
            .class("ml-auto font-medium text-primary")
            .children(budgetReadout)
        ),
        h.div
          .attrs({
            role: "progressbar",
            "aria-label": "Monthly RSI credit spend",
            "aria-valuemin": "0",
            "aria-valuemax": "100",
            "aria-valuenow": String(Math.round(meter.clampedPct)),
            "data-testid": "rsi-rail-budget-meter",
            "data-budget-tier": meter.tier
          })
          .class("h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated")
          .children(
            h.div
              .class("h-full rounded-full transition-all")
              .style({
                width: `${Math.max(meter.usageRatio > 0 ? 4 : 0, Math.round(meter.clampedPct))}%`,
                backgroundColor: meter.strokeVar
              })
          ),
        meter.tierNote !== null || showRaiseCapButton
          ? h.div.class("flex items-center gap-1.5").children(
              meter.tierNote !== null
                ? h.span
                    .attrs({ "data-testid": "rsi-rail-budget-tier-note" })
                    .class("min-w-0 flex-1 truncate text-secondary tabular-nums")
                    .children(meter.tierNote)
                : null,
              showRaiseCapButton
                ? Button(h, {
                    color: "primary",
                    variant: "outline",
                    size: "2xs",
                    disabled: Boolean(options.raisingCap),
                    loading: Boolean(options.raisingCap),
                    attrs: {
                      "data-testid": "rsi-rail-raise-cap-btn"
                    },
                    onClick: bindOneArg(options.onRaiseCap, loop.loopId),
                    children: "Raise Cap"
                  })
                : null
            )
          : null
      ),

      // 5. Inline Gate 1–7 Surgical LoRA Scorecard (shown when an L-F surgical adapter is active)
      loop.activeSurgicalScorecard !== undefined && loop.activeSurgicalScorecard !== null
        ? SurgicalLoraScorecardStrip(h, loop.activeSurgicalScorecard, {
            testId: "rsi-rail-surgery-scorecard",
            compact: true
          })
        : null,

      // 6. Collapsible/compact list of recent promoted outputs + lessons.md count
      hasOutputsOrLessons
        ? h.div
            .attrs({ "data-testid": "rsi-rail-outputs-section" })
            .class("flex flex-col gap-1 pt-0.5")
            .children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                className: "w-full justify-start px-1 -mx-1 text-tertiary",
                attrs: {
                  "aria-expanded": outputsExpanded ? "true" : "false",
                  "data-testid": "rsi-rail-outputs-toggle"
                },
                onClick: bindOneArg(options.onToggleOutputs, !outputsExpanded),
                children: [
                  h.span.class("font-medium").children("Outputs"),
                  Icon(h, {
                    name: outputsExpanded ? "chevron-down" : "chevron-right",
                    size: 14
                  })
                ]
              }),
              outputsExpanded
                ? h.div.class("flex flex-col gap-0.5").children(
                    ...loop.promotedOutputs.slice(0, 5).map((item) => {
                      const metaBadge =
                        item.kind === "lora" && item.sizeMiB !== undefined
                          ? `${Math.round(item.sizeMiB)} MiB`
                          : item.deltaFormatted
                      return Button(h, {
                        key: item.id,
                        color: "secondary",
                        variant: "ghost",
                        size: "xs",
                        className: "w-full justify-start px-1.5 -mx-1.5",
                        attrs: {
                          "data-testid": `rsi-rail-output-${item.id}`,
                          "data-output-kind": item.kind
                        },
                        onClick: bindOneArg(options.onOpenArtifact, item),
                        children: h.span
                          .class("flex w-full min-w-0 items-center gap-1.5 text-left")
                          .children(
                            Icon(h, {
                              name: iconForPromotedOutput(item.kind),
                              size: 14,
                              className: "shrink-0 text-tertiary"
                            }),
                            h.span
                              .class("min-w-0 flex-1 truncate text-left text-primary")
                              .children(item.label),
                            metaBadge !== undefined && metaBadge.length > 0
                              ? h.span
                                  .class("shrink-0 text-xs text-secondary tabular-nums")
                                  .children(metaBadge)
                              : null
                          )
                      })
                    }),
                    loop.lessonsCount > 0
                      ? h.div
                          .attrs({ "data-testid": "rsi-rail-lessons" })
                          .class("flex items-center gap-1.5 px-1.5 py-1 text-secondary tabular-nums")
                          .children(
                            Icon(h, {
                              name: "file-text",
                              size: 14,
                              className: "shrink-0 text-tertiary"
                            }),
                            h.span.class("min-w-0 flex-1 truncate").children("lessons.md"),
                            h.span
                              .class("shrink-0 text-tertiary")
                              .children(`${Math.trunc(loop.lessonsCount)} notes`)
                          )
                      : null
                  )
                : null
            )
        : null
    )
}
