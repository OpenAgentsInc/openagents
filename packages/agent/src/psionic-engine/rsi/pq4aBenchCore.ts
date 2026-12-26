/**
 * SYB-02 (`#14880`) + SYB-01 (`psionic#1282`) — Noise-Controlled PQ4A Benchmark & Roofline Gate.
 *
 * Pure statistical, token-accounting, degenerate-loop (`LOOP`), environment (`ON_BATTERY`,
 * `ENV_DRIFT`, `THERMAL_THROTTLE`), SplitMix64 cold-prefill, and interleaved `ctl -> cand -> ctl`
 * promotion helpers mirroring `#authority` `psionic/lib/bench.coax` (`bn_promote_interleaved`)
 * and `psionic/lib/roofline-ceiling.coax`.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export const DEFAULT_PQ4A_BENCH_REPS = 6 as const
export const DEFAULT_MAX_SECONDARY_REGRESS_PERMILLE = 30 as const // 3.0%
export const DEFAULT_PQ4A_BENCH_LOCK_PATH = "/tmp/psionic-pq4a-bench.lock" as const
export const PSIONIC_METAL_HEAVY_LOCK_PATH = "/tmp/psionic-metal-heavy.lock" as const

export type BenchSanityFlag =
  | "LOOP"
  | "UNBALANCED_THINK"
  | "NON_EOS_STOP"
  | "UNAUTHENTICATED_THINK_CLOSE"
  | "NGRAM_OVERLAP_LEAK"
  | "EMPTY_SHELF_DROP"
  | "ON_BATTERY"
  | "ENV_DRIFT"
  | "THERMAL_THROTTLE"
  | "COLD_JIT"
  | "METAL_HEAVY_CONTENTION"
  | "FOOTPRINT_EXCEEDED"

// ---------------------------------------------------------------------------
// 1. Authoritative Token & Wall-Clock Accounting
// ---------------------------------------------------------------------------

export interface SingleStreamTimingInput {
  readonly outputTokens: number
  readonly tFirstTokenMs: number
  readonly tLastTokenMs: number
}

/**
 * Authoritative single-stream decode throughput (`tok/s`) from server `usage` stats:
 * `(usage.outputTokens - 1) / ((tLastTokenMs - tFirstTokenMs) / 1000)`.
 *
 * Never averages per-chunk SSE instantaneous rates, which misweight multi-token
 * speculative bursts (`DFlash2 B=8` / `MTP`).
 */
export function computeSingleStreamDecodeTokPerSec(input: SingleStreamTimingInput): number {
  const { outputTokens, tFirstTokenMs, tLastTokenMs } = input
  if (
    !Number.isFinite(outputTokens) ||
    !Number.isFinite(tFirstTokenMs) ||
    !Number.isFinite(tLastTokenMs)
  ) {
    return 0
  }
  const wholeTokens = Math.trunc(outputTokens)
  const deltaMs = tLastTokenMs - tFirstTokenMs
  if (wholeTokens < 2 || deltaMs <= 0) {
    return 0
  }
  return (wholeTokens - 1) / (deltaMs / 1000)
}

export interface ConcurrentStreamTiming {
  readonly outputTokens: number
  readonly tStartMs: number
  readonly tEndMs: number
}

/**
 * Authoritative concurrent (`cN`) aggregate throughput (`tok/s`):
 * `sum(outputTokens) / ((max(tEndMs) - min(tStartMs)) / 1000)`.
 */
export function computeConcurrentAggregateTokPerSec(
  streams: ReadonlyArray<ConcurrentStreamTiming>
): number {
  if (streams.length === 0) return 0
  let sumTokens = 0
  let minStart = Number.POSITIVE_INFINITY
  let maxEnd = Number.NEGATIVE_INFINITY
  for (const s of streams) {
    if (
      !Number.isFinite(s.outputTokens) ||
      !Number.isFinite(s.tStartMs) ||
      !Number.isFinite(s.tEndMs)
    ) {
      return 0
    }
    if (s.outputTokens < 0 || s.tEndMs < s.tStartMs) {
      return 0
    }
    sumTokens += Math.trunc(s.outputTokens)
    if (s.tStartMs < minStart) minStart = s.tStartMs
    if (s.tEndMs > maxEnd) maxEnd = s.tEndMs
  }
  const wallMs = maxEnd - minStart
  if (sumTokens <= 0 || !Number.isFinite(wallMs) || wallMs <= 0) {
    return 0
  }
  return sumTokens / (wallMs / 1000)
}

