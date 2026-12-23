/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `@openagentsinc/wallet` `createSparkWalletClient` + `SpendPolicy`.
 *
 * Exercises overlapping concurrent rounds (`concurrency: 2`) of:
 * - fee-inclusive agentic sends (`amountSats + feeSats`)
 * - quote pinning (`maxApprovedFeeSats` / `maxApprovedTotalSats`)
 * - ambiguous transport failures (`WalletOutcomeUnknownError`) recording `pending_unknown` reservations
 * - idempotent retries reconciling `pending_unknown` reservations without double-counting
 * - rolling 24-hour virtual clock rollovers
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type * as BreezSdkTypes from "@breeztech/breez-sdk-spark"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  computeSpentLast24hSats,
  createSparkWalletClient,
  readWalletPolicyFileSync,
  type BreezSdkModule,
  type SparkWalletApi
} from "../src/index.ts"

const FIXED_MNEMONIC =
  "leader monkey parrot ring guide accident before fence cannon height naive bean"

const DAILY_LIMIT_SATS = 5_000
const MAX_SINGLE_SATS = 3_000
const AUTO_APPROVE_MAX_SATS = 2_000
const START_MS = 1_750_000_000_000
const DAY_MS = 24 * 60 * 60 * 1000

export type WalletAction =
  | {
      readonly op: "send"
      readonly amountSats: number
      readonly feeSats: number
      readonly idempotencyKey: string
      readonly maxApprovedFeeSats?: number | undefined
      readonly forceAmbiguous?: boolean | undefined
    }
  | {
      readonly op: "retryAmbiguous"
      readonly idempotencyKey: string
      readonly amountSats: number
      readonly feeSats: number
    }
  | {
      readonly op: "advanceMs"
      readonly ms: number
    }

export interface WalletReply {
  readonly op: WalletAction["op"]
  readonly outcome: "ok" | "policy_rejected" | "quote_exceeded" | "outcome_unknown" | "advanced"
  readonly effectiveKey?: string | undefined
  readonly broadcastHappened?: boolean | undefined
  readonly spentLast24hSats?: number | undefined
}

export interface WalletSnapshot {
  readonly nowMs: number
  readonly spentLast24hSats: number
  readonly rollingWindowRealBroadcastSats: number
  readonly duplicateIdempotencyViolations: number
  readonly quotePinBroadcastViolations: number
  readonly maxSingleSendViolations: number
  readonly settledCount: number
  readonly pendingUnknownCount: number
}

interface WalletModelState {
  seq: number
  pendingAmbiguous: Array<{
    readonly idempotencyKey: string
    readonly amountSats: number
    readonly feeSats: number
  }>
}

interface BroadcastEntry {
  readonly idempotencyKey: string
  readonly totalSats: number
  readonly timestampMs: number
}

class WalletTearHarness {
  readonly sched: EffectHostScheduler
  private readonly walletDir: string
  private readonly bypassSemaphoreBug: boolean
  private nowMs = START_MS
  private readonly client: SparkWalletApi
  private readonly sdkModule: BreezSdkModule
  private balanceSats = 100_000
  private callSeq = 0
  private readonly ambiguousKeys = new Set<string>()
  private readonly broadcastsByIdem = new Map<string, BroadcastEntry>()
  private quotePinBroadcastViolations = 0
  private maxSingleSendViolations = 0

