import { Schema } from "effect"

/**
 * Shared cross-platform Dev Spark Wallet RPC contracts (#14554).
 *
 * Pure TypeScript + Effect Schema (zero Node.js or `.wasm` imports) so the same
 * contract compiles into Electron Desktop, Web/PWA, iOS `WebUI`, and Android `WebUI`.
 */

export const DevWalletRail = Schema.Literals(["lightning", "spark", "bitcoin"])
export type DevWalletRail = typeof DevWalletRail.Type

export const DevWalletNetwork = Schema.Literals(["bitcoin", "regtest", "signet", "testnet"])
export type DevWalletNetwork = typeof DevWalletNetwork.Type

export const DevWalletStatus = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.Literals(["ready", "not_ready", "disabled"]),
  network: DevWalletNetwork,
  balanceSats: Schema.Number,
  sparkAddress: Schema.optional(Schema.String),
  dailyLimitSats: Schema.Number,
  dailySpentSats: Schema.Number,
  dailyRemainingSats: Schema.Number,
  transport: Schema.Literals(["desktop-ipc", "ios-bridge", "android-bridge", "web-dev"]),
  error: Schema.optional(Schema.String)
})
export type DevWalletStatus = typeof DevWalletStatus.Type

export const DevWalletReceiveResponse = Schema.Struct({
  ok: Schema.Boolean,
  kind: DevWalletRail,
  paymentRequest: Schema.String,
  feeSats: Schema.Number,
  error: Schema.optional(Schema.String)
})
export type DevWalletReceiveResponse = typeof DevWalletReceiveResponse.Type

export const DevWalletQuoteResponse = Schema.Struct({
  ok: Schema.Boolean,
  rail: DevWalletRail,
  recipient: Schema.String,
  amountSats: Schema.Number,
  feeSats: Schema.Number,
  expiresAtSec: Schema.Number,
  highFeeWarning: Schema.Boolean,
  error: Schema.optional(Schema.String)
})
export type DevWalletQuoteResponse = typeof DevWalletQuoteResponse.Type

export const DevWalletPayResponse = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.Literals([
    "sent",
    "pending",
    "refused_by_user",
    "refused_by_policy",
    "failed"
  ]),
  paymentId: Schema.optional(Schema.String),
  idempotencyUuid: Schema.optional(Schema.String),
  amountSats: Schema.optional(Schema.Number),
  feeSats: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String)
})
export type DevWalletPayResponse = typeof DevWalletPayResponse.Type

export const DevWalletReceiptItem = Schema.Struct({
  timestamp: Schema.Number,
  id: Schema.optional(Schema.String),
  rail: Schema.String,
  recipient: Schema.optional(Schema.String),
  amountSats: Schema.Number,
  feeSats: Schema.Number,
  outcome: Schema.String,
  reason: Schema.optional(Schema.String)
})
export type DevWalletReceiptItem = typeof DevWalletReceiptItem.Type

export const DevWalletBackupStatus = Schema.Struct({
  ok: Schema.Boolean,
  hasSeed: Schema.Boolean,
  custodyKind: Schema.String,
  hasExitBackup: Schema.Boolean,
  lastExitSyncSec: Schema.optional(Schema.Number)
})
export type DevWalletBackupStatus = typeof DevWalletBackupStatus.Type

export const DevWalletExitExport = Schema.Struct({
  ok: Schema.Boolean,
  byteLength: Schema.Number,
  sha256Hex: Schema.String,
  exportedAtSec: Schema.Number,
  error: Schema.optional(Schema.String)
})
export type DevWalletExitExport = typeof DevWalletExitExport.Type

export const DevWalletP2mrSweepResult = Schema.Struct({
  ok: Schema.Boolean,
  admitted: Schema.Boolean,
  verdict: Schema.String,
  message: Schema.String
})
export type DevWalletP2mrSweepResult = typeof DevWalletP2mrSweepResult.Type

export type DevWalletMobileRpcMethod =
  | "wallet.status"
  | "wallet.receive"
  | "wallet.quote"
  | "wallet.pay"
  | "wallet.history"
  | "wallet.backupStatus"
  | "wallet.exportExit"
  | "wallet.verifyP2mrSweep"

export const formatSatsDual = (sats: number): { readonly sats: string; readonly btc: string } => {
  const safe = Number.isFinite(sats) && sats >= 0 ? Math.trunc(sats) : 0
  const whole = Math.floor(safe / 100_000_000)
  const frac = String(safe % 100_000_000).padStart(8, "0")
  return {
    sats: `${safe.toLocaleString("en-US")} sats`,
    btc: `${whole}.${frac} BTC`
  }
}
