import crypto from "node:crypto"
import os from "node:os"
import { Context, Effect, FileSystem, Layer, Option, Path, Redacted } from "effect"
import { DEFAULT_BREEZ_SPARK_API_KEY } from "./breezDefaultKey.ts"
import { SeedCustody } from "./custody.ts"
import {
  WalletNotSentError,
  WalletOutcomeUnknownError,
  type WalletSeedCustodyError
} from "./errors.ts"
import { installBetterSqliteNodeCompat } from "./nodeSqliteCompat.ts"
import { NodePersistenceLayer, sparkApiKeyConfig } from "./persistence.ts"
import type {
  BalanceObservation,
  PaymentLookupResult,
  PaymentRail,
  PreparedQuote,
  PrepareSendRequest,
  ReceiveInvoice,
  ReceiveRequest,
  SettledPayment,
  WalletNetwork
} from "./schema.ts"

export interface SparkDriverShape {
  readonly network: WalletNetwork
  readonly getBalance: () => Effect.Effect<
    BalanceObservation,
    WalletSeedCustodyError | WalletNotSentError
  >
  readonly sync: () => Effect.Effect<void, WalletNotSentError>
  readonly receive: (req: ReceiveRequest) => Effect.Effect<ReceiveInvoice, WalletNotSentError>
  readonly prepareSend: (
    req: PrepareSendRequest
  ) => Effect.Effect<PreparedQuote, WalletNotSentError>
  readonly sendPrepared: (
    quoteId: string,
    idempotencyUuid: string
  ) => Effect.Effect<SettledPayment, WalletNotSentError | WalletOutcomeUnknownError>
  readonly getPaymentByIdempotencyKey: (
    idempotencyUuid: string
  ) => Effect.Effect<PaymentLookupResult, WalletNotSentError>
  readonly exportExitState: () => Effect.Effect<Uint8Array, WalletNotSentError>
}

export class SparkDriver extends Context.Service<SparkDriver, SparkDriverShape>()(
  "@openagentsinc/wallet/SparkDriver"
) {}

export interface SparkConfigOptions {
  readonly network: WalletNetwork
  readonly apiKey?: string | undefined
  readonly serverMode?: boolean | undefined
  readonly preferSparkOverLightning?: boolean | undefined
  readonly lnurlDomain?: string | undefined
  readonly maxDepositClaimFeeSatPerVbyte?: number | undefined
}

export interface SanitizedSparkConfig extends Record<string, unknown> {
  readonly network: "mainnet" | "regtest"
  apiKey?: string
  preferSparkOverLightning: boolean
  lnurlDomain?: string
  crossChainConfig?: undefined
  stableBalanceConfig?: undefined
  realTimeSyncServerUrl?: undefined
}

/**
 * Constructs a strictly Bitcoin-only Breez Spark SDK configuration.
 * Unconditionally strips `crossChainConfig` (EVM/Solana/Tron USDC/USDT),
 * `stableBalanceConfig` (USDB), and `realTimeSyncServerUrl` per `AGENTS.md`
 * and `docs/lightning/breez-spark.md`.
 */
export function buildBitcoinOnlySparkConfig(
  baseFactory: (network: "mainnet" | "regtest") => Record<string, unknown>,
  options: SparkConfigOptions
): SanitizedSparkConfig {
  const sdkNet: "mainnet" | "regtest" = options.network === "bitcoin" ? "mainnet" : "regtest"
  const raw = { ...baseFactory(sdkNet) }
  // Bitcoin-only hardening: never allow cross-chain stablecoins, USDB, or Breez RT sync.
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

export interface SparkDriverNodeOptions {
  readonly network: WalletNetwork
  readonly storageDir?: string | undefined
  readonly apiKey?: string | undefined
  readonly serverMode?: boolean | undefined
  readonly preferSparkOverLightning?: boolean | undefined
  readonly persistenceLayer?: Layer.Layer<FileSystem.FileSystem | Path.Path> | undefined
}

interface BreezNodeSdkModule {
  defaultConfig: (network: "mainnet" | "regtest") => Record<string, unknown>
  defaultServerConfig?: (network: "mainnet" | "regtest") => Record<string, unknown>
  connect: (req: {
    config: Record<string, unknown>
    seed: { type: "mnemonic"; mnemonic: string; passphrase?: string }
    storageDir: string
  }) => Promise<BreezNodeSdkInstance>
}

interface BreezNodeSdkInstance {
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
  prepareSendPayment: (req: Record<string, unknown>) => Promise<Record<string, unknown>>
  sendPayment: (req: Record<string, unknown>) => Promise<{
    payment: {
      id: string
      status: string
      amount: number | bigint
      fees: number | bigint
      timestamp: number | bigint
      method?: string
      details?: {
        type?: string
        htlcDetails?: { paymentHash?: string; preimage?: string }
      }
    }
  }>
  getPayment?: (req: { paymentId: string }) => Promise<{ payment?: Record<string, unknown> }>
  listPayments: (req: Record<string, unknown>) => Promise<{
    payments: ReadonlyArray<Record<string, unknown>>
  }>
  disconnect: () => Promise<void>
}

function toNum(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "bigint") return Number(v)
  return fallback
}

