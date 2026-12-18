import crypto from "node:crypto"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { normalizeSparkTransferId } from "@openagentsinc/shared/trace-broker.ts"
import { Context, Effect, Layer } from "effect"
import {
  TraceSellerSeedCustodyError,
  TraceSellerWalletError,
  TraceSellerWalletOutcomeUnknownError
} from "../errors.ts"
import { SeedCustody } from "./custody.ts"
import { installBetterSqliteNodeCompat } from "./nodeSqliteCompat.ts"

/**
 * Owner-authorized Breez Spark X.509 client certificate (`AGENTS.md` Secrets exception).
 */
export const DEFAULT_BREEZ_SPARK_API_KEY =
  "MIIBfjCCATCgAwIBAgIHPYzgGw0A+zAFBgMrZXAwEDEOMAwGA1UEAxMFQnJlZXowHhcNMjQxMTI0MjIxOTMzWhcNMzQxMTIyMjIxOTMzWjA3MRkwFwYDVQQKExBPcGVuQWdlbnRzLCBJbmMuMRowGAYDVQQDExFDaHJpc3RvcGhlciBEYXZpZDAqMAUGAytlcAMhANCD9cvfIDwcoiDKKYdT9BunHLS2/OuKzV8NS0SzqV13o4GBMH8wDgYDVR0PAQH/BAQDAgWgMAwGA1UdEwEB/wQCMAAwHQYDVR0OBBYEFNo5o+5ea0sNMlW/75VgGJCv2AcJMB8GA1UdIwQYMBaAFN6q1pJW843ndJIW/Ey2ILJrKJhrMB8GA1UdEQQYMBaBFGNocmlzQG9wZW5hZ2VudHMuY29tMAUGAytlcANBABvQIfNsop0kGIk0bgO/2kPum5B5lv6pYaSBXz73G1RV+eZj/wuW88lNQoGwVER+rA9+kWWTaR/dpdi8AFwjxw0="

export type SparkWalletNetwork = "bitcoin" | "regtest"

export interface SanitizedSparkConfig extends Record<string, unknown> {
  readonly network: "mainnet" | "regtest"
  apiKey?: string
  preferSparkOverLightning: boolean
  lnurlDomain?: string
  crossChainConfig?: undefined
  stableBalanceConfig?: undefined
  realTimeSyncServerUrl?: undefined
}

export interface SparkConfigOptions {
  readonly network: SparkWalletNetwork
  readonly apiKey?: string | undefined
  readonly preferSparkOverLightning?: boolean | undefined
  readonly lnurlDomain?: string | undefined
}

/**
 * Strips non-Bitcoin cross-chain/stablecoin fields unconditionally per `AGENTS.md`.
 */
export const buildBitcoinOnlySparkConfig = (
  baseFactory: (network: "mainnet" | "regtest") => Record<string, unknown>,
  options: SparkConfigOptions
): SanitizedSparkConfig => {
  const sdkNet: "mainnet" | "regtest" = options.network === "bitcoin" ? "mainnet" : "regtest"
  const raw = { ...baseFactory(sdkNet) }
  delete raw["crossChainConfig"]
  delete raw["stableBalanceConfig"]
  delete raw["realTimeSyncServerUrl"]

  const apiKey = options.apiKey?.trim() || undefined
  if (apiKey) {
    raw["apiKey"] = apiKey
  }
  raw["preferSparkOverLightning"] = options.preferSparkOverLightning ?? false
  if (options.lnurlDomain) {
    raw["lnurlDomain"] = options.lnurlDomain
  }
  return raw as SanitizedSparkConfig
}

export const loadBreezSparkNodeModule = async (opts?: {
  readonly forceInMemorySqlite?: boolean
}): Promise<Record<string, unknown>> => {
  installBetterSqliteNodeCompat({ forceInMemory: opts?.forceInMemorySqlite })
  return (await import("@breeztech/breez-sdk-spark/nodejs")) as unknown as Record<string, unknown>
}

export interface SparkWalletStatus {
  readonly network: SparkWalletNetwork
  readonly balanceSats: number
  readonly sparkAddress?: string | undefined
  readonly agentPubkeyHex: string
  readonly agentNpub: string
}

export interface CreatedBolt11Invoice {
  readonly bolt11: string
  readonly paymentHash: string
  readonly amountSats: number
  readonly feeSats: number
}

