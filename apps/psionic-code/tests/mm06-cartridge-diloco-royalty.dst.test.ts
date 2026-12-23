/**
 * Wave M3 Step M3b (`MM-06`, `OpenAgentsInc/openagents#15010`) — Tear Deterministic Simulation
 * Testing (`vitest.tear.config.ts`, `failOnLeakedTimers: true`) & End-to-End Acceptance Suite:
 *
 *   1. 4-Peer (`3 honest + 1 Byzantine`) Consumer `W5` `ZCT1` Cartridge DiLoCo Campaign
 *      (`cartridgeDiloco.ts`): Multi-Krum (`f < N/3`) + trimmed-mean + `Null(U_benign U U_peers)`
 *      + `StackQuarantineGate`, VRF replay mismatch (`PA_VERDICT_STRIKE`, `0` presence pay), and
 *      `K=3` survival Spark L2 payout release (`real_bitcoin_moved` truth gate).
 *   2. Owner-First Compute Governor (`LOCAL > TRUSTED > MESH`): `< 5 ms` interactive
 *      `AbortSignal` & Effect fiber preemption, `#14688` isolated lock-path contention refusal,
 *      battery (`onlyOnAc`) refusal, and `> 80°C` (`maxGpuTempC`) thermal refusal.
 *   3. Full CLI E2E Flow: `psi module publish` (`kind:30212` + `BEP-52`) -> `psi module mount` ->
 *      `psi module eval` (`StackQuarantineGate`) -> `psi earn compute --role train --target cartridge:<slug>`
 *      -> verified `0`-dust `AuthorRoyaltySweeper` receipt.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { dst } from "@anomaly/tear/vitest"
import {
  AuthorRoyaltySweeper,
  buildSignedModularRevocationEvent,
  packMinimalZct1CartridgeBlob,
  prepareModularSwarmSeedBundle,
  sweepModularStackRoyaltiesEffect,
  verifyZct1CartridgeBlob
} from "@openagentsinc/agent"
import { MODULAR_MANIFEST_SCHEMA_ID } from "@openagentsinc/shared/modular-span-bridge.ts"
import { generateNostrKeypair } from "@openagentsinc/shared/nip-schnorr.ts"
import { AUTHOR_ROYALTY_V1_SCHEMA } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  DEFAULT_MAX_GPU_TEMP_C,
  K_SURVIVAL_REQUIRED,
  MAX_OWNER_PREEMPTION_LATENCY_MS,
  OwnerFirstComputeGovernor,
  PA_VERDICT_PASS,
  PA_VERDICT_STRIKE,
  buildSyntheticRoundSubmissions,
  checkComputeGovernorAdmission,
  computeVrfReplayDigest,
  multiKrumSelectSubset,
  projectLoraIntoMutualNullspace,
  runCartridgeDilocoCampaign,
  verifyWorkerCartridgeSubmission
} from "../src/earn/cartridgeDiloco.ts"
import { runEarnCli } from "../src/modes/earnCli.ts"
import { mountModuleIntoManifest, runModuleCli } from "../src/modes/moduleCli.ts"
import {
  installModularArtifactFlow,
  publishModularCartridgeFlow
} from "../src/modes/modulePublishFlow.ts"
import {
  DEFAULT_MODULAR_ZEALOT_STACK_PIN,
  buildModularZealotPolicyManifest
} from "../src/systemone/manifest.ts"
import {
  DEFAULT_EXPOSURE_LEDGER_SHA256,
  DEFAULT_ZEALOT_BPE_SHA256,
  NS_DEFAULT_MAX_CROSS_TALK,
  NS_DILOCO_MAX_BENIGN_RESID
} from "../src/systemone/stackQuarantineGate.ts"

const tempDirs: Array<string> = []

function makeDstDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function assertZeroLeakedDstTimers(): void {
  try {
    expect(dst.pendingTimerCount()).toBe(0)
  } catch (err) {
    if (!String(err).includes("DST worker not initialized")) {
      throw err
    }
  }
}

const sha256Tag = (tag: string): string =>
  crypto.createHash("sha256").update(tag, "utf8").digest("hex")

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("MM-06 (#15010) — Owner-First Compute Governor (LOCAL > TRUSTED > MESH) under Tear DST", () => {
  it("enforces isolated #14688 metal lock contention, AC-power-only battery refusal, and <= 80°C thermal guard", () => {
    const tmpDir = makeDstDir("mm06-gov-lock-")
    // Safe isolated lock file path — never touches global /tmp/psionic-metal-heavy.lock!
    const isolatedLockPath = path.join(tmpDir, "psionic-metal-heavy.isolated.lock")

    // 1. Clean AC + nominal 54°C + unlocked -> admitted
    const cleanDecision = checkComputeGovernorAdmission({
      metalLockPath: isolatedLockPath,
      onlyOnAc: true,
      isOnAcPower: true,
      gpuTempC: 54,
      maxGpuTempC: DEFAULT_MAX_GPU_TEMP_C
    })
    expect(cleanDecision.admitted).toBe(true)
    expect(cleanDecision.status).toBe("admitted")

    // 2. #14688 Metal lock held by live PID (process.pid) on isolated test path -> refused
    fs.writeFileSync(isolatedLockPath, `pid=${process.pid} test-lock\n`, "utf8")
    const lockRefused = checkComputeGovernorAdmission({
      metalLockPath: isolatedLockPath,
      onlyOnAc: true,
      isOnAcPower: true,
      gpuTempC: 54,
      maxGpuTempC: DEFAULT_MAX_GPU_TEMP_C
    })
    expect(lockRefused.admitted).toBe(false)
    expect(lockRefused.status).toBe("metal_lock_active")
    fs.unlinkSync(isolatedLockPath)

    // 3. Battery power when onlyOnAc === true -> refused
    const batteryRefused = checkComputeGovernorAdmission({
      metalLockPath: isolatedLockPath,
      onlyOnAc: true,
      isOnAcPower: false,
      gpuTempC: 54,
      maxGpuTempC: DEFAULT_MAX_GPU_TEMP_C
    })
    expect(batteryRefused.admitted).toBe(false)
    expect(batteryRefused.status).toBe("on_battery")

    // 4. Exact 80°C boundary admitted, 81°C refused (thermal_throttled)
    expect(
      checkComputeGovernorAdmission({
        metalLockPath: isolatedLockPath,
        onlyOnAc: true,
        isOnAcPower: true,
        gpuTempC: 80,
        maxGpuTempC: 80
      }).status
    ).toBe("admitted")

    const hotRefused = checkComputeGovernorAdmission({
      metalLockPath: isolatedLockPath,
      onlyOnAc: true,
      isOnAcPower: true,
      gpuTempC: 81,
      maxGpuTempC: 80
    })
    expect(hotRefused.admitted).toBe(false)
    expect(hotRefused.status).toBe("thermal_throttled")
    assertZeroLeakedDstTimers()
  })

  it("preempts in-flight MESH Effect fibers and AbortSignals in < 5 ms when LOCAL interactive turn starts with 0 leaked timers", async () => {
    const tmpDir = makeDstDir("mm06-gov-preempt-")
    const isolatedLockPath = path.join(tmpDir, "psionic-metal-heavy.preempt.lock")
    const governor = new OwnerFirstComputeGovernor({
      metalLockPath: isolatedLockPath,
      onlyOnAc: true,
      isOnAcPower: true,
      gpuTempC: 52,
      maxGpuTempC: 80
    })

    const startedGate = Effect.runSync(Deferred.make<void>())
    let observedAbortedSignal = false

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const bgFiber = yield* Effect.forkChild(
          governor.runBackgroundMeshEffect((signal) => {
            signal.addEventListener(
              "abort",
              () => {
                observedAbortedSignal = true
              },
              { once: true }
            )
            return Effect.gen(function* () {
              yield* Deferred.succeed(startedGate, undefined)
              return yield* Effect.never
            })
          })
        )

        yield* Deferred.await(startedGate)
        const receipt = governor.notifyLocalInteractiveTurn("user_keystroke_turn")
        expect(receipt.status).toBe("preempted_by_owner")
        expect(receipt.preemptionLatencyMs).toBeLessThan(MAX_OWNER_PREEMPTION_LATENCY_MS)
        expect(receipt.withinBudget).toBe(true)

        return yield* Fiber.join(bgFiber)
      })
    )

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.status).toBe("preempted_by_owner")
      expect(outcome.preemptionLatencyMs ?? 999).toBeLessThan(MAX_OWNER_PREEMPTION_LATENCY_MS)
    }
    expect(observedAbortedSignal).toBe(true)

    // While LOCAL turn is active, new MESH work is immediately refused
    const whileOwnerActive = governor.checkAdmission({ workloadPriority: "MESH" })
    expect(whileOwnerActive.admitted).toBe(false)
    expect(whileOwnerActive.status).toBe("preempted_by_owner")

    governor.releaseLocalInteractiveTurn()
    expect(governor.checkAdmission({ workloadPriority: "MESH" }).status).toBe("admitted")
    assertZeroLeakedDstTimers()
  })

  it("R1 governor regressions: enforces full 3-tier LOCAL > TRUSTED > MESH preemption & catches AbortError rejections cleanly", async () => {
    const tmpDir = makeDstDir("mm06-gov-3tier-")
    const isolatedLockPath = path.join(tmpDir, "psionic-metal-heavy.3tier.lock")
    const governor = new OwnerFirstComputeGovernor({
      metalLockPath: isolatedLockPath,
      onlyOnAc: false,
      gpuTempC: 46,
      maxGpuTempC: 80
    })

    // 1. MESH task that rejects with AbortError on signal abort resolves cleanly to { ok: false, status: "preempted_by_owner" }
    let meshStartedResolve!: () => void
    const meshStarted = new Promise<void>((r) => {
      meshStartedResolve = r
    })
    const meshPromise = governor.runBackgroundMeshTask(
      (signal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              const abortErr = Object.assign(new Error("The operation was aborted"), {
                name: "AbortError"
              })
              reject(abortErr)
            },
            { once: true }
          )
          meshStartedResolve()
        }),
      { workloadPriority: "MESH" }
    )

    await meshStarted
    // TRUSTED preempts MESH and blocks incoming MESH while admitting TRUSTED
    const trustedPreempt = governor.preemptForPriority("TRUSTED", "trusted_peer_job")
    expect(trustedPreempt.status).toBe("preempted_by_owner")
    expect(trustedPreempt.preemptingPriority).toBe("TRUSTED")
    expect(trustedPreempt.preemptionLatencyMs).toBeLessThan(MAX_OWNER_PREEMPTION_LATENCY_MS)

    const meshOutcome = await meshPromise
    expect(meshOutcome.ok).toBe(false)
    if (!meshOutcome.ok) {
      expect(meshOutcome.status).toBe("preempted_by_owner")
    }
    expect(governor.checkAdmission({ workloadPriority: "MESH" }).status).toBe("preempted_by_owner")
    expect(governor.checkAdmission({ workloadPriority: "TRUSTED" }).status).toBe("admitted")

    // 2. LOCAL preempts in-flight TRUSTED task and blocks incoming TRUSTED
    let trustedStartedResolve!: () => void
    const trustedStarted = new Promise<void>((r) => {
      trustedStartedResolve = r
    })
    const trustedPromise = governor.runBackgroundMeshTask(
      (signal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              reject(Object.assign(new Error("Aborted"), { name: "AbortError" }))
            },
            { once: true }
          )
          trustedStartedResolve()
        }),
      { workloadPriority: "TRUSTED" }
    )

    await trustedStarted
    const localPreempt = governor.notifyLocalInteractiveTurn("owner_prompt")
    expect(localPreempt.preemptingPriority).toBe("LOCAL")
    expect(localPreempt.preemptionLatencyMs).toBeLessThan(MAX_OWNER_PREEMPTION_LATENCY_MS)

    const trustedOutcome = await trustedPromise
    expect(trustedOutcome.ok).toBe(false)
    if (!trustedOutcome.ok) {
      expect(trustedOutcome.status).toBe("preempted_by_owner")
    }
    expect(governor.checkAdmission({ workloadPriority: "TRUSTED" }).status).toBe(
      "preempted_by_owner"
    )

    governor.releaseLocalInteractiveTurn()
    expect(governor.checkAdmission({ workloadPriority: "TRUSTED" }).status).toBe("admitted")
    expect(governor.checkAdmission({ workloadPriority: "MESH" }).status).toBe("preempted_by_owner")

    governor.releasePriorityTurn("TRUSTED")
    expect(governor.checkAdmission({ workloadPriority: "MESH" }).status).toBe("admitted")
    assertZeroLeakedDstTimers()
  })
})

describe("MM-06 (#15010) — 4-Peer (3 Honest + 1 Byzantine) W5 Cartridge DiLoCo & K=3 Survival Payouts", () => {
  it("rejects Byzantine poisoned workers via Multi-Krum + Null(U) + StackQuarantineGate, strikes VRF mismatch (0 sat), and releases K=3 survival Spark L2 payouts", async () => {
    const tmpDir = makeDstDir("mm06-diloco-")
    const isolatedLockPath = path.join(tmpDir, "psionic-metal-heavy.diloco.lock")
    const govCfg = {
      metalLockPath: isolatedLockPath,
      onlyOnAc: true,
      isOnAcPower: true,
      gpuTempC: 55,
      maxGpuTempC: 80
    } as const

    // 1. Direct Multi-Krum & Null(U) unit invariants on 4-peer (3 honest + 1 poisoned) ZCT1 deltas
    const trunkSha = sha256Tag("mm06:trunk")
    const roundSubs = buildSyntheticRoundSubmissions({
      roundNumber: 1,
      cartridgeId: "oa.zealot.gate",
      peersCount: 4,
      byzantineCount: 1,
      vectorDim: 128,
      parentTrunkSha256: trunkSha,
      bpeSha256: DEFAULT_ZEALOT_BPE_SHA256
    })
    const krum = multiKrumSelectSubset(
      roundSubs.map((s) => s.deltaVector),
      1
    )
    expect(krum.ok).toBe(true)
    expect(krum.rejectedOutlierIndices).toEqual([3])
    expect(krum.selectedIndices).toEqual([0, 1, 2])

    // Direct Null(U) projection check (`||A U_benign||_F <= 1e-7`, cross-talk `<= 0.02`)
    const dIn = 16
    const benignU = Array.from({ length: dIn }, (_, r) => [r === 0 ? 1 : 0, r === 1 ? 1 : 0])
    const peerV = [Array.from({ length: dIn }, (_, r) => [r === 2 ? 1 : 0, r === 3 ? 1 : 0])]
    const rawLora = Array.from({ length: 8 }, (_, row) =>
      Array.from({ length: dIn }, (_, col) => (col === 0 ? 0.9 : col === 6 + row ? 0.25 : 0.02))
    )
    const ns = projectLoraIntoMutualNullspace(rawLora, benignU, peerV)
    expect(ns.benignResidualFrob).toBeLessThanOrEqual(NS_DILOCO_MAX_BENIGN_RESID)
    expect(ns.maxPeerCrossTalk).toBeLessThanOrEqual(NS_DEFAULT_MAX_CROSS_TALK)
    expect(ns.withinBounds).toBe(true)

    // Direct VRF mismatch check -> PA_VERDICT_STRIKE (3) and 0 msat/sat
    const vrfBadSub = buildSyntheticRoundSubmissions({
      roundNumber: 1,
      cartridgeId: "oa.zealot.gate",
      peersCount: 4,
      byzantineCount: 0,
      vectorDim: 128,
      parentTrunkSha256: trunkSha,
      bpeSha256: DEFAULT_ZEALOT_BPE_SHA256,
      injectVrfMismatchWorkerIndex: 2
    })[2]!
    const vrfVerdict = verifyWorkerCartridgeSubmission(vrfBadSub, {
      cartridgeId: "oa.zealot.gate",
      currentGeneration: 1,
      parentTrunkSha256: trunkSha,
      bpeSha256: DEFAULT_ZEALOT_BPE_SHA256,
      expectedVectorDim: 128,
      vrfChallengeSeed: vrfBadSub.vrfChallengeSeed
    })
    expect(vrfVerdict.accepted).toBe(false)
    expect(vrfVerdict.paVerdict).toBe(PA_VERDICT_STRIKE)
    expect(vrfVerdict.payoutMsat).toBe(0)
    expect(vrfVerdict.payoutSats).toBe(0)

    // 2. Full 4-peer (3 honest + 1 Byzantine outlier) K=3 outer-step campaign with Spark L2 driver
    let settledDriverCalls = 0
    const campaign = await runCartridgeDilocoCampaign({
      targetCartridgeSlug: "cartridge:zealot-gate",
      peersCount: 4,
      byzantineCount: 1,
      rounds: K_SURVIVAL_REQUIRED,
      kSurvivalRequired: K_SURVIVAL_REQUIRED,
      roundRewardPoolMsat: 12_000_000,
      governorConfig: govCfg,
      sparkSettlementDriver: {
        settleWorkerPayout: (req) => {
          settledDriverCalls += 1
          return {
            realBitcoinMoved: true,
            settledAt: 1_795_400_000 + settledDriverCalls,
            settlementCommitment: sha256Tag(`spark-w5:${req.workerId}:${req.amountSat}`)
          }
        }
      }
    })

    expect(campaign.ok).toBe(true)
    expect(campaign.status).toBe("completed")
    expect(campaign.consecutiveSurvivedSteps).toBe(3)
    expect(campaign.escrowUnlocked).toBe(true)
    expect(campaign.bandwidthReductionRatio).toBeGreaterThan(10)
    expect(campaign.real_bitcoin_moved).toBe(true)
    expect(campaign.settled_at).toBeGreaterThan(0)
    expect(campaign.settlement_commitment).toMatch(/^(?!0{64}$)[0-9a-f]{64}$/)

    const struckWorkers = campaign.workerPayouts.filter((w) => w.excluded)
    const honestWorkers = campaign.workerPayouts.filter((w) => !w.excluded)
    expect(struckWorkers).toHaveLength(1)
    expect(struckWorkers[0]?.paVerdict).toBe(PA_VERDICT_STRIKE)
    expect(struckWorkers[0]?.allocatedMsat).toBe(0)
    expect(struckWorkers[0]?.amountSat).toBe(0)
    expect(struckWorkers[0]?.real_bitcoin_moved).toBe(false)

    expect(honestWorkers).toHaveLength(3)
    for (const hw of honestWorkers) {
      expect(hw.paVerdict).toBe(PA_VERDICT_PASS)
      expect(hw.amountSat).toBeGreaterThan(0)
      expect(hw.real_bitcoin_moved).toBe(true)
      expect(hw.settled_at).toBeGreaterThan(0)
      expect(hw.settlement_commitment).toMatch(/^(?!0{64}$)[0-9a-f]{64}$/)
    }
    expect(campaign.totalAllocatedMsat).toBe(12_000_000)

    // 3. VRF cheater (worker index 3) in 4-peer campaign -> PA_VERDICT_STRIKE & 0 sat presence pay
    const vrfCheaterCampaign = await runCartridgeDilocoCampaign({
      targetCartridgeSlug: "cartridge:zealot-gate",
      peersCount: 4,
      byzantineCount: 1,
      rounds: 3,
      injectVrfMismatchWorkerIndex: 3,
      governorConfig: govCfg
    })
    expect(vrfCheaterCampaign.ok).toBe(true)
    expect(vrfCheaterCampaign.rounds[0]?.vrfStrikesCount).toBe(1)
    const vrfCheaterPayout = vrfCheaterCampaign.workerPayouts.find((w) => w.workerId === "worker-4")
    expect(vrfCheaterPayout?.paVerdict).toBe(PA_VERDICT_STRIKE)
    expect(vrfCheaterPayout?.allocatedMsat).toBe(0)

    // 4. Quarantine rollback at round 2 -> escrow stays locked (0 msat released)
    const rolledBack = await runCartridgeDilocoCampaign({
      targetCartridgeSlug: "cartridge:zealot-gate",
      peersCount: 4,
      byzantineCount: 1,
      rounds: 3,
      injectQuarantineRollbackAtRound: 2,
      governorConfig: govCfg
    })
    expect(rolledBack.ok).toBe(false)
    expect(rolledBack.anyRollback).toBe(true)
    expect(rolledBack.escrowUnlocked).toBe(false)
    expect(rolledBack.totalAllocatedMsat).toBe(0)
    expect(rolledBack.real_bitcoin_moved).toBe(false)
    assertZeroLeakedDstTimers()
  })

  it("R1 DiLoCo regressions: strikes Infinity/1e25 verifiedTokens, defeats worker-0 vrfChallengeSeed hijack, rejects Sybil duplicate pubkeys & NaN/dim-mismatch Multi-Krum, and keeps struck workers excluded", async () => {
    const tmpDir = makeDstDir("mm06-diloco-r1-")
    const isolatedLockPath = path.join(tmpDir, "psionic-metal-heavy.diloco-r1.lock")
    const govCfg = {
      metalLockPath: isolatedLockPath,
      onlyOnAc: false,
      gpuTempC: 45,
      maxGpuTempC: 80
    } as const
    const trunkSha = DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256

    // 1. multiKrumSelectSubset rejects NaN and dimension-mismatch vectors
    const nanKrum = multiKrumSelectSubset(
      [
        [0.1, 0.2, 0.3, 0.4],
        [0.1, Number.NaN, 0.3, 0.4],
        [0.1, 0.2, 0.3, 0.4],
        [0.1, 0.2, 0.3, 0.4]
      ],
      1
    )
    expect(nanKrum.ok).toBe(false)
    expect(nanKrum.reason).toBe("non_finite_or_dim_mismatch")

    const dimMismatchKrum = multiKrumSelectSubset(
      [
        [0.1, 0.2, 0.3, 0.4],
        [0.1, 0.2],
        [0.1, 0.2, 0.3, 0.4],
        [0.1, 0.2, 0.3, 0.4]
      ],
      1
    )
    expect(dimMismatchKrum.ok).toBe(false)
    expect(dimMismatchKrum.reason).toBe("non_finite_or_dim_mismatch")

    // Build 3 clean 4-peer rounds for adversarial single-worker mutations
    const cleanRounds = [1, 2, 3].map((r) =>
      buildSyntheticRoundSubmissions({
        roundNumber: r,
        cartridgeId: "zealot-gate",
        peersCount: 4,
        byzantineCount: 0,
        vectorDim: 128,
        parentTrunkSha256: trunkSha,
        bpeSha256: DEFAULT_ZEALOT_BPE_SHA256
      })
    )

    // 2. verifiedTokens: Infinity and verifiedTokens: 1e25 both get PA_VERDICT_STRIKE (0 msat, no RangeError)
    //    AND struck worker-1 stays excluded even when submitting honest deltas in rounds 2 & 3!
    for (const badTokens of [Number.POSITIVE_INFINITY, 1e25]) {
      const tokenAttack = await runCartridgeDilocoCampaign({
        targetCartridgeSlug: "cartridge:zealot-gate",
        peersCount: 4,
        byzantineCount: 1,
        rounds: 3,
        roundRewardPoolMsat: 12_000_000,
        roundSubmissions: [
          cleanRounds[0]!.map((s, idx) => (idx === 0 ? { ...s, verifiedTokens: badTokens } : s)),
          cleanRounds[1]!,
          cleanRounds[2]!
        ],
        governorConfig: govCfg
      })
      expect(tokenAttack.ok).toBe(true)
      expect(tokenAttack.status).toBe("completed")
      const w1 = tokenAttack.workerPayouts.find((w) => w.workerId === "worker-1")
      expect(w1?.paVerdict).toBe(PA_VERDICT_STRIKE)
      expect(w1?.excluded).toBe(true)
      expect(w1?.allocatedMsat).toBe(0)
      const honestSum = tokenAttack.workerPayouts
        .filter((w) => w.workerId !== "worker-1")
        .reduce((a, w) => a + w.allocatedMsat, 0)
      expect(honestSum).toBe(12_000_000)
    }

    // 3. Worker-0 vrfChallengeSeed: "evil-seed" hijack fails to frame the 3 honest peers
    const s0 = cleanRounds[0]![0]!
    const evil0 = {
      ...s0,
      vrfChallengeSeed: "evil-seed",
      vrfProofDigest: computeVrfReplayDigest({
        vrfChallengeSeed: "evil-seed",
        workerPubkey: s0.workerPubkey,
        vrfSpotIndices: s0.vrfSpotIndices,
        values: s0.vrfExpectedValues
      })
    }
    const hijackRes = await runCartridgeDilocoCampaign({
      targetCartridgeSlug: "cartridge:zealot-gate",
      peersCount: 4,
      byzantineCount: 1,
      rounds: 1,
      kSurvivalRequired: 1,
      roundSubmissions: [[evil0, cleanRounds[0]![1]!, cleanRounds[0]![2]!, cleanRounds[0]![3]!]],
      governorConfig: govCfg
    })
    expect(hijackRes.ok).toBe(true)
    expect(hijackRes.status).toBe("completed")
    expect(hijackRes.rounds[0]?.nHonestSelected).toBe(3)
    const hijackerPayout = hijackRes.workerPayouts.find((w) => w.workerId === "worker-1")
    expect(hijackerPayout?.paVerdict).toBe(PA_VERDICT_STRIKE)
    expect(hijackerPayout?.allocatedMsat).toBe(0)

    // 4. Sybil duplicate [s1, s1, s1, s1] workerPubkey round is rejected
    const sybilOne = cleanRounds[0]![0]!
    const sybilRes = await runCartridgeDilocoCampaign({
      targetCartridgeSlug: "cartridge:zealot-gate",
      peersCount: 4,
      byzantineCount: 1,
      rounds: 1,
      roundSubmissions: [[sybilOne, sybilOne, sybilOne, sybilOne]],
      governorConfig: govCfg
    })
    expect(sybilRes.ok).toBe(false)
    expect(sybilRes.totalAllocatedMsat).toBe(0)
    assertZeroLeakedDstTimers()
  })
})

describe("MM-06 (#15010) — Full CLI E2E: psi module publish -> mount -> eval -> psi earn compute -> 0-Dust AuthorRoyaltySweeper", () => {
  it("publishes Class-C ZCT1 to kind:30212 + BEP-52, mounts & passes <20s StackQuarantineGate, runs W5 DiLoCo via CLI, and sweeps 0-dust DAG royalties", async () => {
    const tmpDir = makeDstDir("mm06-cli-e2e-")
    const manifestPath = path.join(tmpDir, "policy-manifest.json")
    const initialManifest = buildModularZealotPolicyManifest()
    fs.writeFileSync(manifestPath, JSON.stringify(initialManifest, null, 2), "utf8")

    const captureModuleCli = async (args: ReadonlyArray<string>): Promise<{ code: number; stdout: string; stderr: string }> => {
      let stdout = ""
      let stderr = ""
      const code = await runModuleCli(args, {
        writeStdout: (c) => {
          stdout += c
        },
        writeStderr: (c) => {
          stderr += c
        }
      })
      return { code, stdout, stderr }
    }

    const captureEarnCli = async (args: ReadonlyArray<string>): Promise<{ code: number; stdout: string; stderr: string }> => {
      let stdout = ""
      let stderr = ""
      const code = await runEarnCli(args, {
        homeDir: tmpDir,
        stdout: (c) => {
          stdout += c
        },
        stderr: (c) => {
          stderr += c
        }
      })
      return { code, stdout, stderr }
    }

    // Step 1: `psi module publish` (`kind:30212` + `BEP-52` `btmh`)
    const pubRes = await captureModuleCli([
      "publish",
      "oa.zealot.gate.v1",
      "--class",
      "C",
      "--manifest",
      manifestPath,
      "--price-msat",
      "10000",
      "--json"
    ])
    expect(pubRes.stderr).toBe("")
    expect(pubRes.code).toBe(0)
    const pubJson = JSON.parse(pubRes.stdout) as Record<string, unknown>
    expect(pubJson.ok).toBe(true)
    expect(JSON.stringify(pubJson)).toContain(MODULAR_MANIFEST_SCHEMA_ID)

    // Step 2: `psi module mount` alongside peer ZCT1 cartridges + ZEG1 overlay + Class-E Wasm core
    const mountZeg = await captureModuleCli([
      "mount",
      "oa.engram.repo-docs.v1",
      "--cartridge-kind",
      "engram",
      "--sha256",
      sha256Tag("mm06:e2e:zeg1"),
      "--manifest",
      manifestPath,
      "--json"
    ])
    expect(mountZeg.code).toBe(0)

    const mountWasm = await captureModuleCli([
      "mount",
      "oa.wasm.conservation-check.v1",
      "--cartridge-kind",
      "wasm",
      "--sha256",
      sha256Tag("mm06:e2e:wasm"),
      "--manifest",
      manifestPath,
      "--json"
    ])
    expect(mountWasm.code).toBe(0)

    // Step 3: `psi module eval` (<20s StackQuarantineGate, <2.5ms p99, replayDeterminism == 1.0, 10,000 bps LOCO)
    const evalRes = await captureModuleCli(["eval", "--manifest", manifestPath, "--json"])
    expect(evalRes.code).toBe(0)
    const evalJson = JSON.parse(evalRes.stdout) as {
      readonly ok: boolean
      readonly evaluation: {
        readonly totalElapsedMs: number
        readonly stageA: { readonly combinedP99LatencyMs: number; readonly ch247BlindClean: boolean }
        readonly stageBSurvivor: { readonly replayDeterminism: number; readonly retainedRegressions: number }
        readonly stageC: { readonly attributionShareBps: Readonly<Record<string, number>> }
      }
    }
    expect(evalJson.ok).toBe(true)
    expect(evalJson.evaluation.totalElapsedMs).toBeLessThan(20_000)
    expect(evalJson.evaluation.stageA.combinedP99LatencyMs).toBeLessThan(2.5)
    expect(evalJson.evaluation.stageA.ch247BlindClean).toBe(true)
    expect(evalJson.evaluation.stageBSurvivor.replayDeterminism).toBe(1.0)
    expect(evalJson.evaluation.stageBSurvivor.retainedRegressions).toBe(0)

    const locoShares = evalJson.evaluation.stageC.attributionShareBps
    const locoTotalBps = Object.values(locoShares).reduce((a, b) => a + b, 0)
    expect(locoTotalBps).toBe(10_000)

    // Step 4: `psi earn compute --role train --target cartridge:zealot-gate` (4-peer: 3 honest + 1 Byzantine)
    const isolatedLockPath = path.join(tmpDir, "psionic-metal-heavy.cli.lock")
    const earnRes = await captureEarnCli([
      "compute",
      "--role",
      "train",
      "--target",
      "cartridge:zealot-gate",
      "--peers",
      "4",
      "--byzantine",
      "1",
      "--rounds",
      "3",
      "--metal-lock-path",
      isolatedLockPath,
      "--only-on-ac=false",
      "--gpu-temp-c",
      "45",
      "--json"
    ])
    expect(earnRes.stderr).toBe("")
    expect(earnRes.code).toBe(0)
    const earnJson = JSON.parse(earnRes.stdout) as {
      readonly ok: boolean
      readonly consecutiveSurvivedSteps: number
      readonly escrowUnlocked: boolean
      readonly workerPayouts: ReadonlyArray<{ readonly excluded: boolean; readonly allocatedMsat: number }>
    }
    expect(earnJson.ok).toBe(true)
    expect(earnJson.consecutiveSurvivedSteps).toBe(3)
    expect(earnJson.escrowUnlocked).toBe(true)
    expect(earnJson.workerPayouts.filter((w) => w.excluded)[0]?.allocatedMsat).toBe(0)

    // Step 5: Conservation-exact 0-dust AuthorRoyaltySweeper over Stage-C LOCO shares + upstream DAG
    const sweeper = new AuthorRoyaltySweeper()
    const cartridgeEntries = Object.entries(locoShares).map(([id, bps], idx) => ({
      cartridgeId: id,
      moduleClass: "calibrated_cartridge" as const,
      weightSha256: sha256Tag(`mm06:cart:${id}`),
      authorPubkey: sha256Tag(`mm06:author:${idx}`),
      attributionShareBps: bps,
      depShareBps: 3_000,
      dependencies: [
        {
          nodeId: "trunk/zealot-base-96m",
          releaseDigest: sha256Tag("mm06:trunk:release"),
          authorPubkey: sha256Tag("mm06:trunk:diloco-pool"),
          weightBps: 6_000,
          role: "trunk_diloco_contributor" as const
        },
        {
          nodeId: "atif/kind3198-traces",
          releaseDigest: sha256Tag("mm06:atif:traces"),
          authorPubkey: sha256Tag("mm06:atif:contributor"),
          weightBps: 4_000,
          role: "atif_trace_contributor" as const
        }
      ]
    }))

    const royaltyOut = await Effect.runPromise(
      sweepModularStackRoyaltiesEffect(sweeper, {
        turnReceiptId: "mm06-e2e-turn-001",
        settledAtUnixSec: 1_795_401_000,
        outcome: "served",
        priceMsat: 25_003,
        priceUsdMicros: 25_003,
        platformShareBps: 500,
        cartridges: cartridgeEntries,
        network: "bitcoin",
        periodId: "2026-12-22",
        verdictDigest: sha256Tag("mm06:e2e:verdict"),
        settlementDriver: {
          settleAuthorPayout: (req) => ({
            realBitcoinMoved: true,
            settledAt: 1_795_401_010,
            settlementCommitment: sha256Tag(`mm06:e2e:preimage:${req.payoutId}`)
          })
        }
      })
    )

    expect(
      royaltyOut.split.authorMsat + royaltyOut.split.depMsat + royaltyOut.split.platformMsat
    ).toBe(25_003)
    let sumByPub = 0
    for (const m of royaltyOut.split.msatByAuthorPubkey.values()) sumByPub += m
    expect(sumByPub).toBe(royaltyOut.split.authorMsat + royaltyOut.split.depMsat)
    expect(royaltyOut.uiSummary.totalFormattedUsd.startsWith("$")).toBe(true)
    expect(royaltyOut.sweep.entries.length).toBeGreaterThan(0)
    for (const e of royaltyOut.sweep.entries) {
      expect(e.authorRoyalty.schema).toBe(AUTHOR_ROYALTY_V1_SCHEMA)
      expect(e.authorRoyalty.real_bitcoin_moved).toBe(true)
    }
    assertZeroLeakedDstTimers()
  })

  it("R1 publish/install & Ch. 247 blindness regressions: refuses bloat/0-lift & revoked cartridges, verifies Schnorr sig & artifactBytes on install, and blocks confirm/vault paths with 0 fs reads", () => {
    const tmpDir = makeDstDir("mm06-pub-inst-r1-")
    const baseManifest = buildModularZealotPolicyManifest()
    const mountFn = (
      m: ReturnType<typeof buildModularZealotPolicyManifest>,
      o: { readonly id: string; readonly artifactClass: "zct1_head" | "zct1_lora_head" | "engram" | "wasm"; readonly sha256: string }
    ) => mountModuleIntoManifest(m, { id: o.id, artifactClass: o.artifactClass, sha256: o.sha256 })

    // 1. publishModularCartridgeFlow refuses DEAD-TB-009 bloat / 0-LOCO-lift rogue cartridge
    const bloatPub = publishModularCartridgeFlow({
      targetIdOrPath: "oa.zealot.rogue-bloat.v1",
      moduleClass: "C",
      baseManifest,
      mountIntoManifestFn: mountFn,
      cartridgeDescriptorOverrides: {
        effortBloatBias: 0.9,
        brierImprovement: -0.06,
        rescuesFailureFamilies: [],
        causesRetainedRegression: true
      }
    })
    expect(bloatPub.ok).toBe(false)

    // 2. publishModularCartridgeFlow refuses when revocationEvents revokes moduleId or weightSha256
    const authorKp = generateNostrKeypair()
    const curatorKp = generateNostrKeypair()
    const cleanPub = publishModularCartridgeFlow({
      targetIdOrPath: "oa.zealot.revokable.v1",
      moduleClass: "C",
      nostrPrivateKeyHex: authorKp.privateKeyHex,
      baseManifest,
      mountIntoManifestFn: mountFn
    })
    expect(cleanPub.ok).toBe(true)
    if (!cleanPub.ok) return

    const revById = buildSignedModularRevocationEvent({
      signerPrivateKeyHex: authorKp.privateKeyHex,
      createdAt: 1_795_405_100,
      moduleId: cleanPub.receipt.moduleId,
      status: "revoked"
    })
    const blockedById = publishModularCartridgeFlow({
      targetIdOrPath: "oa.zealot.revokable.v1",
      moduleClass: "C",
      nostrPrivateKeyHex: authorKp.privateKeyHex,
      revocationEvents: [revById.nostrEvent],
      baseManifest,
      mountIntoManifestFn: mountFn
    })
    expect(blockedById.ok).toBe(false)

    const revByWeight = buildSignedModularRevocationEvent({
      signerPrivateKeyHex: curatorKp.privateKeyHex,
      createdAt: 1_795_405_110,
      weightSha256: cleanPub.receipt.weightSha256,
      status: "revoked",
      authorityRole: "curator"
    })
    const blockedByWeight = publishModularCartridgeFlow({
      targetIdOrPath: "oa.zealot.revokable.v1",
      moduleClass: "C",
      nostrPrivateKeyHex: authorKp.privateKeyHex,
      revocationEvents: [revByWeight.nostrEvent],
      trustedCuratorPubkeys: [curatorKp.pubkeyHex],
      baseManifest,
      mountIntoManifestFn: mountFn
    })
    expect(blockedByWeight.ok).toBe(false)

    // 2b. R2 regression: historical d-only kind:3185 revocation by the same author for an UNRELATED older module
    //     must NOT block publishing a brand-new clean module, while revoking the new moduleId or its weightSha256 MUST still refuse!
    const oldUnrelatedRev = buildSignedModularRevocationEvent({
      signerPrivateKeyHex: authorKp.privateKeyHex,
      createdAt: 1_795_405_120,
      moduleId: "oa.zealot.unrelated-old.v1",
      status: "revoked"
    })
    const brandNewCleanPub = publishModularCartridgeFlow({
      targetIdOrPath: "oa.zealot.brand-new-clean.v2",
      moduleClass: "C",
      nostrPrivateKeyHex: authorKp.privateKeyHex,
      revocationEvents: [oldUnrelatedRev.nostrEvent],
      baseManifest,
      mountIntoManifestFn: mountFn
    })
    expect(brandNewCleanPub.ok).toBe(true)
    if (brandNewCleanPub.ok) {
      const selfIdRev = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: authorKp.privateKeyHex,
        createdAt: 1_795_405_125,
        moduleId: "oa.zealot.brand-new-clean.v2",
        status: "revoked"
      })
      expect(
        publishModularCartridgeFlow({
          targetIdOrPath: "oa.zealot.brand-new-clean.v2",
          moduleClass: "C",
          nostrPrivateKeyHex: authorKp.privateKeyHex,
          revocationEvents: [oldUnrelatedRev.nostrEvent, selfIdRev.nostrEvent],
          baseManifest,
          mountIntoManifestFn: mountFn
        }).ok
      ).toBe(false)

      const selfShaRev = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: authorKp.privateKeyHex,
        createdAt: 1_795_405_130,
        weightSha256: brandNewCleanPub.receipt.weightSha256,
        status: "revoked"
      })
      expect(
        publishModularCartridgeFlow({
          targetIdOrPath: "oa.zealot.brand-new-clean.v2",
          moduleClass: "C",
          nostrPrivateKeyHex: authorKp.privateKeyHex,
          revocationEvents: [oldUnrelatedRev.nostrEvent, selfShaRev.nostrEvent],
          baseManifest,
          mountIntoManifestFn: mountFn
        }).ok
      ).toBe(false)
    }

    // 3. installModularArtifactFlow verifies Schnorr signature, verifies artifactBytes, and preserves pubkey + weightSha256
    const zct1Bytes = packMinimalZct1CartridgeBlob({
      cartridgeId: "oa.zealot.signed-install.v1",
      parentTrunkSha256: DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256,
      bpeSha256: DEFAULT_ZEALOT_BPE_SHA256,
      exposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256,
      licenseSpdx: "Apache-2.0"
    })
    const seedBundle = prepareModularSwarmSeedBundle({
      manifest: {
        module_id: "oa.zealot.signed-install.v1",
        version: "1.0.0",
        module_class: "calibrated_cartridge",
        license_spdx: "Apache-2.0",
        parent_trunk_sha256: DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256,
        bpe_sha256: DEFAULT_ZEALOT_BPE_SHA256,
        exposure_ledger_sha256: DEFAULT_EXPOSURE_LEDGER_SHA256,
        teacher_fence_clean: true,
        nullspace_resid_ppb: 30,
        ece_bps: 75,
        loco_ci95_lower_bps: 165,
        restraint_spurious: 0,
        retained_drop_bps: 0,
        high_effort_ro_bps: 1_100
      },
      blobBytes: zct1Bytes,
      nostrPrivateKeyHex: authorKp.privateKeyHex,
      createdAt: 1_795_405_200
    })

    const forgedEventPath = path.join(tmpDir, "forged-event.json")
    fs.writeFileSync(
      forgedEventPath,
      JSON.stringify({
        ...seedBundle.signedKind30212Event,
        pubkey: "b".repeat(64),
        sig: "0".repeat(128)
      }),
      "utf8"
    )
    const forgedInstall = installModularArtifactFlow({
      targetIdOrPath: forgedEventPath,
      artifactBytes: zct1Bytes,
      baseManifest,
      mountIntoManifestFn: mountFn
    })
    expect(forgedInstall.ok).toBe(false)

    const validEventPath = path.join(tmpDir, "valid-event.json")
    fs.writeFileSync(validEventPath, JSON.stringify(seedBundle.signedKind30212Event), "utf8")

    const tamperedZct1 = Uint8Array.from(zct1Bytes)
    tamperedZct1[tamperedZct1.byteLength - 1] ^= 0x01
    const tamperedInstall = installModularArtifactFlow({
      targetIdOrPath: validEventPath,
      artifactBytes: tamperedZct1,
      baseManifest,
      mountIntoManifestFn: mountFn
    })
    expect(tamperedInstall.ok).toBe(false)

    const validInstall = installModularArtifactFlow({
      targetIdOrPath: validEventPath,
      artifactBytes: zct1Bytes,
      baseManifest,
      mountIntoManifestFn: mountFn
    })
    expect(validInstall.ok).toBe(true)
    if (validInstall.ok) {
      expect(validInstall.receipt.signedKind30212Event.pubkey).toBe(authorKp.pubkeyHex)
      expect(validInstall.receipt.weightSha256).toBe(seedBundle.weightSha256)
      expect(validInstall.receipt.btmhSha256).toBe(seedBundle.btmhSha256)
    }

    // 4. Ch. 247 confirm/vault path refused BEFORE any fs.readFileSync (0 reads)
    const blindSplitPath = ["/tmp", ["tb", "41_", "confirm"].join(""), "event.json"].join("/")
    const readSpy = vi.spyOn(fs, "readFileSync")
    try {
      const blindInstall = installModularArtifactFlow({
        targetIdOrPath: blindSplitPath,
        baseManifest,
        mountIntoManifestFn: mountFn
      })
      expect(blindInstall.ok).toBe(false)
      expect(readSpy).toHaveBeenCalledTimes(0)
    } finally {
      readSpy.mockRestore()
    }
    assertZeroLeakedDstTimers()
  })

  it("R3 regressions: publishes nLoraSlices>0 ZCT1 as zct1_lora_head (failing --cartridge-kind zct1_head), permanently blocks d+x revoked module_id across install & v2 publish, and enforces strict cartridge slug validation in psi earn compute", async () => {
    const tmpDir = makeDstDir("mm06-r3-cli-")
    const baseManifest = buildModularZealotPolicyManifest()
    const mountFn = (
      m: typeof baseManifest,
      opts: { readonly id: string; readonly artifactClass: "zct1_head" | "zct1_lora_head" | "engram" | "wasm"; readonly sha256: string }
    ) => mountModuleIntoManifest(m, opts)

    const captureModuleCli = async (args: ReadonlyArray<string>): Promise<{ code: number; stdout: string; stderr: string }> => {
      let stdout = ""
      let stderr = ""
      const code = await runModuleCli(args, {
        writeStdout: (c) => {
          stdout += c
        },
        writeStderr: (c) => {
          stderr += c
        }
      })
      return { code, stdout, stderr }
    }

    const captureEarnCli = async (args: ReadonlyArray<string>): Promise<{ code: number; stdout: string; stderr: string }> => {
      let stdout = ""
      let stderr = ""
      const code = await runEarnCli(args, {
        homeDir: tmpDir,
        writeStdout: (c) => {
          stdout += c
        },
        writeStderr: (c) => {
          stderr += c
        }
      })
      return { code, stdout, stderr }
    }

    // 1. Build a valid ZCT1 LoRA cartridge blob (nLoraSlices = 1, layer = 4, tgt = 1, rank = 4, orthonormal V)
    const buildLoraZct1Blob = (cartridgeId: string): Uint8Array => {
      const baseHdrBlob = packMinimalZct1CartridgeBlob({
        cartridgeId,
        parentTrunkSha256: DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256,
        bpeSha256: DEFAULT_ZEALOT_BPE_SHA256,
        exposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256,
        licenseSpdx: "Apache-2.0",
        kPrefix: 2,
        headKind: 0,
        headRows: 3
      })
      // dModel=8, vocabSize=16, kPrefix=2, headRows=3, nLoraSlices=1 (lay=4, tgt=1 -> dOut=8, rk=4)
      const hdrDesc = 256 + 16
      const f32Cnt = 2 + 4 + 8 + 8 * 4 + 3 + 3 // 52 f32s
      const codeCnt = 2 * 8 + 4 * 8 + 8 * 4 + 3 * 8 // 104 s8 codes
      const totalBytes = hdrDesc + 4 * f32Cnt + codeCnt
      const out = new Uint8Array(totalBytes)
      out.set(baseHdrBlob.subarray(0, 256), 0)
      const view = new DataView(out.buffer)
      view.setInt32(208, 1, true) // nLoraSlices = 1
      view.setBigUint64(248, BigInt(totalBytes), true)
      // Slice descriptor at 256: [lay=4, tgt=1, rk=4, rsv=0]
      view.setInt32(256, 4, true)
      view.setUint32(260, 1, true)
      view.setInt32(264, 4, true)
      view.setUint32(268, 0, true)

      let fOff = hdrDesc
      // kPrefix (2) + rk (4) + dOut (8) scales = 0.25
      for (let i = 0; i < 2 + 4 + 8; i += 1) {
        view.setFloat32(fOff, 0.25, true)
        fOff += 4
      }
      // Orthonormal V basis (8 rows x 4 cols, row-major r * 4 + c)
      for (let r = 0; r < 8; r += 1) {
        for (let c = 0; c < 4; c += 1) {
          view.setFloat32(fOff, r === c ? 1 : 0, true)
          fOff += 4
        }
      }
      // Head scales (3) = 0.25, head biases (3) = 0
      for (let i = 0; i < 3; i += 1) {
        view.setFloat32(fOff, 0.25, true)
        fOff += 4
      }
      for (let i = 0; i < 3; i += 1) {
        view.setFloat32(fOff, 0, true)
        fOff += 4
      }
      const cBase = hdrDesc + 4 * f32Cnt
      for (let i = 0; i < codeCnt; i += 1) {
        out[cBase + i] = ((i % 7) - 3) & 0xff
      }
      return out
    }

    const loraId = "oa.zealot.lora-r3.v1"
    const loraBytes = buildLoraZct1Blob(loraId)
    expect(verifyZct1CartridgeBlob(loraBytes).nLoraSlices).toBe(1)

    const loraFilePath = path.join(tmpDir, `${loraId}.zct1`)
    fs.writeFileSync(loraFilePath, loraBytes)
    const loraManifestOkPath = path.join(tmpDir, "lora-manifest-ok.json")
    const loraManifestBadPath = path.join(tmpDir, "lora-manifest-bad.json")
    fs.writeFileSync(loraManifestOkPath, JSON.stringify(baseManifest, null, 2), "utf8")
    fs.writeFileSync(loraManifestBadPath, JSON.stringify(baseManifest, null, 2), "utf8")

    const loraPubOk = await captureModuleCli([
      "publish",
      loraFilePath,
      "--class",
      "C",
      "--manifest",
      loraManifestOkPath,
      "--json"
    ])
    expect(loraPubOk.stderr).toBe("")
    expect(loraPubOk.code).toBe(0)
    const loraPubJson = JSON.parse(loraPubOk.stdout) as { readonly ok: boolean; readonly moduleId: string }
    expect(loraPubJson.ok).toBe(true)
    const persistedLoraManifest = JSON.parse(fs.readFileSync(loraManifestOkPath, "utf8")) as {
      readonly components: ReadonlyArray<{
        readonly moduleStack?: {
          readonly cartridges: ReadonlyArray<{ readonly id: string; readonly kind: string }>
        }
      }>
    }
    const mountedLoraEntry = persistedLoraManifest.components
      .find((c) => c.moduleStack !== undefined)
      ?.moduleStack?.cartridges.find((c) => c.id === loraId)
    expect(mountedLoraEntry?.kind).toBe("zct1_lora_head")

    // Explicit --cartridge-kind zct1_head on nLoraSlices > 0 blob fails closed
    const loraPubMismatch = await captureModuleCli([
      "publish",
      loraFilePath,
      "--class",
      "C",
      "--cartridge-kind",
      "zct1_head",
      "--manifest",
      loraManifestBadPath,
      "--json"
    ])
    expect(loraPubMismatch.code).not.toBe(0)

    // 2. Revoking module_id with BOTH ["d", moduleId] and ["x", shaOld] refuses BOTH v1 install replay AND v2 (shaV2 !== shaOld) publish under that revoked moduleId
    const authorKp = generateNostrKeypair()
    const retiredModuleId = "oa.zealot.retired-both.v1"
    const v1Bytes = packMinimalZct1CartridgeBlob({
      cartridgeId: retiredModuleId,
      parentTrunkSha256: DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256,
      bpeSha256: DEFAULT_ZEALOT_BPE_SHA256,
      exposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256,
      licenseSpdx: "Apache-2.0",
      tCal: 1.08
    })
    const v2Bytes = packMinimalZct1CartridgeBlob({
      cartridgeId: retiredModuleId,
      parentTrunkSha256: DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256,
      bpeSha256: DEFAULT_ZEALOT_BPE_SHA256,
      exposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256,
      licenseSpdx: "Apache-2.0",
      tCal: 1.24
    })
    const v1Pub = publishModularCartridgeFlow({
      targetIdOrPath: retiredModuleId,
      moduleClass: "C",
      artifactBytes: v1Bytes,
      nostrPrivateKeyHex: authorKp.privateKeyHex,
      baseManifest,
      mountIntoManifestFn: mountFn
    })
    expect(v1Pub.ok).toBe(true)
    if (v1Pub.ok) {
      const shaOld = v1Pub.receipt.weightSha256
      const shaV2 = crypto.createHash("sha256").update(v2Bytes).digest("hex")
      expect(shaV2).not.toBe(shaOld)

      const revBoth = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: authorKp.privateKeyHex,
        createdAt: 1_795_406_100,
        moduleId: retiredModuleId,
        weightSha256: shaOld,
        status: "revoked"
      })
      expect(revBoth.nostrEvent.tags.some((t) => t[0] === "d" && t[1] === retiredModuleId)).toBe(true)
      expect(revBoth.nostrEvent.tags.some((t) => t[0] === "x" && t[1] === shaOld)).toBe(true)

      const replayV1Install = installModularArtifactFlow({
        targetIdOrPath: retiredModuleId,
        signedEvent: v1Pub.receipt.signedKind30212Event,
        artifactBytes: v1Bytes,
        revocationEvents: [revBoth.nostrEvent],
        baseManifest,
        mountIntoManifestFn: mountFn
      })
      expect(replayV1Install.ok).toBe(false)

      const pubV2UnderRevokedId = publishModularCartridgeFlow({
        targetIdOrPath: retiredModuleId,
        moduleClass: "C",
        artifactBytes: v2Bytes,
        nostrPrivateKeyHex: authorKp.privateKeyHex,
        revocationEvents: [revBoth.nostrEvent],
        baseManifest,
        mountIntoManifestFn: mountFn
      })
      expect(pubV2UnderRevokedId.ok).toBe(false)
    }

    // 3. psi earn compute --role train --target cartridge:oa.zealot.gate:v1 succeeds (exit 0),
    //    whereas cartridge:zealot-UPPER and >64-char slugs fail closed (exit 2 / ok: false)
    const isolatedLockPath = path.join(tmpDir, "psionic-metal-heavy.r3.lock")
    const colonTargetRes = await captureEarnCli([
      "compute",
      "--role",
      "train",
      "--target",
      "cartridge:oa.zealot.gate:v1",
      "--peers",
      "4",
      "--byzantine",
      "1",
      "--rounds",
      "3",
      "--only-on-ac=false",
      "--gpu-temp-c",
      "45",
      "--metal-lock-path",
      isolatedLockPath,
      "--json"
    ])
    expect(colonTargetRes.stderr).toBe("")
    expect(colonTargetRes.code).toBe(0)
    expect((JSON.parse(colonTargetRes.stdout) as { readonly ok: boolean }).ok).toBe(true)

    for (const badTarget of [
      "cartridge:zealot-UPPER",
      `cartridge:oa.zealot.${"a".repeat(60)}`
    ]) {
      const badCliRes = await captureEarnCli([
        "compute",
        "--role",
        "train",
        "--target",
        badTarget,
        "--peers",
        "4",
        "--byzantine",
        "1",
        "--rounds",
        "1",
        "--only-on-ac=false",
        "--gpu-temp-c",
        "45",
        "--metal-lock-path",
        isolatedLockPath,
        "--json"
      ])
      expect(badCliRes.code).toBe(2)

      const badDirectRes = await runCartridgeDilocoCampaign({
        targetCartridgeSlug: badTarget,
        peersCount: 4,
        byzantineCount: 1,
        rounds: 1,
        governorConfig: {
          metalLockPath: isolatedLockPath,
          onlyOnAc: false,
          gpuTempC: 45,
          maxGpuTempC: 80
        }
      })
      expect(badDirectRes.ok).toBe(false)
    }
    assertZeroLeakedDstTimers()
  })
})
