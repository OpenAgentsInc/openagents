import { Context, Effect, Layer, Semaphore } from "effect"
import {
  WalletNotSentError,
  WalletOutcomeUnknownError,
  WalletPolicyRefusedError,
  type WalletSeedCustodyError
} from "./errors.ts"
import { WalletLedger } from "./ledger.ts"
import { WalletPolicy } from "./policyWasm.ts"
import type {
  BalanceObservation,
  PaymentLookupResult,
  PreparedQuote,
  PrepareSendRequest,
  ReceiveInvoice,
  ReceiveRequest,
  SettledPayment,
  WalletRpcReceipt
} from "./schema.ts"
import { SparkDriver } from "./sparkDriver.ts"
import { normalizeSparkTransferId } from "./transferId.ts"

export interface PayQuoteRequest {
  readonly destination: string
  readonly amountSats?: number | undefined
  readonly feeCapSats: number
  readonly dailyLimitSats: number
  readonly idempotencyKey: string
  readonly reason?: string | undefined
  readonly approved: boolean
  readonly requireMainnetBolt11?: boolean | undefined
  readonly sendTimeoutMs?: number | undefined
}

export interface WalletServiceShape {
  readonly status: () => Effect.Effect<
    {
      readonly observation: BalanceObservation
      readonly dailyLimitSats: number
      readonly dailySpentSats: number
      readonly dailyRemainingSats: number
    },
    WalletSeedCustodyError | WalletNotSentError
  >
  readonly receive: (req: ReceiveRequest) => Effect.Effect<ReceiveInvoice, WalletNotSentError>
  readonly quote: (
    req: PrepareSendRequest
  ) => Effect.Effect<PreparedQuote, WalletNotSentError | WalletPolicyRefusedError>
  readonly pay: (
    req: PayQuoteRequest
  ) => Effect.Effect<
    SettledPayment,
    WalletNotSentError | WalletOutcomeUnknownError | WalletPolicyRefusedError
  >
  readonly reconcileUnknown: (
    idempotencyKey: string
  ) => Effect.Effect<PaymentLookupResult, WalletNotSentError>
  readonly listReceipts: () => Effect.Effect<ReadonlyArray<WalletRpcReceipt>>
}

export class WalletService extends Context.Service<WalletService, WalletServiceShape>()(
  "@openagentsinc/wallet/WalletService"
) {}

export interface WalletServiceConfig {
  readonly defaultDailyLimitSats?: number | undefined
  readonly defaultSendTimeoutMs?: number | undefined
}

const isBolt11Destination = (dest: string): boolean => {
  const lower = dest.trim().toLowerCase().replace(/^lightning:/, "")
  return (
    lower.startsWith("lnbc") ||
    lower.startsWith("lntb") ||
    lower.startsWith("lnbcrt") ||
    lower.startsWith("lntbs")
  )
}

/**
 * Orchestrates Coax `#authority` (`WalletPolicy`), `SparkDriver`, and `WalletLedger`
 * with:
 * - Single-flight `Effect.makeSemaphore(1)` preventing concurrent Spark leaf locks
 * - Independent Coax `invoice.coax` second-opinion BOLT11 verification
 * - Deterministic RFC-4122 UUIDv5 `TransferId` normalization
 * - Explicit timeout -> `WalletOutcomeUnknownError` (`Pay.unknown`) + durable pending state
 * - Mandatory receipt logging (including refusal receipts)
 */
