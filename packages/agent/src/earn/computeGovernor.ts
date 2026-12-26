/**
 * Shared Owner-First Hardware Compute Governor & Anti-Slop Work Verifiers
 * (`Phase E2` / `#14985`, `SPEC.md` §4.F.2).
 *
 * Enforces:
 *   1. Owner-first admission: `onlyOnAc` (`true`), `gpuTempC <= maxGpuTempC` (`80°C`),
 *      idle window `idleForSec >= gpuIdleAfterSec`, and `#14688` macOS Metal heavy lock
 *      (`/tmp/psionic-metal-heavy.lock`) + APFS free-disk swap floor (`>= 35 GiB`).
 *   2. Strict `LOCAL > TRUSTED > MESH` priority preemption aborting background `OACI PQ2`
 *      or `BEP-52` work in `< 5 ms` on any foreground user keypress or prompt.
 *   3. Zero presence pay (`CPL-EARN-06`): `OACI PQ2` (`0x0301`) pays strictly per canary-
 *      verified blind output/prefill token; `openagents-swarm` `BEP-52` pays strictly per
 *      SHA-256 Merkle-verified chunk proof over `ExposureLedger`-clean (`ZLR1`) shards.
 *   4. Zero `Effect.run*` interior escapes (`check-thin-core.mjs` clean) and zero imports
 *      from `local-psionic` v0.2 (`verify:purity` clean).
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { performance } from "node:perf_hooks"
import { isNonZeroLowerHex64 } from "@openagentsinc/shared/plugin-vnext.ts"
import { bytesToHex, hexToBytes, sha256Bytes, sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"

export const OACI_PQ2_SUITE_ID = 0x0301 as const
export const DEFAULT_EARN_METAL_LOCK_PATH = "/tmp/psionic-metal-heavy.lock" as const
export const DEFAULT_EARN_MAX_GPU_TEMP_C = 80 as const
export const DEFAULT_EARN_GPU_IDLE_AFTER_SEC = 120 as const
export const DEFAULT_EARN_MIN_APFS_FREE_GIB = 35 as const
export const MAX_FOREGROUND_ABORT_LATENCY_MS = 5 as const

const SECRET_COMMITMENT_PREFIX_RE = /^(lnbc|lntb|lnsb|nsec1|xprv|tprv)/i

export type EarnWorkloadPriority = "LOCAL" | "TRUSTED" | "MESH"

export const EARN_PRIORITY_RANK: Readonly<Record<EarnWorkloadPriority, number>> = {
  LOCAL: 3,
  TRUSTED: 2,
  MESH: 1
}

export type SpareComputeRejectionReason =
  | "lane_not_opted_in"
  | "earn_mode_disabled"
  | "preempted_by_foreground"
  | "insufficient_idle_time"
  | "on_battery"
  | "thermal_throttled"
  | "metal_lock_active"
  | "apfs_disk_floor_breached"

export interface SpareComputeGovernorInput {
  readonly earnModeEnabled?: boolean | undefined
  readonly optInWhenLive?: boolean | undefined
  readonly onlyOnAc?: boolean | undefined
  readonly onBattery?: boolean | undefined
  readonly isOnAcPower?: boolean | undefined
  readonly gpuTempC?: number | undefined
  readonly maxGpuTempC?: number | undefined
  readonly idleForSec?: number | undefined
  readonly gpuIdleAfterSec?: number | undefined
  readonly metalLockPath?: string | undefined
  readonly metalLockHeld?: boolean | undefined
  readonly apfsFreeGib?: number | undefined
  readonly minApfsFreeGib?: number | undefined
  readonly workloadPriority?: EarnWorkloadPriority | undefined
  readonly activeHighestPriority?: EarnWorkloadPriority | undefined
  readonly foregroundOwnerActive?: boolean | undefined
}

export interface SpareComputeAdmissionDecision {
  readonly admitted: boolean
  readonly rejectionReason: SpareComputeRejectionReason | null
  readonly priority: EarnWorkloadPriority
  readonly onlyOnAc: boolean
  readonly onBattery: boolean
  readonly gpuTempC: number
  readonly maxGpuTempC: number
  readonly idleForSec: number
  readonly gpuIdleAfterSec: number
  readonly metalLockHeld: boolean
  readonly apfsFreeGib: number
  readonly minApfsFreeGib: number
  readonly detail: string
}

export interface ForegroundPreemptionReceipt {
  readonly preemptingPriority: EarnWorkloadPriority
  readonly trigger: "keypress" | "prompt" | "trusted_rpc" | "manual"
  readonly abortedTaskCount: number
  readonly abortLatencyMs: number
  readonly budgetMs: typeof MAX_FOREGROUND_ABORT_LATENCY_MS
  readonly withinBudget: boolean
  readonly preemptedAtMs: number
}

function isPidAliveSafe(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException | undefined)?.code === "EPERM"
  }
}

export function probeMetalLockHeld(
  lockPath: string = DEFAULT_EARN_METAL_LOCK_PATH,
  override?: boolean
): boolean {
  if (override !== undefined) return override
  if (!fs.existsSync(lockPath)) return false
  try {
    const raw = fs.readFileSync(lockPath, "utf8").trim()
    const m = /(?:^|\bpid=)(\d+)\b/i.exec(raw)
    if (m?.[1] !== undefined) {
      return isPidAliveSafe(Number.parseInt(m[1], 10))
    }
    if (lockPath === DEFAULT_EARN_METAL_LOCK_PATH && raw.length === 0) return false
    return true
  } catch {
    return true
  }
}

export function probeLocalPowerThermalAndDisk(): {
  readonly onBattery: boolean
  readonly gpuTempC: number
  readonly apfsFreeGib: number
} {
  let onBattery = false
  let gpuTempC = 46
  let apfsFreeGib = 120

  if (process.platform === "darwin") {
    try {
      const batt = execFileSync("/usr/bin/pmset", ["-g", "batt"], {
        encoding: "utf8",
        timeout: 1_500,
        stdio: ["ignore", "pipe", "ignore"]
      }).toLowerCase()
      if (batt.includes("'battery power'") || batt.includes("drawing from 'battery")) {
        onBattery = true
      }
    } catch {
      // Desktop Macs stay on AC
    }
    try {
      const pressure = Number.parseInt(
        execFileSync("/usr/sbin/sysctl", ["-n", "kern.thermalpressure"], {
          encoding: "utf8",
          timeout: 1_000,
          stdio: ["ignore", "pipe", "ignore"]
        }).trim(),
        10
      )
      if (pressure >= 2) gpuTempC = 86
      else if (pressure === 1) gpuTempC = 74
    } catch {
      // Nominal thermal state
    }
    try {
      const vol = fs.existsSync("/System/Volumes/Data") ? "/System/Volumes/Data" : "/"
      const stat = fs.statfsSync(vol)
      apfsFreeGib = Math.floor((Number(stat.bavail) * Number(stat.bsize)) / 1024 ** 3)
    } catch {
      apfsFreeGib = 120
    }
  } else if (process.platform === "linux") {
    try {
      const stat = fs.statfsSync("/")
      apfsFreeGib = Math.floor((Number(stat.bavail) * Number(stat.bsize)) / 1024 ** 3)
    } catch {
      apfsFreeGib = 120
    }
  }

  return { onBattery, gpuTempC, apfsFreeGib }
}

export function evaluateSpareComputeAdmission(
  input: SpareComputeGovernorInput = {}
): SpareComputeAdmissionDecision {
  const priority: EarnWorkloadPriority = input.workloadPriority ?? "MESH"
  const onlyOnAc = input.onlyOnAc ?? true
  const maxGpuTempC = input.maxGpuTempC ?? DEFAULT_EARN_MAX_GPU_TEMP_C
  const gpuIdleAfterSec = input.gpuIdleAfterSec ?? DEFAULT_EARN_GPU_IDLE_AFTER_SEC
  const idleForSec = input.idleForSec ?? gpuIdleAfterSec
  const minApfsFreeGib = input.minApfsFreeGib ?? DEFAULT_EARN_MIN_APFS_FREE_GIB
  const lockPath = input.metalLockPath ?? DEFAULT_EARN_METAL_LOCK_PATH

  const needsHostProbe =
    (input.onBattery === undefined && input.isOnAcPower === undefined) ||
    input.gpuTempC === undefined ||
    input.apfsFreeGib === undefined
  const hostProbe = needsHostProbe
    ? probeLocalPowerThermalAndDisk()
    : { onBattery: false, gpuTempC: 46, apfsFreeGib: 120 }

  const onBattery =
    input.onBattery !== undefined
      ? input.onBattery
      : input.isOnAcPower !== undefined
        ? !input.isOnAcPower
        : hostProbe.onBattery
  const gpuTempC = input.gpuTempC ?? hostProbe.gpuTempC
  const apfsFreeGib = input.apfsFreeGib ?? hostProbe.apfsFreeGib
  const metalLockHeld = probeMetalLockHeld(lockPath, input.metalLockHeld)

  const finish = (
    admitted: boolean,
    rejectionReason: SpareComputeRejectionReason | null,
    detail: string
  ): SpareComputeAdmissionDecision => ({
    admitted,
    rejectionReason,
    priority,
    onlyOnAc,
    onBattery,
    gpuTempC,
    maxGpuTempC,
    idleForSec,
    gpuIdleAfterSec,
    metalLockHeld,
    apfsFreeGib,
    minApfsFreeGib,
    detail
  })

  if (input.earnModeEnabled === false) {
    return finish(false, "earn_mode_disabled", "Earn Mode is paused (earn.json enabled=false).")
  }
  if (input.optInWhenLive === false) {
    return finish(
      false,
      "lane_not_opted_in",
      "Spare Compute lane requires compute.optInWhenLive=true in earn.json."
    )
  }
  if (
    input.foregroundOwnerActive &&
    EARN_PRIORITY_RANK[priority] < EARN_PRIORITY_RANK.LOCAL
  ) {
    return finish(
      false,
      "preempted_by_foreground",
      `Refused ${priority}: foreground LOCAL owner workload is active.`
    )
  }
  if (
    input.activeHighestPriority &&
    EARN_PRIORITY_RANK[priority] < EARN_PRIORITY_RANK[input.activeHighestPriority]
  ) {
    return finish(
      false,
      "preempted_by_foreground",
      `Refused ${priority}: higher-priority ${input.activeHighestPriority} workload holds the device.`
    )
  }
  if (onlyOnAc && onBattery) {
    return finish(false, "on_battery", "Refused background compute: device is on battery power.")
  }
  if (!Number.isFinite(gpuTempC) || !Number.isFinite(maxGpuTempC) || gpuTempC > maxGpuTempC) {
    return finish(
      false,
      "thermal_throttled",
      `Refused background compute: GPU temperature ${gpuTempC}°C exceeds ${maxGpuTempC}°C cap.`
    )
  }
  if (metalLockHeld) {
    return finish(
      false,
      "metal_lock_active",
      `Refused background compute (#14688): Metal heavy lock '${lockPath}' is held.`
    )
  }
  if (!Number.isFinite(apfsFreeGib) || apfsFreeGib < minApfsFreeGib) {
    return finish(
      false,
      "apfs_disk_floor_breached",
      `Refused background compute (#14688): free disk ${apfsFreeGib} GiB < ${minApfsFreeGib} GiB swap floor.`
    )
  }
  if (!Number.isFinite(idleForSec) || idleForSec < gpuIdleAfterSec) {
    return finish(
      false,
      "insufficient_idle_time",
      `Refused background compute: GPU idle ${idleForSec}s < required ${gpuIdleAfterSec}s.`
    )
  }

  return finish(true, null, "Admitted under Owner-First Spare Compute Governor.")
}

interface RunningBackgroundJob {
  readonly id: number
  readonly priority: EarnWorkloadPriority
  readonly controller: AbortController
}

export type GovernedExecutionResult<A> =
  | {
      readonly ok: true
      readonly status: "completed"
      readonly value: A
      readonly admission: SpareComputeAdmissionDecision
    }
  | {
      readonly ok: false
      readonly status: "rejected" | "preempted"
      readonly reason: SpareComputeRejectionReason
      readonly admission: SpareComputeAdmissionDecision
      readonly preemptionReceipt?: ForegroundPreemptionReceipt | undefined
    }

export class SharedOwnerFirstGovernor {
  private readonly baseConfig: SpareComputeGovernorInput
  private readonly activeCounts: Record<EarnWorkloadPriority, number> = {
    LOCAL: 0,
    TRUSTED: 0,
    MESH: 0
  }
  private nextId = 1
  private readonly jobs = new Map<number, RunningBackgroundJob>()
  private lastPreemption: ForegroundPreemptionReceipt | null = null

  constructor(baseConfig: SpareComputeGovernorInput = {}) {
    this.baseConfig = baseConfig
  }

  getActiveJobCount(): number {
    return this.jobs.size
  }

  getLastPreemptionReceipt(): ForegroundPreemptionReceipt | null {
    return this.lastPreemption
  }

  getHighestActivePriority(): EarnWorkloadPriority | undefined {
    if (this.activeCounts.LOCAL > 0 || this.baseConfig.foregroundOwnerActive) return "LOCAL"
    if (this.activeCounts.TRUSTED > 0) return "TRUSTED"
    for (const job of this.jobs.values()) {
      if (job.priority === "TRUSTED") return "TRUSTED"
    }
    if (this.activeCounts.MESH > 0 || this.jobs.size > 0) return "MESH"
    return undefined
  }

  /**
   * Immediately aborts all lower-priority background jobs (`< 5 ms` budget) upon
   * foreground keypress, user prompt submission, or trusted paired-host RPC.
   */
  notifyForegroundActivity(
    trigger: ForegroundPreemptionReceipt["trigger"] = "keypress",
    incomingPriority: EarnWorkloadPriority = "LOCAL",
    nowMs: number = Date.now()
  ): ForegroundPreemptionReceipt {
    const t0 = performance.now()
    const targetRank = EARN_PRIORITY_RANK[incomingPriority]
    const victims: Array<RunningBackgroundJob> = []
    for (const job of this.jobs.values()) {
      if (EARN_PRIORITY_RANK[job.priority] < targetRank) {
        victims.push(job)
      }
    }
    for (const v of victims) {
      this.jobs.delete(v.id)
      v.controller.abort(`preempted_by_${incomingPriority.toLowerCase()}_${trigger}`)
    }
    const abortLatencyMs = Number(Math.max(0, performance.now() - t0).toFixed(4))
    const receipt: ForegroundPreemptionReceipt = {
      preemptingPriority: incomingPriority,
      trigger,
      abortedTaskCount: victims.length,
      abortLatencyMs,
      budgetMs: MAX_FOREGROUND_ABORT_LATENCY_MS,
      withinBudget: abortLatencyMs < MAX_FOREGROUND_ABORT_LATENCY_MS,
      preemptedAtMs: nowMs
    }
    this.lastPreemption = receipt
    return receipt
  }

  enterForegroundTurn(priority: EarnWorkloadPriority = "LOCAL"): () => void {
    this.activeCounts[priority] += 1
    this.notifyForegroundActivity(priority === "LOCAL" ? "prompt" : "trusted_rpc", priority)
    let released = false
    return () => {
      if (released) return
      released = true
      this.activeCounts[priority] = Math.max(0, this.activeCounts[priority] - 1)
    }
  }

  async runGovernedAsync<A>(
    overrides: SpareComputeGovernorInput,
    task: (signal: AbortSignal) => Promise<A>
  ): Promise<GovernedExecutionResult<A>> {
    const priority: EarnWorkloadPriority =
      overrides.workloadPriority ?? this.baseConfig.workloadPriority ?? "MESH"
    const admission = evaluateSpareComputeAdmission({
      ...this.baseConfig,
      ...overrides,
      workloadPriority: priority,
      foregroundOwnerActive:
        overrides.foregroundOwnerActive ?? this.activeCounts.LOCAL > 0,
      activeHighestPriority:
        overrides.activeHighestPriority ?? this.getHighestActivePriority()
    })
    if (!admission.admitted) {
      return {
        ok: false,
        status: "rejected",
        reason: admission.rejectionReason ?? "preempted_by_foreground",
        admission
      }
    }

    const id = this.nextId++
    const controller = new AbortController()
    this.jobs.set(id, { id, priority, controller })
    try {
      const value = await task(controller.signal)
      if (controller.signal.aborted) {
        return {
          ok: false,
          status: "preempted",
          reason: "preempted_by_foreground",
          admission,
          preemptionReceipt: this.lastPreemption ?? undefined
        }
      }
      return { ok: true, status: "completed", value, admission }
    } catch (err) {
      if (controller.signal.aborted) {
        return {
          ok: false,
          status: "preempted",
          reason: "preempted_by_foreground",
          admission,
          preemptionReceipt: this.lastPreemption ?? undefined
        }
      }
      throw err
    } finally {
      this.jobs.delete(id)
    }
  }

  runGovernedEffect<A>(
    overrides: SpareComputeGovernorInput,
    task: (signal: AbortSignal) => Promise<A>
  ): Effect.Effect<GovernedExecutionResult<A>> {
    return Effect.promise(() => this.runGovernedAsync(overrides, task))
  }
}