  constructor(seed: bigint, bypassSemaphoreBug: boolean) {
    this.bypassSemaphoreBug = bypassSemaphoreBug
    this.walletDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-tear-"))
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: START_MS
      }
    })

    const self = this
    const dummyBolt11Details = (bolt11: string): BreezSdkTypes.Bolt11InvoiceDetails => ({
      description: "tear invoice",
      expiry: 3600,
      invoice: { bolt11, source: {} },
      minFinalCltvExpiryDelta: 18,
      network: "bitcoin",
      payeePubkey: "02" + "1".repeat(64),
      paymentHash: "b".repeat(64),
      paymentSecret: "c".repeat(64),
      routingHints: [],
      timestamp: Math.floor(self.nowMs / 1000)
    })

    this.sdkModule = {
      defaultConfig: (network) => ({
        network,
        syncIntervalSecs: 60,
        preferSparkOverLightning: false,
        exitChainAutoFetchEnabled: false,
        useDefaultExternalInputParsers: false,
        privateEnabledDefault: false,
        leafOptimizationConfig: { autoEnabled: true, multiplicity: 1 },
        tokenOptimizationConfig: { autoEnabled: false, targetOutputCount: 1, minOutputsThreshold: 10 },
        maxConcurrentClaims: 4,
        backgroundTasksEnabled: false
      }),
      connect: async () => ({
        getInfo: async () => ({
          identityPubkey: "02" + "a".repeat(64),
          balanceSats: self.balanceSats,
          tokenBalances: new Map(),
          recoverableFundsSats: 0
        }),
        syncWallet: async () => ({}),
        receivePayment: async () => ({ paymentRequest: "sp1pgss88tear", fee: 0n }),
        parse: async (input) => ({
          type: "bolt11Invoice",
          ...dummyBolt11Details(input)
        }),
        prepareSendPayment: async (req) => {
          const rawInput = req.paymentRequest.type === "input" ? req.paymentRequest.input : ""
          await Promise.resolve()
          const match = /fee=(\d+)/.exec(rawInput)
          const feeSats = match ? Number(match[1]) : 100
          return {
            paymentMethod: {
              type: "bolt11Invoice",
              invoiceDetails: dummyBolt11Details(rawInput),
              lightningFeeSats: feeSats
            },
            amount: req.amount ?? 1_000n,
            feePolicy: "feesExcluded"
          }
        },
        sendPayment: async (req) => {
          // Pause 1ms on EffectHostScheduler's virtual clock so concurrent fibers interleave
          // while broadcast is in flight (blocked by Semaphore in fixed mode, racing in planted-bug mode).
          await new Promise<void>((resolve) => {
            self.sched.runtime.fork(
              Effect.sleep("1 millis").pipe(Effect.andThen(Effect.sync(() => resolve())))
            )
          })
          const amt = Number(req.prepareResponse.amount)
          const fee =
            req.prepareResponse.paymentMethod.type === "bolt11Invoice"
              ? req.prepareResponse.paymentMethod.lightningFeeSats
              : 0
          const idem = req.idempotencyKey ?? `auto_${self.broadcastsByIdem.size + 1}`

          if (!self.broadcastsByIdem.has(idem)) {
            self.broadcastsByIdem.set(idem, {
              idempotencyKey: idem,
              totalSats: amt + fee,
              timestampMs: self.nowMs
            })
            self.balanceSats = Math.max(0, self.balanceSats - amt - fee)
          }

          if (self.ambiguousKeys.has(idem)) {
            self.ambiguousKeys.delete(idem)
            throw Object.assign(new Error("Simulated network drop"), { kind: "networkError" })
          }

          return {
            payment: {
              id: `pay_${idem}`,
              paymentType: "send",
              status: "completed",
              amount: BigInt(amt),
              fees: BigInt(fee),
              timestamp: Math.floor(self.nowMs / 1000),
              method: "lightning"
            }
          }
        },
        prepareLnurlPay: async () => {
          throw new Error("unused in tear model")
        },
        lnurlPay: async () => {
          throw new Error("unused in tear model")
        },
        listPayments: async () => ({ payments: [] }),
        listUnclaimedDeposits: async () => ({ deposits: [] }),
        claimDeposit: async () => ({ outcome: { type: "submitted" } }),
        disconnect: async () => {}
      })
    }

    this.client = this.makeClient()
    this.client.updatePolicy({
      autoApproveMaxSats: AUTO_APPROVE_MAX_SATS,
      maxSingleSendSats: MAX_SINGLE_SATS,
      dailySpendLimitSats: DAILY_LIMIT_SATS,
      allowOnchainWithdraw: false
    })
  }

  private makeClient(): SparkWalletApi {
    return createSparkWalletClient({
      walletDir: this.walletDir,
      allowKeychain: false,
      env: { OA_WALLET_MNEMONIC: FIXED_MNEMONIC },
      now: () => this.nowMs,
      loadSdkModule: async () => this.sdkModule
    })
  }

  async act(action: WalletAction): Promise<WalletReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `wallet:${action.op}`,
        Effect.gen(function* () {
          if (action.op === "advanceMs") {
            self.nowMs += action.ms
            return { op: "advanceMs" as const, outcome: "advanced" as const }
          }

          // When the harness-only planted bug is active, create a separate client per send
          // so concurrent fibers bypass the shared Effect Semaphore and race policy.json.
          const targetClient = self.bypassSemaphoreBug ? self.makeClient() : self.client

          // Assign a unique per-invocation key for new sends (two concurrent choices in one
          // round share `w.state.seq`), while preserving the exact key on `retryAmbiguous`.
          const effectiveKey =
            action.op === "send"
              ? `${action.idempotencyKey}_c${++self.callSeq}`
              : action.idempotencyKey

          const amountSats = action.amountSats
          const feeSats = action.feeSats
          const maxApprovedFeeSats = action.op === "send" ? action.maxApprovedFeeSats : undefined

          if (action.op === "send" && action.forceAmbiguous) {
            self.ambiguousKeys.add(effectiveKey)
          }

          const dest = `lnbc${amountSats}n1p0tear?fee=${feeSats}&id=${effectiveKey}`
          const exit = yield* Effect.exit(
            targetClient.send({
              destination: dest,
              amountSats,
              idempotencyKey: effectiveKey,
              ...(maxApprovedFeeSats !== undefined ? { maxApprovedFeeSats } : {}),
              source: "agent_tool"
            })
          )

          const broadcastHappened = self.broadcastsByIdem.has(effectiveKey)
          const policyFile = readWalletPolicyFileSync(self.client.paths.policyPath)
          const spentLast24hSats = computeSpentLast24hSats(
            policyFile.ledger,
            self.nowMs,
            "agent_tool"
          )

          if (maxApprovedFeeSats !== undefined && feeSats > maxApprovedFeeSats && broadcastHappened) {
            self.quotePinBroadcastViolations += 1
          }

          if (Exit.isSuccess(exit)) {
            if (amountSats + feeSats > MAX_SINGLE_SATS) {
              self.maxSingleSendViolations += 1
            }
            return {
              op: action.op,
              outcome: "ok" as const,
              effectiveKey,
              broadcastHappened,
              spentLast24hSats
            }
          }

          const err = Cause.squash(exit.cause) as { _tag?: string; code?: string }
          if (err._tag === "WalletOutcomeUnknownError") {
            return {
              op: action.op,
              outcome: "outcome_unknown" as const,
              effectiveKey,
              broadcastHappened,
              spentLast24hSats
            }
          }
          if (err._tag === "WalletPolicyError" && err.code === "quote_exceeded") {
            return {
              op: action.op,
              outcome: "quote_exceeded" as const,
              effectiveKey,
              broadcastHappened,
              spentLast24hSats
            }
          }
          return {
            op: action.op,
            outcome: "policy_rejected" as const,
            effectiveKey,
            broadcastHappened,
            spentLast24hSats
          }
        })
      )
    )
  }

  observe(): WalletSnapshot {
    const policyFile = readWalletPolicyFileSync(this.client.paths.policyPath)
    const spentLast24hSats = computeSpentLast24hSats(policyFile.ledger, this.nowMs, "agent_tool")
    const cutoff = this.nowMs - DAY_MS
    let rollingWindowRealBroadcastSats = 0
    for (const b of this.broadcastsByIdem.values()) {
      if (b.timestampMs >= cutoff) {
        rollingWindowRealBroadcastSats += b.totalSats
      }
    }
    const seenIds = new Set<string>()
    let duplicateIdempotencyViolations = 0
    let settledCount = 0
    let pendingUnknownCount = 0
    for (const entry of policyFile.ledger) {
      if (seenIds.has(entry.idempotencyUuid)) {
        duplicateIdempotencyViolations += 1
      }
      seenIds.add(entry.idempotencyUuid)
      if (entry.status === "pending_unknown") pendingUnknownCount += 1
      else settledCount += 1
    }
    return {
      nowMs: this.nowMs,
      spentLast24hSats,
      rollingWindowRealBroadcastSats,
      duplicateIdempotencyViolations,
      quotePinBroadcastViolations: this.quotePinBroadcastViolations,
      maxSingleSendViolations: this.maxSingleSendViolations,
      settledCount,
      pendingUnknownCount
    }
  }

  close(): void {
    fs.rmSync(this.walletDir, { recursive: true, force: true })
  }
}

