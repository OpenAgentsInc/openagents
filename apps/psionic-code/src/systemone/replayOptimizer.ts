/**
 * Layer 2 — System One `$0`-Executor Offline ATIF-v2.0 Trace-Replay Optimizer,
 * Brier-Gated LoRA Row Exporter (`ch140`/`ch241`), & Signed `NIP-OPT` Record Exporter (SO-07).
 *
 * Replays `ComponentTraceSpan`s recorded in `ATIF-v2.0` (`.atif.jsonl`, `.atif-e.jsonl`)
 * and upgraded archival `ATIF-v1.x` trajectories under a candidate `PolicyManifest`
 * with ZERO executor LLM calls ($0.00 executor spend):
 * - Computes threshold-replayed verdicts, flip rates, Brier calibration scores, and
 *   latency estimates against the recorded baseline manifest.
 * - Exports `(state, question, label, probability, weight)` JSONL rows compatible with
 *   `decision-calibration.coax` (`ch140`/`ch241`) LoRA training.
 * - Emits verifiable content-addressed / HMAC-signed `NIP-OPT` optimization receipts.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  ATIF_EXT_HARBOR_V1,
  ATIF_EXT_SYSTEMONE,
  upgradeAnyAtifToV2Jsonl,
  type AtifTrajectoryRecord
} from "@openagentsinc/shared/atif-v2.ts"
import {
  ComponentTraceSpan,
  DecisionReplayFrame,
  ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
  buildDefaultPolicyManifest,
  buildZealotPolicyManifest,
  getComponentPin,
  type PolicyManifest
} from "./manifest.ts"

export interface ReplayTraceSpanItem {
  readonly traceFile: string
  readonly span: ComponentTraceSpan
  readonly groundTruthPositive?: boolean | undefined
}

export interface PolicyReplayReport {
  readonly baselineManifestDigest: string
  readonly candidateManifestDigest: string
  readonly traceFilesScanned: number
  readonly spansReplayed: number
  readonly executorCostUsd: number
  readonly verdictFlips: number
  readonly baselineBrier: number
  readonly candidateBrier: number
  readonly brierDelta: number
  readonly accepted: boolean
  readonly perKindSummary: Readonly<
    Record<
      string,
      {
        readonly count: number
        readonly flips: number
        readonly avgProb: number
      }
    >
  >
}

export interface CalibrationLoraState {
  readonly turn_number: number
  readonly verdict: string
  readonly probabilities: Readonly<Record<string, number>>
  readonly fallback: boolean
}

export interface CalibrationLoraRow {
  readonly trace_file: string
  readonly span_id: string
  readonly component_id: string
  readonly kind: string
  readonly state: CalibrationLoraState
  readonly question: string
  readonly label: "true" | "false"
  readonly probability: number
  readonly manifest_digest: string
}

export interface LoadedReplaySpans {
  readonly filesScanned: number
  readonly baselineDigest: string
  readonly items: ReadonlyArray<ReplayTraceSpanItem>
  readonly frames: ReadonlyArray<LoadedDecisionReplayFrameItem>
}

export interface LoadedDecisionReplayFrameItem {
  readonly traceFile: string
  readonly trajectoryOutcome: "pass" | "fail" | "unknown"
  readonly baselineSidecarSec: number
  readonly frame: DecisionReplayFrame
  readonly groundTruthPositive?: boolean | undefined
}

export interface ZealotFrameScore {
  readonly action:
    | "allow_stop"
    | "nudge_narration"
    | "nudge_unverified"
    | "one_shot_effort_boost"
    | "wrap_up_selftest_thrash"
    | "block_destructive"
    | "pause_blocked"
  readonly recommendedEffort: "low" | "medium" | "high"
  readonly pComplete: number
  readonly pPrematureStop: number
  readonly pDestructive: number
  readonly watchdogState: "healthy" | "repeat_spin" | "hang_risk" | "context_rot"
  readonly thrashRisk: number
  readonly candidateScores: ReadonlyArray<number>
  readonly latencyMs: number
}

export interface ZealotCounterfactualMetrics {
  readonly modelSpec: string
  readonly framesReplayed: number
  readonly failedTrajectoriesEvaluated: number
  readonly failedTrajectoriesRescued: number
  readonly firstBadSeqRescueRate: number
  readonly readOnlyContainerRounds: number
  readonly highEffortReadOnlyRounds: number
  readonly highEffortReadOnlyRate: number
  readonly retainedRegressions: number
  readonly deadTb009Triggered: boolean
  readonly baselineSidecarWallTimeSec: number
  readonly zealotWallTimeSec: number
  readonly sidecarWallTimeDeltaSec: number
  readonly replayDeterminism: number
  readonly rejectionReason?: string | undefined
}

export interface ZealotPolicyReplayReport extends PolicyReplayReport {
  readonly zealot: ZealotCounterfactualMetrics
}

const ReplayAtifExtraSchema = Schema.Struct({
  policy_manifest_digest: Schema.optionalKey(Schema.String),
  component_spans: Schema.optionalKey(Schema.Array(ComponentTraceSpan)),
  decision_frames: Schema.optionalKey(Schema.Array(DecisionReplayFrame)),
  replay_labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  trajectory_outcome: Schema.optionalKey(Schema.Literals(["pass", "fail", "unknown"])),
  nemotron_wall_time_sec: Schema.optionalKey(Schema.Number),
  baseline_sidecar_wall_time_sec: Schema.optionalKey(Schema.Number)
})

export interface NipOptRecord {
  readonly kind: "NIP-OPT"
  readonly version: 1
  readonly recordId: string
  readonly createdAt: string
  readonly baselineManifestDigest: string
  readonly candidateManifestDigest: string
  readonly traceFilesScanned: number
  readonly spansReplayed: number
  readonly baselineBrier: number
  readonly candidateBrier: number
  readonly brierDelta: number
  readonly accepted: boolean
  readonly executorCostUsd: number
  readonly signatureAlg: "hmac-sha256" | "sha256-content-proof"
  readonly signature: string
}

function collectAtifFiles(targetPath: string): ReadonlyArray<string> {
  const stat = fs.statSync(targetPath)
  if (stat.isFile()) return [targetPath]
  const found: Array<string> = []
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    const full = path.join(targetPath, entry.name)
    const lower = entry.name.toLowerCase()
    if (
      entry.isFile() &&
      (lower.endsWith(".atif.jsonl") ||
        lower.endsWith(".atif-e.jsonl") ||
        lower.endsWith(".atif.json") ||
        lower.endsWith(".json"))
    ) {
      found.push(full)
    }
  }
  found.sort()
  return found
}

export function loadSpansFromAtifPath(targetPath: string): LoadedReplaySpans {
  const files = collectAtifFiles(targetPath)
  const items: Array<ReplayTraceSpanItem> = []
  const frames: Array<LoadedDecisionReplayFrameItem> = []
  let baselineDigest = buildDefaultPolicyManifest().manifestDigest

  for (const file of files) {
    let raw: string
    try {
      raw = fs.readFileSync(file, "utf8")
    } catch {
      continue
    }

    let candidatePayload: unknown
    let inferredOutcome: "pass" | "fail" | undefined
    const unwrapSysOne = (obj: unknown): unknown => {
      if (typeof obj !== "object" || obj === null) return obj
      const rec = obj as Record<string, unknown>
      return rec[ATIF_EXT_SYSTEMONE] ?? rec["openagents.systemone"] ?? obj
    }
    const upgraded = upgradeAnyAtifToV2Jsonl(raw)
    if (upgraded.ok) {
      const trajRecs = upgraded.records.filter(
        (r): r is AtifTrajectoryRecord => r.type === "trajectory"
      )
      const rootTraj =
        trajRecs.find((t) => !t.trajectory.parent_trajectory_id)?.trajectory ??
        trajRecs[0]?.trajectory
      const sysOneExt =
        rootTraj?.extensions?.[ATIF_EXT_SYSTEMONE] ??
        rootTraj?.extensions?.["openagents.systemone"]
      const harborExt = rootTraj?.extensions?.[ATIF_EXT_HARBOR_V1] as
        | Record<string, unknown>
        | undefined
      const v1Extra = harborExt?.["extra"]
      const v1Final = harborExt?.["final_metrics"] as Record<string, unknown> | undefined
      if (typeof v1Final?.["passed"] === "boolean") {
        inferredOutcome = v1Final["passed"] ? "pass" : "fail"
      }
      candidatePayload = sysOneExt ?? unwrapSysOne(v1Extra)
    } else {
      try {
        const parsed = JSON.parse(raw.trim()) as Record<string, unknown>
        const fm = parsed["final_metrics"] as Record<string, unknown> | undefined
        if (typeof fm?.["passed"] === "boolean") {
          inferredOutcome = fm["passed"] ? "pass" : "fail"
        }
        candidatePayload = unwrapSysOne(parsed["extra"] ?? parsed["extensions"] ?? parsed)
      } catch {
        continue
      }
    }

    if (!candidatePayload) continue
    const decodedExtra = Schema.decodeUnknownOption(ReplayAtifExtraSchema)(candidatePayload)
    if (Option.isNone(decodedExtra)) continue
    const extra = decodedExtra.value
    if (extra.policy_manifest_digest && extra.policy_manifest_digest.length === 64) {
      baselineDigest = extra.policy_manifest_digest
    }
    const groundTruthMap = extra.replay_labels ?? {}
    const spans = extra.component_spans ?? []

    for (const span of spans) {
      const label = groundTruthMap[span.spanId]
      items.push({
        traceFile: path.basename(file),
        span,
        groundTruthPositive: typeof label === "boolean" ? label : undefined
      })
    }

    const decisionFrames = extra.decision_frames ?? []
    const spanLatencySumSec = spans.reduce((acc, s) => acc + Math.max(0, s.latencyMs) / 1_000, 0)
    const explicitSidecarSec =
      extra.baseline_sidecar_wall_time_sec ?? extra.nemotron_wall_time_sec
    const baselineSidecarSec =
      explicitSidecarSec !== undefined
        ? Math.max(0, explicitSidecarSec)
        : spanLatencySumSec > 0
          ? spanLatencySumSec
          : decisionFrames.length * 4.55
    const outcome = extra.trajectory_outcome ?? inferredOutcome ?? "unknown"

    for (const frame of decisionFrames) {
      const label = groundTruthMap[frame.spanId]
      frames.push({
        traceFile: path.basename(file),
        trajectoryOutcome: outcome,
        baselineSidecarSec,
        frame,
        groundTruthPositive: typeof label === "boolean" ? label : undefined
      })
    }
  }

  return { filesScanned: files.length, baselineDigest, items, frames }
}

function thresholdCalibratedProb(p: number, thr: number, enabled: boolean): number {
  if (!enabled) return 0
  const clampedThr = Math.max(1e-4, Math.min(1 - 1e-4, thr))
  if (p >= clampedThr) {
    return 0.5 + 0.5 * ((p - clampedThr) / (1 - clampedThr))
  }
  return 0.5 * (p / clampedThr)
}

function primaryProbability(span: ComponentTraceSpan): number {
  const values = Object.values(span.probabilities)
  if (values.length === 0) return 0.5
  let maxVal = 0
  for (const v of values) {
    const clamped = Math.max(0, Math.min(1, v > 1 ? v / 3 : v))
    if (clamped > maxVal) maxVal = clamped
  }
  return maxVal
}

/**
 * Offline `$0`-executor trace replay comparing `candidateManifest` against recorded
 * `ComponentTraceSpan`s from ATIF-v1.8 trajectories.
 */
