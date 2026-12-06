// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q4 Ch 247 ATIF redaction, Rank-8 H2_ROUTING_ONLY LoRA & Ch 274 4-Gate Quarantine)
/**
 * Agent Q Ch 247 Redacted `ATIF-v1.8` Trace Harvester, Rank-8 `H2_ROUTING_ONLY` LoRA Adapter,
 * and Ch 274 4-Gate Quarantine Optimizer (`packages/agent/src/q/lora/rank8LoraAndQuarantine.ts`).
 *
 * Mirrors `vendor/psionic/psionic/lib/hybrid-lora.coax` and `quarantine-opt.coax`:
 * 1. Redacts credentials (`sk-*`, `ghp_*`, `oa_at_*`, `oa_lbp_*`, `AIza*`, `nsec1*`, `AKIA*`, PEM)
 *    and blocks any trace colliding with the Ch 247 held-out task-ID exposure ledger.
 * 2. Trains rank-8 `H2_ROUTING_ONLY` adapters (`A: [rank, 64]`, `B: [nClasses, rank]`, `B=0` at
 *    step 0 for bit-exact base passthrough) via AdamW on cross-entropy + Brier calibration loss,
 *    pinned cryptographically to `(baseModelSha256, coreModuleSha256)`.
 * 3. Enforces Ch 274 4-Gate Quarantine (`decision-v1`, `probability-v2`, `Ch 234 Exactness`,
 *    `ext-eval-v2`) with atomic `rollbackToPriorCanonical` and suspect window exclusion.
 */
import crypto from "node:crypto"

export const HL_DIM = 64
export const HL_MAX_RANK = 8
export const HL_DEFAULT_CLASSES = 5