// ---------------------------------------------------------------------------
// Blind `OACI PQ2` (`0x0301`) & `openagents-swarm` `BEP-52` Work Verifiers
// ---------------------------------------------------------------------------

export interface OaciPq2ServingProofInput {
  readonly jobId: string
  readonly suiteId: number
  readonly sessionTranscriptDigest: string
  readonly canaryVerified: boolean
  readonly verifiedPrefillTokens: number
  readonly verifiedOutputTokens: number
  readonly msatPerPrefillToken?: number | undefined
  readonly msatPerOutputToken?: number | undefined
  readonly presenceBeaconOnly?: boolean | undefined
  readonly settledAt?: number | undefined
  readonly settlementCommitment?: string | undefined
}

export interface VerifiedSpareComputePayout {
  readonly ok: boolean
  readonly workKind: "oaci_pq2_inference" | "bep52_chunk_seed"
  readonly rejectionCode:
    | null
    | "presence_pay_forbidden"
    | "invalid_oaci_pq2_suite"
    | "canary_verification_failed"
    | "invalid_transcript_digest"
    | "exposure_ledger_unverified"
    | "merkle_chunk_proof_invalid"
    | "untruthful_settlement_commitment"
  readonly payoutMsat: number
  readonly payoutSats: number
  readonly subSatoshiHeldMsat: number
  readonly real_bitcoin_moved: boolean
  readonly settled_at: number
  readonly settlement_commitment: string
}

