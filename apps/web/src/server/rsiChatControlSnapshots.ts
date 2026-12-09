/**
 * Pure snapshot, metric formatting, and input normalization helpers for
 * `rsiChatControlTools.ts` & `rsiSlashCommandDispatcher.ts` (`#14595`, `#14618`).
 *
 * Strictly USD credits only (`$10.00`, `$25.00`, `$50.00`, `$200.00`).
 */
import {
  redactChatControlSecrets,
  RSI_CHAT_BUDGET_PRESETS_USD_MICROS
} from "@openagentsinc/shared/chat-control-tools.ts"
import { formatRsiUsdCredits } from "@openagentsinc/shared/rsi-service.ts"
import type { StoredRsiLoopRecord } from "./rsiLoopState.ts"

export const DEFAULT_RSI_CHAT_MONTHLY_CAP_MICROS = 40_000_000
export const DEFAULT_RSI_CHAT_RESERVE_FLOOR_MICROS = 5_000_000
export const DEFAULT_RSI_CHAT_CALIBRATION_USD_MICROS = 650_000
export const DEFAULT_RSI_CHAT_BASELINE_SCORE_BPS = 6_500

export const asRec = (v: unknown): Readonly<Record<string, unknown>> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Readonly<Record<string, unknown>>)
    : {}

export const strOpt = (
  obj: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): string | undefined => {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return undefined
}

export const numOpt = (
  obj: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): number | undefined => {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "number" && Number.isFinite(v)) return v
  }
  return undefined
}

export const boolOpt = (
  obj: Readonly<Record<string, unknown>>,
  ...keys: ReadonlyArray<string>
): boolean | undefined => {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "boolean") return v
  }
  return undefined
}

export const slugifyTitle = (raw: string): string => {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  if (base.length === 0) return "rsi-target"
  return /^[a-z]/.test(base) ? base : `rsi-${base}`.slice(0, 48)
}

export const formatBpsMetric = (bps: number, unitLabel?: string | undefined): string => {
  const safe = Number.isFinite(bps) ? bps : 0
  const unit = (unitLabel ?? "").trim()
  if (unit === "ms" || unit === "p95_ms") {
    return `${(safe / 100).toFixed(1).replace(/\.0$/, "")} ms`
  }
  const pct = (safe / 100).toFixed(1).replace(/\.0$/, "")
  return unit.length > 0 &&
    !unit.includes("%") &&
    unit.toLowerCase() !== "bps" &&
    unit !== "score_bps"
    ? `${pct}% ${unit}`
    : `${pct}%`
}

export const formatSignedDeltaBps = (deltaBps: number): string => {
  const safe = Number.isFinite(deltaBps) ? deltaBps : 0
  const absPct = (Math.abs(safe) / 100).toFixed(1).replace(/\.0$/, "")
  return safe < 0 ? `−${absPct}%` : safe > 0 ? `+${absPct}%` : "0%"
}

const RUNG_DISPLAY: Readonly<Record<string, string>> = {
  rung_0_preflight: "Rung 0 Preflight",
  rung_0_5_fast_screen: "Rung 0.5 Fast Screen",
  rung_1_canary: "Rung 1 Canary",
  rung_2_dev_ablation: "Rung 2 Dev Ablation",
  rung_3_confirm_abba: "Rung 3 Blind Judge",
  rung_4_vault_audit: "Rung 4 Vault Audit"
}

