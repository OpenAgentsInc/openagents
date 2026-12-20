/**
 * Stage 6 (`PLG-06`, `#14933`) — OpenAgents Gateway Dual-Rail Plugin Capability Clearing Routes
 * (`/api/v1/plugins/clearing/*`).
 *
 * Bridges buyer-facing integer `usd_micros` (`openagents.pay.usd-credit.v1` + `CreditLedgerService`)
 * to conservation-checked `NIP-X402` (`HTTP 402`), `openagents.capability.receipt.v1`, transitive
 * `openagents.executor.author-royalty.v1` + `openagents.capability.payout.v1` sweeps, and
 * encrypted `NIP-MKT v1` (`kind:3188` + `NIP-DS v2` `pay-to-decrypt`, rejecting frozen public `NIP-90`).
 */
import {
  AuthorRoyaltySweeper,
  AuthorRoyaltySweeperError,
  type AuthorPayoutSettlementDriver,
  type SweepSettledRoyaltiesResult
} from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import {
  computeCapabilityLegSplit,
  type ComputedCapabilitySplit
} from "@openagentsinc/agent/clearing/capabilityReceipt.ts"
import {
  NipMktClearingError,
  NipMktSessionLedger,
  assertCommercialEventNotFrozenNip90,
  unlockPayToDecryptBundle
} from "@openagentsinc/agent/clearing/nipMktCodec.ts"
import {
  X402ClearingBroker,
  X402ClearingBrokerError,
  type PluginClearingRegistration,
  type SettledX402CallRecord,
  type X402PaymentRailDriver
} from "@openagentsinc/agent/clearing/x402Broker.ts"
import { assertMcpWireJsonSafeEffect } from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import {
  CapabilityPayoutNetworkSchema,
  ConservationViolationError,
  NonConvertibleXpError,
  PluginDependencyRefSchema,
  PluginPricingSpecSchema,
  PluginWireValidationError,
  formatUsdMicrosExact,
  isNonZeroLowerHex64,
  isValidPluginId,
  validateNipMktEnvelopeV1,
  type CapabilityPayoutNetwork,
  type NipMktEnvelopeV1,
  type PluginDependencyRef,
  type PluginPricingSpec
} from "@openagentsinc/shared/plugin-vnext.ts"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth, AuthError } from "../Auth.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "../CreditLedgerService.ts"
import {
  PLUGIN_CLEARING_ROUTE_AUTH_SPECS,
  PLUGIN_CLEARING_ROUTE_SPECS,
  declareRoute
} from "./routeAuth.ts"

export { PLUGIN_CLEARING_ROUTE_SPECS }

export class PluginClearingRouteError extends Schema.TaggedError<PluginClearingRouteError>()(
  "PluginClearingRouteError",
  {
    status: Schema.Number,
    code: Schema.String,
    message: Schema.String
  }
) {}

const QuoteCapabilityRequestSchema = Schema.Struct({
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  authorPubkey: Schema.optional(Schema.String),
  pricing: PluginPricingSpecSchema,
  dependencies: Schema.optional(Schema.Array(PluginDependencyRefSchema))
})

const SettleX402RequestSchema = Schema.Struct({
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  requestDigest: Schema.String,
  challengeHeader: Schema.String,
  quotedMsat: Schema.Number,
  quotedUsdMicros: Schema.Number,
  maxCallMsat: Schema.Number,
  maxTurnUsdMicros: Schema.Number,
  authorPubkey: Schema.optional(Schema.String),
  pricing: Schema.optional(PluginPricingSpecSchema),
  dependencies: Schema.optional(Schema.Array(PluginDependencyRefSchema))
})

const RefundX402RequestSchema = Schema.Struct({
  receiptId: Schema.String,
  outcome: Schema.optional(Schema.Literals(["refunded", "failed_before_answer"]))
})

const SweepRoyaltiesRequestSchema = Schema.Struct({
  network: Schema.optional(CapabilityPayoutNetworkSchema),
  periodId: Schema.optional(Schema.String),
  verdictDigest: Schema.optional(Schema.String),
  replayKeys: Schema.optional(
    Schema.Array(
      Schema.Struct({
        receiptsDigest: Schema.String,
        authorPubkey: Schema.String
      })
    )
  )
})

