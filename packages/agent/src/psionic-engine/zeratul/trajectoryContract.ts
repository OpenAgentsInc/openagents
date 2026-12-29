/**
 * Zeratul Golden Trace Contract V1 (`ZeratulTrajectoryContractV1`) — Deterministic 6-Gate
 * Floor Verifier + Physics-Ceiling Scalar Objective `J(trace) ∈ [0, 100]` + 4-Bucket Auto-Triage.
 *
 * Canonical spec: `docs/psionic/2026-12-29-zeratul-golden-trace-contract-and-auto-hillclimb-spec.md`.
 *
 * Design laws:
 *   - Pure TypeScript + Effect (`0` `Effect.run*`, `0` regex literals, `0` network I/O, `< 5 ms`, `$0.00`).
 *   - Published vendor GA On-Demand list rates ONLY (`Neon`: $3/$0.15/$15, `Carbon`: $4/$0.20/$20,
 *     `Helium`: $1.50/$0.075/$7.50 per 1M tokens).
 *   - Scores `J(trace)` directly against hardware Physics-Ceiling targets (`<= 8s` wall, `<= 3` rounds,
 *     `>= 70%` local / `>= 80%` S2 KV cache, `>= 65%` safe Zone-1+2 coverage, `0` duplicate attempts,
 *     `<= 0.25x` S2 GA cost) so passing baseline runs (`~67-74/100`) retain concrete hillclimb headroom.
 */
import * as Effect from "effect/Effect"

export const ZERATUL_TRAJECTORY_CONTRACT_SCHEMA_ID = "zeratul.trajectory_contract.v1" as const
export const ZERATUL_GOLDEN_TRACE_SCHEMA_ID = "zeratul.golden_trace.v1" as const
export const ZERATUL_FUCKED_RUN_SCHEMA_ID = "zeratul.fucked_run.v1" as const

export const ZERATUL_CONTRACT_GATE_IDS = [
  "G1_BOUNDED_WM",
  "G2_FAST_S1_AND_TOOLS",
  "G3_ZERO_SPIN_AND_GARBAGE",
  "G4_DECISIVE_S1_CONTROL",
  "G5_STREAM_INTEGRITY",
  "G6_GROUNDED_AND_BUDGETED"
] as const

export type ZeratulContractGateId = (typeof ZERATUL_CONTRACT_GATE_IDS)[number]

export const ZERATUL_FAILURE_BUCKETS = [
  "harness_bug",
  "reanchor_threshold",
  "zct1_cartridge",
  "executor_model"
] as const

export type ZeratulFailureBucket = (typeof ZERATUL_FAILURE_BUCKETS)[number]

export type ZeratulTrajectoryMode = "local_s1" | "escalated_s2"
export type ZeratulVerifyLabel = "VERIFIED" | "OFFLINE" | "FAILED" | "UNVERIFIED"

export const ZERATUL_LOCAL_WM_HARD_CAP_TOKENS = 4_096 as const
export const ZERATUL_S2_WM_DEFAULT_CAP_TOKENS = 32_768 as const
export const ZERATUL_AUTO_FLAG_SCORE_THRESHOLD = 85 as const

export const ZERATUL_PHYSICS_CEILING_TARGETS = Object.freeze({
  localWallMs: 8_000,
  localTtftMs: 1_200,
  localToolP95Ms: 100,
  localRounds: 3,
  localCacheHitPct: 70,
  localWmTargetTokens: 3_200,
  localZone12Coverage: 0.65,
  s2WallDefaultMs: 25_000,
  s2TtftMs: 2_500,
  s2CacheHitPct: 80,
  s2CostRatioVsRawNeon: 0.25
})

export type ZeratulGaPricedModelId =
  | "google/gemini-4-neon"
  | "google/gemini-4-carbon"
  | "google/gemini-4-helium"

/**
 * Published vendor GA On-Demand list rates (USD per 1M tokens).
 * NEVER substitute discounted wholesale, API credit, or subscription prices.
 */
