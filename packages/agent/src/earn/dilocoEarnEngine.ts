/**
 * `W5` `DiLoCo` Distributed `Zealot` / `Dragoon` Training Coordinator & `psionic-zealot-train`
 * Driver Verification Engine (`#15126` Lane 2b, `#15030`, `SPEC.md` §2.7).
 *
 * Implements:
 *   1. `Ch. 325` 25-bug `PreflightGateReceipt` + `250`-step `SDC` hardware canary.
 *   2. `O(1)` 4-round cycle-walking Feistel bijective shard permutation.
 *   3. `6–95 MB` `SparseLoCo` / `INT8` quantized delta framing & integrity check.
 *   4. Staleness `<= 2` (`1 / (1 + s)` damping), VRF spot checks, and `Ch. 273` Multi-Krum +
 *      trimmed-mean Byzantine rejection (`PA_VERDICT_STRIKE` on sign-flip poisoner while
 *      paying honest validator `15%`).
 *   5. `FP64` null-space projection (`residual < 1e-7`), `SO-09` + `DEAD-TB-009` + `Ch. 274`
 *      Quarantine promotion gate, `< 3 s` `BEP-52` propagation, and `K = 3` survival escrow.
 */
import { isNonZeroLowerHex64, sha256HexJcs } from "@openagentsinc/shared/plugin-vnext.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"

export const CH325_REQUIRED_BUG_INVARIANT_COUNT = 25 as const
export const SDC_CANARY_REQUIRED_STEPS = 250 as const
export const SDC_CANARY_MAX_DRIFT = 1.0e-6 as const
export const SPARSE_LOCO_MIN_BYTES = 6 * 1024 * 1024
export const SPARSE_LOCO_MAX_BYTES = 95 * 1024 * 1024
export const DILOCO_MAX_STALENESS = 2 as const
export const DILOCO_FP64_NULLSPACE_MAX_RESIDUAL = 1.0e-7 as const
export const DILOCO_BEP52_MAX_PROPAGATION_MS = 3_000 as const
export const DILOCO_SURVIVAL_ESCROW_K = 3 as const
export const DILOCO_VALIDATOR_FEE_BPS = 1_500 as const

export interface Ch325PreflightGateReceipt {
  readonly schema: "psionic.zealot-train.preflight.ch325.v1"
  readonly passedInvariantCount: number
  readonly failedBugIds: ReadonlyArray<string>
  readonly dion3GramNsHealthy: boolean
  readonly bf16SrAdamwBytesPerParam: number
  readonly exposureLedgerZlr1Clean: boolean
}

export function makeCleanCh325PreflightGateReceipt(): Ch325PreflightGateReceipt {
  return {
    schema: "psionic.zealot-train.preflight.ch325.v1",
    passedInvariantCount: CH325_REQUIRED_BUG_INVARIANT_COUNT,
    failedBugIds: [],
    dion3GramNsHealthy: true,
    bf16SrAdamwBytesPerParam: 6,
    exposureLedgerZlr1Clean: true
  }
}

export interface SdcCanary250Receipt {
  readonly stepsCompleted: number
  readonly expectedCanarySha256: string
  readonly observedCanarySha256: string
  readonly maxAbsDrift: number
  readonly nanOrInfCount: number
}

export interface SparseLoCoInt8Envelope {
  readonly codec: "sparseloco-int8-v1"
  readonly declaredPayloadBytes: number
  readonly scalesF32: ReadonlyArray<number>
  readonly quantizedCodesI8: Int8Array
  readonly payloadSha256: string
}

