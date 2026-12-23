import * as crypto from "node:crypto"
import * as fs from "node:fs"
import type * as BreezSdkTypes from "@breeztech/breez-sdk-spark"
import { resolveKnownSovereignAgent } from "@openagentsinc/shared/explorer.ts"
import { npubToPubkeyHex, pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import { Context, Effect, Layer, Semaphore } from "effect"
import {
  normalizeMnemonicPhrase,
  scrubBip39MnemonicsInText,
  validateBip39Mnemonic
} from "./bip39Nip06.ts"
import {
  hasInitializedWalletSeedSync,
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
  WalletPolicyError,
  WalletSdkError,
  WalletValidationError,
  type WalletError
} from "./errors.ts"
import { classifyWalletDestination, truncateMiddle, type WalletDestinationKind } from "./format.ts"
import {
  installBetterSqliteNodeCompat,
  registerBreezSdkConnection,
  unregisterBreezSdkConnection
} from "./nodeSqliteCompat.ts"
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
export type OnchainConfirmationSpeed = BreezSdkTypes.OnchainConfirmationSpeed
export type WalletActionSource = "user_tui" | "agent_tool" | "cli"

export interface WalletStatus {
  readonly initialized: boolean
  readonly connected: boolean
  readonly network: "mainnet" | "regtest"
  readonly balanceSats: number
  readonly pendingReceiveSats?: number | undefined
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
  readonly resolvedDestination?: string | undefined
  readonly recipientNpub?: string | undefined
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
  /**
   * Optional quote pin: reject with `WalletPolicyError({ code: "quote_exceeded" })`
   * before broadcast if the live prepared `amountSats + feeSats` exceeds this bound.
   */
  readonly maxApprovedTotalSats?: number | undefined
  /**
   * Optional quote pin: reject with `WalletPolicyError({ code: "quote_exceeded" })`
   * before broadcast if the live prepared `feeSats` exceeds this bound.
   */
  readonly maxApprovedFeeSats?: number | undefined
}

export interface WalletSendResult {
  readonly paymentId: string
  readonly idempotencyKey: string
  readonly status: "completed" | "pending" | "failed"
  readonly destinationKind: WalletDestinationKind
  readonly resolvedDestination?: string | undefined
  readonly recipientNpub?: string | undefined
  readonly amountSats: number
  readonly feeSats: number
  readonly balanceAfterSats: number
  readonly txId?: string | undefined
  readonly preimageHex?: string | undefined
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
  readonly vout?: number | undefined
  readonly preimageHex?: string | undefined
  readonly destinationAddress?: string | undefined
}

export interface WalletUnclaimedDeposit {
  readonly txid: string
  readonly vout: number
  readonly amountSats: number
  readonly claimError?: string | undefined
}

export interface WalletClaimDepositResult {
  readonly paymentId: string
  readonly amountSats: number
  readonly feeSats: number
  readonly outcome?: "settled" | "submitted" | undefined
}

export interface WalletConfig extends WalletCustodyOptions {
  readonly apiKey?: string | undefined
}

// ---------------------------------------------------------------------------
// Breez Spark SDK 0.32.0 typed surface (lazy-loaded so Frame #1 stays <1ms)
// ---------------------------------------------------------------------------

export type BreezSdkInstance = Pick<
  BreezSdkTypes.BreezSdk,
  | "getInfo"
  | "syncWallet"
  | "receivePayment"
  | "parse"
  | "prepareSendPayment"
  | "sendPayment"
  | "prepareLnurlPay"
  | "lnurlPay"
  | "listPayments"
  | "listUnclaimedDeposits"
  | "claimDeposit"
  | "disconnect"
>

export interface BreezSdkModule {
  readonly defaultConfig: (network: BreezSdkTypes.Network) => BreezSdkTypes.Config
  readonly defaultServerConfig?:
    | ((network: BreezSdkTypes.Network) => BreezSdkTypes.Config)
    | undefined
  readonly connect: (request: BreezSdkTypes.ConnectRequest) => Promise<BreezSdkInstance>
}

export interface SparkConfigOptions {
  readonly network: "mainnet" | "regtest" | "bitcoin"
  readonly apiKey?: string | undefined
  readonly preferSparkOverLightning?: boolean | undefined
  readonly lnurlDomain?: string | undefined
}

/**
 * Strips non-Bitcoin cross-chain/stablecoin fields unconditionally per `AGENTS.md`
 * (Bitcoin-only wallet — no stablecoins, tokens, EVM, Solana, or cross-chain rails).
 */
export function buildBitcoinOnlySparkConfig<T extends object = BreezSdkTypes.Config>(
  baseFactory: (network: "mainnet" | "regtest") => T,
  options: SparkConfigOptions
): T {
  const sdkNet: "mainnet" | "regtest" = options.network === "regtest" ? "regtest" : "mainnet"
  const raw: Record<string, unknown> = { ...(baseFactory(sdkNet) as Record<string, unknown>) }
  delete raw["crossChainConfig"]
  delete raw["stableBalanceConfig"]
  delete raw["realTimeSyncServerUrl"]

  const tokenOpt = raw["tokenOptimizationConfig"]
  if (typeof tokenOpt === "object" && tokenOpt !== null) {
    raw["tokenOptimizationConfig"] = {
      ...(tokenOpt as Record<string, unknown>),
      autoEnabled: false
    }
  }

  // Disable background SSP leaf-swap auto-optimization (#15014): short-lived CLI
  // processes (earn sell, wallet status --sync) disconnect & exit seconds after
  // receiving a Spark transfer, which orphans `purpose = 'Swap'` rows in
  // `brz_tree_reservations` and locks freshly received leaves for 5 minutes
  // (`Failed to select leaves after all retries`). On-demand leaf splitting inside
  // `sendPayment` still runs synchronously whenever a payment needs smaller leaves.
  const leafOpt = raw["leafOptimizationConfig"]
  if (typeof leafOpt === "object" && leafOpt !== null) {
    raw["leafOptimizationConfig"] = {
      ...(leafOpt as Record<string, unknown>),
      autoEnabled: false
    }
  } else {
    raw["leafOptimizationConfig"] = {
      autoEnabled: false,
      multiplicity: 1
    }
  }

  const apiKey = options.apiKey?.trim() || undefined
  if (apiKey) {
    raw["apiKey"] = apiKey
  }
  if (options.preferSparkOverLightning !== undefined) {
    raw["preferSparkOverLightning"] = options.preferSparkOverLightning
  }
  if (options.lnurlDomain) {
    raw["lnurlDomain"] = options.lnurlDomain
  }
  return raw as T
}

function isRetryableSparkLeafSelectionError(message: string): boolean {
  return /failed to select leaves|no leaves available|leaf.*(?:locked|pending|swap)/i.test(message)
}

export function isProxyBlockedTransportError(message: string): boolean {
  return (
    /blocked by https_proxy/i.test(message) ||
    /http proxy (?:blocked|authentication failed)/i.test(message) ||
    /http proxy (?:connect )?tunnel to .* (?:failed|closed) before (?:tunnel|tls)/i.test(message) ||
    /http proxy connect to .* failed with status (?:401|403|407|451)\b/i.test(message)
  )
}

function isTransientSparkSyncError(message: string): boolean {
  if (isProxyBlockedTransportError(message)) return false
  return /socket hang up|econnreset|etimedout|timed out|epipe|connection error|transport error/i.test(
    message
  )
}

function formatSparkSyncFailureDetail(detail: string): string {
  if (isProxyBlockedTransportError(detail)) {
    return `Spark wallet sync blocked by HTTPS_PROXY (${detail}). Allowlist Spark endpoints (0.spark.lightspark.com, spark-operator.breez.technology, 2.spark.flashnet.xyz, nd1.breez.technology, breez.tips) in your proxy or NO_PROXY.`
  }
  return `Spark wallet sync failed: ${detail}`
}

async function syncWalletStrict(sdk: BreezSdkInstance): Promise<void> {
  const maxAttempts = 2
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const syncRes = (await sdk.syncWallet({})) as
      | {
          readonly lastSyncError?:
            | { readonly type?: string | undefined; readonly message?: string | undefined }
            | undefined
        }
      | undefined
    if (!syncRes?.lastSyncError) {
      return
    }
    const detail =
      syncRes.lastSyncError.message ??
      syncRes.lastSyncError.type ??
      "Unknown Spark sync error"
    if (attempt < maxAttempts && isTransientSparkSyncError(detail)) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      continue
    }
    throw new Error(formatSparkSyncFailureDetail(detail))
  }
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

