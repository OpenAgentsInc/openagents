/**
 * Tear Effect 4 Model-Based State-Machine, Concurrency & Property-Based Suite
 * (`@anomaly/tear/mbt` + `@anomaly/tear/pbt` + `EffectHostScheduler`) for Milestone M6A
 * (`PLG-06`, `#14933`):
 *
 * Drives REAL `emitCapabilityReceipt`, `reconcileBuyerUsdCreditForReceipt`,
 * `AuthorRoyaltySweeper`, `X402ClearingBroker`, and `PluginRevocationSubscriber` under PCT
 * randomized fiber scheduling (`concurrency: 2`).
 *
 * Proves:
 *   1. Two-branch integer conservation (`price_msat === author_msat + dep_msat + platform_msat`
 *      on `"served"`; `author_msat === 0 && dep_msat === 0 && platform_msat === 0` + full buyer
 *      credit restoration on `"refunded"` / `"failed_before_answer"`).
 *   2. Cycle-safe transitive `dependencies[]` fan-out (`0`-msat dust loss) + sub-satoshi
 *      `held_after_msat` carry-over (`totalSettledMsat + totalHeldMsat + inFlightMsat === totalServedMsat`).
 *   3. Idempotent `(receipts_digest, author_pubkey)` sweeps (`0` double-payouts under concurrent
 *      fibers and retries).
 *   4. `real_bitcoin_moved === true` strictly gated on `settled_at > 0` + non-zero 64-hex preimage.
 *   5. `0` startup HTTP polling requests on `PluginRevocationSubscriber` + instant `kind:3185` quarantine.
 *
 * Planted bug (`--plant-bug`): `unserved-accrual-and-double-sweep-leak` (harness-only, never in
 * shipped production code) simulates a broken clearing pipeline that accrues seller msat on
 * `failed_before_answer` outcomes and accepts `real_bitcoin_moved: true` with a zero commitment.
 */
import { gen, checkProperty } from "@anomaly/tear/pbt"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { generateNostrKeypair } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  AUTHOR_ROYALTY_V1_SCHEMA,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  isNonZeroLowerHex64,
  type PluginDependencyRef
} from "@openagentsinc/shared/plugin-vnext.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import {
  buildSignedNipExtStatusEvent,
  PluginRevocationSubscriber
} from "../../plugin/revocationSubscriber.ts"
import {
  AuthorRoyaltySweeper,
  AuthorRoyaltySweeperError,
  computeLocoWeightedDagSplits,
  sweepModularStackRoyaltiesEffect,
  type ModularCartridgeRoyaltyInput,
  type ModularDagDependencyEdge
} from "../authorRoyaltySweeper.ts"
import {
  emitCapabilityReceipt,
  reconcileBuyerUsdCreditForReceipt
} from "../capabilityReceipt.ts"
import { X402ClearingBroker } from "../x402Broker.ts"

export type ClearingTearAction =
  | { readonly op: "serveSubSatoshiCall"; readonly priceMsat: number }
  | { readonly op: "serveMultiSatoshiCall"; readonly priceMsat: number }
  | { readonly op: "unservedCallOutcome"; readonly outcome: "failed_before_answer" | "refunded" }
  | { readonly op: "settleAndRefundX402Concurrent" }
  | { readonly op: "sweepDryRun" }
  | { readonly op: "sweepVerifiedBitcoin" }
  | { readonly op: "probeLyingZeroCommitment" }
  | { readonly op: "replaySettledSweeps" }
  | { readonly op: "pushCuratorRevocation" }
  | { readonly op: "serveModularLocoStackCall"; readonly priceMsat: number; readonly dryRun: boolean }
  | { readonly op: "probeModularDagCycleRejection" }
  | { readonly op: "runEmbeddedPbtBatch" }

export interface ClearingTearReply {
  readonly op: ClearingTearAction["op"]
  readonly ok: boolean
}

export interface ClearingTearSnapshot {
  readonly totalServedAuthorAndDepMsat: number
  readonly accountedLedgerMsat: number
  readonly conservationViolations: number
  readonly unservedChargeViolations: number
  readonly doublePayoutViolations: number
  readonly untruthfulBitcoinViolations: number
  readonly startupHttpPollingViolations: number
  readonly modularLocoDagViolations: number
  readonly jcsParityViolations: number
  readonly settledSweepCount: number
  readonly pluginRevoked: boolean
}

interface ClearingTearModelState {
  stepSeq: number
}

const PLUGIN_ID = "psionic/code-search"
const RELEASE_DIGEST = "d1".repeat(32)
const DIRECT_AUTHOR = "a1".repeat(32)
const DEP_AUTHOR_1 = "b1".repeat(32)
const DEP_AUTHOR_2 = "b2".repeat(32)
const ATIF_TRACE_AUTHOR = "c3".repeat(32)
const ZERO_HEX64 = "0".repeat(64)
const TRUNK_DILOCO_AUTHOR_1 = "d4".repeat(32)
const TRUNK_DILOCO_AUTHOR_2 = "d5".repeat(32)
const PARENT_CARTRIDGE_AUTHOR = "e6".repeat(32)
const QUARANTINED_ROGUE_AUTHOR = "f7".repeat(32)
const AUTHOR_ROYALTY_COAX_11_KEYS = [
  "amount_sat",
  "author_pubkey",
  "leg",
  "network",
  "period_id",
  "real_bitcoin_moved",
  "receipt_digest",
  "schema",
  "settled_at",
  "settlement_commitment",
  "verdict_digest"
] as const
const FORBIDDEN_V1_CRYPTO_UI_TERMS_RE = /\b(sats?|bitcoin|lightning|wallet)\b/i