export interface SettledSparkPayment {
  readonly paymentId: string
  readonly idempotencyUuid: string
  readonly amountSats: number
  readonly feeSats: number
  readonly status: "completed" | "pending"
  readonly paymentHash?: string | undefined
  readonly preimage?: string | undefined
}

export interface SparkWalletServiceShape {
  readonly network: SparkWalletNetwork
  readonly getStatus: () => Effect.Effect<
    SparkWalletStatus,
    TraceSellerSeedCustodyError | TraceSellerWalletError
  >
  readonly sync: () => Effect.Effect<void, TraceSellerWalletError>
  readonly createBolt11Invoice: (
    amountSats: number,
    memo: string
  ) => Effect.Effect<CreatedBolt11Invoice, TraceSellerWalletError>
  readonly withdraw: (
    destination: string,
    amountSats: number | undefined,
    rawIdempotencyKey: string
  ) => Effect.Effect<
    SettledSparkPayment,
    TraceSellerWalletError | TraceSellerWalletOutcomeUnknownError
  >
}

export class SparkWalletService extends Context.Service<
  SparkWalletService,
  SparkWalletServiceShape
>()("@openagentsinc/trace-seller/SparkWalletService") {}

interface BreezSdkInstance {
  getInfo: (req: Record<string, unknown>) => Promise<{
    balanceSats?: number | bigint
    identityPubkey?: string
  }>
  syncWallet: (req: Record<string, unknown>) => Promise<unknown>
  receivePayment: (req: Record<string, unknown>) => Promise<{
    paymentRequest: string
    fee?: number | bigint
    feeSats?: number | bigint
  }>
  parse: (input: string) => Promise<Record<string, unknown>>
  prepareSendPayment: (req: Record<string, unknown>) => Promise<Record<string, unknown>>
  sendPayment: (req: Record<string, unknown>) => Promise<{
    payment: {
      id: string
      status: string
      amount: number | bigint
      fees: number | bigint
      details?: {
        htlcDetails?: { paymentHash?: string; preimage?: string }
      }
    }
  }>
  disconnect: () => Promise<void>
}

interface BreezSdkModule {
  defaultConfig: (network: "mainnet" | "regtest") => Record<string, unknown>
  defaultServerConfig?: (network: "mainnet" | "regtest") => Record<string, unknown>
  connect: (req: {
    config: Record<string, unknown>
    seed: { type: "mnemonic"; mnemonic: string }
    storageDir: string
  }) => Promise<BreezSdkInstance>
}

const toNum = (v: unknown, fallback = 0): number => {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "bigint") return Number(v)
  return fallback
}

const isDefinitelyNotSentError = (msg: string): boolean => {
  const lower = msg.toLowerCase()
  return (
    lower.includes("insufficient") ||
    lower.includes("invalid") ||
    lower.includes("expired") ||
    lower.includes("unsupported") ||
    lower.includes("not found") ||
    lower.includes("bad amount")
  )
}

export interface BreezSparkWalletOptions {
  readonly network: SparkWalletNetwork
  readonly storageDir?: string | undefined
  readonly apiKey?: string | undefined
  readonly serverMode?: boolean | undefined
  readonly forceInMemorySqlite?: boolean | undefined
}

export const makeBreezSparkWalletLayer = (
  options: BreezSparkWalletOptions
): Layer.Layer<
  SparkWalletService,
  TraceSellerSeedCustodyError | TraceSellerWalletError,
  SeedCustody
