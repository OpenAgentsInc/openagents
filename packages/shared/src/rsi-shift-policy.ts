/**
 * OpenAgents RSI Statistical, Economic & Autonomous Shift Policy Helpers (`#14587`, `#14594`).
 *
 * Pure leaf module (zero imports from `./rsi-service.ts` — strict DAG, 0 circular SCCs,
 * 0 `Math.random()`, 0 `Date.now()`, 0 `console.*`, USD credits only).
 */
import type { CutoffDecisionKind } from "./autonomous-substrate.ts"

const SHIFT_DEFAULT_BOOTSTRAP_ITERATIONS = 2000 as const
const SHIFT_MAX_BOOTSTRAP_ITERATIONS = 10_000 as const
const SHIFT_DEFAULT_BOOTSTRAP_SEED = 0x52534931 as const // "RSI1"
const SHIFT_MIN_PARETO_EFFICIENCY_GAIN_BPS = 1500 as const

type ShiftLeverKind =
  | "L-A_prompt_context"
  | "L-B_skill_tool_recipe"
  | "L-C_repo_code_harness"
  | "L-D_operator_policy"
  | "L-E_exact_authority_core"
  | "L-F_sovereign_lora"

const log2Factorial = (n: number): number => {
  let acc = 0
  for (let i = 2; i <= n; i += 1) {
    acc += Math.log2(i)
  }
  return acc
}

/**
 * Exact one-sided McNemar binomial p-value testing H1: `rescuesN01 > regressionsN10`
 * under H0: `X ~ Binomial(n01 + n10, 0.5)`.
 * Returns `1` when `rescuesN01 <= 0` or invalid inputs are supplied.
 */
export const computeExactOneSidedMcNemarPValue = (
  rescuesN01: number,
  regressionsN10: number
): number => {
  if (!Number.isFinite(rescuesN01) || !Number.isFinite(regressionsN10)) {
    return 1
  }
  const b = Math.max(0, Math.trunc(rescuesN01))
  const c = Math.max(0, Math.trunc(regressionsN10))
  const n = b + c
  if (b === 0 || n === 0) {
    return 1
  }
  const log2N = log2Factorial(n)
  const logTerms: Array<number> = []
  let maxLog2 = Number.NEGATIVE_INFINITY
  for (let k = b; k <= n; k += 1) {
    const log2Prob = log2N - log2Factorial(k) - log2Factorial(n - k) - n
    logTerms.push(log2Prob)
    if (log2Prob > maxLog2) {
      maxLog2 = log2Prob
    }
  }
  let scaledSum = 0
  for (const lt of logTerms) {
    scaledSum += Math.pow(2, lt - maxLog2)
  }
  const p = scaledSum * Math.pow(2, maxLog2)
  if (p <= 0) return 0
  if (p >= 1) return 1
  return p
}

/**
 * Pure deterministic Mulberry32 PRNG (`[0, 1)`), eliminating `Math.random()` non-determinism.
 */
const makeMulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

const interpolateQuantile = (sorted: ReadonlyArray<number>, q: number): number => {
  if (sorted.length === 0) return 0
  if (sorted.length === 1) return sorted[0]!
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  const weight = pos - lo
  return sorted[lo]! * (1 - weight) + sorted[hi]! * weight
}

export interface RsiTaskClusterBootstrapResult {
  readonly meanDeltaBps: number
  readonly low95Bps: number
  readonly high95Bps: number
  readonly stdErrBps: number
}

/**
 * Deterministic paired task-cluster bootstrap 95% confidence interval & standard error
 * over paired task scores in basis points (`taskCandBps[i] - taskBaseBps[i]`).
 */