const NipMktEnvelopeRequestSchema = Schema.Struct({
  envelope: Schema.Unknown,
  unlockPreimageHex: Schema.optional(Schema.String),
  encryptedBundleBase64: Schema.optional(Schema.String)
})

export interface PluginClearingQuoteResponse {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly usdMicros: number
  readonly formattedUsd: string
  readonly priceMsat: number
  readonly split: ComputedCapabilitySplit
}

export interface PluginClearingSettleResponse {
  readonly approved: boolean
  readonly usdMicros: number
  readonly formattedUsd: string
  readonly debitedUsdMicros: number
  readonly balanceAfterUsdMicros: number
  readonly paymentHeader?: string | undefined
  readonly receiptId?: string | undefined
  readonly receiptDigest?: string | undefined
  readonly receiptJcs?: string | undefined
  readonly receipt?: SettledX402CallRecord["receiptEnvelope"]["receipt"] | undefined
  readonly reason?: string | undefined
}

export interface PluginClearingRefundResponse {
  readonly receiptId: string
  readonly outcome: "refunded" | "failed_before_answer"
  readonly usdMicros: number
  readonly refundedUsdMicros: number
  readonly debitedUsdMicros: number
  readonly formattedRefundUsd: string
  readonly balanceAfterUsdMicros: number
  readonly buyerRefundMsat: number
  readonly receiptDigest: string
  readonly receiptJcs: string
  readonly receipt: SettledX402CallRecord["receiptEnvelope"]["receipt"]
}

export interface PluginClearingServiceOptions {
  readonly defaultAccountBalanceUsdMicros?: number | undefined
  readonly monthlyCapUsdMicros?: number | undefined
  readonly railDriver?: X402PaymentRailDriver | undefined
  readonly settlementDriver?: AuthorPayoutSettlementDriver | undefined
  readonly dependencyGraph?: ReadonlyMap<string, ReadonlyArray<PluginDependencyRef>> | undefined
  readonly nowSeconds?: (() => number) | undefined
  readonly creditLedger?: CreditLedgerServiceApi | undefined
}

export interface PluginClearingServiceApi {
  readonly registerPluginForAccount: (
    accountId: string,
    registration: PluginClearingRegistration
  ) => Effect.Effect<void, PluginClearingRouteError>
  readonly quoteCapability: (
    accountId: string,
    input: {
      readonly pluginId: string
      readonly releaseDigest: string
      readonly authorPubkey?: string | undefined
      readonly pricing: PluginPricingSpec
      readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
    }
  ) => Effect.Effect<PluginClearingQuoteResponse, PluginClearingRouteError>
  readonly settleX402: (
    accountId: string,
    input: Schema.Schema.Type<typeof SettleX402RequestSchema>
  ) => Effect.Effect<PluginClearingSettleResponse, PluginClearingRouteError>
  readonly refundX402: (
    accountId: string,
    receiptId: string,
    outcome: "refunded" | "failed_before_answer"
  ) => Effect.Effect<PluginClearingRefundResponse, PluginClearingRouteError>
  readonly getReceipt: (
    accountId: string,
    receiptId: string
  ) => Effect.Effect<
    {
      readonly receiptId: string
      readonly usdMicros: number
      readonly debitedUsdMicros: number
      readonly refundedUsdMicros: number
      readonly formattedUsd: string
      readonly buyerRefundMsat: number
      readonly receiptDigest: string
      readonly receiptJcs: string
      readonly receipt: SettledX402CallRecord["receiptEnvelope"]["receipt"]
    },
    PluginClearingRouteError
  >
  readonly sweepRoyalties: (
    input: {
      readonly network?: CapabilityPayoutNetwork | undefined
      readonly periodId?: string | undefined
      readonly verdictDigest?: string | undefined
      readonly replayKeys?:
        | ReadonlyArray<{ readonly receiptsDigest: string; readonly authorPubkey: string }>
        | undefined
    }
  ) => Effect.Effect<SweepSettledRoyaltiesResult, PluginClearingRouteError>
  readonly handleNipMktEnvelope: (input: {
    readonly envelope: unknown
    readonly unlockPreimageHex?: string | undefined
    readonly encryptedBundleBase64?: string | undefined
  }) => Effect.Effect<
    {
      readonly envelope: NipMktEnvelopeV1
      readonly recordDigest: string
      readonly seq: number
      readonly unlockedPlaintextUtf8: string | null
    },
    PluginClearingRouteError
  >
}

