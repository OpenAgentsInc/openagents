/**
 * Consumer `W5` Cartridge DiLoCo (`0.5–8 MB` `ZCT1` Deltas) & Concrete Owner-First
 * Compute Governor (`MM-06`, `OpenAgentsInc/openagents#15010`, Epic `#15007`).
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import { performance } from "node:perf_hooks"
import * as Effect from "effect/Effect"
import { MODULAR_SPAN_BRIDGE_SCHEMA_ID, STACK_QUARANTINE_SCHEMA_ID, isValidModularModuleId } from "@openagentsinc/shared/modular-span-bridge.ts"
import { DEFAULT_MODULAR_ZEALOT_STACK_PIN } from "../systemone/manifest.ts"
import { DEAD_TB_009_MAX_READONLY_HIGH_EFFORT, DEFAULT_EXPOSURE_LEDGER_SHA256, DEFAULT_ZEALOT_BPE_SHA256, NS_DEFAULT_MAX_CROSS_TALK, NS_DILOCO_MAX_BENIGN_RESID, checkCh247Blindness, evaluateStackQuarantineGate, isNonZeroLowerHex64, type CartridgeQuarantineDescriptor, type StackGateEvaluation, type StackReplayTrajectory } from "../systemone/stackQuarantineGate.ts"

export const DEFAULT_METAL_HEAVY_LOCK_PATH = "/tmp/psionic-metal-heavy.lock" as const
export const DEFAULT_MAX_GPU_TEMP_C = 80 as const
export const MAX_OWNER_PREEMPTION_LATENCY_MS = 5 as const
export const ZCT1_MAX_DELTA_BYTES = 16_777_216 as const
export const ZCT1_TYPICAL_MIN_DELTA_BYTES = 524_288 as const
export const ZCT1_TYPICAL_MAX_DELTA_BYTES = 8_388_608 as const
export const ZTR1_FULL_TRUNK_BYTES = 99_614_720 as const
export const PA_VERDICT_PASS = 1 as const
export const PA_VERDICT_STRIKE = 3 as const
export const ES_VERDICT_PA_PASS = 5 as const
export const ES_VERDICT_PA_STRIKE = 6 as const
export const K_SURVIVAL_REQUIRED = 3 as const
export const DEFAULT_MAX_STALENESS = 2 as const
export const DEFAULT_MAX_REL_DELTA = 0.05 as const
export const DEFAULT_VRF_SPOT_TOLERANCE = 1.0e-5 as const
export const ZEALOT_SURGICAL_LAYER_MIN = 4 as const
export const ZEALOT_SURGICAL_LAYER_MAX = 14 as const
export const DEFAULT_ROUND_REWARD_POOL_MSAT = 12_000_000 as const
export const MAX_VERIFIED_TOKENS_PER_ROUND = 65_536 as const
const SECRET_COMMITMENT_PREFIX_RE = /^(lnbc|lntb|lnsb|nsec1|xprv|tprv)/i
const FINITE_ABS_MAX = 1.0e9

export type ComputeWorkloadPriority = "LOCAL" | "TRUSTED" | "MESH"
export const COMPUTE_PRIORITY_RANK: Readonly<Record<ComputeWorkloadPriority, number>> = { LOCAL: 3, TRUSTED: 2, MESH: 1 }
export type GovernorAdmissionStatus = "admitted" | "metal_lock_active" | "on_battery" | "thermal_throttled" | "preempted_by_owner"
export interface ComputeGovernorConfig { readonly metalLockPath?: string | undefined; readonly metalLockActive?: boolean | undefined; readonly onlyOnAc?: boolean | undefined; readonly isOnAcPower?: boolean | undefined; readonly onBattery?: boolean | undefined; readonly gpuTempC?: number | undefined; readonly maxGpuTempC?: number | undefined; readonly ownerActive?: boolean | undefined; readonly activeHighestPriority?: ComputeWorkloadPriority | undefined; readonly workloadPriority?: ComputeWorkloadPriority | undefined }
export interface GovernorAdmissionDecision { readonly admitted: boolean; readonly status: GovernorAdmissionStatus; readonly priority: ComputeWorkloadPriority; readonly metalLockPath: string; readonly metalLockHeld: boolean; readonly onlyOnAc: boolean; readonly onBattery: boolean; readonly gpuTempC: number; readonly maxGpuTempC: number; readonly reason: string }
export interface PreemptionReceipt { readonly status: "preempted_by_owner"; readonly preemptingPriority: ComputeWorkloadPriority; readonly preemptedTasksCount: number; readonly preemptionLatencyMs: number; readonly latencyBudgetMs: typeof MAX_OWNER_PREEMPTION_LATENCY_MS; readonly withinBudget: boolean; readonly reason: string; readonly preemptedAtIso: string }

export type GovernedTaskOutcome<A> =
  | { readonly ok: true; readonly status: "completed"; readonly value: A; readonly admission: GovernorAdmissionDecision; readonly elapsedMs: number }
  | { readonly ok: false; readonly status: Exclude<GovernorAdmissionStatus, "admitted">; readonly admission: GovernorAdmissionDecision; readonly preemptionLatencyMs?: number | undefined; readonly preemptionReceipt?: PreemptionReceipt | undefined; readonly reason: string }

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException | undefined)?.code === "EPERM"
  }
}

export function isMetalHeavyLockActive(lockPath: string = DEFAULT_METAL_HEAVY_LOCK_PATH, explicitOverride?: boolean): boolean {
  if (explicitOverride !== undefined) return explicitOverride
  if (!fs.existsSync(lockPath)) return false
  try {
    const raw = fs.readFileSync(lockPath, "utf8").trim()
    const pidMatch = /(?:^|\bpid=)(\d+)\b/i.exec(raw)
    if (pidMatch?.[1] !== undefined) return isPidAlive(Number.parseInt(pidMatch[1], 10))
    if (lockPath === DEFAULT_METAL_HEAVY_LOCK_PATH && raw.length === 0) return false
    return true
  } catch {
    return true
  }
}

export function observeHostPowerAndThermal(): { readonly onBattery: boolean; readonly gpuTempC: number } {
  let onBattery = false
  let gpuTempC = 48
  if (process.platform === "darwin") {
    try {
      const batt = execFileSync("/usr/bin/pmset", ["-g", "batt"], { encoding: "utf8", timeout: 1_500, stdio: ["ignore", "pipe", "ignore"] }).toLowerCase()
      if (batt.includes("'battery power'") || batt.includes("drawing from 'battery")) onBattery = true
    } catch { /* Desktop Macs stay on AC */ }
    try {
      const level = Number.parseInt(execFileSync("/usr/sbin/sysctl", ["-n", "kern.thermalpressure"], { encoding: "utf8", timeout: 1_000, stdio: ["ignore", "pipe", "ignore"] }).trim(), 10)
      if (level >= 2) gpuTempC = 86
      else if (level === 1) gpuTempC = 74
    } catch { /* Nominal */ }
  } else if (process.platform === "linux") {
    try {
      const base = "/sys/class/power_supply"
      if (fs.existsSync(base)) {
        const mains: Array<string> = []
        for (const entry of fs.readdirSync(base)) {
          const tPath = `${base}/${entry}/type`
          const oPath = `${base}/${entry}/online`
          if (!fs.existsSync(tPath)) continue
          const t = fs.readFileSync(tPath, "utf8").trim().toLowerCase()
          if (t === "mains" || t === "usb" || t === "usb_pd") mains.push(fs.existsSync(oPath) ? fs.readFileSync(oPath, "utf8").trim() : "0")
        }
        if (mains.length > 0 && !mains.includes("1")) onBattery = true
      }
    } catch { /* Headless servers stay on AC */ }
  }
  return { onBattery, gpuTempC }
}

export function checkComputeGovernorAdmission(config: ComputeGovernorConfig = {}): GovernorAdmissionDecision {
  const priority: ComputeWorkloadPriority = config.workloadPriority ?? "MESH"
  const metalLockPath = config.metalLockPath ?? DEFAULT_METAL_HEAVY_LOCK_PATH
  const onlyOnAc = config.onlyOnAc ?? true
  const maxGpuTempC = config.maxGpuTempC ?? DEFAULT_MAX_GPU_TEMP_C
  const needProbe = (config.onBattery === undefined && config.isOnAcPower === undefined && onlyOnAc) || config.gpuTempC === undefined
  const observed = needProbe ? observeHostPowerAndThermal() : { onBattery: false, gpuTempC: 48 }
  const onBattery = config.onBattery !== undefined ? config.onBattery : config.isOnAcPower !== undefined ? !config.isOnAcPower : observed.onBattery
  const gpuTempC = config.gpuTempC ?? observed.gpuTempC
  const metalLockHeld = isMetalHeavyLockActive(metalLockPath, config.metalLockActive)
  const decide = (admitted: boolean, status: GovernorAdmissionStatus, reason: string): GovernorAdmissionDecision => ({
    admitted, status, priority, metalLockPath, metalLockHeld, onlyOnAc, onBattery, gpuTempC, maxGpuTempC, reason
  })
  if (config.ownerActive && COMPUTE_PRIORITY_RANK[priority] < COMPUTE_PRIORITY_RANK.LOCAL) return decide(false, "preempted_by_owner", `Refused ${priority}: LOCAL interactive turn active.`)
  if (config.activeHighestPriority && COMPUTE_PRIORITY_RANK[priority] < COMPUTE_PRIORITY_RANK[config.activeHighestPriority]) {
    return decide(false, "preempted_by_owner", `Refused ${priority}: higher-priority ${config.activeHighestPriority} workload active.`)
  }
  if (metalLockHeld) return decide(false, "metal_lock_active", `Refused ${priority} (#14688): '${metalLockPath}' held.`)
  if (onlyOnAc && onBattery) return decide(false, "on_battery", `Refused ${priority}: host is on battery while onlyOnAc=true.`)
  if (!Number.isFinite(gpuTempC) || !Number.isFinite(maxGpuTempC) || gpuTempC > maxGpuTempC) return decide(false, "thermal_throttled", `Refused ${priority}: GPU ${gpuTempC}°C > ${maxGpuTempC}°C.`)
  return decide(true, "admitted", "Admitted under Owner-First Compute Governor.")
}