/**
 * Exact `P50` median over finite numeric observations (`0` if empty).
 */
export function computeMedian(values: ReadonlyArray<number>): number {
  const finite = values
    .filter((v) => Number.isFinite(v))
    .slice()
    .sort((a, b) => a - b)
  if (finite.length === 0) return 0
  const mid = Math.floor(finite.length / 2)
  if (finite.length % 2 === 1) {
    return finite[mid]!
  }
  return (finite[mid - 1]! + finite[mid]!) / 2
}

export function roundTo(value: number, decimals: number = 2): number {
  if (!Number.isFinite(value)) return 0
  const scale = 10 ** decimals
  return Math.round(value * scale) / scale
}

// ---------------------------------------------------------------------------
// 2. Degenerate Output (`LOOP` & Unbalanced `<think>`) Detector
// ---------------------------------------------------------------------------

export interface DegenerateLoopCheckResult {
  readonly loop: boolean
  readonly eightGramLoop: boolean
  readonly unbalancedThink: boolean
  readonly wordCount: number
  readonly total8Grams: number
  readonly repeated8Grams: number
  readonly repeatRatio: number
  readonly flags: ReadonlyArray<BenchSanityFlag>
}

function countLiteralOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0 || haystack.length < needle.length) return 0
  let count = 0
  let idx = 0
  while (true) {
    const found = haystack.indexOf(needle, idx)
    if (found < 0) break
    count += 1
    idx = found + needle.length
  }
  return count
}

function measureEightGramRepetition(text: string): {
  readonly wordCount: number
  readonly total8Grams: number
  readonly repeated8Grams: number
  readonly repeatRatio: number
  readonly exceeded: boolean
} {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0)
  const wordCount = words.length
  if (wordCount <= 50) {
    return {
      wordCount,
      total8Grams: Math.max(0, wordCount - 7),
      repeated8Grams: 0,
      repeatRatio: 0,
      exceeded: false
    }
  }
  const total8Grams = wordCount - 7
  const seen = new Set<string>()
  for (let i = 0; i < total8Grams; i += 1) {
    const shingle = `${words[i]}\u0001${words[i + 1]}\u0001${words[i + 2]}\u0001${words[i + 3]}\u0001${words[i + 4]}\u0001${words[i + 5]}\u0001${words[i + 6]}\u0001${words[i + 7]}`
    seen.add(shingle)
  }
  const repeated8Grams = total8Grams - seen.size
  const repeatRatio = total8Grams > 0 ? repeated8Grams / total8Grams : 0
  return {
    wordCount,
    total8Grams,
    repeated8Grams,
    repeatRatio,
    exceeded: repeatRatio > 0.5
  }
}

/**
 * Flags `LOOP` whenever `> 50%` of word 8-grams (over `> 50` words) repeat
 * or `<think>` / `</think>` tags are unbalanced.
 */
export function detectDegenerateOutputLoop(
  text: string,
  reasoning: string = ""
): DegenerateLoopCheckResult {
  const combinedRaw = reasoning.length > 0 ? `${text}\n${reasoning}` : text
  const openThink = countLiteralOccurrences(text, "<think>")
  const closeThink = countLiteralOccurrences(text, "</think>")
  const openReasonThink = countLiteralOccurrences(reasoning, "<think>")
  const closeReasonThink = countLiteralOccurrences(reasoning, "</think>")
  const unbalancedThink = openThink !== closeThink || openReasonThink !== closeReasonThink

  const visibleStats = measureEightGramRepetition(text)
  const reasoningStats =
    reasoning.trim().length > 0 ? measureEightGramRepetition(reasoning) : undefined
  const chosen =
    reasoningStats && reasoningStats.repeatRatio > visibleStats.repeatRatio
      ? reasoningStats
      : visibleStats
  void combinedRaw

  const eightGramLoop =
    visibleStats.exceeded || (reasoningStats !== undefined && reasoningStats.exceeded)
  const loop = eightGramLoop || unbalancedThink
  const flags: Array<BenchSanityFlag> = []
  if (loop) flags.push("LOOP")
  if (unbalancedThink) flags.push("UNBALANCED_THINK")

  return {
    loop,
    eightGramLoop,
    unbalancedThink,
    wordCount: chosen.wordCount,
    total8Grams: chosen.total8Grams,
    repeated8Grams: chosen.repeated8Grams,
    repeatRatio: roundTo(chosen.repeatRatio, 4),
    flags
  }
}

// ---------------------------------------------------------------------------
// 3. Interleaved `ctl -> cand -> ctl` Promotion Gate (`bn_promote_interleaved` mirror)
// ---------------------------------------------------------------------------

