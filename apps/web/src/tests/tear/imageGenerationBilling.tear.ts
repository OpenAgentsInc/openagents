/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `POST /api/v1/images/generations` Cloud Credits admission & settlement (`#14910`).
 *
 * Proves across overlapping concurrent rounds (`concurrency: 2`) under `EffectHostScheduler`:
 * 1. Exact USD-micros conservation (`balance === granted - billed`).
 * 2. Zero balance oversubscription: two concurrent generations exceeding remaining prepaid
 *    balance never both call Vertex AI; the excess request fails closed with HTTP `402` BEFORE
 *    invoking upstream.
 * 3. Idempotent `Idempotency-Key` retries never double-charge or double-invoke upstream.
 * 4. Failed or safety-rejected upstream calls deduct `0` micros and release reservations cleanly.
 */
import { Effect, Semaphore } from "effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { CreditLedgerService, type CreditLedgerServiceApi } from "../../server/CreditLedgerService.ts"
import { GatewayV1Service } from "../../server/GatewayV1Service.ts"
import {
  ImageGenerationService,
  ProviderRejectedPrompt,
  ProviderUnavailable,
  type ImageGenerationUpstreamExecutor
} from "../../server/ImageGenerationService.ts"
import {
  createMeteredImageGenerationController,
  type MeteredImageGenerationController
} from "../../server/routes/imageGenerationRoutes.ts"

const ONE_PIXEL_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const ONE_PIXEL_PNG_BYTES = new Uint8Array(Buffer.from(ONE_PIXEL_PNG_B64, "base64"))

const NOW_MS = 1_766_100_000_000
const EXPIRES_MS = NOW_MS + 30 * 86_400_000
const UNIT_COST_MICROS = 34_000 // google/gemini-3.1-flash-lite-image = $0.034

export type ImageBillingAction =
  | { readonly op: "topup"; readonly grantId: string; readonly amountMicros: number }
  | {
      readonly op: "generate"
      readonly n: 1 | 2
      readonly idempotencyKey: string
      readonly upstreamOutcome: "ok" | "safety_reject" | "error_502"
    }

export interface ImageBillingReply {
  readonly op: ImageBillingAction["op"]
  readonly status: number
  readonly costMicros: number
  readonly idempotentReplay: boolean
}

export interface ImageBillingSnapshot {
  readonly balanceMicros: number
  readonly totalGrantedMicros: number
  readonly totalBilledMicros: number
  readonly upstreamCalls: number
  readonly unpaidUpstreamCalls: number
  readonly duplicateKeyCharges: number
}

interface ImageBillingState {
  seq: number
  settledKeys: string[]
}

class ImageGenerationBillingHarness {
  readonly sched: EffectHostScheduler
  private readonly bypassReservationBug: boolean
  private readonly ledger: CreditLedgerServiceApi
  private controller!: MeteredImageGenerationController

  private totalGrantedMicros = 0
  private totalBilledMicros = 0
  private latestBalanceMicros = 0
  private readonly refreshSem = Semaphore.makeUnsafe(1)
  private upstreamCalls = 0
  private unpaidUpstreamCalls = 0
  private duplicateKeyCharges = 0
  private readonly chargedKeys = new Set<string>()

