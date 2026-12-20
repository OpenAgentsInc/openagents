import { Option, Schema } from "effect"
import type { Html } from "effect/ui/html"
import { resolveMessageActivity } from "@openagentsinc/shared/activity-fold.ts"
import {
  formatGoalVerificationSummary,
  type GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
import {
  extractMessageMcpApps,
  extractMessageMcpElicitations
} from "@openagentsinc/shared/mcp-chat-extract.ts"
import { extractMessageConnectorActions } from "@openagentsinc/shared/connector-chat-extract.ts"
import {
  extractChatControlCards,
  redactChatControlText
} from "@openagentsinc/shared/chat-control-tools.ts"
import { extractHtmlRenderBlocks } from "@openagentsinc/shared/preview.ts"
import { stripInternalCoordinatorPreamble } from "@openagentsinc/shared/project-chats.ts"
import {
  filterActivityItemsForMode,
  type ActivityLogDisplayMode
} from "@openagentsinc/shared/thread-hygiene.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import type { CapabilityProvenanceItem } from "@openagentsinc/shared/plugin-vnext.ts"
import { isMcpAppDisplayMode, type McpAppDisplayMode } from "@openagentsinc/shared/mcp-apps.ts"
import { ActionCard } from "./ActionCard.ts"
import { ActivityGroup } from "./ActivityGroup.ts"
import { SettingConfirmCard } from "./SettingConfirmCard.ts"
import { UserMessageContextChips } from "./ContextChip.ts"
import { HtmlRenderFrame } from "./HtmlRenderFrame.ts"
import { MessageAttachmentGallery } from "./ImageAttachments.ts"
import { McpAppFrame } from "./McpAppFrame.ts"
import { McpElicitationCard, type McpElicitationResolvedState } from "./McpElicitationCard.ts"
import {
  Message,
  MessageActions,
  MessageContent,
  MessageCopyAction,
  MessageError,
  MessageFooter,
  MessageInfoToggle,
  MessageLaneButton,
  renderCapabilityProvenancePills,
  WorkingRow
} from "./Message.ts"
import {
  MarkdownView,
  renderHighlightedTextNodes
} from "../primitives/index.ts"
import {
  DEFAULT_RSI_RESERVE_FLOOR_MICROS,
  extractSurgeryScorecardSummary,
  RsiConfidentialityTier,
  type RsiCutoffReasonKind,
  RsiLeverKind,
  RsiOnboardingCalibrationCard,
  type RsiOnboardingCalibrationCardOptions,
  type RsiPromotedOutputItem,
  RsiPromotionReceiptCard,
  type RsiPromotionReceiptCardOptions,
  RsiTargetKind,
  sanitizeRsiActionHref
} from "../RsiLoopPrimitives.ts"

export interface McpElicitationDecisionPayload {
  readonly messageId: string
  readonly requestKey: string
  readonly mode: "form" | "url" | "oauth"
  readonly action: "accept" | "decline" | "cancel"
  readonly contentJson?: string | undefined
  readonly connectorId?: string | undefined
  readonly toolName?: string | undefined
  readonly requestState?: string | undefined
  readonly toolArgumentsJson?: string | undefined
}

export interface McpAppToolCallPayload {
  readonly messageId: string
  readonly appId: string
  readonly connectorId?: string | undefined
  readonly toolName: string
  readonly argumentsJson: string
}

export interface McpAppMessagePayload {
  readonly messageId: string
  readonly appId: string
  readonly text: string
}

export interface McpAppOpenLinkPayload {
  readonly messageId: string
  readonly appId: string
  readonly url: string
}

export interface McpAppDisplayModePayload {
  readonly messageId: string
  readonly appId: string
  readonly mode: McpAppDisplayMode
}

export interface MessageRowOptions<Msg> {
  readonly projectId?: string | null | undefined
  readonly running?: boolean | undefined
  readonly theme?: "dark" | "light" | undefined
  readonly prevUserText?: string | undefined
  readonly infoText?: string | undefined
  readonly verification?: GoalVerificationReport | undefined
  readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
  readonly phase?: string | null | undefined
  readonly phaseDetail?: string | null | undefined
  readonly speakingMessageId?: string | null | undefined
  readonly resolvedMcpElicitations?: Readonly<Record<string, McpElicitationResolvedState>> | undefined
  readonly submittingMcpElicitationKey?: string | null | undefined
  readonly mcpElicitationErrors?: Readonly<Record<string, string>> | undefined
  readonly activityLogMode?: ActivityLogDisplayMode | undefined
  readonly findOpen?: boolean | undefined
  readonly findQuery?: string | undefined
  readonly findCaseSensitive?: boolean | undefined
  readonly hasFindMatch?: boolean | undefined
  readonly isActiveFindMatch?: boolean | undefined
  readonly activeFindOccurrenceIndex?: number | null | undefined
  readonly showUserAuthor?: boolean | undefined
  readonly currentAccountId?: string | null | undefined
  readonly roomMode?: boolean | undefined
  readonly onForkFromMessage?:
    | ((args: { readonly messageId: string; readonly turn: number }) => Msg)
    | undefined
  readonly onEditPrompt?: ((text: string) => Msg) | undefined
  readonly onRetryPrompt?: ((text: string) => Msg) | undefined
  readonly onToggleSpeak?: ((args: { readonly messageId: string; readonly text: string }) => Msg) | undefined
  readonly onMcpElicitationDecision?: ((payload: McpElicitationDecisionPayload) => Msg) | undefined
  readonly onMcpAppToolCall?: ((payload: McpAppToolCallPayload) => Msg) | undefined
  readonly onMcpAppMessage?: ((payload: McpAppMessagePayload) => Msg) | undefined
  readonly onMcpAppOpenLink?: ((payload: McpAppOpenLinkPayload) => Msg) | undefined
  readonly onMcpAppDisplayModeChange?: ((payload: McpAppDisplayModePayload) => Msg) | undefined
  readonly onSelectSubagent?: ((id: string) => Msg) | undefined
  readonly onStopSubagent?: ((id: string) => Msg) | undefined
  readonly onUndoSettingChange?:
    | ((args: {
        readonly messageId: string
        readonly id: string
        readonly key: string
        readonly setting: string
        readonly previousValue: string
        readonly previousRaw?: unknown
      }) => Msg)
    | undefined
  readonly onTriggerActionCard?:
    | ((args: {
        readonly messageId: string
        readonly id: string
        readonly kind: string
        readonly actionId: string
        readonly href: string | null
        readonly provider: string | null
      }) => Msg)
    | undefined
  readonly selectedRsiCapMicrosByLoopId?: Readonly<Record<string, number>> | undefined
  readonly selectingRsiCapMicrosByLoopId?: Readonly<Record<string, number | null>> | undefined
  readonly startingRsiLoopIds?: ReadonlyArray<string> | undefined
  readonly busyRsiLoopIds?: ReadonlyArray<string> | undefined
  readonly onSelectRsiCapMicros?:
    | ((args: {
        readonly messageId: string
        readonly loopId: string
        readonly capMicros: number
      }) => Msg)
    | undefined
  readonly onStartRsiLoop?:
    | ((args: {
        readonly messageId: string
        readonly loopId: string
        readonly selectedCapMicros: number
      }) => Msg)
    | undefined
  readonly onAdjustRsiInChat?:
    | ((args: {
        readonly messageId: string
        readonly loopId: string
      }) => Msg)
    | undefined
  readonly onOpenRsiArtifact?:
    | ((args: {
        readonly messageId: string
        readonly loopId: string
        readonly artifact: RsiPromotedOutputItem
      }) => Msg)
    | undefined
  readonly onRaiseRsiCap?:
    | ((args: {
        readonly messageId: string
        readonly loopId: string
      }) => Msg)
    | undefined
  readonly onResumeRsiLoop?:
    | ((args: {
        readonly messageId: string
        readonly loopId: string
      }) => Msg)
    | undefined
}

const RsiJsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeRsiJsonUnknownOption = Schema.decodeUnknownOption(RsiJsonUnknownSchema)
const decodeRsiTargetKindOption = Schema.decodeUnknownOption(RsiTargetKind)
const decodeRsiLeverKindOption = Schema.decodeUnknownOption(RsiLeverKind)
const decodeRsiConfidentialityOption = Schema.decodeUnknownOption(RsiConfidentialityTier)

const FENCED_RSI_CALIBRATION_RE = /```oa-rsi-calibration\s*\n([\s\S]*?)```/gi
const FENCED_RSI_PROMOTION_RE = /```oa-rsi-promotion\s*\n([\s\S]*?)```/gi

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const strField = (obj: Record<string, unknown>, ...keys: ReadonlyArray<string>): string | undefined => {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return redactChatControlText(val.trim())
    }
  }
  return undefined
}

