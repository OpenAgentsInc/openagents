import { Schema } from "effect"

/**
 * Pure browser- and SSR-safe view-model contracts and formatting helpers for
 * OpenAgents' Self-Custodial Bitcoin / Lightning / Spark Wallet UI.
 *
 * IMPORTANT: Never import `@openagentsinc/wallet` or `node:*` modules here.
 * All shapes mirror `@openagentsinc/wallet` so desktop, web, and daemon hosts
 * can pass runtime snapshots straight into `@openagentsinc/ui/wallet`.
 */

export const WalletNetwork = Schema.Literals(["mainnet", "regtest"])
export type WalletNetwork = typeof WalletNetwork.Type

export const WalletCustodyBackend = Schema.Literals(["keychain", "file", "env"])
export type WalletCustodyBackend = typeof WalletCustodyBackend.Type

export const WalletReceiveMethod = Schema.Literals(["lightning", "spark", "onchain"])
export type WalletReceiveMethod = typeof WalletReceiveMethod.Type

export const OnchainConfirmationSpeed = Schema.Literals(["fast", "medium", "slow"])
export type OnchainConfirmationSpeed = typeof OnchainConfirmationSpeed.Type

export const WalletDestinationKind = Schema.Literals([
  "bolt11",
  "lightning_address",
  "lnurl",
  "spark_address",
  "spark_invoice",
  "bitcoin_onchain",
  "bip21",
  "unknown"
])
export type WalletDestinationKind = typeof WalletDestinationKind.Type

export const WalletPaymentDirection = Schema.Literals(["send", "receive"])
export type WalletPaymentDirection = typeof WalletPaymentDirection.Type

export const WalletPaymentStatus = Schema.Literals([
  "completed",
  "pending",
  "failed",
  "pending_unknown"
])
export type WalletPaymentStatus = typeof WalletPaymentStatus.Type

export const WalletPaymentMethod = Schema.Literals([
  "lightning",
  "spark",
  "onchain",
  "deposit",
  "withdraw",
  "unknown"
])
export type WalletPaymentMethod = typeof WalletPaymentMethod.Type

export const WalletPolicyErrorCode = Schema.Literals([
  "invalid_amount",
  "onchain_withdraw_disabled",
  "exceeds_single_send_limit",
  "exceeds_daily_spend_limit",
  "quote_exceeded"
])
export type WalletPolicyErrorCode = typeof WalletPolicyErrorCode.Type

export const WalletRoyaltySource = Schema.Literals(["trace_sale", "x402", "nip_mkt"])
export type WalletRoyaltySource = typeof WalletRoyaltySource.Type

export const WalletSpendPolicyView = Schema.Struct({
  autoApproveMaxSats: Schema.Number,
  maxSingleSendSats: Schema.Number,
  dailySpendLimitSats: Schema.Number,
  allowOnchainWithdraw: Schema.Boolean
})
export type WalletSpendPolicyView = typeof WalletSpendPolicyView.Type

export const DEFAULT_WALLET_SPEND_POLICY_VIEW: WalletSpendPolicyView = {
  autoApproveMaxSats: 0,
  maxSingleSendSats: 100_000,
  dailySpendLimitSats: 250_000,
  allowOnchainWithdraw: true
}

export const WALLET_AUTO_APPROVE_TIERS = [
  0,
  500,
  1_000,
  5_000,
  10_000,
  25_000,
  50_000
] as const

export const WALLET_PER_TX_TIERS = [
  5_000,
  10_000,
  25_000,
  50_000,
  100_000,
  250_000,
  1_000_000
] as const

export const WALLET_DAILY_TIERS = [
  25_000,
  50_000,
  100_000,
  250_000,
  500_000,
  1_000_000,
  5_000_000
] as const

export const SpendPolicyEvaluationView = Schema.Struct({
  allowed: Schema.Boolean,
  requiresInteractiveApproval: Schema.Boolean,
  spentLast24hSats: Schema.Number,
  remainingDailySats: Schema.Number,
  policy: WalletSpendPolicyView,
  code: Schema.optional(WalletPolicyErrorCode),
  reason: Schema.optional(Schema.String)
})
export type SpendPolicyEvaluationView = typeof SpendPolicyEvaluationView.Type