export type InterleavedPromotionVerdict =
  | "promote"
  | "below_controls"
  | "secondary_regression"
  | "insufficient_reps"
  | "req_failed"
  | "voided_env"
  | "bad_input"

export interface SecondaryMetricWave {
  readonly name: string
  readonly ctlPreMedian: number
  readonly candMedian: number
  readonly ctlPostMedian: number
  readonly higherIsBetter: boolean
}

export interface InterleavedWaveSummary {
  readonly repCount: number
  readonly failedCount: number
  readonly primaryMedian: number
  readonly aggregateTotalTokPerSec?: number | undefined
  readonly ttftMedianMs?: number | undefined
  readonly e2eMedianMs?: number | undefined
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly admittedCapBytes?: number | undefined
  readonly envFlags?: ReadonlyArray<BenchSanityFlag> | undefined
  readonly voided?: boolean | undefined
}

export interface InterleavedPromotionInput {
  readonly ctlPre: InterleavedWaveSummary
  readonly cand: InterleavedWaveSummary
  readonly ctlPost: InterleavedWaveSummary
  readonly secondaryMetrics?: ReadonlyArray<SecondaryMetricWave> | undefined
  readonly minReps?: number | undefined
  readonly maxRegressPermille?: number | undefined
}

export interface InterleavedPromotionDecision {
  readonly verdict: InterleavedPromotionVerdict
  readonly promoted: boolean
  readonly ctlPreMedian: number
  readonly candMedian: number
  readonly ctlPostMedian: number
  readonly ctlMaxMedian: number
  readonly primaryGainVsMaxCtlPct: number
  readonly regressedMetric?: string | undefined
  readonly reason: string
}

const VOIDING_ENV_FLAGS: ReadonlySet<BenchSanityFlag> = new Set([
  "ON_BATTERY",
  "ENV_DRIFT",
  "THERMAL_THROTTLE",
  "LOOP",
  "UNBALANCED_THINK",
  "NON_EOS_STOP",
  "UNAUTHENTICATED_THINK_CLOSE",
  "NGRAM_OVERLAP_LEAK",
  "EMPTY_SHELF_DROP",
  "FOOTPRINT_EXCEEDED"
])

function waveExceedsAdmittedCap(wave: InterleavedWaveSummary): boolean {
  if (
    wave.admittedCapBytes === undefined ||
    !Number.isFinite(wave.admittedCapBytes) ||
    wave.admittedCapBytes <= 0
  ) {
    return false
  }
  const peak =
    wave.peakFootprintBytes ??
    (wave.gpuResidentBytes !== undefined || wave.hostAnonBytes !== undefined
      ? (wave.gpuResidentBytes ?? 0) + (wave.hostAnonBytes ?? 0)
      : undefined)
  return typeof peak === "number" && Number.isFinite(peak) && peak > wave.admittedCapBytes
}

function waveIsVoided(wave: InterleavedWaveSummary): boolean {
  if (wave.voided === true) return true
  if (waveExceedsAdmittedCap(wave)) return true
  if (!wave.envFlags) return false
  return wave.envFlags.some((f) => VOIDING_ENV_FLAGS.has(f))
}

/**
 * TypeScript mirror of `#authority` `psionic/lib/bench.coax` `bn_promote_interleaved`:
 * - Requires `>= minReps` (default `6`) clean reps in every wave (`0` failed/refused).
 * - Rejects voided `ON_BATTERY` / `ENV_DRIFT` / `THERMAL_THROTTLE` / `LOOP` waves.
 * - Promotes ONLY if `candMedian > max(ctlPreMedian, ctlPostMedian)` strictly
 *   (rejecting monotonic thermal/clock drift like `50 -> 52 -> 54`).
 * - Rejects if any secondary metric regresses `> maxRegressPermille / 1000` (default `3.0%`).
 */
