import type * as BreezSdkTypes from "@breeztech/breez-sdk-spark"
import { resolveKnownSovereignAgent } from "@openagentsinc/shared/explorer.ts"
import { npubToPubkeyHex, pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import { Effect, Schema } from "effect"
import { scrubBip39MnemonicsInText } from "./bip39Nip06.ts"
import { WalletSdkError, WalletValidationError, type WalletError } from "./errors.ts"

export interface SparkConfigOptions {
  readonly network: "mainnet" | "regtest" | "bitcoin"
  readonly apiKey?: string | undefined
  readonly preferSparkOverLightning?: boolean | undefined
  readonly lnurlDomain?: string | undefined
}

export const FORBIDDEN_NON_BITCOIN_CONFIG_KEYS = [
  "crossChainConfig",
  "stableBalanceConfig",
  "bridgingConfig",
  "tokenIssuerConfig",
  "realTimeSyncServerUrl"
] as const

const BLOCKED_ASSET_HINT_RE =
  /\b(?:usdc|usdt|pyusd|cashu|erc20|spl|solana|ethereum|polygon|arbitrum|base-usdc|tron)\b/i

/**
 * Strips non-Bitcoin cross-chain, stablecoin, token, and bridge fields unconditionally
 * per `AGENTS.md` (Bitcoin-only wallet — zero stablecoins, tokens, EVM, Solana, or Cashu).
 */
export function buildBitcoinOnlySparkConfig<T extends object = BreezSdkTypes.Config>(
  baseFactory: (network: "mainnet" | "regtest") => T,
  options: SparkConfigOptions
): T {
  const sdkNet: "mainnet" | "regtest" = options.network === "regtest" ? "regtest" : "mainnet"
  const raw: Record<string, unknown> = { ...(baseFactory(sdkNet) as Record<string, unknown>) }
  for (const key of FORBIDDEN_NON_BITCOIN_CONFIG_KEYS) {
    delete raw[key]
  }

  const tokenOpt = raw["tokenOptimizationConfig"]
  if (typeof tokenOpt === "object" && tokenOpt !== null) {
    raw["tokenOptimizationConfig"] = {
      ...(tokenOpt as Record<string, unknown>),
      autoEnabled: false
    }
  }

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
  if (apiKey) raw["apiKey"] = apiKey
  if (options.preferSparkOverLightning !== undefined) {
    raw["preferSparkOverLightning"] = options.preferSparkOverLightning
  }
  if (options.lnurlDomain) {
    raw["lnurlDomain"] = options.lnurlDomain
  }
  return raw as T
}

export function assertBitcoinOnlyDestinationInput(
  rawDestination: string
): Effect.Effect<string, WalletValidationError> {
  const trimmed = rawDestination.trim()
  if (
    /^0x[0-9a-fA-F]{40}$/.test(trimmed) ||
    /^(?:ethereum|solana|tron|cashuA|cashuB):/i.test(trimmed) ||
    /cashu[AB][A-Za-z0-9_=-]{8,}/i.test(trimmed) ||
    BLOCKED_ASSET_HINT_RE.test(trimmed)
  ) {
    return Effect.fail(
      new WalletValidationError({
        code: "unsupported_asset",
        message: "Only Bitcoin, Lightning, and Spark L2 Bitcoin destinations are permitted."
      })
    )
  }
  return Effect.succeed(trimmed)
}

/**
 * Builds a Breez Spark `0.32.0` tagged `Bolt11InvoiceDescription` (`memo` or 32-byte `hash`).
 */
export function buildBolt11InvoiceDescription(input: {
  readonly description?: string | undefined
  readonly descriptionHashHex?: string | undefined
}): Effect.Effect<BreezSdkTypes.Bolt11InvoiceDescription, WalletValidationError> {
  if (input.descriptionHashHex !== undefined) {
    const cleanHash = input.descriptionHashHex.trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(cleanHash)) {
      return Effect.fail(
        new WalletValidationError({
          code: "invalid_description_hash",
          message: "BOLT11 descriptionHashHex must be a 64-character lowercase hex SHA-256 digest."
        })
      )
    }
    return Effect.succeed({ type: "hash", hash: cleanHash })
  }
  const memo = scrubBip39MnemonicsInText(
    input.description?.trim() || "Psionic Code Lightning Invoice"
  ).text
  return Effect.succeed({ type: "memo", memo })
}

