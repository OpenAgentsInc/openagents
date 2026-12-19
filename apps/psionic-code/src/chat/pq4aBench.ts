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
import os from "node:os"
import path from "node:path"

export const DEFAULT_PQ4A_BENCH_REPS = 6 as const
export const DEFAULT_MAX_SECONDARY_REGRESS_PERMILLE = 30 as const // 3.0%
export const DEFAULT_PQ4A_BENCH_LOCK_PATH = "/tmp/psionic-pq4a-bench.lock" as const
export const PSIONIC_METAL_HEAVY_LOCK_PATH = "/tmp/psionic-metal-heavy.lock" as const

export type BenchSanityFlag =
  | "LOOP"
  | "UNBALANCED_THINK"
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
  const finite = values.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b)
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
    ...(effectivePeakFootprint !== undefined
      ? { peakFootprintBytes: effectivePeakFootprint }
      : {}),
    ...(options.admittedCapBytes !== undefined
      ? { admittedCapBytes: options.admittedCapBytes }
      : {})
  }
}

// ---------------------------------------------------------------------------
// 5. Deterministic SplitMix64 Cold Cache-Busted Prefill & 3-Needle Passkeys
// ---------------------------------------------------------------------------

const SPLITMIX64_MASK = 0xffff_ffff_ffff_ffffn
const FILLER_VOCAB: ReadonlyArray<string> = [
  "scheduler",
  "pipeline",
  "bandwidth",
  "latency",
  "register",
  "coalesced",
  "tensor",
  "dispatch",
  "prefetch",
  "barrier",
  "allocator",
  "occupancy",
  "cacheline",
  "subroutine",
  "invariant",
  "monotonic",
  "reduction",
  "quantized",
  "attention",
  "speculative",
  "verifier",
  "drafter",
  "vocabulary",
  "checkpoint",
  "snapshot",
  "partition",
  "throughput",
  "roofline",
  "arithmetic",
  "intensity",
  "tile",
  "warp",
  "simdgroup",
  "threadgroup",
  "matrix",
  "accumulator",
  "transpose",
  "contiguous",
  "alignment",
  "descriptor",
  "command",
  "encoder",
  " residency",
  "footprint",
  "pagefault",
  "admission",
  "headroom",
  "calibration",
  "bootstrap",
  "quantile",
  "median",
  "interleaved",
  "harmonic",
  "sequence",
  "tokenizer",
  "boundary",
  "streaming",
  "backpressure",
  "telemetry",
  "histogram",
  "merkle",
  "signature",
  "manifest",
  "isolated"
].map((w) => w.trim())

export function splitMix64Next(state: bigint): readonly [bigint, bigint] {
  const next = (state + 0x9e37_79b9_7f4a_7c15n) & SPLITMIX64_MASK
  let z = next
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & SPLITMIX64_MASK
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & SPLITMIX64_MASK
  z = (z ^ (z >> 31n)) & SPLITMIX64_MASK
  return [next, z]
}

export function generateDeterministicPasskeys(seed: bigint): readonly [string, string, string] {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
  let st = seed & SPLITMIX64_MASK
  const makeCode = (): string => {
    let out = ""
    for (let i = 0; i < 8; i += 1) {
      const [next, val] = splitMix64Next(st)
      st = next
      const idx = Number(val % BigInt(alphabet.length))
      out += alphabet[idx]!
    }
    return out
  }
  return [makeCode(), makeCode(), makeCode()]
}

export interface ColdPrefillPromptSpec {
  readonly prompt: string
  readonly headerTag: string
  readonly passkeys?: readonly [string, string, string] | undefined
}

/**
 * Generates a deterministic SplitMix64 cache-busted filler document with a unique
 * `[doc <seed>-<nonceNs>]` prefix so G1/G2/L3 prefix caches always miss (`cached_tokens == 0`).
 */