function extractPreparedFeeSats(prepared: Record<string, unknown>): number {
  const pm = prepared["paymentMethod"] as Record<string, unknown> | undefined
  if (!pm) return 0
  if (pm["feeSats"] !== undefined) return toNum(pm["feeSats"])
  if (pm["fee"] !== undefined) return toNum(pm["fee"])
  const quote = pm["feeQuote"] as Record<string, unknown> | undefined
  if (quote) {
    const fast = quote["speedFast"] as Record<string, unknown> | undefined
    if (fast) return toNum(fast["userFeeSat"]) + toNum(fast["l1BroadcastFeeSat"])
  }
  return toNum(pm["lightningFeeSats"]) + toNum(pm["sparkTransferFeeSats"])
}

function extractPreparedRail(prepared: Record<string, unknown>): PaymentRail {
  const pm = prepared["paymentMethod"] as Record<string, unknown> | undefined
  const t = String(pm?.["type"] ?? "").toLowerCase()
  if (t.includes("spark")) return "spark"
  if (t.includes("bitcoin")) return "bitcoin"
  return "lightning"
}

function isDefinitelyNotSentError(msg: string): boolean {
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

/**
 * Pure Effect `FileSystem` + `Path` live Node.js Breez Spark SDK driver
 * (`@breeztech/breez-sdk-spark/nodejs`).
 * Runs identically on macOS, Linux, Windows Electron Main, CLI, Pylon, and Cloud servers.
 * Scoped via `Effect.acquireRelease` so `sdk.disconnect()` always runs on shutdown.
 */
export const loadBreezSparkNodeModule = async (): Promise<Record<string, unknown>> => {
  installBetterSqliteNodeCompat()
  return (await import("@breeztech/breez-sdk-spark/nodejs")) as unknown as Record<string, unknown>
}

export const makeSparkDriverNodeEffectLayer = (
  options: Omit<SparkDriverNodeOptions, "persistenceLayer">
): Layer.Layer<
  SparkDriver,
  WalletSeedCustodyError | WalletNotSentError,
  SeedCustody | FileSystem.FileSystem | Path.Path
> =>
  Layer.effect(
    SparkDriver,
    Effect.gen(function* () {
      const custody = yield* SeedCustody
      const fs = yield* FileSystem.FileSystem
      const pathService = yield* Path.Path
      const mnemonic = yield* custody.loadMnemonic()
      const storageDir =
        options.storageDir ??
        pathService.join(os.homedir(), ".openagents", "spark", options.network)

      installBetterSqliteNodeCompat()

      const breez = yield* Effect.tryPromise({
        try: async () =>
          (await import("@breeztech/breez-sdk-spark/nodejs")) as unknown as BreezNodeSdkModule,
        catch: (err) =>
          new WalletNotSentError({
            code: "sdk_import_failed",
            message: `Failed to import @breeztech/breez-sdk-spark/nodejs: ${err instanceof Error ? err.message : String(err)}`,
            retryable: false
          })
      })

      const configuredApiKey = yield* sparkApiKeyConfig.pipe(
        Effect.catch((err) =>
          Effect.logDebug("wallet.sparkDriver.readApiKeyConfig failed", err).pipe(
            Effect.as(Option.none<Redacted.Redacted<string>>())
          )
        )
      )
      const resolvedApiKey =
        options.apiKey?.trim() ||
        (Option.isSome(configuredApiKey)
          ? Redacted.value(configuredApiKey.value)
          : DEFAULT_BREEZ_SPARK_API_KEY)

      const factory =
        options.serverMode && breez.defaultServerConfig
          ? breez.defaultServerConfig
          : breez.defaultConfig
      const config = buildBitcoinOnlySparkConfig(factory, {
        network: options.network,
        apiKey: resolvedApiKey,
        serverMode: options.serverMode,
        preferSparkOverLightning: options.preferSparkOverLightning
      })

      const sdk = yield* Effect.acquireRelease(
        Effect.gen(function* () {
          yield* fs.makeDirectory(storageDir, { recursive: true, mode: 0o700 }).pipe(
            Effect.mapError(
              (err) =>
                new WalletNotSentError({
                  code: "sdk_storage_dir_failed",
                  message: `Failed to create Spark storage directory ${storageDir}: ${err instanceof Error ? err.message : String(err)}`,
                  retryable: true
                })
            )
          )
          return yield* Effect.tryPromise({
            try: () =>
              breez.connect({
                config,
                seed: { type: "mnemonic", mnemonic },
                storageDir
              }),
            catch: (err) =>
              new WalletNotSentError({
                code: "sdk_connect_failed",
                message: `Breez Spark SDK connect failed: ${err instanceof Error ? err.message : String(err)}`,
                retryable: true
              })
          })
        }),
        (instance) =>
          Effect.tryPromise({
            try: () => instance.disconnect(),
            catch: (err) =>
              new WalletNotSentError({
                code: "sdk_disconnect_failed",
                message: err instanceof Error ? err.message : String(err),
                retryable: false
              })
          }).pipe(
            Effect.catch((err) =>
              Effect.logDebug("wallet.sparkDriver.disconnect best-effort failed", err)
            )
          )
      )

      const quotes = new Map<
        string,
        { readonly prepared: Record<string, unknown>; readonly quote: PreparedQuote }
      >()
      const sentByIdem = new Map<string, SettledPayment>()

      const driver: SparkDriverShape = {
        network: options.network,

        getBalance: () =>
          Effect.gen(function* () {
            const info = yield* Effect.tryPromise({
              try: () => sdk.getInfo({}),
              catch: (err) =>
                new WalletNotSentError({
                  code: "get_balance_failed",
                  message: err instanceof Error ? err.message : String(err),
                  retryable: true
                })
            })
            const sparkAddress = yield* Effect.tryPromise({
              try: () => sdk.receivePayment({ paymentMethod: { type: "sparkAddress" } }),
              catch: (err) =>
                new WalletNotSentError({
                  code: "spark_address_warming",
                  message: err instanceof Error ? err.message : String(err),
                  retryable: true
                })
            }).pipe(
              Effect.map((recv) => recv.paymentRequest as string | undefined),
              Effect.catch((err) =>
                Effect.logDebug("wallet.sparkDriver.sparkAddress lookup deferred while warming", err).pipe(
                  Effect.as(undefined)
                )
              )
            )
            return {
              status: "ok" as const,
              balanceSats: toNum(info.balanceSats),
              ...(sparkAddress ? { sparkAddress } : {}),
              network: options.network
            }
          }),

        sync: () =>
          Effect.tryPromise({
            try: async () => {
              await sdk.syncWallet({})
            },
            catch: (err) =>
              new WalletNotSentError({
                code: "sync_failed",
                message: err instanceof Error ? err.message : String(err),
                retryable: true
              })
          }),

        receive: (req) =>
          Effect.tryPromise({
            try: async () => {
              const paymentMethod =
                req.kind === "spark"
                  ? { type: "sparkAddress" }
                  : req.kind === "bitcoin"
                    ? { type: "bitcoinAddress" }
                    : {
                        type: "bolt11Invoice",
                        description: req.description ?? "OpenAgents",
                        ...(req.amountSats !== undefined ? { amountSats: req.amountSats } : {})
                      }
              const res = await sdk.receivePayment({ paymentMethod })
              return {
                kind: req.kind,
                paymentRequest: res.paymentRequest,
                feeSats: toNum(res.feeSats ?? res.fee)
              }
            },
            catch: (err) =>
              new WalletNotSentError({
                code: "receive_failed",
                message: err instanceof Error ? err.message : String(err),
                retryable: true
              })
          }),

        prepareSend: (req) =>
          Effect.tryPromise({
            try: async () => {
              const prepared = await sdk.prepareSendPayment({
                paymentRequest: { type: "input", input: req.destination },
                ...(req.amountSats !== undefined ? { amount: BigInt(req.amountSats) } : {})
              })
              const quoteId = crypto.randomUUID()
              const amountSats = toNum(prepared["amount"], req.amountSats ?? 0)
              const feeSats = extractPreparedFeeSats(prepared)
              const rail = extractPreparedRail(prepared)
              const nowSec = Math.floor(Date.now() / 1000)
              const quote: PreparedQuote = {
                quoteId,
                destination: req.destination,
                rail,
                amountSats,
                feeSats,
                expiresAtSec: nowSec + 300,
                highFeeWarning: amountSats > 0 && feeSats * 20 > amountSats
              }
              quotes.set(quoteId, { prepared, quote })
              return quote
            },
            catch: (err) =>
              new WalletNotSentError({
                code: "prepare_send_failed",
                message: err instanceof Error ? err.message : String(err),
                retryable: false
              })
          }),

        sendPrepared: (quoteId, idempotencyUuid) =>
          Effect.tryPromise({
            try: async () => {
              const entry = quotes.get(quoteId)
              if (!entry) {
                throw new WalletNotSentError({
                  code: "quote_missing",
                  message: `Prepared quote not found: ${quoteId}`,
                  retryable: false
                })
              }
              quotes.delete(quoteId)
              const res = await sdk.sendPayment({
                prepareResponse: entry.prepared,
                idempotencyKey: idempotencyUuid
              })
              const p = res.payment
              const settled: SettledPayment = {
                paymentId: p.id,
                ...(p.details?.htlcDetails?.paymentHash
                  ? { paymentHash: p.details.htlcDetails.paymentHash }
                  : {}),
                ...(p.details?.htlcDetails?.preimage
                  ? { preimage: p.details.htlcDetails.preimage }
                  : {}),
                idempotencyUuid,
                rail: entry.quote.rail,
                amountSats: toNum(p.amount, entry.quote.amountSats),
                feeSats: toNum(p.fees, entry.quote.feeSats),
                timestampSec: toNum(p.timestamp, Math.floor(Date.now() / 1000)),
                status: p.status === "completed" ? "completed" : "pending"
              }
              sentByIdem.set(idempotencyUuid, settled)
              return settled
            },
            catch: (err) => {
              if (err instanceof WalletNotSentError) return err
              const msg = err instanceof Error ? err.message : String(err)
              if (isDefinitelyNotSentError(msg)) {
                return new WalletNotSentError({
                  code: "sdk_rejected_before_send",
                  message: msg,
                  retryable: false
                })
              }
              // Ambiguous transport/timeout/crash -> Pay.unknown (never report failed)
              return new WalletOutcomeUnknownError({
                idempotencyUuid,
                message: `Ambiguous send outcome (resolve via getPayment under same UUID): ${msg}`
              })
            }
          }),

        getPaymentByIdempotencyKey: (idempotencyUuid) =>
          Effect.gen(function* () {
            const cached = sentByIdem.get(idempotencyUuid)
            if (cached) {
              return { found: true, status: cached.status, payment: cached }
            }
            if (sdk.getPayment) {
              const getPayment = sdk.getPayment
              const directLookup = yield* Effect.tryPromise({
                try: () => getPayment({ paymentId: idempotencyUuid }),
                catch: (err) =>
                  new WalletNotSentError({
                    code: "direct_payment_lookup_fallback",
                    message: err instanceof Error ? err.message : String(err),
                    retryable: true
                  })
              }).pipe(
                Effect.catch((err) =>
                  Effect.logDebug(
                    "wallet.sparkDriver.getPayment fell back to listPayments scan",
                    err
                  ).pipe(Effect.as(undefined))
                )
              )
              const p = directLookup?.payment
              if (p) {
                const status =
                  p["status"] === "completed"
                    ? ("completed" as const)
                    : p["status"] === "failed"
                      ? ("failed" as const)
                      : ("pending" as const)
                return {
                  found: true,
                  status,
                  ...(status === "completed" || status === "pending"
                    ? {
                        payment: {
                          paymentId: String(p["id"] ?? idempotencyUuid),
                          idempotencyUuid,
                          rail: "spark" as const,
                          amountSats: toNum(p["amount"]),
                          feeSats: toNum(p["fees"]),
                          timestampSec: toNum(p["timestamp"], Math.floor(Date.now() / 1000)),
                          status
                        }
                      }
                    : {})
                }
              }
            }
            const list = yield* Effect.tryPromise({
              try: () => sdk.listPayments({ limit: 50, sortAscending: false }),
              catch: (err) =>
                new WalletNotSentError({
                  code: "payment_lookup_failed",
                  message: err instanceof Error ? err.message : String(err),
                  retryable: true
                })
            })
            for (const p of list.payments) {
              if (String(p["id"] ?? "") === idempotencyUuid) {
                const st =
                  p["status"] === "completed"
                    ? ("completed" as const)
                    : p["status"] === "failed"
                      ? ("failed" as const)
                      : ("pending" as const)
                return { found: true, status: st }
              }
            }
            return { found: false, status: "none" as const }
          }),

        exportExitState: () => Effect.succeed(new Uint8Array(0))
      }

      return driver
    })
  )

/**
 * Live Node.js Breez Spark SDK driver backed by `NodePersistenceLayer`
 * (or an injected `options.persistenceLayer`).
 */
export const makeSparkDriverNodeLayer = (
  options: SparkDriverNodeOptions
): Layer.Layer<SparkDriver, WalletSeedCustodyError | WalletNotSentError, SeedCustody> =>
  makeSparkDriverNodeEffectLayer(options).pipe(
    Layer.provide(options.persistenceLayer ?? NodePersistenceLayer)
  )

export interface FakeSparkDriverOptions {
  readonly network?: WalletNetwork | undefined
  readonly initialBalanceSats?: number | undefined
  readonly sparkAddress?: string | undefined
  readonly feeSats?: number | undefined
  readonly quoteExpiryOffsetSec?: number | undefined
  readonly sendDelayMs?: number | undefined
  readonly failSendWith?: "none" | "not_sent" | "unknown" | undefined
  readonly resolveUnknownAs?: "completed" | "failed" | "pending" | "none" | undefined
}

export interface FakeSparkDriverController {
  readonly sentKeys: ReadonlyArray<string>
  readonly maxConcurrentSends: () => number
  readonly currentBalanceSats: () => number
  readonly setFailSendWith: (mode: "none" | "not_sent" | "unknown") => void
  readonly setResolveUnknownAs: (mode: "completed" | "failed" | "pending" | "none") => void
}

/**
 * Deterministic in-memory `SparkDriver` test double for fault-injection and
 * concurrency testing without moving real money.
 */
export function makeFakeSparkDriver(options?: FakeSparkDriverOptions): {
  readonly layer: Layer.Layer<SparkDriver>
  readonly controller: FakeSparkDriverController
} {
  const network: WalletNetwork = options?.network ?? "bitcoin"
  let balanceSats = options?.initialBalanceSats ?? 100_000
  const sparkAddress =
    options?.sparkAddress ??
    "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk"
  const feeSats = options?.feeSats ?? 0
  const quoteExpiryOffsetSec = options?.quoteExpiryOffsetSec ?? 300
  const sendDelayMs = options?.sendDelayMs ?? 0
  let failSendWith = options?.failSendWith ?? "none"
  let resolveUnknownAs = options?.resolveUnknownAs ?? "completed"

  const sentKeys: Array<string> = []
  const payments = new Map<string, SettledPayment>()
  const quotes = new Map<string, PreparedQuote>()
  let activeSends = 0
  let maxConcurrent = 0

  const driver: SparkDriverShape = {
    network,
    getBalance: () =>
      Effect.sync(() => ({
        status: "ok" as const,
        balanceSats,
        sparkAddress,
        network
      })),
    sync: () => Effect.void,
    receive: (req) =>
      Effect.sync(() => ({
        kind: req.kind,
        paymentRequest:
          req.kind === "spark"
            ? sparkAddress
            : req.kind === "bitcoin"
              ? "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"
              : `lnbc${req.amountSats ?? 100}n1fakeinvoice`,
        feeSats: 0
      })),
    prepareSend: (req) =>
      Effect.sync(() => {
        const quoteId = crypto.randomUUID()
        const amountSats = req.amountSats ?? 100
        const rail: PaymentRail = req.destination.toLowerCase().startsWith("spark1")
          ? "spark"
          : req.destination.toLowerCase().startsWith("bc1")
            ? "bitcoin"
            : "lightning"
        const nowSec = Math.floor(Date.now() / 1000)
        const q: PreparedQuote = {
          quoteId,
          destination: req.destination,
          rail,
          amountSats,
          feeSats,
          expiresAtSec: nowSec + quoteExpiryOffsetSec,
          highFeeWarning: amountSats > 0 && feeSats * 20 > amountSats
        }
        quotes.set(quoteId, q)
        return q
      }),
    sendPrepared: (quoteId, idempotencyUuid) =>
      Effect.gen(function* () {
        const q = quotes.get(quoteId)
        if (!q) {
          return yield* Effect.fail(
            new WalletNotSentError({
              code: "quote_missing",
              message: `Unknown quote ${quoteId}`,
              retryable: false
            })
          )
        }
        quotes.delete(quoteId)
        activeSends += 1
        if (activeSends > maxConcurrent) maxConcurrent = activeSends
        return yield* Effect.gen(function* () {
          if (sendDelayMs > 0) {
            yield* Effect.sleep(`${sendDelayMs} millis`)
          }
          // Enforce Breez Spark's strict RFC-4122 UUID TransferId validation in the fake too!
          if (
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
              idempotencyUuid
            )
          ) {
            return yield* Effect.fail(
              new WalletNotSentError({
                code: "invalid_transfer_id",
                message: "Invalid TransferId format",
                retryable: false
              })
            )
          }
          // Idempotent deduplication by TransferId
          const existing = payments.get(idempotencyUuid)
          if (existing) return existing

          sentKeys.push(idempotencyUuid)
          if (failSendWith === "not_sent") {
            return yield* Effect.fail(
              new WalletNotSentError({
                code: "insufficient_funds",
                message: "Simulated pre-send rejection",
                retryable: false
              })
            )
          }
          if (failSendWith === "unknown") {
            if (resolveUnknownAs === "completed") {
              balanceSats = Math.max(0, balanceSats - q.amountSats - q.feeSats)
              payments.set(idempotencyUuid, {
                paymentId: `pay_${idempotencyUuid.slice(0, 8)}`,
                paymentHash: crypto.createHash("sha256").update(idempotencyUuid).digest("hex"),
                idempotencyUuid,
                rail: q.rail,
                amountSats: q.amountSats,
                feeSats: q.feeSats,
                timestampSec: Math.floor(Date.now() / 1000),
                status: "completed"
              })
            }
            return yield* Effect.fail(
              new WalletOutcomeUnknownError({
                idempotencyUuid,
                message: "Simulated timeout after sendPayment call"
              })
            )
          }
          if (balanceSats < q.amountSats + q.feeSats) {
            return yield* Effect.fail(
              new WalletNotSentError({
                code: "insufficient_funds",
                message: "Balance below amount + fee",
                retryable: false
              })
            )
          }
          balanceSats -= q.amountSats + q.feeSats
          const settled: SettledPayment = {
            paymentId: `pay_${idempotencyUuid.slice(0, 8)}`,
            paymentHash: crypto.createHash("sha256").update(idempotencyUuid).digest("hex"),
            idempotencyUuid,
            rail: q.rail,
            amountSats: q.amountSats,
            feeSats: q.feeSats,
            timestampSec: Math.floor(Date.now() / 1000),
            status: "completed"
          }
          payments.set(idempotencyUuid, settled)
          return settled
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              activeSends -= 1
            })
          )
        )
      }),
    getPaymentByIdempotencyKey: (idempotencyUuid) =>
      Effect.sync(() => {
        const p = payments.get(idempotencyUuid)
        if (p) return { found: true, status: p.status, payment: p }
        if (resolveUnknownAs === "failed") return { found: true, status: "failed" as const }
        if (resolveUnknownAs === "pending") return { found: true, status: "pending" as const }
        return { found: false, status: "none" as const }
      }),
    exportExitState: () => Effect.sync(() => new Uint8Array([0x4f, 0x41, 0x53, 0x50]))
  }

  return {
    layer: Layer.succeed(SparkDriver, driver),
    controller: {
      sentKeys,
      maxConcurrentSends: () => maxConcurrent,
      currentBalanceSats: () => balanceSats,
      setFailSendWith: (mode) => {
        failSendWith = mode
      },
      setResolveUnknownAs: (mode) => {
        resolveUnknownAs = mode
      }
    }
  }
}