export function evaluateInterleavedPromotion(
  input: InterleavedPromotionInput
): InterleavedPromotionDecision {
  const minReps = input.minReps ?? DEFAULT_PQ4A_BENCH_REPS
  const maxRegressPermille = input.maxRegressPermille ?? DEFAULT_MAX_SECONDARY_REGRESS_PERMILLE
  const { ctlPre, cand, ctlPost } = input

  const ctlPreMedian = ctlPre.primaryMedian
  const candMedian = cand.primaryMedian
  const ctlPostMedian = ctlPost.primaryMedian
  const ctlMaxMedian = Math.max(ctlPreMedian, ctlPostMedian)
  const primaryGainVsMaxCtlPct =
    ctlMaxMedian > 0 ? roundTo(((candMedian - ctlMaxMedian) / ctlMaxMedian) * 100, 2) : 0

  if (waveIsVoided(ctlPre) || waveIsVoided(cand) || waveIsVoided(ctlPost)) {
    return {
      verdict: "voided_env",
      promoted: false,
      ctlPreMedian,
      candMedian,
      ctlPostMedian,
      ctlMaxMedian,
      primaryGainVsMaxCtlPct,
      reason:
        "One or more waves were voided by ON_BATTERY, ENV_DRIFT, THERMAL_THROTTLE, FOOTPRINT_EXCEEDED, or LOOP."
    }
  }

  if (
    !Number.isFinite(maxRegressPermille) ||
    maxRegressPermille < 0 ||
    maxRegressPermille >= 1000 ||
    !Number.isFinite(ctlPreMedian) ||
    !Number.isFinite(candMedian) ||
    !Number.isFinite(ctlPostMedian) ||
    ctlPreMedian <= 0 ||
    candMedian <= 0 ||
    ctlPostMedian <= 0
  ) {
    return {
      verdict: "bad_input",
      promoted: false,
      ctlPreMedian,
      candMedian,
      ctlPostMedian,
      ctlMaxMedian,
      primaryGainVsMaxCtlPct,
      reason: "Invalid primary medians or regression threshold."
    }
  }

  if (ctlPre.failedCount > 0 || cand.failedCount > 0 || ctlPost.failedCount > 0) {
    return {
      verdict: "req_failed",
      promoted: false,
      ctlPreMedian,
      candMedian,
      ctlPostMedian,
      ctlMaxMedian,
      primaryGainVsMaxCtlPct,
      reason: "At least one wave had failed or degenerate (LOOP) benchmark cases."
    }
  }

  if (ctlPre.repCount < minReps || cand.repCount < minReps || ctlPost.repCount < minReps) {
    return {
      verdict: "insufficient_reps",
      promoted: false,
      ctlPreMedian,
      candMedian,
      ctlPostMedian,
      ctlMaxMedian,
      primaryGainVsMaxCtlPct,
      reason: `Interleaved promotion requires >= ${minReps} repetitions per wave.`
    }
  }

  if (candMedian <= ctlPreMedian || candMedian <= ctlPostMedian) {
    return {
      verdict: "below_controls",
      promoted: false,
      ctlPreMedian,
      candMedian,
      ctlPostMedian,
      ctlMaxMedian,
      primaryGainVsMaxCtlPct,
      reason: `Candidate median (${candMedian}) did not strictly beat both pre-control (${ctlPreMedian}) and post-control (${ctlPostMedian}).`
    }
  }

  // Built-in secondary metrics matching `bn_promote_interleaved` plus custom secondaries:
  const allSecondaries: Array<SecondaryMetricWave> = []
  if (
    ctlPre.aggregateTotalTokPerSec !== undefined &&
    cand.aggregateTotalTokPerSec !== undefined &&
    ctlPost.aggregateTotalTokPerSec !== undefined
  ) {
    allSecondaries.push({
      name: "aggregate_effective_tok_s",
      ctlPreMedian: ctlPre.aggregateTotalTokPerSec,
      candMedian: cand.aggregateTotalTokPerSec,
      ctlPostMedian: ctlPost.aggregateTotalTokPerSec,
      higherIsBetter: true
    })
  }
  if (
    ctlPre.ttftMedianMs !== undefined &&
    cand.ttftMedianMs !== undefined &&
    ctlPost.ttftMedianMs !== undefined
  ) {
    allSecondaries.push({
      name: "ttft_p50_ms",
      ctlPreMedian: ctlPre.ttftMedianMs,
      candMedian: cand.ttftMedianMs,
      ctlPostMedian: ctlPost.ttftMedianMs,
      higherIsBetter: false
    })
  }
  if (
    ctlPre.e2eMedianMs !== undefined &&
    cand.e2eMedianMs !== undefined &&
    ctlPost.e2eMedianMs !== undefined
  ) {
    allSecondaries.push({
      name: "e2e_p50_ms",
      ctlPreMedian: ctlPre.e2eMedianMs,
      candMedian: cand.e2eMedianMs,
      ctlPostMedian: ctlPost.e2eMedianMs,
      higherIsBetter: false
    })
  }
  if (input.secondaryMetrics) {
    allSecondaries.push(...input.secondaryMetrics)
  }

  for (const sec of allSecondaries) {
    if (sec.higherIsBetter) {
      const minCtl = Math.min(sec.ctlPreMedian, sec.ctlPostMedian)
      if (minCtl > 0 && sec.candMedian * 1000 < minCtl * (1000 - maxRegressPermille)) {
        return {
          verdict: "secondary_regression",
          promoted: false,
          ctlPreMedian,
          candMedian,
          ctlPostMedian,
          ctlMaxMedian,
          primaryGainVsMaxCtlPct,
          regressedMetric: sec.name,
          reason: `Secondary metric "${sec.name}" regressed > ${(maxRegressPermille / 10).toFixed(1)}% (${sec.candMedian} vs control floor ${minCtl}).`
        }
      }
    } else {
      const maxCtl = Math.max(sec.ctlPreMedian, sec.ctlPostMedian)
      if (maxCtl > 0 && sec.candMedian * 1000 > maxCtl * (1000 + maxRegressPermille)) {
        return {
          verdict: "secondary_regression",
          promoted: false,
          ctlPreMedian,
          candMedian,
          ctlPostMedian,
          ctlMaxMedian,
          primaryGainVsMaxCtlPct,
          regressedMetric: sec.name,
          reason: `Secondary metric "${sec.name}" regressed > ${(maxRegressPermille / 10).toFixed(1)}% (${sec.candMedian} vs control ceiling ${maxCtl}).`
        }
      }
    }
  }

  return {
    verdict: "promote",
    promoted: true,
    ctlPreMedian,
    candMedian,
    ctlPostMedian,
    ctlMaxMedian,
    primaryGainVsMaxCtlPct,
    reason: `Candidate median (${candMedian}) beat max control (${ctlMaxMedian}) by +${primaryGainVsMaxCtlPct}% with zero secondary regressions > ${(maxRegressPermille / 10).toFixed(1)}%.`
  }
}