export function generateSplitMix64ColdPrefillPrompt(options: {
  readonly seed: bigint
  readonly nonceNs: bigint | number | string
  readonly wordCount: number
  readonly includeThreeNeedles?: boolean | undefined
}): ColdPrefillPromptSpec {
  const seedHex = (options.seed & SPLITMIX64_MASK).toString(16).padStart(16, "0")
  const headerTag = `[doc ${seedHex}-${String(options.nonceNs)}]`
  const count = Math.max(32, Math.trunc(options.wordCount))
  const passkeys = options.includeThreeNeedles
    ? generateDeterministicPasskeys(options.seed ^ 0x5041_5353_4b45_5933n)
    : undefined

  const pos1 = Math.max(8, Math.floor(count * 0.15))
  const pos2 = Math.max(pos1 + 8, Math.floor(count * 0.5))
  const pos3 = Math.max(pos2 + 8, Math.floor(count * 0.85))

  let st = (options.seed ^ BigInt(String(options.nonceNs).replace(/[^0-9]/g, "") || "1")) & SPLITMIX64_MASK
  const chunks: Array<string> = [headerTag]
  const vocabLen = BigInt(FILLER_VOCAB.length)

  for (let i = 0; i < count; i += 1) {
    if (passkeys) {
      if (i === pos1) chunks.push(`[PASSKEY_ALPHA=${passkeys[0]}]`)
      else if (i === pos2) chunks.push(`[PASSKEY_BETA=${passkeys[1]}]`)
      else if (i === pos3) chunks.push(`[PASSKEY_GAMMA=${passkeys[2]}]`)
    }
    const [next, rnd] = splitMix64Next(st)
    st = next
    const w = FILLER_VOCAB[Number(rnd % vocabLen)]!
    const numSuffix = Number((rnd >> 16n) & 0xffn)
    if (i % 16 === 15) {
      chunks.push(`${w}-${numSuffix}.\n`)
    } else if (i % 8 === 7) {
      chunks.push(`${w}_${numSuffix},`)
    } else {
      chunks.push(w)
    }
  }

  if (passkeys) {
    chunks.push(
      "\nReturn ONLY the exact values of PASSKEY_ALPHA, PASSKEY_BETA, and PASSKEY_GAMMA separated by commas (no explanation):"
    )
  }

  return {
    prompt: chunks.join(" "),
    headerTag,
    ...(passkeys ? { passkeys } : {})
  }
}

export interface ColdPrefillProbeResult {
  readonly targetTokens: number
  readonly actualPromptTokens: number
  readonly elapsedMs: number
  readonly tokPerSec: number
  readonly clampedToMaxCtx: boolean
  readonly passkeys?: readonly [string, string, string] | undefined
  readonly passkeyHits?: number | undefined
  readonly passkeyOk?: boolean | undefined
}