const walletHost = host<WalletTearHarness, WalletAction, WalletReply, WalletSnapshot>({
  open: (ctx) => new WalletTearHarness(ctx.seed, ctx.bug === "unserialized-send-race"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close(),
  scheduler: (app) => app.sched
})

export default test<WalletAction, WalletModelState, { wallet: typeof walletHost }>({
  id: "wallet-spend-policy-and-concurrency",
  description:
    "SparkWallet concurrent send serialization, fee-inclusive daily/single caps, quote pinning, ambiguous outcome reservations, and 24h rolling window",
  bug: "unserialized-send-race",
  maxSteps: 14,
  concurrency: 2,
  hosts: { wallet: walletHost },

  state: () => ({ seq: 1, pendingAmbiguous: [] }),

  choices(w): Choice<WalletAction>[] {
    const seq = w.state.seq
    const out: Choice<WalletAction>[] = [
      // Typical sends that compete for the 5,000 sat 24h cap (2,500 + 200 = 2,700 -> two concurrent MUST NOT both pass!)
      choice(
        {
          op: "send",
          amountSats: 2_500,
          feeSats: 200,
          idempotencyKey: `ik_${seq}`
        },
        6
      ),
      // Fee pushes total over MAX_SINGLE_SATS (2,900 + 200 = 3,100 > 3,000) -> must be rejected
      choice(
        {
          op: "send",
          amountSats: 2_900,
          feeSats: 200,
          idempotencyKey: `ik_${seq}`
        },
        2
      ),
      // Quote pinning violation (fee 400 > maxApprovedFeeSats 100) -> must reject before broadcast
      choice(
        {
          op: "send",
          amountSats: 1_000,
          feeSats: 400,
          maxApprovedFeeSats: 100,
          idempotencyKey: `ik_${seq}`
        },
        2
      ),
      // Ambiguous transport drop -> records pending_unknown reservation counting against daily cap
      choice(
        {
          op: "send",
          amountSats: 2_000,
          feeSats: 150,
          forceAmbiguous: true,
          idempotencyKey: `ik_ambig_${seq}`
        },
        3
      ),
      // Advance clock past 24h rolling window
      choice({ op: "advanceMs", ms: 25 * 60 * 60 * 1000 }, 2)
    ]

    if (w.state.pendingAmbiguous.length > 0) {
      const target = w.state.pendingAmbiguous[0]!
      out.push(
        choice(
          {
            op: "retryAmbiguous",
            idempotencyKey: target.idempotencyKey,
            amountSats: target.amountSats,
            feeSats: target.feeSats
          },
          4
        )
      )
    }

    return out
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.wallet.send(action)
  },

  reply(w, sent, rawReply) {
    const rep = rawReply as WalletReply
    if (sent.action.op === "send") {
      if (
        sent.action.maxApprovedFeeSats !== undefined &&
        sent.action.feeSats > sent.action.maxApprovedFeeSats
      ) {
        expect(
          rep.outcome === "quote_exceeded" || rep.outcome === "policy_rejected",
          "quote-pin-rejects-fee-spike"
        ).toEqual(true)
        expect(rep.broadcastHappened, "quote-pin-blocks-broadcast").toEqual(false)
      }
      if (sent.action.amountSats + sent.action.feeSats > MAX_SINGLE_SATS) {
        expect(rep.broadcastHappened, "fee-inclusive-single-cap-blocks-broadcast").toEqual(false)
      }
      if (rep.outcome === "outcome_unknown" && rep.effectiveKey) {
        w.state.pendingAmbiguous = [
          ...w.state.pendingAmbiguous.filter((item) => item.idempotencyKey !== rep.effectiveKey),
          {
            idempotencyKey: rep.effectiveKey,
            amountSats: sent.action.amountSats,
            feeSats: sent.action.feeSats
          }
        ]
      }
    } else if (sent.action.op === "retryAmbiguous" && rep.outcome === "ok") {
      const reconciledKey = sent.action.idempotencyKey
      w.state.pendingAmbiguous = w.state.pendingAmbiguous.filter(
        (item) => item.idempotencyKey !== reconciledKey
      )
    }
  },

  check(w) {
    const snap = w.snapshots.wallet
    expect(snap.duplicateIdempotencyViolations, "unique-idempotency-ledger-entries").toEqual(0)
    expect(snap.quotePinBroadcastViolations, "quote-pin-never-broadcasts").toEqual(0)
    expect(snap.maxSingleSendViolations, "fee-inclusive-max-single-cap").toEqual(0)
    assert(
      snap.spentLast24hSats <= DAILY_LIMIT_SATS,
      "ledger-rolling-24h-cap",
      `ledger spentLast24hSats (${snap.spentLast24hSats}) exceeded daily limit (${DAILY_LIMIT_SATS})`
    )
    assert(
      snap.rollingWindowRealBroadcastSats <= DAILY_LIMIT_SATS,
      "broadcast-rolling-24h-cap",
      `real broadcast sats in 24h window (${snap.rollingWindowRealBroadcastSats}) exceeded daily limit (${DAILY_LIMIT_SATS})`
    )
  }
})