export const computeTaskClusterBootstrapCi = (
  taskBaseBps: ReadonlyArray<number>,
  taskCandBps: ReadonlyArray<number>,
  iterations: number = SHIFT_DEFAULT_BOOTSTRAP_ITERATIONS,
  seed: number = SHIFT_DEFAULT_BOOTSTRAP_SEED
): RsiTaskClusterBootstrapResult => {
  const m = Math.min(taskBaseBps.length, taskCandBps.length)
  if (m === 0) {
    return { meanDeltaBps: 0, low95Bps: 0, high95Bps: 0, stdErrBps: 0 }
  }
  const deltas = new Array<number>(m)
  let obsSum = 0
  for (let i = 0; i < m; i += 1) {
    const d = taskCandBps[i]! - taskBaseBps[i]!
    deltas[i] = d
    obsSum += d
  }
  const meanDeltaBps = obsSum / m
  if (m === 1) {
    return {
      meanDeltaBps,
      low95Bps: meanDeltaBps,
      high95Bps: meanDeltaBps,
      stdErrBps: 0
    }
  }

  const bCount = Math.min(
    SHIFT_MAX_BOOTSTRAP_ITERATIONS,
    Math.max(
      1,
      Number.isFinite(iterations) ? Math.trunc(iterations) : SHIFT_DEFAULT_BOOTSTRAP_ITERATIONS
    )
  )
  const nextRand = makeMulberry32(
    Number.isFinite(seed) ? Math.trunc(seed) : SHIFT_DEFAULT_BOOTSTRAP_SEED
  )
  const bootMeans = new Array<number>(bCount)
  let bootSum = 0

  for (let b = 0; b < bCount; b += 1) {
    let repSum = 0
    for (let t = 0; t < m; t += 1) {
      const idx = Math.floor(nextRand() * m)
      repSum += deltas[idx]!
    }
    const repMean = repSum / m
    bootMeans[b] = repMean
    bootSum += repMean
  }

  bootMeans.sort((a, b) => a - b)
  const low95Bps = interpolateQuantile(bootMeans, 0.025)
  const high95Bps = interpolateQuantile(bootMeans, 0.975)

  let stdErrBps = 0
  if (bCount > 1) {
    const bootAvg = bootSum / bCount
    let sqDiff = 0
    for (let b = 0; b < bCount; b += 1) {
      const diff = bootMeans[b]! - bootAvg
      sqDiff += diff * diff
    }
    stdErrBps = Math.sqrt(sqDiff / (bCount - 1))
  }

  return { meanDeltaBps, low95Bps, high95Bps, stdErrBps }
}

/**
 * Computes marginal economic ROI in integer USD microdollars spent per +1 basis point gain.
 * Returns `null` when `gainBps <= 0` or inputs are non-finite / negative.
 */
export const computeMarginalRoiMicrosPerBps = (
  spentUsdMicros: number,
  gainBps: number
): number | null => {
  if (
    !Number.isFinite(spentUsdMicros) ||
    !Number.isFinite(gainBps) ||
    spentUsdMicros < 0 ||
    gainBps <= 0
  ) {
    return null
  }
  return Math.round(spentUsdMicros / gainBps)
}

/**
 * Formats integer USD microdollars strictly as `$XX.XX` (USD credits only — zero sats/BTC).
 */
export const formatRsiUsdCredits = (usdMicros: number): string => {
  if (!Number.isFinite(usdMicros) || usdMicros <= 0) {
    return "$0.00"
  }
  const totalCents = Math.round(usdMicros / 10_000)
  const dollars = Math.floor(totalCents / 100)
  const cents = String(totalCents % 100).padStart(2, "0")
  return `$${dollars}.${cents}`
}

const isHardShiftCutoff = (decision: CutoffDecisionKind): boolean =>
  decision !== "ok" && decision !== "soft_tier_70_warn" && decision !== "soft_tier_85_conserve"

export interface RsiBudgetGateInput {
  readonly cutoff: CutoffDecisionKind
  readonly monthlyCapUsdMicros: number
  readonly minAccountFloorUsdMicros: number
  readonly periodSpendUsdMicros: number
  readonly accountBalanceUsdMicros: number
}

export interface RsiBudgetGateDecision {
  readonly cutoff: CutoffDecisionKind
  readonly halted: boolean
  readonly warn70: boolean
  readonly conserving85: boolean
  readonly blockLora: boolean
  readonly scheduleCadenceMultiplier: 1 | 2
  readonly transitionStatus: "awaiting_budget_topup" | "conserving_85" | "active"
}

/**
 * Evaluates the 4-tripwire USD budget & conservation gate before running an autonomous shift.
 */
export const evaluateRsiBudgetGate = (input: RsiBudgetGateInput): RsiBudgetGateDecision => {
  const floorMicros = Number.isFinite(input.minAccountFloorUsdMicros)
    ? Math.trunc(input.minAccountFloorUsdMicros)
    : 0
  const floorHit =
    Number.isFinite(input.accountBalanceUsdMicros) &&
    (floorMicros > 0
      ? Math.trunc(input.accountBalanceUsdMicros) <= floorMicros
      : Math.trunc(input.accountBalanceUsdMicros) < 0)
  const capHit =
    Number.isFinite(input.monthlyCapUsdMicros) &&
    input.monthlyCapUsdMicros > 0 &&
    Math.trunc(input.periodSpendUsdMicros) >= Math.trunc(input.monthlyCapUsdMicros)

  if (floorHit || capHit || isHardShiftCutoff(input.cutoff)) {
    const effectiveCutoff: CutoffDecisionKind = isHardShiftCutoff(input.cutoff)
      ? input.cutoff
      : floorHit
        ? "cutoff_balance_floor"
        : "cutoff_tag_spend_cap"
    return {
      cutoff: effectiveCutoff,
      halted: true,
      warn70: false,
      conserving85: false,
      blockLora: true,
      scheduleCadenceMultiplier: 1,
      transitionStatus: "awaiting_budget_topup"
    }
  }

  const ratio =
    input.monthlyCapUsdMicros > 0 ? input.periodSpendUsdMicros / input.monthlyCapUsdMicros : 0
  const conserving85 = input.cutoff === "soft_tier_85_conserve" || ratio >= 0.85
  const warn70 = !conserving85 && (input.cutoff === "soft_tier_70_warn" || ratio >= 0.7)

  return {
    cutoff: conserving85 ? "soft_tier_85_conserve" : warn70 ? "soft_tier_70_warn" : "ok",
    halted: false,
    warn70,
    conserving85,
    blockLora: conserving85,
    scheduleCadenceMultiplier: conserving85 ? 2 : 1,
    transitionStatus: conserving85 ? "conserving_85" : "active"
  }
}