export class PluginClearingService extends Context.Service<
  PluginClearingService,
  PluginClearingServiceApi
>()("openagents/PluginClearingService") {
  static readonly makeMemory = (
    options: PluginClearingServiceOptions = {}
  ): PluginClearingServiceApi => {
    const sharedSweeper = new AuthorRoyaltySweeper()
    const mktLedger = new NipMktSessionLedger()
    const brokersByAccount = new Map<string, X402ClearingBroker>()
    const defaultBalance = options.defaultAccountBalanceUsdMicros ?? 10_000_000

    const getOrCreateBrokerEffect = (accountId: string): Effect.Effect<X402ClearingBroker> =>
      Effect.gen(function* () {
        const existing = brokersByAccount.get(accountId)
        if (existing) return existing
        let seedBalance = defaultBalance
        if (options.creditLedger) {
          const summary = yield* options.creditLedger
            .getAccountSummary(accountId)
            .pipe(Effect.orElseSucceed(() => null))
          if (summary && summary.balanceUsdMicros > 0) {
            seedBalance = summary.balanceUsdMicros
          }
        }
        const created = new X402ClearingBroker({
          mode: "pro",
          workKind: "sandbox",
          initialBalanceUsdMicros: seedBalance,
          monthlyCapUsdMicros: options.monthlyCapUsdMicros ?? 0,
          railDriver: options.railDriver,
          royaltySweeper: sharedSweeper,
          dependencyGraph: options.dependencyGraph,
          nowSeconds: options.nowSeconds
        })
        brokersByAccount.set(accountId, created)
        return created
      })

    return {
      registerPluginForAccount: (accountId, registration) =>
        Effect.gen(function* () {
          const broker = yield* getOrCreateBrokerEffect(accountId)
          yield* Effect.try({
            try: () => broker.registerPlugin(registration),
            catch: (err) => mapDomainToRouteError(err)
          })
        }),

      quoteCapability: (accountId, input) =>
        Effect.gen(function* () {
          const cleanId = input.pluginId.trim().toLowerCase()
          const cleanDigest = input.releaseDigest.trim().toLowerCase()
          if (!isValidPluginId(cleanId) || !isNonZeroLowerHex64(cleanDigest)) {
            return yield* new PluginClearingRouteError({
              status: 400,
              code: "invalid_plugin_or_digest",
              message: "pluginId (<namespace>/<name>) and 64-hex releaseDigest are required."
            })
          }
          const broker = yield* getOrCreateBrokerEffect(accountId)
          if (input.authorPubkey && isNonZeroLowerHex64(input.authorPubkey.toLowerCase())) {
            yield* Effect.try({
              try: () =>
                broker.registerPlugin({
                  pluginId: cleanId,
                  releaseDigest: cleanDigest,
                  authorPubkey: input.authorPubkey!.toLowerCase(),
                  pricing: input.pricing,
                  dependencies: input.dependencies
                }),
              catch: (err) => mapDomainToRouteError(err)
            })
          }

          if (input.pricing.mode === "free" || input.pricing.priceMsat === 0) {
            return {
              pluginId: cleanId,
              releaseDigest: cleanDigest,
              usdMicros: 0,
              formattedUsd: formatUsdMicrosExact(0),
              priceMsat: 0,
              split: {
                priceMsat: 0,
                authorMsat: 0,
                depMsat: 0,
                platformMsat: 0,
                buyerRefundMsat: 0,
                depAuthorPubkey: ""
              }
            }
          }

          const split = yield* Effect.try({
            try: () =>
              computeCapabilityLegSplit({
                priceMsat: input.pricing.priceMsat,
                depShareBps: input.pricing.depShareBps,
                platformShareBps: input.pricing.platformShareBps,
                dependencies: input.dependencies ?? [],
                outcome: "served"
              }),
            catch: (err) => mapDomainToRouteError(err)
          })

          return {
            pluginId: cleanId,
            releaseDigest: cleanDigest,
            usdMicros: input.pricing.priceUsdMicros,
            formattedUsd: formatUsdMicrosExact(input.pricing.priceUsdMicros),
            priceMsat: input.pricing.priceMsat,
            split
          }
        }),

      settleX402: (accountId, input) =>
        Effect.gen(function* () {
          const broker = yield* getOrCreateBrokerEffect(accountId)
          if (input.pricing && input.authorPubkey) {
            yield* Effect.try({
              try: () =>
                broker.registerPlugin({
                  pluginId: input.pluginId,
                  releaseDigest: input.releaseDigest,
                  authorPubkey: input.authorPubkey!,
                  pricing: input.pricing!,
                  dependencies: input.dependencies
                }),
              catch: (err) => mapDomainToRouteError(err)
            })
          }

          const settled = yield* broker
            .settleX402ChallengeEffect({
              pluginId: input.pluginId,
              releaseDigest: input.releaseDigest,
              requestDigest: input.requestDigest,
              challengeHeader: input.challengeHeader,
              quotedMsat: input.quotedMsat,
              quotedUsdMicros: input.quotedUsdMicros,
              maxCallMsat: input.maxCallMsat,
              maxTurnUsdMicros: input.maxTurnUsdMicros
            })
            .pipe(Effect.mapError((err) => mapDomainToRouteError(err)))

          if (settled.approved && settled.debitedUsdMicros > 0 && options.creditLedger) {
            yield* options.creditLedger
              .deduct({
                accountId,
                amountMicros: settled.debitedUsdMicros,
                reason: `plugin_x402:${input.pluginId}`,
                ...(settled.receiptId ? { idempotencyKey: settled.receiptId } : {})
              })
              .pipe(Effect.orElseSucceed(() => null))
          }

          const record = settled.receiptId ? broker.getRecordByReceiptId(settled.receiptId) : undefined
          const balanceAfter = broker.getUsdCreditState().balance_usd_micros

          return {
            approved: settled.approved,
            usdMicros: settled.debitedUsdMicros,
            formattedUsd: formatUsdMicrosExact(settled.debitedUsdMicros),
            debitedUsdMicros: settled.debitedUsdMicros,
            balanceAfterUsdMicros: balanceAfter,
            ...(settled.paymentHeader !== undefined ? { paymentHeader: settled.paymentHeader } : {}),
            ...(settled.receiptId !== undefined ? { receiptId: settled.receiptId } : {}),
            ...(record !== undefined
              ? {
                  receiptDigest: record.receiptEnvelope.receiptDigest,
                  receiptJcs: record.receiptEnvelope.jcs,
                  receipt: record.receiptEnvelope.receipt
                }
              : {}),
            ...(settled.reason !== undefined ? { reason: settled.reason } : {})
          }
        }),

      refundX402: (accountId, receiptId, outcome) =>
        Effect.gen(function* () {
          const broker = yield* getOrCreateBrokerEffect(accountId)
          const refunded = yield* broker
            .refundOrFailCallEffect(receiptId, outcome)
            .pipe(Effect.mapError((err) => mapDomainToRouteError(err)))

          if (refunded.refundedUsdMicros > 0 && options.creditLedger?.grantCredits) {
            const nowMs = Date.now()
            yield* options.creditLedger
              .grantCredits({
                accountId,
                grantId: `refund_${refunded.receiptEnvelope.receipt.receipt_id}`,
                amountMicros: refunded.refundedUsdMicros,
                expiresAtMs: nowMs + 365 * 86_400_000,
                grantType: "plugin_x402_refund",
                reason: `plugin_x402_${outcome}`,
                nowMs
              })
              .pipe(Effect.orElseSucceed(() => null))
          }

          const balanceAfter = broker.getUsdCreditState().balance_usd_micros
          return {
            receiptId: refunded.receiptEnvelope.receipt.receipt_id,
            outcome,
            usdMicros: 0,
            refundedUsdMicros: refunded.refundedUsdMicros,
            debitedUsdMicros: refunded.debitedUsdMicros,
            formattedRefundUsd: formatUsdMicrosExact(refunded.refundedUsdMicros),
            balanceAfterUsdMicros: balanceAfter,
            buyerRefundMsat: refunded.receiptEnvelope.buyerRefundMsat,
            receiptDigest: refunded.receiptEnvelope.receiptDigest,
            receiptJcs: refunded.receiptEnvelope.jcs,
            receipt: refunded.receiptEnvelope.receipt
          }
        }),

      getReceipt: (accountId, receiptId) =>
        Effect.gen(function* () {
          const broker = yield* getOrCreateBrokerEffect(accountId)
          const record = broker.getRecordByReceiptId(receiptId)
          if (!record) {
            return yield* new PluginClearingRouteError({
              status: 404,
              code: "receipt_not_found",
              message: `Capability receipt "${receiptId}" not found.`
            })
          }
          return {
            receiptId: record.receiptEnvelope.receipt.receipt_id,
            usdMicros: record.debitedUsdMicros,
            debitedUsdMicros: record.debitedUsdMicros,
            refundedUsdMicros: record.refundedUsdMicros,
            formattedUsd: formatUsdMicrosExact(record.debitedUsdMicros),
            buyerRefundMsat: record.receiptEnvelope.buyerRefundMsat,
            receiptDigest: record.receiptEnvelope.receiptDigest,
            receiptJcs: record.receiptEnvelope.jcs,
            receipt: record.receiptEnvelope.receipt
          }
        }),

      sweepRoyalties: (input) =>
        sharedSweeper
          .sweepSettledRoyaltiesEffect({
            network: input.network,
            periodId: input.periodId,
            verdictDigest: input.verdictDigest,
            settlementDriver: options.settlementDriver,
            replayKeys: input.replayKeys
          })
          .pipe(Effect.mapError((err) => mapDomainToRouteError(err))),

      handleNipMktEnvelope: (input) =>
        Effect.try({
          try: () => {
            assertCommercialEventNotFrozenNip90(input.envelope)
            const validated = validateNipMktEnvelopeV1(input.envelope)

            let unlockedPlaintextUtf8: string | null = null
            if (input.unlockPreimageHex !== undefined || input.encryptedBundleBase64 !== undefined) {
              if (
                validated.payToDecrypt === null ||
                input.unlockPreimageHex === undefined ||
                input.encryptedBundleBase64 === undefined
              ) {
                throw new PluginClearingRouteError({
                  status: 400,
                  code: "invalid_pay_to_decrypt_request",
                  message:
                    "Unlocking a pay-to-decrypt bundle requires payToDecrypt metadata on the envelope plus both unlockPreimageHex and encryptedBundleBase64."
                })
              }
              const unlockedBytes = unlockPayToDecryptBundle({
                payToDecrypt: validated.payToDecrypt,
                encryptedBundleBase64: input.encryptedBundleBase64,
                preimageHex: input.unlockPreimageHex,
                pluginId: validated.pluginId,
                releaseDigest: validated.releaseDigest,
                sessionTagH: validated.sessionTagH
              })
              unlockedPlaintextUtf8 = Buffer.from(unlockedBytes).toString("utf8")
            }

            const appended = mktLedger.appendEnvelope(validated)

            return {
              envelope: appended.envelope,
              recordDigest: appended.recordDigest,
              seq: appended.seq,
              unlockedPlaintextUtf8
            }
          },
          catch: (err) => mapDomainToRouteError(err)
        })
    }
  }

  static readonly layerMemory = (
    options?: PluginClearingServiceOptions
  ): Layer.Layer<PluginClearingService> =>
    Layer.sync(PluginClearingService, () => PluginClearingService.makeMemory(options))

  static readonly layerFromEnv: Layer.Layer<PluginClearingService> = Layer.effect(
    PluginClearingService,
    Effect.gen(function* () {
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      return PluginClearingService.makeMemory({
        ...(creditLedgerOpt._tag === "Some" ? { creditLedger: creditLedgerOpt.value } : {})
      })
    })
  )
}

