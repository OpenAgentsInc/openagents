#!/usr/bin/env bun
/**
 * Non-Polling One-Shot Zealot Pretraining Cluster Monitor (`ZP-04`, `openagents#15029`).
 *
 * Designed to be invoked by `/schedule` cron (every 30–60 minutes) — NEVER via `sleep`
 * polling loops. Performs a single deterministic pass over:
 *   1. `{run_dir}/configs/latest/` (schedule, capacity, thresholds, resume config)
 *   2. `{run_dir}/metrics.jsonl` (+ optional `preflight-gate-receipt.json`)
 *   3. PJRT host liveness (`host-status.json` / exit codes / heartbeat mtime)
 *   4. GCS checkpoint sync timestamps (`gcs-sync.json` / `latest-checkpoint.txt`)
 *
 * Classifies cluster state as `Healthy | Degraded | Down`, computes exact goodput `%`
 * (`achieved_step_tokens / wall_clock_capacity`, target `>= 90%`), appends (never
 * overwrites) a structured Markdown block to `{run_dir}/STATUS.md`, and triggers safe
 * checkpoint resume when `--auto-resume-preempted` is explicitly enabled.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export type ZealotClusterHealth = "Healthy" | "Degraded" | "Down"

export type ZealotHealthAnomalyCode =
  | "missing_or_empty_metrics"
  | "spot_preempted_exit_130"
  | "process_exited_nonzero"
  | "host_unreachable"
  | "non_finite_loss_or_grad"
  | "metrics_heartbeat_stalled"
  | "low_goodput"
  | "grad_norm_spike"
  | "skipped_steps_elevated"
  | "raw_ema_divergence"
  | "step0_loss_anomaly"
  | "multihost_straggler_skew"
  | "gcs_checkpoint_sync_lag"

export const DEFAULT_TARGET_GOODPUT_RATIO = 0.9
export const DEFAULT_GRAD_SPIKE_Z_THRESHOLD = 3.0
export const DEFAULT_MAX_STRAGGLER_SKEW_RATIO = 1.15
export const DEFAULT_STEP0_LOSS_TOLERANCE = 0.05
export const DEFAULT_MAX_RAW_EMA_DIVERGENCE_BPB = 0.15
export const DEFAULT_VOCAB_SIZE = 32768
export const DEFAULT_BYTES_PER_TOKEN = 3.45
export const DEFAULT_DOWN_STALE_SEC = 1800
export const DEFAULT_MAX_GCS_SYNC_LAG_SEC = 1800

export interface ZealotRunLatestConfig {
  readonly runId?: string | undefined
  readonly modelId?: string | undefined
  readonly totalSteps?: number | undefined
  readonly warmupSteps?: number | undefined
  readonly stableSteps?: number | undefined
  readonly decaySteps?: number | undefined
  readonly tokensPerStep?: number | undefined
  readonly numReplicas?: number | undefined
  readonly batchPerRep?: number | undefined
  readonly seqLen?: number | undefined
  readonly vocabSize?: number | undefined
  readonly bytesPerToken?: number | undefined
  readonly targetStepMs?: number | undefined
  readonly idealStepMs?: number | undefined
  readonly wallClockCapacityTokensPerSec?: number | undefined
  readonly peakTokensPerSec?: number | undefined
  readonly targetGoodputRatio?: number | undefined
  readonly gradSpikeZThreshold?: number | undefined
  readonly maxHealthySkippedDelta?: number | undefined
  readonly maxRawEmaDivergenceBpb?: number | undefined
  readonly step0LossTolerance?: number | undefined
  readonly maxStragglerSkewRatio?: number | undefined
  readonly downStaleSec?: number | undefined
  readonly maxGcsSyncLagSec?: number | undefined
  readonly runStartedAt?: string | undefined
  readonly gcsPrefix?: string | undefined
  readonly compileCacheDir?: string | undefined
  readonly resumeCheckpointPath?: string | undefined
  readonly resumeCommand?: ReadonlyArray<string> | undefined
}

export interface ZealotHostStatusSnapshot {
  readonly alive?: boolean | undefined
  readonly exitCode?: number | undefined
  readonly spotPreempted?: boolean | undefined
  readonly lastHeartbeatAt?: string | undefined
  readonly hostStepMs?: ReadonlyArray<number> | Readonly<Record<string, number>> | undefined
  readonly stragglerSkewRatio?: number | undefined
}

export interface ZealotGcsSyncSnapshot {
  readonly lastSyncedAt?: string | undefined
  readonly lastSyncedStep?: number | undefined
  readonly gcsUri?: string | undefined
}

export interface AutoResumeInvocation {
  readonly runDir: string
  readonly checkpointPath: string
  readonly compileCacheDir: string | null
}

export interface AutoResumeOutcome {
  readonly ok: boolean
  readonly detail: string
}

export interface MonitorZealotRunOptions {
  readonly runDir: string
  readonly nowMs?: number | undefined
  readonly autoResumePreempted?: boolean | undefined
  readonly resumeCommandOverride?: ReadonlyArray<string> | undefined
  readonly resumeExecutor?: ((inv: AutoResumeInvocation) => AutoResumeOutcome) | undefined
  readonly resumeTimeoutMs?: number | undefined
  readonly syncProjectJsonPath?: string | undefined
  readonly hostStatusPath?: string | undefined
}

export interface MonitorZealotRunReport {
  readonly runDir: string
  readonly statusFilePath: string
  readonly checkedAt: string
  readonly health: ZealotClusterHealth
  readonly anomalyCodes: ReadonlyArray<ZealotHealthAnomalyCode>
  readonly latestStep: number
  readonly totalSteps: number | null
  readonly progressPct: number | null
  readonly tokensProcessedBillion: number
  readonly rawBpb: number | null
  readonly emaBpb: number | null
  readonly rawEmaDeltaBpb: number | null
  readonly latestGradNorm: number | null
  readonly maxGradNormZScore: number
  readonly totalSkippedSteps: number
  readonly skippedStepsDelta: number
  readonly step0Loss: number | null
  readonly expectedStep0Loss: number
  readonly step0LossOk: boolean
  readonly meanStepMs: number | null
  readonly tokensPerSec: number | null
  readonly achievedStepTokens: number
  readonly wallClockCapacityTokens: number
  readonly goodputRatio: number
  readonly goodputPct: number
  readonly targetGoodputPct: number
  readonly stragglerSkewRatio: number
  readonly exitCode: number | null
  readonly spotPreempted: boolean
  readonly gcsLastSyncedStep: number | null
  readonly gcsSyncLagSec: number | null
  readonly latestCheckpointPath: string | null
  readonly autoResumeTriggered: boolean
  readonly autoResumeDetail: string | null
  readonly statusEntryMarkdown: string
}

interface ParsedStepRecord {
  readonly step: number
  readonly tokensBillion: number | null
  readonly rawBpb: number | null
  readonly emaBpb: number | null
  readonly rawLoss: number | null
  readonly emaLoss: number | null
  readonly gradNorm: number | null
  readonly stepMs: number | null
  readonly tokensPerSec: number | null
  readonly skippedSteps: number
  readonly timestampMs: number | null
  readonly elapsedSec: number | null
  readonly achievedStepTokensExplicit: number | null
  readonly wallClockCapacityExplicit: number | null
  readonly hostStepMsList: ReadonlyArray<number>
  readonly stragglerSkewExplicit: number | null
}

const NONFINITE_SENTINEL = "__ZEALOT_NONFINITE__"
const RAW_NONFINITE_JSON_VALUE_RE =
  /([:,\[])\s*[+-]?(?:NaN|nan|Infinity|inf)(?=\s*[,}\]])/g
const ANY_RAW_NONFINITE_TOKEN_RE = /(?:^|[:,\[])\s*[+-]?(?:NaN|nan|Infinity|inf)\b/

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null
  const text = fs.readFileSync(filePath, "utf8").trim()
  if (text.length === 0) return null
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null
    }
    return parsed as T
  } catch {
    return null
  }
}

function loadLatestConfig(runDir: string): ZealotRunLatestConfig {
  const latestDir = path.join(runDir, "configs", "latest")
  let merged: Record<string, unknown> = {}
  if (fs.existsSync(latestDir) && fs.statSync(latestDir).isDirectory()) {
    const jsonFiles = fs
      .readdirSync(latestDir)
      .filter((name) => name.endsWith(".json") && name !== "host-status.json")
      .sort()
    for (const fname of jsonFiles) {
      const obj = readJsonIfExists<Record<string, unknown>>(path.join(latestDir, fname))
      if (obj) {
        merged = { ...merged, ...obj }
      }
    }
  }
  return merged as ZealotRunLatestConfig
}

function extractNumberArray(val: unknown): ReadonlyArray<number> {
  if (Array.isArray(val)) {
    return val.filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x > 0)
  }
  if (typeof val === "object" && val !== null) {
    return Object.values(val as Record<string, unknown>).filter(
      (x): x is number => typeof x === "number" && Number.isFinite(x) && x > 0
    )
  }
  return []
}

function computeMedian(nums: ReadonlyArray<number>): number {
  if (nums.length === 0) return Number.NaN
  const sorted = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : 0.5 * (sorted[mid - 1]! + sorted[mid]!)
}

function computeStragglerSkew(hostStepMs: ReadonlyArray<number>): number {
  if (hostStepMs.length < 2) return 1.0
  const med = computeMedian(hostStepMs)
  if (!(med > 0)) return 1.0
  const maxVal = Math.max(...hostStepMs)
  return maxVal / med
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1e11 ? raw : raw * 1000
  }
  if (typeof raw === "string" && raw.length > 0) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function numOrNull(v: unknown): number | null {
  if (typeof v === "number") return v
  return null
}

function metricNumOrNull(v: unknown): number | null {
  if (typeof v === "number") return v
  if (typeof v === "string") {
    const s = v.trim()
    if (s === NONFINITE_SENTINEL || /^[+-]?(?:nan|infinity|inf)$/i.test(s)) {
      return Number.NaN
    }
    if (s.length > 0) {
      const parsed = Number(s)
      if (!Number.isNaN(parsed)) return parsed
    }
  }
  return null
}

function finiteOrNull(v: number | null): number | null {
  return v !== null && Number.isFinite(v) ? v : null
}

export function isForbiddenPollingCliArg(arg: string): boolean {
  const lower = arg.trim().toLowerCase()
  return (
    lower === "--watch" ||
    lower.startsWith("--watch=") ||
    lower === "--loop" ||
    lower.startsWith("--loop=") ||
    lower === "--poll" ||
    lower.startsWith("--poll=") ||
    lower === "--interval" ||
    lower.startsWith("--interval=")
  )
}

/**
 * Compute maximum outlier z-score across step records by scoring each step `i`
 * against the historical baseline `0..i-1` (minimum 4 baseline steps) so an acute
 * gradient spike never self-masks by inflating its own denominator.
 */