async function runCompletionsPrefillCall(
  serverOrigin: string,
  prompt: string,
  maxTokens: number,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<{
  readonly ok: boolean
  readonly promptTokens: number
  readonly text: string
  readonly elapsedMs: number
  readonly error?: string | undefined
}> {
  const t0 = performance.now()
  const res = await fetchImpl(`${serverOrigin}/v1/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "local/pq4a",
      prompt,
      max_tokens: maxTokens,
      max_new_tokens: maxTokens,
      temperature: 0,
      cache_prompt: false,
      stream: false
    }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const elapsedMs = Math.max(1, performance.now() - t0)
  if (!res.ok) {
    const errBody = await res.text().catch(() => "")
    return {
      ok: false,
      promptTokens: 0,
      text: "",
      elapsedMs,
      error: `HTTP ${res.status}: ${errBody.slice(0, 180)}`
    }
  }
  const json = (await res.json()) as {
    readonly usage?: { readonly prompt_tokens?: number }
    readonly choices?: ReadonlyArray<{ readonly text?: string }>
  }
  const promptTokens = json.usage?.prompt_tokens ?? 0
  const text = json.choices?.[0]?.text ?? ""
  return { ok: true, promptTokens, text, elapsedMs }
}

/**
 * Calibrates exact BPE token density against `/v1/completions` (`max_tokens: 0, cache_prompt: false`)
 * using the server's real Qwen4 tokenizer, then runs cold cache-busted prefill probes (`4K`, `32K`,
 * and optional `--long` 3-needle retrieval).
 */
export async function runColdPrefillSweep(options: {
  readonly baseUrl: string
  readonly seed: bigint
  readonly maxServerCtx?: number | undefined
  readonly sizes?: ReadonlyArray<number> | undefined
  readonly longTokens?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<{
  readonly coldPrefill4kTokPerSec: number
  readonly coldPrefill32kTokPerSec: number
  readonly coldPrefillLongTokPerSec?: number | undefined
  readonly longPasskeyHits?: number | undefined
  readonly longPasskeyOk?: boolean | undefined
  readonly probes: ReadonlyArray<ColdPrefillProbeResult>
}> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const serverOrigin = options.baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const maxCtx = options.maxServerCtx && options.maxServerCtx > 256 ? options.maxServerCtx : 65_536
  const requestedSizes = options.sizes ?? [4096, 32768]

  // Calibrate real tokenizer tokens-per-word on a 256-word SplitMix64 sample (`cache_prompt: false`).
  const calSpec = generateSplitMix64ColdPrefillPrompt({
    seed: options.seed,
    nonceNs: `${Date.now()}${process.hrtime.bigint() % 1_000_000n}`,
    wordCount: 256
  })
  const calRes = await runCompletionsPrefillCall(serverOrigin, calSpec.prompt, 0, 30_000, fetchImpl)
  const tokensPerWord =
    calRes.ok && calRes.promptTokens > 64 ? calRes.promptTokens / 256 : 1.45

  const probes: Array<ColdPrefillProbeResult> = []
  let cold4k = 0
  let cold32k = 0
  let coldLong: number | undefined
  let longHits: number | undefined
  let longOk: boolean | undefined

  for (const rawTarget of requestedSizes) {
    const safeCap = Math.max(128, maxCtx - 128)
    const effectiveTarget = Math.min(rawTarget, safeCap)
    const clamped = effectiveTarget < rawTarget
    const wordCount = Math.max(64, Math.round((effectiveTarget - 10) / tokensPerWord))
    const spec = generateSplitMix64ColdPrefillPrompt({
      seed: options.seed ^ BigInt(rawTarget),
      nonceNs: process.hrtime.bigint(),
      wordCount
    })
    const run = await runCompletionsPrefillCall(serverOrigin, spec.prompt, 0, 180_000, fetchImpl)
    const tokPerSec =
      run.ok && run.promptTokens > 0
        ? roundTo(run.promptTokens / (run.elapsedMs / 1000), 2)
        : 0
    probes.push({
      targetTokens: rawTarget,
      actualPromptTokens: run.promptTokens,
      elapsedMs: Math.round(run.elapsedMs),
      tokPerSec,
      clampedToMaxCtx: clamped
    })
    if (rawTarget === 4096) cold4k = tokPerSec
    if (rawTarget === 32768) cold32k = tokPerSec
  }

  if (options.longTokens !== undefined && options.longTokens > 0) {
    const safeCap = Math.max(256, maxCtx - 160)
    const effectiveLong = Math.min(options.longTokens, safeCap)
    const clamped = effectiveLong < options.longTokens
    const wordCount = Math.max(96, Math.round((effectiveLong - 48) / tokensPerWord))
    const spec = generateSplitMix64ColdPrefillPrompt({
      seed: options.seed ^ 0x4c4f_4e47_4354_5821n,
      nonceNs: process.hrtime.bigint(),
      wordCount,
      includeThreeNeedles: true
    })
    const run = await runCompletionsPrefillCall(serverOrigin, spec.prompt, 48, 300_000, fetchImpl)
    const tokPerSec =
      run.ok && run.promptTokens > 0
        ? roundTo(run.promptTokens / (run.elapsedMs / 1000), 2)
        : 0
    const passkeys = spec.passkeys!
    let hits = 0
    const upperOut = run.text.toUpperCase()
    for (const pk of passkeys) {
      if (upperOut.includes(pk.toUpperCase())) hits += 1
    }
    coldLong = tokPerSec
    longHits = hits
    longOk = run.ok && hits === 3
    probes.push({
      targetTokens: options.longTokens,
      actualPromptTokens: run.promptTokens,
      elapsedMs: Math.round(run.elapsedMs),
      tokPerSec,
      clampedToMaxCtx: clamped,
      passkeys,
      passkeyHits: hits,
      passkeyOk: longOk
    })
  }

  return {
    coldPrefill4kTokPerSec: cold4k,
    coldPrefill32kTokPerSec: cold32k,
    ...(coldLong !== undefined ? { coldPrefillLongTokPerSec: coldLong } : {}),
    ...(longHits !== undefined ? { longPasskeyHits: longHits } : {}),
    ...(longOk !== undefined ? { longPasskeyOk: longOk } : {}),
    probes
  }
}

// ---------------------------------------------------------------------------
// 6. Benchmark Queue Serialization Lock (`/tmp/psionic-pq4a-bench.lock`)
// ---------------------------------------------------------------------------

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    return code === "EPERM"
  }
}

/**
 * Serializes GPU benchmark processes via an atomic PID-stamped lockfile so two
 * concurrent `/rsi` or manual `bench-pq4a-tps.ts` invocations never contend on the GPU.
 */
export async function withPq4aBenchLock<T>(
  fn: () => Promise<T>,
  options: {
    readonly lockPath?: string | undefined
    readonly timeoutMs?: number | undefined
  } = {}
): Promise<T> {
  const lockPath = options.lockPath ?? DEFAULT_PQ4A_BENCH_LOCK_PATH
  const timeoutMs = options.timeoutMs ?? 120_000
  const deadline = Date.now() + timeoutMs
  const payload = JSON.stringify({
    pid: process.pid,
    host: os.hostname(),
    acquiredAt: new Date().toISOString()
  })

  let acquired = false
  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600)
      fs.writeSync(fd, `${payload}\n`)
      fs.closeSync(fd)
      acquired = true
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== "EEXIST") throw err
      // Reclaim stale lock if owning PID is no longer alive.
      try {
        const raw = fs.readFileSync(lockPath, "utf8")
        const parsed = JSON.parse(raw) as { readonly pid?: number }
        if (typeof parsed.pid === "number" && !isPidAlive(parsed.pid)) {
          fs.unlinkSync(lockPath)
          continue
        }
      } catch {
        // Ignore transient parse race while owner writes lockfile
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out after ${timeoutMs}ms waiting for benchmark lock ${lockPath}`)
      }
      await new Promise((r) => setTimeout(r, 200))
    }
  }

  try {
    return await fn()
  } finally {
    try {
      fs.unlinkSync(lockPath)
    } catch {
      // Ignore cleanup race
    }
  }
}