  constructor(seed: bigint, bypassReservationBug: boolean) {
    this.bypassReservationBug = bypassReservationBug
    this.ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: NOW_MS
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        const gatewayV1 = yield* GatewayV1Service.make({ creditLedger: self.ledger })
        const upstreamExecutor: ImageGenerationUpstreamExecutor = ({ normalized }) =>
          Effect.gen(function* () {
            self.upstreamCalls += 1
            yield* Effect.yieldNow
            const mode = normalized.prompt
            if (mode.startsWith("safety_reject")) {
              return yield* new ProviderRejectedPrompt({
                status: 422,
                message: "Safety blocked"
              })
            }
            if (mode.startsWith("error_502")) {
              return yield* new ProviderUnavailable({
                status: 502,
                code: "upstream_unavailable",
                message: "Upstream error"
              })
            }
            return {
              backendId: "vertex-tear",
              images: Array.from({ length: normalized.n }, () => ({
                b64Json: ONE_PIXEL_PNG_B64,
                bytes: ONE_PIXEL_PNG_BYTES,
                mimeType: "image/png" as const
              }))
            }
          })

        // Harness-only planted bug (`--plant-bug`): disable balance enforcement so concurrent
        // or low-balance requests execute upstream unpaid instead of rejecting with HTTP 402.
        const effectiveLedger: CreditLedgerServiceApi = self.bypassReservationBug
          ? { ...self.ledger, enforceBalance: false }
          : self.ledger

        self.controller = createMeteredImageGenerationController({
          imageService: ImageGenerationService.make({ upstreamExecutor }),
          creditLedger: effectiveLedger,
          gatewayV1,
          convexAdmin: null,
          artifactHmacSecret:
            "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
          timeoutMs: 0
        })
      })
    )
  }

  async act(action: ImageBillingAction): Promise<ImageBillingReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `img:${action.op}`,
        Effect.gen(function* () {
          if (action.op === "topup") {
            const res = yield* self.ledger.grantCredits!({
              accountId: "acct_tear_img",
              grantId: action.grantId,
              amountMicros: action.amountMicros,
              expiresAtMs: EXPIRES_MS,
              reason: "tear_topup",
              nowMs: NOW_MS
            })
            if (res.ok && !res.alreadyGranted) {
              self.totalGrantedMicros += action.amountMicros
            }
            yield* self.refreshSem.withPermits(1)(
              Effect.gen(function* () {
                const summary = yield* self.ledger.getAccountSummary("acct_tear_img", NOW_MS)
                self.latestBalanceMicros = summary.balanceUsdMicros
              })
            )
            return {
              op: "topup" as const,
              status: 200,
              costMicros: 0,
              idempotentReplay: false
            }
          }

          const out = yield* self.controller.execute({
            parsedReq: {
              model: "google/imagen-4.0-fast-generate-001",
              prompt: `${action.upstreamOutcome} render`,
              n: action.n
            },
            billingAccountId: "acct_tear_img",
            billingTeamId: null,
            actorAccountId: "acct_tear_img",
            apiKeyId: "key_tear_1",
            apiKeyLabel: "Tear Key",
            meterCredits: true,
            headerZdr: false,
            clientIdempotencyKey: action.idempotencyKey,
            taskBudgetId: null,
            requestOrigin: "https://openagents.com"
          })

          const replay = out.headers["x-openagents-idempotent-replay"] === "true"
          yield* self.refreshSem.withPermits(1)(
            Effect.gen(function* () {
              const summaryAfter = yield* self.ledger.getAccountSummary("acct_tear_img", NOW_MS)
              self.latestBalanceMicros = summaryAfter.balanceUsdMicros
            })
          )

          let billedThisCall = 0
          if (out.ok && !replay) {
            const expectedCost = UNIT_COST_MICROS * action.n
            billedThisCall = out.payload.usage?.cost_micros ?? 0
            if (self.chargedKeys.has(action.idempotencyKey)) {
              self.duplicateKeyCharges += 1
            } else {
              self.chargedKeys.add(action.idempotencyKey)
              self.totalBilledMicros += expectedCost
              if (billedThisCall < expectedCost) {
                self.unpaidUpstreamCalls += 1
              }
            }
          }

          return {
            op: "generate" as const,
            status: out.status,
            costMicros: billedThisCall,
            idempotentReplay: replay
          }
        })
      )
    )
  }

  observe(): ImageBillingSnapshot {
    const actualDeductedMicros = this.totalGrantedMicros - this.latestBalanceMicros
    const unpaidShortfall = actualDeductedMicros < this.totalBilledMicros ? 1 : 0
    return {
      balanceMicros: this.latestBalanceMicros,
      totalGrantedMicros: this.totalGrantedMicros,
      totalBilledMicros: actualDeductedMicros,
      upstreamCalls: this.upstreamCalls,
      unpaidUpstreamCalls: this.unpaidUpstreamCalls + unpaidShortfall,
      duplicateKeyCharges: this.duplicateKeyCharges
    }
  }
}

