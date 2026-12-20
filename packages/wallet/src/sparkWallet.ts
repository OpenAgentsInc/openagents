import * as crypto from "node:crypto"
import * as fs from "node:fs"
import { Context, Effect, Layer } from "effect"
import {
  importWalletSeed,
  loadOrCreateWalletSeed,
  readExistingWalletSeed,
  resolveWalletNetwork,
  resolveWalletPaths,
  type WalletCustodyOptions,
  type WalletPaths,
  type WalletSeedMaterial
} from "./custody.ts"
import {
  WalletCustodyError,
  WalletOutcomeUnknownError,
  WalletSdkError,
  WalletValidationError,
  type WalletError
} from "./errors.ts"
import {
  classifyWalletDestination,
  truncateMiddle,
  type WalletDestinationKind
} from "./format.ts"
import { installBetterSqliteNodeCompat } from "./nodeSqliteCompat.ts"
import {
  computeSpentLast24hSats,
  evaluateSpendPolicy,
  readCachedWalletStateSync,
  readWalletPolicyFileSync,
  recordWalletSpendSync,
  saveWalletSpendPolicySync,
  writeCachedWalletStateSync,
  type SpendPolicyEvaluation,
  type WalletCachedState,
  type WalletSpendPolicy
} from "./policy.ts"

export type WalletReceiveMethod = "lightning" | "spark" | "onchain"
export type OnchainConfirmationSpeed = "fast" | "medium" | "slow"
export type WalletActionSource = "user_tui" | "agent_tool" | "cli"

export interface WalletStatus {
  readonly initialized: boolean
  readonly connected: boolean
  readonly network: "mainnet" | "regtest"
  readonly balanceSats: number
  readonly sparkAddress: string | null
  readonly npub: string | null
  readonly pubkeyHex: string | null
  readonly storageBackend: "keychain" | "file" | "env" | null
  readonly lastSyncedAtMs: number | null
  readonly policy: WalletSpendPolicy
  readonly spentLast24hSats: number
  readonly remainingDailySats: number
}

export interface WalletReceiveRequest {
  readonly method: WalletReceiveMethod
  readonly amountSats?: number | undefined
  readonly description?: string | undefined
}

export interface WalletReceiveResult {
  readonly method: WalletReceiveMethod
  readonly paymentRequest: string
  readonly feeSats: number
  readonly amountSats?: number | undefined
  readonly description?: string | undefined
}

export interface WalletOnchainFeeQuote {
  readonly fastSats: number
  readonly mediumSats: number
  readonly slowSats: number
}

export interface WalletSendPrepareRequest {
  readonly destination: string
  readonly amountSats?: number | undefined
  readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
  readonly comment?: string | undefined
  readonly source: WalletActionSource
}

export interface WalletSendQuote {
  readonly destination: string
  readonly destinationKind: WalletDestinationKind
  readonly amountSats: number
  readonly feeSats: number
  readonly totalSats: number
  readonly isOnchain: boolean
  readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
  readonly onchainFeeQuote?: WalletOnchainFeeQuote | undefined
  readonly description?: string | undefined
  readonly policyEvaluation: SpendPolicyEvaluation
}

export interface WalletSendRequest extends WalletSendPrepareRequest {
  readonly idempotencyKey?: string | undefined
}

export interface WalletSendResult {
  readonly paymentId: string
  readonly idempotencyKey: string
  readonly status: "completed" | "pending" | "failed"
  readonly destinationKind: WalletDestinationKind
  readonly amountSats: number
  readonly feeSats: number
  readonly balanceAfterSats: number
  readonly txId?: string | undefined
}

export interface WalletPaymentItem {
  readonly id: string
  readonly direction: "send" | "receive"
  readonly status: "completed" | "pending" | "failed"
  readonly amountSats: number
  readonly feeSats: number
  readonly timestamp: number
  readonly method: "lightning" | "spark" | "onchain" | "deposit" | "withdraw" | "unknown"
  readonly description?: string | undefined
  readonly txId?: string | undefined
}

export interface WalletUnclaimedDeposit {
  readonly txid: string
  readonly vout: number
  readonly amountSats: number
  readonly claimError?: string | undefined
}

export interface WalletConfig extends WalletCustodyOptions {
  readonly apiKey?: string | undefined
}

// ---------------------------------------------------------------------------
// Breez SDK dynamic shape (loaded lazily so Frame #1 startup stays <1ms)
// ---------------------------------------------------------------------------

