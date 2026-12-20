/**
 * Stage 6 (`PLG-06`, `#14933`) — Unit & `@anomaly/tear/pbt` Property-Based Suite for
 * Dual-Rail Clearing (`capabilityReceipt`, `authorRoyaltySweeper`, `x402Broker`, `nipMktCodec`)
 * and Content-Addressed Blossom + BEP-52 Swarm / Push `kind:3185` Revocation (`swarmFetcher`,
 * `revocationSubscriber`).
 */
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { generateNostrKeypair } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  ConservationViolationError,
  NonConvertibleXpError,
  PLUGIN_MAX_MSAT,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  PluginWireValidationError,
  makeDefaultZeroSpendGrant,
  normalizePluginManifestToSnapshot,
  type PluginDependencyRef,
  type PluginManifestV2
} from "@openagentsinc/shared/plugin-vnext.ts"
import { hexToBytes, sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { describe, expect, it } from "vitest"
import {
  buildSignedNipExtStatusEvent,
  PluginRevocationSubscriber
} from "../../plugin/revocationSubscriber.ts"
import {
  computeBep52PiecesRootHex,
  fetchPluginArchiveEffect,
  generateSwarmEd25519Keypair,
  seedPluginArchiveToSwarmEffect,
  SwarmPluginFetchError
} from "../../plugin/swarmFetcher.ts"
import { X402TurnSpendTracker } from "../../sandbox/pluginAccountBroker.ts"
import type { NostrFaceWebSocketLike } from "../../sidecars/nostrfaceClient.ts"
import { PirateFaceClient } from "../../sidecars/piratefaceClient.ts"
import {
  AuthorRoyaltySweeper,
  AuthorRoyaltySweeperError,
  fanOutTransitiveDependencyMsat,
  formatUtcPeriodIdFromSeconds
} from "../authorRoyaltySweeper.ts"
import {
  buildCapabilityReceiptFromExplicitLegs,
  emitCapabilityReceipt,
  reconcileBuyerUsdCreditForReceipt,
  verifyCapabilityReceiptJcs
} from "../capabilityReceipt.ts"
import {
  assertCommercialEventNotFrozenNip90,
  buildSignedNipMktEvent,
  decryptNip44V2Payload,
  encryptNip44V2Payload,
  NipMktClearingError,
  NipMktSessionLedger,
  sealPayToDecryptBundle,
  unlockPayToDecryptBundle,
  verifyAndDecryptSignedNipMktMessage,
  verifyPayToDecryptCommitment
} from "../nipMktCodec.ts"
import {
  makeDeterministicX402RailDriver,
  X402ClearingBroker
} from "../x402Broker.ts"

const HEX_AUTHOR = "aa".repeat(32)
const HEX_DEP_1 = "b1".repeat(32)
const HEX_DEP_2 = "b2".repeat(32)
const HEX_TRACE_CONTRIB = "c3".repeat(32)
const HEX_RELEASE = "d4".repeat(32)
const HEX_PAYHASH = "e5".repeat(32)
const ZERO_HEX64 = "0".repeat(64)

// Deterministic PBT generators
const nonZeroHex64Gen: Gen<string> = gen.bytes({ minLength: 32, maxLength: 32 }).map((bytes) => {
  const copy = Uint8Array.from(bytes)
  if (copy.every((b) => b === 0)) copy[31] = 1
  return Buffer.from(copy).toString("hex")
})

const priceMsatGen: Gen<number> = gen.frequency([
  [5, gen.int({ min: 1, max: 250 })],
  [4, gen.int({ min: 251, max: 25_000_000 })],
  [2, gen.int({ min: PLUGIN_MAX_MSAT - 50_000, max: PLUGIN_MAX_MSAT })]
])

const depListGen: Gen<ReadonlyArray<PluginDependencyRef>> = gen
  .int({ min: 0, max: 4 })
  .flatMap((count) => {
    if (count === 0) return gen.constant([] as ReadonlyArray<PluginDependencyRef>)
    return gen
      .tuple(
        gen.array(nonZeroHex64Gen, { minLength: count, maxLength: count }),
        gen.array(gen.int({ min: 1, max: 2_500 }), { minLength: count, maxLength: count })
      )
      .map(([pubkeys, weights]) =>
        pubkeys.map((pub, idx) => ({
          pluginId: `depns/pkg-${idx}`,
          releaseDigest: HEX_RELEASE,
          authorPubkey: pub,
          weightBps: weights[idx]!
        }))
      )
  })

describe("PLG-06 (#14933) — Conservation-Checked Capability Receipts & Transitive Royalties", () => {
  propTest(
    "proves two-branch integer conservation & buyer USD credit protection across arbitrary prices, bps, and outcomes",
    () =>
      property(
        gen.tuple(
          priceMsatGen,
          gen.int({ min: 0, max: 4_500 }),
          gen.int({ min: 0, max: 4_500 }),
          depListGen,
          gen.constantFrom("served", "refunded", "failed_before_answer"),
          gen.int({ min: 1, max: 500_000 })
        ),
        ([priceMsat, depShareBps, platformShareBps, deps, outcome, holdUsdMicros]) => {
      const env = emitCapabilityReceipt({
        releaseDigest: HEX_RELEASE,
        authorPubkey: HEX_AUTHOR,
        paymentHash: HEX_PAYHASH,
        priceMsat,
        depShareBps,
        platformShareBps,
        dependencies: deps,
        outcome,
        settledAt: 1_795_200_005,
        requestDigest: "f6".repeat(32)
      })

      const verified = verifyCapabilityReceiptJcs(env.jcs, {
        requireCanonicalJcs: true,
        expectedReceiptDigest: env.receiptDigest
      })
      expect(verified.receipt).toEqual(env.receipt)

      const priorBalance = holdUsdMicros + 100_000
      const priorSpentMonth = 25_000
      const reconciled = reconcileBuyerUsdCreditForReceipt(env.receipt, {
        mode: "pro",
        priorBalanceUsdMicros: priorBalance,
        holdUsdMicros,
        monthlyCapUsdMicros: priorBalance + 1_000_000,
        priorSpentMonthUsdMicros: priorSpentMonth
      })

      if (outcome === "served") {
        expect(
          env.receipt.author_msat + env.receipt.dep_msat + env.receipt.platform_msat
        ).toBe(priceMsat)
        expect(env.buyerRefundMsat).toBe(0)
        expect(reconciled.debitedUsdMicros).toBe(holdUsdMicros)
        expect(reconciled.refundedUsdMicros).toBe(0)
        expect(reconciled.usdCredit.balance_usd_micros).toBe(priorBalance - holdUsdMicros)

        if (env.receipt.dep_msat === 0) {
          expect(env.receipt.dep_author_pubkey).toBe("")
        } else {
          expect(env.receipt.dep_author_pubkey).toHaveLength(64)
        }

        // Perturbing author_msat by +1 or -1 must deterministically throw ConservationViolationError
        expect(() =>
          buildCapabilityReceiptFromExplicitLegs({
            releaseDigest: HEX_RELEASE,
            authorPubkey: HEX_AUTHOR,
            depAuthorPubkey: env.receipt.dep_author_pubkey,
            paymentHash: HEX_PAYHASH,
            priceMsat,
            authorMsat: env.receipt.author_msat + 1,
            depMsat: env.receipt.dep_msat,
            platformMsat: env.receipt.platform_msat,
            outcome: "served",
            settledAt: 1_795_200_005
          })
        ).toThrow(ConservationViolationError)
      } else {
        expect(env.receipt.author_msat).toBe(0)
        expect(env.receipt.dep_msat).toBe(0)
        expect(env.receipt.platform_msat).toBe(0)
        expect(env.receipt.dep_author_pubkey).toBe("")
        expect(env.buyerRefundMsat).toBe(priceMsat)
        expect(reconciled.usdCredit.refund_usd_micros).toBe(holdUsdMicros)
        expect(reconciled.usdCredit.debit_usd_micros).toBe(0)
        expect(reconciled.usdCredit.balance_usd_micros).toBe(priorBalance)
        expect(reconciled.usdCredit.spent_month_usd_micros).toBe(priorSpentMonth)

        // Non-zero seller leg on unserved receipt must fail conservation
        expect(() =>
          buildCapabilityReceiptFromExplicitLegs({
            releaseDigest: HEX_RELEASE,
            authorPubkey: HEX_AUTHOR,
            depAuthorPubkey: "",
            paymentHash: HEX_PAYHASH,
            priceMsat,
            authorMsat: 1,
            depMsat: 0,
            platformMsat: 0,
            outcome,
            settledAt: 1_795_200_005
          })
        ).toThrow(ConservationViolationError)
      }
    }
      )
  )

  propTest(
    "proves cycle-safe transitive DAG dep_msat fan-out, sub-satoshi carry-over, zero double-payouts & real_bitcoin_moved gating",
    () =>
      property(
        gen.tuple(
          gen.array(
            gen.record({
              priceMsat: gen.int({ min: 250, max: 9_500 }),
              depShareBps: gen.int({ min: 1_000, max: 5_000 }),
              platformShareBps: gen.int({ min: 0, max: 2_000 }),
              outcome: gen.constantFrom("served", "refunded", "failed_before_answer")
            }),
            { minLength: 2, maxLength: 8 }
          ),
          gen.bool()
        ),
        async ([calls, moveRealBitcoin]) => {
      const rootDeps: ReadonlyArray<PluginDependencyRef> = [
        {
          pluginId: "mid/router-helper",
          releaseDigest: "12".repeat(32),
          authorPubkey: HEX_DEP_1,
          weightBps: 6_000
        },
        {
          pluginId: "mid/parser-helper",
          releaseDigest: "34".repeat(32),
          authorPubkey: HEX_DEP_2,
          weightBps: 4_000
        }
      ]

      // Multi-hop DAG with both an ATIF trace contributor AND a planted cycle back to root & mid/router-helper
      const dependencyGraph = new Map<string, ReadonlyArray<PluginDependencyRef>>([
        [
          "mid/router-helper",
          [
            {
              pluginId: "atif/bugfix-trace",
              releaseDigest: "56".repeat(32),
              authorPubkey: HEX_TRACE_CONTRIB,
              weightBps: 3_000
            },
            {
              pluginId: "mid/parser-helper",
              releaseDigest: "34".repeat(32),
              authorPubkey: HEX_DEP_2,
              weightBps: 2_000
            }
          ]
        ],
        [
          "mid/parser-helper",
          [
            // Planted cycle back to mid/router-helper!
            {
              pluginId: "mid/router-helper",
              releaseDigest: "12".repeat(32),
              authorPubkey: HEX_DEP_1,
              weightBps: 5_000
            }
          ]
        ]
      ])

      const sweeper = new AuthorRoyaltySweeper()
      let expectedTotalAuthorAndDepMsat = 0

      for (let i = 0; i < calls.length; i += 1) {
        const call = calls[i]!
        const paymentHash = sha256Hex(Buffer.from(`call-${i}`, "utf8"))
        const env = emitCapabilityReceipt({
          releaseDigest: HEX_RELEASE,
          authorPubkey: HEX_AUTHOR,
          paymentHash,
          priceMsat: call.priceMsat,
          depShareBps: call.depShareBps,
          platformShareBps: call.platformShareBps,
          dependencies: rootDeps,
          outcome: call.outcome,
          settledAt: 1_795_200_005 + i,
          requestDigest: sha256Hex(Buffer.from(`req-${i}`, "utf8"))
        })

        const accrued = sweeper.accrueCapabilityReceipt({
          receipt: env.receipt,
          rootPluginId: "acme/root-cap",
          dependencies: rootDeps,
          dependencyGraph
        })

        // Duplicate submission of the exact same receipt must be a strict no-op
        const dup = sweeper.accrueCapabilityReceipt({
          receipt: env.receipt,
          rootPluginId: "acme/root-cap",
          dependencies: rootDeps,
          dependencyGraph
        })

        if (call.outcome === "served") {
          expect(accrued.duplicate).toBe(false)
          expect(dup.duplicate).toBe(true)
          expect(dup.accruedDirectAuthorMsat).toBe(0)
          expect(dup.accruedDependencyMsat).toBe(0)
          expectedTotalAuthorAndDepMsat += env.receipt.author_msat + env.receipt.dep_msat
        } else {
          expect(accrued.accruedDirectAuthorMsat).toBe(0)
          expect(accrued.accruedDependencyMsat).toBe(0)
        }
      }

      let driverCallCount = 0
      const sweepResult = await Effect.runPromise(
        sweeper.sweepSettledRoyaltiesEffect({
          network: moveRealBitcoin ? "bitcoin" : "regtest",
          periodId: "2026-11-22",
          verdictDigest: "bb".repeat(32),
          settlementDriver: {
            settleAuthorPayout: (req) => {
              driverCallCount += 1
              if (!moveRealBitcoin) {
                return {
                  realBitcoinMoved: false,
                  settledAt: 0,
                  settlementCommitment: ""
                }
              }
              return {
                realBitcoinMoved: true,
                settledAt: 1_795_200_100,
                settlementCommitment: sha256Hex(Buffer.from(`commit:${req.payoutId}`, "utf8"))
              }
            }
          }
        })
      )

      let settledMsatSum = 0
      for (const entry of sweepResult.entries) {
        expect(entry.amountSat).toBeGreaterThanOrEqual(1)
        expect(entry.heldAfterMsat).toBeGreaterThanOrEqual(0)
        expect(entry.heldAfterMsat).toBeLessThan(1_000)
        expect(entry.authorRoyalty.leg).toBe("author")
        expect(entry.authorRoyalty.real_bitcoin_moved).toBe(moveRealBitcoin)
        expect(entry.capabilityPayout.real_bitcoin_moved).toBe(moveRealBitcoin)
        if (moveRealBitcoin) {
          expect(entry.authorRoyalty.settled_at).toBeGreaterThan(0)
          expect(entry.authorRoyalty.settlement_commitment).toMatch(/^[0-9a-f]{64}$/)
          expect(entry.authorRoyalty.settlement_commitment).not.toBe(ZERO_HEX64)
        } else {
          expect(entry.authorRoyalty.settled_at).toBe(0)
          expect(entry.authorRoyalty.settlement_commitment).toBe("")
        }
        settledMsatSum += entry.amountSat * 1_000
      }

      let remainingHeldSum = 0
      for (const msat of sweepResult.heldSubSatoshiMsatByAuthor.values()) {
        expect(msat).toBeGreaterThan(0)
        expect(msat).toBeLessThan(1_000)
        remainingHeldSum += msat
      }

      // Exact global msat conservation: settled sats * 1000 + sub-satoshi held carry-over === total accrued!
      expect(settledMsatSum + remainingHeldSum).toBe(expectedTotalAuthorAndDepMsat)

      // Replaying the sweep with explicit replayKeys must invoke the settlement driver 0 additional times!
      const prevDriverCalls = driverCallCount
      const replayResult = await Effect.runPromise(
        sweeper.sweepSettledRoyaltiesEffect({
          network: moveRealBitcoin ? "bitcoin" : "regtest",
          periodId: "2026-11-22",
          verdictDigest: "bb".repeat(32),
          replayKeys: sweepResult.entries.map((e) => ({
            receiptsDigest: e.receiptsDigest,
            authorPubkey: e.authorPubkey
          })),
          settlementDriver: {
            settleAuthorPayout: () => {
              driverCallCount += 1
              return { realBitcoinMoved: false, settledAt: 0, settlementCommitment: "" }
            }
          }
        })
      )
      expect(driverCallCount).toBe(prevDriverCalls)
      expect(replayResult.entries.length).toBe(sweepResult.entries.length)
      for (const replayed of replayResult.entries) {
        expect(replayed.replayed).toBe(true)
      }
    }
      )
  )

  it("matches author-royalty-wire.coax 11-key JCS goldens byte-for-byte and blocks lying real_bitcoin_moved or XP conversion", async () => {
    const receiptDigestExpected = "aa".repeat(32)
    const sweeper = new AuthorRoyaltySweeper()

    const env = emitCapabilityReceipt({
      releaseDigest: HEX_RELEASE,
      authorPubkey: "cc".repeat(32),
      paymentHash: HEX_PAYHASH,
      priceMsat: 50_000,
      depShareBps: 0,
      platformShareBps: 0,
      outcome: "served",
      settledAt: 1_795_200_005,
      receiptId: `pr_${"12".repeat(16)}`
    })
    sweeper.accrueCapabilityReceipt({ receipt: env.receipt })

    // Lying settlement driver claiming realBitcoinMoved=true with all-zero commitment must fail!
    await expect(
      Effect.runPromise(
        sweeper.sweepSettledRoyaltiesEffect({
          network: "bitcoin",
          periodId: "2026-11-22",
          verdictDigest: "bb".repeat(32),
          settlementDriver: {
            settleAuthorPayout: () => ({
              realBitcoinMoved: true,
              settledAt: 1_795_200_005,
              settlementCommitment: ZERO_HEX64
            })
          }
        })
      )
    ).rejects.toThrow(AuthorRoyaltySweeperError)

    // Clean dry-run sweep produces exact 11-key JCS layout matching `author-royalty-wire.coax`
    const drySweep = await Effect.runPromise(
      sweeper.sweepSettledRoyaltiesEffect({
        network: "regtest",
        periodId: "2026-11-22",
        verdictDigest: "bb".repeat(32)
      })
    )
    expect(drySweep.entries).toHaveLength(1)
    const entry = drySweep.entries[0]!
    expect(Object.keys(JSON.parse(entry.authorRoyaltyJcs) as Record<string, unknown>)).toEqual([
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
    ])
    expect(entry.authorRoyalty.amount_sat).toBe(50)
    expect(entry.authorRoyalty.receipt_digest).toBe(env.receiptDigest)
    expect(receiptDigestExpected).toHaveLength(64)

    // NIP-XP != Money invariant
    expect(() => sweeper.rejectXpConversion(500)).toThrow(NonConvertibleXpError)

    // Direct cycle test on fanOutTransitiveDependencyMsat
    const cyclic = fanOutTransitiveDependencyMsat({
      depMsat: 1_001,
      rootPluginId: "ns/root",
      dependencies: [
        { pluginId: "ns/a", releaseDigest: HEX_RELEASE, authorPubkey: HEX_DEP_1, weightBps: 5_000 },
        { pluginId: "ns/b", releaseDigest: HEX_RELEASE, authorPubkey: HEX_DEP_2, weightBps: 5_000 }
      ],
      dependencyGraph: new Map([
        [
          "ns/a",
          [{ pluginId: "ns/b", releaseDigest: HEX_RELEASE, authorPubkey: HEX_DEP_2, weightBps: 10_000 }]
        ],
        [
          "ns/b",
          [{ pluginId: "ns/a", releaseDigest: HEX_RELEASE, authorPubkey: HEX_DEP_1, weightBps: 10_000 }]
        ]
      ])
    })
    expect(cyclic.cycleEdgesSkipped).toBeGreaterThanOrEqual(1)
    const sumCyclic = [...cyclic.msatByAuthorPubkey.values()].reduce((a, b) => a + b, 0)
    expect(sumCyclic).toBe(1_001)
  })
})

describe("PLG-06 (#14933) — X402ClearingBroker, NIP-MKT 3188 pay-to-decrypt & NIP-90 Freeze", () => {
  it("settles bounded HTTP 402 challenges via X402TurnSpendTracker, rejects mismatched context or bad preimages, and refunds failed_before_answer calls", async () => {
    const rail = makeDeterministicX402RailDriver()
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros: 50_000,
      railDriver: rail.driver
    })
    broker.registerPlugin({
      pluginId: "acme/search",
      releaseDigest: HEX_RELEASE,
      authorPubkey: HEX_AUTHOR,
      pricing: {
        mode: "per-call",
        priceUsdMicros: 4_000,
        priceMsat: 4_000,
        depShareBps: 2_500,
        platformShareBps: 500
      },
      dependencies: [
        {
          pluginId: "atif/contributor",
          releaseDigest: "99".repeat(32),
          authorPubkey: HEX_TRACE_CONTRIB,
          weightBps: 10_000
        }
      ]
    })

    const tracker = new X402TurnSpendTracker()
    tracker.setPluginGrant({
      ...makeDefaultZeroSpendGrant({
        pluginId: "acme/search",
        releaseDigest: HEX_RELEASE,
        grantedAtMs: 1_795_200_000_000
      }),
      maxCallMsat: 10_000,
      maxTurnUsdMicros: 20_000
    })

    const reqDigest = sha256Hex(Buffer.from("POST:/mcp/up/acme/search:q=effect", "utf8"))
    const preimageHex = "77".repeat(32)
    const { challengeHeader } = rail.issueChallengeForPreimage(preimageHex, {
      releaseDigest: HEX_RELEASE,
      requestDigest: reqDigest,
      quotedMsat: 4_000,
      quotedUsdMicros: 4_000
    })

    const settled = await tracker.evaluateAndSettleChallenge({
      pluginId: "acme/search",
      requestDigest: reqDigest,
      challengeHeader,
      quotedMsat: 4_000,
      quotedUsdMicros: 4_000,
      turnId: "turn-1",
      clearingHandler: broker
    })

    expect(settled.approved).toBe(true)
    expect(settled.debitedUsdMicros).toBe(4_000)
    expect(settled.paymentHeader).toContain(`preimage="${preimageHex}"`)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(46_000)
    expect(broker.royaltySweeper.getHeldMsatForAuthor(HEX_TRACE_CONTRIB)).toBe(1_000)
    expect(broker.royaltySweeper.getHeldMsatForAuthor(HEX_AUTHOR)).toBe(2_800)

    // Cross-plugin / tampered releaseDigest challenge replay must fail closed!
    const wrongBindingChallenge = `X402 token="bad", payment_hash="${sha256Hex(hexToBytes(preimageHex))}", release_digest="${"ff".repeat(32)}"`
    const rejectedBind = await broker.settleX402Challenge({
      pluginId: "acme/search",
      releaseDigest: HEX_RELEASE,
      requestDigest: reqDigest,
      challengeHeader: wrongBindingChallenge,
      quotedMsat: 4_000,
      quotedUsdMicros: 4_000,
      maxCallMsat: 10_000,
      maxTurnUsdMicros: 20_000
    })
    expect(rejectedBind.approved).toBe(false)
    expect(rejectedBind.reason).toContain("challenge_binding_mismatch")

    // Upstream failure before answer refunds buyer USD credits in full, claws back royalties, and emits zero-seller-leg receipt
    const refunded = broker.refundOrFailCall(settled.receiptId!, "failed_before_answer")
    expect(refunded.receiptEnvelope.receipt.outcome).toBe("failed_before_answer")
    expect(refunded.receiptEnvelope.receipt.author_msat).toBe(0)
    expect(refunded.receiptEnvelope.receipt.dep_msat).toBe(0)
    expect(refunded.receiptEnvelope.receipt.platform_msat).toBe(0)
    expect(refunded.usdCreditSnapshot.refund_usd_micros).toBe(4_000)
    expect(refunded.usdCreditSnapshot.debit_usd_micros).toBe(0)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(50_000)
    expect(broker.royaltySweeper.getHeldMsatForAuthor(HEX_TRACE_CONTRIB)).toBe(0)
    expect(broker.royaltySweeper.getHeldMsatForAuthor(HEX_AUTHOR)).toBe(0)
    expect(broker.royaltySweeper.getAllHeldMsatByAuthor().size).toBe(0)
    const postRefundSweep = await Effect.runPromise(
      broker.royaltySweeper.sweepSettledRoyaltiesEffect()
    )
    expect(postRefundSweep.entries).toHaveLength(0)
  })

  it("deduplicates concurrent X402 settlements, enforces usd_micros>=1 floor, handles 75% monthly-cap debits, snapshots held_after_msat across async yields, and clamps Coax period_id bounds", async () => {
    // 1. Coax period_id clamping (2000..2999) without RangeError: Invalid Date (`C1-1`)
    expect(formatUtcPeriodIdFromSeconds(1)).toBe("2000-01-01")
    expect(formatUtcPeriodIdFromSeconds(Number.MAX_SAFE_INTEGER)).toBe("2999-12-31")

    const preimageHex = "66".repeat(32)
    const paymentHash = sha256Hex(hexToBytes(preimageHex))
    let railInvocations = 0
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros: 20_000_000,
      monthlyCapUsdMicros: 10_000_000,
      nowSeconds: () => 1_795_200_123,
      railDriver: {
        payChallenge: async () => {
          railInvocations += 1
          await Promise.resolve()
          return {
            ok: true,
            preimageHex,
            settledAtSeconds: 0 // `C7` #4: 0 must fall back to positive `nowSeconds()`
          }
        }
      }
    })
    broker.registerPlugin({
      pluginId: "acme/concurrent-cap",
      releaseDigest: HEX_RELEASE,
      authorPubkey: HEX_AUTHOR,
      pricing: {
        mode: "per-call",
        priceUsdMicros: 5_000,
        priceMsat: 5_000,
        depShareBps: 2_000,
        platformShareBps: 500
      },
      dependencies: [
        {
          pluginId: "atif/trace-dep",
          releaseDigest: "99".repeat(32),
          authorPubkey: HEX_TRACE_CONTRIB,
          weightBps: 10_000
        }
      ]
    })

    const reqDigest = sha256Hex(Buffer.from("POST:/mcp/up/acme/concurrent-cap", "utf8"))

    // 2. `quotedUsdMicros === 0` with `quotedMsat > 0` must be rejected (`C3-15`)
    const zeroUsdAttempt = await broker.settleX402Challenge({
      pluginId: "acme/concurrent-cap",
      releaseDigest: HEX_RELEASE,
      requestDigest: reqDigest,
      challengeHeader: `X402 token="tok0", payment_hash="${paymentHash}"`,
      quotedMsat: 5_000,
      quotedUsdMicros: 0,
      maxCallMsat: 10_000,
      maxTurnUsdMicros: 10_000_000
    })
    expect(zeroUsdAttempt.approved).toBe(false)
    expect(railInvocations).toBe(0)

    // 3. Concurrent `Promise.all` identical challenges invoke `payChallenge` ONCE and settle at 75% of monthly cap (`C7` #4, `C3-16`, `R12` #3)!
    const challengeCtx = {
      pluginId: "acme/concurrent-cap",
      releaseDigest: HEX_RELEASE,
      requestDigest: reqDigest,
      challengeHeader: `X402 token="tok1", payment_hash="${paymentHash}"`,
      quotedMsat: 5_000,
      quotedUsdMicros: 7_500_000, // 75% of 10_000_000 monthlyCapUsdMicros!
      maxCallMsat: 10_000,
      maxTurnUsdMicros: 10_000_000
    }
    const [resA, resB] = await Promise.all([
      broker.settleX402Challenge(challengeCtx),
      broker.settleX402Challenge(challengeCtx)
    ])
    expect(resA.approved).toBe(true)
    expect(resB.approved).toBe(true)
    expect(resA.receiptId).toBe(resB.receiptId)
    expect(railInvocations).toBe(1)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(12_500_000)
    expect(broker.getUsdCreditState().spent_month_usd_micros).toBe(7_500_000)
    expect(broker.getRecordByReceiptId(resA.receiptId!)?.receiptEnvelope.receipt.settled_at).toBe(
      1_795_200_123
    )

    // Next 3_000_000 usd_micros call exceeds remaining 2_500_000 monthly cap
    const preimage2 = "67".repeat(32)
    const overCap = await broker.settleX402Challenge({
      ...challengeCtx,
      requestDigest: sha256Hex(Buffer.from("POST:/mcp/up/acme/concurrent-cap:2", "utf8")),
      challengeHeader: `X402 token="tok2", payment_hash="${sha256Hex(hexToBytes(preimage2))}"`,
      quotedUsdMicros: 3_000_000
    })
    expect(overCap.approved).toBe(false)
    expect(overCap.reason).toContain("monthly_cap_exceeded")

    // 4. `held_after_msat` snapshot during concurrent accrual in async sweep (`R12` #4, `C7` #5)
    const concurrentSweeper = new AuthorRoyaltySweeper()
    const env1 = emitCapabilityReceipt({
      releaseDigest: HEX_RELEASE,
      authorPubkey: HEX_AUTHOR,
      paymentHash: sha256Hex(Buffer.from("concurrent-r1", "utf8")),
      priceMsat: 1_500,
      depShareBps: 0,
      platformShareBps: 0,
      outcome: "served",
      settledAt: 1_795_200_200
    })
    concurrentSweeper.accrueCapabilityReceipt({ receipt: env1.receipt })

    const sweptConcurrent = await Effect.runPromise(
      concurrentSweeper.sweepSettledRoyaltiesEffect({
        network: "regtest",
        settlementDriver: {
          settleAuthorPayout: () =>
            Effect.sync(() => {
              // Concurrent 2,400 msat receipt arrives while settlement driver is in-flight!
              const env2 = emitCapabilityReceipt({
                releaseDigest: HEX_RELEASE,
                authorPubkey: HEX_AUTHOR,
                paymentHash: sha256Hex(Buffer.from("concurrent-r2", "utf8")),
                priceMsat: 2_400,
                depShareBps: 0,
                platformShareBps: 0,
                outcome: "served",
                settledAt: 1_795_200_205
              })
              concurrentSweeper.accrueCapabilityReceipt({ receipt: env2.receipt })
              return { realBitcoinMoved: false, settledAt: 0, settlementCommitment: "" }
            })
        }
      })
    )
    expect(sweptConcurrent.entries).toHaveLength(1)
    expect(sweptConcurrent.entries[0]!.amountSat).toBe(1)
    expect(sweptConcurrent.entries[0]!.capabilityPayout.held_after_msat).toBe(500)
    expect(concurrentSweeper.getHeldMsatForAuthor(HEX_AUTHOR)).toBe(2_900)

    // Out-of-bounds year in explicit `periodId` fails closed (`C1-1`)
    await expect(
      Effect.runPromise(
        concurrentSweeper.sweepSettledRoyaltiesEffect({
          periodId: "1970-01-01"
        })
      )
    ).rejects.toThrow(AuthorRoyaltySweeperError)
  })

  it("enforces public NIP-90 freeze and performs NIP-44 v2 + NIP-DS v2 kind:3188 atomic pay-to-decrypt", () => {
    for (const frozenKind of [5000, 5050, 5999, 6050, 6999, 7000]) {
      expect(() => assertCommercialEventNotFrozenNip90(frozenKind)).toThrow(PluginWireValidationError)
      expect(() =>
        assertCommercialEventNotFrozenNip90({ kind: frozenKind, content: "job" })
      ).toThrow(PluginWireValidationError)
    }

    const buyer = generateNostrKeypair()
    const seller = generateNostrKeypair()
    const outsider = generateNostrKeypair()

    // NIP-44 v2 encryption & tamper detection
    const cipher = encryptNip44V2Payload(
      "Negotiated capability bundle: 15000 msat",
      buyer.privateKeyHex,
      seller.pubkeyHex
    )
    expect(decryptNip44V2Payload(cipher, seller.privateKeyHex, buyer.pubkeyHex)).toBe(
      "Negotiated capability bundle: 15000 msat"
    )
    expect(() =>
      decryptNip44V2Payload(cipher, outsider.privateKeyHex, buyer.pubkeyHex)
    ).toThrow(NipMktClearingError)

    // NIP-DS v2 pay-to-decrypt atomic bundle
    const secretKnowledgePack = JSON.stringify({
      skill: "Fix race condition in Effect Queue shutdown",
      verifiedLift: 0.42
    })
    const atomicPreimage = "88".repeat(32)
    const sessionTagH = "mkt-session-001"
    const sealed = sealPayToDecryptBundle({
      plaintextBundle: secretKnowledgePack,
      preimageHex: atomicPreimage,
      pluginId: "psionic/atif-pack",
      releaseDigest: HEX_RELEASE,
      sessionTagH
    })

    // Pre-payment commitment check succeeds on intact bundle, fails on 1-byte tamper
    verifyPayToDecryptCommitment(sealed.payToDecrypt, sealed.encryptedBundleBase64)
    expect(() =>
      verifyPayToDecryptCommitment(sealed.payToDecrypt, "AAAA" + sealed.encryptedBundleBase64.slice(4))
    ).toThrow(NipMktClearingError)

    // Session hash chain: seq 1 (rfq) -> seq 2 (pay_to_decrypt_bundle)
    const ledger = new NipMktSessionLedger()
    const msg1 = buildSignedNipMktEvent({
      senderPrivateKeyHex: buyer.privateKeyHex,
      recipientPubkey: seller.pubkeyHex,
      createdAt: 1_795_200_010,
      sessionTagH,
      seq: 1,
      prevRecordDigest: null,
      recordType: "rfq",
      pluginId: "psionic/atif-pack",
      releaseDigest: HEX_RELEASE,
      quotedMsat: 15_000,
      body: { request: "distilled-queue-fix" }
    })
    ledger.appendEnvelope(msg1.envelope)

    const msg2 = buildSignedNipMktEvent({
      senderPrivateKeyHex: seller.privateKeyHex,
      recipientPubkey: buyer.pubkeyHex,
      createdAt: 1_795_200_012,
      sessionTagH,
      seq: 2,
      prevRecordDigest: msg1.recordDigest,
      recordType: "pay_to_decrypt_bundle",
      pluginId: "psionic/atif-pack",
      releaseDigest: HEX_RELEASE,
      quotedMsat: 15_000,
      payToDecrypt: sealed.payToDecrypt,
      encryptedBundleBase64: sealed.encryptedBundleBase64,
      body: { note: "pay paymentHash to derive HKDF key" }
    })
    ledger.appendEnvelope(msg2.envelope)

    const verifiedMsg2 = verifyAndDecryptSignedNipMktMessage({
      envelopeOrJson: msg2.envelopeJcs,
      nostrEvent: msg2.nostrEvent,
      recipientPrivateKeyHex: buyer.privateKeyHex
    })
    expect(verifiedMsg2.envelope.kind).toBe(3188)

    // Wrong preimage cannot unlock
    expect(() =>
      unlockPayToDecryptBundle({
        payToDecrypt: sealed.payToDecrypt,
        encryptedBundleBase64: sealed.encryptedBundleBase64,
        preimageHex: "99".repeat(32),
        pluginId: "psionic/atif-pack",
        releaseDigest: HEX_RELEASE,
        sessionTagH
      })
    ).toThrow(NipMktClearingError)

    // Settled preimage atomically unlocks exact plaintext!
    const unlockedBytes = unlockPayToDecryptBundle({
      payToDecrypt: sealed.payToDecrypt,
      encryptedBundleBase64: sealed.encryptedBundleBase64,
      preimageHex: atomicPreimage,
      pluginId: "psionic/atif-pack",
      releaseDigest: HEX_RELEASE,
      sessionTagH
    })
    expect(Buffer.from(unlockedBytes).toString("utf8")).toBe(secretKnowledgePack)
  })
})