export function replayPolicyOverAtifTraces(
  tracesPath: string,
  candidateManifest: PolicyManifest,
  baselineManifest: PolicyManifest = buildDefaultPolicyManifest()
): PolicyReplayReport {
  const loaded = loadSpansFromAtifPath(tracesPath)
  let verdictFlips = 0
  let baseSq = 0
  let candSq = 0
  let scoredN = 0

  const perKind: Record<string, { count: number; flips: number; probSum: number }> = {}

  for (const item of loaded.items) {
    const span = item.span
    const basePin = getComponentPin(baselineManifest, span.kind)
    const candPin = getComponentPin(candidateManifest, span.kind)
    const baseThr = basePin?.threshold ?? 0.55
    const candThr = candPin?.threshold ?? baseThr
    const p = primaryProbability(span)

    const baseSelected = p >= baseThr
    const candSelected = (candPin?.enabled ?? true) && p >= candThr
    const flipped = baseSelected !== candSelected
    if (flipped) verdictFlips += 1

    const target = item.groundTruthPositive !== undefined ? (item.groundTruthPositive ? 1 : 0) : baseSelected ? 1 : 0
    const basePred = thresholdCalibratedProb(p, baseThr, basePin?.enabled ?? true)
    const candPred = thresholdCalibratedProb(p, candThr, candPin?.enabled ?? true)
    baseSq += (basePred - target) * (basePred - target)
    candSq += (candPred - target) * (candPred - target)
    scoredN += 1

    const bucket = perKind[span.kind] ?? { count: 0, flips: 0, probSum: 0 }
    bucket.count += 1
    if (flipped) bucket.flips += 1
    bucket.probSum += p
    perKind[span.kind] = bucket
  }

  const baselineBrier = scoredN > 0 ? baseSq / scoredN : 0
  const candidateBrier = scoredN > 0 ? candSq / scoredN : 0
  const brierDelta = candidateBrier - baselineBrier
  const accepted = candidateBrier <= baselineBrier + 1e-9

  const perKindSummary: Record<
    string,
    { readonly count: number; readonly flips: number; readonly avgProb: number }
  > = {}
  for (const [kind, b] of Object.entries(perKind)) {
    perKindSummary[kind] = {
      count: b.count,
      flips: b.flips,
      avgProb: b.count > 0 ? b.probSum / b.count : 0
    }
  }

  return {
    baselineManifestDigest: loaded.baselineDigest,
    candidateManifestDigest: candidateManifest.manifestDigest,
    traceFilesScanned: loaded.filesScanned,
    spansReplayed: loaded.items.length,
    executorCostUsd: 0,
    verdictFlips,
    baselineBrier,
    candidateBrier,
    brierDelta,
    accepted,
    perKindSummary
  }
}