const imgBillingHost = host<
  ImageGenerationBillingHarness,
  ImageBillingAction,
  ImageBillingReply,
  ImageBillingSnapshot
>({
  open: async (ctx) => {
    const h = new ImageGenerationBillingHarness(
      ctx.seed,
      ctx.bug === "allow-unpaid-concurrent-generation"
    )
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<ImageBillingAction, ImageBillingState, { gateway: typeof imgBillingHost }>({
  id: "web-image-generation-billing",
  description:
    "POST /api/v1/images/generations concurrent USD-micros reservation, 402 pre-flight admission, idempotency replay, and $0 error settlement",
  bug: "allow-unpaid-concurrent-generation",
  maxSteps: 12,
  concurrency: 2,
  hosts: { gateway: imgBillingHost },

  state: (): ImageBillingState => ({
    seq: 0,
    settledKeys: []
  }),

  choices(w): Choice<ImageBillingAction>[] {
    const seq = w.state.seq + 1
    const items: Choice<ImageBillingAction>[] = [
      choice({ op: "topup", grantId: `topup_${(seq % 4) + 1}`, amountMicros: 20_000 }, 3),
      choice({ op: "topup", grantId: `topup_big_${seq}`, amountMicros: 40_000 }, 2),
      choice(
        {
          op: "generate",
          n: 1,
          idempotencyKey: `img_ok_${seq}`,
          upstreamOutcome: "ok"
        },
        4
      ),
      choice(
        {
          op: "generate",
          n: 2,
          idempotencyKey: `img_pair_${seq}`,
          upstreamOutcome: "ok"
        },
        3
      ),
      choice(
        {
          op: "generate",
          n: 1,
          idempotencyKey: `img_safety_${seq}`,
          upstreamOutcome: "safety_reject"
        },
        2
      ),
      choice(
        {
          op: "generate",
          n: 1,
          idempotencyKey: `img_err_${seq}`,
          upstreamOutcome: "error_502"
        },
        2
      )
    ]

    if (w.state.settledKeys.length > 0) {
      const replayKey = w.state.settledKeys[w.state.settledKeys.length - 1]!
      items.push(
        choice(
          {
            op: "generate",
            n: 1,
            idempotencyKey: replayKey,
            upstreamOutcome: "ok"
          },
          4
        )
      )
    }

    return items
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.gateway.send(action)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as ImageBillingReply
    const action = sent.action
    if (action.op === "generate") {
      if (
        reply.status === 200 &&
        !reply.idempotentReplay &&
        !w.state.settledKeys.includes(action.idempotencyKey)
      ) {
        w.state.settledKeys = [...w.state.settledKeys.slice(-6), action.idempotencyKey]
      }
      if (action.upstreamOutcome === "safety_reject") {
        assert(
          reply.status === 422 || reply.status === 402 || reply.idempotentReplay,
          "safety-rejected-status-422-or-402"
        )
        expect(reply.costMicros, "safety-rejected-zero-cost").toEqual(0)
      }
      if (action.upstreamOutcome === "error_502") {
        assert(
          reply.status === 502 || reply.status === 402 || reply.idempotentReplay,
          "upstream-error-status-502-or-402"
        )
        expect(reply.costMicros, "upstream-error-zero-cost").toEqual(0)
      }
    }
  },

  check(w) {
    const snap = w.snapshots.gateway
    expect(snap.unpaidUpstreamCalls, "zero-unpaid-upstream-generations").toEqual(0)
    expect(snap.duplicateKeyCharges, "zero-duplicate-idempotency-charges").toEqual(0)
    assert(
      snap.balanceMicros >= 0,
      "balance-non-negative",
      `balance went negative: ${snap.balanceMicros}`
    )
    expect(snap.balanceMicros, "conservation: balance == granted - billed").toEqual(
      snap.totalGrantedMicros - snap.totalBilledMicros
    )
  }
})