// ---------------------------------------------------------------------------
// 7. `/server_info` Roofline Ceilings, Zero-Sudo UMA Residency & `/rsi` `THEORY.md` Gate (`SYB-01`, `SYB-02`, `SYB-06`)
// ---------------------------------------------------------------------------

export interface ServerResidencySnapshot {
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly inFlightRequests?: number | undefined
  readonly draining?: boolean | undefined
  readonly kernelCacheHit?: boolean | undefined
  readonly compileMs?: number | undefined
}

export interface ResidencyCapWatchdogVerdict {
  readonly ok: boolean
  readonly exceeded: boolean
  readonly effectiveFootprintBytes: number
  readonly admittedCapBytes: number
  readonly headroomBytes: number
  readonly flags: ReadonlyArray<BenchSanityFlag>
}

export function parseServerResidencyInfo(payload: unknown): ServerResidencySnapshot | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined
  const rec = payload as Record<string, unknown>
  const optNonNeg = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined

  const gpuResidentBytes = optNonNeg(rec["gpu_resident_bytes"] ?? rec["gpuResidentBytes"])
  const hostAnonBytes = optNonNeg(rec["host_anon_bytes"] ?? rec["hostAnonBytes"])
  const peakFootprintBytes = optNonNeg(rec["peak_footprint_bytes"] ?? rec["peakFootprintBytes"])
  const rawInFlight = rec["in_flight_requests"] ?? rec["inFlightRequests"] ?? rec["in_flight"]
  const inFlightRequests =
    typeof rawInFlight === "number" && Number.isFinite(rawInFlight) && rawInFlight >= 0
      ? Math.trunc(rawInFlight)
      : undefined
  const draining = typeof rec["draining"] === "boolean" ? rec["draining"] : undefined
  const kernelCacheHit =
    typeof rec["kernel_cache_hit"] === "boolean"
      ? rec["kernel_cache_hit"]
      : typeof rec["kernelCacheHit"] === "boolean"
        ? rec["kernelCacheHit"]
        : undefined
  const compileMs = optNonNeg(rec["compile_ms"] ?? rec["compileMs"])

  if (
    gpuResidentBytes === undefined &&
    hostAnonBytes === undefined &&
    peakFootprintBytes === undefined &&
    inFlightRequests === undefined &&
    draining === undefined &&
    kernelCacheHit === undefined &&
    compileMs === undefined
  ) {
    return undefined
  }

  return {
    ...(gpuResidentBytes !== undefined ? { gpuResidentBytes } : {}),
    ...(hostAnonBytes !== undefined ? { hostAnonBytes } : {}),
    ...(peakFootprintBytes !== undefined ? { peakFootprintBytes } : {}),
    ...(inFlightRequests !== undefined ? { inFlightRequests } : {}),
    ...(draining !== undefined ? { draining } : {}),
    ...(kernelCacheHit !== undefined ? { kernelCacheHit } : {}),
    ...(compileMs !== undefined ? { compileMs } : {})
  }
}