const numField = (obj: Record<string, unknown>, ...keys: ReadonlyArray<string>): number | undefined => {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === "number" && Number.isFinite(val)) {
      return val
    }
  }
  return undefined
}

const boolField = (obj: Record<string, unknown>, ...keys: ReadonlyArray<string>): boolean | undefined => {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === "boolean") {
      return val
    }
  }
  return undefined
}

const decodeJsonRecordsFromOutput = (raw: string): ReadonlyArray<Record<string, unknown>> => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || !trimmed.includes("{")) return []
  const whole = decodeRsiJsonUnknownOption(trimmed)
  if (Option.isSome(whole) && isPlainRecord(whole.value)) {
    return [whole.value]
  }
  const records: Array<Record<string, unknown>> = []
  const lines = trimmed.split("\n")
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] ?? "").trim()
    if (!line.startsWith("{") || !line.endsWith("}")) continue
    const decoded = decodeRsiJsonUnknownOption(line)
    if (Option.isSome(decoded) && isPlainRecord(decoded.value)) {
      records.push(decoded.value)
    }
  }
  return records
}

const mergeEnvelopeRecord = (raw: Record<string, unknown>): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...raw }
  for (const nestedKey of ["loop", "budget", "benchmark", "data", "result", "receipt"]) {
    const sub = raw[nestedKey]
    if (isPlainRecord(sub)) {
      Object.assign(merged, sub)
      for (const deepKey of ["loop", "budget", "benchmark", "receipt"]) {
        const deep = sub[deepKey]
        if (isPlainRecord(deep)) {
          Object.assign(merged, deep)
        }
      }
    }
  }
  return merged
}

const formatBpsMetric = (bps: number, unitLabel?: string | undefined): string => {
  const safe = Number.isFinite(bps) ? bps : 0
  const unit = unitLabel?.trim() ?? ""
  if (unit === "ms" || unit === "p95_ms") {
    return `${(safe / 100).toFixed(1).replace(/\.0$/, "")} ms`
  }
  const pct = (safe / 100).toFixed(1).replace(/\.0$/, "")
  if (unit.length > 0 && !unit.includes("%") && unit.toLowerCase() !== "bps") {
    return `${pct}% ${unit}`
  }
  return `${pct}%`
}

const formatSignedDeltaBps = (deltaBps: number): string => {
  const safe = Number.isFinite(deltaBps) ? deltaBps : 0
  const absPct = (Math.abs(safe) / 100).toFixed(1).replace(/\.0$/, "")
  if (safe < 0) return `−${absPct}%`
  if (safe > 0) return `+${absPct}%`
  return "0%"
}

const formatMcNemarPValue = (p: number | undefined): string => {
  if (p === undefined || !Number.isFinite(p) || p < 0) return "0.01"
  if (p < 0.001) return "<0.001"
  return p.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")
}

