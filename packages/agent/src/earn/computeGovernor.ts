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
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { isNonZeroLowerHex64 } from "@openagentsinc/shared/plugin-vnext.ts"
import { bytesToHex, hexToBytes, sha256Bytes, sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

export const OACI_PQ2_SUITE_ID = 0x0301 as const
export const DEFAULT_EARN_METAL_LOCK_PATH = "/tmp/psionic-metal-heavy.lock" as const
export const DEFAULT_EARN_MAX_GPU_TEMP_C = 80 as const
export const DEFAULT_EARN_GPU_IDLE_AFTER_SEC = 120 as const
export const DEFAULT_EARN_MIN_APFS_FREE_GIB = 35 as const
export const DEFAULT_MAX_WIRED_COMPRESSOR_PERCENT = 78 as const
export const DEFAULT_LOCAL_KV_RESERVE_PERCENT = 25 as const
export const SNAPSHOT_A_MAGIC_ID = "QW4PMMAP" as const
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
  | "wired_compressor_ceiling_breached"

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
  readonly wiredCompressorPercent?: number | undefined
  readonly maxWiredCompressorPercent?: number | undefined
  readonly localKvReservePercent?: number | undefined
  readonly snapshotAQw4pmmapHot?: boolean | undefined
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
  readonly wiredCompressorPercent: number
  readonly maxWiredCompressorPercent: number
  readonly localKvReservePercent: number
  readonly snapshotAQw4pmmapHot: boolean
  readonly meshPrefillChunkBudget: number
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
  readonly wiredCompressorPercent: number
} {
  let onBattery = false
  let gpuTempC = 46
  let apfsFreeGib = 120
  let wiredCompressorPercent = 42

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
    try {
      const vmOut = execFileSync("/usr/bin/vm_stat", [], {
        encoding: "utf8",
        timeout: 1_000,
        stdio: ["ignore", "pipe", "ignore"]
      })
      const readPages = (label: RegExp): number => {
        const m = label.exec(vmOut)
        return m?.[1] ? Number.parseInt(m[1], 10) || 0 : 0
      }
      const pageMatch = /page size of (\d+) bytes/i.exec(vmOut)
      const pageSize = pageMatch?.[1] ? Number.parseInt(pageMatch[1], 10) : 16_384
      const wired = readPages(/Pages wired down:\s+(\d+)/i)
      const compressor = readPages(/Pages occupied by compressor:\s+(\d+)/i)
      const totalMem = os.totalmem()
      if (totalMem > 0 && pageSize > 0) {
        wiredCompressorPercent = Math.min(
          100,
          Math.round((((wired + compressor) * pageSize) / totalMem) * 100)
        )
      }
    } catch {
      wiredCompressorPercent = 42
    }
  } else if (process.platform === "linux") {
    try {
      const stat = fs.statfsSync("/")
      apfsFreeGib = Math.floor((Number(stat.bavail) * Number(stat.bsize)) / 1024 ** 3)
    } catch {
      apfsFreeGib = 120
    }
  }

  return { onBattery, gpuTempC, apfsFreeGib, wiredCompressorPercent }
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
  const maxWiredCompressorPercent =
    input.maxWiredCompressorPercent ?? DEFAULT_MAX_WIRED_COMPRESSOR_PERCENT
  const localKvReservePercent = Math.max(
    0,
    Math.min(90, Math.trunc(input.localKvReservePercent ?? DEFAULT_LOCAL_KV_RESERVE_PERCENT))
  )
  const snapshotAQw4pmmapHot = input.snapshotAQw4pmmapHot ?? true
  const lockPath = input.metalLockPath ?? DEFAULT_EARN_METAL_LOCK_PATH

  const needsHostProbe =
    (input.onBattery === undefined && input.isOnAcPower === undefined) ||
    input.gpuTempC === undefined ||
    input.apfsFreeGib === undefined
  const hostProbe = needsHostProbe
    ? probeLocalPowerThermalAndDisk()
    : { onBattery: false, gpuTempC: 46, apfsFreeGib: 120, wiredCompressorPercent: 42 }

  const onBattery =
    input.onBattery !== undefined
      ? input.onBattery
      : input.isOnAcPower !== undefined
        ? !input.isOnAcPower
        : hostProbe.onBattery
  const gpuTempC = input.gpuTempC ?? hostProbe.gpuTempC
  const apfsFreeGib = input.apfsFreeGib ?? hostProbe.apfsFreeGib
  const wiredCompressorPercent =
    input.wiredCompressorPercent ?? (needsHostProbe ? hostProbe.wiredCompressorPercent : 42)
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
    wiredCompressorPercent,
    maxWiredCompressorPercent,
    localKvReservePercent,
    snapshotAQw4pmmapHot,
    meshPrefillChunkBudget:
      admitted && !input.foregroundOwnerActive
        ? Math.max(1, Math.floor((100 - localKvReservePercent) / 10))
        : 0,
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
  if (
    !Number.isFinite(wiredCompressorPercent) ||
    !Number.isFinite(maxWiredCompressorPercent) ||
    wiredCompressorPercent > maxWiredCompressorPercent
  ) {
    return finish(
      false,
      "wired_compressor_ceiling_breached",
      `Refused background compute (#14688): wired+compressor ${wiredCompressorPercent}% exceeds ${maxWiredCompressorPercent}% ceiling.`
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
  private readonly jobs = new Map<number, RunningBackgroundJob & { onPreempt?: (() => void) | undefined }>()
  private lastPreemption: ForegroundPreemptionReceipt | null = null
  private meshPrefillChunks = 8

  constructor(baseConfig: SpareComputeGovernorInput = {}) {
    this.baseConfig = baseConfig
    const reserve = Math.max(
      0,
      Math.min(90, Math.trunc(baseConfig.localKvReservePercent ?? DEFAULT_LOCAL_KV_RESERVE_PERCENT))
    )
    this.meshPrefillChunks = baseConfig.foregroundOwnerActive
      ? 0
      : Math.max(1, Math.floor((100 - reserve) / 10))
  }

  getActiveJobCount(): number {
    return this.jobs.size
  }

  getMeshPrefillChunksRemaining(): number {
    if (this.activeCounts.LOCAL > 0 || this.baseConfig.foregroundOwnerActive) return 0
    return this.meshPrefillChunks
  }

  isSnapshotAHot(): boolean {
    return this.baseConfig.snapshotAQw4pmmapHot ?? true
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
    if (incomingPriority === "LOCAL") {
      this.meshPrefillChunks = 0
    }
    const victims: Array<RunningBackgroundJob & { onPreempt?: (() => void) | undefined }> = []
    for (const job of this.jobs.values()) {
      if (EARN_PRIORITY_RANK[job.priority] < targetRank) {
        victims.push(job)
      }
    }
    for (const v of victims) {
      this.jobs.delete(v.id)
      v.controller.abort(`preempted_by_${incomingPriority.toLowerCase()}_${trigger}`)
      v.onPreempt?.()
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
      if (this.activeCounts.LOCAL === 0 && !this.baseConfig.foregroundOwnerActive) {
        const reserve = Math.max(
          0,
          Math.min(
            90,
            Math.trunc(this.baseConfig.localKvReservePercent ?? DEFAULT_LOCAL_KV_RESERVE_PERCENT)
          )
        )
        this.meshPrefillChunks = Math.max(1, Math.floor((100 - reserve) / 10))
      }
    }
  }

  async runGovernedAsync<A>(
    overrides: SpareComputeGovernorInput,
    task: (signal: AbortSignal) => Promise<A>
  ): Promise<GovernedExecutionResult<A>> {
    const priority: EarnWorkloadPriority =
      overrides.workloadPriority ?? this.baseConfig.workloadPriority ?? "MESH"
    if (priority === "LOCAL" || priority === "TRUSTED") {
      this.notifyForegroundActivity(
        priority === "LOCAL" ? "prompt" : "trusted_rpc",
        priority
      )
    }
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
    let resolvePreempt!: () => void
    const preemptPromise = new Promise<"__preempted__">((resolve) => {
      resolvePreempt = () => resolve("__preempted__")
    })
    this.activeCounts[priority] += 1
    this.jobs.set(id, { id, priority, controller, onPreempt: resolvePreempt })
    try {
      const raced = await Promise.race([
        task(controller.signal).then((v) => ({ tag: "done" as const, value: v })),
        preemptPromise.then(() => ({ tag: "preempted" as const }))
      ])
      if (raced.tag === "preempted" || controller.signal.aborted) {
        return {
          ok: false,
          status: "preempted",
          reason: "preempted_by_foreground",
          admission,
          preemptionReceipt: this.lastPreemption ?? undefined
        }
      }
      return { ok: true, status: "completed", value: raced.value, admission }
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
      this.activeCounts[priority] = Math.max(0, this.activeCounts[priority] - 1)
      if (this.activeCounts.LOCAL === 0 && !this.baseConfig.foregroundOwnerActive) {
        const reserve = Math.max(
          0,
          Math.min(
            90,
            Math.trunc(this.baseConfig.localKvReservePercent ?? DEFAULT_LOCAL_KV_RESERVE_PERCENT)
          )
        )
        this.meshPrefillChunks = Math.max(1, Math.floor((100 - reserve) / 10))
      }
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

// ---------------------------------------------------------------------------
// Bidirectional Sync: `~/.openagents/earn/earn.toml` <-> `~/.openagents/psionic-code/earn.json`
// ---------------------------------------------------------------------------

export interface SyncedEarnGovernorSettings {
  readonly enabled: boolean
  readonly optInWhenLive: boolean
  readonly onlyOnAc: boolean
  readonly maxGpuTempC: number
  readonly gpuIdleAfterSec: number
  readonly localKvReservePercent: number
  readonly maxWiredCompressorPercent: number
  readonly minApfsFreeGib: number
  readonly snapshotAQw4pmmapHot: boolean
}

export function resolveEarnTomlPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "earn", "earn.toml")
}

export function resolvePsionicEarnJsonPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "earn.json")
}