interface BreezSdkLike {
  getInfo(req: { ensureSynced?: boolean }): Promise<{ balanceSats: number }>
  syncWallet(req: Record<string, never>): Promise<unknown>
  receivePayment(req: {
    paymentMethod:
      | { type: "bolt11Invoice"; description: string; amountSats?: number }
      | { type: "sparkAddress" }
      | { type: "sparkInvoice"; amount?: bigint; description?: string }
      | { type: "bitcoinAddress" }
  }): Promise<{ paymentRequest: string; fee: bigint | number }>
  parse(input: string): Promise<{ type: string; [key: string]: unknown }>
  prepareSendPayment(req: {
    paymentRequest: string
    amount?: bigint
  }): Promise<{
    paymentMethod: {
      type: string
      feeQuote?: {
        speedFast: { userFeeSat: number; l1BroadcastFeeSat: number }
        speedMedium: { userFeeSat: number; l1BroadcastFeeSat: number }
        speedSlow: { userFeeSat: number; l1BroadcastFeeSat: number }
      }
      lightningFeeSats?: number
      sparkTransferFeeSats?: number
      fee?: number | bigint
    }
    amount: bigint
  }>
  sendPayment(req: {
    prepareResponse: unknown
    options?: Record<string, unknown>
    idempotencyKey?: string
  }): Promise<{
    payment: {
      id: string
      status: string
      amount: bigint
      fees: bigint
      details?: Record<string, unknown>
    }
  }>
  prepareLnurlPay(req: {
    amountSats: number
    payRequest: unknown
    comment?: string
  }): Promise<{
    amountSats: number
    feeSats: number
  }>
  lnurlPay(req: {
    prepareResponse: unknown
    idempotencyKey?: string
  }): Promise<{
    payment: {
      id: string
      status: string
      amount: bigint
      fees: bigint
      details?: Record<string, unknown>
    }
  }>
  listPayments(req: {
    offset?: number
    limit?: number
  }): Promise<{
    payments: Array<{
      id: string
      paymentType: string
      status: string
      amount: bigint
      fees: bigint
      timestamp: number
      method: string
      details?: Record<string, unknown>
    }>
  }>
  listUnclaimedDeposits(req: Record<string, never>): Promise<{
    deposits: Array<{
      txid: string
      vout: number
      amountSats: number
      claimError?: { type: string; [key: string]: unknown }
    }>
  }>
  claimDeposit(req: {
    txid: string
    vout: number
    maxFee?: { type: "fixed"; amount: number } | { type: "networkRecommended"; leewaySatPerVbyte: number }
  }): Promise<{
    payment: {
      id: string
      amount: bigint
      fees: bigint
      status: string
    }
  }>
  disconnect(): Promise<void>
}

interface BreezModuleLike {
  defaultConfig(network: "mainnet" | "regtest"): Record<string, unknown>
  connect(req: {
    config: Record<string, unknown>
    seed: { type: "mnemonic"; mnemonic: string }
    storageDir: string
  }): Promise<BreezSdkLike>
}

function toNumberSats(value: bigint | number | undefined | null): number {
  if (typeof value === "bigint") {
    const n = Number(value)
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.floor(value))
  }
  return 0
}

function mapPaymentStatus(raw: string): "completed" | "pending" | "failed" {
  const lower = raw.toLowerCase()
  if (lower === "completed" || lower === "succeeded") return "completed"
  if (lower === "failed") return "failed"
  return "pending"
}

function mapPaymentMethod(
  raw: string
): "lightning" | "spark" | "onchain" | "deposit" | "withdraw" | "unknown" {
  const lower = raw.toLowerCase()
  if (lower === "lightning") return "lightning"
  if (lower === "spark") return "spark"
  if (lower === "deposit") return "deposit"
  if (lower === "withdraw") return "withdraw"
  if (lower.includes("bitcoin") || lower.includes("onchain")) return "onchain"
  return "unknown"
}

function extractPaymentDescription(details: Record<string, unknown> | undefined): string | undefined {
  if (!details) return undefined
  if (typeof details.description === "string" && details.description.length > 0) {
    return details.description
  }
  const invoiceDetails = details.invoiceDetails as Record<string, unknown> | undefined
  if (invoiceDetails && typeof invoiceDetails.description === "string" && invoiceDetails.description.length > 0) {
    return invoiceDetails.description
  }
  const lnurlMetadata = details.lnurlPayInfo as Record<string, unknown> | undefined
  if (lnurlMetadata && typeof lnurlMetadata.comment === "string" && lnurlMetadata.comment.length > 0) {
    return lnurlMetadata.comment
  }
  return undefined
}

function extractPaymentTxId(details: Record<string, unknown> | undefined): string | undefined {
  if (!details) return undefined
  if (typeof details.txId === "string" && details.txId.length > 0) return details.txId
  if (typeof details.txid === "string" && details.txid.length > 0) return details.txid
  if (typeof details.paymentHash === "string" && details.paymentHash.length > 0) {
    return details.paymentHash
  }
  return undefined
}

function normalizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  // Guard against any accidental mnemonic word sequence leakage
  if (/\b([a-z]{3,8}\s+){11,23}[a-z]{3,8}\b/.test(raw) && raw.toLowerCase().includes("mnemonic")) {
    return "Wallet SDK error (sensitive material redacted)."
  }
  return raw
}

function isAmbiguousTransportError(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("econnreset") ||
    lower.includes("socket hang up") ||
    lower.includes("network")
  )
}