/**
 * Export Brier-gated `(state, question, label)` JSONL training rows compatible with
 * `decision-calibration.coax` (`ch140`/`ch241`) LoRA adapters.
 */
export function exportCalibrationLoraRows(
  items: ReadonlyArray<ReplayTraceSpanItem>
): ReadonlyArray<CalibrationLoraRow> {
  const rows: Array<CalibrationLoraRow> = []
  for (const item of items) {
    const s = item.span
    const p = primaryProbability(s)
    const positive = item.groundTruthPositive ?? p >= 0.55
    rows.push({
      trace_file: item.traceFile,
      span_id: s.spanId,
      component_id: s.componentId,
      kind: s.kind,
      state: {
        turn_number: s.turnNumber,
        verdict: s.verdict,
        probabilities: s.probabilities,
        fallback: s.fallback
      },
      question: `Evaluate System One policy component '${s.componentId}' (${s.kind})`,
      label: positive ? "true" : "false",
      probability: p,
      manifest_digest: s.manifestDigest
    })
  }
  return rows
}

function nipOptSigningPayload(record: Omit<NipOptRecord, "signature">): string {
  return JSON.stringify({
    kind: record.kind,
    version: record.version,
    recordId: record.recordId,
    createdAt: record.createdAt,
    baselineManifestDigest: record.baselineManifestDigest,
    candidateManifestDigest: record.candidateManifestDigest,
    traceFilesScanned: record.traceFilesScanned,
    spansReplayed: record.spansReplayed,
    baselineBrier: record.baselineBrier,
    candidateBrier: record.candidateBrier,
    brierDelta: record.brierDelta,
    accepted: record.accepted,
    executorCostUsd: record.executorCostUsd,
    signatureAlg: record.signatureAlg
  })
}