export async function fetchServerResidencyInfo(options: {
  readonly baseUrl?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
} = {}): Promise<ServerResidencySnapshot | undefined> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const rawBase = options.baseUrl ?? process.env["PQ4A_BENCH_URL"] ?? "http://127.0.0.1:8093/v1"
  const serverOrigin = rawBase.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const timeoutMs = options.timeoutMs ?? 2_000
  for (const suffix of ["/server_info", "/health"] as const) {
    try {
      const res = await fetchImpl(`${serverOrigin}${suffix}`, {
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!res.ok) continue
      const json = (await res.json()) as unknown
      const parsed = parseServerResidencyInfo(json)
      if (parsed) return parsed
    } catch {
      // try fallback
    }
  }
  return undefined
}

export function evaluateResidencyCapWatchdog(input: {
  readonly residency: ServerResidencySnapshot | undefined
  readonly admittedCapBytes: number
}): ResidencyCapWatchdogVerdict {
  const cap =
    Number.isFinite(input.admittedCapBytes) && input.admittedCapBytes > 0
      ? Math.floor(input.admittedCapBytes)
      : 0
  const r = input.residency
  const combinedLive = (r?.gpuResidentBytes ?? 0) + (r?.hostAnonBytes ?? 0)
  const effectiveFootprintBytes = Math.max(r?.peakFootprintBytes ?? 0, combinedLive)
  const exceeded = cap > 0 && effectiveFootprintBytes > cap
  return {
    ok: !exceeded,
    exceeded,
    effectiveFootprintBytes,
    admittedCapBytes: cap,
    headroomBytes: cap > 0 ? cap - effectiveFootprintBytes : 0,
    flags: exceeded ? ["FOOTPRINT_EXCEEDED"] : []
  }
}

export interface ServerRooflineSnapshot {
  readonly modelId?: string | undefined
  readonly backend?: string | undefined
  readonly maxCtx?: number | undefined
  readonly kernelCacheHit?: boolean | undefined
  readonly compileMs?: number | undefined
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly inFlightRequests?: number | undefined
  readonly draining?: boolean | undefined
  readonly source: string
  readonly gemmSource: string
  readonly bandwidthGbs: number
  readonly peakTflops4k: number
  readonly sustainedTflops8k: number
  readonly c1StepBytes: number
  readonly verifyBytes: number
  readonly draftBytes: number
  readonly ceilingC1TokPerSec: number
  readonly ceilingCnTokPerSec: number
  readonly ceilingPrefill4kTokPerSec: number
  readonly ceilingPrefill32kTokPerSec: number
  readonly maxFullCtxSlots: number
  readonly lastObservedC1TokPerSec: number
  readonly pctOfC1Ceiling: number
}