// ---------------------------------------------------------------------------
// 4. Non-Invasive Power & Thermal Environment Observer (`ON_BATTERY`, `ENV_DRIFT`)
// ---------------------------------------------------------------------------

export interface BenchEnvSnapshot {
  readonly platform: string
  readonly powerSource: "ac" | "battery" | "unknown"
  readonly onBattery: boolean
  readonly thermalLevel: number // 0=nominal, 1=moderate, 2=heavy/throttled, 3+=critical
  readonly rawPowerDetail?: string | undefined
  readonly observedAtMs: number
}

export interface BenchEnvGuardEvaluation {
  readonly ok: boolean
  readonly voided: boolean
  readonly flags: ReadonlyArray<BenchSanityFlag>
  readonly start: BenchEnvSnapshot
  readonly end: BenchEnvSnapshot
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly admittedCapBytes?: number | undefined
}

export function parseMacPmsetBattOutput(raw: string): {
  readonly powerSource: "ac" | "battery" | "unknown"
  readonly onBattery: boolean
} {
  const lower = raw.toLowerCase()
  if (lower.includes("'battery power'") || lower.includes("drawing from 'battery")) {
    return { powerSource: "battery", onBattery: true }
  }
  if (lower.includes("'ac power'") || lower.includes("drawing from 'ac")) {
    return { powerSource: "ac", onBattery: false }
  }
  return { powerSource: "unknown", onBattery: false }
}

export function parseLinuxPowerSupplyEntries(
  entries: ReadonlyArray<{ readonly type: string; readonly online?: string | undefined }>
): {
  readonly powerSource: "ac" | "battery" | "unknown"
  readonly onBattery: boolean
} {
  const mains = entries.filter((e) => {
    const t = e.type.trim().toLowerCase()
    return t === "mains" || t === "usb" || t === "usb_pd"
  })
  if (mains.length === 0) {
    return { powerSource: "unknown", onBattery: false }
  }
  const anyOnline = mains.some((m) => (m.online ?? "").trim() === "1")
  return anyOnline
    ? { powerSource: "ac", onBattery: false }
    : { powerSource: "battery", onBattery: true }
}

/**
 * Observe (never mutate) host AC/battery and thermal pressure state.
 */