export function parseEarnGovernorToml(rawToml: string): Partial<SyncedEarnGovernorSettings> {
  const out: Record<string, unknown> = {}
  for (const rawLine of rawToml.split("\n")) {
    const line = rawLine.replace(/#.*$/, "").trim()
    if (!line || line.startsWith("[")) continue
    const eq = line.indexOf("=")
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "")
    const parseBool = (): boolean | undefined =>
      val === "true" ? true : val === "false" ? false : undefined
    const parseNum = (): number | undefined => {
      const n = Number(val)
      return Number.isFinite(n) ? n : undefined
    }
    if (key === "enabled") out["enabled"] = parseBool()
    else if (key === "opt_in_when_live") out["optInWhenLive"] = parseBool()
    else if (key === "only_on_ac") out["onlyOnAc"] = parseBool()
    else if (key === "max_gpu_temp_c") out["maxGpuTempC"] = parseNum()
    else if (key === "gpu_idle_after_sec") out["gpuIdleAfterSec"] = parseNum()
    else if (key === "local_kv_reserve_percent") out["localKvReservePercent"] = parseNum()
    else if (key === "max_wired_compressor_percent") out["maxWiredCompressorPercent"] = parseNum()
    else if (key === "min_apfs_free_gib") out["minApfsFreeGib"] = parseNum()
    else if (key === "snapshot_a_qw4pmmap_hot") out["snapshotAQw4pmmapHot"] = parseBool()
  }
  return out as Partial<SyncedEarnGovernorSettings>
}

