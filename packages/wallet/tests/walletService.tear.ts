/**
 * Effect 4 model-based concurrency test for `@openagentsinc/wallet` (`WalletService`).
 *
 * Exercises real Coax `#authority` WASM policy (`WalletPolicyWasmLive`), `WalletLedger`,
 * `Semaphore(1)` single-flight serialization, idempotency-key deduplication across
 * `WalletOutcomeUnknownError`, and daily spend caps under overlapping rounds and
 * deterministic Effect fiber scheduling (`EffectHostScheduler`).
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  WalletPolicy,
  WalletPolicyWasmLive,
  WalletService,
  makeFakeSparkDriver,
  makeInMemoryWalletLedgerLayer,
  makeWalletServiceLayer,
  type WalletPolicyShape,
  type WalletServiceShape
} from "../src/index.ts"

let cachedPolicyPromise: Promise<WalletPolicyShape> | undefined
const loadPolicyOnce = (): Promise<WalletPolicyShape> => {
  if (!cachedPolicyPromise) {
    cachedPolicyPromise = Effect.runPromise(
      Effect.gen(function* () {
        return yield* WalletPolicy
      }).pipe(Effect.provide(WalletPolicyWasmLive))
    )
  }
  return cachedPolicyPromise
}

const SPARK_DEST = "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk"
const INITIAL_BALANCE_SATS = 2_000
const FEE_SATS = 5
const DAILY_LIMIT_SATS = 700
const FEE_CAP_SATS = 50

export type WalletAction =
  | {
      readonly op: "pay"
      readonly key: string
      readonly amountSats: number
      readonly approved: boolean
      readonly fault: "none" | "unknown_completed" | "unknown_pending"
    }
  | { readonly op: "reconcile"; readonly key: string }

export type WalletReply =
  | {
      readonly op: "pay"
      readonly key: string
      readonly outcome: "settled" | "unknown" | "refused" | "not_sent"
      readonly amountSats?: number
      readonly verdict?: string
    }
  | {
      readonly op: "reconcile"
      readonly key: string
      readonly status: "completed" | "pending" | "failed" | "none"
    }

export interface WalletSnapshot {
  readonly balanceSats: number
  readonly maxConcurrentSends: number
  readonly dailySpentSats: number
  readonly receiptCount: number
}

interface WalletRef {
  settledKeys: Record<string, number>
  unknownKeys: Record<string, number>
}

class WalletServiceHarness {
  readonly sched: EffectHostScheduler
  private readonly bypassSemaphore: boolean
  private readonly fake: ReturnType<typeof makeFakeSparkDriver>
  private sharedDepsLayer!: Layer.Layer<
    | WalletPolicy
    | Layer.Success<ReturnType<typeof makeFakeSparkDriver>["layer"]>
    | Layer.Success<ReturnType<typeof makeInMemoryWalletLedgerLayer>>,
    never,
    never
  >
  private scope!: Scope.Closeable
  private wallet!: WalletServiceShape
  private lastDailySpentSats = 0
  private lastReceiptCount = 0

  constructor(seed: bigint, bypassSemaphore: boolean) {
    this.bypassSemaphore = bypassSemaphore
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 8,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_700_000_000_000
      }
    })
    this.fake = makeFakeSparkDriver({
      network: "bitcoin",
      initialBalanceSats: INITIAL_BALANCE_SATS,
      feeSats: FEE_SATS,
      sendDelayMs: 5
    })
  }

  async open(): Promise<void> {
    const self = this
    const policy = await loadPolicyOnce()
    self.sharedDepsLayer = Layer.mergeAll(
      Layer.succeed(WalletPolicy, policy),
      self.fake.layer,
      makeInMemoryWalletLedgerLayer()
    )
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
        const layer = makeWalletServiceLayer({
          defaultDailyLimitSats: DAILY_LIMIT_SATS
        }).pipe(Layer.provide(self.sharedDepsLayer))
        const ctx = yield* Layer.buildWithScope(layer, self.scope)
        self.wallet = ctx.mapUnsafe.get(WalletService.key) as WalletServiceShape
        yield* self.refreshCachedStats()
      })
    )
  }

  private refreshCachedStats(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      const status = yield* Effect.orDie(self.wallet.status())
      const receipts = yield* self.wallet.listReceipts()
      self.lastDailySpentSats = status.dailySpentSats
      self.lastReceiptCount = receipts.length
    })
  }

  private getServiceForCall(): Effect.Effect<WalletServiceShape> {
    const self = this
    if (!self.bypassSemaphore) {
      return Effect.succeed(self.wallet)
    }
    // Planted bug harness: build an isolated WalletService (separate Semaphore) over the
    // same shared driver + ledger, simulating missing single-flight serialization.
    return Effect.gen(function* () {
      const layer = makeWalletServiceLayer({
        defaultDailyLimitSats: DAILY_LIMIT_SATS
      }).pipe(Layer.provide(self.sharedDepsLayer))
      const ctx = yield* Layer.buildWithScope(layer, self.scope)
      return ctx.mapUnsafe.get(WalletService.key) as WalletServiceShape
    })
  }

  act(action: WalletAction): Promise<WalletReply> {
    const self = this
    if (action.op === "reconcile") {
      return self.sched.run(
        labelTask(
          `wallet:reconcile:${action.key}`,
          Effect.gen(function* () {
            const res = yield* self.wallet.reconcileUnknown(action.key)
            yield* self.refreshCachedStats()
            return {
              op: "reconcile" as const,
              key: action.key,
              status: res.status
            }
          })
        )
      )
    }

    return self.sched.run(
      labelTask(
        `wallet:pay:${action.key}`,
        Effect.gen(function* () {
          const svc = yield* self.getServiceForCall()
          if (action.fault === "unknown_completed") {
            self.fake.controller.setFailSendWith("unknown")
            self.fake.controller.setResolveUnknownAs("completed")
          } else if (action.fault === "unknown_pending") {
            self.fake.controller.setFailSendWith("unknown")
            self.fake.controller.setResolveUnknownAs("pending")
          } else {
            self.fake.controller.setFailSendWith("none")
          }

          const res = yield* Effect.result(
            svc.pay({
              destination: SPARK_DEST,
              amountSats: action.amountSats,
              feeCapSats: FEE_CAP_SATS,
              dailyLimitSats: DAILY_LIMIT_SATS,
              idempotencyKey: action.key,
              approved: action.approved
            })
          )
          yield* self.refreshCachedStats()

          if (res._tag === "Success") {
            return {
              op: "pay" as const,
              key: action.key,
              outcome: "settled" as const,
              amountSats: res.success.amountSats
            }
          }
          if (res.failure._tag === "WalletOutcomeUnknownError") {
            return { op: "pay" as const, key: action.key, outcome: "unknown" as const }
          }
          if (res.failure._tag === "WalletPolicyRefusedError") {
            return {
              op: "pay" as const,
              key: action.key,
              outcome: "refused" as const,
              verdict: res.failure.verdict
            }
          }
          return { op: "pay" as const, key: action.key, outcome: "not_sent" as const }
        })
      )
    )
  }

  observe(): WalletSnapshot {
    return {
      balanceSats: this.fake.controller.currentBalanceSats(),
      maxConcurrentSends: this.fake.controller.maxConcurrentSends(),
      dailySpentSats: this.lastDailySpentSats,
      receiptCount: this.lastReceiptCount
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const walletHost = host<WalletServiceHarness, WalletAction, WalletReply, WalletSnapshot>({
  open: async (ctx) => {
    const h = new WalletServiceHarness(ctx.seed, ctx.bug === "bypass-semaphore")
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<WalletAction, WalletRef, { wallet: typeof walletHost }>({
  id: "wallet-service",
  description: "WalletService Semaphore(1) serialization, Coax policy caps, and Pay.unknown idempotency",
  bug: "bypass-semaphore",
  maxSteps: 10,
  concurrency: 2,
  hosts: { wallet: walletHost },

  state: () => ({
    settledKeys: {},
    unknownKeys: {}
  }),

  choices(): Choice<WalletAction>[] {
    return [
      choice<WalletAction>({ op: "pay", key: "k0", amountSats: 200, approved: true, fault: "none" }, 3),
      choice<WalletAction>({ op: "pay", key: "k1", amountSats: 250, approved: true, fault: "none" }, 3),
      choice<WalletAction>({ op: "pay", key: "k2", amountSats: 300, approved: true, fault: "none" }, 2),
      choice<WalletAction>(
        { op: "pay", key: "k3", amountSats: 150, approved: true, fault: "unknown_completed" },
        2
      ),
      choice<WalletAction>({ op: "pay", key: "k4", amountSats: 100, approved: false, fault: "none" }, 2),
      choice<WalletAction>({ op: "reconcile", key: "k3" }, 2)
    ]
  },

  act(w, action) {
    w.hosts.wallet.send(action)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as WalletReply
    if (sent.action.op === "pay" && reply.op === "pay") {
      if (!sent.action.approved && !(sent.action.key in w.state.unknownKeys)) {
        expect(reply.outcome, "unapproved-refused").toEqual("refused")
        assert(
          reply.verdict === "needs_approval" || reply.verdict === "over_daily_limit",
          "unapproved-verdict",
          `expected needs_approval or over_daily_limit, got ${String(reply.verdict)}`
        )
      }
      if (reply.outcome === "settled") {
        if (sent.action.key in w.state.unknownKeys) {
          delete w.state.unknownKeys[sent.action.key]
        }
        w.state.settledKeys[sent.action.key] = reply.amountSats ?? sent.action.amountSats
      } else if (reply.outcome === "unknown") {
        w.state.unknownKeys[sent.action.key] = sent.action.amountSats
      }
    } else if (sent.action.op === "reconcile" && reply.op === "reconcile") {
      if (reply.status === "completed" && sent.action.key in w.state.unknownKeys) {
        w.state.settledKeys[sent.action.key] = w.state.unknownKeys[sent.action.key]!
        delete w.state.unknownKeys[sent.action.key]
      }
    }
  },

  check(w) {
    const snap = w.snapshots.wallet
    assert(
      snap.maxConcurrentSends <= 1,
      "single-flight-semaphore",
      `expected maxConcurrentSends <= 1, got ${snap.maxConcurrentSends}`
    )
    assert(
      snap.balanceSats >= 0,
      "balance-non-negative",
      `balance went negative: ${snap.balanceSats}`
    )
    assert(
      snap.dailySpentSats <= DAILY_LIMIT_SATS,
      "daily-limit-respected",
      `dailySpentSats ${snap.dailySpentSats} exceeded limit ${DAILY_LIMIT_SATS}`
    )
  }
})
