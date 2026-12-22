/**
 * Formatting and destination-classification helpers for Bitcoin / Lightning / Spark amounts & rails.
 *
 * Strictly Bitcoin-only (sats / BTC / Lightning / Spark / On-chain Bitcoin).
 */

import { resolveKnownSovereignAgent } from "@openagentsinc/shared/explorer.ts"
import { npubToPubkeyHex } from "@openagentsinc/shared/nip-schnorr.ts"

export const BITCOIN_SYMBOL = "₿" as const
export const SATS_SYMBOL = "丰" as const

export type WalletDestinationKind =
  | "bolt11"
  | "lightning_address"
  | "lnurl"
  | "spark_address"
  | "spark_invoice"
  | "bitcoin_onchain"
  | "bip21"
  | "unknown"

/**
 * Format an integer satoshi amount with comma grouping, e.g. `12,500`.
 */
export function formatSatsNumber(sats: number): string {
  const safe = Number.isFinite(sats) ? Math.max(0, Math.floor(sats)) : 0
  return safe.toLocaleString("en-US")
}

/**
 * Compact sats label for the Psionic Code under-rail status bar.
 *
 * Examples:
 *   - initialized, 12500 sats  -> "₿ 12,500 sats"
 *   - initialized, 0 sats      -> "₿ 0 sats"
 *   - uninitialized            -> "₿ 0 sats"
 *   - syncing                  -> "₿ 12,500 sats · syncing"
 */
export function formatWalletRailBadge(opts: {
  readonly balanceSats: number | null
  readonly initialized: boolean
  readonly syncing?: boolean | undefined
}): string {
  const amount = opts.balanceSats === null ? "0" : formatSatsNumber(opts.balanceSats)
  if (opts.syncing) {
    return `${BITCOIN_SYMBOL} ${amount} sats · sync`
  }
  return `${BITCOIN_SYMBOL} ${amount} sats`
}

/**
 * Format satoshis as BTC decimal string (8 decimals, trimmed trailing zeroes after 2+ decimals).
 */
export function formatSatsAsBtc(sats: number): string {
  const safe = Number.isFinite(sats) ? Math.max(0, Math.floor(sats)) : 0
  const btc = (safe / 100_000_000).toFixed(8)
  return `${btc} BTC`
}

/**
 * Classify a Bitcoin/Lightning/Spark payment destination purely from syntax
 * (before hitting Breez SDK `parse()`).
 */
export function classifyWalletDestination(raw: string): WalletDestinationKind {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "unknown"
  const lower = trimmed.toLowerCase()
  const withoutScheme = lower.startsWith("lightning:")
    ? lower.slice("lightning:".length)
    : lower

  if (lower.startsWith("bitcoin:")) {
    return "bip21"
  }
  if (
    withoutScheme.startsWith("lnbc") ||
    withoutScheme.startsWith("lntb") ||
    withoutScheme.startsWith("lnbcrt") ||
    withoutScheme.startsWith("lnsb")
  ) {
    return "bolt11"
  }
  if (withoutScheme.startsWith("lnurl1")) {
    return "lnurl"
  }
  if (
    withoutScheme.startsWith("sp1") ||
    withoutScheme.startsWith("sprt1") ||
    withoutScheme.startsWith("spt1") ||
    withoutScheme.startsWith("spark1p")
  ) {
    return "spark_address"
  }
  if (withoutScheme.startsWith("spark:") || withoutScheme.startsWith("spark1")) {
    return "spark_invoice"
  }
  const maybeNpub = withoutScheme.startsWith("nostr:")
    ? withoutScheme.slice("nostr:".length)
    : withoutScheme.startsWith("npub:")
      ? withoutScheme.slice("npub:".length)
      : withoutScheme
  if (maybeNpub.startsWith("npub1") && npubToPubkeyHex(maybeNpub) !== null) {
    return "spark_address"
  }
  const knownSov = resolveKnownSovereignAgent(trimmed)
  if (knownSov && !/^(bc1|tb1|bcrt1)/i.test(trimmed)) {
    return "spark_address"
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

export function formatDestinationKindLabel(kind: WalletDestinationKind): string {
  switch (kind) {
    case "bolt11":
      return "Lightning BOLT11"
    case "lightning_address":
      return "Lightning Address"
    case "lnurl":
      return "LNURL-Pay"
    case "spark_address":
      return "Spark L2"
    case "spark_invoice":
      return "Spark Invoice"
    case "bitcoin_onchain":
      return "On-Chain Bitcoin"
    case "bip21":
      return "Bitcoin BIP-21"
    case "unknown":
      return "Unknown"
  }
}

export function truncateMiddle(value: string, head = 14, tail = 10): string {
  if (value.length <= head + tail + 3) return value
  return `${value.slice(0, head)}...${value.slice(-tail)}`
}

export function formatRelativeTimestamp(epochSecs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(epochSecs) || epochSecs <= 0) return "—"
  const diffSecs = Math.max(0, Math.floor(nowMs / 1000) - Math.floor(epochSecs))
  if (diffSecs < 60) return `${diffSecs}s ago`
  if (diffSecs < 3_600) return `${Math.floor(diffSecs / 60)}m ago`
  if (diffSecs < 86_400) return `${Math.floor(diffSecs / 3_600)}h ago`
  return `${Math.floor(diffSecs / 86_400)}d ago`
}
