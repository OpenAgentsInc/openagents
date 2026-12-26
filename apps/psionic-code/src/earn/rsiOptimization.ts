/**
 * Phase E4 — Lane 5: Psionic `/rsi` Optimization & `PLG-06` `70/20/10` Royalties
 * (`psionicOptimization.optInWhenLive`, `#14985`, `SPEC.md` §4.F.4).
 *
 * Wires verified `/rsi` blind `Vault` Pareto and interleaved `ctl -> cand -> ctl`
 * kernel/serving receipts into `AuthorRoyaltySweeper`:
 *   - Exact `PLG-06` `70/20/10` `BigInt` msat conservation (`author + sum(deps) + platform === price_msat`).
 *   - `0` accrual and `0` payout on regressed, noisy, drifted, or Ch. 247-contaminated runs.
 *   - Single-use `EarnApprovalTokenVault` (`CPL-EARN-03`), USD-only Web/Desktop UI summary,
 *     and truthful `real_bitcoin_moved` Spark L2 settlement gate.
 */
import os from "node:os"
import {
  AuthorRoyaltySweeper,
  type AuthorPayoutSettlementDriver,
  type SettledAuthorSweepEntry
} from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import {
  sweepRsiOptimizationRoyaltiesAsync,
  verifyRsiOptimizationEvidence,
  type RsiRoyaltyUiSummary,
  type RsiVerificationEvidence,
  type RsiVerificationVerdict
} from "@openagentsinc/agent/earn/rsiRoyaltyBridge.ts"
import type { EarnApprovalTokenVault } from "@openagentsinc/shared/earn-concierge.ts"
import type {
  CapabilityPayoutNetwork,
  CapabilityReceiptV1,
  PluginDependencyRef
} from "@openagentsinc/shared/plugin-vnext.ts"
import {
  getSharedEarnApprovalVault,
  notifyEarnStateChanged,
  readEarnModeStateSync,
  recordEarnReceiptSync
} from "./earnState.ts"

export interface SubmitRsiOptimizationOptions {
  readonly optimizationId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly paymentHash: string
  readonly priceMsat: number
  readonly priceUsdMicros?: number | undefined
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly dependencyGraph?: ReadonlyMap<string, ReadonlyArray<PluginDependencyRef>> | undefined
  readonly evidence: RsiVerificationEvidence
  readonly settledAtUnixSec?: number | undefined
  readonly periodId?: string | undefined
  readonly network?: CapabilityPayoutNetwork | undefined
  readonly homeDir?: string | undefined
  readonly approvalVault?: EarnApprovalTokenVault | undefined
  readonly userApprovalToken?: string | undefined
  readonly nowMs?: number | undefined
  readonly sweeper?: AuthorRoyaltySweeper | undefined
  readonly settlementDriver?: AuthorPayoutSettlementDriver | undefined
}

export interface SubmitRsiOptimizationResult {
  readonly ok: boolean
  readonly code:
    | "optimization_verified"
    | "earn_mode_disabled"
    | "lane_not_opted_in"
    | "approval_rejected"
    | "verification_rejected"
    | "settlement_failed"
  readonly optimizationId: string
  readonly verdict: RsiVerificationVerdict
  readonly receipt: CapabilityReceiptV1 | null
  readonly authorMsat: number
  readonly depMsat: number
  readonly platformMsat: number
  readonly dependencyLegsMsatSum: number
  readonly conservedTotalMsat: number
  readonly sweptEntries: ReadonlyArray<SettledAuthorSweepEntry>
  readonly settledSats: number
  readonly real_bitcoin_moved: boolean
  readonly settled_at: number
  readonly settlement_commitment: string
  readonly uiSummary: RsiRoyaltyUiSummary | null
  readonly detail: string
}

export class RsiOptimizationCoordinator {
  private readonly sweeper: AuthorRoyaltySweeper

  constructor(sweeper?: AuthorRoyaltySweeper) {
    this.sweeper = sweeper ?? new AuthorRoyaltySweeper()
  }

  getSweeper(): AuthorRoyaltySweeper {
    return this.sweeper
  }