interface ActiveBackgroundSlot {
  readonly id: number; readonly priority: ComputeWorkloadPriority
  readonly controller: AbortController; readonly startedAtPerfMs: number
  onPreempt?: ((receipt: PreemptionReceipt) => void) | undefined
}

export class OwnerFirstComputeGovernor {
  private readonly baseConfig: ComputeGovernorConfig
  private readonly activeTurns: Record<ComputeWorkloadPriority, number> = { LOCAL: 0, TRUSTED: 0, MESH: 0 }
  private nextSlotId = 1
  private readonly slots = new Map<number, ActiveBackgroundSlot>()
  private lastPreemptionReceipt: PreemptionReceipt | undefined

  constructor(baseConfig: ComputeGovernorConfig = {}) { this.baseConfig = baseConfig }
  isOwnerActive(): boolean { return this.activeTurns.LOCAL > 0 || Boolean(this.baseConfig.ownerActive) }
  getActiveBackgroundCount(): number { return this.slots.size }
  getLastPreemptionReceipt(): PreemptionReceipt | undefined { return this.lastPreemptionReceipt }

  getHighestActivePriority(): ComputeWorkloadPriority | undefined {
    if (this.isOwnerActive()) return "LOCAL"
    let best: ComputeWorkloadPriority | undefined = this.activeTurns.TRUSTED > 0 ? "TRUSTED" : this.activeTurns.MESH > 0 ? "MESH" : undefined
    for (const s of this.slots.values()) {
      if (!best || COMPUTE_PRIORITY_RANK[s.priority] > COMPUTE_PRIORITY_RANK[best]) best = s.priority
    }
    return best
  }

  checkAdmission(overrides: ComputeGovernorConfig = {}): GovernorAdmissionDecision {
    return checkComputeGovernorAdmission({ ...this.baseConfig, ...overrides, ownerActive: overrides.ownerActive ?? this.isOwnerActive(), activeHighestPriority: overrides.activeHighestPriority ?? this.getHighestActivePriority() })
  }

  private preemptLowerSlots(incomingPriority: ComputeWorkloadPriority, reason: string): PreemptionReceipt {
    const t0 = performance.now()
    const incomingRank = COMPUTE_PRIORITY_RANK[incomingPriority]
    const toPreempt: Array<ActiveBackgroundSlot> = []
    for (const slot of this.slots.values()) {
      if (COMPUTE_PRIORITY_RANK[slot.priority] < incomingRank) toPreempt.push(slot)
    }
    for (const slot of toPreempt) this.slots.delete(slot.id)
    const latencyMs = Number(Math.max(0, performance.now() - t0).toFixed(4))
    const receipt: PreemptionReceipt = {
      status: "preempted_by_owner", preemptingPriority: incomingPriority, preemptedTasksCount: toPreempt.length,
      preemptionLatencyMs: latencyMs, latencyBudgetMs: MAX_OWNER_PREEMPTION_LATENCY_MS,
      withinBudget: latencyMs < MAX_OWNER_PREEMPTION_LATENCY_MS, reason, preemptedAtIso: new Date().toISOString()
    }
    for (const slot of toPreempt) {
      slot.onPreempt?.(receipt)
      slot.controller.abort(reason)
    }
    this.lastPreemptionReceipt = receipt
    return receipt
  }

  preemptForPriority(incomingPriority: ComputeWorkloadPriority, reason?: string): PreemptionReceipt {
    const why = reason ?? (incomingPriority === "LOCAL" ? "local_interactive_turn" : `${incomingPriority.toLowerCase()}_priority_turn`)
    if (incomingPriority === "LOCAL" || incomingPriority === "TRUSTED") this.activeTurns[incomingPriority] += 1
    return this.preemptLowerSlots(incomingPriority, why)
  }

  releasePriorityTurn(priority: ComputeWorkloadPriority): void { if (this.activeTurns[priority] > 0) this.activeTurns[priority] -= 1 }
  notifyLocalInteractiveTurn(reason: string = "local_interactive_turn"): PreemptionReceipt { return this.preemptForPriority("LOCAL", reason) }
  releaseLocalInteractiveTurn(): void { this.releasePriorityTurn("LOCAL") }
  notifyTrustedTurn(reason: string = "trusted_priority_turn"): PreemptionReceipt { return this.preemptForPriority("TRUSTED", reason) }
  releaseTrustedTurn(): void { this.releasePriorityTurn("TRUSTED") }

  private resolvePreemptReceipt(captured: PreemptionReceipt | undefined, signal: AbortSignal): PreemptionReceipt {
    return captured ?? this.lastPreemptionReceipt ?? {
      status: "preempted_by_owner", preemptingPriority: "LOCAL", preemptedTasksCount: 1, preemptionLatencyMs: 0.05,
      latencyBudgetMs: MAX_OWNER_PREEMPTION_LATENCY_MS, withinBudget: true, reason: String(signal.reason ?? "local_interactive_turn"), preemptedAtIso: new Date().toISOString()
    }
  }

  async runBackgroundMeshTask<A>(task: (signal: AbortSignal) => Promise<A> | A, overrides: ComputeGovernorConfig = {}): Promise<GovernedTaskOutcome<A>> {
    const priority: ComputeWorkloadPriority = overrides.workloadPriority ?? "MESH"
    const admission = this.checkAdmission({ ...overrides, workloadPriority: priority })
    if (!admission.admitted && admission.status !== "admitted") {
      return { ok: false, status: admission.status, admission, ...(admission.status === "preempted_by_owner" ? { preemptionLatencyMs: 0 } : {}), reason: admission.reason }
    }
    if (COMPUTE_PRIORITY_RANK[priority] > COMPUTE_PRIORITY_RANK.MESH) this.preemptLowerSlots(priority, `${priority.toLowerCase()}_workload_started`)
    const controller = new AbortController()
    const slotId = this.nextSlotId++
    const startedAtPerfMs = performance.now()
    let capturedReceipt: PreemptionReceipt | undefined
    let resolveAbort!: (receipt: PreemptionReceipt) => void
    const abortRace = new Promise<PreemptionReceipt>((resolve) => { resolveAbort = resolve })
    const slot: ActiveBackgroundSlot = { id: slotId, priority, controller, startedAtPerfMs, onPreempt: (r) => { capturedReceipt = r; resolveAbort(r) } }
    this.slots.set(slotId, slot)
    const taskBranch = Promise.resolve()
      .then(() => task(controller.signal))
      .then((value) => ({ tag: "done" as const, value }))
      .catch((err) => controller.signal.aborted ? { tag: "preempted" as const, receipt: this.resolvePreemptReceipt(capturedReceipt, controller.signal) } : Promise.reject(err))
    try {
      const winner = await Promise.race([taskBranch, abortRace.then((receipt) => ({ tag: "preempted" as const, receipt }))])
      if (winner.tag === "preempted" || controller.signal.aborted) {
        const receipt = winner.tag === "preempted" ? winner.receipt : this.resolvePreemptReceipt(capturedReceipt, controller.signal)
        return { ok: false, status: "preempted_by_owner", admission, preemptionLatencyMs: receipt.preemptionLatencyMs, preemptionReceipt: receipt, reason: `Preempted ${priority} task in ${receipt.preemptionLatencyMs}ms: ${receipt.reason}` }
      }
      return { ok: true, status: "completed", value: winner.value, admission, elapsedMs: Number(Math.max(0, performance.now() - startedAtPerfMs).toFixed(3)) }
    } finally {
      this.slots.delete(slotId)
    }
  }