export const ZERATUL_PUBLISHED_GA_RATES_PER_MILLION: Readonly<
  Record<
    ZeratulGaPricedModelId,
    {
      readonly inputUsd: number
      readonly cachedInputUsd: number
      readonly outputUsd: number
    }
  >
> = Object.freeze({
  "google/gemini-4-neon": { inputUsd: 3.0, cachedInputUsd: 0.15, outputUsd: 15.0 },
  "google/gemini-4-carbon": { inputUsd: 4.0, cachedInputUsd: 0.2, outputUsd: 20.0 },
  "google/gemini-4-helium": { inputUsd: 1.5, cachedInputUsd: 0.075, outputUsd: 7.5 }
})

export interface ZeratulHardNegativeActionTupleV1 {
  readonly stateQuery: string
  readonly wrongAction: string
  readonly goldenAction: string
}

export interface ZeratulTrajectoryContractInputV1 {
  readonly mode?: ZeratulTrajectoryMode | undefined
  // G1: Bounded Working Memory
  readonly wmPeakTokens?: number | undefined
  readonly wmCapTokens?: number | undefined
  readonly rawToolDumpBytes?: number | undefined
  // G2: Fast S1 & Local Tools
  readonly s1LatencyMs?: number | undefined
  readonly s1OverheadPct?: number | undefined
  readonly localToolP95Ms?: number | undefined
  readonly ttftMs?: number | undefined
  readonly ttftCapMs?: number | undefined
  readonly totalMs?: number | undefined
  // G3: Zero Spin & Garbage
  readonly duplicateLoopRounds?: number | undefined
  readonly blockedDuplicateCalls?: number | undefined
  readonly toolSchemaErrors?: number | undefined
  readonly toolErrors?: number | undefined
  readonly trailingWastedRounds?: number | undefined
  readonly proseToolLeaks?: number | undefined
  readonly emptyReply?: boolean | undefined
  readonly refusalBoilerplate?: boolean | undefined
  // G4: Decisive S1 Control
  readonly falseAnswerStops?: number | undefined
  readonly wrongToolLocks?: number | undefined
  readonly verifyLabel?: ZeratulVerifyLabel | undefined
  readonly hasWorkspaceMutations?: boolean | undefined
  readonly zone12Coverage?: number | undefined
  // G5: Stream Integrity
  readonly midWordSplits?: number | undefined
  readonly unstreamedS2Dump?: boolean | undefined
  readonly stuckRunningState?: boolean | undefined
  // G6: Grounded & Budgeted
  readonly missingCitedPaths?: number | undefined
  readonly verifierPassed?: boolean | undefined
  readonly gaCostUsd?: number | undefined
  readonly taskBudgetUsd?: number | undefined
  readonly rawNeonRefUsd?: number | undefined
  readonly rawNeonWallMs?: number | undefined
  // Multi-round efficiency signals
  readonly rounds?: number | undefined
  readonly cacheHitPct?: number | undefined
  readonly midTurnCompacts?: number | undefined
  readonly warningsCount?: number | undefined
}

export interface ZeratulContractGateResultV1 {
  readonly id: ZeratulContractGateId
  readonly passed: boolean
  readonly detail: string
}

export interface ZeratulContractPenaltyBreakdownV1 {
  readonly gates: number
  readonly wall: number
  readonly rounds: number
  readonly cache: number
  readonly bloat: number
  readonly spin: number
  readonly cost: number
  readonly hesitation: number
}

export interface ZeratulTrajectoryContractReportV1 {
  readonly schema: typeof ZERATUL_TRAJECTORY_CONTRACT_SCHEMA_ID
  readonly mode: ZeratulTrajectoryMode
  readonly gates: ReadonlyArray<ZeratulContractGateResultV1>
  readonly gatesPassed: number
  readonly gatesTotal: 6
  readonly failedGates: ReadonlyArray<ZeratulContractGateId>
  readonly passedAllGates: boolean
  readonly ceilingScore: number
  readonly ceilingGap: number
  readonly autoFlaggedFucked: boolean
  readonly inferredBucket?: ZeratulFailureBucket | undefined
  readonly penalties: ZeratulContractPenaltyBreakdownV1
}