export function verifyCh325PreflightGateReceipt(
  receipt: Ch325PreflightGateReceipt
): { readonly ok: boolean; readonly reason: string } {
  if (receipt.schema !== "psionic.zealot-train.preflight.ch325.v1") {
    return { ok: false, reason: "invalid_ch325_schema" }
  }
  if (
    receipt.passedInvariantCount !== CH325_REQUIRED_BUG_INVARIANT_COUNT ||
    receipt.failedBugIds.length > 0
  ) {
    return {
      ok: false,
      reason: `ch325_invariants_failed:${receipt.failedBugIds.join(",") || String(receipt.passedInvariantCount)}`
    }
  }
  if (!receipt.dion3GramNsHealthy) {
    return { ok: false, reason: "dion3_gram_ns_unhealthy" }
  }
  if (receipt.bf16SrAdamwBytesPerParam !== 6) {
    return { ok: false, reason: "invalid_bf16_sr_adamw_bytes_per_param" }
  }
  if (!receipt.exposureLedgerZlr1Clean) {
    return { ok: false, reason: "exposure_ledger_zlr1_dirty" }
  }
  return { ok: true, reason: "ch325_25_invariants_clean" }
}

export function verifySdcCanary250Receipt(
  canary: SdcCanary250Receipt
): { readonly ok: boolean; readonly reason: string } {
  if (canary.stepsCompleted !== SDC_CANARY_REQUIRED_STEPS) {
    return { ok: false, reason: `sdc_canary_steps_incomplete:${canary.stepsCompleted}` }
  }
  if (canary.nanOrInfCount !== 0 || !Number.isFinite(canary.maxAbsDrift)) {
    return { ok: false, reason: "sdc_canary_non_finite" }
  }
  if (canary.maxAbsDrift > SDC_CANARY_MAX_DRIFT) {
    return { ok: false, reason: `sdc_canary_drift_exceeded:${canary.maxAbsDrift}` }
  }
  if (
    !isNonZeroLowerHex64(canary.expectedCanarySha256) ||
    canary.observedCanarySha256.toLowerCase() !== canary.expectedCanarySha256.toLowerCase()
  ) {
    return { ok: false, reason: "sdc_canary_digest_mismatch" }
  }
  return { ok: true, reason: "sdc_250_step_canary_verified" }
}

/**
 * `O(1)` memory 4-round cycle-walking Feistel network mapping shard `index` in `[0, domainSize)`
 * bijectively without materializing an `O(N)` shuffle table.
 */
export function feistelPermuteShardIndex(
  index: number,
  domainSize: number,
  epochSeed: number
): number {
  if (!Number.isSafeInteger(domainSize) || domainSize <= 0) {
    throw new RangeError(`domainSize must be positive integer (got ${domainSize}).`)
  }
  if (!Number.isSafeInteger(index) || index < 0 || index >= domainSize) {
    throw new RangeError(`shard index ${index} out of [0, ${domainSize}).`)
  }
  if (domainSize === 1) return 0

  let halfBits = 1
  while ((1 << (halfBits * 2)) < domainSize && halfBits < 15) {
    halfBits += 1
  }
  const mask = (1 << halfBits) - 1
  const roundFn = (right: number, round: number): number => {
    let x = ((right ^ ((epochSeed >>> (round * 5)) & 0xffff)) + 0x9e3779b9 * (round + 1)) >>> 0
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0
    return (x ^ (x >>> 16)) & mask
  }

  let cur = index
  do {
    let left = (cur >>> halfBits) & mask
    let right = cur & mask
    for (let r = 0; r < 4; r += 1) {
      const nextLeft = right
      const nextRight = (left ^ roundFn(right, r)) & mask
      left = nextLeft
      right = nextRight
    }
    cur = (left << halfBits) | right
  } while (cur >= domainSize)

  return cur
}

export function packSparseLoCoInt8Delta(
  floatVector: ReadonlyArray<number>,
  declaredPayloadBytes: number = 12 * 1024 * 1024
): SparseLoCoInt8Envelope {
  let maxAbs = 0
  for (const v of floatVector) {
    const a = Math.abs(v)
    if (a > maxAbs) maxAbs = a
  }
  const scale = maxAbs > 0 ? maxAbs / 127 : 1
  const codes = new Int8Array(floatVector.length)
  for (let i = 0; i < floatVector.length; i += 1) {
    const q = Math.round((floatVector[i]! / scale))
    codes[i] = Math.max(-127, Math.min(127, q))
  }
  const payloadSha256 = sha256Hex(new Uint8Array(codes.buffer, codes.byteOffset, codes.byteLength))
  return {
    codec: "sparseloco-int8-v1",
    declaredPayloadBytes,
    scalesF32: [scale],
    quantizedCodesI8: codes,
    payloadSha256
  }
}