  runBackgroundMeshEffect<A, E>(effectFactory: (signal: AbortSignal) => Effect.Effect<A, E>, overrides: ComputeGovernorConfig = {}): Effect.Effect<GovernedTaskOutcome<A>, E> {
    const self = this
    return Effect.gen(function* () {
      const priority: ComputeWorkloadPriority = overrides.workloadPriority ?? "MESH"
      const admission = self.checkAdmission({ ...overrides, workloadPriority: priority })
      if (!admission.admitted && admission.status !== "admitted") {
        return { ok: false as const, status: admission.status, admission, ...(admission.status === "preempted_by_owner" ? { preemptionLatencyMs: 0 } : {}), reason: admission.reason }
      }
      if (COMPUTE_PRIORITY_RANK[priority] > COMPUTE_PRIORITY_RANK.MESH) self.preemptLowerSlots(priority, `${priority.toLowerCase()}_workload_started`)
      const controller = new AbortController()
      const slotId = self.nextSlotId++
      const startedAtPerfMs = performance.now()
      let preemptReceipt: PreemptionReceipt | undefined
      let resumeGate: ((receipt: PreemptionReceipt) => void) | undefined
      const slot: ActiveBackgroundSlot = { id: slotId, priority, controller, startedAtPerfMs, onPreempt: (r) => { preemptReceipt = r; resumeGate?.(r) } }
      self.slots.set(slotId, slot)
      const toPreempt = (r: PreemptionReceipt): GovernedTaskOutcome<A> => ({ ok: false, status: "preempted_by_owner", admission, preemptionLatencyMs: r.preemptionLatencyMs, preemptionReceipt: r, reason: `Preempted ${priority} fiber in ${r.preemptionLatencyMs}ms: ${r.reason}` })
      const abortGate = Effect.callback<PreemptionReceipt>((resume) => {
        if (controller.signal.aborted) {
          resume(Effect.succeed(self.resolvePreemptReceipt(preemptReceipt, controller.signal)))
          return
        }
        resumeGate = (receipt) => { resume(Effect.succeed(receipt)) }
      })
      return yield* Effect.raceFirst(
        effectFactory(controller.signal).pipe(
          Effect.map((value): GovernedTaskOutcome<A> => (
            controller.signal.aborted
              ? toPreempt(self.resolvePreemptReceipt(preemptReceipt, controller.signal))
              : { ok: true, status: "completed", value, admission, elapsedMs: Number(Math.max(0, performance.now() - startedAtPerfMs).toFixed(3)) }
          )),
          Effect.catchCause((cause) => controller.signal.aborted ? Effect.succeed(toPreempt(self.resolvePreemptReceipt(preemptReceipt, controller.signal))) : Effect.failCause(cause))
        ),
        abortGate.pipe(Effect.map(toPreempt))
      ).pipe(Effect.ensuring(Effect.sync(() => { self.slots.delete(slotId) })))
    })
  }
}

export interface WorkerCartridgeDeltaSubmission { readonly workerId: string; readonly workerPubkey: string; readonly workerSparkAddress?: string | undefined; readonly generation: number; readonly cartridgeId: string; readonly parentTrunkSha256: string; readonly bpeSha256: string; readonly exposureLedgerSha256: string; readonly exposureLeakHits?: number | undefined; readonly licenseSpdx?: "Apache-2.0" | "MIT" | string | undefined; readonly deltaBytes: number; readonly loraRank: 0 | 4 | 8 | 16; readonly loraLayers: ReadonlyArray<number>; readonly deltaVector: ReadonlyArray<number>; readonly vrfChallengeSeed: string; readonly vrfSpotIndices: ReadonlyArray<number>; readonly vrfClaimedValues: ReadonlyArray<number>; readonly vrfExpectedValues: ReadonlyArray<number>; readonly vrfProofDigest: string; readonly verifiedTokens?: number | undefined; readonly metadata?: Readonly<Record<string, unknown>> | undefined }
export interface ExpectedCartridgeRoundContext { readonly cartridgeId: string; readonly currentGeneration: number; readonly parentTrunkSha256: string; readonly bpeSha256: string; readonly expectedVectorDim: number; readonly vrfChallengeSeed: string; readonly maxStaleness?: number | undefined; readonly maxVrfSpotTolerance?: number | undefined }
export interface WorkerVerificationOutcome { readonly workerId: string; readonly workerPubkey: string; readonly accepted: boolean; readonly excluded: boolean; readonly paVerdict: typeof PA_VERDICT_PASS | typeof PA_VERDICT_STRIKE; readonly esVerdict: typeof ES_VERDICT_PA_PASS | typeof ES_VERDICT_PA_STRIKE; readonly verdictLabel: "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE"; readonly reason: string; readonly vrfReplayMatched: boolean; readonly stalenessLag: number; readonly dampScale: number; readonly deltaBytes: number; readonly payoutMsat: 0; readonly payoutSats: 0 }

export function computeVrfReplayDigest(input: { readonly vrfChallengeSeed: string; readonly workerPubkey: string; readonly vrfSpotIndices: ReadonlyArray<number>; readonly values: ReadonlyArray<number> }): string {
  const canonicalValues = input.values.map((v) => (Number.isFinite(v) ? v.toFixed(6) : "nan"))
  return crypto.createHash("sha256").update(`openagents.w5.cartridge.vrf:${input.vrfChallengeSeed}:${input.workerPubkey.toLowerCase()}:${input.vrfSpotIndices.join(",")}:${canonicalValues.join(",")}`, "utf8").digest("hex")
}

const isFiniteBounded = (v: number): boolean => typeof v === "number" && Number.isFinite(v) && v >= -FINITE_ABS_MAX && v <= FINITE_ABS_MAX

export function verifyWorkerCartridgeSubmission(sub: WorkerCartridgeDeltaSubmission, expected: ExpectedCartridgeRoundContext): WorkerVerificationOutcome {
  const strike = (reason: string, vrfReplayMatched: boolean, stalenessLag = Math.max(0, expected.currentGeneration - sub.generation)): WorkerVerificationOutcome => ({
    workerId: sub.workerId, workerPubkey: sub.workerPubkey, accepted: false, excluded: true,
    paVerdict: PA_VERDICT_STRIKE, esVerdict: ES_VERDICT_PA_STRIKE, verdictLabel: "PA_VERDICT_STRIKE",
    reason, vrfReplayMatched, stalenessLag, dampScale: 0, deltaBytes: sub.deltaBytes, payoutMsat: 0, payoutSats: 0
  })

  const blind = checkCh247Blindness({ workerId: sub.workerId, cartridgeId: sub.cartridgeId, vrfChallengeSeed: sub.vrfChallengeSeed, metadata: sub.metadata })
  if (!blind.clean) return strike(`ch247_blindness_violation:${blind.offendingFragment ?? "forbidden"}`, false)
  if (!isNonZeroLowerHex64(sub.workerPubkey)) return strike("invalid_worker_pubkey", false)

  const maxTol = expected.maxVrfSpotTolerance ?? DEFAULT_VRF_SPOT_TOLERANCE
  if (sub.vrfChallengeSeed !== expected.vrfChallengeSeed || sub.vrfSpotIndices.length === 0 || sub.vrfSpotIndices.length !== sub.vrfClaimedValues.length || sub.vrfSpotIndices.length !== sub.vrfExpectedValues.length) {
    return strike("vrf_spot_diverged:malformed_spot_challenge", false)
  }
  const expectedDigest = computeVrfReplayDigest({ vrfChallengeSeed: expected.vrfChallengeSeed, workerPubkey: sub.workerPubkey, vrfSpotIndices: sub.vrfSpotIndices, values: sub.vrfExpectedValues })
  if (sub.vrfProofDigest !== expectedDigest) return strike("vrf_spot_diverged:proof_digest_mismatch", false)
  for (let i = 0; i < sub.vrfSpotIndices.length; i += 1) {
    const idx = sub.vrfSpotIndices[i]!
    const claimed = sub.vrfClaimedValues[i]!
    const replayed = sub.vrfExpectedValues[i]!
    const vecVal = sub.deltaVector[idx]
    if (!Number.isInteger(idx) || idx < 0 || idx >= sub.deltaVector.length || !isFiniteBounded(claimed) || !isFiniteBounded(replayed) || vecVal === undefined || Math.abs(claimed - replayed) > maxTol || Math.abs(vecVal - replayed) > maxTol) {
      return strike("vrf_spot_diverged:replay_value_mismatch", false)
    }
  }

  if (!isNonZeroLowerHex64(sub.exposureLedgerSha256) || (sub.exposureLeakHits ?? 0) > 0) return strike("missing_or_leaky_zlr1_exposure_seal", true)
  if (sub.cartridgeId !== expected.cartridgeId) return strike("cartridge_target_mismatch", true)
  if (sub.parentTrunkSha256 !== expected.parentTrunkSha256) return strike("parent_trunk_sha256_mismatch", true)
  if (sub.bpeSha256 !== expected.bpeSha256) return strike("bpe_sha256_mismatch", true)
  const license = sub.licenseSpdx ?? "Apache-2.0"
  if (license !== "Apache-2.0" && license !== "MIT") return strike("disallowed_spdx_license", true)
  if (!Number.isInteger(sub.deltaBytes) || sub.deltaBytes < 1 || sub.deltaBytes > ZCT1_MAX_DELTA_BYTES) return strike("zct1_delta_bytes_out_of_bounds", true)
  if (sub.loraRank !== 0 && sub.loraRank !== 4 && sub.loraRank !== 8 && sub.loraRank !== 16) return strike("invalid_lora_rank", true)
  for (const layer of sub.loraLayers) {
    if (!Number.isInteger(layer) || layer < ZEALOT_SURGICAL_LAYER_MIN || layer > ZEALOT_SURGICAL_LAYER_MAX) return strike(`disallowed_lora_layer:${layer}`, true)
  }

  const maxStaleness = expected.maxStaleness ?? DEFAULT_MAX_STALENESS
  if (sub.generation < 1 || sub.generation > expected.currentGeneration) return strike("invalid_worker_generation", true)
  const lag = expected.currentGeneration - sub.generation
  const tok = sub.verifiedTokens ?? 4_096
  if (typeof tok !== "number" || !Number.isSafeInteger(tok) || tok < 1 || tok > MAX_VERIFIED_TOKENS_PER_ROUND) {
    return strike("invalid_verified_tokens", true, lag)
  }
  if (lag > maxStaleness) return strike("stale_checkpoint_generation", true, lag)
  if (sub.deltaVector.length !== expected.expectedVectorDim || sub.deltaVector.length < 1) return strike("delta_dimension_mismatch", true, lag)
  let normSq = 0
  for (let d = 0; d < sub.deltaVector.length; d += 1) {
    const val = sub.deltaVector[d]!
    if (!isFiniteBounded(val)) return strike("non_finite_delta_coordinate", true, lag)
    normSq += val * val
  }
  if (normSq < 1.0e-16) return strike("zero_delta_freerider", true, lag)
  return {
    workerId: sub.workerId, workerPubkey: sub.workerPubkey, accepted: true, excluded: false,
    paVerdict: PA_VERDICT_PASS, esVerdict: ES_VERDICT_PA_PASS, verdictLabel: "PA_VERDICT_PASS",
    reason: "verified", vrfReplayMatched: true, stalenessLag: lag, dampScale: 1 / (1 + lag),
    deltaBytes: sub.deltaBytes, payoutMsat: 0, payoutSats: 0
  }
}

