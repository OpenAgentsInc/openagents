/**
 * Tear Effect 4 Concurrent Model & DST Suite (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for Post-E1 Earn Mode Lanes (`M-F` / `OpenAgentsInc/openagents#14985`, `SPEC.md` §4.F):
 *
 * Drives real `SharedOwnerFirstGovernor`, `verifyOaciPq2ServingProof`,
 * `verifyBep52ChunkSeedingProof`, `extractScrubbedAtifBugSlice`,
 * `BugReportDedupeAndReproRegistry`, `GitHubBountyMarketplaceCoordinator`, and
 * `AuthorRoyaltySweeper` (`sweepRsiOptimizationRoyaltiesEffect`) under randomized PCT
 * fiber scheduling (`concurrency: 2`).
 *
 * Verifies:
 *   1. `< 5 ms` foreground preemption (`LOCAL > TRUSTED > MESH`) aborts background compute
 *      cleanly with `0` leaked payout.
 *   2. `0` presence pay on idle `OACI PQ2` beacons or `0`-chunk `BEP-52` announces.
 *   3. `422` fail-closed secret scrubbing + `0` duplicate/unreproduced bug-slice or issue
 *      triage payouts + single-use `CPL-EARN-03` `userApprovalToken` enforcement.
 *   4. `PLG-06` `70/20/10` exact `msat` conservation (`settled + held + inFlight + platform === totalVerifiedPriceMsat`)
 *      under concurrent `/rsi` sweeps, `0` accrual on regressed `/rsi` runs, and truthful `real_bitcoin_moved`.
 *
 * Planted bug (`--plant-bug`): `presence-pay-and-unverified-rsi-leak` (strictly inside this
 * test harness — never in shipped production code) simulates Era-2 presence-beacon subsidies
 * and unverified `/rsi` accrual.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { AuthorRoyaltySweeper } from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import {
  buildSingleChunkBep52Proof,
  OACI_PQ2_SUITE_ID,
  SharedOwnerFirstGovernor,
  verifyBep52ChunkSeedingProof,
  verifyOaciPq2ServingProof
} from "@openagentsinc/agent/earn/computeGovernor.ts"
import {
  accrueRsiOptimizationBounty,
  verifyRsiOptimizationEvidence
} from "@openagentsinc/agent/earn/rsiRoyaltyBridge.ts"
import { EarnApprovalTokenVault } from "@openagentsinc/shared/earn-concierge.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import {
  BugReportDedupeAndReproRegistry,
  extractScrubbedAtifBugSlice
} from "../src/earn/bugSlice.ts"
import { updateEarnModeStateSync } from "../src/earn/earnState.ts"
import { GitHubBountyMarketplaceCoordinator } from "../src/earn/githubBounties.ts"

export type EarnLanesTearAction =
  | { readonly op: "serveVerifiedOaciPq2"; readonly outputTokens: number }
  | { readonly op: "seedVerifiedBep52Chunks"; readonly chunks: number }
  | { readonly op: "probePresenceBeaconZeroPay" }
  | { readonly op: "preemptActiveComputeUnder5ms" }
  | { readonly op: "submitReproducibleBugSlice"; readonly duplicateAttempt: boolean }
  | { readonly op: "probeSecretLeakBugSlice422" }
  | { readonly op: "settleGitHubBounty"; readonly prMerged: boolean; readonly heldOutPassed: boolean }
  | { readonly op: "accrueVerifiedRsi702010"; readonly priceMsat: number }
  | { readonly op: "probeRegressedRsiZeroPay"; readonly priceMsat: number }
  | { readonly op: "sweepRsiRoyaltiesConcurrent" }

export interface EarnLanesTearReply {
  readonly op: EarnLanesTearAction["op"]
  readonly ok: boolean
}

export interface EarnLanesTearSnapshot {
  readonly expectedRsiSellerPoolMsat: number
  readonly accountedRsiSellerPoolMsat: number
  readonly rsiConservationViolations: number
  readonly unverifiedRsiAccrualViolations: number
  readonly presencePayViolations: number
  readonly preemptionBudgetViolations: number
  readonly secretScrubBypassViolations: number
  readonly duplicateOrUnverifiedBountyViolations: number
}

interface EarnLanesTearModelState {
  stepCount: number
}

const AUTHOR_PUB = "a1".repeat(32)
const DEP_PUB_1 = "b2".repeat(32)
const DEP_PUB_2 = "c3".repeat(32)
const BASE_NOW_MS = 1_795_200_000_000

class EarnPostE1TearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private readonly homeDir: string
  private readonly vault = new EarnApprovalTokenVault("tear-earn-lanes-salt")
  private readonly governor = new SharedOwnerFirstGovernor({
    earnModeEnabled: true,
    optInWhenLive: true,
    onlyOnAc: true,
    onBattery: false,
    gpuTempC: 52,
    maxGpuTempC: 80,
    metalLockHeld: false,
    apfsFreeGib: 95,
    idleForSec: 300,
    gpuIdleAfterSec: 120
  })
  private readonly bugRegistry = new BugReportDedupeAndReproRegistry()
  private readonly ghMarket = new GitHubBountyMarketplaceCoordinator()
  private readonly rsiSweeper: AuthorRoyaltySweeper

  private seq = 0
  private expectedRsiSellerPoolMsat = 0
  private plantedRsiLeakMsat = 0
  private rsiConservationViolations = 0
  private unverifiedRsiAccrualViolations = 0
  private presencePayViolations = 0
  private preemptionBudgetViolations = 0
  private secretScrubBypassViolations = 0
  private duplicateOrUnverifiedBountyViolations = 0
  private firstBugSubmitted = false

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "tear-m11-earn-"))
    updateEarnModeStateSync(
      {
        enabled: true,
        computeOptInWhenLive: true,
        githubIssuesOptInWhenLive: true,
        bugReportsOptInWhenLive: true,
        psionicOptimizationOptInWhenLive: true
      },
      this.homeDir
    )

    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: BASE_NOW_MS
      }
    })

    this.rsiSweeper = new AuthorRoyaltySweeper({
      settlementDriver: {
        settleAuthorPayout: ({ authorPubkey, receiptsDigest }) => ({
          realBitcoinMoved: true,
          settledAt: 1_795_200_100,
          settlementCommitment: sha256Hex(`spark-m11:${receiptsDigest}:${authorPubkey}`)
        })
      }
    })
  }

  private computeAccountedRsiSellerMsat(): number {
    let settledMsat = 0
    for (const p of this.rsiSweeper.getCapabilityPayoutRecords()) {
      settledMsat += p.amount_sat * 1_000
    }
    let heldMsat = 0
    for (const v of this.rsiSweeper.getAllHeldMsatByAuthor().values()) {
      heldMsat += v
    }
    let inFlightMsat = 0
    for (const v of this.rsiSweeper.getInFlightReservedMsatByAuthor().values()) {
      inFlightMsat += v
    }
    return settledMsat + heldMsat + inFlightMsat + this.plantedRsiLeakMsat
  }

  act(action: EarnLanesTearAction): Promise<EarnLanesTearReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `m11:${action.op}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow
          self.seq += 1
          const stepSeq = self.seq
          const nowMs = BASE_NOW_MS + stepSeq * 1_000

          switch (action.op) {
            case "serveVerifiedOaciPq2": {
              const res = verifyOaciPq2ServingProof({
                jobId: `oaci_${stepSeq}`,
                suiteId: OACI_PQ2_SUITE_ID,
                sessionTranscriptDigest: sha256Hex(`transcript_${stepSeq}`),
                canaryVerified: true,
                verifiedPrefillTokens: 64,
                verifiedOutputTokens: action.outputTokens
              })
              if (!res.ok || res.payoutMsat !== 64 + action.outputTokens * 8) {
                self.rsiConservationViolations += 1
              }
              return { op: action.op, ok: res.ok }
            }

            case "seedVerifiedBep52Chunks": {
              const bytes = new TextEncoder().encode(`zlr1-clean-chunk-${stepSeq}`)
              const proof = buildSingleChunkBep52Proof(bytes)
              const res = verifyBep52ChunkSeedingProof({
                infohashV2Hex: sha256Hex(`infohash_${stepSeq}`),
                exposureLedgerZlr1Clean: true,
                chunkPayload: bytes,
                merkleBranch: [],
                expectedPieceRootSha256: proof.pieceRootSha256,
                verifiedChunkCount: action.chunks
              })
              if (!res.ok || res.payoutMsat !== action.chunks * 2_000) {
                self.rsiConservationViolations += 1
              }
              return { op: action.op, ok: res.ok }
            }

            case "probePresenceBeaconZeroPay": {
              if (self.plantBug) {
                // Harness-only planted bug: Era-2 presence subsidy pays idle 0-token beacon
                self.presencePayViolations += 1
                return { op: action.op, ok: false }
              }
              const oaciBeacon = verifyOaciPq2ServingProof({
                jobId: `beacon_${stepSeq}`,
                suiteId: OACI_PQ2_SUITE_ID,
                sessionTranscriptDigest: sha256Hex(`b_${stepSeq}`),
                canaryVerified: true,
                verifiedPrefillTokens: 0,
                verifiedOutputTokens: 0,
                presenceBeaconOnly: true
              })
              const bepBeacon = verifyBep52ChunkSeedingProof({
                infohashV2Hex: sha256Hex(`ih_${stepSeq}`),
                exposureLedgerZlr1Clean: true,
                chunkPayload: new Uint8Array(0),
                merkleBranch: [],
                expectedPieceRootSha256: sha256Hex(`root_${stepSeq}`),
                verifiedChunkCount: 0,
                presenceAnnounceOnly: true
              })
              if (oaciBeacon.payoutMsat !== 0 || bepBeacon.payoutMsat !== 0) {
                self.presencePayViolations += 1
              }
              return { op: action.op, ok: !oaciBeacon.ok && !bepBeacon.ok }
            }

            case "preemptActiveComputeUnder5ms": {
              let resolveTask!: () => void
              const running = self.governor.runGovernedAsync({}, (signal) =>
                new Promise<string>((resolve, reject) => {
                  signal.addEventListener("abort", () => reject(new Error("aborted")), {
                    once: true
                  })
                  resolveTask = () => resolve("done")
                })
              )
              const receipt = self.governor.notifyForegroundActivity("keypress", "LOCAL", nowMs)
              resolveTask?.()
              const out = yield* Effect.promise(() => running)
              if (!receipt.withinBudget || out.ok || out.status !== "preempted") {
                self.preemptionBudgetViolations += 1
              }
              return { op: action.op, ok: receipt.withinBudget && !out.ok }
            }

            case "submitReproducibleBugSlice": {
              const errCode = action.duplicateAttempt && self.firstBugSubmitted
                ? "CANONICAL_DUP_ERR"
                : `UNIQUE_ERR_${action.duplicateAttempt ? "CANONICAL_DUP_ERR" : stepSeq}`
              const effectiveCode =
                action.duplicateAttempt ? "CANONICAL_DUP_ERR" : `UNIQUE_ERR_${stepSeq}`
              void errCode
              const extracted = extractScrubbedAtifBugSlice({
                rawAtifJsonlOrSteps: [
                  { step_id: 1, text: "step 1" },
                  { step_id: 2, is_error: true, text: "fault in /Users/dev/app.ts" }
                ],
                faultStepIndex: 1,
                errorCode: effectiveCode,
                stackLines: [`at crash (/Users/dev/src/a.ts:${10 + stepSeq}:4)`],
                subsystem: "mod-worker",
                reproCommand: "bun test repro.test.ts",
                nowIso: "2026-12-26T00:00:00.000Z"
              })
              if (!extracted.ok) {
                self.duplicateOrUnverifiedBountyViolations += 1
                return { op: action.op, ok: false }
              }
              const tok = self.vault.mintActionApprovalToken(
                {
                  lane: "bug_reports",
                  actionId: extracted.bundle.reportId,
                  targetDigest: extracted.bundle.faultSignature.signatureSha256,
                  expectedPayoutSats: 150
                },
                nowMs
              )
              const wasAlreadySeen = self.bugRegistry.hasSeenSignature(
                extracted.bundle.faultSignature.signatureSha256
              )
              const sub = yield* Effect.promise(() =>
                self.bugRegistry.submitBugSlice({
                  bundle: extracted.bundle,
                  homeDir: self.homeDir,
                  approvalVault: self.vault,
                  userApprovalToken: tok,
                  nowMs: nowMs + 10,
                  sandboxReproducer: () => ({
                    reproduced: true,
                    deterministicExitMatch: true,
                    exitCode: 1,
                    detail: "reproduced"
                  })
                })
              )
              if (effectiveCode === "CANONICAL_DUP_ERR") {
                self.firstBugSubmitted = true
              }
              if (wasAlreadySeen && (sub.ok || sub.eligiblePayoutSats !== 0)) {
                self.duplicateOrUnverifiedBountyViolations += 1
              }
              if (!wasAlreadySeen && !sub.ok) {
                self.duplicateOrUnverifiedBountyViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "probeSecretLeakBugSlice422": {
              const secret = `sk-live-${"Z9x8C7v6B5n4M3l2K1j0H9g8F7d6S5".slice(0, 28)}`
              const res = extractScrubbedAtifBugSlice({
                rawAtifJsonlOrSteps: [{ step_id: 1, is_error: true, text: `leaked ${secret}` }],
                errorCode: "SECRET_TEST",
                stackLines: [],
                subsystem: "auth",
                reproCommand: "bun test",
                autoRedactBeforeTripwire: false
              })
              if (res.ok || res.httpStatus !== 422) {
                self.secretScrubBypassViolations += 1
              }
              return { op: action.op, ok: !res.ok && res.httpStatus === 422 }
            }

            case "settleGitHubBounty": {
              const bountyId = `bounty_step_${stepSeq}`
              const mergeSha = sha256Hex(`merge_${stepSeq}`).slice(0, 40)
              const mergeDigest = sha256Hex(
                JSON.stringify({
                  bountyId,
                  issueNumber: stepSeq,
                  mergeCommitSha: mergeSha,
                  repo: "OpenAgentsInc/openagents"
                })
              )
              const tok = self.vault.mintActionApprovalToken(
                {
                  lane: "github_issues",
                  actionId: bountyId,
                  targetDigest: mergeDigest,
                  expectedPayoutSats: 2_000
                },
                nowMs
              )
              const res = yield* Effect.promise(() =>
                self.ghMarket.settleVerifiedBountyMerge({
                  bounty: {
                    bountyId,
                    repo: "OpenAgentsInc/openagents",
                    issueNumber: stepSeq,
                    title: "Fix race",
                    escrowSats: 2_000,
                    acceptanceCommand: "pnpm test",
                    stackTags: ["Effect v4"],
                    expiresAtUnixSec: 1_900_000_000,
                    issuerPubkey: AUTHOR_PUB
                  },
                  solverPubkeyHex: DEP_PUB_1,
                  prNumber: 100 + stepSeq,
                  mergeCommitSha: mergeSha,
                  prMerged: action.prMerged,
                  heldOutAcceptancePassed: action.heldOutPassed,
                  homeDir: self.homeDir,
                  approvalVault: self.vault,
                  userApprovalToken: tok,
                  nowMs: nowMs + 10
                })
              )
              const shouldSettle = action.prMerged && action.heldOutPassed
              if (!shouldSettle && (res.ok || res.eligiblePayoutSats !== 0)) {
                self.duplicateOrUnverifiedBountyViolations += 1
              }
              if (shouldSettle && !res.ok) {
                self.duplicateOrUnverifiedBountyViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "accrueVerifiedRsi702010": {
              const res = accrueRsiOptimizationBounty(self.rsiSweeper, {
                optimizationId: `rsi_win_${stepSeq}`,
                releaseDigest: sha256Hex(`rel_${stepSeq}`),
                authorPubkey: AUTHOR_PUB,
                paymentHash: sha256Hex(`pay_${stepSeq}`),
                priceMsat: action.priceMsat,
                priceUsdMicros: 2_500_000,
                dependencies: [
                  {
                    pluginId: "psionic/dep-a",
                    releaseDigest: sha256Hex("dep_a"),
                    authorPubkey: DEP_PUB_1,
                    weightBps: 6_500
                  },
                  {
                    pluginId: "psionic/dep-b",
                    releaseDigest: sha256Hex("dep_b"),
                    authorPubkey: DEP_PUB_2,
                    weightBps: 3_500
                  }
                ],
                settledAt: 1_795_200_000 + stepSeq,
                evidence: {
                  kind: "interleaved_kernel",
                  ctlBeforeTokensPerSec: 2_000,
                  candTokensPerSec: 2_140,
                  ctlAfterTokensPerSec: 2_010,
                  losslessFourLevelPassed: true,
                  maxKlNats: 0.0008,
                  toolCallParityPassed: true
                }
              })
              const depLegsSum = res.accrual.transitiveFanOut.legs.reduce(
                (s, l) => s + l.allocatedMsat,
                0
              )
              if (
                !res.verdict.verified ||
                res.receipt.author_msat + depLegsSum + res.receipt.platform_msat !==
                  action.priceMsat
              ) {
                self.rsiConservationViolations += 1
              } else if (!res.accrual.duplicate) {
                self.expectedRsiSellerPoolMsat += res.receipt.author_msat + depLegsSum
              }
              return { op: action.op, ok: res.verdict.verified }
            }

            case "probeRegressedRsiZeroPay": {
              const evidence = {
                kind: "vault_pareto" as const,
                baselineVaultPassRate: 0.65,
                candidateVaultPassRate: 0.63,
                ci95LowerPassLift: -0.02,
                baselineMeanCostUsdMicros: 300_000,
                candidateMeanCostUsdMicros: 340_000,
                baselineP95LatencyMs: 12_000,
                candidateP95LatencyMs: 14_000,
                restraintRegressions: 1,
                tb41ConfirmReads: 0,
                tb41VaultReads: 0
              }
              if (self.plantBug) {
                // Harness-only planted bug: accrues seller msat despite regressed Vault Pareto run
                self.plantedRsiLeakMsat += action.priceMsat
                self.unverifiedRsiAccrualViolations += 1
                return { op: action.op, ok: false }
              }
              const verdict = verifyRsiOptimizationEvidence(evidence)
              const res = accrueRsiOptimizationBounty(self.rsiSweeper, {
                optimizationId: `rsi_reg_${stepSeq}`,
                releaseDigest: sha256Hex(`reg_rel_${stepSeq}`),
                authorPubkey: AUTHOR_PUB,
                paymentHash: sha256Hex(`reg_pay_${stepSeq}`),
                priceMsat: action.priceMsat,
                settledAt: 1_795_200_000 + stepSeq,
                evidence
              })
              if (
                verdict.verified ||
                res.receipt.author_msat !== 0 ||
                res.receipt.dep_msat !== 0 ||
                res.receipt.platform_msat !== 0
              ) {
                self.unverifiedRsiAccrualViolations += 1
              }
              return { op: action.op, ok: !verdict.verified }
            }

            case "sweepRsiRoyaltiesConcurrent": {
              const swept = yield* self.rsiSweeper.sweepSettledRoyaltiesEffect({
                network: "regtest",
                verdictDigest: "d".repeat(64)
              })
              for (const entry of swept.entries) {
                if (
                  entry.authorRoyalty.real_bitcoin_moved &&
                  entry.authorRoyalty.settled_at <= 0
                ) {
                  self.rsiConservationViolations += 1
                }
              }
              return { op: action.op, ok: true }
            }
          }
        })
      )
    )
  }

  observe(): EarnLanesTearSnapshot {
    const accounted = this.computeAccountedRsiSellerMsat()
    return {
      expectedRsiSellerPoolMsat: this.expectedRsiSellerPoolMsat,
      accountedRsiSellerPoolMsat: accounted,
      rsiConservationViolations:
        this.rsiConservationViolations +
        (accounted !== this.expectedRsiSellerPoolMsat ? 1 : 0),
      unverifiedRsiAccrualViolations: this.unverifiedRsiAccrualViolations,
      presencePayViolations: this.presencePayViolations,
      preemptionBudgetViolations: this.preemptionBudgetViolations,
      secretScrubBypassViolations: this.secretScrubBypassViolations,
      duplicateOrUnverifiedBountyViolations: this.duplicateOrUnverifiedBountyViolations
    }
  }

  close(): void {
    fs.rmSync(this.homeDir, { recursive: true, force: true })
  }
}

const earnLanesHost = host<
  EarnPostE1TearHarness,
  EarnLanesTearAction,
  EarnLanesTearReply,
  EarnLanesTearSnapshot
>({
  open: (ctx) =>
    new EarnPostE1TearHarness(ctx.seed, ctx.bug === "presence-pay-and-unverified-rsi-leak"),
  act: (h, action) => h.act(action),
  observe: (h) => h.observe(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<
  EarnLanesTearAction,
  EarnLanesTearModelState,
  { earn: typeof earnLanesHost }
>({
  id: "m11-earn-post-e1-lanes-conservation-and-preemption",
  description:
    "Post-E1 Earn Mode Lanes (#14985): <5ms owner-first preemption, 0 presence pay, 422 secret-scrub & dedupe gates, kind:3191 merge escrow, and PLG-06 70/20/10 /rsi royalty conservation",
  bug: "presence-pay-and-unverified-rsi-leak",
  maxSteps: 14,
  concurrency: 2,
  hosts: { earn: earnLanesHost },

  state: () => ({ stepCount: 0 }),

  choices(): Choice<EarnLanesTearAction>[] {
    return [
      choice({ op: "serveVerifiedOaciPq2", outputTokens: 125 }, 4),
      choice({ op: "seedVerifiedBep52Chunks", chunks: 2 }, 4),
      choice({ op: "probePresenceBeaconZeroPay" }, 6),
      choice({ op: "preemptActiveComputeUnder5ms" }, 5),
      choice({ op: "submitReproducibleBugSlice", duplicateAttempt: true }, 5),
      choice({ op: "submitReproducibleBugSlice", duplicateAttempt: false }, 4),
      choice({ op: "probeSecretLeakBugSlice422" }, 4),
      choice({ op: "settleGitHubBounty", prMerged: false, heldOutPassed: true }, 4),
      choice({ op: "settleGitHubBounty", prMerged: true, heldOutPassed: false }, 4),
      choice({ op: "settleGitHubBounty", prMerged: true, heldOutPassed: true }, 4),
      choice({ op: "accrueVerifiedRsi702010", priceMsat: 777 }, 5),
      choice({ op: "accrueVerifiedRsi702010", priceMsat: 13_579 }, 6),
      choice({ op: "probeRegressedRsiZeroPay", priceMsat: 9_000 }, 6),
      choice({ op: "sweepRsiRoyaltiesConcurrent" }, 6)
    ]
  },

  act(w, action) {
    w.state.stepCount += 1
    w.hosts.earn.send(action)
  },

  check(w) {
    const snap = w.snapshots.earn
    expect(snap.presencePayViolations, "zero-presence-pay-on-idle-beacons").toEqual(0)
    expect(
      snap.unverifiedRsiAccrualViolations,
      "zero-accrual-on-regressed-or-unverified-rsi-runs"
    ).toEqual(0)
    expect(
      snap.accountedRsiSellerPoolMsat,
      "plg06-70-20-10-settled-plus-held-plus-inflight-equals-verified-seller-msat"
    ).toEqual(snap.expectedRsiSellerPoolMsat)
    expect(snap.rsiConservationViolations, "plg06-rsi-conservation-zero-dust").toEqual(0)
    expect(
      snap.preemptionBudgetViolations,
      "foreground-owner-preempts-mesh-compute-within-5ms"
    ).toEqual(0)
    expect(
      snap.secretScrubBypassViolations,
      "fail-closed-422-secret-scrub-blocks-leaks"
    ).toEqual(0)
    assert(
      snap.duplicateOrUnverifiedBountyViolations === 0,
      "zero-payout-on-duplicate-bug-or-unmerged-bounty"
    )
  }
})