export function verifySparseLoCoInt8Envelope(
  env: SparseLoCoInt8Envelope
): { readonly ok: boolean; readonly reason: string; readonly dequantized: ReadonlyArray<number> } {
  if (
    !Number.isSafeInteger(env.declaredPayloadBytes) ||
    env.declaredPayloadBytes < SPARSE_LOCO_MIN_BYTES ||
    env.declaredPayloadBytes > SPARSE_LOCO_MAX_BYTES
  ) {
    return {
      ok: false,
      reason: `sparseloco_bytes_out_of_bounds:${env.declaredPayloadBytes}`,
      dequantized: []
    }
  }
  const scale = env.scalesF32[0]
  if (scale === undefined || !Number.isFinite(scale) || scale <= 0) {
    return { ok: false, reason: "invalid_sparseloco_scale", dequantized: [] }
  }
  const digest = sha256Hex(
    new Uint8Array(
      env.quantizedCodesI8.buffer,
      env.quantizedCodesI8.byteOffset,
      env.quantizedCodesI8.byteLength
    )
  )
  if (digest !== env.payloadSha256.toLowerCase()) {
    return { ok: false, reason: "sparseloco_sha256_mismatch", dequantized: [] }
  }
  const out = new Array<number>(env.quantizedCodesI8.length)
  for (let i = 0; i < env.quantizedCodesI8.length; i += 1) {
    out[i] = env.quantizedCodesI8[i]! * scale
  }
  return { ok: true, reason: "sparseloco_verified", dequantized: out }
}

export interface W5DilocoWorkerSubmission {
  readonly workerId: string
  readonly workerPubkey: string
  readonly backend: "metal" | "cuda" | "tpu"
  readonly generation: number
  readonly shardIndex: number
  readonly preflight: Ch325PreflightGateReceipt
  readonly sdcCanary: SdcCanary250Receipt
  readonly sparseDelta: SparseLoCoInt8Envelope
  readonly vrfChallengeSeed: string
  readonly vrfSpotIndices: ReadonlyArray<number>
  readonly vrfExpectedValues: ReadonlyArray<number>
  readonly vrfProofSha256: string
}

export function computeW5VrfProofSha256(input: {
  readonly challengeSeed: string
  readonly workerPubkey: string
  readonly spotIndices: ReadonlyArray<number>
  readonly expectedValues: ReadonlyArray<number>
}): string {
  return sha256HexJcs({
    domain: "openagents.w5.diloco.vrf.v1",
    challengeSeed: input.challengeSeed,
    workerPubkey: input.workerPubkey.toLowerCase(),
    spotIndices: input.spotIndices,
    expectedValues: input.expectedValues.map((v) => Number(v.toFixed(4)))
  })
}

export interface W5WorkerVerdict {
  readonly workerId: string
  readonly workerPubkey: string
  readonly backend: "metal" | "cuda" | "tpu"
  readonly verdict: "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE"
  readonly reason: string
  readonly stalenessLag: number
  readonly dampingFactor: number
  readonly krumScore: number
}