export function observeBenchEnvSnapshot(nowMs: number = Date.now()): BenchEnvSnapshot {
  const platform = process.platform
  if (platform === "darwin") {
    let powerSource: "ac" | "battery" | "unknown" = "unknown"
    let onBattery = false
    let rawPowerDetail: string | undefined
    let thermalLevel = 0
    try {
      const out = execFileSync("/usr/bin/pmset", ["-g", "batt"], {
        encoding: "utf8",
        timeout: 2_000,
        stdio: ["ignore", "pipe", "ignore"]
      })
      rawPowerDetail = out.split(/\r?\n/)[0]?.trim()
      const parsed = parseMacPmsetBattOutput(out)
      powerSource = parsed.powerSource
      onBattery = parsed.onBattery
    } catch {
      // Desktop Macs or sandboxes without pmset remain "unknown"
    }
    try {
      const thermOut = execFileSync("/usr/sbin/sysctl", ["-n", "kern.thermalpressure"], {
        encoding: "utf8",
        timeout: 1_500,
        stdio: ["ignore", "pipe", "ignore"]
      }).trim()
      const parsedTherm = Number.parseInt(thermOut, 10)
      if (Number.isFinite(parsedTherm) && parsedTherm >= 0) {
        thermalLevel = parsedTherm
      }
    } catch {
      // Ignore unavailable sysctl keys
    }
    return {
      platform,
      powerSource,
      onBattery,
      thermalLevel,
      ...(rawPowerDetail ? { rawPowerDetail } : {}),
      observedAtMs: nowMs
    }
  }

  if (platform === "linux") {
    let powerSource: "ac" | "battery" | "unknown" = "unknown"
    let onBattery = false
    let thermalLevel = 0
    try {
      const base = "/sys/class/power_supply"
      if (fs.existsSync(base)) {
        const dirs = fs.readdirSync(base)
        const entries: Array<{ type: string; online?: string }> = []
        for (const d of dirs) {
          const typePath = path.join(base, d, "type")
          const onlinePath = path.join(base, d, "online")
          if (!fs.existsSync(typePath)) continue
          const t = fs.readFileSync(typePath, "utf8").trim()
          const online = fs.existsSync(onlinePath)
            ? fs.readFileSync(onlinePath, "utf8").trim()
            : undefined
          entries.push({ type: t, ...(online !== undefined ? { online } : {}) })
        }
        const parsed = parseLinuxPowerSupplyEntries(entries)
        powerSource = parsed.powerSource
        onBattery = parsed.onBattery
      }
    } catch {
      // Headless cloud/bench servers without ACPI power_supply stay "unknown"
    }
    try {
      const thermBase = "/sys/class/thermal"
      if (fs.existsSync(thermBase)) {
        let maxMilliC = 0
        for (const z of fs.readdirSync(thermBase)) {
          if (!z.startsWith("thermal_zone")) continue
          const tempFile = path.join(thermBase, z, "temp")
          if (!fs.existsSync(tempFile)) continue
          const val = Number.parseInt(fs.readFileSync(tempFile, "utf8").trim(), 10)
          if (Number.isFinite(val) && val > maxMilliC) maxMilliC = val
        }
        if (maxMilliC >= 95_000) thermalLevel = 3
        else if (maxMilliC >= 88_000) thermalLevel = 2
        else if (maxMilliC >= 80_000) thermalLevel = 1
      }
    } catch {
      // Ignore sysfs read errors
    }
    return {
      platform,
      powerSource,
      onBattery,
      thermalLevel,
      observedAtMs: nowMs
    }
  }

  return {
    platform,
    powerSource: "unknown",
    onBattery: false,
    thermalLevel: 0,
    observedAtMs: nowMs
  }
}

/**
 * Evaluates start/end environment snapshots and optional SYB-06 UMA residency caps,
 * flagging `ON_BATTERY`, `THERMAL_THROTTLE`, `ENV_DRIFT`, `COLD_JIT`, and `FOOTPRINT_EXCEEDED`.
 */