export const makeWalletServiceLayer = (
  config?: WalletServiceConfig
): Layer.Layer<WalletService, never, WalletPolicy | SparkDriver | WalletLedger> =>
  Layer.effect(
    WalletService,
    Effect.gen(function* () {
      const policy = yield* WalletPolicy
      const driver = yield* SparkDriver
      const ledger = yield* WalletLedger
      const sendSemaphore = yield* Semaphore.make(1)
      const defaultDailyLimitSats = config?.defaultDailyLimitSats ?? 20_000
      const defaultSendTimeoutMs = config?.defaultSendTimeoutMs ?? 45_000

      const verifyDestinationIfBolt11 = (
        destination: string,
        requireMainnet: boolean
      ): Effect.Effect<void, WalletPolicyRefusedError> =>
        Effect.gen(function* () {
          if (!isBolt11Destination(destination)) return
          const cleaned = destination.trim().replace(/^lightning:/i, "")
          const verified = yield* policy.verifyBolt11(cleaned)
          if (requireMainnet && verified.network !== "bitcoin") {
            return yield* Effect.fail(
              new WalletPolicyRefusedError({
                verdict: "bolt11_wrong_network",
                httpStatus: 400,
                writesReceipt: true,
                message: `Refused non-mainnet BOLT11 invoice (${verified.network})`
              })
            )
          }
        })

      const service: WalletServiceShape = {
        status: () =>
          Effect.gen(function* () {
            const rawObs = yield* driver.getBalance()
            const admitted = yield* policy.admitBalanceObservation(
              rawObs.status,
              rawObs.balanceSats
            )
            const nowSec = Math.floor(Date.now() / 1000)
            const dailySpentSats = yield* ledger.spentInLast24hSats(nowSec)
            const dailyRemainingSats = Math.max(0, defaultDailyLimitSats - dailySpentSats)
            return {
              observation: {
                status: admitted.status,
                balanceSats: admitted.sats,
                ...(rawObs.sparkAddress ? { sparkAddress: rawObs.sparkAddress } : {}),
                network: rawObs.network
              },
              dailyLimitSats: defaultDailyLimitSats,
              dailySpentSats,
              dailyRemainingSats
            }
          }),

        receive: (req) => driver.receive(req),

        quote: (req) =>
          Effect.gen(function* () {
            yield* verifyDestinationIfBolt11(req.destination, driver.network === "bitcoin")
            return yield* driver.prepareSend(req)
          }),

        pay: (req) =>
          sendSemaphore.withPermits(1)(
            Effect.gen(function* () {
              const nowSec = Math.floor(Date.now() / 1000)
              const idempotencyUuid = normalizeSparkTransferId(req.idempotencyKey)

              // Check if an earlier send under this exact UUID is already unknown/sending.
              // Never send a second time until resolved via getPaymentByIdempotencyKey.
              const prior = yield* ledger.getPendingSend(idempotencyUuid)
              if (prior && (prior.state === "unknown" || prior.state === "sending")) {
                const lookup = yield* driver.getPaymentByIdempotencyKey(idempotencyUuid)
                if (lookup.found && lookup.status === "completed" && lookup.payment) {
                  yield* ledger.recordPendingSend({
                    ...prior,
                    state: "succeeded",
                    updatedAtSec: nowSec
                  })
                  return lookup.payment
                }
                if (lookup.status !== "failed") {
                  return yield* Effect.fail(
                    new WalletOutcomeUnknownError({
                      idempotencyUuid,
                      message:
                        "Previous send under this idempotency key is still pending/unknown; refusing duplicate send."
                    })
                  )
                }
              }

              // 1. Coax BOLT11 second-opinion verification
              yield* verifyDestinationIfBolt11(
                req.destination,
                req.requireMainnetBolt11 ?? driver.network === "bitcoin"
              ).pipe(
                Effect.tapError((err) =>
                  err.writesReceipt
                    ? ledger.appendReceipt({
                        timestamp: nowSec,
                        idempotencyKey: idempotencyUuid,
                        rail: "lightning",
                        recipient: req.destination.slice(0, 64),
                        amount_sats: req.amountSats ?? 0,
                        fee_sats: 0,
                        outcome: "refused_by_policy",
                        reason: err.verdict
                      })
                    : Effect.void
                )
              )

              // 2. Prepare quote via SparkDriver
              const quote = yield* driver.prepareSend({
                destination: req.destination,
                ...(req.amountSats !== undefined ? { amountSats: req.amountSats } : {})
              })

              // 3. Evaluate Coax #authority policies (wallet-rpc.coax + wallet.coax)
              const spentToday = yield* ledger.spentInLast24hSats(nowSec)
              const dailyRemaining = Math.max(0, req.dailyLimitSats - spentToday)

              const admitEffects = Effect.gen(function* () {
                yield* policy.admitRpcSpend({
                  ready: true,
                  approved: req.approved,
                  amountSats: quote.amountSats,
                  feeSats: quote.feeSats,
                  feeCapSats: req.feeCapSats,
                  dailyRemainingSats: dailyRemaining,
                  nowSec,
                  expiresAtSec: quote.expiresAtSec
                })
                yield* policy.maySend({
                  state: "quoted",
                  amountSats: quote.amountSats,
                  feeSats: quote.feeSats,
                  feeCapSats: req.feeCapSats,
                  dailyRemainingSats: dailyRemaining,
                  nowSec,
                  expiresAtSec: quote.expiresAtSec
                })
              })

              yield* admitEffects.pipe(
                Effect.tapError((err) =>
                  err.writesReceipt
                    ? ledger.appendReceipt({
                        timestamp: nowSec,
                        idempotencyKey: idempotencyUuid,
                        rail: quote.rail,
                        recipient: quote.destination.slice(0, 64),
                        amount_sats: quote.amountSats,
                        fee_sats: quote.feeSats,
                        outcome:
                          err.verdict === "needs_approval"
                            ? "refused_by_user"
                            : "refused_by_policy",
                        reason: req.reason ? `${err.verdict}: ${req.reason}` : err.verdict
                      })
                    : Effect.void
                )
              )

              // 4. Advance Coax state machine idle -> quoted -> sending and persist durable pending state
              const quotedFlow = yield* policy.stepFlow(
                { state: "idle", quote: 0, sends: 0 },
                "quote"
              )
              const sendingFlow = yield* policy.stepFlow(quotedFlow, "confirm")
              yield* ledger.recordPendingSend({
                idempotencyUuid,
                rawKey: req.idempotencyKey,
                destination: quote.destination.slice(0, 64),
                rail: quote.rail,
                amountSats: quote.amountSats,
                feeSats: quote.feeSats,
                state: sendingFlow.state,
                createdAtSec: nowSec,
                updatedAtSec: nowSec
              })

              // 5. Execute sendPrepared with hard timeout -> Pay.unknown on timeout/crash
              const timeoutMs = req.sendTimeoutMs ?? defaultSendTimeoutMs
              const sendResult = yield* Effect.result(
                driver.sendPrepared(quote.quoteId, idempotencyUuid).pipe(
                  Effect.timeout(timeoutMs),
                  Effect.catchTag("TimeoutError", () =>
                    Effect.fail(
                      new WalletOutcomeUnknownError({
                        idempotencyUuid,
                        message: `sendPayment timed out after ${timeoutMs}ms (state transitioned to Pay.unknown)`
                      })
                    )
                  )
                )
              )

              if (sendResult._tag === "Failure") {
                const err = sendResult.failure
                if (err._tag === "WalletNotSentError") {
                  const notSentFlow = yield* policy.stepFlow(sendingFlow, "failed")
                  yield* ledger.recordPendingSend({
                    idempotencyUuid,
                    rawKey: req.idempotencyKey,
                    destination: quote.destination.slice(0, 64),
                    rail: quote.rail,
                    amountSats: quote.amountSats,
                    feeSats: quote.feeSats,
                    state: notSentFlow.state,
                    createdAtSec: nowSec,
                    updatedAtSec: Math.floor(Date.now() / 1000)
                  })
                  yield* ledger.appendReceipt({
                    timestamp: Math.floor(Date.now() / 1000),
                    idempotencyKey: idempotencyUuid,
                    rail: quote.rail,
                    recipient: quote.destination.slice(0, 64),
                    amount_sats: quote.amountSats,
                    fee_sats: quote.feeSats,
                    outcome: "failed",
                    reason: err.code
                  })
                  return yield* Effect.fail(err)
                }

                // WalletOutcomeUnknownError -> Pay.unknown
                const unknownFlow = yield* policy.stepFlow(sendingFlow, "timed_out")
                yield* ledger.recordPendingSend({
                  idempotencyUuid,
                  rawKey: req.idempotencyKey,
                  destination: quote.destination.slice(0, 64),
                  rail: quote.rail,
                  amountSats: quote.amountSats,
                  feeSats: quote.feeSats,
                  state: unknownFlow.state,
                  createdAtSec: nowSec,
                  updatedAtSec: Math.floor(Date.now() / 1000)
                })
                yield* ledger.appendReceipt({
                  timestamp: Math.floor(Date.now() / 1000),
                  idempotencyKey: idempotencyUuid,
                  rail: quote.rail,
                  recipient: quote.destination.slice(0, 64),
                  amount_sats: quote.amountSats,
                  fee_sats: quote.feeSats,
                  outcome: "pending",
                  reason: "outcome_unknown"
                })
                return yield* Effect.fail(err)
              }

              // 6. Settled! Advance Coax flow sending -> succeeded and write receipt
              const settled = sendResult.success
              const doneFlow = yield* policy.stepFlow(sendingFlow, "sent")
              yield* ledger.recordPendingSend({
                idempotencyUuid,
                rawKey: req.idempotencyKey,
                destination: quote.destination.slice(0, 64),
                rail: settled.rail,
                amountSats: settled.amountSats,
                feeSats: settled.feeSats,
                state: doneFlow.state,
                createdAtSec: nowSec,
                updatedAtSec: settled.timestampSec
              })
              yield* ledger.appendReceipt({
                timestamp: settled.timestampSec,
                id: settled.paymentId,
                idempotencyKey: idempotencyUuid,
                rail: settled.rail,
                recipient: quote.destination.slice(0, 64),
                amount_sats: settled.amountSats,
                fee_sats: settled.feeSats,
                outcome: settled.status === "completed" ? "sent" : "pending",
                ...(req.reason ? { reason: req.reason } : {})
              })
              return settled
            })
          ),

        reconcileUnknown: (idempotencyKey) =>
          Effect.gen(function* () {
            const idempotencyUuid = normalizeSparkTransferId(idempotencyKey)
            const lookup = yield* driver.getPaymentByIdempotencyKey(idempotencyUuid)
            const prior = yield* ledger.getPendingSend(idempotencyUuid)
            if (prior && lookup.found) {
              const nextState =
                lookup.status === "completed"
                  ? ("succeeded" as const)
                  : lookup.status === "failed"
                    ? ("not_sent" as const)
                    : ("unknown" as const)
              yield* ledger.recordPendingSend({
                ...prior,
                state: nextState,
                updatedAtSec: Math.floor(Date.now() / 1000)
              })
            }
            return lookup
          }),

        listReceipts: () => ledger.listReceipts()
      }

      return service
    })
  )