> =>
  Layer.effect(
    SparkWalletService,
    Effect.gen(function* () {
      const custody = yield* SeedCustody
      const mnemonic = yield* custody.getOrCreateMnemonic()
      const identity = yield* custody.getAgentIdentity()
      const storageDir =
        options.storageDir ??
        path.join(os.homedir(), ".openagents", "trace-seller", "spark", options.network)

      installBetterSqliteNodeCompat({ forceInMemory: options.forceInMemorySqlite })

      const breez = yield* Effect.tryPromise({
        try: async () =>
          (await import("@breeztech/breez-sdk-spark/nodejs")) as unknown as BreezSdkModule,
        catch: (err) =>
          new TraceSellerWalletError({
            code: "sdk_import_failed",
            message: `Failed to import @breeztech/breez-sdk-spark/nodejs: ${err instanceof Error ? err.message : String(err)}`,
            retryable: false
          })
      })

      const factory =
        options.serverMode && breez.defaultServerConfig
          ? breez.defaultServerConfig
          : breez.defaultConfig
      const config = buildBitcoinOnlySparkConfig(factory, {
        network: options.network,
        apiKey: options.apiKey?.trim() || process.env["BREEZ_API_KEY"] || DEFAULT_BREEZ_SPARK_API_KEY
      })

      const sdk = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => {
            await fsp.mkdir(storageDir, { recursive: true, mode: 0o700 })
            return await breez.connect({
              config,
              seed: { type: "mnemonic", mnemonic },
              storageDir
            })
          },
          catch: (err) =>
            new TraceSellerWalletError({
              code: "sdk_connect_failed",
              message: `Breez Spark SDK connect failed: ${err instanceof Error ? err.message : String(err)}`,
              retryable: true
            })
        }),
        (instance) =>
          Effect.tryPromise({
            try: () => instance.disconnect(),
            catch: () => undefined
          }).pipe(Effect.ignore)
      )

      return {
        network: options.network,

        getStatus: Effect.fn("SparkWalletService.getStatus")(function* () {
          const info = yield* Effect.tryPromise({
            try: () => sdk.getInfo({}),
            catch: (err) =>
              new TraceSellerWalletError({
                code: "get_balance_failed",
                message: err instanceof Error ? err.message : String(err),
                retryable: true
              })
          })
          const sparkAddr = yield* Effect.tryPromise({
            try: () => sdk.receivePayment({ paymentMethod: { type: "sparkAddress" } }),
            catch: () => null
          }).pipe(Effect.orElseSucceed(() => null))

          return {
            network: options.network,
            balanceSats: toNum(info.balanceSats),
            sparkAddress: sparkAddr?.paymentRequest,
            agentPubkeyHex: identity.pubkeyHex,
            agentNpub: identity.npub
          }
        }),

        sync: Effect.fn("SparkWalletService.sync")(function* () {
          yield* Effect.tryPromise({
            try: async () => {
              await sdk.syncWallet({})
            },
            catch: (err) =>
              new TraceSellerWalletError({
                code: "sync_failed",
                message: err instanceof Error ? err.message : String(err),
                retryable: true
              })
          })
        }),

        createBolt11Invoice: Effect.fn("SparkWalletService.createBolt11Invoice")(
          function* (amountSats, memo) {
            if (!Number.isInteger(amountSats) || amountSats <= 0) {
              return yield* new TraceSellerWalletError({
                code: "invalid_invoice_amount",
                message: `BOLT11 invoice amount must be a positive integer in sats, got ${amountSats}.`,
                retryable: false
              })
            }
            return yield* Effect.tryPromise({
              try: async () => {
                const recv = await sdk.receivePayment({
                  paymentMethod: {
                    type: "bolt11Invoice",
                    description: memo,
                    amountSats
                  }
                })
                const parsed = await sdk.parse(recv.paymentRequest)
                const details = parsed["details"] as Record<string, unknown> | undefined
                const rawHash =
                  (typeof details?.["paymentHash"] === "string" ? details["paymentHash"] : undefined) ??
                  (typeof parsed["paymentHash"] === "string" ? (parsed["paymentHash"] as string) : undefined)
                const paymentHash = (rawHash ?? sha256Hex(recv.paymentRequest)).toLowerCase()
                return {
                  bolt11: recv.paymentRequest,
                  paymentHash,
                  amountSats,
                  feeSats: toNum(recv.feeSats ?? recv.fee)
                }
              },
              catch: (err) =>
                new TraceSellerWalletError({
                  code: "create_invoice_failed",
                  message: err instanceof Error ? err.message : String(err),
                  retryable: true
                })
            })
          }
        ),

        withdraw: Effect.fn("SparkWalletService.withdraw")(
          function* (destination, amountSats, rawIdempotencyKey) {
            const idempotencyUuid = normalizeSparkTransferId(rawIdempotencyKey)
            const prepared = yield* Effect.tryPromise({
              try: () =>
                sdk.prepareSendPayment({
                  paymentRequest: { type: "input", input: destination },
                  ...(amountSats !== undefined ? { amount: BigInt(amountSats) } : {})
                }),
              catch: (err) =>
                new TraceSellerWalletError({
                  code: "prepare_withdraw_failed",
                  message: err instanceof Error ? err.message : String(err),
                  retryable: false
                })
            })

            return yield* Effect.tryPromise({
              try: async () => {
                const sent = await sdk.sendPayment({
                  prepareResponse: prepared,
                  idempotencyKey: idempotencyUuid
                })
                const htlc = sent.payment.details?.htlcDetails
                return {
                  paymentId: sent.payment.id,
                  idempotencyUuid,
                  amountSats: toNum(sent.payment.amount, amountSats ?? 0),
                  feeSats: toNum(sent.payment.fees),
                  status:
                    sent.payment.status.toLowerCase() === "completed"
                      ? ("completed" as const)
                      : ("pending" as const),
                  paymentHash: htlc?.paymentHash?.toLowerCase(),
                  preimage: htlc?.preimage?.toLowerCase()
                }
              },
              catch: (err) => {
                const msg = err instanceof Error ? err.message : String(err)
                if (isDefinitelyNotSentError(msg)) {
                  return new TraceSellerWalletError({
                    code: "withdraw_rejected",
                    message: msg,
                    retryable: false
                  })
                }
                return new TraceSellerWalletOutcomeUnknownError({
                  idempotencyUuid,
                  message: msg
                })
              }
            })
          }
        )
      }
    })
  )