function mapPaymentStatus(
  raw: BreezSdkTypes.PaymentStatus | string
): "completed" | "pending" | "failed" {
  const lower = String(raw).toLowerCase()
  if (lower === "completed" || lower === "succeeded") return "completed"
  if (lower === "failed") return "failed"
  return "pending"
}

function mapPaymentMethod(
  raw: BreezSdkTypes.PaymentMethod | string
): "lightning" | "spark" | "onchain" | "deposit" | "withdraw" | "unknown" {
  const lower = String(raw).toLowerCase()
  if (lower === "lightning") return "lightning"
  if (lower === "spark") return "spark"
  if (lower === "deposit") return "deposit"
  if (lower === "withdraw") return "withdraw"
  if (lower.includes("bitcoin") || lower.includes("onchain")) return "onchain"
  return "unknown"
}

function extractPaymentDescription(
  details: BreezSdkTypes.PaymentDetails | undefined
): string | undefined {
  if (!details) return undefined
  switch (details.type) {
    case "lightning":
      if (details.description && details.description.length > 0) return details.description
      if (details.lnurlPayInfo?.comment && details.lnurlPayInfo.comment.length > 0) {
        return details.lnurlPayInfo.comment
      }
      if (
        details.lnurlReceiveMetadata?.senderComment &&
        details.lnurlReceiveMetadata.senderComment.length > 0
      ) {
        return details.lnurlReceiveMetadata.senderComment
      }
      return undefined
    case "spark":
    case "token":
      if (details.invoiceDetails?.description && details.invoiceDetails.description.length > 0) {
        return details.invoiceDetails.description
      }
      return undefined
    case "withdraw":
    case "deposit":
      return undefined
  }
}

function extractPaymentTxId(details: BreezSdkTypes.PaymentDetails | undefined): string | undefined {
  if (!details) return undefined
  switch (details.type) {
    case "withdraw":
    case "deposit":
      return details.txId.length > 0 ? details.txId : undefined
    case "lightning":
      return details.htlcDetails.paymentHash.length > 0
        ? details.htlcDetails.paymentHash
        : undefined
    case "spark":
      return details.htlcDetails?.paymentHash && details.htlcDetails.paymentHash.length > 0
        ? details.htlcDetails.paymentHash
        : undefined
    case "token":
      return details.txHash.length > 0 ? details.txHash : undefined
  }
}

function normalizeHex64Preimage(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  return /^[0-9a-f]{64}$/i.test(trimmed) && !/^0+$/.test(trimmed)
    ? trimmed.toLowerCase()
    : undefined
}

function extractPaymentPreimageHex(
  details: BreezSdkTypes.PaymentDetails | undefined
): string | undefined {
  if (!details) return undefined
  if (details.type === "lightning" || details.type === "spark") {
    return (
      normalizeHex64Preimage(details.htlcDetails?.preimage) ??
      normalizeHex64Preimage((details as unknown as Record<string, unknown>)["preimage"])
    )
  }
  return undefined
}

const RETRYABLE_SDK_ERROR_KINDS: ReadonlySet<BreezSdkTypes.SdkErrorKind> = new Set([
  "networkError",
  "chainServiceError",
  "sparkError",
  "depositClaimInProgress",
  "optimizationAlreadyRunning",
  "optimizationCancelled"
])

const NON_RETRYABLE_SDK_ERROR_KINDS: ReadonlySet<BreezSdkTypes.SdkErrorKind> = new Set([
  "insufficientFunds",
  "invalidUuid",
  "invalidInput",
  "conversionAmountOutOfRange",
  "crossChainAmountOutOfRange",
  "crossChainRouteUnavailable",
  "crossChainDisabled",
  "maxDepositClaimFeeExceeded",
  "missingUtxo",
  "depositTooSmall",
  "refundReplacementFeeTooLow",
  "lnurlError",
  "signer",
  "insufficientCpfpFunds",
  "tokenAllowance",
  "storageError"
])

export function extractSdkErrorKind(error: unknown): BreezSdkTypes.SdkErrorKind | undefined {
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { readonly kind?: unknown }).kind
    if (typeof kind === "string" && kind.length > 0) {
      return kind as BreezSdkTypes.SdkErrorKind
    }
  }
  return undefined
}

export function isRetryableSdkError(error: unknown, fallbackRetryable: boolean): boolean {
  const kind = extractSdkErrorKind(error)
  if (kind !== undefined) {
    if (RETRYABLE_SDK_ERROR_KINDS.has(kind)) return true
    if (NON_RETRYABLE_SDK_ERROR_KINDS.has(kind)) return false
  }
  return fallbackRetryable
}

export function normalizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return scrubBip39MnemonicsInText(raw).text
}

function isAmbiguousTransportError(error: unknown, message: string): boolean {
  const kind = extractSdkErrorKind(error)
  if (kind === "networkError") {
    return true
  }
  if (kind !== undefined && NON_RETRYABLE_SDK_ERROR_KINDS.has(kind)) {
    return false
  }
  const lower = message.toLowerCase()
  return (
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("econnreset") ||
    lower.includes("socket hang up") ||
    lower.includes("network")
  )
}