export function parseServerRooflineInfo(payload: unknown): ServerRooflineSnapshot | undefined {
  if (!payload || typeof payload !== "object") return undefined
  const root = payload as Record<string, unknown>
  const rf = root["roofline"]
  if (!rf || typeof rf !== "object") return undefined
  const r = rf as Record<string, unknown>
  const num = (v: unknown, fallback: number = 0): number =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback

  const ceilingC1 = num(r["ceiling_c1_tok_s"])
  if (ceilingC1 <= 0) return undefined

  const capObj =
    root["capacities"] && typeof root["capacities"] === "object"
      ? (root["capacities"] as Record<string, unknown>)
      : undefined
  const dgsObj =
    root["default_generation_settings"] && typeof root["default_generation_settings"] === "object"
      ? (root["default_generation_settings"] as Record<string, unknown>)
      : undefined
  const maxCtx = num(capObj?.["max_ctx"], num(dgsObj?.["max_ctx"], num(dgsObj?.["n_ctx"], 0)))
  const residency = parseServerResidencyInfo(root)
  const kernelCacheHit =
    residency?.kernelCacheHit ??
    (typeof root["kernel_cache_hit"] === "boolean" ? root["kernel_cache_hit"] : undefined)

  return {
    ...(typeof root["model_id"] === "string" ? { modelId: root["model_id"] } : {}),
    ...(typeof root["backend"] === "string" ? { backend: root["backend"] } : {}),
    ...(maxCtx > 0 ? { maxCtx } : {}),
    ...(kernelCacheHit !== undefined ? { kernelCacheHit } : {}),
    ...(residency?.compileMs !== undefined ? { compileMs: residency.compileMs } : {}),
    ...(residency?.gpuResidentBytes !== undefined
      ? { gpuResidentBytes: residency.gpuResidentBytes }
      : {}),
    ...(residency?.hostAnonBytes !== undefined ? { hostAnonBytes: residency.hostAnonBytes } : {}),
    ...(residency?.peakFootprintBytes !== undefined
      ? { peakFootprintBytes: residency.peakFootprintBytes }
      : {}),
    ...(residency?.inFlightRequests !== undefined
      ? { inFlightRequests: residency.inFlightRequests }
      : {}),
    ...(residency?.draining !== undefined ? { draining: residency.draining } : {}),
    source: typeof r["source"] === "string" ? r["source"] : "unknown",
    gemmSource: typeof r["gemm_source"] === "string" ? r["gemm_source"] : "unknown",
    bandwidthGbs: num(r["bandwidth_gbs"]),
    peakTflops4k: num(r["peak_tflops_4k"]),
    sustainedTflops8k: num(r["sustained_tflops_8k"], num(r["sustained_tflops"])),
    c1StepBytes: num(r["c1_step_bytes"], num(r["step_bytes"])),
    verifyBytes: num(r["verify_bytes"]),
    draftBytes: num(r["draft_bytes"]),
    ceilingC1TokPerSec: ceilingC1,
    ceilingCnTokPerSec: num(r["ceiling_cN_tok_s"]),
    ceilingPrefill4kTokPerSec: num(r["ceiling_prefill_4k_tok_s"]),
    ceilingPrefill32kTokPerSec: num(r["ceiling_prefill_32k_tok_s"]),
    maxFullCtxSlots: num(r["max_full_ctx_slots"], 1),
    lastObservedC1TokPerSec: num(r["last_c1_tok_s"]),
    pctOfC1Ceiling: num(r["pct_of_c1_ceiling"], num(r["pct_of_ceiling"]))
  }
}

export async function fetchServerRooflineInfo(options: {
  readonly baseUrl?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
} = {}): Promise<ServerRooflineSnapshot | undefined> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const rawBase = options.baseUrl ?? process.env["PQ4A_BENCH_URL"] ?? "http://127.0.0.1:8093/v1"
  const serverOrigin = rawBase.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const timeoutMs = options.timeoutMs ?? 2_500
  try {
    const res = await fetchImpl(`${serverOrigin}/server_info`, {
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) return undefined
    const json = (await res.json()) as unknown
    return parseServerRooflineInfo(json)
  } catch {
    return undefined
  }
}

export function computePctOfPracticalCeiling(
  observedTokPerSec: number,
  ceilingTokPerSec: number | undefined
): number {
  if (
    ceilingTokPerSec === undefined ||
    !Number.isFinite(ceilingTokPerSec) ||
    ceilingTokPerSec <= 0 ||
    !Number.isFinite(observedTokPerSec) ||
    observedTokPerSec <= 0
  ) {
    return 0
  }
  return roundTo((observedTokPerSec / ceilingTokPerSec) * 100, 1)
}

/**
 * Extracts explicit throughput stretch goals (e.g. "reach 260 tok/s", "target 300 tps")
 * from an `/rsi` objective string so targets exceeding `100%` of physics are flagged upfront.
 */