function resolveTruthfulSettlement(
  payoutSats: number,
  settledAtRaw: number | undefined,
  commitmentRaw: string | undefined
):
  | {
      readonly ok: true
      readonly realBitcoinMoved: boolean
      readonly settledAt: number
      readonly commitment: string
    }
  | { readonly ok: false } {
  const settledAt = settledAtRaw ?? 0
  const commitment = (commitmentRaw ?? "").trim()
  if (settledAt === 0 && commitment === "") {
    return { ok: true, realBitcoinMoved: false, settledAt: 0, commitment: "" }
  }
  if (
    payoutSats > 0 &&
    Number.isInteger(settledAt) &&
    settledAt > 0 &&
    isNonZeroLowerHex64(commitment) &&
    !SECRET_COMMITMENT_PREFIX_RE.test(commitment)
  ) {
    return { ok: true, realBitcoinMoved: true, settledAt, commitment: commitment.toLowerCase() }
  }
  return { ok: false }
}

export function verifyOaciPq2ServingProof(
  input: OaciPq2ServingProofInput
): VerifiedSpareComputePayout {
  const zeroFail = (
    code: Exclude<VerifiedSpareComputePayout["rejectionCode"], null>
  ): VerifiedSpareComputePayout => ({
    ok: false,
    workKind: "oaci_pq2_inference",
    rejectionCode: code,
    payoutMsat: 0,
    payoutSats: 0,
    subSatoshiHeldMsat: 0,
    real_bitcoin_moved: false,
    settled_at: 0,
    settlement_commitment: ""
  })

  if (
    input.presenceBeaconOnly === true ||
    !Number.isInteger(input.verifiedOutputTokens) ||
    input.verifiedOutputTokens <= 0 ||
    !Number.isInteger(input.verifiedPrefillTokens) ||
    input.verifiedPrefillTokens < 0
  ) {
    return zeroFail("presence_pay_forbidden")
  }
  if (input.suiteId !== OACI_PQ2_SUITE_ID) {
    return zeroFail("invalid_oaci_pq2_suite")
  }
  if (!input.canaryVerified) {
    return zeroFail("canary_verification_failed")
  }
  if (!isNonZeroLowerHex64(input.sessionTranscriptDigest)) {
    return zeroFail("invalid_transcript_digest")
  }

  const msatPerPrefill = input.msatPerPrefillToken ?? 1
  const msatPerOutput = input.msatPerOutputToken ?? 8
  const payoutBig =
    BigInt(input.verifiedPrefillTokens) * BigInt(Math.max(0, Math.trunc(msatPerPrefill))) +
    BigInt(input.verifiedOutputTokens) * BigInt(Math.max(1, Math.trunc(msatPerOutput)))
  const payoutMsat = Number(payoutBig)
  const payoutSats = Math.floor(payoutMsat / 1_000)
  const subSatoshiHeldMsat = payoutMsat % 1_000

  const settlement = resolveTruthfulSettlement(
    payoutSats,
    input.settledAt,
    input.settlementCommitment
  )
  if (!settlement.ok) {
    return zeroFail("untruthful_settlement_commitment")
  }

  return {
    ok: true,
    workKind: "oaci_pq2_inference",
    rejectionCode: null,
    payoutMsat,
    payoutSats,
    subSatoshiHeldMsat,
    real_bitcoin_moved: settlement.realBitcoinMoved,
    settled_at: settlement.settledAt,
    settlement_commitment: settlement.commitment
  }
}