function mapSdkErrorCode(baseCode: string, error: unknown): string {
  const rawMsg = error instanceof Error ? error.message : String(error)
  if (isProxyBlockedTransportError(rawMsg)) return "proxy_blocked"
  const kind = extractSdkErrorKind(error)
  if (kind === "networkError") return "breez_network_error"
  if (kind === "insufficientFunds") return "insufficient_funds"
  if (kind === "invalidInput") return "invalid_input"
  if (kind === "invalidUuid") return "invalid_idempotency_key"
  return baseCode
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
  readonly getStatus: (opts?: {
    readonly sync?: boolean | undefined
  }) => Effect.Effect<WalletStatus, WalletError>
  readonly initWallet: () => Effect.Effect<
    { readonly status: WalletStatus; readonly mnemonic: string; readonly newlyCreated: boolean },
    WalletError
  >
  readonly importMnemonic: (
    mnemonic: string,
    opts?: { readonly force?: boolean | undefined }
  ) => Effect.Effect<WalletStatus, WalletError>
  readonly revealMnemonic: () => Effect.Effect<string, WalletError>
  readonly syncBalance: () => Effect.Effect<WalletStatus, WalletError>
  readonly receive: (req: WalletReceiveRequest) => Effect.Effect<WalletReceiveResult, WalletError>
  readonly prepareSend: (
    req: WalletSendPrepareRequest
  ) => Effect.Effect<WalletSendQuote, WalletError>
  readonly send: (req: WalletSendRequest) => Effect.Effect<WalletSendResult, WalletError>
  readonly listPayments: (opts?: {
    readonly limit?: number | undefined
    readonly offset?: number | undefined
  }) => Effect.Effect<ReadonlyArray<WalletPaymentItem>, WalletError>
  readonly listUnclaimedDeposits: () => Effect.Effect<
    ReadonlyArray<WalletUnclaimedDeposit>,
    WalletError
  >
  readonly claimDeposit: (req: {
    readonly txid: string
    readonly vout: number
    readonly maxFeeSats?: number | undefined
  }) => Effect.Effect<WalletClaimDepositResult, WalletError>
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
   * Optional injected SDK loader for testing with a typed Breez SDK stub
   * without touching live network sockets.
   */
  readonly loadSdkModule?: (() => Promise<BreezSdkModule>) | undefined
  /**
   * Optional deterministic clock source (defaults to `Date.now`).
   */
  readonly now?: (() => number) | undefined
  /**
   * Optional async resolver mapping a peer `npub` / `pubkeyHex` to a payable
   * Spark (`spark1...` / `sp1...`) or Lightning (`user@domain`) destination.
   */
  readonly resolvePeerDestination?:
    | ((input: {
        readonly npub: string
        readonly pubkeyHex: string
      }) => Promise<string | null | undefined>)
    | undefined
}

const MAX_IN_PROCESS_PEER_ENTRIES = 256
const inProcessPeerSparkDirectory = new Map<string, { readonly sparkAddress: string; readonly npub: string }>()

export function registerWalletPeerSparkAddress(
  npubOrPubkey: string,
  sparkAddress: string
): void {
  const cleanAddr = sparkAddress.trim()
  if (!cleanAddr) return
  const cleanKey = npubOrPubkey.trim().toLowerCase()
  let pubkeyHex: string | null = null
  let npub: string | null = null
  if (cleanKey.startsWith("npub1")) {
    pubkeyHex = npubToPubkeyHex(cleanKey)
    npub = pubkeyHex ? cleanKey : null
  } else if (/^[0-9a-f]{64}$/.test(cleanKey)) {
    pubkeyHex = cleanKey
    npub = pubkeyHexToNpub(cleanKey)
  }
  if (!pubkeyHex || !npub) return
  if (inProcessPeerSparkDirectory.size >= MAX_IN_PROCESS_PEER_ENTRIES) {
    const oldest = inProcessPeerSparkDirectory.keys().next().value
    if (oldest !== undefined) inProcessPeerSparkDirectory.delete(oldest)
  }
  const entry = { sparkAddress: cleanAddr, npub }
  inProcessPeerSparkDirectory.set(npub, entry)
  inProcessPeerSparkDirectory.set(pubkeyHex, entry)
}

export function resolveWalletPeerDestinationSync(
  rawQuery: string,
  env: NodeJS.ProcessEnv = process.env
): { readonly paymentDestination: string; readonly recipientNpub: string } | null {
  const trimmed = rawQuery.trim()
  if (!trimmed) return null

  const knownSov = resolveKnownSovereignAgent(trimmed)
  if (knownSov) {
    if (/^(bc1|tb1|bcrt1)/i.test(trimmed)) {
      return { paymentDestination: trimmed, recipientNpub: knownSov.npub }
    }
    return { paymentDestination: knownSov.sparkAddress, recipientNpub: knownSov.npub }
  }

  const stripped = trimmed.toLowerCase().startsWith("nostr:")
    ? trimmed.slice("nostr:".length).trim()
    : trimmed.toLowerCase().startsWith("npub:")
      ? trimmed.slice("npub:".length).trim()
      : trimmed

  const pubkeyHex = stripped.toLowerCase().startsWith("npub1")
    ? npubToPubkeyHex(stripped)
    : /^[0-9a-f]{64}$/i.test(stripped)
      ? stripped.toLowerCase()
      : null

  if (!pubkeyHex) {
    for (const [, peer] of inProcessPeerSparkDirectory) {
      if (peer.sparkAddress.toLowerCase() === trimmed.toLowerCase()) {
        return { paymentDestination: trimmed, recipientNpub: peer.npub }
      }
    }
    return null
  }

  const npub = pubkeyHexToNpub(pubkeyHex)
  const dirJson = env.OA_WALLET_NPUB_DIRECTORY_JSON?.trim()
  if (dirJson) {
    try {
      const parsed = JSON.parse(dirJson) as Record<string, unknown>
      const hit = parsed[npub] ?? parsed[pubkeyHex]
      if (typeof hit === "string" && hit.trim().length > 0) {
        return { paymentDestination: hit.trim(), recipientNpub: npub }
      }
    } catch {
      // Ignore malformed directory env JSON
    }
  }

  const inMem = inProcessPeerSparkDirectory.get(npub) ?? inProcessPeerSparkDirectory.get(pubkeyHex)
  if (inMem) {
    return { paymentDestination: inMem.sparkAddress, recipientNpub: inMem.npub }
  }

  return null
}

export async function loadBreezSparkSdkModule(): Promise<BreezSdkModule> {
  installBetterSqliteNodeCompat()
  return await import("@breeztech/breez-sdk-spark")
}