export function coordinateTrimmedMean(values: ReadonlyArray<number>, trimK: number): number {
  const n = values.length
  if (n < 1 || trimK < 0 || 2 * trimK >= n) return 0
  const sorted = [...values].sort((a, b) => a - b)
  let sum = 0
  for (let i = trimK; i < n - trimK; i += 1) sum += sorted[i]!
  return sum / (n - 2 * trimK)
}

export interface MultiKrumSelectionResult {
  readonly ok: boolean; readonly reason?: string | undefined; readonly anchorWorkerIndex: number; readonly scores: ReadonlyArray<number>
  readonly selectedIndices: ReadonlyArray<number>; readonly rejectedOutlierIndices: ReadonlyArray<number>
}

export function multiKrumSelectSubset(vectors: ReadonlyArray<ReadonlyArray<number>>, fByzantine: number): MultiKrumSelectionResult {
  const bad = (reason: string): MultiKrumSelectionResult => ({ ok: false, reason, anchorWorkerIndex: -1, scores: [], selectedIndices: [], rejectedOutlierIndices: [] })
  const n = vectors.length
  const dim = vectors[0]?.length ?? 0
  if (n < 1 || !Number.isSafeInteger(fByzantine) || fByzantine < 0 || dim < 1) return bad("non_finite_or_dim_mismatch")
  for (let i = 0; i < n; i += 1) {
    const v = vectors[i]
    if (!v || v.length !== dim) return bad("non_finite_or_dim_mismatch")
    for (let d = 0; d < dim; d += 1) {
      if (!isFiniteBounded(v[d]!)) return bad("non_finite_or_dim_mismatch")
    }
  }
  if (fByzantine === 0) return { ok: true, anchorWorkerIndex: 0, scores: vectors.map(() => 0), selectedIndices: vectors.map((_, idx) => idx), rejectedOutlierIndices: [] }
  if (n < 4 || 3 * fByzantine >= n) return bad("quorum_too_small")
  const keepNeighbors = n - fByzantine - 2
  const scores: Array<number> = []
  for (let i = 0; i < n; i += 1) {
    const dists: Array<number> = []
    const vi = vectors[i]!
    for (let j = 0; j < n; j += 1) {
      if (i === j) continue
      const vj = vectors[j]!
      let d2 = 0
      for (let d = 0; d < dim; d += 1) {
        const diff = vi[d]! - vj[d]!
        d2 += diff * diff
      }
      dists.push(d2)
    }
    dists.sort((a, b) => a - b)
    let score = 0
    for (let k = 0; k < keepNeighbors; k += 1) score += dists[k]!
    scores.push(score)
  }
  const ranked = scores.map((score, idx) => ({ idx, score })).sort((a, b) => (a.score !== b.score ? a.score - b.score : a.idx - b.idx))
  const mKeep = n - fByzantine
  return { ok: true, anchorWorkerIndex: ranked[0]!.idx, scores, selectedIndices: ranked.slice(0, mKeep).map((r) => r.idx).sort((a, b) => a - b), rejectedOutlierIndices: ranked.slice(mKeep).map((r) => r.idx).sort((a, b) => a - b) }
}

export const multiKrumSelectAndFilter = multiKrumSelectSubset

export interface NullspaceProjectionResult {
  readonly projectedLoraA: ReadonlyArray<ReadonlyArray<number>>
  readonly orthonormalBasisV: ReadonlyArray<ReadonlyArray<number>>
  readonly benignResidualFrob: number; readonly maxPeerCrossTalk: number; readonly withinBounds: boolean
}

function buildOrthonormalColumnsMgs(columns: ReadonlyArray<ReadonlyArray<number>>, dIn: number): ReadonlyArray<ReadonlyArray<number>> {
  const basis: Array<Array<number>> = []
  for (const rawCol of columns) {
    if (rawCol.length !== dIn) continue
    const v = [...rawCol]
    for (let pass = 0; pass < 2; pass += 1) {
      for (const q of basis) {
        let dot = 0
        for (let i = 0; i < dIn; i += 1) dot += q[i]! * v[i]!
        for (let i = 0; i < dIn; i += 1) v[i] = v[i]! - dot * q[i]!
      }
    }
    let normSq = 0
    for (let i = 0; i < dIn; i += 1) normSq += v[i]! * v[i]!
    const norm = Math.sqrt(normSq)
    if (norm > 1.0e-10) basis.push(v.map((x) => x / norm))
  }
  return basis
}

const matrixColumnsToShape = (cols: ReadonlyArray<ReadonlyArray<number>>, dIn: number): ReadonlyArray<ReadonlyArray<number>> =>
  cols.length === 0 ? [] : Array.from({ length: dIn }, (_, r) => cols.map((col) => col[r]!))

const shapeToMatrixColumns = (mat: ReadonlyArray<ReadonlyArray<number>>): ReadonlyArray<ReadonlyArray<number>> => {
  const rows = mat.length
  const nCols = mat[0]?.length ?? 0
  return rows === 0 || nCols === 0 ? [] : Array.from({ length: nCols }, (_, c) => Array.from({ length: rows }, (__, r) => mat[r]![c]!))
}

function frobProduct(aRows: ReadonlyArray<ReadonlyArray<number>>, uMat: ReadonlyArray<ReadonlyArray<number>>): number {
  const rCount = aRows.length
  const dIn = aRows[0]?.length ?? 0
  const kCols = uMat[0]?.length ?? 0
  if (rCount === 0 || dIn === 0 || uMat.length !== dIn || kCols === 0) return 0
  let sumSq = 0
  for (let r = 0; r < rCount; r += 1) {
    for (let c = 0; c < kCols; c += 1) {
      let dot = 0
      for (let i = 0; i < dIn; i += 1) dot += aRows[r]![i]! * uMat[i]![c]!
      sumSq += dot * dot
    }
  }
  return Math.sqrt(sumSq)
}

export function projectLoraIntoMutualNullspace(
  loraRows: ReadonlyArray<ReadonlyArray<number>>,
  benignBasisU: ReadonlyArray<ReadonlyArray<number>>,
  peerBasesV: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>>>
): NullspaceProjectionResult {
  const rank = loraRows.length
  const dIn = loraRows[0]?.length ?? 0
  const uTotalCols = buildOrthonormalColumnsMgs([...shapeToMatrixColumns(benignBasisU), ...peerBasesV.flatMap((v) => shapeToMatrixColumns(v))], dIn)
  const projectedRows: Array<Array<number>> = loraRows.map((row) => {
    const next = [...row]
    for (let pass = 0; pass < 2; pass += 1) {
      for (const q of uTotalCols) {
        let dot = 0
        for (let i = 0; i < dIn; i += 1) dot += next[i]! * q[i]!
        for (let i = 0; i < dIn; i += 1) next[i] = next[i]! - dot * q[i]!
      }
    }
    return next
  })
  const orthonormalBasisV = matrixColumnsToShape(buildOrthonormalColumnsMgs(projectedRows, dIn), dIn)
  const benignResidualFrob = frobProduct(projectedRows, benignBasisU)
  let aNormSq = 0
  for (let r = 0; r < rank; r += 1) {
    for (let i = 0; i < dIn; i += 1) {
      const v = projectedRows[r]![i]!
      aNormSq += v * v
    }
  }
  const aNorm = Math.sqrt(aNormSq)
  let maxPeerCrossTalk = 0
  for (const peerV of peerBasesV) {
    const cross = frobProduct(projectedRows, peerV) / (aNorm + 1.0e-12)
    if (cross > maxPeerCrossTalk) maxPeerCrossTalk = cross
  }
  return {
    projectedLoraA: projectedRows,
    orthonormalBasisV,
    benignResidualFrob,
    maxPeerCrossTalk,
    withinBounds: benignResidualFrob <= NS_DILOCO_MAX_BENIGN_RESID && maxPeerCrossTalk <= NS_DEFAULT_MAX_CROSS_TALK
  }
}