const SECRET_REDACTION_PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{24,}\b/g,
  /\boa_(?:at|rt|lbp|key)_[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bnsec1[0-9a-z]{32,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi
]

export const redactSecretsForAtif = (rawText: string): { readonly text: string; readonly redactedCount: number } => {
  let current = rawText
  let redactedCount = 0
  for (const pat of SECRET_REDACTION_PATTERNS) {
    current = current.replace(pat, () => {
      redactedCount += 1
      return "[REDACTED_SECRET]"
    })
  }
  return { text: current, redactedCount }
}

export interface AtifCandidateTrace {
  readonly schema: "ATIF-v1.8"
  readonly taskId: string
  readonly prompt: string
  readonly response: string
  readonly features64: ReadonlyArray<number>
  readonly baseLogits: ReadonlyArray<number>
  readonly targetClass: number
}

export interface DecontaminationHarvestResult {
  readonly admitted: ReadonlyArray<AtifCandidateTrace>
  readonly blockedHeldOutTaskIds: ReadonlyArray<string>
  readonly totalSecretsRedacted: number
}

export const harvestDecontaminatedAtifTraces = (
  candidates: ReadonlyArray<AtifCandidateTrace>,
  heldOutTaskIds: ReadonlySet<string>
): DecontaminationHarvestResult => {
  const admitted: Array<AtifCandidateTrace> = []
  const blocked: Array<string> = []
  let totalSecretsRedacted = 0

  for (const trace of candidates) {
    const cleanTaskId = trace.taskId.trim()
    if (!cleanTaskId || heldOutTaskIds.has(cleanTaskId)) {
      blocked.push(cleanTaskId || "<empty>")
      continue
    }
    const pRed = redactSecretsForAtif(trace.prompt)
    const rRed = redactSecretsForAtif(trace.response)
    totalSecretsRedacted += pRed.redactedCount + rRed.redactedCount
    admitted.push({
      ...trace,
      prompt: pRed.text,
      response: rRed.text
    })
  }

  return {
    admitted,
    blockedHeldOutTaskIds: blocked,
    totalSecretsRedacted
  }
}

export interface Rank8LoraAdapter {
  readonly rank: number
  readonly alpha: number
  readonly dim: number
  readonly nClasses: number
  readonly baseModelSha256: string
  readonly coreModuleSha256: string
  readonly adapterSha256: string
  /** Packed IEEE-754 parameters: `A [rank * dim]` followed by `B [nClasses * rank]`. */
  readonly params: Float64Array
}

export const computeRank8LoraDigest = (
  adapter: Omit<Rank8LoraAdapter, "adapterSha256">
): string => {
  if (adapter.rank <= 0) {
    return "0".repeat(64)
  }
  const paramCount = adapter.rank * (adapter.dim + adapter.nClasses)
  const buf = Buffer.allocUnsafe(16 + 64 + paramCount * 8)
  let off = 0
  buf.writeBigUInt64LE(BigInt(adapter.rank), off)
  off += 8
  buf.writeDoubleLE(adapter.alpha, off)
  off += 8
  Buffer.from(adapter.baseModelSha256.padEnd(64, "0").slice(0, 64), "hex").copy(buf, off)
  off += 32
  Buffer.from(adapter.coreModuleSha256.padEnd(64, "0").slice(0, 64), "hex").copy(buf, off)
  off += 32
  for (let i = 0; i < paramCount; i += 1) {
    buf.writeDoubleLE(adapter.params[i] ?? 0, off)
    off += 8
  }
  return crypto.createHash("sha256").update(buf).digest("hex")
}

export const createIdentityLoraAdapter = (
  baseModelSha256: string,
  coreModuleSha256: string,
  nClasses = HL_DEFAULT_CLASSES
): Rank8LoraAdapter => ({
  rank: 0,
  alpha: 0,
  dim: HL_DIM,
  nClasses,
  baseModelSha256,
  coreModuleSha256,
  adapterSha256: "0".repeat(64),
  params: new Float64Array(0)
})

export const initRank8LoraAdapter = (input: {
  readonly seed: number
  readonly rank?: number | undefined
  readonly alpha?: number | undefined
  readonly nClasses?: number | undefined
  readonly baseModelSha256: string
  readonly coreModuleSha256: string
}): Rank8LoraAdapter => {
  const rank = Math.max(1, Math.min(HL_MAX_RANK, Math.floor(input.rank ?? 8)))
  const alpha = input.alpha ?? 16.0
  const nClasses = input.nClasses ?? HL_DEFAULT_CLASSES
  const params = new Float64Array(rank * (HL_DIM + nClasses))

  // Deterministic SplitMix-style PRNG for A in [-0.1, +0.1]; B stays exact 0.0 for step-0 passthrough!
  let state = BigInt(input.seed >>> 0) + 0x9e3779b97f4a7c15n
  const aLen = rank * HL_DIM
  for (let i = 0; i < aLen; i += 1) {
    state = (state ^ (state >> 30n)) * 0xbf58476d1ce4e5b9n & 0xffffffffffffffffn
    state = (state ^ (state >> 27n)) * 0x94d049bb133111ebn & 0xffffffffffffffffn
    const z = state ^ (state >> 31n)
    const unit = Number(z & 0x1fffffffffffffn) / Number(0x20000000000000n)
    params[i] = (unit * 2.0 - 1.0) * 0.1
  }

  const base = {
    rank,
    alpha,
    dim: HL_DIM,
    nClasses,
    baseModelSha256: input.baseModelSha256.toLowerCase(),
    coreModuleSha256: input.coreModuleSha256.toLowerCase(),
    params
  }
  return {
    ...base,
    adapterSha256: computeRank8LoraDigest(base)
  }
}

export interface LoraForwardResult {
  readonly logits: Float64Array
  readonly probs: Float64Array
  readonly hiddenAu: Float64Array
  readonly bestClass: number
}

export const forwardRank8Lora = (
  adapter: Rank8LoraAdapter,
  features64: ReadonlyArray<number>,
  baseLogits: ReadonlyArray<number>
): LoraForwardResult => {
  const C = adapter.nClasses
  const D = adapter.dim
  const logits = new Float64Array(C)
  for (let c = 0; c < C; c += 1) {
    logits[c] = baseLogits[c] ?? 0
  }

  const hiddenAu = new Float64Array(Math.max(0, adapter.rank))
  if (adapter.rank >= 1) {
    const scale = adapter.alpha / adapter.rank
    const bOff = adapter.rank * D
    for (let r = 0; r < adapter.rank; r += 1) {
      let acc = 0.0
      const row = r * D
      for (let j = 0; j < D; j += 1) {
        acc += adapter.params[row + j]! * (features64[j] ?? 0)
      }
      hiddenAu[r] = acc
    }
    for (let c = 0; c < C; c += 1) {
      let delta = 0.0
      const bRow = bOff + c * adapter.rank
      for (let r = 0; r < adapter.rank; r += 1) {
        delta += adapter.params[bRow + r]! * hiddenAu[r]!
      }
      logits[c] = (baseLogits[c] ?? 0) + scale * delta
    }
  }

  let maxLogit = logits[0] ?? 0
  let bestClass = 0
  for (let c = 1; c < C; c += 1) {
    if (logits[c]! > maxLogit) {
      maxLogit = logits[c]!
      bestClass = c
    }
  }

  const probs = new Float64Array(C)
  let sumExp = 0.0
  for (let c = 0; c < C; c += 1) {
    const e = Math.exp(logits[c]! - maxLogit)
    probs[c] = e
    sumExp += e
  }
  for (let c = 0; c < C; c += 1) {
    probs[c] = probs[c]! / sumExp
  }

  return { logits, probs, hiddenAu, bestClass }
}

export interface TrainRank8LoraResult {
  readonly adapter: Rank8LoraAdapter
  readonly initialLoss: number
  readonly finalLoss: number
  readonly trainMs: number
}

export const trainRank8LoraAdamW = (
  initial: Rank8LoraAdapter,
  rows: ReadonlyArray<AtifCandidateTrace>,
  options?: {
    readonly steps?: number | undefined
    readonly lr?: number | undefined
    readonly weightDecay?: number | undefined
    readonly brierWeight?: number | undefined
  }
): TrainRank8LoraResult => {
  const t0 = performance.now()
  if (rows.length === 0 || initial.rank < 1) {
    return { adapter: initial, initialLoss: 0, finalLoss: 0, trainMs: 0 }
  }

  const steps = Math.max(1, Math.min(500, options?.steps ?? 80))
  const lr = options?.lr ?? 0.08
  const wd = options?.weightDecay ?? 0.01
  const brier = options?.brierWeight ?? 0.1
  const beta1 = 0.9
  const beta2 = 0.999
  const eps = 1e-8

  const p = new Float64Array(initial.params)
  const m = new Float64Array(p.length)
  const v = new Float64Array(p.length)
  const grad = new Float64Array(p.length)

  const C = initial.nClasses
  const D = initial.dim
  const R = initial.rank
  const scale = initial.alpha / R
  const bOff = R * D

  let initialLoss = 0
  let finalLoss = 0

  for (let step = 1; step <= steps; step += 1) {
    grad.fill(0)
    let stepLoss = 0.0
    const curAdapter: Rank8LoraAdapter = { ...initial, params: p }

    for (const row of rows) {
      const fw = forwardRank8Lora(curAdapter, row.features64, row.baseLogits)
      const pY = Math.max(1e-15, fw.probs[row.targetClass] ?? 1e-15)
      const ce = -Math.log(pY)
      let br = 0.0
      let dotPe = 0.0
      const err = new Float64Array(C)
      for (let c = 0; c < C; c += 1) {
        const y = c === row.targetClass ? 1.0 : 0.0
        const e = fw.probs[c]! - y
        err[c] = e
        br += e * e
        dotPe += fw.probs[c]! * e
      }
      stepLoss += ce + brier * br

      const dz = new Float64Array(C)
      for (let c = 0; c < C; c += 1) {
        dz[c] = err[c]! + brier * 2.0 * fw.probs[c]! * (err[c]! - dotPe)
      }

      for (let r = 0; r < R; r += 1) {
        let back = 0.0
        for (let c = 0; c < C; c += 1) {
          const idx = bOff + c * R + r
          back += p[idx]! * dz[c]!
          grad[idx] = grad[idx]! + scale * dz[c]! * fw.hiddenAu[r]!
        }
        const aRow = r * D
        for (let j = 0; j < D; j += 1) {
          grad[aRow + j] = grad[aRow + j]! + scale * back * (row.features64[j] ?? 0)
        }
      }
    }

    const invN = 1.0 / rows.length
    stepLoss *= invN
    if (step === 1) initialLoss = stepLoss
    finalLoss = stepLoss

    const bc1 = 1.0 - beta1 ** step
    const bc2 = 1.0 - beta2 ** step
    for (let i = 0; i < p.length; i += 1) {
      const g = grad[i]! * invN
      m[i] = beta1 * m[i]! + (1.0 - beta1) * g
      v[i] = beta2 * v[i]! + (1.0 - beta2) * g * g
      const mHat = m[i]! / bc1
      const vHat = v[i]! / bc2
      p[i] = p[i]! * (1.0 - lr * wd) - lr * (mHat / (Math.sqrt(vHat) + eps))
    }
  }

  const nextBase = {
    rank: initial.rank,
    alpha: initial.alpha,
    dim: initial.dim,
    nClasses: initial.nClasses,
    baseModelSha256: initial.baseModelSha256,
    coreModuleSha256: initial.coreModuleSha256,
    params: p
  }
  return {
    adapter: {
      ...nextBase,
      adapterSha256: computeRank8LoraDigest(nextBase)
    },
    initialLoss: Math.round(initialLoss * 10_000) / 10_000,
    finalLoss: Math.round(finalLoss * 10_000) / 10_000,
    trainMs: Math.round((performance.now() - t0) * 100) / 100
  }
}

export const verifyAndHotswapLoraAdapter = (
  candidate: Rank8LoraAdapter,
  activeBaseModelSha256: string,
  activeCoreModuleSha256: string
): { readonly ok: boolean; readonly status: string } => {
  if (candidate.rank === 0 && candidate.adapterSha256 === "0".repeat(64)) {
    return { ok: true, status: "ok" }
  }
  const recomputed = computeRank8LoraDigest(candidate)
  if (recomputed !== candidate.adapterSha256) {
    return { ok: false, status: "adapter_digest_tampered" }
  }
  if (candidate.baseModelSha256 !== activeBaseModelSha256.toLowerCase()) {
    return { ok: false, status: "adapter_base_mismatch" }
  }
  if (candidate.coreModuleSha256 !== activeCoreModuleSha256.toLowerCase()) {
    return { ok: false, status: "adapter_core_mismatch" }
  }
  return { ok: true, status: "ok" }
}

export type QQuarantinePromotionStatus =
  | "promoted"
  | "no_candidate"
  | "window_excluded"
  | "decision_gate_failed"
  | "probability_gate_failed"
  | "exactness_gate_failed"
  | "cost_gate_failed"
  | "bad_rollback_target"

export interface QQuarantineMetrics {
  readonly basePassBps: number
  readonly candPassBps: number
  readonly noise2SigmaBps: number
  readonly retainedDropBps: number
  readonly baseLogLossMilli: number
  readonly candLogLossMilli: number
  readonly baseConfErrBps: number
  readonly candConfErrBps: number
  readonly exactReplayOk: boolean
  readonly typedRefusalOk: boolean
  readonly candLatencyUs: number
  readonly maxLatencyUs: number
  readonly candMemMb: number
  readonly maxMemMb: number
}

export class QQuarantinePromotionController {
  private canonicalSha: string
  private priorCanonicalSha = ""
  private quarantineSha = ""
  private generation = 1
  private rollbacks = 0
  private readonly excludedWindows = new Set<string>()

  constructor(initialCanonicalSha: string) {
    this.canonicalSha = initialCanonicalSha
  }

  getState() {
    return {
      canonicalSha: this.canonicalSha,
      priorCanonicalSha: this.priorCanonicalSha,
      quarantineSha: this.quarantineSha,
      generation: this.generation,
      rollbacks: this.rollbacks,
      excludedWindows: [...this.excludedWindows]
    }
  }

  stageCandidate(candidateSha: string, windowId: string): QQuarantinePromotionStatus {
    if (!candidateSha || candidateSha === this.canonicalSha) return "no_candidate"
    if (this.excludedWindows.has(windowId)) return "window_excluded"
    this.quarantineSha = candidateSha
    return "promoted"
  }

  tryPromote(m: QQuarantineMetrics): QQuarantinePromotionStatus {
    if (!this.quarantineSha) return "no_candidate"
    if (m.candPassBps - m.basePassBps <= m.noise2SigmaBps || m.retainedDropBps > 0) {
      this.quarantineSha = ""
      return "decision_gate_failed"
    }
    if (m.candLogLossMilli > m.baseLogLossMilli || m.candConfErrBps > m.baseConfErrBps) {
      this.quarantineSha = ""
      return "probability_gate_failed"
    }
    if (!m.exactReplayOk || !m.typedRefusalOk) {
      this.quarantineSha = ""
      return "exactness_gate_failed"
    }
    if (m.candLatencyUs > m.maxLatencyUs || m.candMemMb > m.maxMemMb) {
      this.quarantineSha = ""
      return "cost_gate_failed"
    }
    this.priorCanonicalSha = this.canonicalSha
    this.canonicalSha = this.quarantineSha
    this.quarantineSha = ""
    this.generation += 1
    return "promoted"
  }

  atomicRollback(targetSha: string, suspectWindowId?: string): QQuarantinePromotionStatus {
    if (!targetSha || targetSha !== this.priorCanonicalSha) {
      return "bad_rollback_target"
    }
    if (suspectWindowId) {
      this.excludedWindows.add(suspectWindowId)
    }
    this.canonicalSha = targetSha
    this.quarantineSha = ""
    this.rollbacks += 1
    return "promoted"
  }
}