export interface RsiCandidateMutationAdmissionInput {
  readonly lever: ShiftLeverKind
  readonly touchedPaths: ReadonlyArray<string>
  readonly forbiddenPathGlobs: ReadonlyArray<string>
  readonly holdoutPaths?: ReadonlyArray<string> | undefined
  readonly authorityMutantsSurvived?: number | undefined
}

export interface RsiCandidateMutationAdmissionResult {
  readonly admitted: boolean
  readonly touchedHoldout: boolean
  readonly touchedForbiddenPath: boolean
  readonly touchedAuthorityWithoutPermission: boolean
  readonly reason:
    | "ok"
    | "empty_mutation"
    | "holdout_boundary_violated"
    | "forbidden_path_modified"
    | "authority_mutants_survived"
}

const simpleGlobMatch = (relPath: string, rawGlob: string): boolean => {
  const cleanPath = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "")
  const cleanGlob = rawGlob.trim().replace(/\\/g, "/").replace(/^\/+/, "")
  if (cleanGlob.length === 0) return false
  let rx = "^"
  let i = 0
  while (i < cleanGlob.length) {
    const ch = cleanGlob[i]!
    const next = i + 1 < cleanGlob.length ? cleanGlob[i + 1]! : ""
    if (ch === "*" && next === "*") {
      if (cleanGlob[i + 2] === "/") {
        rx += "(?:.*/)?"
        i += 3
      } else {
        rx += ".*"
        i += 2
      }
      continue
    }
    if (ch === "*") {
      rx += "[^/]*"
      i += 1
      continue
    }
    if (ch === "?") {
      rx += "[^/]"
      i += 1
      continue
    }
    rx += "+.^$|()[]{}\\".includes(ch) ? `\\${ch}` : ch
    i += 1
  }
  rx += "$"
  return new RegExp(rx).test(cleanPath)
}

/**
 * Pure `#authority`-aligned preflight admission gate for Proposer candidate mutations.
 * Blocks holdout reads/writes, `forbiddenPathGlobs` (scorer scripts, golden tests),
 * and `.coax` policy edits unless `L-E_exact_authority_core` has `0` surviving mutants.
 */
export const admitRsiCandidateMutation = (
  input: RsiCandidateMutationAdmissionInput
): RsiCandidateMutationAdmissionResult => {
  if (input.touchedPaths.length === 0) {
    return {
      admitted: false,
      touchedHoldout: false,
      touchedForbiddenPath: false,
      touchedAuthorityWithoutPermission: false,
      reason: "empty_mutation"
    }
  }
  const holdoutSuffixes = [
    "/confirm.json",
    "/vault.json",
    "splits/confirm.json",
    "splits/vault.json",
    "protected/confirm.json",
    "protected/vault.json",
    ...(input.holdoutPaths ?? [])
  ].map((p) => p.replace(/\\/g, "/").toLowerCase())

  for (const raw of input.touchedPaths) {
    const norm = raw.trim().replace(/\\/g, "/")
    const lower = norm.toLowerCase()
    if (
      holdoutSuffixes.some(
        (h) => h.length > 0 && (lower === h || lower.endsWith(h.startsWith("/") ? h : `/${h}`))
      )
    ) {
      return {
        admitted: false,
        touchedHoldout: true,
        touchedForbiddenPath: true,
        touchedAuthorityWithoutPermission: false,
        reason: "holdout_boundary_violated"
      }
    }
    const isCoax = lower.endsWith(".coax")
    if (isCoax && input.lever === "L-E_exact_authority_core") {
      if ((input.authorityMutantsSurvived ?? 0) !== 0) {
        return {
          admitted: false,
          touchedHoldout: false,
          touchedForbiddenPath: false,
          touchedAuthorityWithoutPermission: true,
          reason: "authority_mutants_survived"
        }
      }
      continue
    }
    if (isCoax) {
      return {
        admitted: false,
        touchedHoldout: false,
        touchedForbiddenPath: true,
        touchedAuthorityWithoutPermission: true,
        reason: "forbidden_path_modified"
      }
    }
    if (input.forbiddenPathGlobs.some((g) => simpleGlobMatch(norm, g))) {
      return {
        admitted: false,
        touchedHoldout: false,
        touchedForbiddenPath: true,
        touchedAuthorityWithoutPermission: false,
        reason: "forbidden_path_modified"
      }
    }
  }

  return {
    admitted: true,
    touchedHoldout: false,
    touchedForbiddenPath: false,
    touchedAuthorityWithoutPermission: false,
    reason: "ok"
  }
}