export const buildSidebarLoopSnapshot = (
  statusRes: Readonly<Record<string, unknown>>,
  overrideCapMicros?: number | undefined
): Readonly<Record<string, unknown>> => {
  const loop = asRec(statusRes["loop"])
  const benchmark = asRec(loop["benchmark"])
  const budget = asRec(loop["budget"])
  const unitLabel = strOpt(benchmark, "unitLabel", "unit_label")
  const baselineBps =
    numOpt(statusRes, "baseline_score_bps", "baselineScoreBps") ??
    numOpt(loop, "baselineScoreBps", "baseline_score_bps") ??
    0
  const championBps =
    numOpt(statusRes, "champion_score_bps", "championScoreBps") ??
    numOpt(loop, "championScoreBps", "champion_score_bps") ??
    baselineBps
  const netGainBps = numOpt(statusRes, "net_gain_bps", "netGainBps") ?? (championBps - baselineBps)
  const spentUsdMicros = Math.max(
    0,
    Math.trunc(numOpt(statusRes, "tag_period_spend_micros", "spentUsdMicros") ?? 0)
  )
  const monthlyCapUsdMicros = Math.max(
    100_000,
    Math.trunc(
      overrideCapMicros ??
        numOpt(statusRes, "monthly_cap_usd_micros", "monthlyCapUsdMicros") ??
        numOpt(budget, "monthlyCapUsdMicros", "monthly_cap_usd_micros") ??
        DEFAULT_RSI_CHAT_MONTHLY_CAP_MICROS
    )
  )
  const rawShift = asRec(statusRes["active_shift"] ?? statusRes["activeShift"])
  const shiftRung = strOpt(rawShift, "rung", "rungLabel")
  const shiftExpId = strOpt(rawShift, "experiment_id", "experimentId")
  const activeShift =
    shiftRung && shiftExpId
      ? {
          rungLabel: RUNG_DISPLAY[shiftRung] ?? shiftRung,
          experimentId: shiftExpId,
          ...(strOpt(rawShift, "lever") !== undefined ? { lever: strOpt(rawShift, "lever") } : {}),
          ...(strOpt(rawShift, "summary") !== undefined
            ? { summary: strOpt(rawShift, "summary") }
            : {})
        }
      : null

  const recentPromos = Array.isArray(statusRes["recent_promotions"])
    ? statusRes["recent_promotions"]
    : []
  const promotedOutputs = recentPromos.slice(0, 5).map((rawPromo, idx) => {
    const p = asRec(rawPromo)
    const expId = strOpt(p, "claimId", "claim_id", "promotionId", "promotion_id") ?? `exp_${idx + 1}`
    const ref = strOpt(p, "promotedArtifactRef", "promoted_artifact_ref")
    const prMatch = ref ? /(?:#|\/pull\/)(\d+)\b/i.exec(ref) : null
    const prNumber = prMatch?.[1] ? Number(prMatch[1]) : undefined
    const lever = strOpt(p, "lever") ?? ""
    const kind =
      prNumber !== undefined
        ? "pr"
        : lever.startsWith("L-F")
          ? "lora"
          : lever.startsWith("L-D") || lever.startsWith("L-E")
            ? "policy"
            : "skill"
    const label =
      prNumber !== undefined ? `PR #${prNumber}` : ref && !ref.startsWith("http") ? ref : expId
    const deltaBps = numOpt(p, "confirmDeltaBps", "confirm_delta_bps")
    return {
      id: strOpt(p, "promotionId", "promotion_id") ?? `promo_${expId}`,
      kind,
      label,
      ...(deltaBps !== undefined ? { deltaFormatted: formatSignedDeltaBps(deltaBps) } : {}),
      ...(prNumber !== undefined ? { prNumber } : {}),
      ...(ref !== undefined && (ref.startsWith("/") || ref.startsWith("https://"))
        ? { href: ref }
        : {}),
      experimentId: expId
    }
  })

  return {
    loopId: strOpt(loop, "loopId", "loop_id") ?? "rsi_loop",
    title: strOpt(loop, "title") ?? "RSI Loop",
    status: strOpt(loop, "status") ?? "ready",
    ...(unitLabel !== undefined ? { metricLabel: unitLabel } : {}),
    baselineFormatted: formatBpsMetric(baselineBps, unitLabel),
    championFormatted: formatBpsMetric(championBps, unitLabel),
    ...(netGainBps !== 0 ? { deltaFormatted: formatSignedDeltaBps(netGainBps) } : {}),
    promotionsCount: Math.max(
      0,
      Math.trunc(numOpt(statusRes, "promotions_count", "promotionsCount") ?? 0)
    ),
    totalRunsCount: Math.max(
      0,
      Math.trunc(numOpt(statusRes, "total_runs_count", "experiments_count") ?? 0)
    ),
    activeShift,
    spentUsdMicros,
    monthlyCapUsdMicros,
    promotedOutputs,
    lessonsCount: Math.max(0, Math.trunc(numOpt(statusRes, "lessons_count", "lessonsCount") ?? 0))
  }
}

export const normalizeOnboardInput = (
  input: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const out: Record<string, unknown> = { ...input }
  const strPairs: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["benchmarkId", ["benchmarkId", "benchmark_id"]],
    ["targetTitle", ["targetTitle", "target_title"]],
    ["goalStatement", ["goalStatement", "goal_statement"]],
    ["repoSlug", ["repoSlug", "repo_slug"]],
    ["goldenTestCmd", ["goldenTestCmd", "golden_test_cmd"]],
    ["benchCmd", ["benchCmd", "bench_cmd"]],
    ["scorerCmd", ["scorerCmd", "scorer_cmd"]],
    ["unitLabel", ["unitLabel", "unit_label"]],
    ["targetKind", ["targetKind", "target_kind"]],
    ["confidentialityTier", ["confidentialityTier", "confidentiality_tier"]],
    ["conversationId", ["conversationId", "conversation_id", "sessionId", "session_id"]],
    ["projectId", ["projectId", "project_id"]]
  ]
  for (const [dest, aliases] of strPairs) {
    const v = strOpt(input, ...aliases)
    if (v !== undefined) out[dest] = v
  }
  const numPairs: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["workloadCount", ["workloadCount", "workload_count"]],
    ["baselineScoreBps", ["baselineScoreBps", "baseline_score_bps"]],
    ["calibrationUsdMicros", ["calibrationUsdMicros", "calibration_usd_micros"]],
    ["monthlyCapUsdMicros", ["monthlyCapUsdMicros", "monthly_cap_usd_micros"]],
    [
      "reserveFloorUsdMicros",
      ["reserveFloorUsdMicros", "min_account_floor_usd_micros", "reserve_floor_usd_micros"]
    ]
  ]
  for (const [dest, aliases] of numPairs) {
    const v = numOpt(input, ...aliases)
    if (v !== undefined) out[dest] = v
  }
  return out
}