const defaultLoadBreezModule = loadBreezSparkSdkModule

  type PreparedSendPlan =
    | {
        readonly mode: "lnurl"
        readonly resolvedDestination: string
        readonly recipientNpub?: string | undefined
        readonly destinationKind: WalletDestinationKind
        readonly isOnchain: false
        readonly amountSats: number
        readonly feeSats: number
        readonly onchainFeeQuote?: undefined
        readonly confirmationSpeed?: undefined
        readonly description?: string | undefined
        readonly prepareResponse: BreezSdkTypes.PrepareLnurlPayResponse
        readonly sendOptions?: undefined
      }
    | {
        readonly mode: "direct"
        readonly resolvedDestination: string
        readonly recipientNpub?: string | undefined
        readonly destinationKind: WalletDestinationKind
        readonly isOnchain: boolean
        readonly amountSats: number
        readonly feeSats: number
        readonly onchainFeeQuote?: WalletOnchainFeeQuote | undefined
        readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
        readonly description?: string | undefined
        readonly prepareResponse: BreezSdkTypes.PrepareSendPaymentResponse
        readonly sendOptions?: BreezSdkTypes.SendPaymentOptions | undefined
      }

export function createSparkWalletClient(options: SparkWalletRuntimeOptions = {}): SparkWalletApi {
  const effectiveEnv = options.env ?? process.env
  const network = options.network ?? resolveWalletNetwork(effectiveEnv)
  const paths = resolveWalletPaths({ ...options, env: effectiveEnv, network })
  const loadSdkModule = options.loadSdkModule ?? defaultLoadBreezModule
  const now = options.now ?? (() => Date.now())
  const sendSemaphore = Semaphore.makeUnsafe(1)

  let connectedSdk: BreezSdkInstance | null = null
  let connectPromise: Promise<BreezSdkInstance> | null = null
  let trackedRealConnection = false
  let disconnectEpoch = 0
  let cachedSeed: WalletSeedMaterial | null = null
  let cachedSparkAddress: string | null = null
  let lastBalanceSats: number | null = null
  let lastPendingReceiveSats = 0
  let lastSyncedAtMs: number | null = null

  // Hydrate non-secret cache immediately (synchronous <1ms) — only reuse
  // balance/sparkAddress when cached network matches the active network.
  const initialCache = readCachedWalletStateSync(paths.statePath)
  if (initialCache && initialCache.network === network) {
    cachedSparkAddress = initialCache.sparkAddress
    lastBalanceSats = initialCache.balanceSats
    lastSyncedAtMs = initialCache.lastSyncedAtMs
  }

  function persistStateCache(
    seed: WalletSeedMaterial | null,
    balanceSats: number,
    sparkAddress: string | null
  ): void {
    const state: WalletCachedState = {
      schemaVersion: 1,
      initialized: seed !== null,
      network,
      balanceSats: Math.max(0, Math.floor(balanceSats)),
      sparkAddress,
      npub: seed?.npub ?? null,
      pubkeyHex: seed?.pubkeyHex ?? null,
      storageBackend: seed?.storageBackend ?? null,
      lastSyncedAtMs
    }
    if (seed?.npub && sparkAddress) {
      registerWalletPeerSparkAddress(seed.npub, sparkAddress)
    }
    try {
      writeCachedWalletStateSync(paths.statePath, state)
    } catch {
      // Non-fatal: cache file write failure never breaks wallet ops
    }
  }

  function buildStatusSnapshot(connected: boolean): WalletStatus {
    const env = options.env ?? process.env
    const policyFile = readWalletPolicyFileSync(paths.policyPath)
    const spentLast24hSats = computeSpentLast24hSats(policyFile.ledger, now(), "policy_enforced")
    const remainingDailySats = Math.max(0, policyFile.policy.dailySpendLimitSats - spentLast24hSats)
    const diskCache = readCachedWalletStateSync(paths.statePath)
    const networkCache = diskCache && diskCache.network === network ? diskCache : null

    const hasEnvSeed = Boolean(
      env.OPENAGENTS_WALLET_MNEMONIC?.trim() || env.OA_WALLET_MNEMONIC?.trim()
    )
    const initialized =
      cachedSeed !== null ||
      diskCache?.initialized === true ||
      hasEnvSeed ||
      fs.existsSync(paths.encryptedSeedPath) ||
      fs.existsSync(paths.legacyPlaintextSeedPath) ||
      hasInitializedWalletSeedSync({ ...options, env, network })

    return {
      initialized,
      connected,
      network,
      balanceSats: lastBalanceSats ?? networkCache?.balanceSats ?? 0,
      ...(lastPendingReceiveSats > 0 ? { pendingReceiveSats: lastPendingReceiveSats } : {}),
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

  async function disconnectInternal(): Promise<void> {
    disconnectEpoch += 1
    const inFlight = connectPromise
    connectPromise = null
    const existing = connectedSdk
    connectedSdk = null

    if (inFlight) {
      try {
        const sdk = await inFlight
        if (sdk !== existing) {
          try {
            await sdk.disconnect()
          } catch {
            // Ignore shutdown errors
          }
        }
      } catch {
        // Ignore connect errors during disconnect
      }
    }

    if (existing) {
      try {
        await existing.disconnect()
      } catch {
        // Ignore shutdown errors
      }
    }

    if (trackedRealConnection) {
      trackedRealConnection = false
      unregisterBreezSdkConnection()
    }
  }

  function ensureConnected(
    seed: WalletSeedMaterial
  ): Effect.Effect<BreezSdkInstance, WalletSdkError> {
    if (connectedSdk) {
      return Effect.succeed(connectedSdk)
    }
    return Effect.tryPromise({
      try: async () => {
        if (connectedSdk) return connectedSdk
        if (!connectPromise) {
          const connectEpoch = disconnectEpoch
          const isRealModule = loadSdkModule === defaultLoadBreezModule
          const pending = (async () => {
            fs.mkdirSync(paths.storageDir, { recursive: true, mode: 0o700 })
            const mod = await loadSdkModule()
            if (isRealModule && !trackedRealConnection) {
              trackedRealConnection = true
              registerBreezSdkConnection()
            }
            const config = buildBitcoinOnlySparkConfig(mod.defaultConfig, {
              network,
              apiKey: resolveBreezApiKey({ ...options, env: effectiveEnv })
            })
            let sdk: BreezSdkInstance
            try {
              sdk = await mod.connect({
                config,
                seed: { type: "mnemonic", mnemonic: seed.mnemonic },
                storageDir: paths.storageDir
              })
            } catch (connectErr) {
              if (trackedRealConnection) {
                trackedRealConnection = false
                unregisterBreezSdkConnection()
              }
              throw connectErr
            }
            if (disconnectEpoch !== connectEpoch) {
              await sdk.disconnect().catch(() => {})
              if (trackedRealConnection) {
                trackedRealConnection = false
                unregisterBreezSdkConnection()
              }
              throw new Error("Wallet disconnected while connection was in flight.")
            }
            connectedSdk = sdk
            return sdk
          })().finally(() => {
            if (connectPromise === pending) {
              connectPromise = null
            }
          })
          connectPromise = pending
        }
        return await connectPromise
      },
      catch: (error) =>
        new WalletSdkError({
          code: mapSdkErrorCode("breez_connect_failed", error),
          message: `Failed to connect Breez Spark SDK: ${normalizeErrorMessage(error)}`,
          retryable: isRetryableSdkError(error, true)
        })
    })
  }

  function requireExistingSeed(): Effect.Effect<WalletSeedMaterial, WalletCustodyError> {
    if (cachedSeed) return Effect.succeed(cachedSeed)
    return Effect.gen(function* () {
      const found = yield* readExistingWalletSeed({ ...options, env: effectiveEnv, network })
      if (!found) {
        return yield* Effect.fail(
          new WalletCustodyError({
            code: "wallet_not_initialized",
            message:
              "Bitcoin wallet is not initialized yet. Open /wallet (or run `psionic-code wallet init`) to create or import a 12-word recovery phrase."
          })
        )
      }
      cachedSeed = found
      return found
    })
  }

  function refreshFromSdk(
    sdk: BreezSdkInstance,
    seed: WalletSeedMaterial,
    ensureSynced: boolean
  ): Effect.Effect<WalletStatus, WalletSdkError> {
    return Effect.tryPromise({
      try: async () => {
        if (ensureSynced) {
          await syncWalletStrict(sdk)
        }
        const info = await sdk.getInfo({ ensureSynced })
        const balanceSats = toNumberSats(info.balanceSats)
        let pendingReceiveSats = 0
        try {
          const listed = await sdk.listPayments({ limit: 10 })
          for (const p of listed?.payments ?? []) {
            if (
              String(p.paymentType).toLowerCase() === "receive" &&
              mapPaymentStatus(p.status) === "pending"
            ) {
              pendingReceiveSats += toNumberSats(p.amount)
            }
          }
        } catch {
          // Non-fatal: pending receive summary is best-effort
        }
        lastBalanceSats = balanceSats
        lastPendingReceiveSats = pendingReceiveSats
        lastSyncedAtMs = now()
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
          code: mapSdkErrorCode("breez_sync_failed", error),
          message: `Failed to sync Spark wallet: ${normalizeErrorMessage(error)}`,
          retryable: isRetryableSdkError(error, true)
        })
    })
  }

  async function resolveSendPreparation(
    sdk: BreezSdkInstance,
    req: WalletSendPrepareRequest
  ): Promise<PreparedSendPlan> {
    const rawTrimmed = req.destination.trim()
    let effectiveDestination = rawTrimmed
    let recipientNpub: string | undefined

    const syncResolved = resolveWalletPeerDestinationSync(rawTrimmed, effectiveEnv)
    if (syncResolved) {
      effectiveDestination = syncResolved.paymentDestination
      recipientNpub = syncResolved.recipientNpub
    } else {
      const stripped = rawTrimmed.toLowerCase().startsWith("nostr:")
        ? rawTrimmed.slice("nostr:".length).trim()
        : rawTrimmed.toLowerCase().startsWith("npub:")
          ? rawTrimmed.slice("npub:".length).trim()
          : rawTrimmed
      const maybePubkey = stripped.toLowerCase().startsWith("npub1")
        ? npubToPubkeyHex(stripped)
        : null
      if (maybePubkey) {
        const canonicalNpub = pubkeyHexToNpub(maybePubkey)
        recipientNpub = canonicalNpub
        if (options.resolvePeerDestination) {
          const customDest = await options.resolvePeerDestination({
            npub: canonicalNpub,
            pubkeyHex: maybePubkey
          })
          if (customDest && customDest.trim().length > 0) {
            effectiveDestination = customDest.trim()
          }
        }
      }
    }

    const classified = classifyWalletDestination(effectiveDestination)
    const parsed = await sdk.parse(effectiveDestination)

    // LNURL-Pay or Lightning Address
    if (parsed.type === "lightningAddress" || parsed.type === "lnurlPay") {
      const payRequest: BreezSdkTypes.LnurlPayRequestDetails =
        parsed.type === "lightningAddress" ? parsed.payRequest : parsed
      const amountSats = req.amountSats ? Math.floor(req.amountSats) : 0
      if (amountSats <= 0) {
        throw new WalletValidationError({
          code: "amount_required",
          message: "Lightning Address / LNURL-Pay requires a positive amountSats."
        })
      }
      const prep = await sdk.prepareLnurlPay({
        amount: BigInt(amountSats),
        payRequest,
        ...(req.comment ? { comment: req.comment } : {})
      })
      return {
        mode: "lnurl",
        resolvedDestination: effectiveDestination,
        ...(recipientNpub !== undefined ? { recipientNpub } : {}),
        destinationKind: parsed.type === "lightningAddress" ? "lightning_address" : "lnurl",
        isOnchain: false,
        amountSats: toNumberSats(prep.amountSats),
        feeSats: toNumberSats(prep.feeSats),
        description: req.comment,
        prepareResponse: prep
      }
    }

    if (parsed.type === "crossChainAddress") {
      throw new WalletValidationError({
        code: "unsupported_asset",
        message: "Cross-chain and non-Bitcoin destinations are not supported."
      })
    }

    // Direct sendPayment: BOLT11, Spark address, Spark invoice, Bitcoin on-chain, BIP-21
    const needsAmount =
      parsed.type === "bitcoinAddress" ||
      parsed.type === "sparkAddress" ||
      classified === "bitcoin_onchain" ||
      classified === "spark_address"

    if (needsAmount && (!req.amountSats || req.amountSats <= 0)) {
      throw new WalletValidationError({
        code: "amount_required",
        message: "Sending to an on-chain Bitcoin or Spark address requires a positive amountSats."
      })
    }

    const prep = await sdk.prepareSendPayment({
      paymentRequest: { type: "input", input: effectiveDestination },
      ...(req.amountSats && req.amountSats > 0
        ? { amount: BigInt(Math.floor(req.amountSats)) }
        : {})
    })

    const pm = prep.paymentMethod
    const amountSats = toNumberSats(prep.amount)

    switch (pm.type) {
      case "bitcoinAddress": {
        const speed: OnchainConfirmationSpeed = req.confirmationSpeed ?? "medium"
        const fq = pm.feeQuote
        const fastSats = toNumberSats(fq.speedFast.userFeeSat + fq.speedFast.l1BroadcastFeeSat)
        const mediumSats = toNumberSats(
          fq.speedMedium.userFeeSat + fq.speedMedium.l1BroadcastFeeSat
        )
        const slowSats = toNumberSats(fq.speedSlow.userFeeSat + fq.speedSlow.l1BroadcastFeeSat)
        const feeSats = speed === "fast" ? fastSats : speed === "slow" ? slowSats : mediumSats

        return {
          mode: "direct",
          resolvedDestination: effectiveDestination,
          ...(recipientNpub !== undefined ? { recipientNpub } : {}),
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

      case "bolt11Invoice": {
        const feeSats = toNumberSats(pm.lightningFeeSats ?? pm.sparkTransferFeeSats ?? 0)
        return {
          mode: "direct",
          resolvedDestination: effectiveDestination,
          ...(recipientNpub !== undefined ? { recipientNpub } : {}),
          destinationKind: "bolt11",
          isOnchain: false,
          amountSats,
          feeSats,
          description: pm.invoiceDetails.description,
          prepareResponse: prep,
          sendOptions: {
            type: "bolt11Invoice",
            preferSpark: false
          }
        }
      }

      case "sparkAddress": {
        if (pm.tokenIdentifier) {
          throw new WalletValidationError({
            code: "unsupported_asset",
            message: "Token transfers are not supported in Bitcoin-only wallet mode."
          })
        }
        return {
          mode: "direct",
          resolvedDestination: effectiveDestination,
          ...(recipientNpub !== undefined ? { recipientNpub } : {}),
          destinationKind: "spark_address",
          isOnchain: false,
          amountSats,
          feeSats: toNumberSats(pm.fee),
          prepareResponse: prep
        }
      }

      case "sparkInvoice": {
        if (pm.tokenIdentifier) {
          throw new WalletValidationError({
            code: "unsupported_asset",
            message: "Token invoices are not supported in Bitcoin-only wallet mode."
          })
        }
        return {
          mode: "direct",
          resolvedDestination: effectiveDestination,
          ...(recipientNpub !== undefined ? { recipientNpub } : {}),
          destinationKind: "spark_invoice",
          isOnchain: false,
          amountSats,
          feeSats: toNumberSats(pm.fee),
          description: pm.sparkInvoiceDetails.description,
          prepareResponse: prep
        }
      }

      case "crossChainAddress":
        throw new WalletValidationError({
          code: "unsupported_asset",
          message: "Cross-chain and non-Bitcoin transfers are not supported."
        })
    }
  }

  function resolveSpendRecordKind(
    prepared: PreparedSendPlan
  ): "lightning" | "spark" | "onchain" | "lnurl" {
    if (prepared.isOnchain) return "onchain"
    if (prepared.mode === "lnurl") return "lnurl"
    if (
      prepared.destinationKind === "spark_address" ||
      prepared.destinationKind === "spark_invoice"
    ) {
      return "spark"
    }
    return "lightning"
  }

  return {
    paths,

    getCachedStatus: () => buildStatusSnapshot(connectedSdk !== null),

    getStatus: (opts) =>
      Effect.gen(function* () {
        const existing =
          cachedSeed ?? (yield* readExistingWalletSeed({ ...options, env: effectiveEnv, network }))
        if (!existing) {
          return buildStatusSnapshot(false)
        }
        cachedSeed = existing
        if (opts?.sync === false && !connectedSdk) {
          persistStateCache(
            existing,
            lastBalanceSats ?? initialCache?.balanceSats ?? 0,
            cachedSparkAddress
          )
          return buildStatusSnapshot(false)
        }
        const sdk = yield* ensureConnected(existing)
        return yield* refreshFromSdk(sdk, existing, opts?.sync ?? false)
      }),

    initWallet: () =>
      Effect.gen(function* () {
        const seed = yield* loadOrCreateWalletSeed({ ...options, env: effectiveEnv, network })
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
        // 1. Validate mnemonic & force flag BEFORE disconnecting or clearing any state!
        const normalized = normalizeMnemonicPhrase(mnemonic)
        if (!validateBip39Mnemonic(normalized)) {
          return yield* Effect.fail(
            new WalletCustodyError({
              code: "invalid_mnemonic",
              message: "Invalid BIP-39 mnemonic. Enter 12 or 24 valid English BIP-39 words."
            })
          )
        }

        const existing = yield* readExistingWalletSeed({
          ...options,
          env: effectiveEnv,
          network
        })
        if (existing !== null && !opts?.force) {
          return yield* Effect.fail(
            new WalletCustodyError({
              code: "wallet_already_exists",
              message:
                "A wallet is already initialized. Pass force=true only after backing up your existing recovery phrase."
            })
          )
        }

        // 2. Disconnect old SDK cleanly (including any in-flight connection)
        yield* Effect.promise(() => disconnectInternal())

        // 3. Rotate/wipe network SQLite storageDir so the new seed starts clean
        if (existing !== null || fs.existsSync(paths.storageDir)) {
          fs.rmSync(paths.storageDir, { recursive: true, force: true })
          fs.mkdirSync(paths.storageDir, { recursive: true, mode: 0o700 })
        }

        // 4. Clear in-memory cached state
        cachedSparkAddress = null
        lastBalanceSats = null
        lastSyncedAtMs = null
        cachedSeed = null

        // 5. Persist new seed (Keychain or encrypted seed-v1.enc) and fresh state cache
        const seed = yield* importWalletSeed(normalized, {
          ...options,
          env: effectiveEnv,
          network,
          force: opts?.force
        })
        cachedSeed = seed
        persistStateCache(seed, 0, null)

        // 6. Connect new SDK and sync
        const sdk = yield* ensureConnected(seed)
        return yield* refreshFromSdk(sdk, seed, true)
      }),

    revealMnemonic: () => Effect.map(requireExistingSeed(), (seed) => seed.mnemonic),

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
          if (
            req.amountSats !== undefined &&
            (!Number.isFinite(req.amountSats) || req.amountSats <= 0)
          ) {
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
                  description: {
                    type: "memo",
                    memo: req.description?.trim() || "Psionic Code Lightning Invoice"
                  },
                  ...(req.amountSats !== undefined
                    ? { amountSats: Math.floor(req.amountSats) }
                    : {})
                }
              }),
            catch: (error) =>
              new WalletSdkError({
                code: mapSdkErrorCode("receive_lightning_failed", error),
                message: `Failed to create Lightning invoice: ${normalizeErrorMessage(error)}`,
                retryable: isRetryableSdkError(error, true)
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
                code: mapSdkErrorCode("receive_spark_failed", error),
                message: `Failed to generate Spark address/invoice: ${normalizeErrorMessage(error)}`,
                retryable: isRetryableSdkError(error, true)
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
              code: mapSdkErrorCode("receive_onchain_failed", error),
              message: `Failed to generate Bitcoin on-chain deposit address: ${normalizeErrorMessage(error)}`,
              retryable: isRetryableSdkError(error, true)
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
              message:
                "Enter a Lightning invoice, Lightning Address, Spark address, or Bitcoin on-chain address."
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
              code: mapSdkErrorCode("prepare_send_failed", error),
              message: `Failed to prepare payment: ${normalizeErrorMessage(error)}`,
              retryable: isRetryableSdkError(error, true)
            })
          }
        })

        const policyFile = readWalletPolicyFileSync(paths.policyPath)
        const policyNowMs = now()
        const policyEvaluation = yield* evaluateSpendPolicy({
          policyFile,
          amountSats: prepared.amountSats,
          feeSats: prepared.feeSats,
          isOnchain: prepared.isOnchain,
          source: req.source,
          nowMs: policyNowMs
        }).pipe(
          Effect.catchTag("WalletPolicyError", (policyErr) => {
            if (policyErr.code === "invalid_amount") {
              return Effect.fail(policyErr)
            }
            const spentLast24hSats = computeSpentLast24hSats(
              policyFile.ledger,
              policyNowMs,
              "policy_enforced"
            )
            return Effect.succeed({
              allowed: false,
              requiresInteractiveApproval: false,
              spentLast24hSats,
              remainingDailySats: Math.max(
                0,
                policyFile.policy.dailySpendLimitSats - spentLast24hSats
              ),
              policy: policyFile.policy,
              reason: policyErr.message
            } satisfies SpendPolicyEvaluation)
          })
        )

        return {
          destination: req.destination.trim(),
          ...(prepared.resolvedDestination !== req.destination.trim()
            ? { resolvedDestination: prepared.resolvedDestination }
            : {}),
          ...(prepared.recipientNpub !== undefined ? { recipientNpub: prepared.recipientNpub } : {}),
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
      sendSemaphore.withPermits(1)(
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

          // Enforce spend policy BEFORE connecting to or calling the Spark SDK when
          // the requested destination/amount already violates configured spend limits.
          const idempotencyKey = req.idempotencyKey?.trim() || crypto.randomUUID()
          const preCheckDestKind = classifyWalletDestination(req.destination.trim())
          const preCheckIsOnchain = preCheckDestKind === "bitcoin_onchain"
          if (req.amountSats !== undefined || preCheckIsOnchain) {
            const preCheckPolicyFile = readWalletPolicyFileSync(paths.policyPath)
            yield* evaluateSpendPolicy({
              policyFile: preCheckPolicyFile,
              amountSats: req.amountSats ?? 0,
              feeSats: 0,
              isOnchain: preCheckIsOnchain,
              source: req.source,
              nowMs: now(),
              idempotencyUuid: idempotencyKey
            })
          }

          const sdk = yield* ensureConnected(seed)

          // Always sync the Spark leaf tree before preparing/sending so fresh CLI processes
          // and newly received transfers do not fail with stale leaf-selection errors (#15014).
          yield* Effect.tryPromise({
            try: () => syncWalletStrict(sdk),
            catch: (error): WalletError =>
              new WalletSdkError({
                code: mapSdkErrorCode("breez_sync_failed", error),
                message: `Failed to sync Spark wallet before send: ${normalizeErrorMessage(error)}`,
                retryable: isRetryableSdkError(error, true)
              })
          })

          let prepared = yield* Effect.tryPromise({
            try: () => resolveSendPreparation(sdk, req),
            catch: (error): WalletError => {
              if (error instanceof WalletValidationError) return error
              return new WalletSdkError({
                code: mapSdkErrorCode("prepare_send_failed", error),
                message: `Failed to prepare payment: ${normalizeErrorMessage(error)}`,
                retryable: isRetryableSdkError(error, true)
              })
            }
          })

          // Quote pinning check before broadcast
          const liveTotalSats = prepared.amountSats + prepared.feeSats
          if (req.maxApprovedFeeSats !== undefined && prepared.feeSats > req.maxApprovedFeeSats) {
            return yield* Effect.fail(
              new WalletPolicyError({
                code: "quote_exceeded",
                message: `Prepared fee (${prepared.feeSats.toLocaleString("en-US")} sats) exceeds approved max fee (${req.maxApprovedFeeSats.toLocaleString("en-US")} sats).`,
                requestedSats: prepared.feeSats,
                limitSats: req.maxApprovedFeeSats
              })
            )
          }
          if (req.maxApprovedTotalSats !== undefined && liveTotalSats > req.maxApprovedTotalSats) {
            return yield* Effect.fail(
              new WalletPolicyError({
                code: "quote_exceeded",
                message: `Prepared total (${liveTotalSats.toLocaleString("en-US")} sats) exceeds approved max total (${req.maxApprovedTotalSats.toLocaleString("en-US")} sats).`,
                requestedSats: liveTotalSats,
                limitSats: req.maxApprovedTotalSats
              })
            )
          }

          const policyFile = readWalletPolicyFileSync(paths.policyPath)
          yield* evaluateSpendPolicy({
            policyFile,
            amountSats: prepared.amountSats,
            feeSats: prepared.feeSats,
            isOnchain: prepared.isOnchain,
            source: req.source,
            nowMs: now(),
            idempotencyUuid: idempotencyKey
          })

          const recordKind = resolveSpendRecordKind(prepared)
          const destinationPreview = truncateMiddle(req.destination.trim(), 16, 10)

          const sent = yield* Effect.tryPromise({
            try: async () => {
              if (prepared.mode === "lnurl") {
                return await sdk.lnurlPay({
                  prepareResponse: prepared.prepareResponse,
                  idempotencyKey
                })
              }
              try {
                return await sdk.sendPayment({
                  prepareResponse: prepared.prepareResponse,
                  ...(prepared.sendOptions ? { options: prepared.sendOptions } : {}),
                  idempotencyKey
                })
              } catch (firstErr) {
                const firstMsg = normalizeErrorMessage(firstErr)
                if (
                  !isAmbiguousTransportError(firstErr, firstMsg) &&
                  isRetryableSparkLeafSelectionError(firstMsg)
                ) {
                  // Pre-broadcast Spark leaf-selection contention: re-sync tree and retry once (#15014).
                  await new Promise((resolve) => setTimeout(resolve, 500))
                  await syncWalletStrict(sdk)
                  const rePrepared = await resolveSendPreparation(sdk, req)
                  if (rePrepared.mode !== "direct") {
                    throw firstErr
                  }
                  if (
                    req.maxApprovedFeeSats !== undefined &&
                    rePrepared.feeSats > req.maxApprovedFeeSats
                  ) {
                    throw firstErr
                  }
                  if (
                    req.maxApprovedTotalSats !== undefined &&
                    rePrepared.amountSats + rePrepared.feeSats > req.maxApprovedTotalSats
                  ) {
                    throw firstErr
                  }
                  prepared = rePrepared
                  return await sdk.sendPayment({
                    prepareResponse: rePrepared.prepareResponse,
                    ...(rePrepared.sendOptions ? { options: rePrepared.sendOptions } : {}),
                    idempotencyKey
                  })
                }
                throw firstErr
              }
            },
            catch: (error): WalletError => {
              const msg = normalizeErrorMessage(error)
              if (isAmbiguousTransportError(error, msg)) {
                // Record pending/ambiguous reservation immediately so concurrent or subsequent
                // sends cannot exceed dailySpendLimitSats while outcome is uncertain.
                try {
                  recordWalletSpendSync(paths.policyPath, {
                    idempotencyUuid: idempotencyKey,
                    amountSats: prepared.amountSats,
                    feeSats: prepared.feeSats,
                    kind: recordKind,
                    destinationPreview,
                    timestampMs: now(),
                    source: req.source,
                    status: "pending_unknown"
                  })
                } catch {
                  // Never mask WalletOutcomeUnknownError if policy file write fails
                }
                return new WalletOutcomeUnknownError({
                  idempotencyUuid: idempotencyKey,
                  message: `Payment outcome uncertain due to network interruption (idempotencyKey=${idempotencyKey}). Check wallet history before retrying.`
                })
              }
              return new WalletSdkError({
                code: mapSdkErrorCode("send_payment_failed", error),
                message: `Payment failed: ${msg}`,
                retryable: isRetryableSdkError(error, false)
              })
            }
          })

          const amountSats = toNumberSats(sent.payment.amount) || prepared.amountSats
          const feeSats = toNumberSats(sent.payment.fees) || prepared.feeSats

          recordWalletSpendSync(paths.policyPath, {
            idempotencyUuid: idempotencyKey,
            amountSats,
            feeSats,
            kind: recordKind,
            destinationPreview,
            timestampMs: now(),
            source: req.source,
            status: "settled"
          })

          // Refresh balance right after send so TUI under-rail sats badge updates immediately
          const afterStatus = yield* Effect.catch(refreshFromSdk(sdk, seed, false), () =>
            Effect.succeed(buildStatusSnapshot(true))
          )

          const txId = extractPaymentTxId(sent.payment.details)
          const preimageHex = extractPaymentPreimageHex(sent.payment.details)
          return {
            paymentId: sent.payment.id,
            idempotencyKey,
            status: mapPaymentStatus(sent.payment.status),
            destinationKind: prepared.destinationKind,
            ...(prepared.resolvedDestination !== req.destination.trim()
              ? { resolvedDestination: prepared.resolvedDestination }
              : {}),
            ...(prepared.recipientNpub !== undefined
              ? { recipientNpub: prepared.recipientNpub }
              : {}),
            amountSats,
            feeSats,
            balanceAfterSats: afterStatus.balanceSats,
            ...(txId !== undefined ? { txId } : {}),
            ...(preimageHex !== undefined ? { preimageHex } : {})
          }
        })
      ),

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
              code: mapSdkErrorCode("list_payments_failed", error),
              message: `Failed to list wallet payments: ${normalizeErrorMessage(error)}`,
              retryable: isRetryableSdkError(error, true)
            })
        })
        return resp.payments.map((p): WalletPaymentItem => {
          const txId = extractPaymentTxId(p.details)
          const preimageHex = extractPaymentPreimageHex(p.details)
          const vout =
            p.details && (p.details.type === "deposit" || p.details.type === "withdraw")
              ? p.details.vout
              : undefined
          const destinationAddress =
            p.details && p.details.type === "withdraw"
              ? p.details.destinationAddress
              : undefined
          return {
            id: p.id,
            direction: p.paymentType === "send" ? "send" : "receive",
            status: mapPaymentStatus(p.status),
            amountSats: toNumberSats(p.amount),
            feeSats: toNumberSats(p.fees),
            timestamp: Number.isFinite(p.timestamp) ? p.timestamp : 0,
            method: mapPaymentMethod(p.method),
            description: extractPaymentDescription(p.details),
            ...(txId !== undefined ? { txId } : {}),
            ...(vout !== undefined ? { vout } : {}),
            ...(preimageHex !== undefined ? { preimageHex } : {}),
            ...(destinationAddress !== undefined ? { destinationAddress } : {})
          }
        })
      }),

    listUnclaimedDeposits: () =>
      Effect.gen(function* () {
        const seed = yield* requireExistingSeed()
        const sdk = yield* ensureConnected(seed)
        const resp = yield* Effect.tryPromise({
          try: () => sdk.listUnclaimedDeposits({}),
          catch: (error) =>
            new WalletSdkError({
              code: mapSdkErrorCode("list_deposits_failed", error),
              message: `Failed to list unclaimed deposits: ${normalizeErrorMessage(error)}`,
              retryable: isRetryableSdkError(error, true)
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
              maxFee: {
                onchain:
                  req.maxFeeSats !== undefined
                    ? { type: "fixed", amount: Math.max(0, Math.floor(req.maxFeeSats)) }
                    : { type: "networkRecommended", leewaySatPerVbyte: 2 }
              }
            }),
          catch: (error) =>
            new WalletSdkError({
              code: mapSdkErrorCode("claim_deposit_failed", error),
              message: `Failed to claim on-chain deposit: ${normalizeErrorMessage(error)}`,
              retryable: isRetryableSdkError(error, true)
            })
        })

        const outcome = resp.outcome
        if (outcome.type === "deferred") {
          const reason = outcome.reason
          if (reason.type === "maxFeeExceeded") {
            return yield* Effect.fail(
              new WalletSdkError({
                code: "claim_deposit_max_fee_exceeded",
                message: `Deposit claim deferred: required fee (${reason.requiredFeeSats} sats) exceeds maxFee (${reason.maxFeeSats} sats).`,
                retryable: false
              })
            )
          }
          if (reason.type === "noEarlyClaimAvailable") {
            return yield* Effect.fail(
              new WalletSdkError({
                code: "claim_deposit_deferred",
                message: "Deposit claim deferred: waiting for additional on-chain confirmations.",
                retryable: true
              })
            )
          }
          return yield* Effect.fail(
            new WalletSdkError({
              code: "claim_deposit_deferred",
              message: `Deposit claim deferred by provider: ${normalizeErrorMessage(reason.message)}`,
              retryable: true
            })
          )
        }

        yield* Effect.ignore(refreshFromSdk(sdk, seed, false))

        if (outcome.type === "submitted") {
          return {
            paymentId: `submitted:${req.txid}:${req.vout}`,
            amountSats: 0,
            feeSats: 0,
            outcome: "submitted" as const
          }
        }

        return {
          paymentId: outcome.payment.id,
          amountSats: toNumberSats(outcome.payment.amount),
          feeSats: toNumberSats(outcome.payment.fees),
          outcome: "settled" as const
        }
      }),

    getPolicy: () => readWalletPolicyFileSync(paths.policyPath).policy,

    updatePolicy: (patch) => saveWalletSpendPolicySync(paths.policyPath, patch),

    disconnect: () => Effect.promise(() => disconnectInternal())
  }
}

export function makeSparkWalletLive(
  options: SparkWalletRuntimeOptions = {}
): Layer.Layer<SparkWallet> {
  return Layer.effect(
    SparkWallet,
    Effect.acquireRelease(
      Effect.sync(() => createSparkWalletClient(options)),
      (client) => client.disconnect()
    )
  )
}