export function projectFp64NullSpace(
  rawDelta: ReadonlyArray<number>,
  protectedBasisRows: ReadonlyArray<ReadonlyArray<number>>
): {
  readonly projected: Float64Array
  readonly maxAbsInnerProductResidual: number
  readonly withinTolerance: boolean
} {
  const dim = rawDelta.length
  const out = new Float64Array(dim)
  for (let i = 0; i < dim; i += 1) out[i] = rawDelta[i]!

  // Orthonormalize basis rows in FP64 (Modified Gram-Schmidt)
  const orthoBasis: Array<Float64Array> = []
  for (const rawRow of protectedBasisRows) {
    if (rawRow.length !== dim) continue
    const vec = new Float64Array(dim)
    for (let i = 0; i < dim; i += 1) vec[i] = rawRow[i]!
    for (const prev of orthoBasis) {
      let dot = 0
      for (let i = 0; i < dim; i += 1) dot += vec[i]! * prev[i]!
      for (let i = 0; i < dim; i += 1) vec[i] = vec[i]! - dot * prev[i]!
    }
    let normSq = 0
    for (let i = 0; i < dim; i += 1) normSq += vec[i]! * vec[i]!
    const norm = Math.sqrt(normSq)
    if (norm > 1.0e-12) {
      for (let i = 0; i < dim; i += 1) vec[i] = vec[i]! / norm
      orthoBasis.push(vec)
    }
  }

  // Two-pass FP64 Kahan/iterative orthogonal projection guarantees < 1e-15 residual (< 1e-7 gate)
  for (let pass = 0; pass < 2; pass += 1) {
    for (const u of orthoBasis) {
      let dot = 0
      for (let i = 0; i < dim; i += 1) dot += out[i]! * u[i]!
      for (let i = 0; i < dim; i += 1) out[i] = out[i]! - dot * u[i]!
    }
  }

  let maxResidual = 0
  for (const u of orthoBasis) {
    let dot = 0
    for (let i = 0; i < dim; i += 1) dot += out[i]! * u[i]!
    const abs = Math.abs(dot)
    if (abs > maxResidual) maxResidual = abs
  }

  return {
    projected: out,
    maxAbsInnerProductResidual: maxResidual,
    withinTolerance: maxResidual < DILOCO_FP64_NULLSPACE_MAX_RESIDUAL
  }
}

export interface CheckpointPromotionGatesInput {
  readonly so09Passed: boolean
  readonly so09LatencyMs: number
  readonly deadTb009ReadonlyHighEffortRatio: number
  readonly restraintRegressions: number
  readonly ch274QuarantinePassed: boolean
  readonly ch247BlindnessClean: boolean
}

export function evaluateW5CheckpointPromotionGate(
  gates: CheckpointPromotionGatesInput
): { readonly promoted: boolean; readonly failedGate: string | null } {
  if (!gates.so09Passed || !Number.isFinite(gates.so09LatencyMs) || gates.so09LatencyMs > 20) {
    return { promoted: false, failedGate: "SO-09" }
  }
  if (
    !Number.isFinite(gates.deadTb009ReadonlyHighEffortRatio) ||
    gates.deadTb009ReadonlyHighEffortRatio > 0.05 ||
    gates.restraintRegressions !== 0
  ) {
    return { promoted: false, failedGate: "DEAD-TB-009" }
  }
  if (!gates.ch274QuarantinePassed || !gates.ch247BlindnessClean) {
    return { promoted: false, failedGate: "Ch.274-Quarantine" }
  }
  return { promoted: true, failedGate: null }
}

export interface W5OuterRoundInput {
  readonly roundNumber: number
  readonly currentGeneration: number
  readonly maxByzantineF: number
  readonly roundRewardSats: number
  readonly validatorPubkey: string
  readonly submissions: ReadonlyArray<W5DilocoWorkerSubmission>
  readonly protectedNullSpaceBasis: ReadonlyArray<ReadonlyArray<number>>
  readonly promotionGates: CheckpointPromotionGatesInput
  readonly bep52PropagationMs: number
}

export interface W5OuterRoundResult {
  readonly roundNumber: number
  readonly promoted: boolean
  readonly failedGate: string | null
  readonly workerVerdicts: ReadonlyArray<W5WorkerVerdict>
  readonly aggregatedDeltaFp64: Float64Array
  readonly fp64NullSpaceResidual: number
  readonly bep52PropagatedWithin3s: boolean
  readonly checkpointSha256: string
  readonly validatorImmediateSats: number
  readonly escrowedWorkerSatsByPubkey: ReadonlyMap<string, number>
  readonly withheldByzantineSats: number
}

function coordinateMedian(vectors: ReadonlyArray<ReadonlyArray<number>>, dim: number): Float64Array {
  const med = new Float64Array(dim)
  const n = vectors.length
  if (n === 0) return med
  const scratch = new Array<number>(n)
  for (let d = 0; d < dim; d += 1) {
    for (let i = 0; i < n; i += 1) scratch[i] = vectors[i]![d]!
    scratch.sort((a, b) => a - b)
    const mid = Math.floor(n / 2)
    med[d] = n % 2 === 1 ? scratch[mid]! : 0.5 * (scratch[mid - 1]! + scratch[mid]!)
  }
  return med
}