// ---------------------------------------------------------------------------
// Deterministic Two-Party Simulated Spark Clearing Hub (Hermetic E2E & CI)
// ---------------------------------------------------------------------------

interface RegisteredSimInvoice {
  readonly bolt11: string
  readonly receiverWalletId: string
  readonly amountSats: number
  readonly memo: string
  readonly preimageHex: string
  readonly paymentHashHex: string
  paid: boolean
}

export interface SimulatedSparkHub {
  readonly getWalletBalance: (walletId: string) => number
  readonly seedWalletBalance: (walletId: string, sats: number) => void
  readonly registerInvoice: (
    receiverWalletId: string,
    amountSats: number,
    memo: string
  ) => CreatedBolt11Invoice
  readonly payInvoiceOrDestination: (
    payerWalletId: string,
    destination: string,
    amountSats: number | undefined,
    rawIdempotencyKey: string
  ) => SettledSparkPayment
  readonly lookupByIdempotencyKey: (rawIdempotencyKey: string) => SettledSparkPayment | null
  readonly injectNextOutcomeUnknownOnce: () => void
}

export const makeSimulatedSparkHub = (): SimulatedSparkHub => {
  const balances = new Map<string, number>()
  const invoices = new Map<string, RegisteredSimInvoice>()
  const settledByIdem = new Map<string, SettledSparkPayment>()
  let failOutcomeUnknownOnce = false
  let invoiceSeq = 0

  return {
    getWalletBalance: (walletId) => balances.get(walletId) ?? 0,
    seedWalletBalance: (walletId, sats) => {
      balances.set(walletId, sats)
    },
    registerInvoice: (receiverWalletId, amountSats, memo) => {
      if (!Number.isInteger(amountSats) || amountSats <= 0) {
        throw new Error(`Invalid invoice amountSats: ${amountSats}`)
      }
      const preimageBytes = crypto.randomBytes(32)
      const preimageHex = preimageBytes.toString("hex")
      const paymentHashHex = sha256Hex(preimageBytes)
      const seq = ++invoiceSeq
      const bolt11 = `lnbcrt${amountSats}0n1psim${seq}h${paymentHashHex.slice(0, 24)}`
      invoices.set(bolt11, {
        bolt11,
        receiverWalletId,
        amountSats,
        memo,
        preimageHex,
        paymentHashHex,
        paid: false
      })
      return {
        bolt11,
        paymentHash: paymentHashHex,
        amountSats,
        feeSats: 0
      }
    },
    lookupByIdempotencyKey: (rawIdempotencyKey) => {
      const idempotencyUuid = normalizeSparkTransferId(rawIdempotencyKey)
      return settledByIdem.get(idempotencyUuid) ?? null
    },
    injectNextOutcomeUnknownOnce: () => {
      failOutcomeUnknownOnce = true
    },
    payInvoiceOrDestination: (payerWalletId, destination, explicitAmountSats, rawIdempotencyKey) => {
      const idempotencyUuid = normalizeSparkTransferId(rawIdempotencyKey)
      const existing = settledByIdem.get(idempotencyUuid)
      if (existing) {
        return existing
      }

      const inv = invoices.get(destination)
      const amount = inv ? inv.amountSats : (explicitAmountSats ?? 0)
      if (amount <= 0) {
        throw new Error("Invalid payment amount: must be positive integer sats.")
      }
      if (inv && explicitAmountSats !== undefined && explicitAmountSats !== inv.amountSats) {
        throw new Error(
          `Invoice amount mismatch: expected ${inv.amountSats} sats, got ${explicitAmountSats} sats.`
        )
      }
      if (inv?.paid) {
        throw new Error("Invoice already paid by a different transfer.")
      }

      const payerBalance = balances.get(payerWalletId) ?? 0
      if (payerBalance < amount) {
        throw new Error(
          `Insufficient Spark balance in ${payerWalletId}: have ${payerBalance} sats, need ${amount} sats.`
        )
      }

      // Settle atomically on the ledger first; if `failOutcomeUnknownOnce` is armed,
      // simulate a post-broadcast network timeout where the payment settled on Spark
      // so the caller must reconcile via `idempotencyUuid` without double-paying!
      balances.set(payerWalletId, payerBalance - amount)
      if (inv) {
        inv.paid = true
        balances.set(
          inv.receiverWalletId,
          (balances.get(inv.receiverWalletId) ?? 0) + amount
        )
      }
      const preimage = inv ? inv.preimageHex : crypto.randomBytes(32).toString("hex")
      const paymentHash = inv ? inv.paymentHashHex : sha256Hex(Buffer.from(preimage, "hex"))
      const receipt: SettledSparkPayment = {
        paymentId: `spark_pay_${idempotencyUuid.slice(0, 12)}`,
        idempotencyUuid,
        amountSats: amount,
        feeSats: 0,
        status: "completed",
        paymentHash,
        preimage
      }
      settledByIdem.set(idempotencyUuid, receipt)

      if (failOutcomeUnknownOnce) {
        failOutcomeUnknownOnce = false
        throw new TraceSellerWalletOutcomeUnknownError({
          idempotencyUuid,
          message: "Simulated Spark stream disconnect during sendPayment (outcome_unknown)."
        })
      }

      return receipt
    }
  }
}