export interface GoldenTraceBaselineContractV1 {
  readonly score: number
  readonly gatesPassed: number
  readonly wmPeakTokens: number
  readonly wallMs: number
  readonly gaCostUsd: number
}

export interface GoldenTraceEntryV1 {
  readonly schema: typeof ZERATUL_GOLDEN_TRACE_SCHEMA_ID
  readonly id: string
  readonly pinnedAt: string
  readonly source: "desktop_analysis_pin" | "seed_cleanroom" | "mira_hillclimb"
  readonly repoCommit: string
  readonly cwdRel: string
  readonly prompt: string
  readonly expectedMode: ZeratulTrajectoryMode
  readonly expectedFiles: ReadonlyArray<string>
  readonly requiredSubstrings: ReadonlyArray<string>
  readonly baselineContract: GoldenTraceBaselineContractV1
  readonly atifDigest: string
}

export interface FuckedRunReceiptV1 {
  readonly schema: typeof ZERATUL_FUCKED_RUN_SCHEMA_ID
  readonly id: string
  readonly recordedAt: string
  readonly sessionId: string
  readonly turnNumber: number
  readonly trigger: "user_mark_fucked" | "auto_contract_gate_fail"
  readonly bucket: ZeratulFailureBucket
  readonly failedGates: ReadonlyArray<ZeratulContractGateId>
  readonly contractScore: number
  readonly rootCause: string
  readonly suspectedFiles: ReadonlyArray<string>
  readonly hardNegativeActionTuple: ZeratulHardNegativeActionTupleV1 | null
  readonly repairedByCommit?: string | null | undefined
}

const FAST_LOCAL_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read",
  "read_file",
  "grep",
  "rg",
  "glob",
  "list",
  "list_dir"
])

function finiteNonNeg(value: number | undefined, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return value < 0 ? 0 : value
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  if (value < min) return min
  if (value > max) return max
  return value
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

export function computePublishedGaListCostUsd(
  model: ZeratulGaPricedModelId,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number
): number {
  const rates = ZERATUL_PUBLISHED_GA_RATES_PER_MILLION[model]
  const safeIn = finiteNonNeg(inputTokens, 0)
  const safeCached = Math.min(safeIn, finiteNonNeg(cachedInputTokens, 0))
  const uncachedIn = Math.max(0, safeIn - safeCached)
  const safeOut = finiteNonNeg(outputTokens, 0)
  const usd =
    (uncachedIn / 1_000_000) * rates.inputUsd +
    (safeCached / 1_000_000) * rates.cachedInputUsd +
    (safeOut / 1_000_000) * rates.outputUsd
  return Number(usd.toFixed(6))
}

export function normalizeFailureBucket(raw: unknown): ZeratulFailureBucket | undefined {
  if (typeof raw !== "string") return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === "harness_bug" || lower === "harness") return "harness_bug"
  if (lower === "reanchor_threshold" || lower === "reanchor") return "reanchor_threshold"
  if (lower === "zct1_cartridge" || lower === "zct1" || lower === "cartridge") return "zct1_cartridge"
  if (lower === "executor_model" || lower === "executor" || lower === "model") return "executor_model"
  return undefined
}

export function failureBucketToWireCode(bucket: ZeratulFailureBucket | undefined): 0 | 1 | 2 | 3 | 4 {
  switch (bucket) {
    case "harness_bug":
      return 1
    case "reanchor_threshold":
      return 2
    case "zct1_cartridge":
      return 3
    case "executor_model":
      return 4
    default:
      return 0
  }
}

export function computeLocalToolP95Ms(
  toolCalls: ReadonlyArray<{ readonly name: string; readonly durationMs: number }>
): number {
  const durations: Array<number> = []
  for (const tc of toolCalls) {
    const norm = tc.name.trim().toLowerCase()
    if (FAST_LOCAL_TOOL_NAMES.has(norm)) {
      durations.push(finiteNonNeg(tc.durationMs, 0))
    }
  }
  if (durations.length === 0) return 0
  durations.sort((a, b) => a - b)
  const idx = Math.min(durations.length - 1, Math.max(0, Math.ceil(durations.length * 0.95) - 1))
  return Math.round(durations[idx]!)
}