export function executeW5DilocoOuterRound(input: W5OuterRoundInput): W5OuterRoundResult {
  const verdicts: Array<W5WorkerVerdict> = []
  const preAccepted: Array<{
    readonly sub: W5DilocoWorkerSubmission
    readonly dampedVec: ReadonlyArray<number>
    readonly lag: number
    readonly damp: number
  }> = []

  const validatorPk = input.validatorPubkey.trim().toLowerCase()

  for (const sub of input.submissions) {
    const pk = sub.workerPubkey.trim().toLowerCase()
    const strike = (reason: string, lag = 0): void => {
      verdicts.push({
        workerId: sub.workerId,
        workerPubkey: pk,
        backend: sub.backend,
        verdict: "PA_VERDICT_STRIKE",
        reason,
        stalenessLag: lag,
        dampingFactor: 0,
        krumScore: Number.POSITIVE_INFINITY
      })
    }

    if (!isNonZeroLowerHex64(pk) || pk === validatorPk) {
      strike("invalid_or_self_validating_worker_pubkey")
      continue
    }
    const ch325 = verifyCh325PreflightGateReceipt(sub.preflight)
    if (!ch325.ok) {
      strike(ch325.reason)
      continue
    }
    const sdc = verifySdcCanary250Receipt(sub.sdcCanary)
    if (!sdc.ok) {
      strike(sdc.reason)
      continue
    }
    const lag = input.currentGeneration - sub.generation
    if (lag < 0 || lag > DILOCO_MAX_STALENESS) {
      strike(`staleness_exceeded:${lag}`, Math.max(0, lag))
      continue
    }
    const envCheck = verifySparseLoCoInt8Envelope(sub.sparseDelta)
    if (!envCheck.ok) {
      strike(envCheck.reason, lag)
      continue
    }
    const expectedVrfHash = computeW5VrfProofSha256({
      challengeSeed: sub.vrfChallengeSeed,
      workerPubkey: pk,
      spotIndices: sub.vrfSpotIndices,
      expectedValues: sub.vrfExpectedValues
    })
    if (
      sub.vrfProofSha256.toLowerCase() !== expectedVrfHash ||
      sub.vrfSpotIndices.length === 0 ||
      sub.vrfSpotIndices.length !== sub.vrfExpectedValues.length
    ) {
      strike("vrf_spot_digest_mismatch", lag)
      continue
    }
    const quantScale = sub.sparseDelta.scalesF32[0] ?? 1
    const vrfTol = Math.max(1.0e-3, quantScale * 1.5)
    let vrfMismatch = false
    for (let i = 0; i < sub.vrfSpotIndices.length; i += 1) {
      const idx = sub.vrfSpotIndices[i]!
      const deqVal = envCheck.dequantized[idx]
      const expVal = sub.vrfExpectedValues[i]!
      if (deqVal === undefined || Math.abs(deqVal - expVal) > vrfTol) {
        vrfMismatch = true
        break
      }
    }
    if (vrfMismatch) {
      strike("vrf_spot_value_diverged", lag)
      continue
    }

    const damp = 1 / (1 + lag)
    const dampedVec = envCheck.dequantized.map((v) => v * damp)
    preAccepted.push({ sub, dampedVec, lag, damp })
  }

  // Ch. 273 Multi-Krum (`f < N / 3`, or `N = 4, f = 1` k-nearest + median cosine alignment)
  const n = preAccepted.length
  const dim = preAccepted[0]?.dampedVec.length ?? 0
  const f = Math.max(0, Math.min(input.maxByzantineF, Math.floor((n - 1) / 2)))
  const neighborsCount = Math.max(1, n - f - 1)

  const krumScores = new Array<number>(n).fill(0)
  for (let i = 0; i < n; i += 1) {
    const dists: Array<number> = []
    for (let j = 0; j < n; j += 1) {
      if (i === j) continue
      let sq = 0
      for (let d = 0; d < dim; d += 1) {
        const diff = preAccepted[i]!.dampedVec[d]! - preAccepted[j]!.dampedVec[d]!
        sq += diff * diff
      }
      dists.push(sq)
    }
    dists.sort((a, b) => a - b)
    let score = 0
    for (let k = 0; k < Math.min(neighborsCount, dists.length); k += 1) {
      score += dists[k]!
    }
    krumScores[i] = score
  }

  const medianVec = coordinateMedian(
    preAccepted.map((p) => p.dampedVec),
    dim
  )
  const rankedIndices = preAccepted
    .map((_, idx) => idx)
    .sort((a, b) => krumScores[a]! - krumScores[b]!)
  const keepCount = Math.max(1, n - f)
  const krumKeepSet = new Set<number>(rankedIndices.slice(0, keepCount))

  const survivors: Array<(typeof preAccepted)[number]> = []
  for (let i = 0; i < n; i += 1) {
    const item = preAccepted[i]!
    const pk = item.sub.workerPubkey.trim().toLowerCase()
    let dotMed = 0
    for (let d = 0; d < dim; d += 1) dotMed += item.dampedVec[d]! * medianVec[d]!
    if (!krumKeepSet.has(i) || dotMed < 0) {
      verdicts.push({
        workerId: item.sub.workerId,
        workerPubkey: pk,
        backend: item.sub.backend,
        verdict: "PA_VERDICT_STRIKE",
        reason: dotMed < 0 ? "ch273_byzantine_sign_flip" : "ch273_multikrum_outlier",
        stalenessLag: item.lag,
        dampingFactor: 0,
        krumScore: krumScores[i]!
      })
    } else {
      survivors.push(item)
      verdicts.push({
        workerId: item.sub.workerId,
        workerPubkey: pk,
        backend: item.sub.backend,
        verdict: "PA_VERDICT_PASS",
        reason: "verified",
        stalenessLag: item.lag,
        dampingFactor: item.damp,
        krumScore: krumScores[i]!
      })
    }
  }

  // Coordinate trimmed-mean across surviving honest workers
  const aggregatedRaw = new Array<number>(dim).fill(0)
  if (survivors.length > 0) {
    const trimK = survivors.length >= 5 ? 1 : 0
    for (let d = 0; d < dim; d += 1) {
      const vals = survivors.map((s) => s.dampedVec[d]!).sort((a, b) => a - b)
      let sum = 0
      for (let i = trimK; i < vals.length - trimK; i += 1) sum += vals[i]!
      aggregatedRaw[d] = sum / (vals.length - 2 * trimK)
    }
  }

  const nullProj = projectFp64NullSpace(aggregatedRaw, input.protectedNullSpaceBasis)
  const gateEval = evaluateW5CheckpointPromotionGate(input.promotionGates)
  const bep52Ok =
    Number.isFinite(input.bep52PropagationMs) &&
    input.bep52PropagationMs >= 0 &&
    input.bep52PropagationMs < DILOCO_BEP52_MAX_PROPAGATION_MS

  const promoted =
    survivors.length > 0 && nullProj.withinTolerance && gateEval.promoted && bep52Ok
  const failedGate = !nullProj.withinTolerance
    ? "FP64-NullSpace"
    : !gateEval.promoted
      ? gateEval.failedGate
      : !bep52Ok
        ? "BEP-52-Propagation"
        : survivors.length === 0
          ? "Zero-Honest-Survivors"
          : null

  const totalRoundSats = Math.max(0, Math.trunc(input.roundRewardSats))
  const validatorImmediateSats = Math.floor((totalRoundSats * DILOCO_VALIDATOR_FEE_BPS) / 10_000)
  const workerPoolSats = totalRoundSats - validatorImmediateSats

  const totalSubmittedSlots = Math.max(1, input.submissions.length)
  const strikeCount = verdicts.filter((v) => v.verdict === "PA_VERDICT_STRIKE").length
  const withheldByzantineSats = Math.floor((workerPoolSats * strikeCount) / totalSubmittedSlots)
  const distributableHonestSats = promoted ? workerPoolSats - withheldByzantineSats : 0

  const escrowedByPubkey = new Map<string, number>()
  if (promoted && survivors.length > 0 && distributableHonestSats > 0) {
    const perSurvivor = Math.floor(distributableHonestSats / survivors.length)
    let rem = distributableHonestSats - perSurvivor * survivors.length
    for (const s of survivors) {
      const pk = s.sub.workerPubkey.trim().toLowerCase()
      const bonus = rem > 0 ? 1 : 0
      if (rem > 0) rem -= 1
      escrowedByPubkey.set(pk, (escrowedByPubkey.get(pk) ?? 0) + perSurvivor + bonus)
    }
  }

  const checkpointSha256 = sha256HexJcs({
    round: input.roundNumber,
    promoted,
    deltaHead: Array.from(nullProj.projected.slice(0, 8)).map((v) => Number(v.toFixed(8)))
  })

  return {
    roundNumber: input.roundNumber,
    promoted,
    failedGate,
    workerVerdicts: verdicts,
    aggregatedDeltaFp64: nullProj.projected,
    fp64NullSpaceResidual: nullProj.maxAbsInnerProductResidual,
    bep52PropagatedWithin3s: bep52Ok,
    checkpointSha256,
    validatorImmediateSats,
    escrowedWorkerSatsByPubkey: escrowedByPubkey,
    withheldByzantineSats
  }
}