export type SparkNetworkErrorSubkind =
  | "proxy_blocked"
  | "timeout"
  | "transport"
  | "operator_unavailable"
  | "sync_network"
  | "generic"

export class SparkNetworkError extends Schema.TaggedError<SparkNetworkError>()(
  "SparkNetworkError",
  {
    sdkKind: Schema.String,
    networkKind: Schema.Literals([
      "proxy_blocked",
      "timeout",
      "transport",
      "operator_unavailable",
      "sync_network",
      "generic"
    ]),
    code: Schema.String,
    message: Schema.String,
    retryable: Schema.Boolean,
    docsUrl: Schema.optional(Schema.String)
  }
) {}

const RETRYABLE_SDK_ERROR_KINDS: ReadonlySet<BreezSdkTypes.SdkErrorKind> = new Set([
  "networkError",
  "chainServiceError",
  "sparkError",
  "depositClaimInProgress",
  "optimizationAlreadyRunning",
  "optimizationCancelled"
])

export const NON_RETRYABLE_SDK_ERROR_KINDS: ReadonlySet<BreezSdkTypes.SdkErrorKind> = new Set([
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

export function isProxyBlockedTransportError(message: string): boolean {
  return (
    /blocked by https_proxy/i.test(message) ||
    /http proxy (?:blocked|authentication failed)/i.test(message) ||
    /http proxy (?:connect )?tunnel to .* (?:failed|closed) before (?:tunnel|tls)/i.test(message) ||
    /http proxy connect to .* failed with status (?:401|403|407|451)\b/i.test(message)
  )
}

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

export function mapSdkErrorCode(baseCode: string, error: unknown): string {
  const rawMsg = error instanceof Error ? error.message : String(error)
  if (isProxyBlockedTransportError(rawMsg)) return "proxy_blocked"
  const kind = extractSdkErrorKind(error)
  if (kind === "networkError") return "breez_network_error"
  if (kind === "insufficientFunds") return "insufficient_funds"
  if (kind === "invalidInput") return "invalid_input"
  if (kind === "invalidUuid") return "invalid_idempotency_key"
  if (kind === "lnurlError") return "lnurl_error"
  if (kind === "storageError") return "storage_error"
  if (kind === "chainServiceError") return "chain_service_error"
  return baseCode
}

export function classifySparkNetworkError(error: unknown): SparkNetworkError {
  const message = normalizeErrorMessage(error)
  const sdkKind = extractSdkErrorKind(error) ?? "networkError"
  const docsUrl =
    typeof error === "object" &&
    error !== null &&
    "docsUrl" in error &&
    typeof (error as { readonly docsUrl?: unknown }).docsUrl === "string"
      ? (error as { readonly docsUrl: string }).docsUrl
      : undefined
  let networkKind: SparkNetworkErrorSubkind = "generic"
  if (isProxyBlockedTransportError(message)) {
    networkKind = "proxy_blocked"
  } else if (/timed out|etimedout|deadline/i.test(message)) {
    networkKind = "timeout"
  } else if (/operator.*unavailable|quorum/i.test(message)) {
    networkKind = "operator_unavailable"
  } else if (/sync/i.test(message)) {
    networkKind = "sync_network"
  } else if (/econnreset|socket hang up|epipe|transport|network/i.test(message)) {
    networkKind = "transport"
  }
  return new SparkNetworkError({
    sdkKind,
    networkKind,
    code: mapSdkErrorCode("breez_network_error", error),
    message,
    retryable: networkKind !== "proxy_blocked" && isRetryableSdkError(error, true),
    ...(docsUrl !== undefined ? { docsUrl } : {})
  })
}

export interface BreezSdk032Extensions {
  readonly checkLightningAddressAvailable?:
    | ((req: BreezSdkTypes.CheckLightningAddressRequest) => Promise<boolean>)
    | undefined
  readonly fetchHtlcPayments?:
    | ((req: BreezSdkTypes.FetchHtlcPaymentsRequest) => Promise<BreezSdkTypes.FetchHtlcPaymentsResponse>)
    | undefined
  readonly claimHtlcPayment?:
    | ((req: BreezSdkTypes.ClaimHtlcPaymentRequest) => Promise<BreezSdkTypes.ClaimHtlcPaymentResponse>)
    | undefined
  readonly signMessage?:
    | ((req: BreezSdkTypes.SignMessageRequest) => Promise<BreezSdkTypes.SignMessageResponse>)
    | undefined
  readonly checkMessage?:
    | ((req: BreezSdkTypes.CheckMessageRequest) => Promise<BreezSdkTypes.CheckMessageResponse>)
    | undefined
  readonly lnurlAuth?:
    | ((req: BreezSdkTypes.LnurlAuthRequestDetails) => Promise<BreezSdkTypes.LnurlCallbackStatus>)
    | undefined
}

export interface WalletHtlcPaymentItem {
  readonly id: string
  readonly direction: "send" | "receive"
  readonly amountSats: number
  readonly timestamp: number
  readonly paymentHash: string
  readonly preimageHex?: string | undefined
  readonly expiryTime: number
  readonly status: BreezSdkTypes.SparkHtlcStatus
}

export interface LnurlOwnershipProof {
  readonly domain: string
  readonly challenge: string
  readonly canonicalMessage: string
  readonly pubkey: string
  readonly signature: string
}

export function checkLightningAddressAvailableWithSdk(
  sdk: BreezSdk032Extensions,
  request: { readonly username: string }
): Effect.Effect<boolean, WalletError> {
  const username = request.username.trim().toLowerCase()
  if (!/^[a-z0-9_.-]{1,64}$/.test(username)) {
    return Effect.fail(
      new WalletValidationError({
        code: "invalid_lightning_username",
        message: "Lightning address username must be 1–64 alphanumeric/._- characters."
      })
    )
  }
  const fn = sdk.checkLightningAddressAvailable
  if (typeof fn !== "function") {
    return Effect.fail(
      new WalletSdkError({
        code: "unsupported_sdk_method",
        message: "Connected Spark SDK instance does not expose checkLightningAddressAvailable.",
        retryable: false
      })
    )
  }
  return Effect.tryPromise({
    try: () => fn.call(sdk, { username }),
    catch: (error) =>
      new WalletSdkError({
        code: mapSdkErrorCode("check_lightning_address_failed", error),
        message: `Lightning address check failed: ${normalizeErrorMessage(error)}`,
        retryable: isRetryableSdkError(error, true)
      })
  })
}

export function fetchHtlcPaymentsWithSdk(
  sdk: BreezSdk032Extensions,
  request: { readonly paymentHash: string }
): Effect.Effect<ReadonlyArray<WalletHtlcPaymentItem>, WalletError> {
  const paymentHash = request.paymentHash.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(paymentHash)) {
    return Effect.fail(
      new WalletValidationError({
        code: "invalid_payment_hash",
        message: "HTLC lookup requires a 64-character hex paymentHash."
      })
    )
  }
  const fn = sdk.fetchHtlcPayments
  if (typeof fn !== "function") {
    return Effect.fail(
      new WalletSdkError({
        code: "unsupported_sdk_method",
        message: "Connected Spark SDK instance does not expose fetchHtlcPayments.",
        retryable: false
      })
    )
  }
  return Effect.tryPromise({
    try: async () => {
      const resp = await fn.call(sdk, { paymentHash })
      return resp.payments.map((p): WalletHtlcPaymentItem => ({
        id: p.id,
        direction: p.paymentType === "send" ? "send" : "receive",
        amountSats: Math.max(0, Math.floor(p.amountSats)),
        timestamp: p.timestamp,
        paymentHash: p.htlcDetails.paymentHash,
        ...(p.htlcDetails.preimage ? { preimageHex: p.htlcDetails.preimage } : {}),
        expiryTime: p.htlcDetails.expiryTime,
        status: p.htlcDetails.status
      }))
    },
    catch: (error) =>
      new WalletSdkError({
        code: mapSdkErrorCode("htlc_lookup_failed", error),
        message: `HTLC lookup failed: ${normalizeErrorMessage(error)}`,
        retryable: isRetryableSdkError(error, true)
      })
  })
}

export function claimHtlcPaymentWithSdk(
  sdk: BreezSdk032Extensions,
  request: { readonly preimageHex: string; readonly transferId?: string | undefined }
): Effect.Effect<{ readonly paymentId: string; readonly amountSats: number }, WalletError> {
  const preimage = request.preimageHex.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(preimage) || /^0+$/.test(preimage)) {
    return Effect.fail(
      new WalletValidationError({
        code: "invalid_preimage",
        message: "HTLC claim requires a non-zero 64-character hex preimage."
      })
    )
  }
  const fn = sdk.claimHtlcPayment
  if (typeof fn !== "function") {
    return Effect.fail(
      new WalletSdkError({
        code: "unsupported_sdk_method",
        message: "Connected Spark SDK instance does not expose claimHtlcPayment.",
        retryable: false
      })
    )
  }
  return Effect.tryPromise({
    try: async () => {
      const resp = await fn.call(sdk, {
        preimage,
        ...(request.transferId ? { transferId: request.transferId } : {})
      })
      return {
        paymentId: resp.payment.id,
        amountSats: Math.max(0, Math.floor(Number(resp.payment.amount)))
      }
    },
    catch: (error) =>
      new WalletSdkError({
        code: mapSdkErrorCode("htlc_claim_failed", error),
        message: `HTLC claim failed: ${normalizeErrorMessage(error)}`,
        retryable: isRetryableSdkError(error, true)
      })
  })
}