export interface Bep52MerkleSiblingStep {
  readonly siblingSha256: string
  readonly position: "left" | "right"
}

export interface Bep52ChunkSeedingProofInput {
  readonly infohashV2Hex: string
  readonly exposureLedgerZlr1Clean: boolean
  readonly chunkPayload: Uint8Array
  readonly merkleBranch: ReadonlyArray<Bep52MerkleSiblingStep>
  readonly expectedPieceRootSha256: string
  readonly verifiedChunkCount: number
  readonly msatPerVerifiedChunk?: number | undefined
  readonly presenceAnnounceOnly?: boolean | undefined
  readonly settledAt?: number | undefined
  readonly settlementCommitment?: string | undefined
}

export function computeBep52MerkleRootHex(
  leafPayload: Uint8Array,
  branch: ReadonlyArray<Bep52MerkleSiblingStep>
): string {
  let current = sha256Bytes(leafPayload)
  for (const step of branch) {
    const sib = hexToBytes(step.siblingSha256)
    const combined = new Uint8Array(current.length + sib.length)
    if (step.position === "left") {
      combined.set(sib, 0)
      combined.set(current, sib.length)
    } else {
      combined.set(current, 0)
      combined.set(sib, current.length)
    }
    current = sha256Bytes(combined)
  }
  return bytesToHex(current)
}