export function serializeEarnGovernorToml(settings: SyncedEarnGovernorSettings): string {
  return [
    "# OpenAgents Owner-First Compute Governor (~/.openagents/earn/earn.toml)",
    "[governor]",
    `enabled = ${String(settings.enabled)}`,
    `opt_in_when_live = ${String(settings.optInWhenLive)}`,
    `only_on_ac = ${String(settings.onlyOnAc)}`,
    `max_gpu_temp_c = ${Math.trunc(settings.maxGpuTempC)}`,
    `gpu_idle_after_sec = ${Math.trunc(settings.gpuIdleAfterSec)}`,
    `local_kv_reserve_percent = ${Math.trunc(settings.localKvReservePercent)}`,
    `max_wired_compressor_percent = ${Math.trunc(settings.maxWiredCompressorPercent)}`,
    `min_apfs_free_gib = ${Math.trunc(settings.minApfsFreeGib)}`,
    `snapshot_a_qw4pmmap_hot = ${String(settings.snapshotAQw4pmmapHot)}`,
    `snapshot_a_magic = "${SNAPSHOT_A_MAGIC_ID}"`,
    ""
  ].join("\n")
}

function writeAtomic0600(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmp, filePath)
}

export function syncEarnGovernorConfigFiles(
  homeDir: string = os.homedir(),
  patch?: Partial<SyncedEarnGovernorSettings>
): SyncedEarnGovernorSettings {
  const tomlPath = resolveEarnTomlPath(homeDir)
  const jsonPath = resolvePsionicEarnJsonPath(homeDir)

  let tomlMtime = 0
  let jsonMtime = 0
  let tomlParsed: Partial<SyncedEarnGovernorSettings> = {}
  let jsonDoc: Record<string, unknown> | null = null

  try {
    const st = fs.statSync(tomlPath)
    tomlMtime = st.mtimeMs
    tomlParsed = parseEarnGovernorToml(fs.readFileSync(tomlPath, "utf8"))
  } catch {
    // absent
  }

  try {
    const st = fs.statSync(jsonPath)
    jsonMtime = st.mtimeMs
    const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as unknown
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      jsonDoc = parsed as Record<string, unknown>
    }
  } catch {
    // absent
  }

  const lanesObj =
    jsonDoc && typeof jsonDoc["lanes"] === "object" && jsonDoc["lanes"] !== null
      ? (jsonDoc["lanes"] as Record<string, unknown>)
      : {}
  const computeObj =
    typeof lanesObj["compute"] === "object" && lanesObj["compute"] !== null
      ? (lanesObj["compute"] as Record<string, unknown>)
      : {}

  const jsonSettings: Partial<SyncedEarnGovernorSettings> = {
    ...(typeof jsonDoc?.["enabled"] === "boolean" ? { enabled: jsonDoc["enabled"] } : {}),
    ...(typeof computeObj["optInWhenLive"] === "boolean"
      ? { optInWhenLive: computeObj["optInWhenLive"] }
      : {}),
    ...(typeof computeObj["onlyOnAc"] === "boolean" ? { onlyOnAc: computeObj["onlyOnAc"] } : {}),
    ...(typeof computeObj["maxGpuTempC"] === "number"
      ? { maxGpuTempC: computeObj["maxGpuTempC"] }
      : {}),
    ...(typeof computeObj["gpuIdleAfterSec"] === "number"
      ? { gpuIdleAfterSec: computeObj["gpuIdleAfterSec"] }
      : {})
  }

  const newerFirst =
    tomlMtime > jsonMtime
      ? { ...jsonSettings, ...tomlParsed }
      : { ...tomlParsed, ...jsonSettings }

  const merged: SyncedEarnGovernorSettings = {
    enabled: patch?.enabled ?? newerFirst.enabled ?? true,
    optInWhenLive: patch?.optInWhenLive ?? newerFirst.optInWhenLive ?? false,
    onlyOnAc: patch?.onlyOnAc ?? newerFirst.onlyOnAc ?? true,
    maxGpuTempC: Math.max(
      40,
      Math.min(100, Math.trunc(patch?.maxGpuTempC ?? newerFirst.maxGpuTempC ?? DEFAULT_EARN_MAX_GPU_TEMP_C))
    ),
    gpuIdleAfterSec: Math.max(
      0,
      Math.min(
        86_400,
        Math.trunc(patch?.gpuIdleAfterSec ?? newerFirst.gpuIdleAfterSec ?? DEFAULT_EARN_GPU_IDLE_AFTER_SEC)
      )
    ),
    localKvReservePercent: Math.max(
      0,
      Math.min(
        90,
        Math.trunc(
          patch?.localKvReservePercent ??
            newerFirst.localKvReservePercent ??
            DEFAULT_LOCAL_KV_RESERVE_PERCENT
        )
      )
    ),
    maxWiredCompressorPercent: Math.max(
      50,
      Math.min(
        95,
        Math.trunc(
          patch?.maxWiredCompressorPercent ??
            newerFirst.maxWiredCompressorPercent ??
            DEFAULT_MAX_WIRED_COMPRESSOR_PERCENT
        )
      )
    ),
    minApfsFreeGib: Math.max(
      5,
      Math.trunc(patch?.minApfsFreeGib ?? newerFirst.minApfsFreeGib ?? DEFAULT_EARN_MIN_APFS_FREE_GIB)
    ),
    snapshotAQw4pmmapHot: patch?.snapshotAQw4pmmapHot ?? newerFirst.snapshotAQw4pmmapHot ?? true
  }

  writeAtomic0600(tomlPath, serializeEarnGovernorToml(merged))
  if (jsonDoc !== null || patch !== undefined) {
    const baseDoc = jsonDoc ?? {
      schema: "openagents.psionic-code.earn-state.v1",
      enabled: merged.enabled,
      showRailHints: true,
      defaultTraceVisibility: "private",
      defaultTraceAttribution: "npub",
      acceptedTermsVersion: null,
      acceptedTermsSha256: null,
      lanes: {
        traces: { enabled: true },
        compute: {
          optInWhenLive: merged.optInWhenLive,
          onlyOnAc: merged.onlyOnAc,
          gpuIdleAfterSec: merged.gpuIdleAfterSec,
          maxGpuTempC: merged.maxGpuTempC
        },
        githubIssues: { optInWhenLive: false },
        bugReports: { optInWhenLive: true },
        psionicOptimization: { optInWhenLive: false }
      },
      stats: { settledTraceCount: 0, totalEarnedSats: 0, lastSoldAtMs: null },
      receipts: []
    }
    const nextLanes =
      typeof baseDoc["lanes"] === "object" && baseDoc["lanes"] !== null
        ? (baseDoc["lanes"] as Record<string, unknown>)
        : {}
    const updatedDoc = {
      ...baseDoc,
      enabled: merged.enabled,
      lanes: {
        ...nextLanes,
        compute: {
          ...computeObj,
          optInWhenLive: merged.optInWhenLive,
          onlyOnAc: merged.onlyOnAc,
          gpuIdleAfterSec: merged.gpuIdleAfterSec,
          maxGpuTempC: merged.maxGpuTempC
        }
      }
    }
    writeAtomic0600(jsonPath, `${JSON.stringify(updatedDoc, null, 2)}\n`)
  }

  return merged
}