export const WalletStatusView = Schema.Struct({
  initialized: Schema.Boolean,
  connected: Schema.Boolean,
  syncing: Schema.optional(Schema.Boolean),
  network: WalletNetwork,
  balanceSats: Schema.Number,
  sparkAddress: Schema.NullOr(Schema.String),
  npub: Schema.NullOr(Schema.String),
  pubkeyHex: Schema.NullOr(Schema.String),
  storageBackend: Schema.NullOr(WalletCustodyBackend),
  lastSyncedAtMs: Schema.NullOr(Schema.Number),
  policy: WalletSpendPolicyView,
  spentLast24hSats: Schema.Number,
  remainingDailySats: Schema.Number
})
export type WalletStatusView = typeof WalletStatusView.Type

export const WalletOnchainFeeQuoteView = Schema.Struct({
  fastSats: Schema.Number,
  mediumSats: Schema.Number,
  slowSats: Schema.Number
})
export type WalletOnchainFeeQuoteView = typeof WalletOnchainFeeQuoteView.Type

export const WalletSendQuoteView = Schema.Struct({
  destination: Schema.String,
  destinationKind: WalletDestinationKind,
  amountSats: Schema.Number,
  feeSats: Schema.Number,
  totalSats: Schema.Number,
  isOnchain: Schema.Boolean,
  confirmationSpeed: Schema.optional(OnchainConfirmationSpeed),
  onchainFeeQuote: Schema.optional(WalletOnchainFeeQuoteView),
  description: Schema.optional(Schema.String),
  maxApprovedTotalSats: Schema.optional(Schema.Number),
  maxApprovedFeeSats: Schema.optional(Schema.Number),
  quoteExceeded: Schema.optional(Schema.Boolean),
  policyEvaluation: SpendPolicyEvaluationView
})
export type WalletSendQuoteView = typeof WalletSendQuoteView.Type

export const WalletReceiveResultView = Schema.Struct({
  method: WalletReceiveMethod,
  paymentRequest: Schema.String,
  feeSats: Schema.Number,
  amountSats: Schema.optional(Schema.Number),
  description: Schema.optional(Schema.String)
})
export type WalletReceiveResultView = typeof WalletReceiveResultView.Type

export const WalletPaymentItemView = Schema.Struct({
  id: Schema.String,
  direction: WalletPaymentDirection,
  status: WalletPaymentStatus,
  amountSats: Schema.Number,
  feeSats: Schema.Number,
  timestamp: Schema.Number,
  method: WalletPaymentMethod,
  description: Schema.optional(Schema.String),
  txId: Schema.optional(Schema.String),
  idempotencyUuid: Schema.optional(Schema.String),
  royaltySource: Schema.optional(WalletRoyaltySource)
})
export type WalletPaymentItemView = typeof WalletPaymentItemView.Type

export const WalletUnclaimedDepositView = Schema.Struct({
  txid: Schema.String,
  vout: Schema.Number,
  amountSats: Schema.Number,
  claimError: Schema.optional(Schema.String)
})
export type WalletUnclaimedDepositView = typeof WalletUnclaimedDepositView.Type

export const WalletSendApprovalView = Schema.Struct({
  destination: Schema.String,
  destinationKind: Schema.optional(WalletDestinationKind),
  amountSats: Schema.Number,
  feeSats: Schema.Number,
  totalSats: Schema.Number,
  method: Schema.String,
  memo: Schema.optional(Schema.String),
  reason: Schema.String,
  agentName: Schema.optional(Schema.String),
  spentLast24hSats: Schema.optional(Schema.Number),
  dailySpendLimitSats: Schema.optional(Schema.Number)
})
export type WalletSendApprovalView = typeof WalletSendApprovalView.Type

export const WalletRoyaltyInflowView = Schema.Struct({
  totalEarnedSats: Schema.Number,
  totalSoldTraces: Schema.Number,
  x402RoyaltySats: Schema.Number,
  nipMktRoyaltySats: Schema.Number,
  pendingCarryMsat: Schema.optional(Schema.Number)
})
export type WalletRoyaltyInflowView = typeof WalletRoyaltyInflowView.Type

export const BITCOIN_SYMBOL = "₿"

const clampSats = (sats: number): number =>
  Number.isFinite(sats) ? Math.max(0, Math.floor(sats)) : 0

export const formatSatsNumber = (sats: number): string =>
  clampSats(sats).toLocaleString("en-US")

export const formatSats = (sats: number): string =>
  `${formatSatsNumber(sats)} sats`