export const inferSlashGoalTemplateSpec = (
  rawGoal: string,
  repoSlugFallback: string
): Record<string, unknown> => {
  const goal = rawGoal.trim()
  const lower = goal.toLowerCase()
  const title =
    goal.length > 0
      ? goal.length > 72
        ? `${goal.slice(0, 69).trimEnd()}...`
        : goal
      : "Workspace Performance & Reliability"
  const slug = slugifyTitle(title)
  const repoMatch = /\b([a-z0-9_.-]+\/[a-z0-9_.-]+)\b/i.exec(goal)
  const repoSlug = repoMatch?.[1] ?? repoSlugFallback

  if (/\b(support|ticket|zendesk|intercom|helpdesk|escalat)/i.test(lower)) {
    const records = Array.from({ length: 12 }, (_, i) => ({
      thread_id: `th_${slug}_${i + 1}`,
      inbound_messages: [
        `Customer request #${i + 1}: ${goal || "Verify billing & workspace access resolution"}`
      ],
      verified_resolution: `Resolved support case #${i + 1} with cited runbook verification.`,
      should_escalate: i % 4 === 0,
      category: i % 2 === 0 ? "billing_usd" : "workspace_ops"
    }))
    return {
      template: "T3_support_ops",
      slug,
      title,
      targetTitle: title,
      goalStatement: goal || title,
      targetKind: "support_ops",
      unitLabel: "Verified Resolution (%)",
      records
    }
  }

  if (/\b(browser|playwright|e2e\s+flow|checkout\s+flow)\b|https?:\/\//i.test(lower)) {
    const urlMatch = /(https?:\/\/[^\s]+)/i.exec(goal)
    const entryUrl = urlMatch?.[1] ?? "https://app.example.com"
    const fixtures = Array.from({ length: 12 }, (_, i) => ({
      fixtureId: `fx_${i + 1}`,
      category: i % 2 === 0 ? "happy_path" : "edge_validation",
      fixtureInputs: { step: i + 1 },
      expectedAssertions: [{ kind: "selector_exists", selectorOrPattern: "[data-ready='true']" }]
    }))
    return {
      template: "T5_browser_workflow",
      slug,
      title,
      targetTitle: title,
      goalStatement: goal || title,
      targetKind: "browser_workflow",
      recipe_id: `${slug}-recipe`,
      entry_url: entryUrl,
      unitLabel: "Workflow Completion (%)",
      fixtures
    }
  }

  const isLatencyGoal = /\b(latency|p95|p99|response\s+time|tti|ttft|ms)\b/i.test(lower)
  return {
    template: "T1_repo_performance",
    slug,
    title,
    targetTitle: title,
    goalStatement: goal || title,
    targetKind: "codebase",
    repoSlug,
    direction: isLatencyGoal ? "minimize" : "maximize",
    unitLabel: isLatencyGoal ? "p95_ms" : "score_bps",
    workloadCount: 12
  }
}

