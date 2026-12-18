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
  buildDefaultPolicyManifest,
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
}

const ReplayAtifExtraSchema = Schema.Struct({
  policy_manifest_digest: Schema.optionalKey(Schema.String),
  component_spans: Schema.optionalKey(Schema.Array(ComponentTraceSpan)),
  replay_labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean))
})

const ReplayAtifDocSchema = Schema.Struct({
  extra: Schema.optionalKey(ReplayAtifExtraSchema)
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
  let baselineDigest = buildDefaultPolicyManifest().manifestDigest

  for (const file of files) {
    let raw: string
    try {
      raw = fs.readFileSync(file, "utf8")
    } catch {
      continue
    }

    let candidatePayload: unknown
    const upgraded = upgradeAnyAtifToV2Jsonl(raw)
    if (upgraded.ok) {
      const trajRecs = upgraded.records.filter(
        (r): r is AtifTrajectoryRecord => r.type === "trajectory"
      )
      const rootTraj =
        trajRecs.find((t) => !t.trajectory.parent_trajectory_id)?.trajectory ??
        trajRecs[0]?.trajectory
      const sysOneExt = rootTraj?.extensions?.[ATIF_EXT_SYSTEMONE]
      const v1Extra = rootTraj?.extensions?.[ATIF_EXT_HARBOR_V1]?.["extra"]
      candidatePayload = sysOneExt ?? v1Extra
    } else {
      try {
        const parsed = JSON.parse(raw) as unknown
        const decodedDoc = Schema.decodeUnknownOption(ReplayAtifDocSchema)(parsed)
        if (Option.isSome(decodedDoc)) {
          candidatePayload = decodedDoc.value.extra
        }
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
    const spans = extra.component_spans
    if (!spans) continue
    const groundTruthMap = extra.replay_labels ?? {}

    for (const span of spans) {
      const label = groundTruthMap[span.spanId]
      items.push({
        traceFile: path.basename(file),
        span,
        groundTruthPositive: typeof label === "boolean" ? label : undefined
      })
    }
  }

  return { filesScanned: files.length, baselineDigest, items }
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