export function computeMaxSequentialGradNormZScore(
  gradNorms: ReadonlyArray<number>
): number {
  const finite = gradNorms.filter((g) => Number.isFinite(g))
  if (finite.length < 5) return 0
  let maxZ = 0
  for (let i = 4; i < finite.length; i += 1) {
    const history = finite.slice(0, i)
    let sum = 0
    for (const h of history) sum += h
    const mean = sum / history.length
    let sq = 0
    for (const h of history) {
      const d = h - mean
      sq += d * d
    }
    const std = Math.sqrt(sq / (history.length - 1))
    const denom = Math.max(std, 1e-3 * Math.max(1, Math.abs(mean)))
    const z = (finite[i]! - mean) / denom
    if (z > maxZ) {
      maxZ = z
    }
  }
  return maxZ
}

function resolveLatestCheckpoint(
  runDir: string,
  cfg: ZealotRunLatestConfig
): string | null {
  if (cfg.resumeCheckpointPath && fs.existsSync(cfg.resumeCheckpointPath)) {
    return cfg.resumeCheckpointPath
  }
  const latestTxt = path.join(runDir, "latest-checkpoint.txt")
  if (fs.existsSync(latestTxt)) {
    const target = fs.readFileSync(latestTxt, "utf8").trim()
    if (target.length > 0) {
      const resolved = path.isAbsolute(target) ? target : path.resolve(runDir, target)
      if (fs.existsSync(resolved)) return resolved
    }
  }
  if (!fs.existsSync(runDir)) return null
  const stepDirs = fs
    .readdirSync(runDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^step-\d+$/.test(d.name))
    .map((d) => d.name)
    .sort()
  for (let i = stepDirs.length - 1; i >= 0; i -= 1) {
    const candidate = path.join(runDir, stepDirs[i]!)
    if (
      fs.existsSync(path.join(candidate, "manifest.json")) ||
      fs.existsSync(path.join(candidate, "zealot-state.bin"))
    ) {
      return candidate
    }
  }
  return null
}