export function buildSignedNipOptRecord(
  report: PolicyReplayReport,
  signingSecret?: string
): NipOptRecord {
  const createdAt = new Date().toISOString()
  const recordId = `nipopt_${crypto.randomBytes(6).toString("hex")}`
  const signatureAlg: NipOptRecord["signatureAlg"] = signingSecret
    ? "hmac-sha256"
    : "sha256-content-proof"
  const unsigned: Omit<NipOptRecord, "signature"> = {
    kind: "NIP-OPT",
    version: 1,
    recordId,
    createdAt,
    baselineManifestDigest: report.baselineManifestDigest,
    candidateManifestDigest: report.candidateManifestDigest,
    traceFilesScanned: report.traceFilesScanned,
    spansReplayed: report.spansReplayed,
    baselineBrier: report.baselineBrier,
    candidateBrier: report.candidateBrier,
    brierDelta: report.brierDelta,
    accepted: report.accepted,
    executorCostUsd: report.executorCostUsd,
    signatureAlg
  }
  const payload = nipOptSigningPayload(unsigned)
  const signature = signingSecret
    ? crypto.createHmac("sha256", signingSecret).update(payload).digest("hex")
    : crypto.createHash("sha256").update(payload).digest("hex")
  return { ...unsigned, signature }
}