export function extractStretchTargetTokPerSec(objective: string): {
  readonly targetTokPerSec: number
  readonly metricKind: "prefill" | "decode"
} | undefined {
  const lower = objective.toLowerCase()
  const metricKind: "prefill" | "decode" = lower.includes("prefill") ? "prefill" : "decode"
  // Match "from X to Y tok/s" or "-> Y tok/s" first, otherwise highest stated "<num> tok/s | tps | tokens/s".
  const arrowMatch =
    /(?:to|->|→|target|reach|exceed|hit)\s*(\d+(?:\.\d+)?)\s*(?:tok\/s|tokens\/s|toks\/s|tps)\b/i.exec(
      objective
    )
  if (arrowMatch?.[1]) {
    const val = Number.parseFloat(arrowMatch[1])
    if (Number.isFinite(val) && val > 0) {
      return { targetTokPerSec: val, metricKind }
    }
  }
  const allMatches = Array.from(
    objective.matchAll(/(\d+(?:\.\d+)?)\s*(?:tok\/s|tokens\/s|toks\/s|tps)\b/gi)
  )
  let best = 0
  for (const m of allMatches) {
    const val = Number.parseFloat(m[1] ?? "")
    if (Number.isFinite(val) && val > best) best = val
  }
  return best > 0 ? { targetTokPerSec: best, metricKind } : undefined
}

export interface InferenceTheoryGateReport {
  readonly markdown: string
  readonly pctOfPracticalCeiling: number
  readonly relevantCeilingTokPerSec?: number | undefined
  readonly stretchTargetTokPerSec?: number | undefined
  readonly stretchPctOfCeiling?: number | undefined
  readonly exceedsPhysicsCeiling: boolean
  readonly warning?: string | undefined
}