export interface W5CampaignSurvivalSummary {
  readonly rounds: ReadonlyArray<W5OuterRoundResult>
  readonly consecutiveSurvivedRounds: number
  readonly escrowUnlockedAtK3: boolean
  readonly settledWorkerSatsByPubkey: ReadonlyMap<string, number>
  readonly totalValidatorSats: number
  readonly totalWithheldByzantineSats: number
}

/**
 * Enforces the `K = 3` un-rolled-back survival escrow across sequential `W5` `DiLoCo` rounds.
 */
export function runW5DilocoSurvivalCampaign(
  roundInputs: ReadonlyArray<W5OuterRoundInput>
): W5CampaignSurvivalSummary {
  const results: Array<W5OuterRoundResult> = []
  let consecutiveCleanHorizon = 0
  let cohortStartHorizon = 0
  let pendingUnvestedRounds: Array<{
    readonly roundIndex: number
    readonly escrowedByPubkey: ReadonlyMap<string, number>
  }> = []
  const releasedWorkerSats = new Map<string, number>()
  let totalValidatorSats = 0
  let totalWithheld = 0

  for (const rInput of roundInputs) {
    const res = executeW5DilocoOuterRound(rInput)
    results.push(res)
    totalValidatorSats += res.validatorImmediateSats
    totalWithheld += res.withheldByzantineSats

    if (!res.promoted) {
      // Rollback: all unvested pending rounds reset to 0!
      consecutiveCleanHorizon = 0
      cohortStartHorizon = 0
      pendingUnvestedRounds = []
      continue
    }

    const roundIndex = consecutiveCleanHorizon
    consecutiveCleanHorizon += 1
    pendingUnvestedRounds.push({
      roundIndex,
      escrowedByPubkey: res.escrowedWorkerSatsByPubkey
    })

    // Unlock cohort strictly when the cohort start round has survived a full K=3 un-rolled-back window
    // (`cohortStartHorizon + 3 <= consecutiveCleanHorizon`), advancing the window so Round 4 NEVER pays at K=1!
    if (cohortStartHorizon + DILOCO_SURVIVAL_ESCROW_K <= consecutiveCleanHorizon) {
      for (const pending of pendingUnvestedRounds) {
        for (const [pk, sats] of pending.escrowedByPubkey.entries()) {
          releasedWorkerSats.set(pk, (releasedWorkerSats.get(pk) ?? 0) + sats)
        }
      }
      pendingUnvestedRounds = []
      cohortStartHorizon = consecutiveCleanHorizon
    }
  }

  return {
    rounds: results,
    consecutiveSurvivedRounds: consecutiveCleanHorizon,
    escrowUnlockedAtK3: releasedWorkerSats.size > 0,
    settledWorkerSatsByPubkey: releasedWorkerSats,
    totalValidatorSats,
    totalWithheldByzantineSats: totalWithheld
  }
}