export function evaluateBenchEnvGuard(
  start: BenchEnvSnapshot,
  end: BenchEnvSnapshot,
  options: {
    readonly kernelCacheHit?: boolean | undefined
    readonly allowBattery?: boolean | undefined
    readonly gpuResidentBytes?: number | undefined
    readonly hostAnonBytes?: number | undefined
    readonly peakFootprintBytes?: number | undefined
    readonly admittedCapBytes?: number | undefined
  } = {}
): BenchEnvGuardEvaluation {
  const flags: Array<BenchSanityFlag> = []
  if (start.onBattery || end.onBattery) {
    flags.push("ON_BATTERY")
  }
  if (start.thermalLevel >= 2 || end.thermalLevel >= 2) {
    flags.push("THERMAL_THROTTLE")
  }
  const powerSwitched =
    start.powerSource !== "unknown" &&
    end.powerSource !== "unknown" &&
    start.powerSource !== end.powerSource
  const thermalDegraded = end.thermalLevel > start.thermalLevel && end.thermalLevel >= 1
  if (powerSwitched || thermalDegraded) {
    flags.push("ENV_DRIFT")
  }
  if (options.kernelCacheHit === false) {
    flags.push("COLD_JIT")
  }

  const effectivePeakFootprint =
    options.peakFootprintBytes ??
    (options.gpuResidentBytes !== undefined || options.hostAnonBytes !== undefined
      ? (options.gpuResidentBytes ?? 0) + (options.hostAnonBytes ?? 0)
      : undefined)
  if (
    options.admittedCapBytes !== undefined &&
    Number.isFinite(options.admittedCapBytes) &&
    options.admittedCapBytes > 0 &&
    effectivePeakFootprint !== undefined &&
    Number.isFinite(effectivePeakFootprint) &&
    effectivePeakFootprint > options.admittedCapBytes
  ) {
    flags.push("FOOTPRINT_EXCEEDED")
  }

  const voided =
    (!options.allowBattery && flags.includes("ON_BATTERY")) ||
    flags.includes("THERMAL_THROTTLE") ||
    flags.includes("ENV_DRIFT") ||
    flags.includes("FOOTPRINT_EXCEEDED")

  return {
    ok: !voided,
    voided,
    flags,
    start,
    end,
    ...(options.gpuResidentBytes !== undefined
      ? { gpuResidentBytes: options.gpuResidentBytes }
      : {}),
    ...(options.hostAnonBytes !== undefined ? { hostAnonBytes: options.hostAnonBytes } : {}),
    ...(effectivePeakFootprint !== undefined ? { peakFootprintBytes: effectivePeakFootprint } : {}),
    ...(options.admittedCapBytes !== undefined
      ? { admittedCapBytes: options.admittedCapBytes }
      : {})
  }
}

// ---------------------------------------------------------------------------
// 6. Strict Anti-LARP Eval Hygiene (`eos` + Token-ID `</think>` + 6-Gram Prompt+Response Audit, `#15091`)
// ---------------------------------------------------------------------------

export const QWEN4_STRICT_THINK_CLOSE_TOKEN_ID = 248_069 as const

const CH247_BLIND_SPLIT_RE =
  /tb41[_./\-\s]*(?:confirm|vault)|tb2[_./\-\s]*vault10(?:[_./\-\s]*holdout)?/i

export interface DonorEvalCorpusEntry {
  readonly id: string
  readonly prompt: string
  readonly teacherResponse?: string | undefined
  readonly split?: string | undefined
}

export interface HeldOutEvalEntry {
  readonly id: string
  readonly prompt: string
  readonly referenceText?: string | undefined
  readonly referenceSolution?: string | undefined
}

export interface DonorEvalSixGramReport {
  readonly passed: boolean
  readonly ngramSize: 6
  readonly ch247BlindClean: boolean
  readonly promptOverlapCount: number
  readonly responseOverlapCount: number
  readonly sampleLeaks: ReadonlyArray<{
    readonly donorId: string
    readonly evalId: string
    readonly source: "donor_prompt" | "teacher_response"
    readonly sixGram: string
  }>
  readonly flags: ReadonlyArray<BenchSanityFlag>
}

export function extractContentSixGrams(text: string): ReadonlySet<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0)
  const out = new Set<string>()
  if (words.length < 6) return out
  for (let i = 0; i <= words.length - 6; i += 1) {
    out.add(
      `${words[i]} ${words[i + 1]} ${words[i + 2]} ${words[i + 3]} ${words[i + 4]} ${words[i + 5]}`
    )
  }
  return out
}