export function buildInferenceTheoryReport(input: {
  readonly loopId: string
  readonly objective: string
  readonly benchmarkCmd?: string | undefined
  readonly roofline?: ServerRooflineSnapshot | undefined
  readonly observedDecodeTokPerSec?: number | undefined
}): InferenceTheoryGateReport {
  const rf = input.roofline
  const stretch = extractStretchTargetTokPerSec(input.objective)
  const observedDecode =
    input.observedDecodeTokPerSec !== undefined && input.observedDecodeTokPerSec > 0
      ? input.observedDecodeTokPerSec
      : (rf?.lastObservedC1TokPerSec ?? 0)

  const relevantCeiling = rf
    ? stretch?.metricKind === "prefill"
      ? rf.ceilingPrefill4kTokPerSec
      : rf.ceilingC1TokPerSec
    : undefined

  const pctOfPracticalCeiling = computePctOfPracticalCeiling(observedDecode, rf?.ceilingC1TokPerSec)
  const stretchPct =
    stretch && relevantCeiling && relevantCeiling > 0
      ? roundTo((stretch.targetTokPerSec / relevantCeiling) * 100, 1)
      : undefined
  const exceedsPhysicsCeiling = stretchPct !== undefined && stretchPct > 100

  const warning = exceedsPhysicsCeiling
    ? `PHYSICS_CEILING_EXCEEDED: Objective requests ${stretch!.targetTokPerSec} tok/s (${stretch!.metricKind}), which is ${stretchPct}% (> 100%) of the measured hardware roofline ceiling (${relevantCeiling} tok/s). Revise target or change quant/drafter/hardware tier.`
    : undefined

  const lines: Array<string> = [
    `# THEORY.md — Roofline & Practical Ceiling Analysis (\`${input.loopId}\`)`,
    "",
    `- **Objective:** ${input.objective}`,
    ...(input.benchmarkCmd ? [`- **Benchmark Command:** \`${input.benchmarkCmd}\``] : []),
    ""
  ]

  if (warning) {
    lines.push(`> [!WARNING]`)
    lines.push(`> **${warning}**`)
    lines.push("")
  }

  if (rf) {
    lines.push("## Measured Hardware & Checkpoint Roofline (`GET /server_info`)")
    lines.push("")
    lines.push(`- **Model / Backend:** \`${rf.modelId ?? "local/pq4a"}\` on \`${rf.backend ?? "psionic"}\` (probe source: \`${rf.source}\`, GEMM: \`${rf.gemmSource}\`)`)
    lines.push(`- **Measured Copy Bandwidth:** \`${rf.bandwidthGbs.toFixed(2)} GB/s\``)
    lines.push(`- **Measured FP16 GEMM Throughput:** \`${rf.peakTflops4k.toFixed(2)} TFLOP/s\` peak (\`4096^3\`), \`${rf.sustainedTflops8k.toFixed(2)} TFLOP/s\` sustained (\`8192^3\`)`)
    lines.push(`- **Single-Stream Step Bytes (\`c1\`):** \`${(rf.c1StepBytes / 1e6).toFixed(1)} MB\` (verify: \`${(rf.verifyBytes / 1e6).toFixed(1)} MB\`, draft: \`${(rf.draftBytes / 1e6).toFixed(1)} MB\`)`)
    lines.push(`- **Practical \`c1\` Decode Ceiling:** \`${rf.ceilingC1TokPerSec.toFixed(2)} tok/s\``)
    lines.push(`- **Practical \`cN\` Aggregate Ceiling:** \`${rf.ceilingCnTokPerSec.toFixed(2)} tok/s\``)
    lines.push(`- **Practical Cold Prefill Ceilings:** \`4K\`: \`${rf.ceilingPrefill4kTokPerSec} tok/s\` · \`32K\`: \`${rf.ceilingPrefill32kTokPerSec} tok/s\``)
    lines.push(`- **Max Full-Context Hybrid Slots:** \`${rf.maxFullCtxSlots}\``)
    if (
      rf.gpuResidentBytes !== undefined ||
      rf.hostAnonBytes !== undefined ||
      rf.peakFootprintBytes !== undefined
    ) {
      const gib = 1024 ** 3
      const resParts: Array<string> = []
      if (rf.gpuResidentBytes !== undefined) {
        resParts.push(`gpu \`${(rf.gpuResidentBytes / gib).toFixed(2)} GiB\``)
      }
      if (rf.hostAnonBytes !== undefined) {
        resParts.push(`host anon \`${(rf.hostAnonBytes / gib).toFixed(2)} GiB\``)
      }
      if (rf.peakFootprintBytes !== undefined) {
        resParts.push(`peak \`${(rf.peakFootprintBytes / gib).toFixed(2)} GiB\``)
      }
      lines.push(`- **Self-Reported UMA Residency:** ${resParts.join(" · ")}`)
    }
    lines.push(
      `- **Current Observed vs Practical Ceiling:** \`${observedDecode.toFixed(2)} tok/s\` (**\`${pctOfPracticalCeiling.toFixed(1)}%\` of \`c1\` ceiling**)`
    )
    if (stretch && stretchPct !== undefined) {
      lines.push(
        `- **Requested Stretch Target:** \`${stretch.targetTokPerSec} tok/s\` (${stretch.metricKind}) = **\`${stretchPct.toFixed(1)}%\` of ceiling**${exceedsPhysicsCeiling ? " (**IMPOSSIBLE WITHOUT CHANGING WEIGHT BYTES / DRAFTER ACCEPTANCE**)" : ""}`
      )
    }
  } else {
    lines.push("## Roofline Status")
    lines.push("")
    lines.push(
      "- Live `/server_info` roofline telemetry was not reachable before Shift 1. Run `psionic-qwen4-serve --probe-roofline --json` or boot `psionic-qwen4-serve` on `127.0.0.1:8093` and refresh `THEORY.md` before promoting any Challenger."
    )
  }

  lines.push("")
  lines.push("## Measurement & Promotion Discipline (`SYB-01` / `SYB-02`)")
  lines.push("")
  lines.push("1. Never trust `N = 1` means: require `--reps 6` `P50` medians and serialized interleaved `ctl -> cand -> ctl` (`cand > max(ctl_pre, ctl_post)` and `<= 3.0%` secondary regression).")
  lines.push("2. Compute decode strictly from server `usage` stats `(outputTokens - 1) / (t_last - t_first)`, report cold SplitMix64 `4K/32K` prefill separately from warm `prewarmPrefix()`, and reject `LOOP`, `ON_BATTERY`, or `ENV_DRIFT` runs.")
  lines.push("")

  return {
    markdown: `${lines.join("\n")}\n`,
    pctOfPracticalCeiling,
    ...(relevantCeiling !== undefined ? { relevantCeilingTokPerSec: relevantCeiling } : {}),
    ...(stretch ? { stretchTargetTokPerSec: stretch.targetTokPerSec } : {}),
    ...(stretchPct !== undefined ? { stretchPctOfCeiling: stretchPct } : {}),
    exceedsPhysicsCeiling,
    ...(warning ? { warning } : {})
  }
}