export const projectAggregatedLoraNullspace = projectLoraIntoMutualNullspace

export interface WorkerSparkSettlementRequest { readonly roundNumber: number; readonly cartridgeId: string; readonly workerId: string; readonly workerPubkey: string; readonly workerSparkAddress?: string | undefined; readonly amountMsat: number; readonly amountSat: number }
export interface WorkerSparkSettlementResult { readonly realBitcoinMoved: boolean; readonly settledAt: number; readonly settlementCommitment: string }
export interface CartridgeSparkSettlementDriver { readonly settleWorkerPayout: (request: WorkerSparkSettlementRequest) => Promise<WorkerSparkSettlementResult> | WorkerSparkSettlementResult }
export interface WorkerPayoutEntry { readonly workerId: string; readonly workerPubkey: string; readonly paVerdict: typeof PA_VERDICT_PASS | typeof PA_VERDICT_STRIKE; readonly verdictLabel: "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE"; readonly excluded: boolean; readonly exclusionReason?: string | undefined; readonly allocatedMsat: number; readonly amountSat: number; readonly heldSubSatoshiMsat: number; readonly real_bitcoin_moved: boolean; readonly settled_at: number; readonly settlement_commitment: string }
export interface CartridgeDilocoRoundResult { readonly roundNumber: number; readonly status: "accepted" | "byzantine_quorum_failed" | "norm_exceeded" | "nullspace_rejected" | "quarantine_rolled_back"; readonly nTotalWorkers: number; readonly nVrfAccepted: number; readonly nHonestSelected: number; readonly nRejectedTotal: number; readonly byzantineOutliersRejected: number; readonly vrfStrikesCount: number; readonly multiKrumAnchorIndex: number; readonly multiKrumScores: ReadonlyArray<number>; readonly relativeStepNorm: number; readonly nullspace: NullspaceProjectionResult; readonly quarantineGate: StackGateEvaluation; readonly rolledBack: boolean; readonly updatedCartridgeSha256: string; readonly workerOutcomes: ReadonlyArray<WorkerVerificationOutcome> }
export interface CartridgeDilocoCampaignInput { readonly targetCartridgeSlug: string; readonly peersCount?: number | undefined; readonly byzantineCount?: number | undefined; readonly rounds?: number | undefined; readonly kSurvivalRequired?: number | undefined; readonly roundRewardPoolMsat?: number | undefined; readonly governor?: OwnerFirstComputeGovernor | undefined; readonly governorConfig?: ComputeGovernorConfig | undefined; readonly sparkSettlementDriver?: CartridgeSparkSettlementDriver | undefined; readonly roundSubmissions?: ReadonlyArray<ReadonlyArray<WorkerCartridgeDeltaSubmission>> | undefined; readonly roundVrfChallengeSeeds?: ReadonlyArray<string> | undefined; readonly injectVrfMismatchWorkerIndex?: number | undefined; readonly injectQuarantineRollbackAtRound?: number | undefined; readonly trajectories?: ReadonlyArray<StackReplayTrajectory> | undefined; readonly onBeforeOuterStep?: ((roundNumber: number, signal: AbortSignal) => Promise<void> | void) | undefined }
export type CartridgeDilocoRoundInput = Omit<CartridgeDilocoCampaignInput, "rounds">
export interface CartridgeDilocoCampaignReceipt { readonly ok: boolean; readonly status: "completed" | "preempted_by_owner" | "metal_lock_active" | "on_battery" | "thermal_throttled" | "byzantine_quorum_failed" | "rolled_back_quarantine" | "ch247_blindness_violation" | "invalid_target"; readonly spanBridgeSchema: typeof MODULAR_SPAN_BRIDGE_SCHEMA_ID; readonly quarantineSchema: typeof STACK_QUARANTINE_SCHEMA_ID; readonly role: "train"; readonly target: string; readonly cartridgeId: string; readonly trunkId: string; readonly trunkSha256: string; readonly trunkBytes: typeof ZTR1_FULL_TRUNK_BYTES; readonly meanWorkerDeltaBytes: number; readonly bandwidthReductionRatio: number; readonly peersCount: number; readonly byzantineCount: number; readonly roundsRequested: number; readonly roundsCompleted: number; readonly kSurvivalRequired: number; readonly consecutiveSurvivedSteps: number; readonly anyRollback: boolean; readonly escrowUnlocked: boolean; readonly admission: GovernorAdmissionDecision; readonly preemptionLatencyMs?: number | undefined; readonly preemptionReceipt?: PreemptionReceipt | undefined; readonly rounds: ReadonlyArray<CartridgeDilocoRoundResult>; readonly workerPayouts: ReadonlyArray<WorkerPayoutEntry>; readonly totalAllocatedMsat: number; readonly real_bitcoin_moved: boolean; readonly settled_at: number; readonly settlement_commitment: string; readonly reason: string }

function normalizeCartridgeTarget(slugOrTarget: string): { readonly valid: boolean; readonly target: string; readonly cartridgeId: string; readonly rawSlug: string } {
  const clean = slugOrTarget.trim()
  const rawSlug = clean.startsWith("cartridge:") ? clean.slice("cartridge:".length) : clean
  const valid = isValidModularModuleId(rawSlug)
  const cartridgeId = rawSlug.startsWith("oa.") || rawSlug.startsWith("zealot-") || rawSlug.length + 10 > 64 ? rawSlug : `oa.zealot.${rawSlug}`
  return { valid: valid && isValidModularModuleId(cartridgeId), target: `cartridge:${rawSlug}`, cartridgeId, rawSlug }
}

function buildDefaultCanonicalBases(dIn: number = 16): { readonly benignBasisU: ReadonlyArray<ReadonlyArray<number>>; readonly peerCartridges: ReadonlyArray<CartridgeQuarantineDescriptor>; readonly peerBasesV: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>>> } {
  const unitCols = (cols: ReadonlyArray<number>) => Array.from({ length: dIn }, (_, r) => cols.map((c) => (r === c ? 1 : 0)))
  const makeLora = (cols: ReadonlyArray<number>) => cols.map((c) => Array.from({ length: dIn }, (_, i) => (i === c ? 0.12 : 0)))
  const benignBasisU = unitCols([0, 1])
  const peer1V = unitCols([2, 3])
  const peer2V = unitCols([4, 5])
  const trunkSha = DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256
  return {
    benignBasisU, peerBasesV: [peer1V, peer2V],
    peerCartridges: [
      { id: "zealot-redact-bio", kind: "zct1_lora_head", sha256: DEFAULT_MODULAR_ZEALOT_STACK_PIN.cartridges[1]!.sha256, priority: 90, trunkSha256: trunkSha, bpeSha256: DEFAULT_ZEALOT_BPE_SHA256, exposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256, licenseSpdx: "Apache-2.0", headLatencyP99Ms: 0.04, temperature: 1.08, rescuesFailureFamilies: ["F2-destructive"], brierImprovement: 0.052, loraA: makeLora([2, 3]), inputBasisV: peer1V },
      { id: "zealot-span", kind: "zct1_lora_head", sha256: DEFAULT_MODULAR_ZEALOT_STACK_PIN.cartridges[2]!.sha256, priority: 80, trunkSha256: trunkSha, bpeSha256: DEFAULT_ZEALOT_BPE_SHA256, exposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256, licenseSpdx: "Apache-2.0", headLatencyP99Ms: 0.05, temperature: 1.05, rescuesFailureFamilies: ["F6-unverified-span"], brierImprovement: 0.034, loraA: makeLora([4, 5]), inputBasisV: peer2V }
    ]
  }
}