function mapDomainToRouteError(err: unknown): PluginClearingRouteError {
  if (err instanceof PluginClearingRouteError) return err
  if (err instanceof PluginWireValidationError) {
    return new PluginClearingRouteError({
      status: 400,
      code: err.reason,
      message: err.message
    })
  }
  if (err instanceof ConservationViolationError) {
    return new PluginClearingRouteError({
      status: 422,
      code: err.reason,
      message: err.message
    })
  }
  if (err instanceof NonConvertibleXpError) {
    return new PluginClearingRouteError({
      status: 400,
      code: err.reason,
      message: err.message
    })
  }
  if (err instanceof NipMktClearingError) {
    return new PluginClearingRouteError({
      status: err.code === "session_sequence_violation" ? 409 : 400,
      code: err.code,
      message: err.message
    })
  }
  if (err instanceof AuthorRoyaltySweeperError) {
    return new PluginClearingRouteError({
      status: err.code === "receipt_already_swept" ? 409 : 400,
      code: err.code,
      message: err.message
    })
  }
  if (err instanceof X402ClearingBrokerError) {
    const status =
      err.code === "unknown_receipt_id"
        ? 404
        : err.code === "already_refunded"
          ? 409
          : 400
    return new PluginClearingRouteError({
      status,
      code: err.code,
      message: err.message
    })
  }
  return new PluginClearingRouteError({
    status: 400,
    code: "clearing_error",
    message: err instanceof Error ? err.message : String(err)
  })
}

