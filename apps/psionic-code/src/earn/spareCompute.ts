/**
 * Phase E2 — Lane 2: Spare Compute (`pylon` `OACI PQ2` `0x0301` & `openagents-swarm` `BEP-52`, `#14985`).
 *
 * Wires `~/.openagents/psionic-code/earn.json` (`compute.optInWhenLive`, `onlyOnAc`,
 * `gpuIdleAfterSec`, `maxGpuTempC`) directly into `@openagentsinc/agent/earn/computeGovernor.ts`:
 *   - Owner-first hardware admission (`AC-only`, `<= 80°C`, `#14688` Metal heavy lock & `>= 35 GiB`
 *     APFS free-disk swap floor, `idleForSec >= gpuIdleAfterSec`).
 *   - `< 5 ms` immediate `LOCAL > TRUSTED > MESH` abort on foreground keypress or prompt.
 *   - Zero presence pay (`CPL-EARN-06`): pays strictly per canary-verified `OACI PQ2` (`0x0301`)
 *     token or SHA-256 Merkle-verified `BEP-52` chunk proof (`ExposureLedger` `ZLR1` clean).
 */
import os from "node:os"
import {
  evaluateSpareComputeAdmission,
  OACI_PQ2_SUITE_ID,
  SharedOwnerFirstGovernor,
  verifyBep52ChunkSeedingProof,
  verifyOaciPq2ServingProof,
  type Bep52ChunkSeedingProofInput,
  type ForegroundPreemptionReceipt,
  type OaciPq2ServingProofInput,
  type SpareComputeAdmissionDecision,
  type SpareComputeGovernorInput,
  type VerifiedSpareComputePayout
} from "@openagentsinc/agent/earn/computeGovernor.ts"
import {
  notifyEarnStateChanged,
  readEarnModeStateSync,
  recordEarnReceiptSync
} from "./earnState.ts"

export type SpareComputeHardwareTier = "tier0_cpu_seed_validator" | "tier1_gpu_oaci_diloco"

export interface SpareComputeReadinessReport {
  readonly availability: "coming_soon"
  readonly earnModeEnabled: boolean
  readonly optInWhenLive: boolean
  readonly hardwareTier: SpareComputeHardwareTier
  readonly arch: string
  readonly ramGib: number
  readonly oaciPq2SuiteHex: "0x0301"
  readonly bep52SwarmSupported: true
  readonly governorDecision: SpareComputeAdmissionDecision
}

export function probeSpareComputeReadiness(options?: {
  readonly homeDir?: string | undefined
  readonly governorOverrides?: SpareComputeGovernorInput | undefined
}): SpareComputeReadinessReport {
  const homeDir = options?.homeDir ?? os.homedir()
  const state = readEarnModeStateSync(homeDir)
  const ramGib = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10
  const isGpuCapable =
    (process.platform === "darwin" && process.arch === "arm64" && ramGib >= 16) ||
    process.platform === "linux"
  const hardwareTier: SpareComputeHardwareTier = isGpuCapable
    ? "tier1_gpu_oaci_diloco"
    : "tier0_cpu_seed_validator"

  const governorDecision = evaluateSpareComputeAdmission({
    earnModeEnabled: state.enabled,
    optInWhenLive: state.lanes.compute.optInWhenLive,
    onlyOnAc: state.lanes.compute.onlyOnAc,
    gpuIdleAfterSec: state.lanes.compute.gpuIdleAfterSec,
    maxGpuTempC: state.lanes.compute.maxGpuTempC,
    ...options?.governorOverrides
  })

  return {
    availability: "coming_soon",
    earnModeEnabled: state.enabled,
    optInWhenLive: state.lanes.compute.optInWhenLive,
    hardwareTier,
    arch: `${process.platform}-${process.arch}`,
    ramGib,
    oaciPq2SuiteHex: "0x0301",
    bep52SwarmSupported: true,
    governorDecision
  }
}

export interface SpareComputeWindowOutcome {
  readonly ok: boolean
  readonly status: "completed" | "rejected" | "preempted" | "verification_failed"
  readonly admission: SpareComputeAdmissionDecision
  readonly preemptionReceipt?: ForegroundPreemptionReceipt | undefined
  readonly verification?: VerifiedSpareComputePayout | undefined
  readonly accruedSubSatoshiMsat: number
  readonly settledSats: number
}

export class SpareComputeSessionCoordinator {
  private readonly homeDir: string
  private readonly governor: SharedOwnerFirstGovernor
  private heldSubSatoshiMsat = 0

  constructor(options?: {
    readonly homeDir?: string | undefined
    readonly governorDefaults?: SpareComputeGovernorInput | undefined
  }) {
    this.homeDir = options?.homeDir ?? os.homedir()
    this.governor = new SharedOwnerFirstGovernor(options?.governorDefaults)
  }