// ---------------------------------------------------------------------------
// Lane 2a: Tier-0 CPU Validator (`5–50 sats`/batch) & Tier-1 `W4` Rollout (`85/15` W+V Split)
// ---------------------------------------------------------------------------

export interface Tier0ValidatorBatchProofInput {
  readonly batchId: string
  readonly validatorPubkey: string
  readonly so09FramesVerified: number
  readonly fenixExecReceiptsVerified: number
  readonly ir7WitnessesVerified: number
  readonly exposureAuditsClean: boolean
  readonly maxFrameLatencyMs: number
  readonly presenceOnly?: boolean | undefined
}

export interface Tier0ValidatorBatchSettlement {
  readonly ok: boolean
  readonly rejectionCode:
    | null
    | "presence_pay_forbidden"
    | "invalid_validator_pubkey"
    | "so09_latency_exceeded"
    | "exposure_audit_failed"
  readonly payoutSats: number
}

export function verifyTier0ValidatorBatchProof(
  input: Tier0ValidatorBatchProofInput
): Tier0ValidatorBatchSettlement {
  const totalVerified =
    Math.max(0, Math.trunc(input.so09FramesVerified)) +
    Math.max(0, Math.trunc(input.fenixExecReceiptsVerified)) +
    Math.max(0, Math.trunc(input.ir7WitnessesVerified))
  if (input.presenceOnly === true || totalVerified <= 0) {
    return { ok: false, rejectionCode: "presence_pay_forbidden", payoutSats: 0 }
  }
  if (!isNonZeroLowerHex64(input.validatorPubkey)) {
    return { ok: false, rejectionCode: "invalid_validator_pubkey", payoutSats: 0 }
  }
  if (!Number.isFinite(input.maxFrameLatencyMs) || input.maxFrameLatencyMs > 20) {
    return { ok: false, rejectionCode: "so09_latency_exceeded", payoutSats: 0 }
  }
  if (!input.exposureAuditsClean) {
    return { ok: false, rejectionCode: "exposure_audit_failed", payoutSats: 0 }
  }
  const payoutSats = Math.max(5, Math.min(50, 5 + Math.floor(totalVerified / 4)))
  return { ok: true, rejectionCode: null, payoutSats }
}