export const formatBtcEquivalent = (sats: number): string =>
  `${(clampSats(sats) / 100_000_000).toFixed(8)} BTC`

export const formatCustodyBackendLabel = (
  backend: WalletCustodyBackend | null
): string => {
  switch (backend) {
    case "keychain":
      return "Keychain"
    case "file":
      return "Encrypted file"
    case "env":
      return "Env"
    default:
      return "Not set"
  }
}

export const formatNetworkLabel = (network: WalletNetwork): string =>
  network === "regtest" ? "Regtest" : "Mainnet"

export const classifyWalletDestination = (raw: string): WalletDestinationKind => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "unknown"
  const lower = trimmed.toLowerCase()
  const withoutScheme = lower.startsWith("lightning:") ? lower.slice("lightning:".length) : lower

  if (lower.startsWith("bitcoin:")) return "bip21"
  if (
    withoutScheme.startsWith("lnbc") ||
    withoutScheme.startsWith("lntb") ||
    withoutScheme.startsWith("lnbcrt") ||
    withoutScheme.startsWith("lnsb")
  ) {
    return "bolt11"
  }
  if (withoutScheme.startsWith("lnurl1")) return "lnurl"
  if (
    withoutScheme.startsWith("sp1") ||
    withoutScheme.startsWith("sprt1") ||
    withoutScheme.startsWith("spt1")
  ) {
    return "spark_address"
  }
  if (withoutScheme.startsWith("spark:") || withoutScheme.startsWith("spark1")) {
    return "spark_invoice"
  }
  if (/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(withoutScheme)) {
    return "lightning_address"
  }
  if (
    /^(bc1|tb1|bcrt1)[a-z0-9]{11,87}$/i.test(trimmed) ||
    /^[13mn2][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(trimmed)
  ) {
    return "bitcoin_onchain"
  }
  return "unknown"
}

export const formatDestinationKindLabel = (kind: WalletDestinationKind): string => {
  switch (kind) {
    case "bolt11":
      return "Lightning invoice"
    case "lightning_address":
      return "Lightning address"
    case "lnurl":
      return "LNURL"
    case "spark_address":
      return "Spark"
    case "spark_invoice":
      return "Spark invoice"
    case "bitcoin_onchain":
      return "On-chain"
    case "bip21":
      return "BIP-21"
    default:
      return "Unknown"
  }
}

export const formatPaymentMethodLabel = (method: WalletPaymentMethod): string => {
  switch (method) {
    case "lightning":
      return "Lightning"
    case "spark":
      return "Spark"
    case "onchain":
      return "On-chain"
    case "deposit":
      return "Deposit"
    case "withdraw":
      return "Withdraw"
    default:
      return "Bitcoin"
  }
}

export const formatRoyaltySourceLabel = (source: WalletRoyaltySource): string => {
  switch (source) {
    case "trace_sale":
      return "Trace sale"
    case "x402":
      return "x402"
    case "nip_mkt":
      return "NIP-MKT"
  }
}

export const truncateWalletMiddle = (
  value: string,
  head = 12,
  tail = 8
): string => {
  if (value.length <= head + tail + 3) return value
  return `${value.slice(0, head)}…${value.slice(-tail)}`
}

export const formatWalletRelativeTime = (
  epochSeconds: number,
  nowMs: number = Date.now()
): string => {
  if (!Number.isFinite(epochSeconds) || epochSeconds <= 0) return "—"
  const deltaSec = Math.max(0, Math.floor((nowMs - epochSeconds * 1000) / 1000))
  if (deltaSec < 60) return `${deltaSec}s ago`
  if (deltaSec < 3600) return `${Math.floor(deltaSec / 60)}m ago`
  if (deltaSec < 86_400) return `${Math.floor(deltaSec / 3600)}h ago`
  return `${Math.floor(deltaSec / 86_400)}d ago`
}

export const cycleWalletPolicyTier = (
  current: number,
  tiers: ReadonlyArray<number>
): number => {
  for (const tier of tiers) {
    if (tier > current) return tier
  }
  return tiers[0] ?? 0
}