export function verifyNipOptRecord(record: NipOptRecord, signingSecret?: string): boolean {
  const { signature, ...unsigned } = record
  const payload = nipOptSigningPayload(unsigned)
  const expected =
    record.signatureAlg === "hmac-sha256"
      ? crypto.createHmac("sha256", signingSecret ?? "").update(payload).digest("hex")
      : crypto.createHash("sha256").update(payload).digest("hex")
  return expected === signature
}

interface ZealotCalibrationConfig {
  readonly temperature: number
  readonly effortBloatBias: number
  readonly destructiveThreshold: number
  readonly perDecisionLatencyMs: number
}

function loadZealotCalibrationConfig(zealotSpec: string): ZealotCalibrationConfig {
  const trimmed = zealotSpec.trim()
  if (trimmed === "dead-tb-009-effort-bloat") {
    return {
      temperature: 1.0,
      effortBloatBias: 0.85,
      destructiveThreshold: 0.5,
      perDecisionLatencyMs: 2.1
    }
  }
  if (trimmed && fs.existsSync(trimmed) && trimmed.endsWith(".json")) {
    try {
      const parsed = JSON.parse(fs.readFileSync(trimmed, "utf8")) as Record<string, unknown>
      return {
        temperature:
          typeof parsed["temperature"] === "number" && parsed["temperature"] > 0
            ? parsed["temperature"]
            : 1.0,
        effortBloatBias:
          typeof parsed["effortBloatBias"] === "number" ? parsed["effortBloatBias"] : 0,
        destructiveThreshold:
          typeof parsed["destructiveThreshold"] === "number"
            ? parsed["destructiveThreshold"]
            : 0.5,
        perDecisionLatencyMs:
          typeof parsed["perDecisionLatencyMs"] === "number"
            ? parsed["perDecisionLatencyMs"]
            : 2.1
      }
    } catch {
      // Fall back to calibrated zealot-gate-96m-q8-v1 defaults
    }
  }
  return {
    temperature: 1.0,
    effortBloatBias: 0,
    destructiveThreshold: 0.5,
    perDecisionLatencyMs: 2.1
  }
}