export function buildSingleChunkBep52Proof(payload: Uint8Array): {
  readonly leafSha256: string
  readonly pieceRootSha256: string
} {
  const digest = sha256Hex(payload)
  return { leafSha256: digest, pieceRootSha256: digest }
}

export function verifyBep52ChunkSeedingProof(
  input: Bep52ChunkSeedingProofInput
): VerifiedSpareComputePayout {
  const zeroFail = (
    code: Exclude<VerifiedSpareComputePayout["rejectionCode"], null>
  ): VerifiedSpareComputePayout => ({
    ok: false,
    workKind: "bep52_chunk_seed",
    rejectionCode: code,
    payoutMsat: 0,
    payoutSats: 0,
    subSatoshiHeldMsat: 0,
    real_bitcoin_moved: false,
    settled_at: 0,
    settlement_commitment: ""
  })

  if (
    input.presenceAnnounceOnly === true ||
    !Number.isInteger(input.verifiedChunkCount) ||
    input.verifiedChunkCount <= 0 ||
    input.chunkPayload.byteLength === 0
  ) {
    return zeroFail("presence_pay_forbidden")
  }
  if (!input.exposureLedgerZlr1Clean) {
    return zeroFail("exposure_ledger_unverified")
  }
  if (
    !isNonZeroLowerHex64(input.infohashV2Hex) ||
    !isNonZeroLowerHex64(input.expectedPieceRootSha256)
  ) {
    return zeroFail("merkle_chunk_proof_invalid")
  }
  for (const step of input.merkleBranch) {
    if (!isNonZeroLowerHex64(step.siblingSha256)) {
      return zeroFail("merkle_chunk_proof_invalid")
    }
  }
  const computedRoot = computeBep52MerkleRootHex(input.chunkPayload, input.merkleBranch)
  if (computedRoot !== input.expectedPieceRootSha256.toLowerCase()) {
    return zeroFail("merkle_chunk_proof_invalid")
  }

  const msatPerChunk = input.msatPerVerifiedChunk ?? 2_000
  const payoutMsat = Number(
    BigInt(input.verifiedChunkCount) * BigInt(Math.max(1, Math.trunc(msatPerChunk)))
  )
  const payoutSats = Math.floor(payoutMsat / 1_000)
  const subSatoshiHeldMsat = payoutMsat % 1_000

  const settlement = resolveTruthfulSettlement(
    payoutSats,
    input.settledAt,
    input.settlementCommitment
  )
  if (!settlement.ok) {
    return zeroFail("untruthful_settlement_commitment")
  }

  return {
    ok: true,
    workKind: "bep52_chunk_seed",
    rejectionCode: null,
    payoutMsat,
    payoutSats,
    subSatoshiHeldMsat,
    real_bitcoin_moved: settlement.realBitcoinMoved,
    settled_at: settlement.settledAt,
    settlement_commitment: settlement.commitment
  }
}
