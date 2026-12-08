import { Schema } from "effect"

export const WALLET_RPC_SCHEMA_VERSION = "openagents.desktop.wallet-rpc.v1" as const

export const WalletNetwork = Schema.Literals(["bitcoin", "regtest", "signet", "testnet"])
export type WalletNetwork = typeof WalletNetwork.Type

export const PaymentRail = Schema.Literals(["lightning", "spark", "bitcoin"])
export type PaymentRail = typeof PaymentRail.Type

export const PayState = Schema.Literals([
  "idle",
  "quoted",
  "sending",
  "succeeded",
  "not_sent",
  "unknown"
])
export type PayState = typeof PayState.Type

export const PayEvent = Schema.Literals([
  "quote",
  "confirm",
  "cancel",
  "expire",
  "sent",
  "failed",
  "timed_out",
  "done"
])
export type PayEvent = typeof PayEvent.Type

export const BalanceObservationStatus = Schema.Literals([
  "ok",
  "missing",
  "locked",
  "unreadable",
  "unavailable"
])
export type BalanceObservationStatus = typeof BalanceObservationStatus.Type

export const BalanceObservation = Schema.Struct({
  status: BalanceObservationStatus,
  /** `-1` when status != `"ok"` (enforced by `wallet-balance-policy.coax`). */
  balanceSats: Schema.Number,
  sparkAddress: Schema.optional(Schema.String),
  network: WalletNetwork
})
export type BalanceObservation = typeof BalanceObservation.Type

export const ReceiveRequest = Schema.Struct({
  kind: PaymentRail,
  amountSats: Schema.optional(Schema.Number),
  description: Schema.optional(Schema.String)
})
export type ReceiveRequest = typeof ReceiveRequest.Type

export const ReceiveInvoice = Schema.Struct({
  kind: PaymentRail,
  paymentRequest: Schema.String,
  feeSats: Schema.Number
})
export type ReceiveInvoice = typeof ReceiveInvoice.Type

export const PrepareSendRequest = Schema.Struct({
  destination: Schema.String,
  amountSats: Schema.optional(Schema.Number),
  preferSpark: Schema.optional(Schema.Boolean)
})
export type PrepareSendRequest = typeof PrepareSendRequest.Type

export const PreparedQuote = Schema.Struct({
  quoteId: Schema.String,
  destination: Schema.String,
  rail: PaymentRail,
  amountSats: Schema.Number,
  feeSats: Schema.Number,
  expiresAtSec: Schema.Number,
  highFeeWarning: Schema.Boolean
})
export type PreparedQuote = typeof PreparedQuote.Type

export const SettledPayment = Schema.Struct({
  paymentId: Schema.String,
  paymentHash: Schema.optional(Schema.String),
  preimage: Schema.optional(Schema.String),
  idempotencyUuid: Schema.String,
  rail: PaymentRail,
  amountSats: Schema.Number,
  feeSats: Schema.Number,
  timestampSec: Schema.Number,
  status: Schema.Literals(["completed", "pending"])
})
export type SettledPayment = typeof SettledPayment.Type

export const PaymentLookupResult = Schema.Struct({
  found: Schema.Boolean,
  status: Schema.Literals(["completed", "pending", "failed", "none"]),
  payment: Schema.optional(SettledPayment)
})
export type PaymentLookupResult = typeof PaymentLookupResult.Type

export const VerifiedBolt11 = Schema.Struct({
  network: WalletNetwork,
  hasAmount: Schema.Boolean,
  amountMsat: Schema.Number,
  timestampSec: Schema.Number,
  expirySec: Schema.Number,
  expiresAtSec: Schema.Number,
  paymentHashHex: Schema.String
})
export type VerifiedBolt11 = typeof VerifiedBolt11.Type

export const WalletReceiptOutcome = Schema.Literals([
  "sent",
  "pending",
  "refused_by_user",
  "refused_by_policy",
  "failed"
])
export type WalletReceiptOutcome = typeof WalletReceiptOutcome.Type

export const WalletRpcReceipt = Schema.Struct({
  timestamp: Schema.Number,
  id: Schema.optional(Schema.String),
  idempotencyKey: Schema.optional(Schema.String),
  rail: Schema.String,
  recipient: Schema.optional(Schema.String),
  amount_sats: Schema.Number,
  fee_sats: Schema.Number,
  outcome: WalletReceiptOutcome,
  reason: Schema.optional(Schema.String)
})
export type WalletRpcReceipt = typeof WalletRpcReceipt.Type

export const ExecutorLeg = Schema.Literals(["worker", "validator", "author"])
export type ExecutorLeg = typeof ExecutorLeg.Type

export const ExecutorVerdictInput = Schema.Literals([
  "exact_replay",
  "training_accepted",
  "failed",
  "unverified"
])
export type ExecutorVerdictInput = typeof ExecutorVerdictInput.Type

export const ExecutorDecision = Schema.Literals([
  "release",
  "hold_owner",
  "withhold_failed",
  "refuse_duplicate",
  "refuse_bad_input"
])
export type ExecutorDecision = typeof ExecutorDecision.Type

export interface MaySendInput {
  readonly state: PayState
  readonly amountSats: number
  readonly feeSats: number
  readonly feeCapSats: number
  readonly dailyRemainingSats: number
  readonly nowSec: number
  readonly expiresAtSec: number
}

export interface RpcSpendCheck {
  readonly ready: boolean
  readonly approved: boolean
  readonly amountSats: number
  readonly feeSats: number
  readonly feeCapSats: number
  readonly dailyRemainingSats: number
  readonly nowSec: number
  readonly expiresAtSec: number
}

export interface ExecutorLegCheck {
  readonly ownerArmed: boolean
  readonly perPayoutCapSat: number
  readonly perPubkeyDailyCapSat: number
  readonly globalDailyCapSat: number
  readonly stateUtcDay: number
  readonly globalSpentSat: number
  readonly pubkeySpentSat: number
  readonly leg: ExecutorLeg
  readonly verdict: ExecutorVerdictInput
  readonly amountSat: number
  readonly reqUtcDay: number
  readonly alreadyPaidLeg: boolean
}

export interface P2mrSweepInput {
  readonly balanceSat: number
  readonly feeSat: number
  readonly maxFeeBps: number
  readonly destAddress: string
  readonly l2AgeMs: number
  readonly limited: boolean
}