const jsonNoStore = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  }).pipe(Effect.orDie)

const decodeGuardedBodyWith = <A, I>(
  schema: Schema.Codec<A, I, never, never>,
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<A, PluginClearingRouteError> =>
  Effect.gen(function* () {
    const rawText = yield* req.text.pipe(
      Effect.mapError(
        () =>
          new PluginClearingRouteError({
            status: 400,
            code: "invalid_body",
            message: "Failed reading request body."
          })
      )
    )
    if (rawText.trim().length === 0) {
      return yield* new PluginClearingRouteError({
        status: 400,
        code: "empty_body",
        message: "Request body must be non-empty JSON."
      })
    }
    const safeText = yield* assertMcpWireJsonSafeEffect(rawText).pipe(
      Effect.mapError(
        (wireErr) =>
          new PluginClearingRouteError({
            status: 400,
            code: wireErr.reason,
            message: wireErr.message
          })
      )
    )
    const parsed = yield* Effect.try({
      try: () => JSON.parse(safeText) as unknown,
      catch: () =>
        new PluginClearingRouteError({
          status: 400,
          code: "invalid_json",
          message: "Request body must be valid JSON."
        })
    })
    return yield* Schema.decodeUnknownEffect(schema)(parsed).pipe(
      Effect.mapError(
        (decodeErr) =>
          new PluginClearingRouteError({
            status: 400,
            code: "schema_validation_failed",
            message: decodeErr.message
          })
      )
    )
  })

const mapClearingHttpError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonNoStore({ error: "unauthenticated", message: err.message }, err.status)
  }
  const mapped = mapDomainToRouteError(err)
  return jsonNoStore(
    {
      error: mapped.code,
      code: mapped.code,
      message: mapped.message
    },
    mapped.status
  )
}