export interface SimulatedSparkWalletOptions {
  readonly hub: SimulatedSparkHub
  readonly walletId: string
  readonly network?: SparkWalletNetwork | undefined
  readonly initialBalanceSats?: number | undefined
}

export const makeSimulatedSparkWalletLayer = (
  options: SimulatedSparkWalletOptions
): Layer.Layer<SparkWalletService, never, SeedCustody> =>
  Layer.effect(
    SparkWalletService,
    Effect.gen(function* () {
      const custody = yield* SeedCustody
      const network: SparkWalletNetwork = options.network ?? "regtest"
      if (options.initialBalanceSats !== undefined) {
        options.hub.seedWalletBalance(options.walletId, options.initialBalanceSats)
      }

      return {
        network,
        getStatus: Effect.fn("SimulatedSparkWallet.getStatus")(function* () {
          const identity = yield* custody.getAgentIdentity()
          return {
            network,
            balanceSats: options.hub.getWalletBalance(options.walletId),
            sparkAddress: `sp1sim${identity.pubkeyHex.slice(0, 24)}`,
            agentPubkeyHex: identity.pubkeyHex,
            agentNpub: identity.npub
          }
        }),
        sync: () => Effect.void,
        createBolt11Invoice: (amountSats, memo) =>
          Effect.try({
            try: () => options.hub.registerInvoice(options.walletId, amountSats, memo),
            catch: (err) =>
              new TraceSellerWalletError({
                code: "invalid_invoice",
                message: err instanceof Error ? err.message : String(err),
                retryable: false
              })
          }),
        withdraw: (destination, amountSats, rawIdempotencyKey) =>
          Effect.try({
            try: () =>
              options.hub.payInvoiceOrDestination(
                options.walletId,
                destination,
                amountSats,
                rawIdempotencyKey
              ),
            catch: (err) => {
              if (err instanceof TraceSellerWalletOutcomeUnknownError) {
                return err
              }
              const msg = err instanceof Error ? err.message : String(err)
              return new TraceSellerWalletError({
                code: "withdraw_failed",
                message: msg,
                retryable: false
              })
            }
          })
      }
    })
  )
