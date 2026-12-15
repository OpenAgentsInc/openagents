import { Option, Schema } from "effect"
import type { SurgeryScorecardDisplaySummary } from "@openagentsinc/shared/behavioral-surgery.ts"
import { redactChatControlText } from "@openagentsinc/shared/chat-control-tools.ts"
import type { ActivityItem, ToolCallEntry } from "@openagentsinc/shared/wire.ts"
import {
  DEFAULT_RSI_MONTHLY_CAP_PRESETS_MICROS,
  extractSurgeryScorecardSummary,
  RsiActiveShiftInfo,
  RsiChatInfoLoopSnapshot,
  RsiLeverKind,
  RsiLoopStatus,
  RsiPromotedOutputItem,
  RsiPromotedOutputKind,
  sanitizeRsiActionHref
} from "@openagentsinc/ui/rsi"

export const RsiBusyAction = Schema.Literals([
  "select_cap",
  "start",
  "pause",
  "resume",
  "raise_cap"
])
export type RsiBusyAction = typeof RsiBusyAction.Type

export const RsiClientLoopOverride = Schema.Struct({
  loopId: Schema.String,
  status: Schema.optional(RsiLoopStatus),
  monthlyCapUsdMicros: Schema.optional(Schema.Number),
  spentUsdMicros: Schema.optional(Schema.Number),
  snapshot: Schema.optional(Schema.NullOr(RsiChatInfoLoopSnapshot)),
  busyAction: Schema.optional(Schema.NullOr(RsiBusyAction)),
  selectingCapMicros: Schema.optional(Schema.NullOr(Schema.Number)),
  lastRpcLatencyMs: Schema.optional(Schema.Number)
})
export type RsiClientLoopOverride = typeof RsiClientLoopOverride.Type

export const computeNextRaisedCapMicros = (currentCapMicros: number): number => {
  const safe = Number.isFinite(currentCapMicros) ? Math.max(0, Math.round(currentCapMicros)) : 0
  for (const preset of DEFAULT_RSI_MONTHLY_CAP_PRESETS_MICROS) {
    if (preset > safe) return preset
  }
  return safe + 50_000_000
}

/**
 * Structural message interface compatible with both `ChatMessage` (Web / `@openagentsinc/shared`)
 * and `AppMessage` (Desktop & Mobile / `apps/web/src/client/app/schemas.ts`).
 */
export interface RsiInspectableMessage {
  readonly role?: "user" | "assistant" | undefined
  readonly text: string
  readonly rawText?: string | undefined
  readonly tools?: ReadonlyArray<Pick<ToolCallEntry, "command" | "path" | "output">> | undefined
  readonly activity?: ReadonlyArray<Pick<ActivityItem, "kind" | "command" | "path" | "text" | "output">> | undefined
}

const JsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(JsonUnknownSchema)
const decodeSnapshotOption = Schema.decodeUnknownOption(RsiChatInfoLoopSnapshot)
const decodeStatusOption = Schema.decodeUnknownOption(RsiLoopStatus)
const decodeLeverOption = Schema.decodeUnknownOption(RsiLeverKind)
const decodeOutputKindOption = Schema.decodeUnknownOption(RsiPromotedOutputKind)
const decodeActiveShiftOption = Schema.decodeUnknownOption(RsiActiveShiftInfo)

const FENCED_RSI_BLOCK_RE = /```(?:oa-rsi-[a-z-]+|json)\s*\n([\s\S]*?)```/gi

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const strVal = (obj: Record<string, unknown>, ...keys: ReadonlyArray<string>): string | undefined => {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "string" && v.trim().length > 0) {
      return redactChatControlText(v.trim())
    }
  }
  return undefined
}

const numVal = (obj: Record<string, unknown>, ...keys: ReadonlyArray<string>): number | undefined => {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "number" && Number.isFinite(v)) {
      return v
    }
  }
  return undefined
}

const boolVal = (obj: Record<string, unknown>, ...keys: ReadonlyArray<string>): boolean | undefined => {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "boolean") {
      return v
    }
  }
  return undefined
}

const decodeJsonRecords = (raw: string): ReadonlyArray<Record<string, unknown>> => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || !trimmed.includes("{")) return []
  const whole = decodeJsonUnknownOption(trimmed)
  if (Option.isSome(whole) && isPlainRecord(whole.value)) {
    return [whole.value]
  }
  const out: Array<Record<string, unknown>> = []
  const lines = trimmed.split("\n")
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line.startsWith("{") || !line.endsWith("}")) continue
    const decoded = decodeJsonUnknownOption(line)
    if (Option.isSome(decoded) && isPlainRecord(decoded.value)) {
      out.push(decoded.value)
    }
  }
  return out
}