export const PluginClearingRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth
    const clearing = yield* PluginClearingService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method, req.url)

    return [
      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.quoteCapability, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(QuoteCapabilityRequestSchema, req)
          const res = yield* clearing.quoteCapability(principal.accountId, body)
          return yield* jsonNoStore(res, 200)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.settleX402, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(SettleX402RequestSchema, req)
          const settled = yield* clearing.settleX402(principal.accountId, body)
          return yield* jsonNoStore(settled, settled.approved ? 200 : 402)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.refundX402, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(RefundX402RequestSchema, req)
          const outcome = body.outcome ?? "failed_before_answer"
          const refunded = yield* clearing.refundX402(principal.accountId, body.receiptId, outcome)
          return yield* jsonNoStore(refunded, 200)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.getReceipt, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const pathname = new URL(req.url, "http://localhost").pathname
          const rawSeg = pathname.split("/").filter(Boolean).pop() ?? ""
          const receiptId = decodeURIComponent(rawSeg).trim()
          if (!receiptId || receiptId === "receipts") {
            return yield* jsonNoStore(
              { error: "invalid_receipt_id", code: "invalid_receipt_id", message: "Missing receiptId." },
              400
            )
          }
          const found = yield* clearing.getReceipt(principal.accountId, receiptId)
          return yield* jsonNoStore(found, 200)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.sweepRoyalties, (req) =>
        Effect.gen(function* () {
          yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(SweepRoyaltiesRequestSchema, req)
          const swept = yield* clearing.sweepRoyalties(body)
          const heldObject: Record<string, number> = {}
          for (const [pub, msat] of swept.heldSubSatoshiMsatByAuthor.entries()) {
            heldObject[pub] = msat
          }
          return yield* jsonNoStore(
            {
              entries: swept.entries,
              heldSubSatoshiMsatByAuthor: heldObject
            },
            200
          )
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.mktEnvelope, (req) =>
        Effect.gen(function* () {
          yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(NipMktEnvelopeRequestSchema, req)
          const out = yield* clearing.handleNipMktEnvelope(body)
          return yield* jsonNoStore(out, 200)
        }).pipe(Effect.catch(mapClearingHttpError))
      )
    ]
  })
)