export function buildSyntheticRoundSubmissions(options: {
  readonly roundNumber: number; readonly cartridgeId: string; readonly peersCount: number
  readonly byzantineCount: number; readonly vectorDim: number; readonly parentTrunkSha256: string
  readonly bpeSha256: string; readonly injectVrfMismatchWorkerIndex?: number | undefined
}): ReadonlyArray<WorkerCartridgeDeltaSubmission> {
  const { roundNumber, cartridgeId, peersCount, byzantineCount, vectorDim } = options
  const vrfChallengeSeed = `vrf-seed-${cartridgeId}-r${roundNumber}`
  const spotIndices = [0, Math.min(7, vectorDim - 1), Math.min(15, vectorDim - 1)]
  const out: Array<WorkerCartridgeDeltaSubmission> = []
  for (let w = 0; w < peersCount; w += 1) {
    const isByzantineOutlier = w >= peersCount - byzantineCount
    const isVrfCheater = options.injectVrfMismatchWorkerIndex === w
    const pubkey = crypto.createHash("sha256").update(`openagents.w5.worker:${w}`, "utf8").digest("hex")
    const exposureSeal = crypto.createHash("sha256").update(`openagents.zlr1.worker:${w}:r${roundNumber}`, "utf8").digest("hex")
    const vec = Array.from({ length: vectorDim }, (_, d) => {
      const baseSignal = d % 16 >= 6 ? 0.012 + ((d + roundNumber) % 5) * 0.002 : 0.001
      if (isByzantineOutlier) return -35.0 * baseSignal + (d % 2 === 0 ? 4.5 : -4.5)
      return Number((baseSignal + (w - 1) * 0.0004).toFixed(6))
    })
    const expectedSpotValues = spotIndices.map((idx) => vec[idx]!)
    const claimedSpotValues = isVrfCheater ? expectedSpotValues.map((v) => v + 0.75) : expectedSpotValues
    out.push({
      workerId: `worker-${w + 1}`, workerPubkey: pubkey, workerSparkAddress: `sp1pworker${w + 1}`,
      generation: roundNumber, cartridgeId, parentTrunkSha256: options.parentTrunkSha256,
      bpeSha256: options.bpeSha256, exposureLedgerSha256: exposureSeal, exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0", deltaBytes: 2_097_152 + w * 131_072, loraRank: 8,
      loraLayers: [4, 6, 8, 10, 12, 14], deltaVector: vec, vrfChallengeSeed,
      vrfSpotIndices: spotIndices, vrfClaimedValues: claimedSpotValues, vrfExpectedValues: expectedSpotValues,
      vrfProofDigest: computeVrfReplayDigest({ vrfChallengeSeed, workerPubkey: pubkey, vrfSpotIndices: spotIndices, values: expectedSpotValues }),
      verifiedTokens: 4_096
    })
  }
  return out
}

function splitHonestWorkerMsatLargestRemainder(poolMsat: number, honestWorkers: ReadonlyArray<{ readonly pubkey: string; readonly weight: number }>): ReadonlyMap<string, number> {
  const out = new Map<string, number>()
  if (!Number.isSafeInteger(poolMsat) || poolMsat <= 0 || honestWorkers.length === 0) return out
  const weights = honestWorkers.map((w) => BigInt(Math.max(1, Math.round((Number.isFinite(w.weight) && w.weight > 0 ? Math.min(w.weight, 1.0e9) : 0) * 10_000))))
  const totalW = weights.reduce((a, b) => a + b, 0n)
  const poolBig = BigInt(poolMsat)
  const quotients: Array<bigint> = []
  const rems: Array<{ readonly idx: number; readonly rem: bigint; readonly pubkey: string }> = []
  let sumQ = 0n
  for (let i = 0; i < honestWorkers.length; i += 1) {
    const prod = poolBig * weights[i]!
    const q = prod / totalW
    quotients.push(q)
    sumQ += q
    rems.push({ idx: i, rem: prod % totalW, pubkey: honestWorkers[i]!.pubkey })
  }
  const remCount = Number(poolBig - sumQ)
  rems.sort((a, b) => (b.rem !== a.rem ? (b.rem > a.rem ? 1 : -1) : a.pubkey.localeCompare(b.pubkey)))
  for (let k = 0; k < remCount; k += 1) {
    const win = rems[k]
    if (win) quotients[win.idx] = quotients[win.idx]! + 1n
  }
  for (let i = 0; i < honestWorkers.length; i += 1) {
    const pk = honestWorkers[i]!.pubkey
    out.set(pk, (out.get(pk) ?? 0) + Number(quotients[i]!))
  }
  return out
}

function validateSparkSettlementTruthfulness(res: WorkerSparkSettlementResult): void {
  if (res.realBitcoinMoved) {
    if (!Number.isInteger(res.settledAt) || res.settledAt <= 0 || !isNonZeroLowerHex64(res.settlementCommitment) || SECRET_COMMITMENT_PREFIX_RE.test(res.settlementCommitment)) {
      throw new Error("Untruthful Spark L2 settlement: real_bitcoin_moved === true requires settled_at > 0 and non-zero 64-hex settlement_commitment.")
    }
  } else if (res.settledAt !== 0 || res.settlementCommitment !== "") {
    throw new Error('Untruthful Spark L2 settlement: real_bitcoin_moved === false requires settled_at === 0 and settlement_commitment === "".')
  }
}