export const buildCalibrationStatusCardFromRecord = (
  rec: StoredRsiLoopRecord,
  statusRes: Readonly<Record<string, unknown>>,
  overrideCapMicros?: number | undefined
): Record<string, unknown> => {
  const loopObj = asRec(statusRes["loop"])
  const benchmarkObj = asRec(loopObj["benchmark"])
  const budgetObj = asRec(loopObj["budget"])
  const cal = rec.lastCalibrationReceipt
  const unitLabel =
    strOpt(benchmarkObj, "unitLabel", "unit_label") ?? rec.spec.benchmark.unitLabel
  const baselineBps =
    numOpt(statusRes, "baseline_score_bps", "baselineScoreBps") ??
    rec.spec.baselineScoreBps ??
    cal?.baselineScoreBps ??
    0
  const baseFmt = formatBpsMetric(baselineBps, unitLabel)
  const cvBps = cal?.baselineRepeatabilityCvBps ?? 0
  const maxCvBps = cal?.maxRepeatabilityCvBps ?? rec.spec.benchmark.maxRepeatabilityCvBps
  const capMicros = Math.max(
    100_000,
    Math.trunc(
      overrideCapMicros ??
        numOpt(statusRes, "monthly_cap_usd_micros", "monthlyCapUsdMicros") ??
        numOpt(budgetObj, "monthlyCapUsdMicros", "monthly_cap_usd_micros") ??
        rec.spec.budget.monthlyCapUsdMicros ??
        DEFAULT_RSI_CHAT_MONTHLY_CAP_MICROS
    )
  )
  const floorMicros =
    numOpt(budgetObj, "minAccountFloorUsdMicros", "min_account_floor_usd_micros") ??
    rec.spec.budget.minAccountFloorUsdMicros ??
    DEFAULT_RSI_CHAT_RESERVE_FLOOR_MICROS
  const estCycleMicros = cal?.estimatedCycleUsdMicros ?? 650_000
  const rsiLoop = buildSidebarLoopSnapshot(statusRes, capMicros)
  return redactChatControlSecrets({
    _card: "rsi_calibration" as const,
    schema: "openagents.rsi.calibration.v1",
    receiptId: cal?.receiptId ?? `${rec.spec.loopId}_rev${rec.spec.revision}`,
    loopId: rec.spec.loopId,
    slug: rec.spec.slug,
    title: rec.spec.title,
    targetTitle: rec.spec.title,
    benchmarkId: rec.spec.benchmark.benchmarkId,
    targetKind: rec.spec.targetKind,
    confidentialityTier: rec.spec.confidentialityTier,
    unitLabel,
    baselineFormatted: baseFmt,
    baselineScore: baseFmt,
    baselineScoreBps: baselineBps,
    noiseCv: `${(cvBps / 100).toFixed(1)}%`,
    cvBps,
    baselineRepeatabilityCvBps: cvBps,
    maxRepeatabilityCvBps: maxCvBps,
    cvPassed: cvBps <= maxCvBps,
    nullProbePassed: cal?.nullProbeCaughtFailure ?? true,
    confirmHoldoutSealed: cal?.confirmProtected403Verified ?? true,
    devCaseCount: rec.spec.benchmark.devCaseCount,
    canaryCaseCount: rec.spec.benchmark.canaryCaseCount,
    confirmCaseCount: rec.spec.benchmark.confirmCaseCount,
    vaultCaseCount: rec.spec.benchmark.vaultCaseCount,
    estimatedCycleUsdMicros: estCycleMicros,
    recommendedShiftCostUsdMicros: estCycleMicros,
    monthlyCapUsdMicros: capMicros,
    selectedMonthlyCapUsdMicros: capMicros,
    monthlyCapUsd: formatRsiUsdCredits(capMicros),
    reserveFloorUsdMicros: floorMicros,
    reserveFloorUsd: formatRsiUsdCredits(floorMicros),
    budgetPresetsUsdMicros: [...RSI_CHAT_BUDGET_PRESETS_USD_MICROS],
    spentUsdMicros: Math.max(
      0,
      Math.trunc(numOpt(statusRes, "tag_period_spend_micros") ?? rec.periodSpendUsdMicros)
    ),
    currency: "USD",
    status: strOpt(loopObj, "status") ?? rec.spec.status,
    rsiLoop
  })
}