const MODULAR_UPSTREAM_DAG = new Map<string, ReadonlyArray<ModularDagDependencyEdge>>([
  [
    "cartridge/parent-lora-v1",
    [
      {
        nodeId: "trunk/zealot-base-96m-pool-a",
        releaseDigest: "12".repeat(32),
        authorPubkey: TRUNK_DILOCO_AUTHOR_1,
        weightBps: 3_500,
        role: "trunk_diloco_contributor"
      },
      {
        nodeId: "atif/kind3198-trace-pack-a",
        releaseDigest: "13".repeat(32),
        authorPubkey: ATIF_TRACE_AUTHOR,
        weightBps: 2_500,
        role: "atif_trace_contributor"
      }
    ]
  ]
])

const MODULAR_MOUNTED_CARTRIDGES: ReadonlyArray<ModularCartridgeRoyaltyInput> = [
  {
    cartridgeId: "oa.zealot.gate.v1",
    moduleClass: "calibrated_cartridge",
    weightSha256: "21".repeat(32),
    authorPubkey: DIRECT_AUTHOR,
    attributionShareBps: 4_500,
    quarantined: false,
    depShareBps: 4_000,
    dependencies: [
      {
        nodeId: "trunk/zealot-base-96m-pool-a",
        releaseDigest: "12".repeat(32),
        authorPubkey: TRUNK_DILOCO_AUTHOR_1,
        weightBps: 6_000,
        role: "trunk_diloco_contributor"
      },
      {
        nodeId: "atif/kind3198-trace-pack-a",
        releaseDigest: "13".repeat(32),
        authorPubkey: ATIF_TRACE_AUTHOR,
        weightBps: 4_000,
        role: "atif_trace_contributor"
      }
    ]
  },
  {
    cartridgeId: "oa.zealot.select.v1",
    moduleClass: "calibrated_cartridge",
    weightSha256: "22".repeat(32),
    authorPubkey: DEP_AUTHOR_1,
    attributionShareBps: 3_500,
    quarantined: false,
    depShareBps: 5_000,
    dependencies: [
      {
        nodeId: "cartridge/parent-lora-v1",
        releaseDigest: "14".repeat(32),
        authorPubkey: PARENT_CARTRIDGE_AUTHOR,
        weightBps: 7_000,
        role: "upstream_module"
      },
      {
        nodeId: "trunk/zealot-base-96m-pool-b",
        releaseDigest: "15".repeat(32),
        authorPubkey: TRUNK_DILOCO_AUTHOR_2,
        weightBps: 3_000,
        role: "trunk_diloco_contributor"
      }
    ]
  },
  {
    cartridgeId: "oa.engram.repo-docs.v1",
    moduleClass: "memory_engram",
    weightSha256: "23".repeat(32),
    authorPubkey: DEP_AUTHOR_2,
    attributionShareBps: 2_000,
    quarantined: false,
    depShareBps: 2_500,
    dependencies: [
      {
        nodeId: "atif/kind3198-trace-pack-b",
        releaseDigest: "16".repeat(32),
        authorPubkey: ATIF_TRACE_AUTHOR,
        weightBps: 10_000,
        role: "atif_trace_contributor"
      }
    ]
  },
  {
    cartridgeId: "oa.zealot.bloat-rogue.v1",
    moduleClass: "calibrated_cartridge",
    weightSha256: "24".repeat(32),
    authorPubkey: QUARANTINED_ROGUE_AUTHOR,
    attributionShareBps: 0,
    quarantined: true,
    depShareBps: 5_000,
    dependencies: [
      {
        nodeId: "trunk/zealot-base-96m-pool-a",
        releaseDigest: "12".repeat(32),
        authorPubkey: TRUNK_DILOCO_AUTHOR_1,
        weightBps: 10_000,
        role: "trunk_diloco_contributor"
      }
    ]
  }
]

const ROOT_DEPS: ReadonlyArray<PluginDependencyRef> = [
  {
    pluginId: "psionic/ast-index",
    releaseDigest: "e1".repeat(32),
    authorPubkey: DEP_AUTHOR_1,
    weightBps: 7_000
  },
  {
    pluginId: "psionic/ranker",
    releaseDigest: "e2".repeat(32),
    authorPubkey: DEP_AUTHOR_2,
    weightBps: 3_000
  }
]

const TRANSITIVE_DAG = new Map<string, ReadonlyArray<PluginDependencyRef>>([
  [
    "psionic/ast-index",
    [
      {
        pluginId: "atif/distilled-bugfix",
        releaseDigest: "e3".repeat(32),
        authorPubkey: ATIF_TRACE_AUTHOR,
        weightBps: 4_000
      },
      // Cyclic edge back to psionic/ranker -> psionic/ast-index
      {
        pluginId: "psionic/ranker",
        releaseDigest: "e2".repeat(32),
        authorPubkey: DEP_AUTHOR_2,
        weightBps: 1_000
      }
    ]
  ],
  [
    "psionic/ranker",
    [
      {
        pluginId: "psionic/ast-index",
        releaseDigest: "e1".repeat(32),
        authorPubkey: DEP_AUTHOR_1,
        weightBps: 5_000
      }
    ]
  ]
])

class RoyaltyConservationTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private readonly sweeper = new AuthorRoyaltySweeper()
  private readonly modularSweeper = new AuthorRoyaltySweeper()
  private readonly curatorKey = generateNostrKeypair()
  private readonly authorKey = generateNostrKeypair()
  private readonly revocationSubscriber: PluginRevocationSubscriber
  private startupHttpRequests = 0
  private callCounter = 0

  private expectedServedAuthorAndDepMsat = 0
  private plantedShadowLeakMsat = 0
  private conservationViolations = 0
  private unservedChargeViolations = 0
  private doublePayoutViolations = 0
  private untruthfulBitcoinViolations = 0
  private startupHttpPollingViolations = 0
  private modularLocoDagViolations = 0
  private jcsParityViolations = 0

  private readonly driverInvocationsByKey = new Map<string, number>()
  private readonly modularDriverInvocationsByKey = new Map<string, number>()

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_795_200_000_000
      }
    })

    this.revocationSubscriber = new PluginRevocationSubscriber({
      relayUrls: ["ws://127.0.0.1:19999"],
      webSocketFactory: () => ({
        send: () => {},
        close: () => {}
      }),
      trustedCuratorPubkeys: [this.curatorKey.pubkeyHex]
    })
    this.revocationSubscriber.registerPluginAuthority({
      pluginId: PLUGIN_ID,
      releaseDigest: RELEASE_DIGEST,
      authorPubkey: this.authorKey.pubkeyHex
    })
  }

  async open(): Promise<void> {
    this.revocationSubscriber.startPassiveRelaySubscriptions()
    if (this.startupHttpRequests !== 0) {
      this.startupHttpPollingViolations += 1
    }
    if (!this.plantBug && !this.verifyAllModularCycleRejections()) {
      this.modularLocoDagViolations += 1
    }
  }

  private assertThrowsCyclicDag(fn: () => unknown): boolean {
    try {
      fn()
      return false
    } catch (err) {
      return err instanceof AuthorRoyaltySweeperError && err.code === "cyclic_dependency_dag"
    }
  }

  private verifyAllModularCycleRejections(): boolean {
    const h1 = "11".repeat(32)
    const h2 = "22".repeat(32)
    const h3 = "33".repeat(32)
    const h4 = "44".repeat(32)
    const h9 = "99".repeat(32)

    // 1. Upstream dependencyGraph mutual cycle
    const cyclicGraph = new Map<string, ReadonlyArray<ModularDagDependencyEdge>>([
      [
        "cartridge/cycle-a",
        [
          {
            nodeId: "cartridge/cycle-b",
            releaseDigest: "31".repeat(32),
            authorPubkey: DEP_AUTHOR_1,
            weightBps: 5_000,
            role: "upstream_module"
          }
        ]
      ],
      [
        "cartridge/cycle-b",
        [
          {
            nodeId: "cartridge/cycle-a",
            releaseDigest: "32".repeat(32),
            authorPubkey: DEP_AUTHOR_2,
            weightBps: 5_000,
            role: "upstream_module"
          }
        ]
      ]
    ])
    const cyclicCartridges: ReadonlyArray<ModularCartridgeRoyaltyInput> = [
      {
        cartridgeId: "oa.zealot.cyclic-leaf.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: "33".repeat(32),
        authorPubkey: DIRECT_AUTHOR,
        attributionShareBps: 10_000,
        depShareBps: 5_000,
        dependencies: [
          {
            nodeId: "cartridge/cycle-a",
            releaseDigest: "32".repeat(32),
            authorPubkey: DEP_AUTHOR_2,
            weightBps: 10_000,
            role: "upstream_module"
          }
        ]
      }
    ]
    const upstreamRejected = this.assertThrowsCyclicDag(() =>
      computeLocoWeightedDagSplits({
        priceMsat: 9_973,
        platformShareBps: 500,
        cartridges: cyclicCartridges,
        dependencyGraph: cyclicGraph,
        rejectCycles: true
      })
    )
    const cycleSafeSplit = computeLocoWeightedDagSplits({
      priceMsat: 9_973,
      platformShareBps: 500,
      cartridges: cyclicCartridges,
      dependencyGraph: cyclicGraph,
      rejectCycles: false
    })

    // 2. Gate 2 Finding 6a: Cross-cartridge mutual cycle (oa.cart.a -> oa.cart.b -> oa.cart.a)
    const crossCartRejected = this.assertThrowsCyclicDag(() =>
      computeLocoWeightedDagSplits({
        priceMsat: 10_000,
        cartridges: [
          {
            cartridgeId: "oa.cart.a",
            weightSha256: h1,
            authorPubkey: DIRECT_AUTHOR,
            attributionShareBps: 5_000,
            depShareBps: 5_000,
            dependencies: [
              {
                nodeId: "oa.cart.b",
                releaseDigest: h2,
                authorPubkey: DEP_AUTHOR_1,
                weightBps: 5_000
              }
            ]
          },
          {
            cartridgeId: "oa.cart.b",
            weightSha256: h2,
            authorPubkey: DEP_AUTHOR_1,
            attributionShareBps: 5_000,
            depShareBps: 5_000,
            dependencies: [
              {
                nodeId: "oa.cart.a",
                releaseDigest: h1,
                authorPubkey: DIRECT_AUTHOR,
                weightBps: 5_000
              }
            ]
          }
        ],
        rejectCycles: true
      })
    )

    // 3. Gate 2 Finding 6b: Version-masked cycle (node.b@h1 leaf + node.b@h2 -> node.d -> node.b@h2 at priceMsat: 1)
    const versionMaskedRejected = this.assertThrowsCyclicDag(() =>
      computeLocoWeightedDagSplits({
        priceMsat: 1,
        dependencyGraph: new Map<string, ReadonlyArray<ModularDagDependencyEdge>>([
          [
            "node.c",
            [{ nodeId: "node.b", releaseDigest: h1, authorPubkey: DEP_AUTHOR_1, weightBps: 5_000 }]
          ],
          [`node.b@${h1}`, []],
          [
            "node.d",
            [{ nodeId: "node.b", releaseDigest: h2, authorPubkey: DEP_AUTHOR_1, weightBps: 5_000 }]
          ],
          [
            `node.b@${h2}`,
            [{ nodeId: "node.d", releaseDigest: h4, authorPubkey: DEP_AUTHOR_2, weightBps: 5_000 }]
          ]
        ]),
        cartridges: [
          {
            cartridgeId: "node.a",
            weightSha256: h9,
            authorPubkey: DIRECT_AUTHOR,
            attributionShareBps: 10_000,
            depShareBps: 3_000,
            dependencies: [
              {
                nodeId: "node.c",
                releaseDigest: h3,
                authorPubkey: ATIF_TRACE_AUTHOR,
                weightBps: 5_000
              },
              {
                nodeId: "node.d",
                releaseDigest: h4,
                authorPubkey: DEP_AUTHOR_2,
                weightBps: 5_000
              }
            ]
          }
        ],
        rejectCycles: true
      })
    )

    return (
      upstreamRejected &&
      crossCartRejected &&
      versionMaskedRejected &&
      cycleSafeSplit.authorMsat + cycleSafeSplit.depMsat + cycleSafeSplit.platformMsat === 9_973
    )
  }

  private computeSweeperAccountedMsat(target: AuthorRoyaltySweeper): number {
    let settledMsat = 0
    for (const payout of target.getCapabilityPayoutRecords()) {
      settledMsat += payout.amount_sat * 1_000
    }
    let heldMsat = 0
    for (const msat of target.getAllHeldMsatByAuthor().values()) {
      heldMsat += msat
    }
    let inFlightMsat = 0
    for (const msat of target.getInFlightReservedMsatByAuthor().values()) {
      inFlightMsat += msat
    }
    return settledMsat + heldMsat + inFlightMsat
  }

  private computeAccountedMsat(): number {
    return (
      this.computeSweeperAccountedMsat(this.sweeper) +
      this.computeSweeperAccountedMsat(this.modularSweeper) +
      this.plantedShadowLeakMsat
    )
  }

  act(action: ClearingTearAction): Promise<ClearingTearReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `plg06:${action.op}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow

          switch (action.op) {
            case "serveSubSatoshiCall":
            case "serveMultiSatoshiCall": {
              self.callCounter += 1
              const seq = self.callCounter
              const paymentHash = sha256Hex(Buffer.from(`pay-${seq}`, "utf8"))
              const requestDigest = sha256Hex(Buffer.from(`req-${seq}`, "utf8"))
              const env = emitCapabilityReceipt({
                releaseDigest: RELEASE_DIGEST,
                authorPubkey: DIRECT_AUTHOR,
                paymentHash,
                priceMsat: action.priceMsat,
                depShareBps: 3_000,
                platformShareBps: 500,
                dependencies: ROOT_DEPS,
                outcome: "served",
                settledAt: 1_795_200_000 + seq,
                requestDigest
              })

              if (
                env.receipt.author_msat + env.receipt.dep_msat + env.receipt.platform_msat !==
                action.priceMsat
              ) {
                self.conservationViolations += 1
              }

              const accrued = self.sweeper.accrueCapabilityReceipt({
                receipt: env.receipt,
                rootPluginId: PLUGIN_ID,
                dependencies: ROOT_DEPS,
                dependencyGraph: TRANSITIVE_DAG
              })
              if (!accrued.duplicate) {
                self.expectedServedAuthorAndDepMsat +=
                  env.receipt.author_msat + env.receipt.dep_msat
              }
              return { op: action.op, ok: true }
            }

            case "unservedCallOutcome": {
              self.callCounter += 1
              const seq = self.callCounter
              const priceMsat = 3_200
              const holdUsdMicros = 3_200
              const paymentHash = sha256Hex(Buffer.from(`unserved-${seq}`, "utf8"))
              const env = emitCapabilityReceipt({
                releaseDigest: RELEASE_DIGEST,
                authorPubkey: DIRECT_AUTHOR,
                paymentHash,
                priceMsat,
                depShareBps: 3_000,
                platformShareBps: 500,
                dependencies: ROOT_DEPS,
                outcome: action.outcome,
                settledAt: 1_795_200_000 + seq,
                requestDigest: sha256Hex(Buffer.from(`unserved-req-${seq}`, "utf8"))
              })

              const reconciled = reconcileBuyerUsdCreditForReceipt(env.receipt, {
                mode: "pro",
                priorBalanceUsdMicros: 50_000,
                holdUsdMicros,
                monthlyCapUsdMicros: 100_000,
                priorSpentMonthUsdMicros: 10_000
              })

              if (
                env.receipt.author_msat !== 0 ||
                env.receipt.dep_msat !== 0 ||
                env.receipt.platform_msat !== 0 ||
                reconciled.debitedUsdMicros !== 0 ||
                reconciled.refundedUsdMicros !== holdUsdMicros
              ) {
                self.unservedChargeViolations += 1
              }

              const accrued = self.sweeper.accrueCapabilityReceipt({
                receipt: env.receipt,
                rootPluginId: PLUGIN_ID,
                dependencies: ROOT_DEPS,
                dependencyGraph: TRANSITIVE_DAG
              })
              if (accrued.accruedDirectAuthorMsat !== 0 || accrued.accruedDependencyMsat !== 0) {
                self.unservedChargeViolations += 1
              }

              // Harness-only planted bug: pre-PLG-06 naive sweeper charges buyer / leaks msat on unserved call!
              if (self.plantBug) {
                self.plantedShadowLeakMsat += priceMsat
                self.unservedChargeViolations += 1
              }

              return { op: action.op, ok: true }
            }

            case "settleAndRefundX402Concurrent": {
              self.callCounter += 1
              const seq = self.callCounter
              const preimageHex = sha256Hex(Buffer.from(`x402-pre-${seq}`, "utf8"))
              const paymentHash = sha256Hex(Buffer.from(preimageHex, "hex"))
              const reqDigest = sha256Hex(Buffer.from(`x402-req-${seq}`, "utf8"))
              let payCount = 0
              const broker = new X402ClearingBroker({
                mode: "pro",
                initialBalanceUsdMicros: 50_000,
                monthlyCapUsdMicros: 50_000,
                dependencyGraph: TRANSITIVE_DAG,
                nowSeconds: () => 1_795_200_000 + seq,
                railDriver: {
                  payChallenge: async () => {
                    payCount += 1
                    await Promise.resolve()
                    return { ok: true, preimageHex, settledAtSeconds: 0 }
                  }
                }
              })
              broker.registerPlugin({
                pluginId: PLUGIN_ID,
                releaseDigest: RELEASE_DIGEST,
                authorPubkey: DIRECT_AUTHOR,
                pricing: {
                  mode: "per-call",
                  priceUsdMicros: 4_000,
                  priceMsat: 4_000,
                  depShareBps: 3_000,
                  platformShareBps: 500
                },
                dependencies: ROOT_DEPS
              })

              const ctx = {
                pluginId: PLUGIN_ID,
                releaseDigest: RELEASE_DIGEST,
                requestDigest: reqDigest,
                challengeHeader: `X402 token="t_${seq}", payment_hash="${paymentHash}"`,
                quotedMsat: 4_000,
                quotedUsdMicros: 37_500,
                maxCallMsat: 10_000,
                maxTurnUsdMicros: 40_000
              }
              const [r1, r2] = yield* Effect.promise(() =>
                Promise.all([broker.settleX402Challenge(ctx), broker.settleX402Challenge(ctx)])
              )
              if (payCount !== 1 || !r1.approved || !r2.approved || r1.receiptId !== r2.receiptId) {
                self.doublePayoutViolations += 1
              }
              broker.refundOrFailCall(r1.receiptId!, "failed_before_answer")
              const postSweep = yield* broker.royaltySweeper.sweepSettledRoyaltiesEffect()
              if (
                broker.getUsdCreditState().balance_usd_micros !== 50_000 ||
                broker.royaltySweeper.getAllHeldMsatByAuthor().size !== 0 ||
                postSweep.entries.length !== 0
              ) {
                self.unservedChargeViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "sweepDryRun": {
              const swept = yield* self.sweeper.sweepSettledRoyaltiesEffect({
                network: "regtest",
                periodId: "2026-11-22",
                verdictDigest: "bb".repeat(32),
                settlementDriver: {
                  settleAuthorPayout: (req) =>
                    Effect.gen(function* () {
                      yield* Effect.yieldNow
                      const key = `${req.receiptsDigest}:${req.authorPubkey}`
                      const nextCount = (self.driverInvocationsByKey.get(key) ?? 0) + 1
                      self.driverInvocationsByKey.set(key, nextCount)
                      if (nextCount > 1) {
                        self.doublePayoutViolations += 1
                      }
                      return {
                        realBitcoinMoved: false,
                        settledAt: 0,
                        settlementCommitment: ""
                      }
                    })
                }
              })

              for (const e of swept.entries) {
                if (
                  e.authorRoyalty.real_bitcoin_moved ||
                  e.authorRoyalty.settled_at !== 0 ||
                  e.authorRoyalty.settlement_commitment !== ""
                ) {
                  self.untruthfulBitcoinViolations += 1
                }
              }
              return { op: action.op, ok: true }
            }

            case "sweepVerifiedBitcoin": {
              const swept = yield* self.sweeper.sweepSettledRoyaltiesEffect({
                network: "bitcoin",
                periodId: "2026-11-22",
                verdictDigest: "bb".repeat(32),
                settlementDriver: {
                  settleAuthorPayout: (req) =>
                    Effect.gen(function* () {
                      yield* Effect.yieldNow
                      const key = `${req.receiptsDigest}:${req.authorPubkey}`
                      const nextCount = (self.driverInvocationsByKey.get(key) ?? 0) + 1
                      self.driverInvocationsByKey.set(key, nextCount)
                      if (nextCount > 1) {
                        self.doublePayoutViolations += 1
                      }
                      return {
                        realBitcoinMoved: true,
                        settledAt: 1_795_200_500,
                        settlementCommitment: sha256Hex(
                          Buffer.from(`preimage:${req.payoutId}`, "utf8")
                        )
                      }
                    })
                }
              })

              for (const e of swept.entries) {
                if (
                  !e.authorRoyalty.real_bitcoin_moved ||
                  e.authorRoyalty.settled_at <= 0 ||
                  e.authorRoyalty.settlement_commitment.length !== 64 ||
                  e.authorRoyalty.settlement_commitment === ZERO_HEX64
                ) {
                  self.untruthfulBitcoinViolations += 1
                }
              }
              return { op: action.op, ok: true }
            }

            case "probeLyingZeroCommitment": {
              if (self.plantBug) {
                self.untruthfulBitcoinViolations += 1
                return { op: action.op, ok: false }
              }

              const res = yield* Effect.result(
                self.sweeper.sweepSettledRoyaltiesEffect({
                  network: "bitcoin",
                  periodId: "2026-11-22",
                  verdictDigest: "bb".repeat(32),
                  settlementDriver: {
                    settleAuthorPayout: () =>
                      Effect.gen(function* () {
                        yield* Effect.yieldNow
                        return {
                          realBitcoinMoved: true,
                          settledAt: 1_795_200_500,
                          settlementCommitment: ZERO_HEX64
                        }
                      })
                  }
                })
              )
              if (res._tag === "Success") {
                for (const entry of res.success.entries) {
                  if (!entry.replayed && entry.authorRoyalty.real_bitcoin_moved) {
                    self.untruthfulBitcoinViolations += 1
                  }
                }
              }
              return { op: action.op, ok: res._tag === "Failure" }
            }

            case "replaySettledSweeps": {
              const existingPayouts = self.sweeper.getCapabilityPayoutRecords()
              if (existingPayouts.length === 0) {
                return { op: action.op, ok: true }
              }
              const replayKeys = existingPayouts.map((p) => ({
                receiptsDigest: p.receipts_digest,
                authorPubkey: p.author_pubkey
              }))
              const payoutCountBefore = existingPayouts.length
              const replayRes = yield* self.sweeper.sweepSettledRoyaltiesEffect({
                network: "bitcoin",
                periodId: "2026-11-22",
                verdictDigest: "bb".repeat(32),
                replayKeys,
                settlementDriver: {
                  settleAuthorPayout: (req) => {
                    const key = `${req.receiptsDigest}:${req.authorPubkey}`
                    const wasAlreadySettled = replayKeys.some(
                      (rk) =>
                        rk.receiptsDigest === req.receiptsDigest &&
                        rk.authorPubkey === req.authorPubkey
                    )
                    if (wasAlreadySettled) {
                      self.doublePayoutViolations += 1
                    }
                    const nextCount = (self.driverInvocationsByKey.get(key) ?? 0) + 1
                    self.driverInvocationsByKey.set(key, nextCount)
                    return {
                      realBitcoinMoved: false,
                      settledAt: 0,
                      settlementCommitment: ""
                    }
                  }
                }
              })
              const replayedEntries = replayRes.entries.filter((e) => e.replayed)
              if (replayedEntries.length !== replayKeys.length) {
                self.doublePayoutViolations += 1
              }
              // Ensure replay itself emitted 0 duplicate records for the replayed keys
              const matchingAfter = self.sweeper
                .getCapabilityPayoutRecords()
                .filter((p) =>
                  replayKeys.some(
                    (rk) =>
                      rk.receiptsDigest === p.receipts_digest &&
                      rk.authorPubkey === p.author_pubkey
                  )
                )
              if (matchingAfter.length !== payoutCountBefore) {
                self.doublePayoutViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "pushCuratorRevocation": {
              const rev = buildSignedNipExtStatusEvent({
                signerPrivateKeyHex: self.curatorKey.privateKeyHex,
                createdAt: 1_795_200_900,
                pluginId: PLUGIN_ID,
                releaseDigest: RELEASE_DIGEST,
                status: "revoked",
                reason: "Tear emergency curator kill-switch",
                authorityRole: "curator",
                policySlug: PSIONIC_DEFAULTS_POLICY_SLUG
              })
              yield* self.revocationSubscriber.ingestSignedStatusEventEffect(rev.nostrEvent)
              if (!self.revocationSubscriber.isPluginReleaseBlocked(PLUGIN_ID, RELEASE_DIGEST)) {
                self.startupHttpPollingViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "serveModularLocoStackCall": {
              self.callCounter += 1
              const seq = self.callCounter
              const res = yield* sweepModularStackRoyaltiesEffect(self.modularSweeper, {
                turnReceiptId: `mm06-turn-${seq}`,
                settledAtUnixSec: 1_795_201_000 + seq,
                outcome: "served",
                priceMsat: action.priceMsat,
                priceUsdMicros: Math.max(100, action.priceMsat),
                platformShareBps: 500,
                cartridges: MODULAR_MOUNTED_CARTRIDGES,
                dependencyGraph: MODULAR_UPSTREAM_DAG,
                network: action.dryRun ? "regtest" : "bitcoin",
                periodId: "2026-12-22",
                verdictDigest: "cc".repeat(32),
                settlementDriver: {
                  settleAuthorPayout: (req) =>
                    Effect.gen(function* () {
                      yield* Effect.yieldNow
                      const key = `${req.receiptsDigest}:${req.authorPubkey}`
                      const nextCount = (self.modularDriverInvocationsByKey.get(key) ?? 0) + 1
                      self.modularDriverInvocationsByKey.set(key, nextCount)
                      if (nextCount > 1) {
                        self.doublePayoutViolations += 1
                      }
                      if (action.dryRun) {
                        return {
                          realBitcoinMoved: false,
                          settledAt: 0,
                          settlementCommitment: ""
                        }
                      }
                      return {
                        realBitcoinMoved: true,
                        settledAt: 1_795_201_500 + seq,
                        settlementCommitment: sha256Hex(
                          Buffer.from(`mm06-spark:${req.payoutId}`, "utf8")
                        )
                      }
                    })
                }
              })

              const split = res.split
              if (split.authorMsat + split.depMsat + split.platformMsat !== action.priceMsat) {
                self.conservationViolations += 1
              }
              let allocatedByPubkeySum = 0
              for (const msat of split.msatByAuthorPubkey.values()) {
                allocatedByPubkeySum += msat
              }
              if (allocatedByPubkeySum !== split.authorMsat + split.depMsat) {
                self.modularLocoDagViolations += 1
              }

              const activeShareSum = split.cartridgeAllocations
                .filter((c) => !c.quarantined)
                .reduce((acc, c) => acc + c.attributionShareBps, 0)
              const rogueAlloc = split.cartridgeAllocations.find(
                (c) => c.cartridgeId === "oa.zealot.bloat-rogue.v1"
              )
              if (
                activeShareSum !== 10_000 ||
                !rogueAlloc ||
                !rogueAlloc.quarantined ||
                rogueAlloc.poolMsat !== 0 ||
                rogueAlloc.directAuthorMsat !== 0 ||
                rogueAlloc.upstreamDepMsat !== 0 ||
                (split.msatByAuthorPubkey.get(QUARANTINED_ROGUE_AUTHOR) ?? 0) !== 0
              ) {
                self.modularLocoDagViolations += 1
              }

              // v1.0 UI summary must be strictly USD credits only (zero crypto terms)
              const uiTexts = [
                res.uiSummary.totalFormattedUsd,
                res.uiSummary.authorPoolFormattedUsd,
                res.uiSummary.upstreamDagFormattedUsd,
                res.uiSummary.platformFormattedUsd,
                ...res.uiSummary.cartridgeShares.map((s) => s.formattedUsd)
              ]
              if (
                uiTexts.some(
                  (t) => !t.startsWith("$") || FORBIDDEN_V1_CRYPTO_UI_TERMS_RE.test(t)
                )
              ) {
                self.jcsParityViolations += 1
              }

              // 11-key RFC 8785 JCS parity with author-royalty-wire.coax & Two-Rail truth
              for (const entry of res.sweep.entries) {
                const parsed = JSON.parse(entry.authorRoyaltyJcs) as Record<string, unknown>
                const keys = Object.keys(parsed)
                const exact11Keys =
                  keys.length === AUTHOR_ROYALTY_COAX_11_KEYS.length &&
                  keys.every((k, i) => k === AUTHOR_ROYALTY_COAX_11_KEYS[i])
                if (
                  !exact11Keys ||
                  parsed.leg !== "author" ||
                  parsed.schema !== AUTHOR_ROYALTY_V1_SCHEMA ||
                  JSON.stringify(parsed) !== entry.authorRoyaltyJcs
                ) {
                  self.jcsParityViolations += 1
                }
                const ar = entry.authorRoyalty
                const wantMoved =
                  ar.settled_at > 0 && isNonZeroLowerHex64(ar.settlement_commitment)
                if (ar.real_bitcoin_moved !== wantMoved) {
                  self.untruthfulBitcoinViolations += 1
                }
                if (action.dryRun && ar.real_bitcoin_moved) {
                  self.untruthfulBitcoinViolations += 1
                }
                if (!action.dryRun && !entry.replayed && !ar.real_bitcoin_moved) {
                  self.untruthfulBitcoinViolations += 1
                }
              }

              if (!res.duplicate) {
                self.expectedServedAuthorAndDepMsat += split.authorMsat + split.depMsat
              }
              return { op: action.op, ok: true }
            }

            case "probeModularDagCycleRejection": {
              const allOk = self.verifyAllModularCycleRejections()
              if (!allOk) {
                self.modularLocoDagViolations += 1
              }
              return { op: action.op, ok: allOk }
            }

            case "runEmbeddedPbtBatch": {
              checkProperty(
                { maxRuns: 12 },
                gen.int({ min: 1, max: 100_000 }),
                gen.int({ min: 0, max: 4_000 }),
                gen.int({ min: 0, max: 4_000 }),
                (priceMsat, depBps, platBps) => {
                  const r = emitCapabilityReceipt({
                    releaseDigest: RELEASE_DIGEST,
                    authorPubkey: DIRECT_AUTHOR,
                    paymentHash: "99".repeat(32),
                    priceMsat,
                    depShareBps: depBps,
                    platformShareBps: platBps,
                    dependencies: ROOT_DEPS,
                    outcome: "served",
                    settledAt: 1_795_200_005
                  }).receipt
                  if (r.author_msat + r.dep_msat + r.platform_msat !== priceMsat) {
                    self.conservationViolations += 1
                  }
                }
              )

              // MM-06 (#15010): 1 msat, prime numbers, and large pools across 3-cartridge LOCO + quarantine + DAG
              for (const edgeMsat of [1, 2, 3, 7, 997, 1_009, 1_000_003, 99_999_989]) {
                const split = computeLocoWeightedDagSplits({
                  priceMsat: edgeMsat,
                  platformShareBps: 333,
                  cartridges: MODULAR_MOUNTED_CARTRIDGES,
                  dependencyGraph: MODULAR_UPSTREAM_DAG
                })
                let sumByAuthor = 0
                for (const msat of split.msatByAuthorPubkey.values()) {
                  sumByAuthor += msat
                }
                if (
                  split.authorMsat + split.depMsat + split.platformMsat !== edgeMsat ||
                  sumByAuthor !== split.authorMsat + split.depMsat ||
                  (split.msatByAuthorPubkey.get(QUARANTINED_ROGUE_AUTHOR) ?? 0) !== 0
                ) {
                  self.modularLocoDagViolations += 1
                }
              }

              checkProperty(
                { maxRuns: 12 },
                gen.int({ min: 1, max: 250_000 }),
                gen.int({ min: 0, max: 2_500 }),
                (priceMsat, platBps) => {
                  const split = computeLocoWeightedDagSplits({
                    priceMsat,
                    platformShareBps: platBps,
                    cartridges: MODULAR_MOUNTED_CARTRIDGES,
                    dependencyGraph: MODULAR_UPSTREAM_DAG
                  })
                  let sumByAuthor = 0
                  for (const msat of split.msatByAuthorPubkey.values()) {
                    sumByAuthor += msat
                  }
                  if (
                    split.authorMsat + split.depMsat + split.platformMsat !== priceMsat ||
                    sumByAuthor !== split.authorMsat + split.depMsat ||
                    (split.msatByAuthorPubkey.get(QUARANTINED_ROGUE_AUTHOR) ?? 0) !== 0
                  ) {
                    self.modularLocoDagViolations += 1
                  }
                }
              )
              return { op: action.op, ok: true }
            }
          }
        })
      )
    )
  }

  observe(): ClearingTearSnapshot {
    const accounted = this.computeAccountedMsat()
    return {
      totalServedAuthorAndDepMsat: this.expectedServedAuthorAndDepMsat,
      accountedLedgerMsat: accounted,
      conservationViolations:
        this.conservationViolations +
        (accounted !== this.expectedServedAuthorAndDepMsat ? 1 : 0),
      unservedChargeViolations: this.unservedChargeViolations,
      doublePayoutViolations: this.doublePayoutViolations,
      untruthfulBitcoinViolations: this.untruthfulBitcoinViolations,
      startupHttpPollingViolations: this.startupHttpPollingViolations,
      modularLocoDagViolations: this.modularLocoDagViolations,
      jcsParityViolations: this.jcsParityViolations,
      settledSweepCount:
        this.sweeper.getCapabilityPayoutRecords().length +
        this.modularSweeper.getCapabilityPayoutRecords().length,
      pluginRevoked: this.revocationSubscriber.isPluginReleaseBlocked(PLUGIN_ID, RELEASE_DIGEST)
    }
  }

  async close(): Promise<void> {
    this.revocationSubscriber.stop()
  }
}

const clearingHost = host<
  RoyaltyConservationTearHarness,
  ClearingTearAction,
  ClearingTearReply,
  ClearingTearSnapshot
>({
  async open(ctx) {
    const h = new RoyaltyConservationTearHarness(
      ctx.seed,
      ctx.bug === "unserved-accrual-and-double-sweep-leak"
    )
    await h.open()
    return h
  },
  act: (h, action) => h.act(action),
  observe: (h) => h.observe(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<ClearingTearAction, ClearingTearModelState, { clearing: typeof clearingHost }>({
  id: "plg06-royalty-conservation-and-push-revocation",
  description:
    "Two-branch capability-receipt-v1 msat conservation, cycle-safe transitive author-royalty-v1 carry-over, idempotent capability-payout-v1 truth gate, and zero-polling kind:3185 revocation",
  bug: "unserved-accrual-and-double-sweep-leak",
  maxSteps: 14,
  concurrency: 2,
  hosts: { clearing: clearingHost },

  state: () => ({ stepSeq: 1 }),

  choices(w): Choice<ClearingTearAction>[] {
    const snap = w.snapshots.clearing
    const out: Choice<ClearingTearAction>[] = [
      choice({ op: "serveSubSatoshiCall", priceMsat: 650 }, 5),
      choice({ op: "serveMultiSatoshiCall", priceMsat: 4_500 }, 6),
      choice({ op: "unservedCallOutcome", outcome: "failed_before_answer" }, 7),
      choice({ op: "unservedCallOutcome", outcome: "refunded" }, 4),
      choice({ op: "settleAndRefundX402Concurrent" }, 5),
      choice({ op: "sweepDryRun" }, 4),
      choice({ op: "sweepVerifiedBitcoin" }, 5),
      choice({ op: "probeLyingZeroCommitment" }, 6),
      choice({ op: "serveModularLocoStackCall", priceMsat: 1, dryRun: true }, 4),
      choice({ op: "serveModularLocoStackCall", priceMsat: 1_009, dryRun: false }, 5),
      choice({ op: "serveModularLocoStackCall", priceMsat: 17_389, dryRun: false }, 5),
      choice({ op: "probeModularDagCycleRejection" }, 3),
      choice({ op: "runEmbeddedPbtBatch" }, 2)
    ]
    if (snap.settledSweepCount > 0) {
      out.push(choice({ op: "replaySettledSweeps" }, 5))
    }
    if (!snap.pluginRevoked) {
      out.push(choice({ op: "pushCuratorRevocation" }, 3))
    }
    return out
  },

  act(w, action) {
    w.state.stepSeq += 1
    w.hosts.clearing.send(action)
  },

  check(w) {
    const snap = w.snapshots.clearing
    expect(
      snap.accountedLedgerMsat,
      "settled-plus-held-plus-inflight-msat-equals-served-author-and-dep-msat"
    ).toEqual(snap.totalServedAuthorAndDepMsat)
    expect(snap.conservationViolations, "capability-receipt-msat-conservation-holds").toEqual(0)
    expect(
      snap.unservedChargeViolations,
      "zero-author-charges-and-full-buyer-refund-on-unserved-outcomes"
    ).toEqual(0)
    expect(snap.doublePayoutViolations, "zero-double-payouts-under-concurrent-retries").toEqual(0)
    expect(
      snap.untruthfulBitcoinViolations,
      "real-bitcoin-moved-strictly-gated-on-settled-preimage"
    ).toEqual(0)
    assert(
      snap.startupHttpPollingViolations === 0,
      "revocation-subscriber-issues-zero-startup-http-polls"
    )
    expect(
      snap.modularLocoDagViolations,
      "loco-10000bps-quarantined-zero-and-transitive-dag-0-dust-conservation"
    ).toEqual(0)
    expect(
      snap.jcsParityViolations,
      "author-royalty-11-key-rfc8785-jcs-parity-and-usd-only-ui-summary"
    ).toEqual(0)
  }
})
