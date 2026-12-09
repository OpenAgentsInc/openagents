/**
 * Pure snapshot, metric formatting, and input normalization helpers for
 * `rsiChatControlTools.ts` (`#14595`).
 *
 * Strictly USD credits only (`$10.00`, `$25.00`, `$50.00`, `$200.00`).
 */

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