/**
 * Owner-authorized Breez Spark X.509 client certificate (`AGENTS.md` Secrets exception).
 */
export const DEFAULT_BREEZ_SPARK_API_KEY =
  "MIIBfjCCATCgAwIBAgIHPYzgGw0A+zAFBgMrZXAwEDEOMAwGA1UEAxMFQnJlZXowHhcNMjQxMTI0MjIxOTMzWhcNMzQxMTIyMjIxOTMzWjA3MRkwFwYDVQQKExBPcGVuQWdlbnRzLCBJbmMuMRowGAYDVQQDExFDaHJpc3RvcGhlciBEYXZpZDAqMAUGAytlcAMhANCD9cvfIDwcoiDKKYdT9BunHLS2/OuKzV8NS0SzqV13o4GBMH8wDgYDVR0PAQH/BAQDAgWgMAwGA1UdEwEB/wQCMAAwHQYDVR0OBBYEFNo5o+5ea0sNMlW/75VgGJCv2AcJMB8GA1UdIwQYMBaAFN6q1pJW843ndJIW/Ey2ILJrKJhrMB8GA1UdEQQYMBaBFGNocmlzQG9wZW5hZ2VudHMuY29tMAUGAytlcANBABvQIfNsop0kGIk0bgO/2kPum5B5lv6pYaSBXz73G1RV+eZj/wuW88lNQoGwVER+rA9+kWWTaR/dpdi8AFwjxw0="

function resolveBreezApiKey(config: WalletConfig): string {
  const env = config.env ?? process.env
  const explicit =
    config.apiKey?.trim() ||
    env.OPENAGENTS_BREEZ_API_KEY?.trim() ||
    env.BREEZ_API_KEY?.trim() ||
    env.BREEZ_SPARK_API_KEY?.trim()
  if (explicit && explicit.length > 0) return explicit
  return DEFAULT_BREEZ_SPARK_API_KEY
}

// ---------------------------------------------------------------------------
// SparkWalletService interface & Effect Context Tag
// ---------------------------------------------------------------------------

export interface SparkWalletApi {
  readonly paths: WalletPaths
  readonly getCachedStatus: () => WalletStatus
  readonly getStatus: (opts?: { readonly sync?: boolean | undefined }) => Effect.Effect<WalletStatus, WalletError>
  readonly initWallet: () => Effect.Effect<{ readonly status: WalletStatus; readonly mnemonic: string; readonly newlyCreated: boolean }, WalletError>
  readonly importMnemonic: (mnemonic: string, opts?: { readonly force?: boolean | undefined }) => Effect.Effect<WalletStatus, WalletError>
  readonly revealMnemonic: () => Effect.Effect<string, WalletError>
  readonly syncBalance: () => Effect.Effect<WalletStatus, WalletError>
  readonly receive: (req: WalletReceiveRequest) => Effect.Effect<WalletReceiveResult, WalletError>
  readonly prepareSend: (req: WalletSendPrepareRequest) => Effect.Effect<WalletSendQuote, WalletError>
  readonly send: (req: WalletSendRequest) => Effect.Effect<WalletSendResult, WalletError>
  readonly listPayments: (opts?: { readonly limit?: number | undefined; readonly offset?: number | undefined }) => Effect.Effect<ReadonlyArray<WalletPaymentItem>, WalletError>
  readonly listUnclaimedDeposits: () => Effect.Effect<ReadonlyArray<WalletUnclaimedDeposit>, WalletError>
  readonly claimDeposit: (req: { readonly txid: string; readonly vout: number; readonly maxFeeSats?: number | undefined }) => Effect.Effect<{ readonly paymentId: string; readonly amountSats: number; readonly feeSats: number }, WalletError>
  readonly getPolicy: () => WalletSpendPolicy
  readonly updatePolicy: (patch: Partial<WalletSpendPolicy>) => WalletSpendPolicy
  readonly disconnect: () => Effect.Effect<void>
}

export class SparkWallet extends Context.Service<SparkWallet, SparkWalletApi>()(
  "@openagentsinc/wallet/SparkWallet"
) {}

// ---------------------------------------------------------------------------
// Live Breez Spark SDK Implementation
// ---------------------------------------------------------------------------

export interface SparkWalletRuntimeOptions extends WalletConfig {
  /**
   * Optional injected SDK loader for testing with a stubbed Breez SDK
   * without touching live network sockets.
   */
  readonly loadSdkModule?: (() => Promise<BreezModuleLike>) | undefined
}

async function defaultLoadBreezModule(): Promise<BreezModuleLike> {
  installBetterSqliteNodeCompat()
  const mod = (await import("@breeztech/breez-sdk-spark")) as unknown as BreezModuleLike
  return mod
}