export function auditDonorEvalSixGramDisjointness(
  donors: ReadonlyArray<DonorEvalCorpusEntry>,
  heldOutEvals: ReadonlyArray<HeldOutEvalEntry>
): DonorEvalSixGramReport {
  let ch247BlindClean = true
  for (const d of donors) {
    if (
      CH247_BLIND_SPLIT_RE.test(d.id) ||
      (d.split !== undefined && CH247_BLIND_SPLIT_RE.test(d.split)) ||
      CH247_BLIND_SPLIT_RE.test(d.prompt) ||
      (d.teacherResponse !== undefined && CH247_BLIND_SPLIT_RE.test(d.teacherResponse))
    ) {
      ch247BlindClean = false
    }
  }

  const evalIndex = new Map<string, string>()
  for (const ev of heldOutEvals) {
    for (const g of extractContentSixGrams(ev.prompt)) {
      if (!evalIndex.has(g)) evalIndex.set(g, ev.id)
    }
    const refBody = ev.referenceText ?? ev.referenceSolution
    if (refBody) {
      for (const g of extractContentSixGrams(refBody)) {
        if (!evalIndex.has(g)) evalIndex.set(g, ev.id)
      }
    }
  }

  let promptOverlapCount = 0
  let responseOverlapCount = 0
  const sampleLeaks: Array<{
    readonly donorId: string
    readonly evalId: string
    readonly source: "donor_prompt" | "teacher_response"
    readonly sixGram: string
  }> = []

  for (const d of donors) {
    for (const g of extractContentSixGrams(d.prompt)) {
      const hitEval = evalIndex.get(g)
      if (hitEval !== undefined) {
        promptOverlapCount += 1
        if (sampleLeaks.length < 16) {
          sampleLeaks.push({ donorId: d.id, evalId: hitEval, source: "donor_prompt", sixGram: g })
        }
      }
    }
    if (d.teacherResponse) {
      for (const g of extractContentSixGrams(d.teacherResponse)) {
        const hitEval = evalIndex.get(g)
        if (hitEval !== undefined) {
          responseOverlapCount += 1
          if (sampleLeaks.length < 16) {
            sampleLeaks.push({
              donorId: d.id,
              evalId: hitEval,
              source: "teacher_response",
              sixGram: g
            })
          }
        }
      }
    }
  }

  const passed = ch247BlindClean && promptOverlapCount === 0 && responseOverlapCount === 0
  const flags: Array<BenchSanityFlag> = passed ? [] : ["NGRAM_OVERLAP_LEAK"]
  return {
    passed,
    ngramSize: 6,
    ch247BlindClean,
    promptOverlapCount,
    responseOverlapCount,
    sampleLeaks,
    flags
  }
}

export interface StrictRsiCompletionAuditInput {
  readonly stopReason?: string | undefined
  readonly finishReason?: string | undefined
  readonly tokenIdClosedThink?: boolean | undefined
  readonly thinkCloseTokenId?: number | undefined
  readonly completionTokenIds?: ReadonlyArray<number> | undefined
  readonly answerText: string
  readonly requireThinking?: boolean | undefined
  readonly droppedRouteMassMean?: number | undefined
  readonly maxDroppedRouteMass?: number | undefined
}

export function auditStrictEvalCompletionGate(input: StrictRsiCompletionAuditInput): {
  readonly passed: boolean
  readonly flags: ReadonlyArray<BenchSanityFlag>
  readonly reason: string
} {
  const flags: Array<BenchSanityFlag> = []
  const rawStop = (input.stopReason ?? "").trim().toLowerCase()
  const rawFinish = (input.finishReason ?? "").trim().toLowerCase()
  if (rawStop === "repeat_loop") {
    flags.push("LOOP", "NON_EOS_STOP")
  } else if (rawStop === "empty_shelf") {
    flags.push("EMPTY_SHELF_DROP", "NON_EOS_STOP")
  } else if (!(rawStop === "eos" || (rawStop.length === 0 && rawFinish === "stop"))) {
    flags.push("NON_EOS_STOP")
  }

  if (
    input.maxDroppedRouteMass !== undefined &&
    input.droppedRouteMassMean !== undefined &&
    input.droppedRouteMassMean > input.maxDroppedRouteMass &&
    !flags.includes("EMPTY_SHELF_DROP")
  ) {
    flags.push("EMPTY_SHELF_DROP")
  }

  const requireThinking = input.requireThinking !== false
  if (requireThinking) {
    let closedByTokenId = false
    if (input.completionTokenIds !== undefined) {
      const lastIdx = input.completionTokenIds.lastIndexOf(QWEN4_STRICT_THINK_CLOSE_TOKEN_ID)
      closedByTokenId = lastIdx >= 0 && lastIdx < input.completionTokenIds.length - 1
    } else {
      closedByTokenId =
        input.tokenIdClosedThink === true &&
        (input.thinkCloseTokenId === undefined ||
          input.thinkCloseTokenId === QWEN4_STRICT_THINK_CLOSE_TOKEN_ID)
    }
    if (!closedByTokenId) {
      flags.push("UNAUTHENTICATED_THINK_CLOSE")
    }
  }

  if (input.answerText.trim().length === 0 && !flags.includes("NON_EOS_STOP")) {
    flags.push("NON_EOS_STOP")
  }

  return {
    passed: flags.length === 0,
    flags,
    reason: flags.length === 0 ? "strict_eos_and_token_id_think_verified" : flags.join(",")
  }
}