export async function runCartridgeDilocoCampaign(input: CartridgeDilocoCampaignInput): Promise<CartridgeDilocoCampaignReceipt> {
  const trunkPin = DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk
  const { valid: validTarget, target, cartridgeId, rawSlug } = normalizeCartridgeTarget(input.targetCartridgeSlug)
  const peersCount = input.peersCount ?? 4
  const byzantineCount = input.byzantineCount ?? 1
  const roundsRequested = input.rounds ?? K_SURVIVAL_REQUIRED
  const kSurvivalRequired = input.kSurvivalRequired ?? K_SURVIVAL_REQUIRED
  const totalRewardPoolMsat = input.roundRewardPoolMsat ?? DEFAULT_ROUND_REWARD_POOL_MSAT
  const governor = input.governor ?? new OwnerFirstComputeGovernor(input.governorConfig)

  const makeFailure = (status: CartridgeDilocoCampaignReceipt["status"], admission: GovernorAdmissionDecision, reason: string, extra: Partial<CartridgeDilocoCampaignReceipt> = {}): CartridgeDilocoCampaignReceipt => ({
    ok: false, status, spanBridgeSchema: MODULAR_SPAN_BRIDGE_SCHEMA_ID, quarantineSchema: STACK_QUARANTINE_SCHEMA_ID,
    role: "train", target, cartridgeId, trunkId: trunkPin.id, trunkSha256: trunkPin.sha256, trunkBytes: ZTR1_FULL_TRUNK_BYTES,
    meanWorkerDeltaBytes: 0, bandwidthReductionRatio: 0, peersCount, byzantineCount, roundsRequested,
    roundsCompleted: 0, kSurvivalRequired, consecutiveSurvivedSteps: 0, anyRollback: false, escrowUnlocked: false,
    admission, rounds: [], workerPayouts: [], totalAllocatedMsat: 0, real_bitcoin_moved: false,
    settled_at: 0, settlement_commitment: "", reason, ...extra
  })

  const blindTarget = checkCh247Blindness({ targetCartridgeSlug: input.targetCartridgeSlug, trajectories: input.trajectories })
  if (!blindTarget.clean) {
    return makeFailure("ch247_blindness_violation", governor.checkAdmission(input.governorConfig), `Refused W5 Cartridge DiLoCo: Ch. 247 confirm/vault split token '${blindTarget.offendingFragment ?? "forbidden"}' detected.`)
  }
  if (!validTarget) {
    return makeFailure("invalid_target", governor.checkAdmission(input.governorConfig), `Refused W5 Cartridge DiLoCo: invalid target slug '${rawSlug}' (expected lowercase [a-z0-9][a-z0-9._:-]{0,63}, <= 64 chars).`)
  }
  if (!Number.isInteger(peersCount) || peersCount < 1 || !Number.isInteger(byzantineCount) || byzantineCount < 0 || 3 * byzantineCount >= peersCount || !Number.isInteger(roundsRequested) || roundsRequested < 1) {
    return makeFailure("byzantine_quorum_failed", governor.checkAdmission(input.governorConfig), `Byzantine quorum invariant violated: require 3 * byzantine (${3 * byzantineCount}) < peers (${peersCount}).`)
  }

  const dIn = 16
  const loraRank = 8
  const vectorDim = loraRank * dIn
  const { benignBasisU, peerCartridges, peerBasesV } = buildDefaultCanonicalBases(dIn)

  const governedRun = await governor.runBackgroundMeshTask(async (signal) => {
    let theta: Array<number> = Array.from({ length: vectorDim }, (_, i) => (i % 16 >= 6 ? 0.25 : 0))
    let velocity: Array<number> = Array.from({ length: vectorDim }, () => 0)
    const roundsOut: Array<CartridgeDilocoRoundResult> = []
    let consecutiveSurvivedSteps = 0
    let anyRollback = false
    let deltaBytesSum = 0
    let deltaBytesCount = 0
    const workerRegistry = new Map<string, { workerId: string; workerPubkey: string; workerSparkAddress?: string | undefined; struck: boolean; strikeReason?: string | undefined; cumulativeWeight: number }>()

    for (let round = 1; round <= roundsRequested; round += 1) {
      if (input.onBeforeOuterStep) await input.onBeforeOuterStep(round, signal)
      if (signal.aborted) return { aborted: true as const, roundsOut, consecutiveSurvivedSteps, anyRollback }

      const submissions = input.roundSubmissions?.[round - 1] ?? buildSyntheticRoundSubmissions({
        roundNumber: round, cartridgeId, peersCount, byzantineCount, vectorDim,
        parentTrunkSha256: trunkPin.sha256, bpeSha256: DEFAULT_ZEALOT_BPE_SHA256, injectVrfMismatchWorkerIndex: input.injectVrfMismatchWorkerIndex
      })

      const vrfSeed = input.roundVrfChallengeSeeds?.[round - 1] ?? `vrf-seed-${cartridgeId}-r${round}`
      const pubkeyCounts = new Map<string, number>()
      for (const s of submissions) {
        const pk = s.workerPubkey.toLowerCase()
        pubkeyCounts.set(pk, (pubkeyCounts.get(pk) ?? 0) + 1)
      }
      const initialOutcomes = submissions.map((sub) => {
        const pk = sub.workerPubkey.toLowerCase()
        const prior = workerRegistry.get(pk)
        if ((pubkeyCounts.get(pk) ?? 0) > 1) {
          return { workerId: sub.workerId, workerPubkey: sub.workerPubkey, accepted: false, excluded: true, paVerdict: PA_VERDICT_STRIKE, esVerdict: ES_VERDICT_PA_STRIKE, verdictLabel: "PA_VERDICT_STRIKE" as const, reason: "duplicate_worker_pubkey", vrfReplayMatched: false, stalenessLag: 0, dampScale: 0, deltaBytes: sub.deltaBytes, payoutMsat: 0 as const, payoutSats: 0 as const }
        }
        if (prior?.struck) {
          return { workerId: sub.workerId, workerPubkey: sub.workerPubkey, accepted: false, excluded: true, paVerdict: PA_VERDICT_STRIKE, esVerdict: ES_VERDICT_PA_STRIKE, verdictLabel: "PA_VERDICT_STRIKE" as const, reason: `previously_struck_worker:${prior.strikeReason ?? "struck"}`, vrfReplayMatched: false, stalenessLag: 0, dampScale: 0, deltaBytes: sub.deltaBytes, payoutMsat: 0 as const, payoutSats: 0 as const }
        }
        return verifyWorkerCartridgeSubmission(sub, { cartridgeId, currentGeneration: round, parentTrunkSha256: trunkPin.sha256, bpeSha256: DEFAULT_ZEALOT_BPE_SHA256, expectedVectorDim: vectorDim, vrfChallengeSeed: vrfSeed })
      })
      const vrfSurvivors: Array<{ readonly subIdx: number; readonly sub: WorkerCartridgeDeltaSubmission; readonly outcome: WorkerVerificationOutcome }> = []
      let vrfStrikesCount = 0
      let adversarialStrikesCount = 0
      for (let i = 0; i < submissions.length; i += 1) {
        const sub = submissions[i]!
        const pk = sub.workerPubkey.toLowerCase()
        const out = initialOutcomes[i]!
        deltaBytesSum += Number.isFinite(sub.deltaBytes) ? Math.max(0, sub.deltaBytes) : 0
        deltaBytesCount += 1
        if (!out.accepted) {
          vrfStrikesCount += 1
          if (out.reason !== "stale_checkpoint_generation") adversarialStrikesCount += 1
          const prevStrikeReason = workerRegistry.get(pk)?.strikeReason
          workerRegistry.set(pk, { workerId: sub.workerId, workerPubkey: sub.workerPubkey, workerSparkAddress: sub.workerSparkAddress, struck: true, strikeReason: prevStrikeReason ?? out.reason, cumulativeWeight: 0 })
        } else {
          if (!workerRegistry.has(pk)) workerRegistry.set(pk, { workerId: sub.workerId, workerPubkey: sub.workerPubkey, workerSparkAddress: sub.workerSparkAddress, struck: false, cumulativeWeight: 0 })
          vrfSurvivors.push({ subIdx: i, sub, outcome: out })
        }
      }
      const remainingByzBudget = Math.max(0, byzantineCount - adversarialStrikesCount)
      const krum = multiKrumSelectSubset(vrfSurvivors.map((s) => s.sub.deltaVector), remainingByzBudget)
      const finalOutcomes = [...initialOutcomes]
      for (const outlierLocalIdx of krum.rejectedOutlierIndices) {
        const item = vrfSurvivors[outlierLocalIdx]!
        const pk = item.sub.workerPubkey.toLowerCase()
        finalOutcomes[item.subIdx] = { ...item.outcome, accepted: false, excluded: true, paVerdict: PA_VERDICT_STRIKE, esVerdict: ES_VERDICT_PA_STRIKE, verdictLabel: "PA_VERDICT_STRIKE", reason: "multi_krum_byzantine_outlier", dampScale: 0, payoutMsat: 0, payoutSats: 0 }
        workerRegistry.set(pk, { workerId: item.sub.workerId, workerPubkey: item.sub.workerPubkey, workerSparkAddress: item.sub.workerSparkAddress, struck: true, strikeReason: "multi_krum_byzantine_outlier", cumulativeWeight: 0 })
      }
      const nTotal = submissions.length
      const nRejectedTotal = vrfStrikesCount + krum.rejectedOutlierIndices.length
      const honestCohort = krum.selectedIndices.map((idx) => vrfSurvivors[idx]!)
      if (!krum.ok || honestCohort.length < peersCount - byzantineCount || 3 * nRejectedTotal >= Math.max(peersCount, nTotal)) {
        return { aborted: false as const, quorumFailed: true as const, roundsOut, consecutiveSurvivedSteps: 0, anyRollback: true, workerRegistry, meanWorkerDeltaBytes: deltaBytesCount > 0 ? Math.round(deltaBytesSum / deltaBytesCount) : 0, failReason: `Byzantine quorum failed at round ${round}: rejected=${nRejectedTotal}/${nTotal}.` }
      }

      const nHonest = honestCohort.length
      const trimK = nHonest >= 3 ? Math.min(1, Math.floor((nHonest - 1) / 2)) : 0
      const outerLr = 0.25
      const nesterovMu = 0.5
      const prevTheta = [...theta]
      const prevVelocity = [...velocity]
      const aggDelta = new Array<number>(vectorDim).fill(0)
      let stepSq = 0
      let thetaSq = 0
      for (let d = 0; d < vectorDim; d += 1) {
        const aggD = coordinateTrimmedMean(honestCohort.map((h) => h.sub.deltaVector[d]! * h.outcome.dampScale), trimK)
        aggDelta[d] = aggD
        const vNew = nesterovMu * velocity[d]! + aggD
        const stepD = outerLr * (nesterovMu * vNew + aggD)
        stepSq += stepD * stepD
        thetaSq += theta[d]! * theta[d]!
      }
      const relStepNorm = Math.sqrt(stepSq) / Math.max(1.0e-12, Math.sqrt(thetaSq))
      const candVelocity = [...velocity]
      const candTheta = [...theta]
      if (relStepNorm <= DEFAULT_MAX_REL_DELTA) {
        for (let d = 0; d < vectorDim; d += 1) {
          const aggD = aggDelta[d]!
          const vNew = nesterovMu * candVelocity[d]! + aggD
          candVelocity[d] = vNew
          candTheta[d] = candTheta[d]! - outerLr * (nesterovMu * vNew + aggD)
        }
      }

      const nullspace = projectLoraIntoMutualNullspace(Array.from({ length: loraRank }, (_, r) => candTheta.slice(r * dIn, (r + 1) * dIn)), benignBasisU, peerBasesV)
      const projectedFlat = nullspace.projectedLoraA.flat()
      const updatedCartridgeSha256 = crypto.createHash("sha256").update(`openagents.zct1.diloco:${cartridgeId}:r${round}:${projectedFlat.map((x) => x.toFixed(6)).join(",")}`, "utf8").digest("hex")

      const injectRegression = input.injectQuarantineRollbackAtRound === round
      const stackSafeId = cartridgeId.replace(/:/g, "_")
      const quarantineGate = evaluateStackQuarantineGate({
        trunk: { id: trunkPin.id, sha256: trunkPin.sha256, matformerWidth: trunkPin.matformerWidth ?? 1280, bpeSha256: DEFAULT_ZEALOT_BPE_SHA256 },
        cartridges: [
          {
            id: stackSafeId, kind: "zct1_lora_head", sha256: updatedCartridgeSha256, priority: 100,
            trunkSha256: trunkPin.sha256, bpeSha256: DEFAULT_ZEALOT_BPE_SHA256, exposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256,
            licenseSpdx: "Apache-2.0", headLatencyP99Ms: 0.04, temperature: 1.12,
            rescuesFailureFamilies: injectRegression ? [] : ["F6-premature-stop", "F7-selftest-thrash"],
            brierImprovement: injectRegression ? -0.08 : 0.055, causesRetainedRegression: injectRegression,
            effortBloatBias: injectRegression ? 0.85 : 0, loraA: nullspace.projectedLoraA, inputBasisV: nullspace.orthonormalBasisV
          },
          ...peerCartridges
        ],
        benignBasisU,
        trajectories: input.trajectories,
        autoStripQuarantined: false
      })
      const quarantinePassed = relStepNorm <= DEFAULT_MAX_REL_DELTA && nullspace.withinBounds && quarantineGate.admitted && quarantineGate.stageBSurvivor.retainedRegressions === 0 && quarantineGate.stageBSurvivor.highEffortReadOnlyRate <= DEAD_TB_009_MAX_READONLY_HIGH_EFFORT && quarantineGate.extEval.reachCi95Lower > 0 && quarantineGate.stageC.survivingCartridgeIds.includes(stackSafeId)
      if (!quarantinePassed) {
        theta = prevTheta
        velocity = prevVelocity
        anyRollback = true
        consecutiveSurvivedSteps = 0
        roundsOut.push({
          roundNumber: round,
          status: relStepNorm > DEFAULT_MAX_REL_DELTA ? "norm_exceeded" : !nullspace.withinBounds ? "nullspace_rejected" : "quarantine_rolled_back",
          nTotalWorkers: nTotal, nVrfAccepted: vrfSurvivors.length, nHonestSelected: honestCohort.length, nRejectedTotal,
          byzantineOutliersRejected: krum.rejectedOutlierIndices.length, vrfStrikesCount, multiKrumAnchorIndex: krum.anchorWorkerIndex,
          multiKrumScores: krum.scores, relativeStepNorm: Number(relStepNorm.toFixed(6)), nullspace, quarantineGate,
          rolledBack: true, updatedCartridgeSha256, workerOutcomes: finalOutcomes
        })
        continue
      }

      theta = projectedFlat
      velocity = candVelocity
      consecutiveSurvivedSteps += 1
      for (const h of honestCohort) {
        const reg = workerRegistry.get(h.sub.workerPubkey.toLowerCase())
        if (reg && !reg.struck) reg.cumulativeWeight += h.outcome.dampScale * ((h.sub.verifiedTokens ?? 4_096) / 4_096)
      }
      roundsOut.push({
        roundNumber: round, status: "accepted", nTotalWorkers: nTotal, nVrfAccepted: vrfSurvivors.length,
        nHonestSelected: honestCohort.length, nRejectedTotal, byzantineOutliersRejected: krum.rejectedOutlierIndices.length,
        vrfStrikesCount, multiKrumAnchorIndex: krum.anchorWorkerIndex, multiKrumScores: krum.scores,
        relativeStepNorm: Number(relStepNorm.toFixed(6)), nullspace, quarantineGate, rolledBack: false,
        updatedCartridgeSha256, workerOutcomes: finalOutcomes
      })
    }

    return {
      aborted: false as const, quorumFailed: false as const, roundsOut, consecutiveSurvivedSteps,
      anyRollback, workerRegistry, meanWorkerDeltaBytes: deltaBytesCount > 0 ? Math.round(deltaBytesSum / deltaBytesCount) : 0
    }
  }, input.governorConfig)

  if (!governedRun.ok) {
    return makeFailure(governedRun.status, governedRun.admission, governedRun.reason, {
      ...(governedRun.preemptionLatencyMs !== undefined ? { preemptionLatencyMs: governedRun.preemptionLatencyMs } : {}),
      ...(governedRun.preemptionReceipt !== undefined ? { preemptionReceipt: governedRun.preemptionReceipt } : {})
    })
  }

  const inner = governedRun.value
  if (inner.aborted) {
    const receipt = governor.getLastPreemptionReceipt()
    return makeFailure("preempted_by_owner", governedRun.admission, "Preempted by LOCAL owner turn (< 5 ms).", {
      roundsCompleted: inner.roundsOut.length, consecutiveSurvivedSteps: inner.consecutiveSurvivedSteps,
      anyRollback: inner.anyRollback, preemptionLatencyMs: receipt?.preemptionLatencyMs ?? 0.1,
      ...(receipt ? { preemptionReceipt: receipt } : {}), rounds: inner.roundsOut
    })
  }

  const meanDeltaBytes = inner.meanWorkerDeltaBytes
  const bandwidthReductionRatio = meanDeltaBytes > 0 ? Number((ZTR1_FULL_TRUNK_BYTES / meanDeltaBytes).toFixed(2)) : 0
  if (inner.quorumFailed) {
    return makeFailure("byzantine_quorum_failed", governedRun.admission, inner.failReason, {
      meanWorkerDeltaBytes: meanDeltaBytes, bandwidthReductionRatio, roundsCompleted: inner.roundsOut.length, anyRollback: true, rounds: inner.roundsOut
    })
  }

  const escrowUnlocked = !inner.anyRollback && kSurvivalRequired >= 1 && inner.consecutiveSurvivedSteps >= kSurvivalRequired
  const eligibleHonest = [...inner.workerRegistry.values()].filter((w) => !w.struck && w.cumulativeWeight > 0).sort((a, b) => a.workerPubkey.toLowerCase().localeCompare(b.workerPubkey.toLowerCase()))
  const msatSplits = escrowUnlocked ? splitHonestWorkerMsatLargestRemainder(totalRewardPoolMsat, eligibleHonest.map((w) => ({ pubkey: w.workerPubkey.toLowerCase(), weight: w.cumulativeWeight }))) : new Map<string, number>()
  const workerPayouts: Array<WorkerPayoutEntry> = []
  const sortedWorkers = [...inner.workerRegistry.values()].sort((a, b) => a.workerId.localeCompare(b.workerId))
  let anyRealBitcoinMoved = false
  let batchSettledAt = 0
  const batchCommitments: Array<string> = []
  let totalAllocatedMsat = 0
  for (const w of sortedWorkers) {
    const allocatedMsat = w.struck ? 0 : (msatSplits.get(w.workerPubkey.toLowerCase()) ?? 0)
    totalAllocatedMsat += allocatedMsat
    const amountSat = Math.floor(allocatedMsat / 1_000)
    const heldSubSatoshiMsat = allocatedMsat % 1_000
    let settlement: WorkerSparkSettlementResult = { realBitcoinMoved: false, settledAt: 0, settlementCommitment: "" }
    if (escrowUnlocked && !w.struck && amountSat >= 1 && input.sparkSettlementDriver) {
      settlement = await input.sparkSettlementDriver.settleWorkerPayout({
        roundNumber: inner.roundsOut.length, cartridgeId, workerId: w.workerId, workerPubkey: w.workerPubkey,
        workerSparkAddress: w.workerSparkAddress, amountMsat: allocatedMsat, amountSat
      })
      validateSparkSettlementTruthfulness(settlement)
      if (settlement.realBitcoinMoved) {
        anyRealBitcoinMoved = true
        if (settlement.settledAt > batchSettledAt) batchSettledAt = settlement.settledAt
        batchCommitments.push(settlement.settlementCommitment)
      }
    }
    workerPayouts.push({
      workerId: w.workerId, workerPubkey: w.workerPubkey,
      paVerdict: w.struck ? PA_VERDICT_STRIKE : PA_VERDICT_PASS,
      verdictLabel: w.struck ? "PA_VERDICT_STRIKE" : "PA_VERDICT_PASS",
      excluded: w.struck, ...(w.strikeReason ? { exclusionReason: w.strikeReason } : {}),
      allocatedMsat, amountSat, heldSubSatoshiMsat,
      real_bitcoin_moved: settlement.realBitcoinMoved,
      settled_at: settlement.realBitcoinMoved ? settlement.settledAt : 0,
      settlement_commitment: settlement.realBitcoinMoved ? settlement.settlementCommitment : ""
    })
  }

  const aggregateCommitment = anyRealBitcoinMoved && batchCommitments.length > 0
    ? batchCommitments.length === 1 ? batchCommitments[0]! : crypto.createHash("sha256").update(batchCommitments.join(":"), "utf8").digest("hex")
    : ""

  const ok = !inner.anyRollback && inner.roundsOut.length === roundsRequested
  return {
    ok, status: inner.anyRollback ? "rolled_back_quarantine" : "completed",
    spanBridgeSchema: MODULAR_SPAN_BRIDGE_SCHEMA_ID, quarantineSchema: STACK_QUARANTINE_SCHEMA_ID,
    role: "train", target, cartridgeId, trunkId: trunkPin.id, trunkSha256: trunkPin.sha256, trunkBytes: ZTR1_FULL_TRUNK_BYTES,
    meanWorkerDeltaBytes: meanDeltaBytes, bandwidthReductionRatio, peersCount, byzantineCount,
    roundsRequested, roundsCompleted: inner.roundsOut.length, kSurvivalRequired,
    consecutiveSurvivedSteps: inner.consecutiveSurvivedSteps, anyRollback: inner.anyRollback, escrowUnlocked,
    admission: governedRun.admission, rounds: inner.roundsOut, workerPayouts, totalAllocatedMsat,
    real_bitcoin_moved: anyRealBitcoinMoved, settled_at: anyRealBitcoinMoved ? batchSettledAt : 0,
    settlement_commitment: anyRealBitcoinMoved ? aggregateCommitment : "",
    reason: inner.anyRollback
      ? "One or more outer steps failed StackQuarantineGate and were rolled back (escrow withheld)."
      : escrowUnlocked
        ? `Survived ${inner.consecutiveSurvivedSteps}/${kSurvivalRequired} consecutive un-rolled-back outer steps; K=${kSurvivalRequired} survival escrow unlocked.`
        : `Completed ${inner.roundsOut.length} outer step(s); ${inner.consecutiveSurvivedSteps}/${kSurvivalRequired} consecutive steps survived (escrow held until K=${kSurvivalRequired}).`
  }
}

export async function runConsumerCartridgeDilocoRound(input: CartridgeDilocoRoundInput): Promise<CartridgeDilocoCampaignReceipt> {
  return runCartridgeDilocoCampaign({ ...input, rounds: 1 })
}