  getHeldSubSatoshiMsat(): number {
    return this.heldSubSatoshiMsat
  }

  getActiveJobCount(): number {
    return this.governor.getActiveJobCount()
  }

  onForegroundUserActivity(
    trigger: "keypress" | "prompt" = "keypress",
    nowMs: number = Date.now()
  ): ForegroundPreemptionReceipt {
    return this.governor.notifyForegroundActivity(trigger, "LOCAL", nowMs)
  }

  private buildStateGovernorInput(
    overrides?: SpareComputeGovernorInput
  ): SpareComputeGovernorInput {
    const state = readEarnModeStateSync(this.homeDir)
    return {
      earnModeEnabled: state.enabled,
      optInWhenLive: state.lanes.compute.optInWhenLive,
      onlyOnAc: state.lanes.compute.onlyOnAc,
      gpuIdleAfterSec: state.lanes.compute.gpuIdleAfterSec,
      maxGpuTempC: state.lanes.compute.maxGpuTempC,
      ...overrides
    }
  }

  private finalizeVerifiedPayout(
    jobId: string,
    buyerLabel: string,
    admission: SpareComputeAdmissionDecision,
    verified: VerifiedSpareComputePayout
  ): SpareComputeWindowOutcome {
    if (!verified.ok) {
      return {
        ok: false,
        status: "verification_failed",
        admission,
        verification: verified,
        accruedSubSatoshiMsat: this.heldSubSatoshiMsat,
        settledSats: 0
      }
    }

    const combinedMsat = this.heldSubSatoshiMsat + verified.payoutMsat
    const totalSettleableSats = Math.floor(combinedMsat / 1_000)
    const remainderMsat = combinedMsat % 1_000
    let settledSats = 0

    if (verified.real_bitcoin_moved && totalSettleableSats > 0) {
      this.heldSubSatoshiMsat = remainderMsat
      settledSats = totalSettleableSats
      recordEarnReceiptSync(
        {
          purchaseId: `compute_${verified.workKind}_${jobId}`,
          quoteId: verified.settlement_commitment.slice(0, 32),
          lane: "compute",
          kind: "sale",
          visibility: "private",
          acceptedCount: 1,
          settledSats,
          agreementEventId: verified.settlement_commitment,
          sparkTransferId: verified.settlement_commitment,
          buyerLabel,
          settledAtMs: verified.settled_at * 1_000
        },
        this.homeDir
      )
      notifyEarnStateChanged()
    } else {
      this.heldSubSatoshiMsat = combinedMsat
    }

    return {
      ok: true,
      status: "completed",
      admission,
      verification: verified,
      accruedSubSatoshiMsat: this.heldSubSatoshiMsat,
      settledSats
    }
  }

  async runOaciPq2ServingWindow(
    worker: (signal: AbortSignal) => Promise<OaciPq2ServingProofInput>,
    governorOverrides?: SpareComputeGovernorInput
  ): Promise<SpareComputeWindowOutcome> {
    const govInput = this.buildStateGovernorInput(governorOverrides)
    const execRes = await this.governor.runGovernedAsync(govInput, worker)
    if (!execRes.ok) {
      return {
        ok: false,
        status: execRes.status,
        admission: execRes.admission,
        preemptionReceipt: execRes.preemptionReceipt,
        accruedSubSatoshiMsat: this.heldSubSatoshiMsat,
        settledSats: 0
      }
    }

    const verified = verifyOaciPq2ServingProof(execRes.value)
    return this.finalizeVerifiedPayout(
      execRes.value.jobId,
      `Pylon OACI PQ2 (0x${OACI_PQ2_SUITE_ID.toString(16).padStart(4, "0")})`,
      execRes.admission,
      verified
    )
  }

  async runBep52ChunkSeedingWindow(
    worker: (signal: AbortSignal) => Promise<Bep52ChunkSeedingProofInput>,
    governorOverrides?: SpareComputeGovernorInput
  ): Promise<SpareComputeWindowOutcome> {
    const govInput = this.buildStateGovernorInput(governorOverrides)
    const execRes = await this.governor.runGovernedAsync(govInput, worker)
    if (!execRes.ok) {
      return {
        ok: false,
        status: execRes.status,
        admission: execRes.admission,
        preemptionReceipt: execRes.preemptionReceipt,
        accruedSubSatoshiMsat: this.heldSubSatoshiMsat,
        settledSats: 0
      }
    }

    const verified = verifyBep52ChunkSeedingProof(execRes.value)
    return this.finalizeVerifiedPayout(
      execRes.value.infohashV2Hex.slice(0, 16),
      "openagents-swarm BEP-52 Seeding",
      execRes.admission,
      verified
    )
  }
}