export function createLnurlOwnershipProofWithSdk(
  sdk: BreezSdk032Extensions,
  request: { readonly domain: string; readonly challenge: string }
): Effect.Effect<LnurlOwnershipProof, WalletError> {
  const domain = request.domain.trim().toLowerCase()
  const challenge = request.challenge.trim()
  if (!domain || !challenge) {
    return Effect.fail(
      new WalletValidationError({
        code: "invalid_lnurl_proof_input",
        message: "LNURL ownership proof requires non-empty domain and challenge."
      })
    )
  }
  const fn = sdk.signMessage
  if (typeof fn !== "function") {
    return Effect.fail(
      new WalletSdkError({
        code: "unsupported_sdk_method",
        message: "Connected Spark SDK instance does not expose signMessage.",
        retryable: false
      })
    )
  }
  const canonicalMessage = `lnurl-ownership-v1:${domain}:${challenge}`
  return Effect.tryPromise({
    try: async () => {
      const signed = await fn.call(sdk, { message: canonicalMessage, compact: true })
      return {
        domain,
        challenge,
        canonicalMessage,
        pubkey: signed.pubkey,
        signature: signed.signature
      }
    },
    catch: (error) =>
      new WalletSdkError({
        code: mapSdkErrorCode("lnurl_ownership_sign_failed", error),
        message: `Failed to sign LNURL ownership proof: ${normalizeErrorMessage(error)}`,
        retryable: false
      })
  })
}