export interface Tier1W4RolloutSettlementInput {
  readonly shardId: string
  readonly workerPubkey: string
  readonly validatorPubkey: string
  readonly totalRewardSats: number
  readonly groupSizeG: number
  readonly nPass: number
  readonly sandboxNetworkNone: boolean
  readonly testExitCode: number
  readonly verdict: "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE"
}

export interface Tier1W4RolloutSettlementResult {
  readonly ok: boolean
  readonly rejectionCode:
    | null
    | "self_validation_forbidden"
    | "invalid_pubkey"
    | "network_isolation_required"
    | "tw_admit_shard_rejected"
  readonly verdict: "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE"
  readonly workerSats: number
  readonly validatorSats: number
  readonly withheldCheaterSats: number
  readonly conservedTotalSats: number
}

/**
 * Settles Tier-1 GPU `W4` Fenix × Tassadar rollouts (`85%` worker / `15%` validator):
 *   - Enforces `workerPubkey !== validatorPubkey` (`self_validation_forbidden`).
 *   - On `PA_VERDICT_STRIKE`, withholds the cheater's `85%` leg (`workerSats = 0`) while
 *     **still paying the honest validator's `15%` leg** (`validatorSats`)!
 */
export function verifyTier1W4RolloutSettlement(
  input: Tier1W4RolloutSettlementInput
): Tier1W4RolloutSettlementResult {
  const workerPk = input.workerPubkey.trim().toLowerCase()
  const validatorPk = input.validatorPubkey.trim().toLowerCase()
  if (!isNonZeroLowerHex64(workerPk) || !isNonZeroLowerHex64(validatorPk)) {
    return {
      ok: false,
      rejectionCode: "invalid_pubkey",
      verdict: input.verdict,
      workerSats: 0,
      validatorSats: 0,
      withheldCheaterSats: 0,
      conservedTotalSats: 0
    }
  }
  if (workerPk === validatorPk) {
    return {
      ok: false,
      rejectionCode: "self_validation_forbidden",
      verdict: input.verdict,
      workerSats: 0,
      validatorSats: 0,
      withheldCheaterSats: 0,
      conservedTotalSats: 0
    }
  }
  if (!input.sandboxNetworkNone) {
    return {
      ok: false,
      rejectionCode: "network_isolation_required",
      verdict: input.verdict,
      workerSats: 0,
      validatorSats: 0,
      withheldCheaterSats: 0,
      conservedTotalSats: 0
    }
  }

  const totalSats = Math.max(0, Math.trunc(input.totalRewardSats))
  const validatorLeg = Math.floor((totalSats * 15) / 100)
  const workerLeg = totalSats - validatorLeg

  if (input.verdict === "PA_VERDICT_STRIKE") {
    return {
      ok: true,
      rejectionCode: null,
      verdict: "PA_VERDICT_STRIKE",
      workerSats: 0,
      validatorSats: validatorLeg,
      withheldCheaterSats: workerLeg,
      conservedTotalSats: validatorLeg + workerLeg
    }
  }

  if (input.testExitCode !== 0 || input.nPass < 1 || input.nPass >= input.groupSizeG) {
    return {
      ok: false,
      rejectionCode: "tw_admit_shard_rejected",
      verdict: "PA_VERDICT_PASS",
      workerSats: 0,
      validatorSats: 0,
      withheldCheaterSats: 0,
      conservedTotalSats: 0
    }
  }

  return {
    ok: true,
    rejectionCode: null,
    verdict: "PA_VERDICT_PASS",
    workerSats: workerLeg,
    validatorSats: validatorLeg,
    withheldCheaterSats: 0,
    conservedTotalSats: workerLeg + validatorLeg
  }
}