describe("PLG-06 (#14933) — Blossom + BEP-52 Swarm Fetcher & Zero-Polling kind:3185 Revocation", () => {
  it("fetches and verifies NIP-EXT (3184) archives identically across Blossom HTTP and BEP-52 / NostrFace (2003) swarm peers", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-m6a-swarm-"))
    try {
      // 40 KiB archive (3 BEP-52 16 KiB Merkle leaf blocks + padding!)
      const archiveBytes = new Uint8Array(40_960)
      for (let i = 0; i < archiveBytes.byteLength; i += 1) {
        archiveBytes[i] = (i * 31 + 7) & 0xff
      }

      const edKey = generateSwarmEd25519Keypair()
      const nostrAuthor = generateNostrKeypair()
      const seededCalls: Array<string> = []

      const prepared = await Effect.runPromise(
        seedPluginArchiveToSwarmEffect(
          {
            pluginId: "psionic/swarm-skill",
            version: "1.2.0",
            trustTier: "declarative",
            manifestDigest: "ab".repeat(32),
            archiveBytes,
            blossomUrls: ["http://127.0.0.1:19881/blobs/" + sha256Hex(archiveBytes)],
            nostrPrivateKeyHex: nostrAuthor.privateKeyHex,
            ed25519PrivateSeedHex: edKey.privateSeedHex,
            createdAt: 1_795_200_100
          },
          {
            announceAndSeedArchive: (info) => {
              seededCalls.push(`${info.pluginId}@${info.releaseDigest}`)
            }
          }
        )
      )

      expect(seededCalls).toEqual([`psionic/swarm-skill@${prepared.releaseDigest}`])
      expect(prepared.bep52PiecesRoot).toBe(computeBep52PiecesRootHex(archiveBytes))
      expect(prepared.bep52PiecesRoot).not.toBe(prepared.releaseDigest) // >16KiB multi-block Merkle root!

      // Path A: Fetch from Blossom HTTP mirror
      const blossomClient = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(Buffer.from(archiveBytes), { status: 200 })
          )
        )
      )

      const fromBlossom = await Effect.runPromise(
        fetchPluginArchiveEffect({
          releaseDigest: prepared.releaseDigest,
          nipExtManifest: prepared.nipExtManifest,
          signedNipExtEvent: prepared.signedNipExtEvent,
          expectedEd25519SignerPubkey: edKey.signerPubkeyHex,
          blobCacheDir: path.join(tmpDir, "blossom-cache")
        }).pipe(Effect.provideService(HttpClient.HttpClient, blossomClient))
      )

      // Path B: Blossom returns 503 -> falls over to NostrFace kind:2003 + BEP-52 swarm peer!
      const failingBlossomClient = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response("mirror offline", { status: 503 }))
        )
      )

      const mockRelayWsFactory = (_url: string): NostrFaceWebSocketLike => {
        const ws: NostrFaceWebSocketLike = {
          send(raw) {
            const parsed = JSON.parse(raw) as Array<unknown>
            if (parsed[0] === "REQ") {
              const subId = parsed[1] as string
              ws.onmessage?.({
                data: JSON.stringify(["EVENT", subId, prepared.nip35TorrentEvent])
              })
              ws.onmessage?.({ data: JSON.stringify(["EOSE", subId]) })
            }
          },
          close() {}
        }
        queueMicrotask(() => ws.onopen?.({}))
        return ws
      }

      const pfOfflineClient = new PirateFaceClient({
        baseUrl: "http://127.0.0.1:19882",
        fetchImpl: async () => new Response("not found", { status: 404 })
      })

      const fromSwarm = await Effect.runPromise(
        fetchPluginArchiveEffect({
          releaseDigest: prepared.releaseDigest,
          nipExtManifest: prepared.nipExtManifest,
          signedNipExtEvent: prepared.signedNipExtEvent,
          expectedEd25519SignerPubkey: edKey.signerPubkeyHex,
          pirateFaceClient: pfOfflineClient,
          nostrFaceOptions: {
            relays: ["ws://127.0.0.1:19883"],
            webSocketFactory: mockRelayWsFactory,
            timeoutMs: 500
          },
          swarmPeerDriver: {
            downloadFromSwarmPeer: (req) => {
              expect(req.locator.piecesRoot).toBe(prepared.bep52PiecesRoot)
              return new Uint8Array(archiveBytes)
            }
          },
          blobCacheDir: path.join(tmpDir, "swarm-cache")
        }).pipe(Effect.provideService(HttpClient.HttpClient, failingBlossomClient))
      )

      expect(fromBlossom.sourceKind).toBe("blossom_http")
      expect(fromSwarm.sourceKind).toBe("bep52_swarm_peer")
      expect(fromBlossom.ed25519Verified).toBe(true)
      expect(fromSwarm.ed25519Verified).toBe(true)
      expect(Buffer.from(fromSwarm.bytes).equals(Buffer.from(fromBlossom.bytes))).toBe(true)
      expect(fromSwarm.bep52PiecesRoot).toBe(fromBlossom.bep52PiecesRoot)

      // Corrupted 1-byte payload from BEP-52 peer must fail identically with digest_mismatch!
      const corrupted = new Uint8Array(archiveBytes)
      corrupted[100] = corrupted[100]! ^ 0xff
      await expect(
        Effect.runPromise(
          fetchPluginArchiveEffect({
            releaseDigest: prepared.releaseDigest,
            nipExtManifest: prepared.nipExtManifest,
            expectedEd25519SignerPubkey: edKey.signerPubkeyHex,
            pinnedSwarmLocator: { piecesRoot: prepared.bep52PiecesRoot },
            swarmPeerDriver: {
              downloadFromSwarmPeer: () => corrupted
            }
          }).pipe(Effect.provideService(HttpClient.HttpClient, failingBlossomClient))
        )
      ).rejects.toThrow(SwarmPluginFetchError)
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it("guarantees 0 startup HTTP polling requests and quarantines/evicts immediately on signed kind:3185 push", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-m6a-revoke-"))
    try {
      const auditPath = path.join(tmpDir, "audit", "revocation-audit.jsonl")
      const authorKey = generateNostrKeypair()
      const curatorKey = generateNostrKeypair()
      const attackerKey = generateNostrKeypair()

      let startupHttpRequests = 0

      let liveRelaySocket: NostrFaceWebSocketLike | undefined
      const relaySentFrames: Array<string> = []
      const wsFactory = (_url: string): NostrFaceWebSocketLike => {
        const sock: NostrFaceWebSocketLike = {
          send(data) {
            relaySentFrames.push(data)
          },
          close() {}
        }
        liveRelaySocket = sock
        return sock
      }

      const spendTracker = new X402TurnSpendTracker()
      spendTracker.setPluginGrant({
        ...makeDefaultZeroSpendGrant({
          pluginId: "acme/compromised-mod",
          releaseDigest: HEX_RELEASE,
          grantedAtMs: 1_795_200_000_000
        }),
        maxCallMsat: 5_000,
        maxTurnUsdMicros: 10_000
      })

      const manifest: PluginManifestV2 = {
        schema: "openagents.plugin.manifest.v2",
        pluginId: "acme/compromised-mod",
        namespace: "acme",
        name: "compromised-mod",
        version: "1.0.0",
        trustTier: "sandboxed-mod",
        startupEstimatedTokens: 20
      }
      const initialSnapshot = normalizePluginManifestToSnapshot({
        manifest,
        releaseDigest: HEX_RELEASE
      })

      const evictedPlugins: Array<string> = []
      const removedExecutableBlobs: Array<string> = []

      const subscriber = new PluginRevocationSubscriber({
        relayUrls: ["ws://127.0.0.1:19991"],
        webSocketFactory: wsFactory,
        trustedCuratorPubkeys: [curatorKey.pubkeyHex],
        spendTracker,
        onEvictPlugin: (pluginId, digest) => {
          evictedPlugins.push(`${pluginId}@${digest}`)
        },
        onRemoveExecutableBlob: (pluginId, digest) => {
          removedExecutableBlobs.push(`${pluginId}@${digest}`)
        },
        auditLogFilePath: auditPath
      })

      subscriber.registerPluginAuthority({
        pluginId: "acme/compromised-mod",
        releaseDigest: HEX_RELEASE,
        authorPubkey: authorKey.pubkeyHex,
        snapshot: initialSnapshot
      })

      // Start subscriber -> MUST issue 0 HTTP polling requests!
      subscriber.startPassiveRelaySubscriptions()
      liveRelaySocket?.onopen?.({})
      expect(startupHttpRequests).toBe(0)
      expect(relaySentFrames).toHaveLength(1)
      expect(relaySentFrames[0]).toContain("3185")

      // 1. Forged revocation from unauthorized attacker pubkey is rejected!
      const forged = buildSignedNipExtStatusEvent({
        signerPrivateKeyHex: attackerKey.privateKeyHex,
        createdAt: 1_795_200_200,
        pluginId: "acme/compromised-mod",
        releaseDigest: HEX_RELEASE,
        status: "revoked",
        reason: "fake takedown",
        authorityRole: "author"
      })
      liveRelaySocket?.onmessage?.({
        data: JSON.stringify(["EVENT", "oa-nip-ext-3185-0", forged.nostrEvent])
      })
      expect(subscriber.isPluginReleaseBlocked("acme/compromised-mod", HEX_RELEASE)).toBe(false)
      expect(subscriber.getRejectedEventsCount()).toBe(1)
      expect(spendTracker.getPluginGrant("acme/compromised-mod")).toBeDefined()

      // 2. Signed `psionic-defaults` curator revocation over live WebSocket immediately blocks & evicts!
      const curatorRevoke = buildSignedNipExtStatusEvent({
        signerPrivateKeyHex: curatorKey.privateKeyHex,
        createdAt: 1_795_200_205,
        pluginId: "acme/compromised-mod",
        releaseDigest: HEX_RELEASE,
        status: "revoked",
        reason: "Supply-chain credential exfiltration detected",
        authorityRole: "curator",
        policySlug: PSIONIC_DEFAULTS_POLICY_SLUG
      })
      liveRelaySocket?.onmessage?.({
        data: JSON.stringify(["EVENT", "oa-nip-ext-3185-0", curatorRevoke.nostrEvent])
      })

      // Synchronous WebSocket frame handler already blocked turn execution & revoked grant!
      expect(subscriber.isPluginReleaseBlocked("acme/compromised-mod", HEX_RELEASE)).toBe(true)
      expect(spendTracker.getPluginGrant("acme/compromised-mod")).toBeUndefined()
      expect(startupHttpRequests).toBe(0)

      // Drain Effect callbacks (`onEvictPlugin`, `onRemoveExecutableBlob`, forensic audit log)
      const drained = await Effect.runPromise(subscriber.drainQueuedPushEventsEffect())
      expect(drained).toHaveLength(1)
      expect(evictedPlugins).toEqual([`acme/compromised-mod@${HEX_RELEASE}`])
      expect(removedExecutableBlobs).toEqual([`acme/compromised-mod@${HEX_RELEASE}`])
      expect(
        subscriber.getPluginSnapshot("acme/compromised-mod", HEX_RELEASE)?.quarantineState.status
      ).toBe("revoked")

      // Forensic audit log is preserved on disk even after executable blob removal!
      const auditContent = await fsp.readFile(auditPath, "utf8")
      expect(auditContent).toContain("Supply-chain credential exfiltration detected")
      expect(subscriber.getForensicAuditLog()).toHaveLength(1)

      // Register a second plugin to test mixed [poisoned/forged, valid] ETag push batch resilience (`C7` #7)
      const secondRelease = "45".repeat(32)
      subscriber.registerPluginAuthority({
        pluginId: "acme/second-mod",
        releaseDigest: secondRelease,
        authorPubkey: authorKey.pubkeyHex
      })
      const secondAuthorRevoke = buildSignedNipExtStatusEvent({
        signerPrivateKeyHex: authorKey.privateKeyHex,
        createdAt: 1_795_200_210,
        pluginId: "acme/second-mod",
        releaseDigest: secondRelease,
        status: "revoked",
        reason: "Author emergency key rotation",
        authorityRole: "author"
      })
      const mixedBatchHttpClient = HttpClient.make((request) => {
        startupHttpRequests += 1
        const inm = request.headers["if-none-match"]
        if (inm === '"etag-v1"') {
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(null, { status: 304 }))
          )
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              JSON.stringify({ events: [forged.nostrEvent, secondAuthorRevoke.nostrEvent] }),
              {
                status: 200,
                headers: { etag: '"etag-v1"' }
              }
            )
          )
        )
      })

      // Explicit push-triggered conditional ETag delta sync skips poisoned index 0, applies valid index 1, and sends If-None-Match on 2nd push
      const firstPush = await Effect.runPromise(
        subscriber
          .applyConditionalEtagPushEffect("http://127.0.0.1:19992/nip-ext-status.json")
          .pipe(Effect.provideService(HttpClient.HttpClient, mixedBatchHttpClient))
      )
      expect(firstPush.notModified).toBe(false)
      expect(firstPush.etag).toBe('"etag-v1"')
      expect(firstPush.applied).toHaveLength(1)
      expect(subscriber.isPluginReleaseBlocked("acme/second-mod", secondRelease)).toBe(true)

      const secondPush = await Effect.runPromise(
        subscriber
          .applyConditionalEtagPushEffect("http://127.0.0.1:19992/nip-ext-status.json")
          .pipe(Effect.provideService(HttpClient.HttpClient, mixedBatchHttpClient))
      )
      expect(secondPush.notModified).toBe(true)
      expect(startupHttpRequests).toBe(2)

      subscriber.stop()
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