const flattenRsiEnvelope = (raw: Record<string, unknown>): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...raw }
  for (const key of [
    "snapshot",
    "loop",
    "budget",
    "benchmark",
    "usd_spend",
    "usdSpend",
    "data",
    "result",
    "receipt"
  ]) {
    const sub = raw[key]
    if (isPlainRecord(sub)) {
      Object.assign(merged, sub)
      for (const deepKey of ["snapshot", "loop", "budget", "benchmark", "usd_spend", "usdSpend", "receipt"]) {
        const deep = sub[deepKey]
        if (isPlainRecord(deep)) {
          Object.assign(merged, deep)
        }
      }
    }
  }
  return merged
}

const formatBpsValue = (bps: number, unitLabel?: string | undefined): string => {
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

const formatDeltaBps = (deltaBps: number): string => {
  const safe = Number.isFinite(deltaBps) ? deltaBps : 0
  const absPct = (Math.abs(safe) / 100).toFixed(1).replace(/\.0$/, "")
  if (safe < 0) return `−${absPct}%`
  if (safe > 0) return `+${absPct}%`
  return "0%"
}

const formatRungDisplayLabel = (rawRung: string): string => {
  switch (rawRung) {
    case "rung_0_preflight":
      return "Rung 0 Preflight"
    case "rung_0_5_fast_screen":
      return "Rung 0.5 Fast Screen"
    case "rung_1_canary":
      return "Rung 1 Canary"
    case "rung_2_dev_ablation":
      return "Rung 2 Dev Ablation"
    case "rung_3_confirm_abba":
      return "Rung 3 Blind Judge"
    case "rung_4_vault_audit":
      return "Rung 4 Vault Audit"
    default:
      return redactChatControlText(rawRung)
  }
}

const parseActiveShift = (raw: unknown): RsiActiveShiftInfo | null | undefined => {
  if (raw === null) return null
  if (!isPlainRecord(raw)) return undefined
  const direct = decodeActiveShiftOption(raw)
  if (Option.isSome(direct)) return direct.value
  const rawRung = strVal(raw, "rungLabel", "rung_label", "rung")
  const experimentId = strVal(raw, "experimentId", "experiment_id", "claimId", "claim_id")
  if (!rawRung || !experimentId) return undefined
  const leverOpt = decodeLeverOption(strVal(raw, "lever"))
  const summary = strVal(raw, "summary", "hypothesisSummary", "hypothesis_summary")
  return {
    rungLabel: formatRungDisplayLabel(rawRung),
    experimentId,
    ...(Option.isSome(leverOpt) ? { lever: leverOpt.value } : {}),
    ...(summary !== undefined ? { summary } : {})
  }
}

const parsePromotedOutputs = (raw: unknown): ReadonlyArray<RsiPromotedOutputItem> | undefined => {
  if (!Array.isArray(raw)) return undefined
  const out: Array<RsiPromotedOutputItem> = []
  for (let idx = 0; idx < raw.length; idx += 1) {
    const entry = raw[idx]
    if (!isPlainRecord(entry)) continue
    const id = strVal(entry, "id", "promotionId", "promotion_id") ?? `rsi_out_${idx + 1}`
    const kindOpt = decodeOutputKindOption(strVal(entry, "kind"))
    const kind = Option.isSome(kindOpt) ? kindOpt.value : "pr"
    const prNumber = numVal(entry, "prNumber", "pr_number")
    const label =
      strVal(entry, "label", "title") ??
      (prNumber !== undefined ? `PR #${Math.max(1, Math.trunc(prNumber))}` : id)
    const deltaFormatted = strVal(entry, "deltaFormatted", "delta_formatted")
    const sizeMiB = numVal(entry, "sizeMiB", "size_mib")
    const href = sanitizeRsiActionHref(strVal(entry, "href", "url"))
    const experimentId = strVal(entry, "experimentId", "experiment_id", "claimId", "claim_id")
    out.push({
      id,
      kind,
      label,
      ...(deltaFormatted !== undefined ? { deltaFormatted } : {}),
      ...(prNumber !== undefined ? { prNumber } : {}),
      ...(sizeMiB !== undefined ? { sizeMiB } : {}),
      ...(href !== undefined ? { href } : {}),
      ...(experimentId !== undefined ? { experimentId } : {})
    })
  }
  return out
}

const inferPromotedOutputFromReceipt = (
  obj: Record<string, unknown>,
  deltaFormatted: string | undefined
): RsiPromotedOutputItem | null => {
  const ref = strVal(obj, "promotedArtifactRef", "promoted_artifact_ref", "championArtifactRef")
  const prFromField = numVal(obj, "prNumber", "pr_number")
  const prFromRef =
    ref !== undefined
      ? (() => {
          const m = /(?:#|\/pull\/)(\d+)\b/i.exec(ref)
          return m?.[1] ? Number(m[1]) : undefined
        })()
      : undefined
  const prNumber = prFromField ?? prFromRef
  const expId =
    strVal(obj, "experimentId", "experiment_id", "claimId", "claim_id", "promotionId") ?? "exp_1"
  const safeHref = sanitizeRsiActionHref(strVal(obj, "actionHref", "action_href") ?? ref)
  if (prNumber === undefined && ref === undefined) return null
  const leverStr = strVal(obj, "lever") ?? ""
  const kind: RsiPromotedOutputKind =
    prNumber !== undefined
      ? "pr"
      : leverStr.startsWith("L-F")
        ? "lora"
        : leverStr.startsWith("L-E") || leverStr.startsWith("L-D")
          ? "policy"
          : "skill"
  const label =
    prNumber !== undefined
      ? `PR #${Math.max(1, Math.trunc(prNumber))}`
      : ref !== undefined && !ref.startsWith("http")
        ? ref
        : expId
  return {
    id: `promo_${expId}`,
    kind,
    label,
    ...(deltaFormatted !== undefined ? { deltaFormatted } : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
    ...(safeHref !== undefined ? { href: safeHref } : {}),
    experimentId: expId
  }
}

const isRsiRecordCandidate = (obj: Record<string, unknown>, toolHint: string): boolean => {
  const hintLower = `${toolHint} ${strVal(obj, "action", "tool", "toolName") ?? ""}`.toLowerCase()
  if (hintLower.includes("openagents.rsi.")) return true
  const schemaStr = strVal(obj, "schema") ?? ""
  if (schemaStr.startsWith("openagents.rsi.")) return true
  const cardTag = strVal(obj, "_card") ?? ""
  if (cardTag.startsWith("rsi_")) return true
  const loopId = strVal(obj, "loopId", "loop_id") ?? ""
  return loopId.startsWith("rsi_")
}

interface MutableRsiLoopAcc {
  loopId: string
  title: string
  status: RsiLoopStatus
  unitLabel: string | undefined
  metricLabel: string | undefined
  baselineFormatted: string
  championFormatted: string
  deltaFormatted: string | undefined
  promotionsCount: number
  totalRunsCount: number
  activeShift: RsiActiveShiftInfo | null | undefined
  spentUsdMicros: number
  monthlyCapUsdMicros: number
  promotedOutputs: Array<RsiPromotedOutputItem>
  seenPromotionIds: Set<string>
  lessonsCount: number
  activeSurgicalScorecard: SurgeryScorecardDisplaySummary | null | undefined
}

const applyRsiRecordToAccumulator = (
  current: MutableRsiLoopAcc | null,
  rawRecord: Record<string, unknown>,
  toolHint: string
): MutableRsiLoopAcc | null => {
  // Fast path: exact `RsiChatInfoLoopSnapshot` object (or nested `rsiLoop` / `loopSnapshot`)
  for (const candidate of [
    rawRecord,
    rawRecord["rsiLoop"],
    rawRecord["loopSnapshot"],
    rawRecord["result"]
  ]) {
    if (!isPlainRecord(candidate)) continue
    const exact = decodeSnapshotOption(candidate)
    if (Option.isSome(exact)) {
      const snap = exact.value
      return {
        loopId: snap.loopId,
        title: snap.title,
        status: snap.status,
        unitLabel: snap.metricLabel,
        metricLabel: snap.metricLabel,
        baselineFormatted: snap.baselineFormatted,
        championFormatted: snap.championFormatted,
        deltaFormatted: snap.deltaFormatted,
        promotionsCount: snap.promotionsCount,
        totalRunsCount: snap.totalRunsCount,
        activeShift: snap.activeShift,
        spentUsdMicros: snap.spentUsdMicros,
        monthlyCapUsdMicros: snap.monthlyCapUsdMicros,
        promotedOutputs: [...snap.promotedOutputs],
        seenPromotionIds: new Set(snap.promotedOutputs.map((o) => o.id)),
        lessonsCount: snap.lessonsCount,
        activeSurgicalScorecard: snap.activeSurgicalScorecard
      }
    }
  }

  const obj = flattenRsiEnvelope(rawRecord)
  if (!isRsiRecordCandidate(obj, toolHint)) return current

  const hintLower = `${toolHint} ${strVal(obj, "action", "tool", "toolName") ?? ""}`.toLowerCase()
  const loopId = strVal(obj, "loopId", "loop_id") ?? current?.loopId ?? "rsi_loop"
  const slug = strVal(obj, "slug")
  const title =
    strVal(obj, "title", "loopTitle", "loop_title") ??
    current?.title ??
    (slug ? `RSI · ${slug}` : "RSI Loop")
  const unitLabel = strVal(obj, "unitLabel", "unit_label") ?? current?.unitLabel
  const metricLabel =
    strVal(obj, "metricLabel", "metric_label") ?? current?.metricLabel ?? unitLabel

  const acc: MutableRsiLoopAcc = current ?? {
    loopId,
    title,
    status: "ready",
    unitLabel,
    metricLabel,
    baselineFormatted: "0%",
    championFormatted: "0%",
    deltaFormatted: undefined,
    promotionsCount: 0,
    totalRunsCount: 0,
    activeShift: undefined,
    spentUsdMicros: 0,
    monthlyCapUsdMicros: 40_000_000,
    promotedOutputs: [],
    seenPromotionIds: new Set(),
    lessonsCount: 0,
    activeSurgicalScorecard: undefined
  }

  acc.loopId = loopId
  acc.title = title
  acc.unitLabel = unitLabel
  acc.metricLabel = metricLabel

  // Status updates
  const statusDecoded = decodeStatusOption(strVal(obj, "status"))
  if (Option.isSome(statusDecoded)) {
    acc.status = statusDecoded.value
  } else if (hintLower.includes("openagents.rsi.start")) {
    acc.status = "active"
  } else if (hintLower.includes("openagents.rsi.pause")) {
    acc.status = "paused_user"
  } else if (strVal(obj, "reason") === "cutoff_tripped") {
    acc.status = "paused_cutoff"
  } else if (
    (obj["schema"] === "openagents.rsi.calibration.v1" ||
      hintLower.includes("openagents.rsi.calibrate")) &&
    current === null
  ) {
    acc.status = boolVal(obj, "admitted") === false ? "calibrating" : "ready"
  }

  // Baseline & Champion scores
  const baselineDirect = strVal(obj, "baselineFormatted", "baseline_formatted")
  const baselineBps = numVal(obj, "baselineScoreBps", "baseline_score_bps", "previousScoreBps")
  if (baselineDirect !== undefined) {
    acc.baselineFormatted = baselineDirect
    if (current === null) acc.championFormatted = baselineDirect
  } else if (baselineBps !== undefined && (current === null || acc.baselineFormatted === "0%")) {
    const formatted = formatBpsValue(baselineBps, acc.unitLabel)
    acc.baselineFormatted = formatted
    if (current === null) acc.championFormatted = formatted
  }

  const championDirect = strVal(obj, "championFormatted", "champion_formatted")
  const championBps = numVal(
    obj,
    "championScoreBps",
    "champion_score_bps",
    "newChampionScoreBps",
    "new_champion_score_bps"
  )
  const isPromotionReceipt =
    obj["schema"] === "openagents.rsi.promotion-receipt.v1" ||
    obj["_card"] === "rsi_promotion" ||
    hintLower.includes("openagents.rsi.promote_or_rollback")
  const isAdmittedPromo =
    boolVal(obj, "admitted", "promoted") === true || strVal(obj, "reason") === "promoted"

  if (championDirect !== undefined && (!isPromotionReceipt || isAdmittedPromo)) {
    acc.championFormatted = championDirect
  } else if (championBps !== undefined && (!isPromotionReceipt || isAdmittedPromo)) {
    acc.championFormatted = formatBpsValue(championBps, acc.unitLabel)
  } else if (acc.championFormatted === "0%" && acc.baselineFormatted !== "0%") {
    acc.championFormatted = acc.baselineFormatted
  }

  const deltaDirect = strVal(obj, "deltaFormatted", "delta_formatted")
  const confirmDeltaBps = numVal(obj, "confirmDeltaBps", "confirm_delta_bps")
  if (deltaDirect !== undefined && (!isPromotionReceipt || isAdmittedPromo)) {
    acc.deltaFormatted = deltaDirect
  } else if (confirmDeltaBps !== undefined && (!isPromotionReceipt || isAdmittedPromo)) {
    acc.deltaFormatted = formatDeltaBps(confirmDeltaBps)
  }

  // Runs & promotions counters
  const explicitPromos = numVal(obj, "promotionsCount", "promotions_count")
  const explicitRuns = numVal(obj, "totalRunsCount", "total_runs_count", "trialsCount", "runs_count")
  if (explicitPromos !== undefined) acc.promotionsCount = explicitPromos
  if (explicitRuns !== undefined) acc.totalRunsCount = explicitRuns

  if (isPromotionReceipt) {
    const promoKey =
      strVal(obj, "promotionId", "promotion_id", "claimId", "claim_id") ??
      `run_${acc.totalRunsCount + 1}`
    if (!acc.seenPromotionIds.has(promoKey)) {
      acc.seenPromotionIds.add(promoKey)
      if (explicitRuns === undefined) acc.totalRunsCount += 1
      if (isAdmittedPromo && explicitPromos === undefined) {
        acc.promotionsCount += 1
      }
      if (isAdmittedPromo) {
        const inferredOut = inferPromotedOutputFromReceipt(obj, acc.deltaFormatted)
        if (inferredOut && !acc.promotedOutputs.some((o) => o.id === inferredOut.id)) {
          acc.promotedOutputs = [inferredOut, ...acc.promotedOutputs]
        }
      }
    }
  }

  // Active shift
  const parsedShift = parseActiveShift(obj["activeShift"] ?? obj["active_shift"])
  if (parsedShift !== undefined) {
    acc.activeShift = parsedShift
  } else if (acc.status === "paused_user" || acc.status === "paused_cutoff") {
    acc.activeShift = null
  }

  // Spend & cap
  const capMicros = numVal(
    obj,
    "monthlyCapUsdMicros",
    "monthly_cap_usd_micros",
    "selectedMonthlyCapUsdMicros"
  )
  if (capMicros !== undefined && capMicros > 0) {
    acc.monthlyCapUsdMicros = capMicros
  }
  const cumulativeSpend = numVal(
    obj,
    "tagPeriodSpendMicros",
    "tag_period_spend_micros",
    "period_spend_usd_micros",
    "periodSpendUsdMicros",
    "cumulativeSpendUsdMicros",
    "cumulative_spend_usd_micros"
  )
  const stepSpend = numVal(
    obj,
    "spentUsdMicros",
    "spent_usd_micros",
    "debited_usd_micros",
    "debitedUsdMicros"
  )
  if (cumulativeSpend !== undefined) {
    acc.spentUsdMicros = cumulativeSpend
  } else if (stepSpend !== undefined) {
    if (isPromotionReceipt && explicitRuns === undefined) {
      acc.spentUsdMicros += stepSpend
    } else {
      acc.spentUsdMicros = stepSpend
    }
  }

  // Promoted outputs & lessons
  const explicitOutputs = parsePromotedOutputs(obj["promotedOutputs"] ?? obj["promoted_outputs"])
  if (explicitOutputs !== undefined) {
    acc.promotedOutputs = [...explicitOutputs]
  }
  const lessonsCount = numVal(obj, "lessonsCount", "lessons_count")
  if (lessonsCount !== undefined) {
    acc.lessonsCount = lessonsCount
  }
  const extractedScorecard = extractSurgeryScorecardSummary(obj)
  if (extractedScorecard !== undefined && (!isPromotionReceipt || isAdmittedPromo)) {
    acc.activeSurgicalScorecard = extractedScorecard
  }

  return acc
}

const accumulatorToSnapshot = (acc: MutableRsiLoopAcc): RsiChatInfoLoopSnapshot => ({
  loopId: acc.loopId,
  title: acc.title,
  status: acc.status,
  ...(acc.metricLabel !== undefined ? { metricLabel: acc.metricLabel } : {}),
  baselineFormatted: acc.baselineFormatted,
  championFormatted: acc.championFormatted,
  ...(acc.deltaFormatted !== undefined ? { deltaFormatted: acc.deltaFormatted } : {}),
  promotionsCount: acc.promotionsCount,
  totalRunsCount: acc.totalRunsCount,
  ...(acc.activeShift !== undefined ? { activeShift: acc.activeShift } : {}),
  spentUsdMicros: acc.spentUsdMicros,
  monthlyCapUsdMicros: acc.monthlyCapUsdMicros,
  promotedOutputs: acc.promotedOutputs,
  lessonsCount: acc.lessonsCount,
  ...(acc.activeSurgicalScorecard !== undefined
    ? { activeSurgicalScorecard: acc.activeSurgicalScorecard }
    : {})
})

export const extractRsiSnapshotFromInvokeResult = (
  rawResult: unknown,
  actionHint = "",
  base?: RsiChatInfoLoopSnapshot | null | undefined
): RsiChatInfoLoopSnapshot | null => {
  if (!isPlainRecord(rawResult)) return base ?? null
  const seed: MutableRsiLoopAcc | null =
    base !== null && base !== undefined
      ? applyRsiRecordToAccumulator(null, base as unknown as Record<string, unknown>, "")
      : null
  const next = applyRsiRecordToAccumulator(seed, rawResult, actionHint)
  return next === null ? (base ?? null) : accumulatorToSnapshot(next)
}

export const mergeRsiLoopSnapshotWithOverride = (
  base: RsiChatInfoLoopSnapshot | null,
  override?: RsiClientLoopOverride | null | undefined
): RsiChatInfoLoopSnapshot | null => {
  if (!override) return base
  const snap = override.snapshot ?? base
  if (snap === null || snap === undefined) return null
  const nextStatus = override.status ?? snap.status
  const pausedLike = nextStatus === "paused_user" || nextStatus === "paused_cutoff"
  return {
    ...snap,
    ...(base !== null && snap.baselineFormatted === "0%" && base.baselineFormatted !== "0%"
      ? {
          baselineFormatted: base.baselineFormatted,
          championFormatted:
            snap.championFormatted === "0%" ? base.championFormatted : snap.championFormatted
        }
      : {}),
    status: nextStatus,
    ...(override.monthlyCapUsdMicros !== undefined
      ? { monthlyCapUsdMicros: override.monthlyCapUsdMicros }
      : {}),
    ...(override.spentUsdMicros !== undefined ? { spentUsdMicros: override.spentUsdMicros } : {}),
    ...(pausedLike ? { activeShift: null } : {})
  }
}

const clientLoopOverrides = new Map<string, RsiClientLoopOverride>()
const convexLoopSnapshots = new Map<string, RsiChatInfoLoopSnapshot>()
const convexRsiLoopsListeners = new Set<
  (snapshots: ReadonlyArray<RsiChatInfoLoopSnapshot>) => void
>()

export const getRsiClientLoopOverride = (loopId: string): RsiClientLoopOverride | undefined =>
  clientLoopOverrides.get(loopId)

export const getConvexRsiLoopSnapshot = (loopId: string): RsiChatInfoLoopSnapshot | undefined =>
  convexLoopSnapshots.get(loopId)

export const onConvexRsiLoopsUpdated = (
  listener: (snapshots: ReadonlyArray<RsiChatInfoLoopSnapshot>) => void
): (() => void) => {
  convexRsiLoopsListeners.add(listener)
  return () => {
    convexRsiLoopsListeners.delete(listener)
  }
}

export const patchRsiClientLoopOverride = (
  loopId: string,
  patch: Partial<Omit<RsiClientLoopOverride, "loopId">>
): RsiClientLoopOverride => {
  const prev = clientLoopOverrides.get(loopId) ?? { loopId }
  const next: RsiClientLoopOverride = {
    ...prev,
    ...patch,
    loopId
  }
  clientLoopOverrides.set(loopId, next)
  return next
}

export const resetRsiClientLoopOverrides = (): void => {
  clientLoopOverrides.clear()
  convexLoopSnapshots.clear()
}

/**
 * Projects a reactive Convex `rsiLoops` document + matching `rsiPromotions` documents
 * (`apps/web/confect/rsi.spec.ts`) into an `RsiChatInfoLoopSnapshot` for `ChatInfoSidebar` (#14719).
 *
 * Enforces v1 USD-only credits (`spentUsdMicros`, `monthlyCapUsdMicros`; `0` sats/crypto terms).
 */
export const projectConvexRsiLoopSnapshot = (
  rawLoopDoc: unknown,
  rawPromotions: ReadonlyArray<unknown> = []
): RsiChatInfoLoopSnapshot | null => {
  if (!isPlainRecord(rawLoopDoc)) return null
  const loopId = strVal(rawLoopDoc, "loopId", "loop_id")
  if (!loopId) return null
  const slug = strVal(rawLoopDoc, "slug")
  const title = strVal(rawLoopDoc, "title") ?? slug ?? loopId
  const statusOpt = decodeStatusOption(strVal(rawLoopDoc, "status"))
  const status: RsiLoopStatus = Option.isSome(statusOpt) ? statusOpt.value : "draft"

  const benchmark = isPlainRecord(rawLoopDoc["benchmark"]) ? rawLoopDoc["benchmark"] : {}
  const budget = isPlainRecord(rawLoopDoc["budget"]) ? rawLoopDoc["budget"] : {}
  const unitLabel = strVal(benchmark, "unitLabel", "unit_label")
  const direction = strVal(benchmark, "direction") === "minimize" ? "minimize" : "maximize"

  const baselineBps = numVal(rawLoopDoc, "baselineScoreBps", "baseline_score_bps")
  const championBps = numVal(rawLoopDoc, "championScoreBps", "champion_score_bps")
  const baselineFormatted =
    baselineBps !== undefined ? formatBpsValue(baselineBps, unitLabel) : "0%"
  const championFormatted =
    championBps !== undefined
      ? formatBpsValue(championBps, unitLabel)
      : baselineFormatted
  const signedDeltaBps =
    baselineBps !== undefined && championBps !== undefined
      ? direction === "minimize"
        ? baselineBps - championBps
        : championBps - baselineBps
      : undefined
  const deltaFormatted =
    signedDeltaBps !== undefined && signedDeltaBps !== 0
      ? formatDeltaBps(signedDeltaBps)
      : undefined

  const activeExperimentId = strVal(rawLoopDoc, "activeExperimentId", "active_experiment_id")
  const activeRung = strVal(rawLoopDoc, "activeRung", "active_rung")
  const pausedLike = status === "paused_user" || status === "paused_cutoff"
  const activeShift: RsiActiveShiftInfo | null =
    !pausedLike && activeExperimentId !== undefined && activeRung !== undefined
      ? {
          rungLabel: formatRungDisplayLabel(activeRung),
          experimentId: activeExperimentId
        }
      : null

  const promotedOutputs: Array<RsiPromotedOutputItem> = []
  const seenPromoIds = new Set<string>()
  for (const rawPromo of rawPromotions) {
    if (!isPlainRecord(rawPromo)) continue
    const promoLoopId = strVal(rawPromo, "loopId", "loop_id")
    if (promoLoopId !== undefined && promoLoopId !== loopId) continue
    const promoDeltaBps = numVal(rawPromo, "confirmDeltaBps", "confirm_delta_bps")
    const promoDeltaFmt =
      promoDeltaBps !== undefined && promoDeltaBps !== 0
        ? formatDeltaBps(promoDeltaBps)
        : undefined
    const inferred = inferPromotedOutputFromReceipt(
      {
        ...rawPromo,
        promotedArtifactRef:
          strVal(rawPromo, "artifactRef", "artifact_ref", "promotedArtifactRef") ??
          strVal(rawPromo, "experimentId", "experiment_id", "promotionId")
      },
      promoDeltaFmt
    )
    if (inferred !== null && !seenPromoIds.has(inferred.id)) {
      seenPromoIds.add(inferred.id)
      promotedOutputs.push(inferred)
    }
  }

  const totalPromotions = Math.max(
    promotedOutputs.length,
    Math.round(numVal(rawLoopDoc, "totalPromotions", "total_promotions") ?? 0)
  )
  const totalExperiments = Math.max(
    totalPromotions,
    Math.round(numVal(rawLoopDoc, "totalExperiments", "total_experiments") ?? 0)
  )
  const spentUsdMicros = Math.max(
    0,
    Math.round(numVal(rawLoopDoc, "periodSpendUsdMicros", "period_spend_usd_micros") ?? 0)
  )
  const monthlyCapUsdMicros = Math.max(
    0,
    Math.round(numVal(budget, "monthlyCapUsdMicros", "monthly_cap_usd_micros") ?? 40_000_000)
  )

  return {
    loopId,
    title,
    status,
    ...(unitLabel !== undefined && unitLabel !== "bps" ? { metricLabel: unitLabel } : {}),
    baselineFormatted,
    championFormatted,
    ...(deltaFormatted !== undefined ? { deltaFormatted } : {}),
    promotionsCount: totalPromotions,
    totalRunsCount: totalExperiments,
    activeShift,
    spentUsdMicros,
    monthlyCapUsdMicros,
    promotedOutputs,
    lessonsCount: Math.max(0, Math.round(numVal(rawLoopDoc, "lessonsCount", "lessons_count") ?? 0))
  }
}

/**
 * Ingests a reactive Convex `rsi:listRsiLoopsByAccount`, `rsi:listRsiLoopsByProject`,
 * or `rsi:getRsiLoopByIdOrSlug` payload into the client-side `rsiSidebarBridge` store
 * so `ChatInfoSidebar` reflects live shift rungs, promotions, and USD spend without polling.
 */
export const syncConvexRsiLoopsToClientStore = (
  rawPayload: unknown
): ReadonlyArray<RsiChatInfoLoopSnapshot> => {
  let rawLoops: ReadonlyArray<unknown> = []
  let rawPromotions: ReadonlyArray<unknown> = []

  if (Array.isArray(rawPayload)) {
    rawLoops = rawPayload
  } else if (isPlainRecord(rawPayload)) {
    if (Array.isArray(rawPayload["loops"])) {
      rawLoops = rawPayload["loops"]
    } else if (isPlainRecord(rawPayload["loop"])) {
      rawLoops = [rawPayload["loop"]]
    }
    if (Array.isArray(rawPayload["promotions"])) {
      rawPromotions = rawPayload["promotions"]
    }
  } else {
    return []
  }

  const projected: Array<RsiChatInfoLoopSnapshot> = []
  for (const item of rawLoops) {
    const snap = projectConvexRsiLoopSnapshot(item, rawPromotions)
    if (!snap) continue
    convexLoopSnapshots.set(snap.loopId, snap)
    patchRsiClientLoopOverride(snap.loopId, {
      status: snap.status,
      monthlyCapUsdMicros: snap.monthlyCapUsdMicros,
      spentUsdMicros: snap.spentUsdMicros,
      snapshot: snap
    })
    projected.push(snap)
  }

  if (projected.length > 0) {
    for (const listener of convexRsiLoopsListeners) {
      listener(projected)
    }
  }
  return projected
}

export interface DeriveConversationRsiOptions {
  readonly rsiLoop?: RsiChatInfoLoopSnapshot | null | undefined
  readonly messages?: ReadonlyArray<RsiInspectableMessage> | undefined
  readonly overridesByLoopId?: Readonly<Record<string, RsiClientLoopOverride>> | undefined
  readonly includeClientStore?: boolean | undefined
}

/**
 * Pure progressive-disclosure derivation of `RsiChatInfoLoopSnapshot | null`
 * for `ChatInfoSidebar` (`ThreadRightSidebar` on Web, `chatInfoView` on Desktop/Mobile).
 *
 * Returns `null` with zero allocations on normal non-RSI conversations so
 * `RsiChatInfoSection` emits `0` DOM nodes.
 */
export const deriveConversationRsiLoopSnapshot = (
  options: DeriveConversationRsiOptions
): RsiChatInfoLoopSnapshot | null => {
  const resolveOverride = (loopId: string): RsiClientLoopOverride | undefined =>
    options.overridesByLoopId?.[loopId] ??
    (options.includeClientStore === true ? clientLoopOverrides.get(loopId) : undefined)

  if (options.rsiLoop !== undefined) {
    if (options.rsiLoop === null) return null
    return mergeRsiLoopSnapshotWithOverride(options.rsiLoop, resolveOverride(options.rsiLoop.loopId))
  }
  const messages = options.messages
  if (!messages || messages.length === 0) return null

  let acc: MutableRsiLoopAcc | null = null

  for (const msg of messages) {
    if (msg.tools) {
      for (const tool of msg.tools) {
        const hint = `${tool.command} ${tool.path}`
        if (!hint.toLowerCase().includes("rsi") && !tool.output.includes("rsi")) continue
        for (const rec of decodeJsonRecords(tool.output)) {
          acc = applyRsiRecordToAccumulator(acc, rec, hint)
        }
      }
    }

    if (msg.activity) {
      for (const act of msg.activity) {
        if (act.kind !== "command" || typeof act.output !== "string") continue
        const hint = `${act.command ?? ""} ${act.path ?? ""} ${act.text ?? ""}`
        if (!hint.toLowerCase().includes("rsi") && !act.output.includes("rsi")) continue
        for (const rec of decodeJsonRecords(act.output)) {
          acc = applyRsiRecordToAccumulator(acc, rec, hint)
        }
      }
    }

    const prose = msg.rawText ?? msg.text
    if (prose.includes("oa-rsi-") || prose.includes("openagents.rsi.") || prose.includes("rsi_")) {
      FENCED_RSI_BLOCK_RE.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = FENCED_RSI_BLOCK_RE.exec(prose)) !== null) {
        const body = match[1] ?? ""
        if (!body.includes("rsi")) continue
        for (const rec of decodeJsonRecords(body)) {
          acc = applyRsiRecordToAccumulator(acc, rec, "fenced_rsi_block")
        }
      }
    }
  }

  if (acc === null) return null

  const baseSnap = accumulatorToSnapshot(acc)
  return mergeRsiLoopSnapshotWithOverride(baseSnap, resolveOverride(baseSnap.loopId))
}

/**
 * Safely extracts an `RsiChatInfoLoopSnapshot | null` from a raw `/api/sessions/:id/snapshot`
 * JSON string using `Schema.fromJsonString` without `JSON.parse` or `try/catch`.
 */
export const extractRsiLoopFromSessionSnapshotJson = (
  rawJson: string
): RsiChatInfoLoopSnapshot | null => {
  if (!rawJson.includes("rsi")) return null
  const decoded = decodeJsonUnknownOption(rawJson)
  if (Option.isNone(decoded) || !isPlainRecord(decoded.value)) return null
  const root = decoded.value
  const snapCandidate = isPlainRecord(root["snapshot"]) ? root["snapshot"] : root
  const rawMessages = snapCandidate["messages"]
  if (!Array.isArray(rawMessages)) {
    const direct = applyRsiRecordToAccumulator(null, snapCandidate, "")
    return direct === null
      ? null
      : deriveConversationRsiLoopSnapshot({
          rsiLoop: {
            loopId: direct.loopId,
            title: direct.title,
            status: direct.status,
            ...(direct.metricLabel !== undefined ? { metricLabel: direct.metricLabel } : {}),
            baselineFormatted: direct.baselineFormatted,
            championFormatted: direct.championFormatted,
            ...(direct.deltaFormatted !== undefined ? { deltaFormatted: direct.deltaFormatted } : {}),
            promotionsCount: direct.promotionsCount,
            totalRunsCount: direct.totalRunsCount,
            ...(direct.activeShift !== undefined ? { activeShift: direct.activeShift } : {}),
            spentUsdMicros: direct.spentUsdMicros,
            monthlyCapUsdMicros: direct.monthlyCapUsdMicros,
            promotedOutputs: direct.promotedOutputs,
            lessonsCount: direct.lessonsCount
          }
        })
  }
  const inspectable: Array<RsiInspectableMessage> = []
  for (const rawMsg of rawMessages) {
    if (!isPlainRecord(rawMsg)) continue
    const text = typeof rawMsg["text"] === "string" ? rawMsg["text"] : ""
    const rawTools = Array.isArray(rawMsg["tools"]) ? rawMsg["tools"] : []
    const tools: Array<Pick<ToolCallEntry, "command" | "path" | "output">> = []
    for (const rt of rawTools) {
      if (!isPlainRecord(rt)) continue
      tools.push({
        command: typeof rt["command"] === "string" ? rt["command"] : "",
        path: typeof rt["path"] === "string" ? rt["path"] : "",
        output: typeof rt["output"] === "string" ? rt["output"] : ""
      })
    }
    const rawActs = Array.isArray(rawMsg["activity"]) ? rawMsg["activity"] : []
    const activity: Array<Pick<ActivityItem, "kind" | "command" | "path" | "text" | "output">> = []
    for (const ra of rawActs) {
      if (!isPlainRecord(ra)) continue
      const kind = ra["kind"]
      if (
        kind !== "thought" &&
        kind !== "said" &&
        kind !== "command" &&
        kind !== "view" &&
        kind !== "subagent"
      ) {
        continue
      }
      activity.push({
        kind,
        ...(typeof ra["command"] === "string" ? { command: ra["command"] } : {}),
        ...(typeof ra["path"] === "string" ? { path: ra["path"] } : {}),
        ...(typeof ra["text"] === "string" ? { text: ra["text"] } : {}),
        ...(typeof ra["output"] === "string" ? { output: ra["output"] } : {})
      })
    }
    inspectable.push({ text, tools, activity })
  }
  return deriveConversationRsiLoopSnapshot({ messages: inspectable })
}