export function monitorZealotRun(options: MonitorZealotRunOptions): MonitorZealotRunReport {
  const runDir = path.resolve(options.runDir)
  const nowMs = options.nowMs ?? Date.now()
  const checkedAt = new Date(nowMs).toISOString()
  const statusFilePath = path.join(runDir, "STATUS.md")

  const cfg = loadLatestConfig(runDir)
  const vocabSize = cfg.vocabSize ?? DEFAULT_VOCAB_SIZE
  const expectedStep0Loss = Math.log(vocabSize)
  const bytesPerToken = cfg.bytesPerToken ?? DEFAULT_BYTES_PER_TOKEN
  const natsToBpb = 1 / (Math.LN2 * bytesPerToken)
  const tokensPerStep =
    cfg.tokensPerStep ??
    (cfg.numReplicas && cfg.batchPerRep && cfg.seqLen
      ? cfg.numReplicas * cfg.batchPerRep * cfg.seqLen
      : 2_097_152)
  const targetGoodputRatio = cfg.targetGoodputRatio ?? DEFAULT_TARGET_GOODPUT_RATIO
  const gradSpikeZThreshold = cfg.gradSpikeZThreshold ?? DEFAULT_GRAD_SPIKE_Z_THRESHOLD
  const maxHealthySkippedDelta = cfg.maxHealthySkippedDelta ?? 0
  const maxRawEmaDivergenceBpb =
    cfg.maxRawEmaDivergenceBpb ?? DEFAULT_MAX_RAW_EMA_DIVERGENCE_BPB
  const step0LossTolerance = cfg.step0LossTolerance ?? DEFAULT_STEP0_LOSS_TOLERANCE
  const maxStragglerSkew = cfg.maxStragglerSkewRatio ?? DEFAULT_MAX_STRAGGLER_SKEW_RATIO
  const downStaleSec = cfg.downStaleSec ?? DEFAULT_DOWN_STALE_SEC
  const maxGcsSyncLagSec = cfg.maxGcsSyncLagSec ?? DEFAULT_MAX_GCS_SYNC_LAG_SEC

  const preflight = readJsonIfExists<{
    readonly step0Loss?: number
    readonly expectedLnVocab?: number
  }>(path.join(runDir, "preflight-gate-receipt.json"))

  const hostStatus =
    (options.hostStatusPath
      ? readJsonIfExists<ZealotHostStatusSnapshot>(options.hostStatusPath)
      : null) ??
    readJsonIfExists<ZealotHostStatusSnapshot>(path.join(runDir, "host-status.json")) ??
    readJsonIfExists<ZealotHostStatusSnapshot>(
      path.join(runDir, "configs", "latest", "host-status.json")
    )

  const gcsSyncFile = readJsonIfExists<ZealotGcsSyncSnapshot>(
    path.join(runDir, "gcs-sync.json")
  )

  const metricsPath = path.join(runDir, "metrics.jsonl")
  const stepRecords: Array<ParsedStepRecord> = []
  let evalRawBpb: number | null = null
  let evalEmaBpb: number | null = null
  let step0LossFromMetrics: number | null = null
  let exitCodeFromMetrics: number | null = null
  let spotPreemptedFromMetrics = false
  let gcsSyncedAtMsFromMetrics: number | null = null
  let gcsSyncedStepFromMetrics: number | null = null
  let sawNonFiniteMetricToken = false
  let malformedMetricLines = 0

  if (fs.existsSync(metricsPath)) {
    const lines = fs
      .readFileSync(metricsPath, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0)

    for (const line of lines) {
      if (ANY_RAW_NONFINITE_TOKEN_RE.test(line)) {
        sawNonFiniteMetricToken = true
      }
      const sanitizedLine = line.replace(
        RAW_NONFINITE_JSON_VALUE_RE,
        `$1"${NONFINITE_SENTINEL}"`
      )
      let parsedRow: unknown
      try {
        parsedRow = JSON.parse(sanitizedLine)
      } catch {
        malformedMetricLines += 1
        continue
      }
      if (typeof parsedRow !== "object" || parsedRow === null || Array.isArray(parsedRow)) {
        malformedMetricLines += 1
        continue
      }
      const row = parsedRow as Record<string, unknown>

      const ev = row["event"]
      const parsedStep0Loss = metricNumOrNull(row["step0Loss"])
      if (parsedStep0Loss !== null) {
        if (!Number.isFinite(parsedStep0Loss)) sawNonFiniteMetricToken = true
        else step0LossFromMetrics = parsedStep0Loss
      }
      if (typeof row["exitCode"] === "number" && Number.isFinite(row["exitCode"])) {
        exitCodeFromMetrics = row["exitCode"]
      } else if (typeof row["exit_code"] === "number" && Number.isFinite(row["exit_code"])) {
        exitCodeFromMetrics = row["exit_code"]
      }
      if (
        row["spotPreempted"] === true ||
        row["spot_preempted"] === true ||
        ev === "spot_preemption" ||
        row["reason"] === "spot_preemption"
      ) {
        spotPreemptedFromMetrics = true
      }

      const gcsTs = parseTimestampMs(row["gcsSyncedAt"] ?? row["gcs_synced_at"])
      if (gcsTs !== null) {
        gcsSyncedAtMsFromMetrics = gcsTs
        if (typeof row["step"] === "number" && Number.isFinite(row["step"])) {
          gcsSyncedStepFromMetrics = row["step"]
        }
      }
      if (ev === "checkpoint_sync") {
        const syncTs = parseTimestampMs(row["timestamp"] ?? row["ts"])
        if (syncTs !== null) gcsSyncedAtMsFromMetrics = syncTs
        if (typeof row["step"] === "number" && Number.isFinite(row["step"])) {
          gcsSyncedStepFromMetrics = row["step"]
        }
        continue
      }
      if (ev === "exit" || ev === "spot_preemption") {
        continue
      }
      if (ev === "eval") {
        const rBpb = metricNumOrNull(row["rawBpb"])
        const rNll = metricNumOrNull(row["rawCode1kNll"])
        const rBpc = metricNumOrNull(row["code1kBpc"])
        const cNll = metricNumOrNull(row["code1kNll"])
        const eBpb = metricNumOrNull(row["emaBpb"])
        const eNll = metricNumOrNull(row["emaCode1kNll"])

        const chosenRaw =
          rBpb ??
          (rNll !== null ? rNll * natsToBpb : null) ??
          rBpc ??
          (cNll !== null ? cNll * natsToBpb : null)
        const chosenEma = eBpb ?? (eNll !== null ? eNll * natsToBpb : null)

        if (chosenRaw !== null) {
          if (!Number.isFinite(chosenRaw)) sawNonFiniteMetricToken = true
          else evalRawBpb = chosenRaw
        }
        if (chosenEma !== null) {
          if (!Number.isFinite(chosenEma)) sawNonFiniteMetricToken = true
          else evalEmaBpb = chosenEma
        }
        continue
      }

      if (typeof row["step"] !== "number" || !Number.isFinite(row["step"])) continue

      const rawLoss = metricNumOrNull(row["loss"] ?? row["rawLoss"] ?? row["raw_loss"])
      const emaLoss = metricNumOrNull(row["emaLoss"] ?? row["ema_loss"])
      const rawBpbDirect = metricNumOrNull(row["rawBpb"] ?? row["raw_bpb"])
      const emaBpbDirect = metricNumOrNull(row["emaBpb"] ?? row["ema_bpb"])

      const rawBpb =
        rawBpbDirect ?? (rawLoss !== null ? rawLoss * natsToBpb : null)
      const emaBpb =
        emaBpbDirect ?? (emaLoss !== null ? emaLoss * natsToBpb : null)

      if (
        row["step"] === 0 &&
        rawLoss !== null &&
        Number.isFinite(rawLoss) &&
        step0LossFromMetrics === null
      ) {
        step0LossFromMetrics = rawLoss
      }

      const gradNorm = metricNumOrNull(row["gradNorm"] ?? row["grad_norm"])
      const stepMs = numOrNull(row["stepMs"] ?? row["step_ms"])
      const tokensPerSec = numOrNull(row["tokensPerSec"] ?? row["tokens_per_sec"])
      const skippedVal = row["skippedSteps"] ?? row["skipped_steps"]
      const skippedSteps = typeof skippedVal === "number" ? skippedVal : 0
      const timestampMs = parseTimestampMs(
        row["timestamp"] ?? row["ts"] ?? row["timestampMs"]
      )
      const elapsedSec = numOrNull(row["elapsedSec"] ?? row["elapsed_sec"])
      const achievedExplicit = numOrNull(
        row["achievedStepTokens"] ?? row["achieved_step_tokens"]
      )
      const capacityExplicit = numOrNull(
        row["wallClockCapacity"] ?? row["wall_clock_capacity"]
      )
      const hostStepMsList = extractNumberArray(
        row["hostStepMs"] ?? row["host_step_ms"] ?? row["replicaStepMs"]
      )
      const stragglerSkewExplicit = numOrNull(
        row["stragglerSkewRatio"] ?? row["straggler_skew_ratio"]
      )

      stepRecords.push({
        step: row["step"],
        tokensBillion: numOrNull(row["tokensBillion"] ?? row["tokens_billion"]),
        rawBpb,
        emaBpb,
        rawLoss,
        emaLoss,
        gradNorm,
        stepMs,
        tokensPerSec,
        skippedSteps,
        timestampMs,
        elapsedSec,
        achievedStepTokensExplicit: achievedExplicit,
        wallClockCapacityExplicit: capacityExplicit,
        hostStepMsList,
        stragglerSkewExplicit
      })
    }
  }

  const downCodes = new Set<ZealotHealthAnomalyCode>()
  const degradedCodes = new Set<ZealotHealthAnomalyCode>()
  const notesParts: Array<string> = []

  const exitCode = hostStatus?.exitCode ?? exitCodeFromMetrics ?? null
  const spotPreempted =
    exitCode === 130 ||
    hostStatus?.spotPreempted === true ||
    spotPreemptedFromMetrics

  if (stepRecords.length === 0) {
    downCodes.add("missing_or_empty_metrics")
    notesParts.push("metrics.jsonl missing or contains 0 step records")
  }
  if (malformedMetricLines > 0) {
    notesParts.push(`${malformedMetricLines} malformed or non-object JSONL line(s) skipped`)
  }

  const latest = stepRecords.length > 0 ? stepRecords[stepRecords.length - 1]! : null
  const first = stepRecords.length > 0 ? stepRecords[0]! : null
  const latestStep = latest?.step ?? 0
  const totalSteps = cfg.totalSteps ?? null
  const progressPct =
    totalSteps !== null && totalSteps > 0 ? (latestStep / totalSteps) * 100 : null
  const tokensProcessedBillion =
    latest?.tokensBillion ?? (latestStep * tokensPerStep) * 1e-9

  // Non-finite loss / gradNorm check (covers both disk raw/quoted NaN/Inf and in-memory numbers)
  const hasNonFinite =
    sawNonFiniteMetricToken ||
    stepRecords.some(
      (r) =>
        (r.rawLoss !== null && !Number.isFinite(r.rawLoss)) ||
        (r.emaLoss !== null && !Number.isFinite(r.emaLoss)) ||
        (r.rawBpb !== null && !Number.isFinite(r.rawBpb)) ||
        (r.emaBpb !== null && !Number.isFinite(r.emaBpb)) ||
        (r.gradNorm !== null && !Number.isFinite(r.gradNorm))
    )
  if (hasNonFinite) {
    downCodes.add("non_finite_loss_or_grad")
    notesParts.push("Non-finite NaN/Inf loss or grad_norm detected")
  }

  const rawBpb = finiteOrNull(evalRawBpb ?? latest?.rawBpb ?? null)
  const emaBpb = finiteOrNull(evalEmaBpb ?? latest?.emaBpb ?? null)
  const rawEmaDeltaBpb =
    rawBpb !== null && emaBpb !== null ? rawBpb - emaBpb : null

  // Exit code & Spot preemption check
  const runFinishedCleanly =
    totalSteps !== null && latestStep >= totalSteps && (exitCode === null || exitCode === 0)

  if (spotPreempted) {
    downCodes.add("spot_preempted_exit_130")
    notesParts.push("Spot TPU maintenance preemption detected (exit 130)")
  } else if (exitCode !== null && exitCode !== 0) {
    downCodes.add("process_exited_nonzero")
    notesParts.push(`Trainer process exited with fatal code ${exitCode}`)
  } else if (hostStatus?.alive === false && !runFinishedCleanly) {
    downCodes.add("host_unreachable")
    notesParts.push("PJRT host reported alive=false before schedule completion")
  }

  // Heartbeat staleness check when training is still in progress
  const lastHeartbeatMs =
    parseTimestampMs(hostStatus?.lastHeartbeatAt) ??
    latest?.timestampMs ??
    (fs.existsSync(metricsPath) && options.nowMs === undefined
      ? fs.statSync(metricsPath).mtimeMs
      : null)
  if (
    !runFinishedCleanly &&
    !spotPreempted &&
    lastHeartbeatMs !== null &&
    (nowMs - lastHeartbeatMs) / 1000 > downStaleSec
  ) {
    downCodes.add("metrics_heartbeat_stalled")
    notesParts.push(
      `Step telemetry stalled for ${((nowMs - lastHeartbeatMs) / 1000).toFixed(0)}s (> ${downStaleSec}s)`
    )
  }

  // Exact Goodput Calculation: `achieved_step_tokens / wall_clock_capacity`
  const finiteStepMs = stepRecords
    .map((r) => r.stepMs)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0)
  const meanStepMs =
    finiteStepMs.length > 0
      ? finiteStepMs.reduce((a, b) => a + b, 0) / finiteStepMs.length
      : null
  const finiteTokPerSec = stepRecords
    .map((r) => r.tokensPerSec)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0)
  const latestTokPerSec =
    latest?.tokensPerSec ??
    (meanStepMs !== null && meanStepMs > 0 ? (tokensPerStep * 1000) / meanStepMs : null)

  let achievedStepTokens = 0
  let wallClockCapacityTokens = 0

  if (
    latest &&
    latest.achievedStepTokensExplicit !== null &&
    latest.wallClockCapacityExplicit !== null &&
    latest.wallClockCapacityExplicit > 0
  ) {
    achievedStepTokens = latest.achievedStepTokensExplicit
    wallClockCapacityTokens = latest.wallClockCapacityExplicit
  } else if (latest && first) {
    const capacityTokPerSec =
      cfg.wallClockCapacityTokensPerSec ??
      cfg.peakTokensPerSec ??
      (cfg.targetStepMs && cfg.targetStepMs > 0
        ? (tokensPerStep * 1000) / cfg.targetStepMs
        : cfg.idealStepMs && cfg.idealStepMs > 0
          ? (tokensPerStep * 1000) / cfg.idealStepMs
          : finiteTokPerSec.length > 0
            ? Math.max(...finiteTokPerSec)
            : (latestTokPerSec ?? tokensPerStep))

    const runStartMs = parseTimestampMs(cfg.runStartedAt)
    if (latest.elapsedSec !== null && latest.elapsedSec > 0) {
      const effectiveSteps = Math.max(0, latest.step - latest.skippedSteps)
      achievedStepTokens = effectiveSteps * tokensPerStep
      wallClockCapacityTokens = latest.elapsedSec * capacityTokPerSec
    } else if (runStartMs !== null && latest.timestampMs !== null && latest.timestampMs > runStartMs) {
      const wallSec = (latest.timestampMs - runStartMs) / 1000
      const effectiveSteps = Math.max(0, latest.step - latest.skippedSteps)
      achievedStepTokens = effectiveSteps * tokensPerStep
      wallClockCapacityTokens = wallSec * capacityTokPerSec
    } else if (
      stepRecords.length >= 2 &&
      first.timestampMs !== null &&
      latest.timestampMs !== null &&
      latest.timestampMs > first.timestampMs &&
      latest.step > first.step
    ) {
      const deltaSteps = latest.step - first.step
      const deltaSkips = Math.max(0, latest.skippedSteps - first.skippedSteps)
      const effectiveSteps = Math.max(0, deltaSteps - deltaSkips)
      const wallSec = (latest.timestampMs - first.timestampMs) / 1000
      achievedStepTokens = effectiveSteps * tokensPerStep
      wallClockCapacityTokens = wallSec * capacityTokPerSec
    } else {
      // Derive exact wall clock across recorded step intervals
      let wallSec = 0
      let prevStep = 0
      for (const rec of stepRecords) {
        const dSteps = Math.max(0, rec.step - prevStep)
        const ms = rec.stepMs ?? meanStepMs ?? 0
        wallSec += (dSteps * ms) / 1000
        prevStep = rec.step
      }
      const effectiveSteps = Math.max(0, latest.step - latest.skippedSteps)
      achievedStepTokens = effectiveSteps * tokensPerStep
      wallClockCapacityTokens = wallSec > 0 ? wallSec * capacityTokPerSec : achievedStepTokens
    }
  }

  const goodputRatio =
    wallClockCapacityTokens > 0 ? achievedStepTokens / wallClockCapacityTokens : 0
  const goodputPct = goodputRatio * 100
  const targetGoodputPct = targetGoodputRatio * 100

  if (stepRecords.length > 0 && goodputRatio + 1e-9 < targetGoodputRatio) {
    degradedCodes.add("low_goodput")
    notesParts.push(
      `Goodput ${goodputPct.toFixed(2)}% below ${targetGoodputPct.toFixed(2)}% target`
    )
  }

  // Stability checks: grad_norm z-score, skipped_steps delta, raw/ema divergence, step0Loss
  const gradNormSeries = stepRecords
    .map((r) => r.gradNorm)
    .filter((g): g is number => g !== null)
  const maxGradNormZScore = computeMaxSequentialGradNormZScore(gradNormSeries)
  const latestGradNorm = finiteOrNull(latest?.gradNorm ?? null)

  if (maxGradNormZScore >= gradSpikeZThreshold) {
    degradedCodes.add("grad_norm_spike")
    notesParts.push(
      `Gradient norm z-score spike z=${maxGradNormZScore.toFixed(2)} >= ${gradSpikeZThreshold.toFixed(2)}`
    )
  }

  const totalSkippedSteps = latest?.skippedSteps ?? 0
  const skippedStepsDelta =
    latest && first ? Math.max(0, latest.skippedSteps - first.skippedSteps) : totalSkippedSteps
  if (skippedStepsDelta > maxHealthySkippedDelta || (stepRecords.length === 1 && totalSkippedSteps > maxHealthySkippedDelta)) {
    degradedCodes.add("skipped_steps_elevated")
    notesParts.push(
      `SkipStep triggered (+${skippedStepsDelta} skipped steps in window, total=${totalSkippedSteps})`
    )
  }

  if (
    rawEmaDeltaBpb !== null &&
    Number.isFinite(rawEmaDeltaBpb) &&
    Math.abs(rawEmaDeltaBpb) > maxRawEmaDivergenceBpb
  ) {
    degradedCodes.add("raw_ema_divergence")
    notesParts.push(
      `raw vs ema BPB divergence ${Math.abs(rawEmaDeltaBpb).toFixed(4)} > ${maxRawEmaDivergenceBpb.toFixed(4)}`
    )
  }

  const step0Loss = preflight?.step0Loss ?? step0LossFromMetrics
  const expectedRef = preflight?.expectedLnVocab ?? expectedStep0Loss
  const step0LossOk =
    step0Loss === null ||
    (Number.isFinite(step0Loss) && Math.abs(step0Loss - expectedRef) <= step0LossTolerance)
  if (!step0LossOk) {
    degradedCodes.add("step0_loss_anomaly")
    notesParts.push(
      `step0Loss=${String(step0Loss)} drifted from ln(V)=${expectedRef.toFixed(4)} (> +- ${step0LossTolerance})`
    )
  }

  // Multi-host straggler skew
  const hostMsFromStatus = extractNumberArray(hostStatus?.hostStepMs)
  const latestHostMs =
    hostMsFromStatus.length > 0 ? hostMsFromStatus : (latest?.hostStepMsList ?? [])
  const stragglerSkewRatio =
    hostStatus?.stragglerSkewRatio ??
    latest?.stragglerSkewExplicit ??
    computeStragglerSkew(latestHostMs)
  if (stragglerSkewRatio > maxStragglerSkew) {
    degradedCodes.add("multihost_straggler_skew")
    notesParts.push(
      `Multi-host straggler skew ${stragglerSkewRatio.toFixed(3)}x > ${maxStragglerSkew.toFixed(2)}x`
    )
  }

  // GCS checkpoint sync timestamp check
  const gcsLastSyncedMs =
    parseTimestampMs(gcsSyncFile?.lastSyncedAt) ?? gcsSyncedAtMsFromMetrics
  const gcsLastSyncedStep =
    gcsSyncFile?.lastSyncedStep ?? gcsSyncedStepFromMetrics ?? null
  const gcsSyncLagSec =
    gcsLastSyncedMs !== null ? Math.max(0, (nowMs - gcsLastSyncedMs) / 1000) : null
  if (!runFinishedCleanly && gcsSyncLagSec !== null && gcsSyncLagSec > maxGcsSyncLagSec) {
    degradedCodes.add("gcs_checkpoint_sync_lag")
    notesParts.push(
      `GCS checkpoint sync lag ${gcsSyncLagSec.toFixed(0)}s > ${maxGcsSyncLagSec}s`
    )
  }

  const latestCheckpointPath = resolveLatestCheckpoint(runDir, cfg)
  let autoResumeTriggered = false
  let autoResumeDetail: string | null = null

  if (spotPreempted && options.autoResumePreempted === true) {
    if (!latestCheckpointPath) {
      autoResumeDetail =
        "Auto-resume refused: no verified local checkpoint directory found"
      notesParts.push(autoResumeDetail)
    } else {
      const compileCacheDir = cfg.compileCacheDir ?? null
      if (options.resumeExecutor) {
        const outcome = options.resumeExecutor({
          runDir,
          checkpointPath: latestCheckpointPath,
          compileCacheDir
        })
        autoResumeTriggered = outcome.ok
        autoResumeDetail = outcome.detail
        notesParts.push(`Auto-resume (${outcome.ok ? "ok" : "failed"}): ${outcome.detail}`)
      } else {
        const cmd = options.resumeCommandOverride ?? cfg.resumeCommand
        if (cmd && cmd.length > 0) {
          const [bin, ...baseArgs] = cmd
          const resumeArgs = [...baseArgs, "--resume-ckpt", latestCheckpointPath]
          if (compileCacheDir) {
            resumeArgs.push("--compile-cache-dir", compileCacheDir)
          }
          const res = spawnSync(bin!, resumeArgs, {
            encoding: "utf8",
            timeout: options.resumeTimeoutMs ?? 60_000,
            env: {
              ...process.env,
              SSH_CONNECTION: "1",
              CLOUDSDK_ACTIVE_CONFIG_NAME:
                process.env.CLOUDSDK_ACTIVE_CONFIG_NAME ?? "tpu-ops"
            }
          })
          autoResumeTriggered = res.status === 0
          autoResumeDetail = autoResumeTriggered
            ? `Resumed cleanly from ${path.basename(latestCheckpointPath)}`
            : `Resume command exited ${String(res.status)}: ${(res.stderr || res.stdout).trim().slice(0, 120)}`
          notesParts.push(autoResumeDetail)
        } else {
          autoResumeTriggered = true
          autoResumeDetail = `Verified checkpoint ${path.basename(latestCheckpointPath)} ready for PJRT cached resume (no --resume-cmd configured)`
          notesParts.push(autoResumeDetail)
        }
      }
    }
  } else if (spotPreempted && latestCheckpointPath) {
    notesParts.push(
      `Ready to resume from ${path.basename(latestCheckpointPath)} (pass --auto-resume-preempted to auto-recover)`
    )
  }

  const health: ZealotClusterHealth =
    downCodes.size > 0 ? "Down" : degradedCodes.size > 0 ? "Degraded" : "Healthy"
  const anomalyCodes: ReadonlyArray<ZealotHealthAnomalyCode> = [
    ...downCodes,
    ...degradedCodes
  ]

  if (notesParts.length === 0) {
    const syncNote =
      gcsLastSyncedStep !== null
        ? `; GCS synced at step ${gcsLastSyncedStep}`
        : latestCheckpointPath
          ? `; latest checkpoint ${path.basename(latestCheckpointPath)}`
          : ""
    notesParts.push(
      `All PJRT replicas nominal (skew=${stragglerSkewRatio.toFixed(2)}x)${syncNote}.`
    )
  }

  const stepStr =
    totalSteps !== null && progressPct !== null
      ? `${latestStep} / ${totalSteps} (${progressPct.toFixed(2)}% WSD · ${tokensProcessedBillion.toFixed(3)}B tokens)`
      : `${latestStep} (${tokensProcessedBillion.toFixed(3)}B tokens)`
  const progressBpbStr =
    rawBpb !== null || emaBpb !== null
      ? `raw=${rawBpb !== null ? rawBpb.toFixed(6) : "n/a"} BPB · ema=${emaBpb !== null ? emaBpb.toFixed(6) : "n/a"} BPB${rawEmaDeltaBpb !== null ? ` (delta=${rawEmaDeltaBpb >= 0 ? "+" : ""}${rawEmaDeltaBpb.toFixed(6)} BPB)` : ""}`
      : "n/a"
  const stabilityStr =
    `grad_norm=${latestGradNorm !== null ? latestGradNorm.toFixed(4) : "n/a"} ` +
    `(max_z=${maxGradNormZScore.toFixed(2)}) · ` +
    `skipped_steps=${totalSkippedSteps} (+${skippedStepsDelta}) · ` +
    `step0Loss=${step0Loss !== null ? step0Loss.toFixed(4) : "n/a"} (${step0LossOk ? "ok" : "anomaly"})`
  const throughputStr =
    `${latestTokPerSec !== null ? Math.round(latestTokPerSec).toLocaleString("en-US") : "0"} tok/s · ` +
    `step=${meanStepMs !== null ? meanStepMs.toFixed(2) : "n/a"} ms · ` +
    `goodput=${goodputPct.toFixed(2)}% (target >= ${targetGoodputPct.toFixed(2)}%)`

  const blockLines = [
    `## ${checkedAt} — Check-In (\`${health}\`)`,
    `- **Step**: \`${stepStr}\``,
    `- **Health**: \`${health}\``,
    `- **Progress: raw/ema BPB**: \`${progressBpbStr}\``,
    `- **Stability**: \`${stabilityStr}\``,
    `- **Throughput/Goodput**: \`${throughputStr}\``,
    `- **Notes**: ${notesParts.join("; ")}`
  ]
  const statusEntryMarkdown = `${blockLines.join("\n")}\n`

  fs.mkdirSync(runDir, { recursive: true })
  const fileExists = fs.existsSync(statusFilePath)
  const prefix = !fileExists
    ? `# Zealot Pretraining Status (${cfg.runId ?? path.basename(runDir)})\n\n`
    : "\n"
  fs.appendFileSync(statusFilePath, `${prefix}${statusEntryMarkdown}`, "utf8")

  if (options.syncProjectJsonPath && fs.existsSync(options.syncProjectJsonPath)) {
    const proj = JSON.parse(
      fs.readFileSync(options.syncProjectJsonPath, "utf8")
    ) as Record<string, unknown>
    const updated = {
      ...proj,
      latestPretrainMonitor: {
        checkedAt,
        health,
        latestStep,
        totalSteps,
        rawBpb,
        emaBpb,
        goodputPct: Number(goodputPct.toFixed(4)),
        anomalyCodes
      }
    }
    fs.writeFileSync(
      options.syncProjectJsonPath,
      `${JSON.stringify(updated, null, 2)}\n`,
      "utf8"
    )
  }

  return {
    runDir,
    statusFilePath,
    checkedAt,
    health,
    anomalyCodes,
    latestStep,
    totalSteps,
    progressPct,
    tokensProcessedBillion,
    rawBpb,
    emaBpb,
    rawEmaDeltaBpb,
    latestGradNorm,
    maxGradNormZScore,
    totalSkippedSteps,
    skippedStepsDelta,
    step0Loss,
    expectedStep0Loss: expectedRef,
    step0LossOk,
    meanStepMs,
    tokensPerSec: latestTokPerSec,
    achievedStepTokens,
    wallClockCapacityTokens,
    goodputRatio,
    goodputPct,
    targetGoodputPct,
    stragglerSkewRatio,
    exitCode,
    spotPreempted,
    gcsLastSyncedStep,
    gcsSyncLagSec,
    latestCheckpointPath,
    autoResumeTriggered,
    autoResumeDetail,
    statusEntryMarkdown
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) {
  const argv = process.argv.slice(2)
  let runDir: string | undefined
  let autoResumePreempted = false
  let syncProjectJsonPath: string | undefined
  let hostStatusPath: string | undefined
  let resumeCmd: Array<string> | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (isForbiddenPollingCliArg(arg)) {
      process.stderr.write(
        "ERROR: monitor-zealot-run.ts is strictly one-shot (zero polling loops). Invoke periodically via /schedule.\n"
      )
      process.exit(2)
    } else if ((arg === "--run-dir" || arg === "-d") && argv[i + 1]) {
      runDir = path.resolve(argv[++i]!)
    } else if (arg === "--auto-resume-preempted") {
      autoResumePreempted = true
    } else if (arg === "--sync-project-json" && argv[i + 1]) {
      syncProjectJsonPath = path.resolve(argv[++i]!)
    } else if (arg === "--host-status" && argv[i + 1]) {
      hostStatusPath = path.resolve(argv[++i]!)
    } else if (arg === "--resume-cmd" && argv[i + 1]) {
      resumeCmd = argv[++i]!.split(" ").filter((s) => s.length > 0)
    } else if (!arg.startsWith("-") && !runDir) {
      runDir = path.resolve(arg)
    }
  }

  if (!runDir) {
    process.stderr.write(
      "Usage: monitor-zealot-run.ts --run-dir <run_dir> [--auto-resume-preempted] [--resume-cmd '<bin args>'] [--host-status <path>] [--sync-project-json <path>]\n"
    )
    process.exit(2)
  }

  const report = monitorZealotRun({
    runDir,
    autoResumePreempted,
    resumeCommandOverride: resumeCmd,
    syncProjectJsonPath,
    hostStatusPath
  })
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  process.exit(report.health === "Down" && !report.autoResumeTriggered ? 1 : 0)
}