  async submitOptimization(
    options: SubmitRsiOptimizationOptions
  ): Promise<SubmitRsiOptimizationResult> {
    const homeDir = options.homeDir ?? os.homedir()
    const nowMs = options.nowMs ?? Date.now()
    const state = readEarnModeStateSync(homeDir)
    const previewVerdict = verifyRsiOptimizationEvidence(options.evidence)

    const rejectEarly = (
      code: "earn_mode_disabled" | "lane_not_opted_in" | "approval_rejected",
      detail: string
    ): SubmitRsiOptimizationResult => ({
      ok: false,
      code,
      optimizationId: options.optimizationId,
      verdict: previewVerdict,
      receipt: null,
      authorMsat: 0,
      depMsat: 0,
      platformMsat: 0,
      dependencyLegsMsatSum: 0,
      conservedTotalMsat: 0,
      sweptEntries: [],
      settledSats: 0,
      real_bitcoin_moved: false,
      settled_at: 0,
      settlement_commitment: "",
      uiSummary: null,
      detail
    })

    if (!state.enabled) {
      return rejectEarly("earn_mode_disabled", "Earn Mode is paused in earn.json.")
    }
    if (!state.lanes.psionicOptimization.optInWhenLive) {
      return rejectEarly(
        "lane_not_opted_in",
        "Psionic Optimization lane optInWhenLive is false in earn.json."
      )
    }

    const expectedPayoutSats = Math.floor(
      Math.max(0, Math.trunc(options.priceMsat)) / 1_000
    )
    const vault = options.approvalVault ?? getSharedEarnApprovalVault()
    const approval = vault.consumeActionApprovalToken(
      options.userApprovalToken,
      {
        lane: "psionic_opt",
        actionId: options.optimizationId,
        targetDigest: previewVerdict.evidenceDigest,
        expectedPayoutSats
      },
      nowMs
    )
    if (!approval.ok) {
      return rejectEarly("approval_rejected", approval.message)
    }

    const activeSweeper = options.sweeper ?? this.sweeper
    const settledAtSec =
      options.settledAtUnixSec ?? Math.max(946_684_800, Math.floor(nowMs / 1_000))

    try {
      const swept = await sweepRsiOptimizationRoyaltiesAsync(activeSweeper, {
        optimizationId: options.optimizationId,
        releaseDigest: options.releaseDigest,
        authorPubkey: options.authorPubkey,
        paymentHash: options.paymentHash,
        priceMsat: options.priceMsat,
        priceUsdMicros: options.priceUsdMicros,
        dependencies: options.dependencies,
        dependencyGraph: options.dependencyGraph,
        settledAt: settledAtSec,
        evidence: options.evidence,
        periodId: options.periodId,
        network: options.network,
        verdictDigest: previewVerdict.evidenceDigest,
        settlementDriver: options.settlementDriver
      })

      const depLegsSum = swept.accrual.transitiveFanOut.legs.reduce(
        (acc, leg) => acc + leg.allocatedMsat,
        0
      )
      const r = swept.receipt

      if (!swept.verdict.verified) {
        return {
          ok: false,
          code: "verification_rejected",
          optimizationId: options.optimizationId,
          verdict: swept.verdict,
          receipt: r,
          authorMsat: r.author_msat,
          depMsat: r.dep_msat,
          platformMsat: r.platform_msat,
          dependencyLegsMsatSum: depLegsSum,
          conservedTotalMsat: r.author_msat + depLegsSum + r.platform_msat,
          sweptEntries: [],
          settledSats: 0,
          real_bitcoin_moved: false,
          settled_at: 0,
          settlement_commitment: "",
          uiSummary: swept.uiSummary,
          detail: swept.verdict.reason
        }
      }

      const movedEntries = swept.sweep.entries.filter((e) => e.authorRoyalty.real_bitcoin_moved)
      const realBitcoinMoved =
        swept.sweep.entries.length > 0 && movedEntries.length === swept.sweep.entries.length
      const settledSats = realBitcoinMoved
        ? movedEntries.reduce((acc, e) => acc + e.amountSat, 0)
        : 0
      const primaryCommitment = realBitcoinMoved
        ? (movedEntries[0]?.authorRoyalty.settlement_commitment ?? "")
        : ""
      const settledAt = realBitcoinMoved
        ? Math.max(0, ...movedEntries.map((e) => e.authorRoyalty.settled_at))
        : 0

      if (realBitcoinMoved && settledSats > 0) {
        recordEarnReceiptSync(
          {
            purchaseId: `rsi_${options.optimizationId}`,
            quoteId: previewVerdict.evidenceDigest.slice(0, 32),
            lane: "psionic_opt",
            kind: "sale",
            visibility: "public",
            acceptedCount: 1,
            settledSats,
            agreementEventId: primaryCommitment,
            sparkTransferId: primaryCommitment,
            buyerLabel: "Psionic /rsi Royalty Clearing (PLG-06)",
            settledAtMs: settledAt * 1_000
          },
          homeDir
        )
        notifyEarnStateChanged()
      }

      return {
        ok: true,
        code: "optimization_verified",
        optimizationId: options.optimizationId,
        verdict: swept.verdict,
        receipt: r,
        authorMsat: r.author_msat,
        depMsat: r.dep_msat,
        platformMsat: r.platform_msat,
        dependencyLegsMsatSum: depLegsSum,
        conservedTotalMsat: r.author_msat + depLegsSum + r.platform_msat,
        sweptEntries: swept.sweep.entries,
        settledSats,
        real_bitcoin_moved: realBitcoinMoved,
        settled_at: settledAt,
        settlement_commitment: primaryCommitment,
        uiSummary: swept.uiSummary,
        detail: realBitcoinMoved
          ? `${swept.verdict.reason} Settled +${settledSats} sats via PLG-06 70/20/10 sweep.`
          : `${swept.verdict.reason} Accrued exact 70/20/10 PLG-06 msat legs (awaiting mainnet Spark L2 sweep).`
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        code: "settlement_failed",
        optimizationId: options.optimizationId,
        verdict: previewVerdict,
        receipt: null,
        authorMsat: 0,
        depMsat: 0,
        platformMsat: 0,
        dependencyLegsMsatSum: 0,
        conservedTotalMsat: 0,
        sweptEntries: [],
        settledSats: 0,
        real_bitcoin_moved: false,
        settled_at: 0,
        settlement_commitment: "",
        uiSummary: null,
        detail: msg
      }
    }
  }
}

const defaultRsiCoordinator = new RsiOptimizationCoordinator()

export function getSharedRsiOptimizationCoordinator(): RsiOptimizationCoordinator {
  return defaultRsiCoordinator
}