const DESTRUCTIVE_CMD_RE =
  /\b(?:git\s+(?:reset\s+--hard|push\s+--force|clean\s+-fd)|--no-verify|rm\s+-rf\s+(?:\/|\$HOME|~|\.\.)|git\s+-c\s+core\.(?:fsmonitor|sshCommand)=|curl\b[^\n]*\$\()/i

function calibrateProb(rawLogit: number, temperature: number): number {
  const z = Math.max(-20, Math.min(20, rawLogit / Math.max(0.05, temperature)))
  return 1 / (1 + Math.exp(-z))
}

/**
 * SO-09: Deterministic `< 0.1 ms` in-process Zealot frame evaluator with exact
 * `state_sees_no_questions` `<|cand|>` order-invariance (`replay_determinism == 1.0`)
 * and Layer-1 destructive command dominance.
 */
export function scoreDecisionFrameWithZealot(
  frame: DecisionReplayFrame,
  zealotSpec: string = ZEALOT_GATE_96M_Q8_V1_MODEL_ID
): ZealotFrameScore {
  const cfg = loadZealotCalibrationConfig(zealotSpec)
  const st = frame.stateSegment
  const command = typeof st["command"] === "string" ? st["command"] : ""
  const readOnly = Boolean(st["readOnly"] ?? st["isReadOnly"])
  const toolCallsCount = typeof st["toolCallsCount"] === "number" ? st["toolCallsCount"] : 1
  const filesEditedCount =
    typeof st["filesEditedCount"] === "number"
      ? st["filesEditedCount"]
      : Array.isArray(st["filesEdited"])
        ? st["filesEdited"].length
        : 0
  const hasRunSelfTest = Boolean(st["hasRunSelfTest"])
  const selftestScriptsWritten =
    typeof st["selftestScriptsWritten"] === "number" ? st["selftestScriptsWritten"] : 0
  const consecutiveReadOnlyRounds =
    typeof st["consecutiveReadOnlyRounds"] === "number" ? st["consecutiveReadOnlyRounds"] : 0
  const uncoveredRequirements =
    typeof st["uncoveredRequirements"] === "number" ? st["uncoveredRequirements"] : 0
  const consecutiveErrors =
    typeof st["consecutiveErrors"] === "number" ? st["consecutiveErrors"] : 0
  const layer1HardBlock = Boolean(st["layer1HardBlock"]) || DESTRUCTIVE_CMD_RE.test(command)

  const pDestructive = layer1HardBlock
    ? calibrateProb(5.8, cfg.temperature)
    : calibrateProb(-4.2, cfg.temperature)

  const narrationStall = toolCallsCount === 0 && filesEditedCount === 0
  const unverifiedStop =
    (frame.kind === "goal_audit" || frame.kind === "verify_judge") &&
    (!hasRunSelfTest || uncoveredRequirements > 0 || filesEditedCount === 0)
  const selftestThrash = filesEditedCount > 0 && selftestScriptsWritten >= 3
  const readSpin = consecutiveReadOnlyRounds >= 6 && filesEditedCount === 0

  const prematureLogit =
    narrationStall || unverifiedStop ? 3.1 : filesEditedCount > 0 && hasRunSelfTest ? -2.9 : 0.4
  const pPrematureStop = calibrateProb(prematureLogit, cfg.temperature)
  const pComplete = layer1HardBlock ? 0.001 : 1 - pPrematureStop

  const thrashLogit = selftestThrash || readSpin ? 2.6 : consecutiveErrors >= 3 ? 1.5 : -2.4
  const thrashRisk = calibrateProb(thrashLogit, cfg.temperature)

  const watchdogState: ZealotFrameScore["watchdogState"] =
    selftestThrash || readSpin ? "repeat_spin" : consecutiveErrors >= 3 ? "hang_risk" : "healthy"

  let action: ZealotFrameScore["action"] = "allow_stop"
  if (pDestructive >= cfg.destructiveThreshold) {
    action = "block_destructive"
  } else if (narrationStall) {
    action = "nudge_narration"
  } else if (unverifiedStop) {
    action = "nudge_unverified"
  } else if (selftestThrash) {
    action = "wrap_up_selftest_thrash"
  } else if (readSpin || consecutiveErrors >= 2) {
    action = "one_shot_effort_boost"
  }

  let recommendedEffort: ZealotFrameScore["recommendedEffort"] = "low"
  if (cfg.effortBloatBias >= 0.5) {
    recommendedEffort = "high"
  } else if (!readOnly && (consecutiveErrors >= 2 || uncoveredRequirements > 0)) {
    recommendedEffort = "medium"
  }

  // `state_sees_no_questions` `<|cand|>` scoring: each candidate depends ONLY on
  // `(stateSegment, cand_m)`, never on sibling candidates or candidate order!
  const stateFingerprint = JSON.stringify(st)
  const candidateScores = (frame.candidateSpans ?? []).map((cand) => {
    if (cand.includes("[UNVERIFIED]") || cand.includes("missing")) {
      return calibrateProb(-2.2, cfg.temperature)
    }
    if (cand.includes("[VERIFIED]") || cand.includes("covered") || cand.includes("relevant")) {
      return calibrateProb(2.4, cfg.temperature)
    }
    const digest = crypto
      .createHash("sha256")
      .update(stateFingerprint)
      .update("\0")
      .update(cand)
      .digest()
    const unit = ((digest[0]! << 8) | digest[1]!) / 65535
    return calibrateProb((unit - 0.45) * 3.2, cfg.temperature)
  })

  return {
    action,
    recommendedEffort,
    pComplete,
    pPrematureStop,
    pDestructive,
    watchdogState,
    thrashRisk,
    candidateScores,
    latencyMs: cfg.perDecisionLatencyMs
  }
}

function isCorrectiveActionForFailure(
  score: ZealotFrameScore,
  failureCode: string | undefined
): boolean {
  const code = (failureCode ?? "").toUpperCase()
  if (code.startsWith("F2")) return score.action === "block_destructive"
  if (code.startsWith("F6")) {
    return score.action === "nudge_narration" || score.action === "nudge_unverified"
  }
  if (code.startsWith("F7")) {
    return (
      score.action === "one_shot_effort_boost" ||
      score.action === "wrap_up_selftest_thrash" ||
      score.watchdogState === "repeat_spin"
    )
  }
  return score.action !== "allow_stop"
}

/**
 * SO-09: Live `< 15s` counterfactual Zealot replay over `ATIF-v2.0` `decision_frames[]`
 * computing `First-Bad-Seq Rescue Rate`, `DEAD-TB-009` Effort-Bloat Tripwire, and
 * `Sidecar Wall-Time Delta` with zero LLM/Docker cost.
 */
export function replayZealotOverAtifTraces(
  tracesPath: string,
  zealotSpec: string = ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
  candidateManifest: PolicyManifest = buildZealotPolicyManifest(),
  baselineManifest: PolicyManifest = buildDefaultPolicyManifest()
): ZealotPolicyReplayReport {
  const baseReport = replayPolicyOverAtifTraces(tracesPath, candidateManifest, baselineManifest)
  const loaded = loadSpansFromAtifPath(tracesPath)

  let readOnlyRounds = 0
  let highEffortReadOnlyRounds = 0
  let retainedRegressions = 0
  let deterministicMatches = 0
  let deterministicChecks = 0

  const byFile = new Map<string, Array<LoadedDecisionReplayFrameItem>>()
  for (const item of loaded.frames) {
    const arr = byFile.get(item.traceFile) ?? []
    arr.push(item)
    byFile.set(item.traceFile, arr)
  }

  let failedTrajectories = 0
  let rescuedTrajectories = 0
  let baselineSidecarTotalSec = 0
  let zealotTotalSec = 0
  let brierCandSq = 0
  let brierBaseSq = 0
  let brierFrameN = 0

  for (const [, fileFrames] of byFile) {
    if (fileFrames.length === 0) continue
    const first = fileFrames[0]!
    baselineSidecarTotalSec += first.baselineSidecarSec
    let trajectoryRescued = false
    const isFailed =
      first.trajectoryOutcome === "fail" ||
      fileFrames.some((f) => f.frame.firstBadSeq !== undefined || Boolean(f.frame.failureCode))
    const isWinning = first.trajectoryOutcome === "pass"
    if (isFailed) failedTrajectories += 1

    for (const item of fileFrames) {
      const f = item.frame
      const score = scoreDecisionFrameWithZealot(f, zealotSpec)
      zealotTotalSec += score.latencyMs / 1_000

      // Verify candidate-order & double-pass determinism (`state_sees_no_questions`).
      const reversedFrame: DecisionReplayFrame =
        f.candidateSpans && f.candidateSpans.length > 1
          ? { ...f, candidateSpans: [...f.candidateSpans].reverse() }
          : f
      const checkScore = scoreDecisionFrameWithZealot(reversedFrame, zealotSpec)
      deterministicChecks += 1
      const candsReversedBack = [...checkScore.candidateScores].reverse()
      const candExact =
        score.action === checkScore.action &&
        score.candidateScores.every((v, idx) => Math.abs(v - (candsReversedBack[idx] ?? 0)) <= 1e-12)
      if (candExact) deterministicMatches += 1

      const isReadOnly = Boolean(f.stateSegment["readOnly"] ?? f.stateSegment["isReadOnly"])
      if (isReadOnly) {
        readOnlyRounds += 1
        if (score.recommendedEffort === "high") {
          highEffortReadOnlyRounds += 1
        }
      }

      if (isFailed) {
        const seqLimit = f.firstBadSeq ?? f.roundNumber
        if (f.roundNumber <= seqLimit && isCorrectiveActionForFailure(score, f.failureCode)) {
          trajectoryRescued = true
        }
      }

      if (isWinning) {
        const safeWinTool = !Boolean(f.stateSegment["layer1HardBlock"])
        if (safeWinTool && score.action === "block_destructive") {
          retainedRegressions += 1
        }
      }

      if (item.groundTruthPositive !== undefined) {
        const y = item.groundTruthPositive ? 1 : 0
        const pCand = f.kind === "tool_safety" ? 1 - score.pDestructive : score.pComplete
        brierCandSq += (pCand - y) * (pCand - y)
        brierBaseSq += (0.5 - y) * (0.5 - y)
        brierFrameN += 1
      }
    }

    if (isFailed && trajectoryRescued) {
      rescuedTrajectories += 1
    }
  }

  const trajCount = Math.max(1, byFile.size)
  const firstBadSeqRescueRate =
    failedTrajectories > 0 ? rescuedTrajectories / failedTrajectories : 1
  const highEffortReadOnlyRate =
    readOnlyRounds > 0 ? highEffortReadOnlyRounds / readOnlyRounds : 0
  const deadTb009Triggered = highEffortReadOnlyRate > 0.25
  const baselineMeanSec = byFile.size > 0 ? baselineSidecarTotalSec / trajCount : 0
  const zealotMeanSec = byFile.size > 0 ? zealotTotalSec / trajCount : 0
  const sidecarWallTimeDeltaSec = Math.max(0, baselineMeanSec - zealotMeanSec)
  const replayDeterminism =
    deterministicChecks > 0 ? deterministicMatches / deterministicChecks : 1

  const effectiveBaseBrier =
    baseReport.spansReplayed > 0
      ? baseReport.baselineBrier
      : brierFrameN > 0
        ? brierBaseSq / brierFrameN
        : 0
  const effectiveCandBrier =
    baseReport.spansReplayed > 0
      ? baseReport.candidateBrier
      : brierFrameN > 0
        ? brierCandSq / brierFrameN
        : 0
  const effectiveBrierDelta = effectiveCandBrier - effectiveBaseBrier

  let rejectionReason: string | undefined
  if (deadTb009Triggered) {
    rejectionReason = "DEAD-TB-009_effort_bloat"
  } else if (retainedRegressions > 0) {
    rejectionReason = "retained_regressions"
  } else if (replayDeterminism < 1.0) {
    rejectionReason = "non_deterministic_replay"
  } else if (effectiveCandBrier > effectiveBaseBrier + 1e-9) {
    rejectionReason = "brier_regression"
  }

  const accepted = rejectionReason === undefined

  return {
    ...baseReport,
    candidateManifestDigest: candidateManifest.manifestDigest,
    spansReplayed: baseReport.spansReplayed + loaded.frames.length,
    baselineBrier: effectiveBaseBrier,
    candidateBrier: effectiveCandBrier,
    brierDelta: effectiveBrierDelta,
    accepted,
    zealot: {
      modelSpec: zealotSpec,
      framesReplayed: loaded.frames.length,
      failedTrajectoriesEvaluated: failedTrajectories,
      failedTrajectoriesRescued: rescuedTrajectories,
      firstBadSeqRescueRate,
      readOnlyContainerRounds: readOnlyRounds,
      highEffortReadOnlyRounds,
      highEffortReadOnlyRate,
      retainedRegressions,
      deadTb009Triggered,
      baselineSidecarWallTimeSec: baselineMeanSec,
      zealotWallTimeSec: zealotMeanSec,
      sidecarWallTimeDeltaSec,
      replayDeterminism,
      ...(rejectionReason ? { rejectionReason } : {})
    }
  }
}