export function createSparkWalletClient(options: SparkWalletRuntimeOptions = {}): SparkWalletApi {
  const network = options.network ?? resolveWalletNetwork(options.env)
  const paths = resolveWalletPaths({ ...options, network })
  const loadSdkModule = options.loadSdkModule ?? defaultLoadBreezModule

  let connectedSdk: BreezSdkLike | null = null
  let connectPromise: Promise<BreezSdkLike> | null = null
  let cachedSeed: WalletSeedMaterial | null = null
  let cachedSparkAddress: string | null = null
  let lastBalanceSats: number | null = null
  let lastSyncedAtMs: number | null = null

  // Hydrate non-secret cache immediately (synchronous <1ms) — only reuse
  // balance/sparkAddress when cached network matches the active network.
  const initialCache = readCachedWalletStateSync(paths.statePath)
  if (initialCache && initialCache.network === network) {
    cachedSparkAddress = initialCache.sparkAddress
    lastBalanceSats = initialCache.balanceSats
    lastSyncedAtMs = initialCache.lastSyncedAtMs
  }

  function persistStateCache(seed: WalletSeedMaterial | null, balanceSats: number, sparkAddress: string | null): void {
    const state: WalletCachedState = {
      schemaVersion: 1,
      initialized: seed !== null,
      network,
      balanceSats: Math.max(0, Math.floor(balanceSats)),
      sparkAddress,
      npub: seed?.npub ?? initialCache?.npub ?? null,
      pubkeyHex: seed?.pubkeyHex ?? initialCache?.pubkeyHex ?? null,
      storageBackend: seed?.storageBackend ?? initialCache?.storageBackend ?? null,
      lastSyncedAtMs
    }
    try {
      writeCachedWalletStateSync(paths.statePath, state)
    } catch {
      // Non-fatal: cache file write failure never breaks wallet ops
    }
  }

  function buildStatusSnapshot(connected: boolean): WalletStatus {
    const policyFile = readWalletPolicyFileSync(paths.policyPath)
    const spentLast24hSats = computeSpentLast24hSats(policyFile.ledger, Date.now(), "agent_tool")
    const remainingDailySats = Math.max(0, policyFile.policy.dailySpendLimitSats - spentLast24hSats)
    const diskCache = readCachedWalletStateSync(paths.statePath)
    const networkCache = diskCache && diskCache.network === network ? diskCache : null

    const initialized =
      cachedSeed !== null ||
      diskCache?.initialized === true ||
      fs.existsSync(paths.seedPath) ||
      Boolean(options.env?.OPENAGENTS_WALLET_MNEMONIC || process.env.OPENAGENTS_WALLET_MNEMONIC)

    return {
      initialized,
      connected,
      network,
      balanceSats: lastBalanceSats ?? networkCache?.balanceSats ?? 0,
      sparkAddress: cachedSparkAddress ?? networkCache?.sparkAddress ?? null,
      npub: cachedSeed?.npub ?? diskCache?.npub ?? null,
      pubkeyHex: cachedSeed?.pubkeyHex ?? diskCache?.pubkeyHex ?? null,
      storageBackend: cachedSeed?.storageBackend ?? diskCache?.storageBackend ?? null,
      lastSyncedAtMs: lastSyncedAtMs ?? networkCache?.lastSyncedAtMs ?? null,
      policy: policyFile.policy,
      spentLast24hSats,
      remainingDailySats
    }
  }

  function ensureConnected(
    seed: WalletSeedMaterial
  ): Effect.Effect<BreezSdkLike, WalletSdkError> {
    if (connectedSdk) {
      return Effect.succeed(connectedSdk)
    }
    return Effect.tryPromise({
      try: async () => {
        if (connectedSdk) return connectedSdk
        if (!connectPromise) {
          connectPromise = (async () => {
            fs.mkdirSync(paths.storageDir, { recursive: true, mode: 0o700 })
            const mod = await loadSdkModule()
            const config = mod.defaultConfig(network)
            const apiKey = resolveBreezApiKey(options)
            if (apiKey) {
              config.apiKey = apiKey
            }
            const sdk = await mod.connect({
              config,
              seed: { type: "mnemonic", mnemonic: seed.mnemonic },
              storageDir: paths.storageDir
            })
            connectedSdk = sdk
            return sdk
          })().finally(() => {
            connectPromise = null
          })
        }
        return await connectPromise
      },
      catch: (error) =>
        new WalletSdkError({
          code: "breez_connect_failed",
          message: `Failed to connect Breez Spark SDK: ${normalizeErrorMessage(error)}`,
          retryable: true
        })
    })
  }

  function requireExistingSeed(): Effect.Effect<WalletSeedMaterial, WalletCustodyError> {
    if (cachedSeed) return Effect.succeed(cachedSeed)
    return Effect.gen(function* () {
      const found = yield* readExistingWalletSeed({ ...options, network })
      if (!found) {
        return yield* Effect.fail(
          new WalletCustodyError({
            code: "wallet_not_initialized",
            message:
              "Bitcoin wallet is not initialized yet. Open /wallet (or run `wallet_balance` / `init`) to create or import a 12-word recovery phrase."
          })
        )
      }
      cachedSeed = found
      return found
    })
  }

  function refreshFromSdk(
    sdk: BreezSdkLike,
    seed: WalletSeedMaterial,
    ensureSynced: boolean
  ): Effect.Effect<WalletStatus, WalletSdkError> {
    return Effect.tryPromise({
      try: async () => {
        if (ensureSynced) {
          try {
            await sdk.syncWallet({})
          } catch {
            // getInfo({ ensureSynced }) will still surface current state
          }
        }
        const info = await sdk.getInfo({ ensureSynced })
        const balanceSats = toNumberSats(info.balanceSats)
        lastBalanceSats = balanceSats
        lastSyncedAtMs = Date.now()
        if (!cachedSparkAddress) {
          try {
            const addr = await sdk.receivePayment({ paymentMethod: { type: "sparkAddress" } })
            if (addr.paymentRequest) {
              cachedSparkAddress = addr.paymentRequest
            }
          } catch {
            // Spark address lookup can be retried lazily
          }
        }
        persistStateCache(seed, balanceSats, cachedSparkAddress)
        return buildStatusSnapshot(true)
      },
      catch: (error) =>
        new WalletSdkError({
          code: "breez_sync_failed",
          message: `Failed to sync Spark wallet: ${normalizeErrorMessage(error)}`,
          retryable: true
        })
    })
  }

  async function resolveSendPreparation(
    sdk: BreezSdkLike,
    req: WalletSendPrepareRequest
  ): Promise<{
    readonly mode: "direct" | "lnurl"
    readonly destinationKind: WalletDestinationKind
    readonly isOnchain: boolean
    readonly amountSats: number
    readonly feeSats: number
    readonly onchainFeeQuote?: WalletOnchainFeeQuote | undefined
    readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
    readonly description?: string | undefined
    readonly prepareResponse: unknown
    readonly sendOptions?: Record<string, unknown> | undefined
  }> {
    const trimmed = req.destination.trim()
    const classified = classifyWalletDestination(trimmed)
    const parsed = await sdk.parse(trimmed)
    const parsedType = String(parsed.type ?? "")

    // LNURL-Pay or Lightning Address
    if (parsedType === "lightningAddress" || parsedType === "lnurlPay") {
      const payRequest =
        parsedType === "lightningAddress" ? parsed.payRequest : parsed
      const amountSats = req.amountSats ? Math.floor(req.amountSats) : 0
      if (amountSats <= 0) {
        throw new WalletValidationError({
          code: "amount_required",
          message: "Lightning Address / LNURL-Pay requires a positive amountSats."
        })
      }
      const prep = await sdk.prepareLnurlPay({
        amountSats,
        payRequest,
        ...(req.comment ? { comment: req.comment } : {})
      })
      return {
        mode: "lnurl",
        destinationKind: parsedType === "lightningAddress" ? "lightning_address" : "lnurl",
        isOnchain: false,
        amountSats: toNumberSats(prep.amountSats),
        feeSats: toNumberSats(prep.feeSats),
        description: req.comment,
        prepareResponse: prep
      }
    }

    // Direct sendPayment: BOLT11, Spark address, Spark invoice, Bitcoin on-chain, BIP-21
    const needsAmount =
      parsedType === "bitcoinAddress" ||
      parsedType === "sparkAddress" ||
      classified === "bitcoin_onchain" ||
      classified === "spark_address"

    if (needsAmount && (!req.amountSats || req.amountSats <= 0)) {
      throw new WalletValidationError({
        code: "amount_required",
        message: "Sending to an on-chain Bitcoin or Spark address requires a positive amountSats."
      })
    }

    const prep = await sdk.prepareSendPayment({
      paymentRequest: trimmed,
      ...(req.amountSats && req.amountSats > 0 ? { amount: BigInt(Math.floor(req.amountSats)) } : {})
    })

    const pm = prep.paymentMethod
    const amountSats = toNumberSats(prep.amount)

    if (pm.type === "bitcoinAddress") {
      const speed: OnchainConfirmationSpeed = req.confirmationSpeed ?? "medium"
      const fq = pm.feeQuote
      const fastSats = fq ? toNumberSats(fq.speedFast.userFeeSat + fq.speedFast.l1BroadcastFeeSat) : 0
      const mediumSats = fq
        ? toNumberSats(fq.speedMedium.userFeeSat + fq.speedMedium.l1BroadcastFeeSat)
        : 0
      const slowSats = fq ? toNumberSats(fq.speedSlow.userFeeSat + fq.speedSlow.l1BroadcastFeeSat) : 0
      const feeSats = speed === "fast" ? fastSats : speed === "slow" ? slowSats : mediumSats

      return {
        mode: "direct",
        destinationKind: "bitcoin_onchain",
        isOnchain: true,
        amountSats,
        feeSats,
        confirmationSpeed: speed,
        onchainFeeQuote: { fastSats, mediumSats, slowSats },
        prepareResponse: prep,
        sendOptions: {
          type: "bitcoinAddress",
          confirmationSpeed: speed
        }
      }
    }

    if (pm.type === "bolt11Invoice") {
      const feeSats = toNumberSats(pm.lightningFeeSats ?? pm.sparkTransferFeeSats ?? 0)
      return {
        mode: "direct",
        destinationKind: "bolt11",
        isOnchain: false,
        amountSats,
        feeSats,
        prepareResponse: prep,
        sendOptions: {
          type: "bolt11Invoice",
          preferSpark: false
        }
      }
    }

    if (pm.type === "sparkAddress" || pm.type === "sparkInvoice") {
      const feeSats = toNumberSats(pm.fee ?? 0)
      return {
        mode: "direct",
        destinationKind: pm.type === "sparkInvoice" ? "spark_invoice" : "spark_address",
        isOnchain: false,
        amountSats,
        feeSats,
        prepareResponse: prep
      }
    }

    return {
      mode: "direct",
      destinationKind: classified,
      isOnchain: classified === "bitcoin_onchain",
      amountSats,
      feeSats: toNumberSats(pm.fee ?? pm.lightningFeeSats ?? 0),
      prepareResponse: prep
    }
  }

  return {
    paths,

    getCachedStatus: () => buildStatusSnapshot(connectedSdk !== null),

    getStatus: (opts) =>
      Effect.gen(function* () {
        const existing = cachedSeed ?? (yield* readExistingWalletSeed({ ...options, network }))
        if (!existing) {
          return buildStatusSnapshot(false)
        }
        cachedSeed = existing
        if (opts?.sync === false && !connectedSdk) {
          persistStateCache(existing, lastBalanceSats ?? initialCache?.balanceSats ?? 0, cachedSparkAddress)
          return buildStatusSnapshot(false)
        }
        const sdk = yield* ensureConnected(existing)
        return yield* refreshFromSdk(sdk, existing, opts?.sync ?? false)
      }),

    initWallet: () =>
      Effect.gen(function* () {
        const seed = yield* loadOrCreateWalletSeed({ ...options, network })
        cachedSeed = seed
        const sdk = yield* ensureConnected(seed)
        const status = yield* refreshFromSdk(sdk, seed, true)
        return {
          status,
          mnemonic: seed.mnemonic,
          newlyCreated: seed.newlyCreated
        }
      }),

    importMnemonic: (mnemonic, opts) =>
      Effect.gen(function* () {
        if (connectedSdk) {
          yield* Effect.promise(() => connectedSdk!.disconnect().catch(() => {}))
          connectedSdk = null
        }
        cachedSparkAddress = null
        lastBalanceSats = null
        const seed = yield* importWalletSeed(mnemonic, {
          ...options,
          network,
          force: opts?.force
        })
        cachedSeed = seed
        const sdk = yield* ensureConnected(seed)
        return yield* refreshFromSdk(sdk, seed, true)
      }),

    revealMnemonic: () =>
      Effect.map(requireExistingSeed(), (seed) => seed.mnemonic),

    syncBalance: () =>
      Effect.gen(function* () {
        const seed = yield* requireExistingSeed()
        const sdk = yield* ensureConnected(seed)
        return yield* refreshFromSdk(sdk, seed, true)
      }),

    receive: (req) =>
      Effect.gen(function* () {
        const seed = yield* requireExistingSeed()
        const sdk = yield* ensureConnected(seed)

        if (req.method === "lightning") {
          if (req.amountSats !== undefined && (!Number.isFinite(req.amountSats) || req.amountSats <= 0)) {
            return yield* Effect.fail(
              new WalletValidationError({
                code: "invalid_amount",
                message: "Lightning invoice amountSats must be a positive integer."
              })
            )
          }
          const resp = yield* Effect.tryPromise({
            try: () =>
              sdk.receivePayment({
                paymentMethod: {
                  type: "bolt11Invoice",
                  description: req.description?.trim() || "Psionic Code Lightning Invoice",
                  ...(req.amountSats !== undefined ? { amountSats: Math.floor(req.amountSats) } : {})
                }
              }),
            catch: (error) =>
              new WalletSdkError({
                code: "receive_lightning_failed",
                message: `Failed to create Lightning invoice: ${normalizeErrorMessage(error)}`,
                retryable: true
              })
          })
          return {
            method: "lightning",
            paymentRequest: resp.paymentRequest,
            feeSats: toNumberSats(resp.fee),
            amountSats: req.amountSats !== undefined ? Math.floor(req.amountSats) : undefined,
            description: req.description
          }
        }

        if (req.method === "spark") {
          const resp = yield* Effect.tryPromise({
            try: () =>
              req.amountSats && req.amountSats > 0
                ? sdk.receivePayment({
                    paymentMethod: {
                      type: "sparkInvoice",
                      amount: BigInt(Math.floor(req.amountSats)),
                      ...(req.description ? { description: req.description } : {})
                    }
                  })
                : sdk.receivePayment({
                    paymentMethod: { type: "sparkAddress" }
                  }),
            catch: (error) =>
              new WalletSdkError({
                code: "receive_spark_failed",
                message: `Failed to generate Spark address/invoice: ${normalizeErrorMessage(error)}`,
                retryable: true
              })
          })
          if (!req.amountSats && resp.paymentRequest) {
            cachedSparkAddress = resp.paymentRequest
            persistStateCache(seed, lastBalanceSats ?? 0, cachedSparkAddress)
          }
          return {
            method: "spark",
            paymentRequest: resp.paymentRequest,
            feeSats: toNumberSats(resp.fee),
            amountSats: req.amountSats !== undefined ? Math.floor(req.amountSats) : undefined,
            description: req.description
          }
        }

        // On-chain Bitcoin deposit address (bc1...)
        const resp = yield* Effect.tryPromise({
          try: () =>
            sdk.receivePayment({
              paymentMethod: { type: "bitcoinAddress" }
            }),
          catch: (error) =>
            new WalletSdkError({
              code: "receive_onchain_failed",
              message: `Failed to generate Bitcoin on-chain deposit address: ${normalizeErrorMessage(error)}`,
              retryable: true
            })
        })
        return {
          method: "onchain",
          paymentRequest: resp.paymentRequest,
          feeSats: toNumberSats(resp.fee)
        }
      }),

    prepareSend: (req) =>
      Effect.gen(function* () {
        if (!req.destination || req.destination.trim().length === 0) {
          return yield* Effect.fail(
            new WalletValidationError({
              code: "empty_destination",
              message: "Enter a Lightning invoice, Lightning Address, Spark address, or Bitcoin on-chain address."
            })
          )
        }
        const seed = yield* requireExistingSeed()
        const sdk = yield* ensureConnected(seed)

        const prepared = yield* Effect.tryPromise({
          try: () => resolveSendPreparation(sdk, req),
          catch: (error): WalletError => {
            if (error instanceof WalletValidationError) return error
            return new WalletSdkError({
              code: "prepare_send_failed",
              message: `Failed to prepare payment: ${normalizeErrorMessage(error)}`,
              retryable: true
            })
          }
        })

        const policyFile = readWalletPolicyFileSync(paths.policyPath)
        const policyEvaluation = yield* evaluateSpendPolicy({
          policyFile,
          amountSats: prepared.amountSats,
          isOnchain: prepared.isOnchain,
          source: req.source
        })

        return {
          destination: req.destination.trim(),
          destinationKind: prepared.destinationKind,
          amountSats: prepared.amountSats,
          feeSats: prepared.feeSats,
          totalSats: prepared.amountSats + prepared.feeSats,
          isOnchain: prepared.isOnchain,
          confirmationSpeed: prepared.confirmationSpeed,
          onchainFeeQuote: prepared.onchainFeeQuote,
          description: prepared.description,
          policyEvaluation
        }
      }),

    send: (req) =>
      Effect.gen(function* () {
        if (!req.destination || req.destination.trim().length === 0) {
          return yield* Effect.fail(
            new WalletValidationError({
              code: "empty_destination",
              message: "Payment destination is required."
            })
          )
        }
        const seed = yield* requireExistingSeed()
        const sdk = yield* ensureConnected(seed)

        const prepared = yield* Effect.tryPromise({
          try: () => resolveSendPreparation(sdk, req),
          catch: (error): WalletError => {
            if (error instanceof WalletValidationError) return error
            return new WalletSdkError({
              code: "prepare_send_failed",
              message: `Failed to prepare payment: ${normalizeErrorMessage(error)}`,
              retryable: true
            })
          }
        })

        const policyFile = readWalletPolicyFileSync(paths.policyPath)
        yield* evaluateSpendPolicy({
          policyFile,
          amountSats: prepared.amountSats,
          isOnchain: prepared.isOnchain,
          source: req.source
        })

        const idempotencyKey = req.idempotencyKey?.trim() || crypto.randomUUID()

        const sent = yield* Effect.tryPromise({
          try: async () => {
            if (prepared.mode === "lnurl") {
              return await sdk.lnurlPay({
                prepareResponse: prepared.prepareResponse,
                idempotencyKey
              })
            }
            return await sdk.sendPayment({
              prepareResponse: prepared.prepareResponse,
              ...(prepared.sendOptions ? { options: prepared.sendOptions } : {}),
              idempotencyKey
            })
          },
          catch: (error): WalletError => {
            const msg = normalizeErrorMessage(error)
            if (isAmbiguousTransportError(msg)) {
              return new WalletOutcomeUnknownError({
                idempotencyUuid: idempotencyKey,
                message: `Payment outcome uncertain due to network interruption (idempotencyKey=${idempotencyKey}). Check wallet history before retrying.`
              })
            }
            return new WalletSdkError({
              code: "send_payment_failed",
              message: `Payment failed: ${msg}`,
              retryable: false
            })
          }
        })

        const amountSats = toNumberSats(sent.payment.amount) || prepared.amountSats
        const feeSats = toNumberSats(sent.payment.fees) || prepared.feeSats

        recordWalletSpendSync(paths.policyPath, {
          idempotencyUuid: idempotencyKey,
          amountSats,
          feeSats,
          kind: prepared.isOnchain
            ? "onchain"
            : prepared.mode === "lnurl"
              ? "lnurl"
              : prepared.destinationKind === "spark_address" || prepared.destinationKind === "spark_invoice"
                ? "spark"
                : "lightning",
          destinationPreview: truncateMiddle(req.destination.trim(), 16, 10),
          timestampMs: Date.now(),
          source: req.source
        })

        // Refresh balance right after send so TUI under-rail sats badge updates immediately
        const afterStatus = yield* Effect.catch(refreshFromSdk(sdk, seed, false), () =>
          Effect.succeed(buildStatusSnapshot(true))
        )

        const txId = extractPaymentTxId(sent.payment.details)
        return {
          paymentId: sent.payment.id,
          idempotencyKey,
          status: mapPaymentStatus(sent.payment.status),
          destinationKind: prepared.destinationKind,
          amountSats,
          feeSats,
          balanceAfterSats: afterStatus.balanceSats,
          ...(txId !== undefined ? { txId } : {})
        }
      }),

    listPayments: (opts) =>
      Effect.gen(function* () {
        const seed = yield* requireExistingSeed()
        const sdk = yield* ensureConnected(seed)
        const resp = yield* Effect.tryPromise({
          try: () =>
            sdk.listPayments({
              offset: opts?.offset ?? 0,
              limit: opts?.limit ?? 25
            }),
          catch: (error) =>
            new WalletSdkError({
              code: "list_payments_failed",
              message: `Failed to list wallet payments: ${normalizeErrorMessage(error)}`,
              retryable: true
            })
        })
        return resp.payments.map((p): WalletPaymentItem => ({
          id: p.id,
          direction: String(p.paymentType).toLowerCase() === "send" ? "send" : "receive",
          status: mapPaymentStatus(p.status),
          amountSats: toNumberSats(p.amount),
          feeSats: toNumberSats(p.fees),
          timestamp: Number.isFinite(p.timestamp) ? p.timestamp : 0,
          method: mapPaymentMethod(p.method),
          description: extractPaymentDescription(p.details),
          txId: extractPaymentTxId(p.details)
        }))
      }),

    listUnclaimedDeposits: () =>
      Effect.gen(function* () {
        const seed = yield* requireExistingSeed()
        const sdk = yield* ensureConnected(seed)
        const resp = yield* Effect.tryPromise({
          try: () => sdk.listUnclaimedDeposits({}),
          catch: (error) =>
            new WalletSdkError({
              code: "list_deposits_failed",
              message: `Failed to list unclaimed deposits: ${normalizeErrorMessage(error)}`,
              retryable: true
            })
        })
        return resp.deposits.map((d): WalletUnclaimedDeposit => ({
          txid: d.txid,
          vout: d.vout,
          amountSats: toNumberSats(d.amountSats),
          claimError: d.claimError ? String(d.claimError.type) : undefined
        }))
      }),

    claimDeposit: (req) =>
      Effect.gen(function* () {
        const seed = yield* requireExistingSeed()
        const sdk = yield* ensureConnected(seed)
        const resp = yield* Effect.tryPromise({
          try: () =>
            sdk.claimDeposit({
              txid: req.txid,
              vout: req.vout,
              maxFee:
                req.maxFeeSats !== undefined
                  ? { type: "fixed", amount: Math.max(0, Math.floor(req.maxFeeSats)) }
                  : { type: "networkRecommended", leewaySatPerVbyte: 2 }
            }),
          catch: (error) =>
            new WalletSdkError({
              code: "claim_deposit_failed",
              message: `Failed to claim on-chain deposit: ${normalizeErrorMessage(error)}`,
              retryable: true
            })
        })
        yield* Effect.ignore(refreshFromSdk(sdk, seed, false))
        return {
          paymentId: resp.payment.id,
          amountSats: toNumberSats(resp.payment.amount),
          feeSats: toNumberSats(resp.payment.fees)
        }
      }),

    getPolicy: () => readWalletPolicyFileSync(paths.policyPath).policy,

    updatePolicy: (patch) => saveWalletSpendPolicySync(paths.policyPath, patch),

    disconnect: () =>
      Effect.promise(async () => {
        if (connectedSdk) {
          const sdk = connectedSdk
          connectedSdk = null
          try {
            await sdk.disconnect()
          } catch {
            // Ignore shutdown errors
          }
        }
      })
  }
}

export function makeSparkWalletLive(options: SparkWalletRuntimeOptions = {}): Layer.Layer<SparkWallet> {
  return Layer.effect(
    SparkWallet,
    Effect.acquireRelease(
      Effect.sync(() => createSparkWalletClient(options)),
      (client) => client.disconnect()
    )
  )
}