// ---------------------------------------------------------------------------
// Effect v4 Service & Layer (`ComputeGovernorService`)
// ---------------------------------------------------------------------------

export interface ComputeGovernorServiceApi {
  readonly governor: SharedOwnerFirstGovernor
  readonly syncConfig: (
    patch?: Partial<SyncedEarnGovernorSettings>
  ) => Effect.Effect<SyncedEarnGovernorSettings>
  readonly evaluateAdmission: (
    overrides?: SpareComputeGovernorInput
  ) => Effect.Effect<SpareComputeAdmissionDecision>
  readonly preemptForeground: (
    trigger?: ForegroundPreemptionReceipt["trigger"],
    priority?: EarnWorkloadPriority
  ) => Effect.Effect<ForegroundPreemptionReceipt>
}

export class ComputeGovernorService extends Context.Service<
  ComputeGovernorService,
  ComputeGovernorServiceApi
>()("@openagentsinc/agent/earn/ComputeGovernorService") {}

export function makeComputeGovernorLayer(options?: {
  readonly homeDir?: string | undefined
  readonly defaults?: SpareComputeGovernorInput | undefined
}): Layer.Layer<ComputeGovernorService> {
  return Layer.effect(
    ComputeGovernorService,
    Effect.sync(() => {
      const governor = new SharedOwnerFirstGovernor(options?.defaults)
      return ComputeGovernorService.of({
        governor,
        syncConfig: Effect.fn("ComputeGovernor.syncConfig")((patch) =>
          Effect.sync(() => syncEarnGovernorConfigFiles(options?.homeDir, patch))
        ),
        evaluateAdmission: Effect.fn("ComputeGovernor.evaluateAdmission")((overrides) =>
          Effect.sync(() =>
            evaluateSpareComputeAdmission({
              ...options?.defaults,
              ...overrides,
              foregroundOwnerActive:
                overrides?.foregroundOwnerActive ?? governor.getHighestActivePriority() === "LOCAL",
              activeHighestPriority:
                overrides?.activeHighestPriority ?? governor.getHighestActivePriority()
            })
          )
        ),
        preemptForeground: Effect.fn("ComputeGovernor.preemptForeground")(
          (trigger = "prompt", priority = "LOCAL") =>
            Effect.sync(() => governor.notifyForegroundActivity(trigger, priority))
        )
      })
    })
  )
}