export function verifyLnurlOwnershipProofWithSdk(
  sdk: BreezSdk032Extensions,
  proof: Pick<LnurlOwnershipProof, "canonicalMessage" | "pubkey" | "signature">
): Effect.Effect<boolean, WalletError> {
  const fn = sdk.checkMessage
  if (typeof fn !== "function") {
    return Effect.fail(
      new WalletSdkError({
        code: "unsupported_sdk_method",
        message: "Connected Spark SDK instance does not expose checkMessage.",
        retryable: false
      })
    )
  }
  return Effect.tryPromise({
    try: async () => {
      const res = await fn.call(sdk, {
        message: proof.canonicalMessage,
        pubkey: proof.pubkey,
        signature: proof.signature
      })
      return res.isValid
    },
    catch: (error) =>
      new WalletSdkError({
        code: mapSdkErrorCode("lnurl_ownership_verify_failed", error),
        message: `Failed to verify LNURL ownership proof: ${normalizeErrorMessage(error)}`,
        retryable: false
      })
  })
}

const MAX_IN_PROCESS_PEER_ENTRIES = 256
const inProcessPeerSparkDirectory = new Map<
  string,
  { readonly sparkAddress: string; readonly npub: string }
>()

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
    } catch (error) {
      void error
    }
  }

  const inMem = inProcessPeerSparkDirectory.get(npub) ?? inProcessPeerSparkDirectory.get(pubkeyHex)
  if (inMem) {
    return { paymentDestination: inMem.sparkAddress, recipientNpub: inMem.npub }
  }

  return null
}