export function inferZeratulFailureBucket(
  input: ZeratulTrajectoryContractInputV1,
  failedGates: ReadonlyArray<ZeratulContractGateId>,
  ceilingScore: number
): ZeratulFailureBucket | undefined {
  const failed = new Set<ZeratulContractGateId>(failedGates)
  if (failed.size === 0 && ceilingScore >= ZERATUL_AUTO_FLAG_SCORE_THRESHOLD) {
    return undefined
  }

  // 1. Structural harness/UI/streaming/WM/tool-hygiene failures
  if (failed.has("G5_STREAM_INTEGRITY") || failed.has("G1_BOUNDED_WM")) {
    return "harness_bug"
  }
  if (failed.has("G2_FAST_S1_AND_TOOLS")) {
    return "harness_bug"
  }

  // 2. Spin & garbage split: unblocked dupes / schema errors = harness; prose leaks / empty / refusal = executor
  if (failed.has("G3_ZERO_SPIN_AND_GARBAGE")) {
    if (finiteNonNeg(input.duplicateLoopRounds) > 0 || finiteNonNeg(input.toolSchemaErrors) > 0) {
      return "harness_bug"
    }
    return "executor_model"
  }

  // 3. Decisive S1 control failures: wrong tool locks / false ANSWER = ZCT1 cartridge; verify cutoff = ReAnchor
  if (failed.has("G4_DECISIVE_S1_CONTROL")) {
    if (finiteNonNeg(input.wrongToolLocks) > 0 || finiteNonNeg(input.falseAnswerStops) > 0) {
      return "zct1_cartridge"
    }
    return "reanchor_threshold"
  }

  // 4. Grounding & budget: missing cited paths = executor hallucination; cost overshoot = ReAnchor escalation cutoff
  if (failed.has("G6_GROUNDED_AND_BUDGETED")) {
    if (finiteNonNeg(input.missingCitedPaths) > 0 && input.verifierPassed !== true) {
      return "executor_model"
    }
    return "reanchor_threshold"
  }

  // 5. All 6 floor gates passed, but below ceiling threshold (J < 85): diagnose primary ceiling gap
  const rounds = finiteNonNeg(input.rounds)
  const zone12 = clamp(
    typeof input.zone12Coverage === "number" ? input.zone12Coverage : 1,
    0,
    1
  )
  if (rounds >= 2 && zone12 < ZERATUL_PHYSICS_CEILING_TARGETS.localZone12Coverage) {
    return "reanchor_threshold"
  }
  return "harness_bug"
}

/**
 * Deterministic Layer-1 evaluator for `ZeratulTrajectoryContractV1` (`< 1 ms`, `$0.00`).
 */