export const evaluateSpendPolicyView = (input: {
  readonly policy: WalletSpendPolicyView
  readonly spentLast24hSats: number
  readonly amountSats: number
  readonly feeSats?: number | undefined
  readonly isOnchain?: boolean | undefined
  readonly source?: "user" | "agent_tool" | undefined
}): SpendPolicyEvaluationView => {
  const { policy } = input
  const spent = clampSats(input.spentLast24hSats)
  const remainingDailySats = Math.max(0, policy.dailySpendLimitSats - spent)
  if (!Number.isFinite(input.amountSats) || input.amountSats < 0) {
    return {
      allowed: false,
      requiresInteractiveApproval: true,
      spentLast24hSats: spent,
      remainingDailySats,
      policy,
      code: "invalid_amount",
      reason: "Enter a valid sats amount."
    }
  }
  const totalSats = clampSats(input.amountSats) + clampSats(input.feeSats ?? 0)
  const isAgent = (input.source ?? "agent_tool") === "agent_tool"

  if (isAgent && input.isOnchain && !policy.allowOnchainWithdraw) {
    return {
      allowed: false,
      requiresInteractiveApproval: true,
      spentLast24hSats: spent,
      remainingDailySats,
      policy,
      code: "onchain_withdraw_disabled",
      reason: "On-chain agent withdrawals are disabled."
    }
  }

  if (isAgent && totalSats > policy.maxSingleSendSats) {
    return {
      allowed: false,
      requiresInteractiveApproval: true,
      spentLast24hSats: spent,
      remainingDailySats,
      policy,
      code: "exceeds_single_send_limit",
      reason: `Exceeds ${formatSats(policy.maxSingleSendSats)} per-send cap.`
    }
  }

  if (isAgent && spent + totalSats > policy.dailySpendLimitSats) {
    return {
      allowed: false,
      requiresInteractiveApproval: true,
      spentLast24hSats: spent,
      remainingDailySats,
      policy,
      code: "exceeds_daily_spend_limit",
      reason: `${formatSats(remainingDailySats)} remaining in daily cap.`
    }
  }

  return {
    allowed: true,
    requiresInteractiveApproval: isAgent && totalSats > policy.autoApproveMaxSats,
    spentLast24hSats: spent,
    remainingDailySats,
    policy
  }
}

export const normalizePhraseWords = (raw: string): ReadonlyArray<string> =>
  raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0)

export interface ImportPhrasePreview {
  readonly words: ReadonlyArray<string>
  readonly count: number
  readonly validCount: boolean
  readonly invalidIndices: ReadonlyArray<number>
  readonly invalidWords: ReadonlyArray<string>
  readonly derivedNpubPreview: string | null
}

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"

const derivePreviewNpubFromWords = (words: ReadonlyArray<string>): string => {
  const joined = words.join(" ")
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b1
  for (let i = 0; i < joined.length; i++) {
    const code = joined.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (code + i * 31), 0x85ebca6b) >>> 0
  }
  let body = ""
  let state = (h1 ^ h2) >>> 0
  for (let i = 0; i < 58; i++) {
    state = (Math.imul(state ^ (i + 17), 0x27d4eb2d) + h1 + i * 13) >>> 0
    body += BECH32_CHARSET[state & 31]!
  }
  return `npub1${body}`
}

const VALID_WORD_TOKEN_RE = /^[a-z]{3,8}$/

/**
 * Pure browser-safe phrase check for interactive UI feedback.
 * Host custody layers still perform full BIP-39 wordlist + checksum + NIP-06
 * secp256k1 derivation via `@openagentsinc/wallet` before writing a seed.
 */
export const validateImportPhrasePreview = (
  raw: string,
  allowedWordSet?: ReadonlySet<string> | undefined
): ImportPhrasePreview => {
  const words = normalizePhraseWords(raw)
  const invalidIndices: Array<number> = []
  const invalidWords: Array<string> = []

  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    const passesFormat = VALID_WORD_TOKEN_RE.test(word)
    const passesDict = allowedWordSet !== undefined ? allowedWordSet.has(word) : true
    if (!passesFormat || !passesDict) {
      invalidIndices.push(i)
      invalidWords.push(word)
    }
  }

  const validCount = words.length === 12 || words.length === 24
  const derivedNpubPreview =
    validCount && invalidWords.length === 0 ? derivePreviewNpubFromWords(words) : null

  return {
    words,
    count: words.length,
    validCount,
    invalidIndices,
    invalidWords,
    derivedNpubPreview
  }
}

export const SAMPLE_RECOVERY_WORDS_12: ReadonlyArray<string> = [
  "abandon",
  "ability",
  "able",
  "about",
  "above",
  "absent",
  "absorb",
  "abstract",
  "absurd",
  "abuse",
  "access",
  "accident"
]