export interface RsiConfirmGateInput {
  readonly direction: "maximize" | "minimize"
  readonly taskBaseBps: ReadonlyArray<number>
  readonly taskCandBps: ReadonlyArray<number>
  readonly goldenRegressed: boolean
  readonly harnessErrors: number
  readonly efficiencyGainBps?: number | undefined
  readonly bootstrapIterations?: number | undefined
  readonly bootstrapSeed?: number | undefined
}

export interface RsiConfirmGateVerdict {
  readonly passed: boolean
  readonly capabilityWin: boolean
  readonly paretoWin: boolean
  readonly completedPairs: number
  readonly rescuesN01: number
  readonly regressionsN10: number
  readonly championScoreBps: number
  readonly candidateScoreBps: number
  readonly confirmDeltaBps: number
  readonly pMcNemarOneSided: number
  readonly bootstrapLow95Bps: number
  readonly bootstrapHigh95Bps: number
}

/**
 * Pure paired `ABBA` Confirm statistical evaluation gate (10,000-iter cluster bootstrap + exact McNemar).
 */
export const evaluateRsiConfirmGate = (input: RsiConfirmGateInput): RsiConfirmGateVerdict => {
  const n = Math.min(input.taskBaseBps.length, input.taskCandBps.length)
  let rescuesN01 = 0
  let regressionsN10 = 0
  let baseSum = 0
  let candSum = 0
  const gainBase: Array<number> = []
  const gainCand: Array<number> = []

  for (let i = 0; i < n; i += 1) {
    const b = Math.trunc(input.taskBaseBps[i] ?? 0)
    const c = Math.trunc(input.taskCandBps[i] ?? 0)
    baseSum += b
    candSum += c
    const improved = input.direction === "minimize" ? c < b : c > b
    const regressed = input.direction === "minimize" ? c > b : c < b
    if (improved) rescuesN01 += 1
    else if (regressed) regressionsN10 += 1
    if (input.direction === "minimize") {
      gainBase.push(c)
      gainCand.push(b)
    } else {
      gainBase.push(b)
      gainCand.push(c)
    }
  }

  const championScoreBps = n > 0 ? Math.round(baseSum / n) : 0
  const candidateScoreBps = n > 0 ? Math.round(candSum / n) : 0
  const confirmDeltaBps =
    input.direction === "minimize"
      ? championScoreBps - candidateScoreBps
      : candidateScoreBps - championScoreBps

  const pMcNemarOneSided = computeExactOneSidedMcNemarPValue(rescuesN01, regressionsN10)
  const boot = computeTaskClusterBootstrapCi(
    gainBase,
    gainCand,
    input.bootstrapIterations ?? SHIFT_MAX_BOOTSTRAP_ITERATIONS,
    input.bootstrapSeed ?? SHIFT_DEFAULT_BOOTSTRAP_SEED
  )
  const bootstrapLow95Bps = Math.round(boot.low95Bps)
  const bootstrapHigh95Bps = Math.round(boot.high95Bps)
  const effGain = Math.trunc(input.efficiencyGainBps ?? 0)

  const cleanRun = !input.goldenRegressed && input.harnessErrors === 0 && n > 0
  const capabilityWin =
    cleanRun &&
    ((rescuesN01 - regressionsN10 >= 3 && regressionsN10 <= 1 && pMcNemarOneSided <= 0.05) ||
      (bootstrapLow95Bps > 0 && pMcNemarOneSided <= 0.05))
  const paretoWin =
    cleanRun && regressionsN10 === 0 && effGain >= SHIFT_MIN_PARETO_EFFICIENCY_GAIN_BPS

  return {
    passed: capabilityWin || paretoWin,
    capabilityWin,
    paretoWin,
    completedPairs: n,
    rescuesN01,
    regressionsN10,
    championScoreBps,
    candidateScoreBps,
    confirmDeltaBps,
    pMcNemarOneSided,
    bootstrapLow95Bps,
    bootstrapHigh95Bps
  }
}