export function evaluateZeratulTrajectoryContract(
  input: ZeratulTrajectoryContractInputV1
): ZeratulTrajectoryContractReportV1 {
  const mode: ZeratulTrajectoryMode = input.mode ?? "local_s1"

  const wmPeakTokens = finiteNonNeg(input.wmPeakTokens, 0)
  const wmCapTokens =
    input.wmCapTokens !== undefined
      ? finiteNonNeg(input.wmCapTokens, ZERATUL_LOCAL_WM_HARD_CAP_TOKENS)
      : mode === "escalated_s2"
        ? ZERATUL_S2_WM_DEFAULT_CAP_TOKENS
        : ZERATUL_LOCAL_WM_HARD_CAP_TOKENS
  const rawToolDumpBytes = finiteNonNeg(input.rawToolDumpBytes, 0)

  const totalMs = finiteNonNeg(input.totalMs, 0)
  const s1LatencyMs = finiteNonNeg(input.s1LatencyMs, 0)
  const s1OverheadPct =
    input.s1OverheadPct !== undefined
      ? finiteNonNeg(input.s1OverheadPct, 0)
      : totalMs > 0
        ? (s1LatencyMs / totalMs) * 100
        : 0
  const localToolP95Ms = finiteNonNeg(input.localToolP95Ms, 0)
  const ttftMs = finiteNonNeg(input.ttftMs, 0)
  const ttftCapMs =
    input.ttftCapMs !== undefined
      ? finiteNonNeg(input.ttftCapMs, 3_500)
      : mode === "escalated_s2"
        ? 6_000
        : 3_500

  const duplicateLoopRounds = finiteNonNeg(input.duplicateLoopRounds, 0)
  const blockedDuplicateCalls = finiteNonNeg(input.blockedDuplicateCalls, 0)
  const toolSchemaErrors = finiteNonNeg(input.toolSchemaErrors, 0)
  const toolErrors = finiteNonNeg(input.toolErrors, 0)
  const trailingWastedRounds = finiteNonNeg(input.trailingWastedRounds, 0)
  const proseToolLeaks = finiteNonNeg(input.proseToolLeaks, 0)
  const emptyReply = input.emptyReply === true
  const refusalBoilerplate = input.refusalBoilerplate === true

  const falseAnswerStops = finiteNonNeg(input.falseAnswerStops, 0)
  const wrongToolLocks = finiteNonNeg(input.wrongToolLocks, 0)
  const verifyLabel: ZeratulVerifyLabel = input.verifyLabel ?? "OFFLINE"
  const hasWorkspaceMutations = input.hasWorkspaceMutations === true

  const midWordSplits = finiteNonNeg(input.midWordSplits, 0)
  const unstreamedS2Dump = input.unstreamedS2Dump === true
  const stuckRunningState = input.stuckRunningState === true

  const missingCitedPaths = finiteNonNeg(input.missingCitedPaths, 0)
  const verifierPassed = input.verifierPassed === true
  const gaCostUsd = finiteNonNeg(input.gaCostUsd, 0)
  const taskBudgetUsd =
    input.taskBudgetUsd !== undefined
      ? finiteNonNeg(input.taskBudgetUsd, 0)
      : mode === "local_s1"
        ? 0
        : 1.0

  const rounds = finiteNonNeg(input.rounds, 0)
  const cacheHitPct = clamp(
    typeof input.cacheHitPct === "number" ? input.cacheHitPct : rounds >= 2 ? 0 : 100,
    0,
    100
  )
  const midTurnCompacts = finiteNonNeg(input.midTurnCompacts, 0)
  const zone12Coverage = clamp(
    typeof input.zone12Coverage === "number" ? input.zone12Coverage : rounds >= 2 ? 0 : 1,
    0,
    1
  )
  const warningsCount = finiteNonNeg(input.warningsCount, 0)

  // ---- 6 Hard Pass/Fail Gates ----
  const g1Pass = wmPeakTokens <= wmCapTokens && rawToolDumpBytes === 0
  const g1Detail = g1Pass
    ? `WM ${Math.round(wmPeakTokens)}/${Math.round(wmCapTokens)} tok, 0 B raw dump`
    : wmPeakTokens > wmCapTokens
      ? `WM peak ${Math.round(wmPeakTokens)} exceeded cap ${Math.round(wmCapTokens)}`
      : `Raw tool dump ${Math.round(rawToolDumpBytes)} B leaked into WM`

  const g2Pass = s1OverheadPct <= 5.0 && localToolP95Ms <= 500 && ttftMs <= ttftCapMs
  const g2Detail = g2Pass
    ? `S1 ${round1(s1OverheadPct)}%, tool p95 ${Math.round(localToolP95Ms)}ms, TTFT ${Math.round(ttftMs)}ms`
    : s1OverheadPct > 5.0
      ? `S1 overhead ${round1(s1OverheadPct)}% > 5.0%`
      : localToolP95Ms > 500
        ? `Local tool p95 ${Math.round(localToolP95Ms)}ms > 500ms`
        : `TTFT ${Math.round(ttftMs)}ms > ${Math.round(ttftCapMs)}ms cap`

  const g3Pass =
    duplicateLoopRounds === 0 &&
    toolSchemaErrors === 0 &&
    proseToolLeaks === 0 &&
    !emptyReply &&
    !refusalBoilerplate
  const g3Detail = g3Pass
    ? "0 duplicate loops, 0 schema errors, 0 prose leaks"
    : duplicateLoopRounds > 0
      ? `${Math.round(duplicateLoopRounds)} duplicate loop round(s)`
      : toolSchemaErrors > 0
        ? `${Math.round(toolSchemaErrors)} tool schema/unknown error(s)`
        : proseToolLeaks > 0
          ? `${Math.round(proseToolLeaks)} prose tool-call leak(s)`
          : emptyReply
            ? "Empty assistant reply"
            : "Generic refusal boilerplate detected"

  const verifyOk =
    verifyLabel === "VERIFIED" || (verifyLabel === "OFFLINE" && !hasWorkspaceMutations)
  const g4Pass = falseAnswerStops === 0 && wrongToolLocks === 0 && verifyOk
  const g4Detail = g4Pass
    ? `0 false stops, 0 wrong locks, verify=${verifyLabel}`
    : falseAnswerStops > 0
      ? `${Math.round(falseAnswerStops)} premature ANSWER stop(s)`
      : wrongToolLocks > 0
        ? `${Math.round(wrongToolLocks)} wrong Zone-2 tool lock(s)`
        : `Unverified mutation claim (verify=${verifyLabel})`

  const g5Pass = midWordSplits === 0 && !unstreamedS2Dump && !stuckRunningState
  const g5Detail = g5Pass
    ? "Contiguous stream, live S2, clean idle"
    : midWordSplits > 0
      ? `${Math.round(midWordSplits)} mid-word stream split(s)`
      : unstreamedS2Dump
        ? "Opaque unstreamed S2 dump"
        : "Stuck running UI state"

  const groundedOk = missingCitedPaths === 0 || verifierPassed
  const budgetOk = gaCostUsd <= taskBudgetUsd + 1e-9
  const g6Pass = groundedOk && budgetOk
  const g6Detail = g6Pass
    ? `Grounded paths, GA cost $${gaCostUsd.toFixed(4)} <= $${taskBudgetUsd.toFixed(2)}`
    : !groundedOk
      ? `${Math.round(missingCitedPaths)} missing cited workspace path(s)`
      : `GA cost $${gaCostUsd.toFixed(4)} exceeded budget $${taskBudgetUsd.toFixed(2)}`

  const gates: ReadonlyArray<ZeratulContractGateResultV1> = [
    { id: "G1_BOUNDED_WM", passed: g1Pass, detail: g1Detail },
    { id: "G2_FAST_S1_AND_TOOLS", passed: g2Pass, detail: g2Detail },
    { id: "G3_ZERO_SPIN_AND_GARBAGE", passed: g3Pass, detail: g3Detail },
    { id: "G4_DECISIVE_S1_CONTROL", passed: g4Pass, detail: g4Detail },
    { id: "G5_STREAM_INTEGRITY", passed: g5Pass, detail: g5Detail },
    { id: "G6_GROUNDED_AND_BUDGETED", passed: g6Pass, detail: g6Detail }
  ]

  const failedGates = gates.filter((g) => !g.passed).map((g) => g.id)
  const gatesPassed = gates.length - failedGates.length
  const passedAllGates = failedGates.length === 0

  // ---- Physics-Ceiling Scalar Objective J(trace) ∈ [0, 100] ----
  // Calibrated so the 2026-12-29 z1 voice floor (29.41s, 8 rounds, 0% KV cache, 12.5% Zone-1+2,
  // 1 blocked dup, 3,187 WM tok, $0.00) passes 6/6 hard gates at ~69.7/100 (within 67-74/100),
  // leaving ~30 points of real hillclimb headroom toward the 96-100/100 Physics Ceiling.
  const pGates = failedGates.length * 25 + warningsCount * 10

  const wallCeilingMs =
    mode === "escalated_s2"
      ? finiteNonNeg(input.rawNeonWallMs, ZERATUL_PHYSICS_CEILING_TARGETS.s2WallDefaultMs)
      : ZERATUL_PHYSICS_CEILING_TARGETS.localWallMs
  const ttftCeilingMs =
    mode === "escalated_s2"
      ? ZERATUL_PHYSICS_CEILING_TARGETS.s2TtftMs
      : ZERATUL_PHYSICS_CEILING_TARGETS.localTtftMs
  const pWall = Math.min(
    14,
    Math.max(0, (totalMs - wallCeilingMs) / 4_000) * 1.5 +
      Math.max(0, (ttftMs - ttftCeilingMs) / 1_000) * 1.5 +
      Math.max(0, (localToolP95Ms - ZERATUL_PHYSICS_CEILING_TARGETS.localToolP95Ms) / 100)
  )

  const roundCeiling =
    mode === "escalated_s2" ? 5 : ZERATUL_PHYSICS_CEILING_TARGETS.localRounds
  const pRounds = Math.min(10, Math.max(0, rounds - roundCeiling) * 1.2)

  const cacheCeiling =
    mode === "escalated_s2"
      ? ZERATUL_PHYSICS_CEILING_TARGETS.s2CacheHitPct
      : ZERATUL_PHYSICS_CEILING_TARGETS.localCacheHitPct
  const pCache =
    rounds >= 2 ? Math.min(8, Math.max(0, (cacheCeiling - cacheHitPct) / 10)) : 0

  const wmTarget =
    mode === "escalated_s2"
      ? Math.max(8_000, wmCapTokens * 0.75)
      : ZERATUL_PHYSICS_CEILING_TARGETS.localWmTargetTokens
  const pBloat = Math.min(
    10,
    Math.max(0, (wmPeakTokens - wmTarget) / 800) * 4 + midTurnCompacts * 4
  )

  const pSpin = Math.min(
    18,
    (blockedDuplicateCalls + duplicateLoopRounds) * 3 +
      toolErrors * 5 +
      trailingWastedRounds * 4
  )

  let pCost = 0
  if (mode === "local_s1") {
    pCost = Math.min(15, gaCostUsd * 10)
  } else if (typeof input.rawNeonRefUsd === "number" && input.rawNeonRefUsd > 0) {
    const ratio = gaCostUsd / input.rawNeonRefUsd
    pCost = Math.min(
      15,
      Math.max(0, (ratio - ZERATUL_PHYSICS_CEILING_TARGETS.s2CostRatioVsRawNeon) * 25)
    )
  } else if (taskBudgetUsd > 0 && gaCostUsd > taskBudgetUsd * 0.25) {
    pCost = Math.min(15, Math.max(0, (gaCostUsd / taskBudgetUsd - 0.25) * 15))
  }

  const pHesitation =
    rounds >= 2 && mode === "local_s1"
      ? Math.min(
          10,
          Math.max(0, (ZERATUL_PHYSICS_CEILING_TARGETS.localZone12Coverage - zone12Coverage) * 12)
        )
      : 0

  const totalPenalty =
    pGates + pWall + pRounds + pCache + pBloat + pSpin + pCost + pHesitation
  const ceilingScore = round1(clamp(100 - totalPenalty, 0, 100))
  const ceilingGap = round1(Math.max(0, 100 - ceilingScore))
  const autoFlaggedFucked = !passedAllGates || ceilingScore < ZERATUL_AUTO_FLAG_SCORE_THRESHOLD
  const inferredBucket = inferZeratulFailureBucket(input, failedGates, ceilingScore)

  return {
    schema: ZERATUL_TRAJECTORY_CONTRACT_SCHEMA_ID,
    mode,
    gates,
    gatesPassed,
    gatesTotal: 6,
    failedGates,
    passedAllGates,
    ceilingScore,
    ceilingGap,
    autoFlaggedFucked,
    inferredBucket,
    penalties: {
      gates: round1(pGates),
      wall: round1(pWall),
      rounds: round1(pRounds),
      cache: round1(pCache),
      bloat: round1(pBloat),
      spin: round1(pSpin),
      cost: round1(pCost),
      hesitation: round1(pHesitation)
    }
  }
}

export function evaluateZeratulTrajectoryContractEffect(
  input: ZeratulTrajectoryContractInputV1
): Effect.Effect<ZeratulTrajectoryContractReportV1> {
  return Effect.sync(() => evaluateZeratulTrajectoryContract(input))
}