const parsePrNumberFromRef = (ref: string | undefined): number | undefined => {
  if (!ref) return undefined
  const m = /(?:#|\/pull\/)(\d+)\b/i.exec(ref)
  if (!m?.[1]) return undefined
  const n = Number(m[1])
  return Number.isInteger(n) && n > 0 ? n : undefined
}

const normalizeCutoffReasonKind = (raw: string | undefined): RsiCutoffReasonKind => {
  const clean = (raw ?? "").trim().toLowerCase()
  if (clean.includes("floor") || clean === "reserve_floor") return "reserve_floor"
  if (clean.includes("exhaust") || clean.includes("credit")) return "credit_exhausted"
  if (clean.includes("fail") || clean.includes("streak")) return "failure_streak"
  return "monthly_cap"
}

export interface ExtractedRsiCalibrationItem {
  readonly key: string
  readonly loopId: string
  readonly card: Omit<
    RsiOnboardingCalibrationCardOptions<never>,
    "onSelectCapMicros" | "onStartLoop" | "onAdjustInChat" | "testId"
  >
}

export interface ExtractedRsiPromotionItem {
  readonly key: string
  readonly loopId: string
  readonly receipt:
    | Omit<
        Extract<RsiPromotionReceiptCardOptions<never>, { readonly kind: "promoted" }>,
        "onOpenArtifact" | "testId"
      >
    | Omit<
        Extract<RsiPromotionReceiptCardOptions<never>, { readonly kind: "cutoff_paused" }>,
        "onRaiseCap" | "onResume" | "testId"
      >
}

export interface ExtractedMessageRsiCards {
  readonly calibrations: ReadonlyArray<ExtractedRsiCalibrationItem>
  readonly promotions: ReadonlyArray<ExtractedRsiPromotionItem>
  readonly textWithoutBlocks: string
}

const tryBuildCalibrationCard = (
  rawObj: Record<string, unknown>,
  toolHint: string
): ExtractedRsiCalibrationItem | null => {
  const obj = mergeEnvelopeRecord(rawObj)
  const explicitCard = obj["_card"] === "rsi_calibration"
  const schemaMatch = obj["schema"] === "openagents.rsi.calibration.v1"
  const actionStr = `${toolHint} ${strField(obj, "action", "tool", "toolName") ?? ""}`.toLowerCase()
  const isCalibrateTool = actionStr.includes("openagents.rsi.calibrate")

  if (!explicitCard && !schemaMatch && !isCalibrateTool) return null

  const baselineFormattedDirect = strField(obj, "baselineFormatted", "baseline_formatted")
  const baselineBps = numField(obj, "baselineScoreBps", "baseline_score_bps")
  if (
    !explicitCard &&
    !schemaMatch &&
    baselineFormattedDirect === undefined &&
    baselineBps === undefined
  ) {
    return null
  }

  const loopId = strField(obj, "loopId", "loop_id") ?? "rsi_loop"
  const receiptId = strField(obj, "receiptId", "receipt_id") ?? loopId
  const slug = strField(obj, "slug")
  const title =
    strField(obj, "title", "loopTitle", "loop_title") ??
    (slug ? `RSI Loop · ${slug}` : "RSI Benchmark Calibration")
  const rawTarget = strField(obj, "targetKind", "target_kind")
  const targetDecoded = decodeRsiTargetKindOption(rawTarget)
  const targetKind = Option.isSome(targetDecoded) ? targetDecoded.value : "codebase"
  const templateLabel = strField(obj, "templateLabel", "template_label")
  const unitLabel = strField(obj, "unitLabel", "unit_label")
  const baselineFormatted =
    baselineFormattedDirect ?? formatBpsMetric(baselineBps ?? 0, unitLabel)

  const cvBps =
    numField(obj, "cvBps", "cv_bps", "baselineRepeatabilityCvBps", "baseline_repeatability_cv_bps") ?? 0
  const maxCvBps =
    numField(obj, "maxRepeatabilityCvBps", "max_repeatability_cv_bps") ?? 500
  const harnessErrors =
    numField(obj, "baselineHarnessErrors", "baseline_harness_errors") ?? 0
  const cvPassed =
    boolField(obj, "cvPassed", "cv_passed") ?? (cvBps <= maxCvBps && harnessErrors === 0)
  const nullProbePassed =
    boolField(
      obj,
      "nullProbePassed",
      "null_probe_passed",
      "nullProbeCaughtFailure",
      "null_probe_caught_failure"
    ) ?? true
  const nullProbeLabel = strField(obj, "nullProbeLabel", "null_probe_label")
  const confirmHoldoutSealed =
    boolField(
      obj,
      "confirmHoldoutSealed",
      "confirm_holdout_sealed",
      "confirmProtected403Verified",
      "confirm_protected_403_verified"
    ) ?? true
  const holdoutLabel = strField(obj, "holdoutLabel", "holdout_label")
  const devCaseCount = numField(obj, "devCaseCount", "dev_case_count") ?? 0
  const confirmCaseCount = numField(obj, "confirmCaseCount", "confirm_case_count") ?? 0
  const vaultCaseCount = numField(obj, "vaultCaseCount", "vault_case_count") ?? 0
  const estimatedCycleUsdMicros =
    numField(obj, "estimatedCycleUsdMicros", "estimated_cycle_usd_micros") ?? 500_000
  const selectedMonthlyCapUsdMicros =
    numField(
      obj,
      "selectedMonthlyCapUsdMicros",
      "monthlyCapUsdMicros",
      "monthly_cap_usd_micros"
    ) ?? 40_000_000
  const reserveFloorUsdMicros =
    numField(
      obj,
      "reserveFloorUsdMicros",
      "minAccountFloorUsdMicros",
      "min_account_floor_usd_micros"
    ) ?? DEFAULT_RSI_RESERVE_FLOOR_MICROS
  const rawConf = strField(obj, "confidentialityTier", "confidentiality_tier")
  const confDecoded = decodeRsiConfidentialityOption(rawConf)
  const confidentialityTier = Option.isSome(confDecoded) ? confDecoded.value : "standard_zdr"

  return {
    key: `${loopId}:${receiptId}`,
    loopId,
    card: {
      loopId,
      title,
      targetKind,
      ...(templateLabel !== undefined ? { templateLabel } : {}),
      baselineFormatted,
      cvBps,
      cvPassed,
      nullProbePassed,
      ...(nullProbeLabel !== undefined ? { nullProbeLabel } : {}),
      confirmHoldoutSealed,
      ...(holdoutLabel !== undefined ? { holdoutLabel } : {}),
      devCaseCount,
      confirmCaseCount,
      vaultCaseCount,
      estimatedCycleUsdMicros,
      selectedMonthlyCapUsdMicros,
      reserveFloorUsdMicros,
      confidentialityTier
    }
  }
}

const tryBuildPromotionCard = (
  rawObj: Record<string, unknown>,
  toolHint: string
): ExtractedRsiPromotionItem | null => {
  const obj = mergeEnvelopeRecord(rawObj)
  const explicitPromo = obj["_card"] === "rsi_promotion"
  const explicitCutoff = obj["_card"] === "rsi_cutoff"
  const schemaMatch = obj["schema"] === "openagents.rsi.promotion-receipt.v1"
  const actionStr = `${toolHint} ${strField(obj, "action", "tool", "toolName") ?? ""}`.toLowerCase()
  const isPromoteTool = actionStr.includes("openagents.rsi.promote_or_rollback")

  if (!explicitPromo && !explicitCutoff && !schemaMatch && !isPromoteTool) return null

  const loopId = strField(obj, "loopId", "loop_id") ?? "rsi_loop"
  const reason = strField(obj, "reason", "cutoffDecision", "cutoff_decision")
  const status = strField(obj, "status")
  const explicitKind = strField(obj, "kind")
  const isCutoff =
    explicitCutoff ||
    explicitKind === "cutoff_paused" ||
    reason === "cutoff_tripped" ||
    status === "paused_cutoff" ||
    (reason !== undefined && reason.startsWith("cutoff_"))

  if (isCutoff) {
    const reasonKind = normalizeCutoffReasonKind(
      strField(obj, "reasonKind", "reason_kind", "cutoffReason", "cutoff_reason") ?? reason
    )
    const thresholdUsdMicros = numField(
      obj,
      "thresholdUsdMicros",
      "threshold_usd_micros",
      "monthlyCapUsdMicros",
      "monthly_cap_usd_micros"
    )
    const spentUsdMicros = numField(obj, "spentUsdMicros", "spent_usd_micros")
    const reasonText = strField(obj, "reasonText", "reason_text")
    const totalGainsSummary =
      strField(obj, "totalGainsSummary", "total_gains_summary", "summary") ??
      "Paused safely with verified gains preserved"
    return {
      key: `cutoff:${loopId}:${reasonKind}`,
      loopId,
      receipt: {
        kind: "cutoff_paused",
        loopId,
        reasonKind,
        ...(thresholdUsdMicros !== undefined ? { thresholdUsdMicros } : {}),
        ...(reasonText !== undefined ? { reasonText } : {}),
        totalGainsSummary,
        ...(spentUsdMicros !== undefined ? { spentUsdMicros } : {})
      }
    }
  }

  const admitted = boolField(obj, "admitted", "promoted")
  const isPromoted =
    explicitPromo ||
    explicitKind === "promoted" ||
    admitted === true ||
    reason === "promoted" ||
    (admitted === undefined &&
      reason === undefined &&
      (strField(obj, "championFormatted", "champion_formatted") !== undefined ||
        numField(obj, "newChampionScoreBps", "new_champion_score_bps") !== undefined))

  if (!isPromoted) return null

  const experimentId =
    strField(obj, "experimentId", "experiment_id", "claimId", "claim_id", "promotionId", "promotion_id") ??
    "exp_1"
  const promotionId = strField(obj, "promotionId", "promotion_id") ?? experimentId
  const rawLever = strField(obj, "lever")
  const leverDecoded = decodeRsiLeverKindOption(rawLever)
  const lever = Option.isSome(leverDecoded) ? leverDecoded.value : "L-C_repo_code_harness"
  const unitLabel = strField(obj, "unitLabel", "unit_label")
  const prevBps = numField(obj, "previousScoreBps", "previous_score_bps", "baselineScoreBps")
  const nextBps = numField(obj, "newChampionScoreBps", "new_champion_score_bps", "championScoreBps")
  const deltaBps =
    numField(obj, "confirmDeltaBps", "confirm_delta_bps") ??
    (prevBps !== undefined && nextBps !== undefined ? nextBps - prevBps : 0)

  const baselineFormatted =
    strField(obj, "baselineFormatted", "baseline_formatted", "previousFormatted") ??
    formatBpsMetric(prevBps ?? 0, unitLabel)
  const championFormatted =
    strField(obj, "championFormatted", "champion_formatted", "newChampionFormatted") ??
    formatBpsMetric(nextBps ?? 0, unitLabel)
  const deltaFormatted =
    strField(obj, "deltaFormatted", "delta_formatted") ?? formatSignedDeltaBps(deltaBps)
  const confirmPValueFormatted =
    strField(obj, "confirmPValueFormatted", "confirm_p_value_formatted") ??
    formatMcNemarPValue(numField(obj, "pMcNemarOneSided", "p_mcnemar_one_sided"))
  const regressionCount =
    numField(obj, "regressionCount", "regression_count", "regressionsN10", "regressions_n10") ?? 0
  const marginalSpendUsdMicros =
    numField(obj, "marginalSpendUsdMicros", "marginal_spend_usd_micros", "spentUsdMicros", "spent_usd_micros") ??
    0
  const artifactRef = strField(obj, "promotedArtifactRef", "promoted_artifact_ref")
  const prNumber = numField(obj, "prNumber", "pr_number") ?? parsePrNumberFromRef(artifactRef)
  const actionHref = sanitizeRsiActionHref(
    strField(obj, "actionHref", "action_href", "promotedArtifactUrl") ?? artifactRef
  )
  const actionLabel = strField(obj, "actionLabel", "action_label")
  const title = strField(obj, "title", "hypothesisSummary", "hypothesis_summary")
  const surgeryScorecard = extractSurgeryScorecardSummary(obj)

  return {
    key: `promo:${loopId}:${promotionId}`,
    loopId,
    receipt: {
      kind: "promoted",
      loopId,
      experimentId,
      ...(title !== undefined ? { title } : {}),
      baselineFormatted,
      championFormatted,
      deltaFormatted,
      lever,
      confirmPValueFormatted,
      regressionCount,
      marginalSpendUsdMicros,
      ...(prNumber !== undefined ? { prNumber } : {}),
      ...(actionLabel !== undefined ? { actionLabel } : {}),
      ...(actionHref !== undefined ? { actionHref } : {}),
      ...(surgeryScorecard !== undefined ? { surgeryScorecard } : {})
    }
  }
}

/**
 * Extracts schema-validated inline RSI calibration and promotion/cutoff cards
 * from assistant tool/activity outputs and `oa-rsi-*` fenced blocks without
 * raw `JSON.parse`, `console.*`, or `Date.now()`.
 */
export const extractMessageRsiCards = (
  msg: ChatMessage,
  text: string
): ExtractedMessageRsiCards => {
  const calibrations: Array<ExtractedRsiCalibrationItem> = []
  const promotions: Array<ExtractedRsiPromotionItem> = []
  const seenCalKeys = new Set<string>()
  const seenPromoKeys = new Set<string>()

  const inspectRecord = (rec: Record<string, unknown>, toolHint: string) => {
    const cal = tryBuildCalibrationCard(rec, toolHint)
    if (cal !== null && !seenCalKeys.has(cal.key)) {
      seenCalKeys.add(cal.key)
      calibrations.push(cal)
    }
    const promo = tryBuildPromotionCard(rec, toolHint)
    if (promo !== null && !seenPromoKeys.has(promo.key)) {
      seenPromoKeys.add(promo.key)
      promotions.push(promo)
    }
  }

  for (const tool of msg.tools) {
    const hint = `${tool.command} ${tool.path}`
    if (!hint.toLowerCase().includes("rsi") && !tool.output.includes("rsi")) continue
    for (const rec of decodeJsonRecordsFromOutput(tool.output)) {
      inspectRecord(rec, hint)
    }
  }

  if (msg.activity) {
    for (const act of msg.activity) {
      if (act.kind !== "command" || typeof act.output !== "string") continue
      const hint = `${act.command ?? ""} ${act.path ?? ""} ${act.text ?? ""}`
      if (!hint.toLowerCase().includes("rsi") && !act.output.includes("rsi")) continue
      for (const rec of decodeJsonRecordsFromOutput(act.output)) {
        inspectRecord(rec, hint)
      }
    }
  }

  let cleaned = text
  if (cleaned.includes("oa-rsi-calibration")) {
    cleaned = cleaned.replace(FENCED_RSI_CALIBRATION_RE, (_full, body: string) => {
      for (const rec of decodeJsonRecordsFromOutput(body)) {
        inspectRecord({ _card: "rsi_calibration", ...rec }, "openagents.rsi.calibrate")
      }
      return ""
    })
  }
  if (cleaned.includes("oa-rsi-promotion")) {
    cleaned = cleaned.replace(FENCED_RSI_PROMOTION_RE, (_full, body: string) => {
      for (const rec of decodeJsonRecordsFromOutput(body)) {
        inspectRecord({ _card: "rsi_promotion", ...rec }, "openagents.rsi.promote_or_rollback")
      }
      return ""
    })
  }

  const normalizedText =
    cleaned === text ? text : cleaned.replace(/\n{3,}/g, "\n\n").trim()

  return {
    calibrations,
    promotions,
    textWithoutBlocks: normalizedText
  }
}

const NORMAL_TURN_ENDINGS = new Set([
  "finished",
  "end_turn",
  "stop",
  "completed",
  "complete",
  "done",
  "normal"
])

export const formatAbnormalEndingLabel = (ending: string | null | undefined): string | null => {
  const normalized = ending?.trim().toLowerCase() ?? ""
  if (normalized.length === 0 || NORMAL_TURN_ENDINGS.has(normalized)) return null
  if (normalized === "stopped" || normalized === "interrupted") return null
  if (normalized === "max_tokens" || normalized === "length") return "Reached token limit"
  if (normalized === "cancelled" || normalized === "canceled") return "Cancelled"
  if (normalized === "error" || normalized === "failed") return "Ended with error"
  if (normalized === "timeout" || normalized === "timed_out") return "Timed out"
  if (normalized === "content_filter" || normalized === "refusal") return "Response filtered"
  return ending!.trim()
}

const makeElicitationStateKey = (messageId: string, requestKey: string): string =>
  `${messageId}:${requestKey}`

const buildMcpAppResourceFetchUrl = (
  projectId: string | null | undefined,
  connectorId: string | undefined,
  resourceUri: string
): string | undefined => {
  const pid = projectId?.trim() ?? ""
  const cid = connectorId?.trim() ?? ""
  const uri = resourceUri.trim()
  if (pid.length === 0 || cid.length === 0 || uri.length === 0) return undefined
  return `/api/projects/${encodeURIComponent(pid)}/mcp/resource?connectorId=${encodeURIComponent(cid)}&uri=${encodeURIComponent(uri)}`
}

/**
 * One message in a thread.
 * - User turn: plain text at the left edge in primary ink. In a shared thread
 *   the author's name comes first in muted ink.
 * - Assistant turn: the turn's steps as an execution rail, then inline MCP
 *   apps and sign-in cards, then the reply in body ink.
 * - Copy, retry, fork and the rest sit behind one `···`.
 * - An interrupted turn shows a coral ring, one line and Retry.
 */
export const renderMessageRow = <Msg>(
  h: Html.H<Msg>,
  msg: ChatMessage,
  options?: MessageRowOptions<Msg>
) => {
  const isRunning = Boolean(options?.running)

  if (msg.role === "user") {
    const attachments = msg.attachments ?? []
    const hasAttachments = attachments.length > 0
    const contextChips = msg.contextChips ?? []
    const fileAttachments = msg.fileAttachments ?? []
    const hasRichContext = contextChips.length > 0 || fileAttachments.length > 0
    const displayUserText = stripInternalCoordinatorPreamble(msg.text)
    const hasText = displayUserText.trim().length > 0
    const activeHighlightQuery =
      options?.findOpen && options.findQuery && options.findQuery.trim().length > 0
        ? options.findQuery
        : ""
    const author = options?.showUserAuthor || options?.roomMode ? msg.author : undefined
    const isCurrentUser =
      author !== undefined &&
      typeof options?.currentAccountId === "string" &&
      options.currentAccountId.length > 0 &&
      options.currentAccountId === author.accountId

    const senderName = author
      ? isCurrentUser
        ? `${author.name} (you)`
        : author.name
      : options?.roomMode
        ? "You"
        : undefined
    const mentionParts = options?.roomMode
      ? displayUserText.split(/(@[A-Za-z0-9._-]+)/g)
      : [displayUserText]
    const userActions = [
      !isRunning && options?.onEditPrompt && hasText
        ? MessageLaneButton(h, {
            icon: "square-pen",
            label: "Edit & resend",
            title: "Edit & resend",
            onClick: options.onEditPrompt(displayUserText)
          })
        : null,
      hasText
        ? MessageCopyAction(h, {
            key: `copy-u-${msg.id}`,
            text: displayUserText,
            ariaLabel: "Copy message"
          })
        : null
    ]
    // One form for every thread: plain text at the left edge. In a shared
    // thread the author's name stacks cleanly above the text in muted micro ink.
    return Message(h, {
      align: "start",
      attrs: {
        "data-role": "user",
        "data-room-mode": options?.roomMode ? "true" : undefined,
        "data-msg-id": msg.id,
        "data-find-match": options?.hasFindMatch ? "true" : undefined,
        "data-find-active-match": options?.isActiveFindMatch ? "true" : undefined
      }
    }).children(
      MessageContent(h).children(
        hasRichContext
          ? UserMessageContextChips(h, {
              chips: contextChips,
              fileAttachments
            })
          : null,
        hasAttachments
          ? MessageAttachmentGallery(h, {
              key: `att-${msg.id}`,
              props: { attachments: [...attachments] }
            })
          : null,
        hasText || senderName !== undefined
          ? h.div.attrs({ "data-slot": "message-user-body" }).children(
              senderName !== undefined
                ? h.div
                    .attrs({
                      "data-slot": "message-author",
                      "data-testid": "user-message-author",
                      "data-author-id": author?.accountId
                    })
                    .children(senderName)
                : null,
              hasText
                ? h.p.attrs({ "data-slot": "message-text" }).children(
                    ...(activeHighlightQuery.length > 0
                      ? renderHighlightedTextNodes(h, displayUserText, {
                          query: activeHighlightQuery,
                          caseSensitive: options?.findCaseSensitive,
                          activeOccurrenceIndex: options?.isActiveFindMatch
                            ? options?.activeFindOccurrenceIndex
                            : null
                        })
                      : mentionParts.map((part) =>
                          options?.roomMode && part.startsWith("@") && part.length > 1
                            ? h.span.attrs({ "data-slot": "message-mention" }).children(part)
                            : part
                        ))
                  )
                : null
            )
          : null,
        userActions.some((action) => action !== null)
          ? MessageFooter(h, { align: "start" }).children(
              MessageActions(h, { children: userActions })
            )
          : null
      )
    )
  }

  const rawActivity = resolveMessageActivity(msg)
  const activityMode = options?.activityLogMode ?? "show_all"
  const activity = filterActivityItemsForMode(rawActivity, activityMode, {
    revealForFind: Boolean(options?.findOpen)
  })
  const hasActivity = activity.length > 0
  const mcpApps = extractMessageMcpApps(msg)
  const mcpElicitations = extractMessageMcpElicitations(msg)
  const extractedConnectorActions = extractMessageConnectorActions(msg, {
    projectId: options?.projectId
  })
  const hasMcpApps = mcpApps.length > 0
  const hasMcpElicitations = mcpElicitations.length > 0
  const extractedControlCards = extractChatControlCards(extractedConnectorActions.textWithoutBlocks)
  const settingChanges = extractedControlCards.settingChanges
  const actionCards = extractedControlCards.actionCards
  const hasSettingChanges = settingChanges.length > 0
  const hasActionCards = actionCards.length > 0
  const extractedRsiCards = extractMessageRsiCards(msg, extractedControlCards.textWithoutBlocks)
  const rsiCalibrations = extractedRsiCards.calibrations
  const rsiPromotions = extractedRsiCards.promotions
  const hasRsiCalibrations = rsiCalibrations.length > 0
  const hasRsiPromotions = rsiPromotions.length > 0
  const extractedHtmlRenders = extractHtmlRenderBlocks(extractedRsiCards.textWithoutBlocks)
  const visibleProse = extractedHtmlRenders.textWithoutBlocks
  const inlineHtmlRenders = extractedHtmlRenders.renders
  const hasProse = visibleProse.length > 0
  const hasInlineRenders = inlineHtmlRenders.length > 0
  const hasText = hasProse || hasInlineRenders
  const hasRunningTool = rawActivity.some(
    (item) => item.running === true && (item.kind === "command" || item.kind === "view")
  )
  const hasStartedInference =
    rawActivity.length > 0 ||
    hasText ||
    msg.thinking.length > 0 ||
    hasMcpApps ||
    hasMcpElicitations ||
    hasSettingChanges ||
    hasActionCards ||
    hasRsiCalibrations ||
    hasRsiPromotions
  const activePhase =
    typeof options?.phase === "string" && options.phase.trim().length > 0
      ? options.phase.trim()
      : undefined
  const activePhaseDetail =
    activePhase !== undefined &&
    typeof options?.phaseDetail === "string" &&
    options.phaseDetail.trim().length > 0
      ? options.phaseDetail.trim()
      : undefined
  // Truthful working status: show real pre-inference warmup/resume phases (cloning/syncing
  // repos, setup, waiting for model) before model reasoning starts; show "Thinking…" only once
  // reasoning/tool activity has begun, "Working…" while a tool is in flight, and "Responding…"
  // while streaming reply prose.
  const workingWord = activePhase
    ? activePhase
    : hasText
      ? "Responding"
      : hasRunningTool
        ? "Working"
        : hasStartedInference
          ? "Thinking"
          : "Waiting for model"
  const isStopped = !msg.streaming && msg.ending === "stopped"
  const isInterrupted = !msg.streaming && msg.ending === "interrupted"
  const abnormalEndingLabel = !msg.streaming ? formatAbnormalEndingLabel(msg.ending) : null
  const isOtherEnding = abnormalEndingLabel !== null
  const activeHighlightQuery =
    options?.findOpen && options.findQuery && options.findQuery.trim().length > 0
      ? options.findQuery
      : undefined
  const verification = options?.verification ?? msg.verification
  const msgProvenance = (
    msg as ChatMessage & {
      readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
    }
  ).capabilityProvenance
  const capabilityProvenance = options?.capabilityProvenance ?? msgProvenance
  const hasCapabilityProvenance =
    Array.isArray(capabilityProvenance) && capabilityProvenance.length > 0
  const effectiveInfoText =
    options?.infoText ??
    (verification !== undefined ? formatGoalVerificationSummary(verification) : undefined)
  const canRetry = !isRunning && Boolean(options?.onRetryPrompt && options.prevUserText)
  const showFooter =
    !msg.streaming &&
    (hasText ||
      hasActivity ||
      hasMcpApps ||
      hasMcpElicitations ||
      hasSettingChanges ||
      hasActionCards ||
      hasRsiCalibrations ||
      hasRsiPromotions ||
      hasCapabilityProvenance ||
      Boolean(effectiveInfoText) ||
      (canRetry && (isInterrupted || isStopped || isOtherEnding)))

  return Message(h, {
    align: "start",
    attrs: {
      "data-role": "assistant",
      "data-room-mode": options?.roomMode ? "true" : undefined,
      "data-msg-id": msg.id,
      "data-streaming": String(msg.streaming),
      "data-activity-mode": activityMode,
      "data-find-match": options?.hasFindMatch ? "true" : undefined,
      "data-find-active-match": options?.isActiveFindMatch ? "true" : undefined
    }
  }).children(
    MessageContent(h).children(
      hasActivity
        ? ActivityGroup(h, {
          key: `act-${msg.id}`,
          props: {
            items: [...activity],
            streaming: msg.streaming,
            ...(msg.durationMs !== undefined ? { durationMs: msg.durationMs } : {}),
            ...(options?.onSelectSubagent !== undefined ? { openableSubagents: true } : {})
          },
          ...(options?.onSelectSubagent !== undefined || options?.onStopSubagent !== undefined
            ? {
                onEmit: {
                  SelectedSubagent: ({ id }) => options?.onSelectSubagent?.(id),
                  StopSubagent: ({ id }) => options?.onStopSubagent?.(id)
                }
              }
            : {})
        })
        : null,

      hasMcpApps
        ? h.div
          .attrs({ "data-testid": `message-mcp-apps-${msg.id}` })
          .class("flex flex-col gap-2.5")
          .children(
            ...mcpApps.map((app, idx) => {
              const fetchUrl =
                app.html === undefined
                  ? buildMcpAppResourceFetchUrl(options?.projectId, app.connectorId, app.resourceUri)
                  : undefined
              const appExt = app as typeof app & {
                readonly surfaces?: ReadonlyArray<unknown> | undefined
                readonly defaultDisplayMode?: unknown
                readonly zeroNetwork?: boolean | undefined
                readonly terminated?: boolean | undefined
                readonly terminatedReason?: string | undefined
              }
              const appSurfaces = Array.isArray(appExt.surfaces)
                ? appExt.surfaces.filter(isMcpAppDisplayMode)
                : undefined
              const initialDisplayMode = isMcpAppDisplayMode(appExt.defaultDisplayMode)
                ? appExt.defaultDisplayMode
                : undefined
              return McpAppFrame(h, {
                key: `mcp-app-${msg.id}-${app.id}`,
                props: {
                  title: app.title,
                  resourceUri: app.resourceUri,
                  ...(app.serverName !== undefined ? { serverName: app.serverName } : {}),
                  ...(app.html !== undefined ? { html: app.html } : {}),
                  ...(fetchUrl !== undefined ? { fetchUrl } : {}),
                  ...(app.csp !== undefined ? { csp: app.csp } : {}),
                  ...(typeof appExt.zeroNetwork === "boolean"
                    ? { zeroNetwork: appExt.zeroNetwork }
                    : {}),
                  ...(appSurfaces !== undefined && appSurfaces.length > 0
                    ? { surfaces: appSurfaces }
                    : {}),
                  ...(initialDisplayMode !== undefined ? { initialDisplayMode } : {}),
                  ...(appExt.terminated === true ? { terminated: true } : {}),
                  ...(typeof appExt.terminatedReason === "string"
                    ? { terminatedReason: appExt.terminatedReason }
                    : {}),
                  ...(app.toolResultJson !== undefined ? { toolResultJson: app.toolResultJson } : {}),
                  ...(app.prefersBorder !== undefined ? { prefersBorder: app.prefersBorder } : {}),
                  ...(app.initialHeight !== undefined ? { initialHeight: app.initialHeight } : {}),
                  confirmToolCalls: true,
                  ...(options?.onMcpAppDisplayModeChange !== undefined
                    ? { emitDisplayModeEvents: true }
                    : {}),
                  showHeader: true,
                  testId: `message-mcp-app-${msg.id}-${idx}`
                },
                onEmit: {
                  RequestedToolCall: ({ name, argumentsJson }) =>
                    options?.onMcpAppToolCall?.({
                      messageId: msg.id,
                      appId: app.id,
                      ...(app.connectorId !== undefined ? { connectorId: app.connectorId } : {}),
                      toolName: name,
                      argumentsJson
                    }),
                  SentAppMessage: ({ text }) =>
                    options?.onMcpAppMessage?.({
                      messageId: msg.id,
                      appId: app.id,
                      text
                    }),
                  RequestedOpenLink: ({ url }) =>
                    options?.onMcpAppOpenLink?.({
                      messageId: msg.id,
                      appId: app.id,
                      url
                    }),
                  ChangedDisplayMode: ({ mode }) =>
                    options?.onMcpAppDisplayModeChange?.({
                      messageId: msg.id,
                      appId: app.id,
                      mode
                    })
                }
              })
            })
          )
        : null,

      hasMcpElicitations
        ? h.div
          .attrs({ "data-testid": `message-mcp-elicitations-${msg.id}` })
          .class("flex flex-col gap-2.5")
          .children(
            ...mcpElicitations.map((elicit) => {
              const stateKey = makeElicitationStateKey(msg.id, elicit.requestKey)
              const resolvedState = options?.resolvedMcpElicitations?.[stateKey]
              const isSubmitting = options?.submittingMcpElicitationKey === stateKey
              const cardError = options?.mcpElicitationErrors?.[stateKey]
              return McpElicitationCard(h, {
                key: `mcp-elicit-${msg.id}-${elicit.requestKey}`,
                props: {
                  requestKey: elicit.requestKey,
                  mode: elicit.mode,
                  message: elicit.message,
                  ...(elicit.title !== undefined ? { title: elicit.title } : {}),
                  ...(elicit.serverName !== undefined ? { serverName: elicit.serverName } : {}),
                  ...(elicit.fields !== undefined ? { fields: [...elicit.fields] } : {}),
                  ...(elicit.url !== undefined ? { url: elicit.url } : {}),
                  ...(elicit.elicitationId !== undefined ? { elicitationId: elicit.elicitationId } : {}),
                  ...(elicit.scopes !== undefined ? { scopes: [...elicit.scopes] } : {}),
                  ...(isSubmitting ? { submitting: true } : {}),
                  ...(resolvedState !== undefined ? { resolvedState } : {}),
                  ...(cardError !== undefined ? { error: cardError } : {}),
                  testId: `message-mcp-elicit-${msg.id}-${elicit.requestKey}`
                },
                onEmit: {
                  Accepted: ({ requestKey, contentJson }) =>
                    options?.onMcpElicitationDecision?.({
                      messageId: msg.id,
                      requestKey,
                      mode: elicit.mode,
                      action: "accept",
                      contentJson,
                      ...(elicit.connectorId !== undefined ? { connectorId: elicit.connectorId } : {}),
                      ...(elicit.toolName !== undefined ? { toolName: elicit.toolName } : {}),
                      ...(elicit.requestState !== undefined ? { requestState: elicit.requestState } : {}),
                      ...(elicit.toolArgumentsJson !== undefined
                        ? { toolArgumentsJson: elicit.toolArgumentsJson }
                        : {})
                    }),
                  Declined: ({ requestKey }) =>
                    options?.onMcpElicitationDecision?.({
                      messageId: msg.id,
                      requestKey,
                      mode: elicit.mode,
                      action: "decline",
                      ...(elicit.connectorId !== undefined ? { connectorId: elicit.connectorId } : {}),
                      ...(elicit.toolName !== undefined ? { toolName: elicit.toolName } : {}),
                      ...(elicit.requestState !== undefined ? { requestState: elicit.requestState } : {}),
                      ...(elicit.toolArgumentsJson !== undefined
                        ? { toolArgumentsJson: elicit.toolArgumentsJson }
                        : {})
                    }),
                  Cancelled: ({ requestKey }) =>
                    options?.onMcpElicitationDecision?.({
                      messageId: msg.id,
                      requestKey,
                      mode: elicit.mode,
                      action: "cancel",
                      ...(elicit.connectorId !== undefined ? { connectorId: elicit.connectorId } : {}),
                      ...(elicit.toolName !== undefined ? { toolName: elicit.toolName } : {}),
                      ...(elicit.requestState !== undefined ? { requestState: elicit.requestState } : {}),
                      ...(elicit.toolArgumentsJson !== undefined
                        ? { toolArgumentsJson: elicit.toolArgumentsJson }
                        : {})
                    })
                }
              })
            })
          )
        : null,

      hasProse
        ? h.div
            .attrs({ "data-assistant-citation-source": msg.id })
            .children(
              options?.roomMode
                ? h.div
                    .attrs({
                      "data-slot": "message-author",
                      "data-testid": "orchestrator-message-header"
                    })
                    .children("OpenAgents")
                : null,
              MarkdownView(h, {
                content: visibleProse,
                className: "oa-ai-prose",
                copyKey: `md-${msg.id}`,
                ...(activeHighlightQuery !== undefined
                  ? {
                      highlightQuery: activeHighlightQuery,
                      highlightCaseSensitive: options?.findCaseSensitive,
                      activeHighlightIndex: options?.isActiveFindMatch
                        ? options?.activeFindOccurrenceIndex
                        : null
                    }
                  : {})
              })
            )
        : null,

      ...inlineHtmlRenders.map((artifact) =>
        HtmlRenderFrame(h, {
          key: `hr-${msg.id}-${artifact.id}`,
          props: {
            artifact,
            ...(options?.theme !== undefined ? { theme: options.theme } : {})
          }
        })
      ),

      hasSettingChanges
        ? h.div
            .attrs({ "data-testid": `message-setting-confirms-${msg.id}` })
            .class("mt-2 flex flex-col gap-2")
            .children(
              ...settingChanges.map((change, idx) =>
                SettingConfirmCard(h, {
                  key: `setting-chg-${msg.id}-${change.id}`,
                  props: {
                    change,
                    testId: `message-setting-confirm-${msg.id}-${idx}`
                  },
                  ...(options?.onUndoSettingChange !== undefined
                    ? {
                        onEmit: {
                          Undid: (ev) =>
                            options.onUndoSettingChange!({
                              messageId: msg.id,
                              id: ev.id,
                              key: ev.key,
                              setting: ev.setting,
                              previousValue: ev.previousValue,
                              ...(ev.previousRaw !== undefined
                                ? { previousRaw: ev.previousRaw }
                                : {})
                            })
                        }
                      }
                    : {})
                })
              )
            )
        : null,

      hasActionCards
        ? h.div
            .attrs({ "data-testid": `message-action-cards-${msg.id}` })
            .class("mt-2 flex flex-col gap-2")
            .children(
              ...actionCards.map((action, idx) =>
                ActionCard(h, {
                  key: `action-card-${msg.id}-${action.id}`,
                  props: {
                    action,
                    testId: `message-action-card-${msg.id}-${idx}`
                  },
                  ...(options?.onTriggerActionCard !== undefined
                    ? {
                        onEmit: {
                          Triggered: (ev) =>
                            options.onTriggerActionCard!({
                              messageId: msg.id,
                              id: ev.id,
                              kind: ev.kind,
                              actionId: ev.actionId,
                              href: ev.href,
                              provider: ev.provider
                            })
                        }
                      }
                    : {})
                })
              )
            )
        : null,

      hasRsiCalibrations
        ? h.div
            .attrs({ "data-testid": `message-rsi-calibrations-${msg.id}` })
            .class("mt-2.5 flex flex-col gap-2.5")
            .children(
              ...rsiCalibrations.map((item, idx) => {
                const capOverride = options?.selectedRsiCapMicrosByLoopId?.[item.loopId]
                const selectingCap = options?.selectingRsiCapMicrosByLoopId?.[item.loopId] ?? null
                const isStarting = options?.startingRsiLoopIds?.includes(item.loopId) ?? false
                return RsiOnboardingCalibrationCard(h, {
                  ...item.card,
                  ...(capOverride !== undefined
                    ? { selectedMonthlyCapUsdMicros: capOverride }
                    : {}),
                  ...(selectingCap !== null ? { selectingCapMicros: selectingCap } : {}),
                  ...(isStarting ? { starting: true } : {}),
                  testId:
                    rsiCalibrations.length === 1
                      ? "rsi-onboarding-calibration-card"
                      : `message-rsi-calibration-${msg.id}-${idx}`,
                  ...(options?.onSelectRsiCapMicros !== undefined
                    ? {
                        onSelectCapMicros: (capMicros) =>
                          options.onSelectRsiCapMicros!({
                            messageId: msg.id,
                            loopId: item.loopId,
                            capMicros
                          })
                      }
                    : {}),
                  ...(options?.onStartRsiLoop !== undefined
                    ? {
                        onStartLoop: (selectedCapMicros) =>
                          options.onStartRsiLoop!({
                            messageId: msg.id,
                            loopId: item.loopId,
                            selectedCapMicros
                          })
                      }
                    : {}),
                  ...(options?.onAdjustRsiInChat !== undefined
                    ? {
                        onAdjustInChat: () =>
                          options.onAdjustRsiInChat!({
                            messageId: msg.id,
                            loopId: item.loopId
                          })
                      }
                    : {})
                })
              })
            )
        : null,

      hasRsiPromotions
        ? h.div
            .attrs({ "data-testid": `message-rsi-promotions-${msg.id}` })
            .class("mt-2.5 flex flex-col gap-2.5")
            .children(
              ...rsiPromotions.map((item, idx) =>
                item.receipt.kind === "promoted"
                  ? RsiPromotionReceiptCard(h, {
                      ...item.receipt,
                      testId:
                        rsiPromotions.length === 1
                          ? `rsi-promotion-receipt-${item.receipt.experimentId}`
                          : `message-rsi-promotion-${msg.id}-${idx}`,
                      ...(options?.onOpenRsiArtifact !== undefined
                        ? {
                            onOpenArtifact: (artifact) =>
                              options.onOpenRsiArtifact!({
                                messageId: msg.id,
                                loopId: item.loopId,
                                artifact
                              })
                          }
                        : {})
                    })
                  : RsiPromotionReceiptCard(h, {
                      ...item.receipt,
                      ...(options?.busyRsiLoopIds?.includes(item.loopId) ? { busy: true } : {}),
                      testId:
                        rsiPromotions.length === 1
                          ? `rsi-cutoff-receipt-${item.loopId}`
                          : `message-rsi-cutoff-${msg.id}-${idx}`,
                      ...(options?.onRaiseRsiCap !== undefined
                        ? {
                            onRaiseCap: (loopId) =>
                              options.onRaiseRsiCap!({
                                messageId: msg.id,
                                loopId
                              })
                          }
                        : {}),
                      ...(options?.onResumeRsiLoop !== undefined
                        ? {
                            onResume: (loopId) =>
                              options.onResumeRsiLoop!({
                                messageId: msg.id,
                                loopId
                              })
                          }
                        : {})
                    })
              )
            )
        : null,

      // A running step on the rail already says what the turn is doing.
      msg.streaming && !activity.some((item) => item.running === true)
        ? WorkingRow(h, {
          label: workingWord,
          detail: activePhaseDetail
        })
        : null,

      isStopped
        ? h.div.attrs({ "data-slot": "message-note" }).children("Stopped")
        : null,

      isInterrupted
        ? MessageError(h, {
            text: "Interrupted before it finished.",
            detail: "The sandbox restarted or disconnected.",
            testId: "turn-interrupted-notice",
            ...(canRetry && options?.onRetryPrompt && options.prevUserText
              ? { onRetry: options.onRetryPrompt(options.prevUserText) }
              : {})
          })
        : null,

      abnormalEndingLabel !== null
        ? h.div
            .attrs({ "data-slot": "message-note", "data-testid": "turn-ending-notice", role: "status" })
            .children(abnormalEndingLabel)
        : null,

      !msg.streaming && hasCapabilityProvenance
        ? renderCapabilityProvenancePills(h, capabilityProvenance, {
            testId: `message-provenance-${msg.id}`
          })
        : null,

      showFooter
        ? MessageFooter(h, { align: "start" }).children(
            MessageActions(h, {
              children: [
                hasText
                  ? MessageCopyAction(h, {
                      key: `copy-${msg.id}`,
                      text: msg.text,
                      ariaLabel: "Copy response"
                    })
                  : null,
                hasText && options?.onToggleSpeak
                  ? MessageLaneButton(h, {
                      icon: options.speakingMessageId === msg.id ? "volume-x" : "volume-2",
                      label: options.speakingMessageId === msg.id ? "Stop reading aloud" : "Read aloud",
                      title: options.speakingMessageId === msg.id ? "Stop speaking" : "Read aloud",
                      active: options.speakingMessageId === msg.id,
                      testId: `message-speak-${msg.id}`,
                      onClick: options.onToggleSpeak({ messageId: msg.id, text: msg.text })
                    })
                  : null,
                !isRunning && options?.onForkFromMessage
                  ? MessageLaneButton(h, {
                      icon: "git-fork",
                      label: "Fork from here",
                      title: "Fork from here",
                      testId: `message-fork-${msg.id}`,
                      onClick: options.onForkFromMessage({ messageId: msg.id, turn: msg.turn })
                    })
                  : null,
                canRetry && options?.onRetryPrompt && options.prevUserText
                  ? MessageLaneButton(h, {
                      icon: "rotate-ccw",
                      label: "Retry",
                      title: "Retry",
                      onClick: options.onRetryPrompt(options.prevUserText)
                    })
                  : null,
                effectiveInfoText
                  ? MessageInfoToggle(h, {
                      key: `info-${msg.id}`,
                      props: {
                        infoText: effectiveInfoText,
                        ...(verification !== undefined ? { verification } : {})
                      }
                    })
                  : null
              ]
            })
          )
        : null
    )
  )
}
