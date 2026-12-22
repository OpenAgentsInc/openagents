/**
 * Built-in Earn Mode refund/return flow to Sovereign Agent #4 (Dave) (`#15016`).
 *
 * Resolves Dave's live `sparkAddress` and verified reserve from Nostr relays,
 * previews exact amount + 0-fee Spark L2 quote without sending, and on explicit
 * confirmation (`--yes` CLI or human `yes` in `/earn`) sends sats back to Dave
 * and records an auditable `kind: "refund"` receipt in `earn.json`.
 */
import os from "node:os"
import { mergeEarnAndTraceSellerReceipts } from "@openagentsinc/shared/earn-concierge.ts"
import {
  discoverDaveOnNostr,
  readTraceLedgerReceipts,
  resolveTraceSellerDir,
  type DiscoveredDaveAgent
} from "@openagentsinc/trace-seller"
import {
  deriveNip06KeypairFromMnemonic,
  formatSatsNumber,
  readExistingWalletSeedSync,
  readWalletPolicyFileSync,
  resolveWalletPaths
} from "@openagentsinc/wallet"
import {
  attestOutboundWalletSendForExplorer,
  deriveParentTraceSaleExplorerTxId,
  readWalletExplorerSyncedStateSync
} from "../wallet/walletExplorerSync.ts"
import {
  getPsionicWalletRuntime,
  type PsionicWalletRuntime
} from "../wallet/walletRuntime.ts"
import {
  notifyEarnStateChanged,
  readEarnModeStateSync,
  recordEarnRefundReceiptSync
} from "./earnState.ts"

export interface PendingEarnRefund {
  readonly refundId: string
  readonly daveNpub: string
  readonly davePubkeyHex: string
  readonly daveSparkAddress: string
  readonly daveVerifiedBalanceSats: number
  readonly respondingRelays: ReadonlyArray<string>
  readonly amountSats: number
  readonly feeSats: number
  readonly walletBalanceBeforeSats: number
  readonly totalEarnedBeforeSats: number
  readonly totalRefundedBeforeSats: number
  readonly netEarnedBeforeSats: number
  readonly refundCardText: string
}

export interface ExecutedEarnRefundResult {
  readonly ok: true
  readonly refundId: string
  readonly paymentId: string
  readonly amountSats: number
  readonly feeSats: number
  readonly daveNpub: string
  readonly daveSparkAddress: string
  readonly walletBalanceBeforeSats: number
  readonly walletBalanceAfterSats: number
  readonly totalEarnedSats: number
  readonly totalRefundedSats: number
}

export interface EarnRefundOptions {
  readonly homeDir?: string | undefined
  readonly traceSellerDir?: string | undefined
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly amountSats?: number | undefined
  readonly walletRuntime?: PsionicWalletRuntime | undefined
  readonly discoverDave?: ((opts?: { readonly relayUrls?: ReadonlyArray<string> | undefined }) => Promise<DiscoveredDaveAgent>) | undefined
}

export function formatPendingRefundMarkdownCard(pending: PendingEarnRefund): string {
  return [
    "> **Refund to Sovereign Agent #4 (Dave) — Confirmation Required**",
    `> - **Amount:** \`₿ ${formatSatsNumber(pending.amountSats)} sats\` (\`${formatSatsNumber(pending.feeSats)} sat\` Spark L2 fee)`,
    `> - **Destination (Dave Spark):** \`${pending.daveSparkAddress}\``,
    `> - **Dave Identity:** \`${pending.daveNpub}\` (verified reserve: \`₿ ${formatSatsNumber(pending.daveVerifiedBalanceSats)} sats\`)`,
    `> - **Your Wallet Balance:** \`₿ ${formatSatsNumber(pending.walletBalanceBeforeSats)} sats\` (earned from Dave: \`₿ ${formatSatsNumber(pending.totalEarnedBeforeSats)} sats\`, already refunded: \`₿ ${formatSatsNumber(pending.totalRefundedBeforeSats)} sats\`)`,
    `> - **Action:** Reply **\`yes\`** to send \`₿ ${formatSatsNumber(pending.amountSats)} sats\` back to Dave over 0-fee Spark L2, or **\`no\`** to cancel.`
  ].join("\n")
}

export async function prepareDaveRefund(opts: EarnRefundOptions = {}): Promise<PendingEarnRefund> {
  const homeDir = opts.homeDir ?? os.homedir()
  const traceSellerDir = opts.traceSellerDir ?? resolveTraceSellerDir()
  const walletRt = opts.walletRuntime ?? getPsionicWalletRuntime()

  let snap = walletRt.getSnapshot()
  if (!snap.initialized) {
    throw new Error(
      "Local Bitcoin Spark wallet is not initialized (balance is 0 sats). Nothing to refund to Dave."
    )
  }
  try {
    snap = await walletRt.refresh()
  } catch (err) {
    throw new Error(
      `Could not sync local Spark wallet before refund: ${err instanceof Error ? err.message : String(err)}`
    )
  }

  const walletBalanceSats = snap.balanceSats
  if (walletBalanceSats <= 0) {
    throw new Error(
      "Your local Spark wallet balance is ₿ 0 sats. Nothing to refund to Dave."
    )
  }

  const discover = opts.discoverDave ?? ((o) => discoverDaveOnNostr({ relayUrls: o?.relayUrls }))
  const dave = await discover({ relayUrls: opts.relayUrls })
  const daveSparkAddress = dave.sparkAddress?.trim() || ""
  if (!daveSparkAddress) {
    throw new Error(
      `Discovered Sovereign Agent Dave (${dave.daveNpub}), but his Nostr profile/treasury announcement does not include a Spark address.`
    )
  }

  const rawState = readEarnModeStateSync(homeDir)
  const ledgerReceipts = await readTraceLedgerReceipts(traceSellerDir)
  const reconciled = mergeEarnAndTraceSellerReceipts(rawState.receipts, ledgerReceipts)
  const totalEarnedBeforeSats = reconciled.stats.totalEarnedSats
  const totalRefundedBeforeSats = reconciled.stats.totalRefundedSats
  const netEarnedBeforeSats = Math.max(0, totalEarnedBeforeSats - totalRefundedBeforeSats)

  let amountSats: number
  if (opts.amountSats !== undefined) {
    if (!Number.isInteger(opts.amountSats) || opts.amountSats <= 0) {
      throw new Error("Refund --amount must be a positive integer number of sats.")
    }
    amountSats = opts.amountSats
  } else {
    amountSats =
      netEarnedBeforeSats > 0
        ? Math.min(netEarnedBeforeSats, walletBalanceSats)
        : walletBalanceSats
  }

  if (amountSats > walletBalanceSats) {
    throw new Error(
      `Requested refund of ₿ ${formatSatsNumber(amountSats)} sats exceeds available wallet balance (₿ ${formatSatsNumber(walletBalanceSats)} sats).`
    )
  }

  const quote = await walletRt.prepareSend({
    destination: daveSparkAddress,
    amountSats,
    comment: "Earn Mode refund to Dave",
    source: "cli"
  })

  if (quote.totalSats > walletBalanceSats) {
    throw new Error(
      `Refund total (${formatSatsNumber(quote.totalSats)} sats incl. ${formatSatsNumber(quote.feeSats)} sat fee) exceeds wallet balance (${formatSatsNumber(walletBalanceSats)} sats).`
    )
  }

  const refundId = `dave_refund_${Date.now().toString(36)}`
  const base: Omit<PendingEarnRefund, "refundCardText"> = {
    refundId,
    daveNpub: dave.daveNpub,
    davePubkeyHex: dave.davePubkeyHex,
    daveSparkAddress,
    daveVerifiedBalanceSats: dave.verifiedBalanceSats,
    respondingRelays: dave.respondingRelays,
    amountSats: quote.amountSats,
    feeSats: quote.feeSats,
    walletBalanceBeforeSats: walletBalanceSats,
    totalEarnedBeforeSats,
    totalRefundedBeforeSats,
    netEarnedBeforeSats
  }
  return {
    ...base,
    refundCardText: formatPendingRefundMarkdownCard({ ...base, refundCardText: "" })
  }
}

export async function executeDaveRefund(opts: {
  readonly pending: PendingEarnRefund
  readonly homeDir?: string | undefined
  readonly traceSellerDir?: string | undefined
  readonly walletRuntime?: PsionicWalletRuntime | undefined
}): Promise<ExecutedEarnRefundResult> {
  const homeDir = opts.homeDir ?? os.homedir()
  const traceSellerDir = opts.traceSellerDir ?? resolveTraceSellerDir()
  const walletRt = opts.walletRuntime ?? getPsionicWalletRuntime()
  const { pending } = opts

  const priorState = readEarnModeStateSync(homeDir)
  const priorLedger = await readTraceLedgerReceipts(traceSellerDir)
  const priorReconciled = mergeEarnAndTraceSellerReceipts(priorState.receipts, priorLedger)
  const latestSaleReceipt = priorReconciled.receipts.find(
    (r) => r.kind !== "refund" && typeof r.sparkTransferId === "string" && r.sparkTransferId.length > 0
  )
  const parentTxId = latestSaleReceipt
    ? deriveParentTraceSaleExplorerTxId(
        latestSaleReceipt.sparkTransferId,
        latestSaleReceipt.settledAtMs
      )
    : null

  const sent = await walletRt.send({
    destination: pending.daveSparkAddress,
    amountSats: pending.amountSats,
    maxApprovedFeeSats: pending.feeSats,
    maxApprovedTotalSats: pending.amountSats + pending.feeSats,
    comment: "Earn Mode refund to Dave",
    source: "cli",
    explorerTxKind: "earn_trace_refund",
    explorerParentTxId: parentTxId,
    explorerRecipientNpub: pending.daveNpub,
    explorerWorkKind: "atif_trace"
  })

  // Fallback attestation when `walletRt` is an injected stub runtime that did not run `walletRuntime`'s send hook
  try {
    const walletPaths = resolveWalletPaths({ homeDir })
    const synced = readWalletExplorerSyncedStateSync(walletPaths.walletDir)
    if (!synced.syncedPaymentIds.includes(sent.paymentId)) {
      const seed = readExistingWalletSeedSync({ homeDir })
      if (seed?.mnemonic) {
        const identity = deriveNip06KeypairFromMnemonic(seed.mnemonic, 0)
        const policyDisc = readWalletPolicyFileSync(walletPaths.policyPath).policy.explorerDisclosure
        await attestOutboundWalletSendForExplorer({
          walletDir: walletPaths.walletDir,
          identity,
          destination: pending.daveSparkAddress,
          comment: "Earn Mode refund to Dave",
          sendResult: sent,
          policyDisclosure: policyDisc,
          txKindOverride: "earn_trace_refund",
          parentTxId,
          recipientNpubOverride: pending.daveNpub,
          workKindOverride: "atif_trace"
        })
      }
    }
  } catch {
    // Non-fatal: Explorer outbox failure never aborts a settled refund
  }

  recordEarnRefundReceiptSync(
    {
      paymentId: sent.paymentId,
      amountSats: pending.amountSats,
      daveNpub: pending.daveNpub,
      settledAtMs: Date.now()
    },
    homeDir
  )
  notifyEarnStateChanged()

  const rawState = readEarnModeStateSync(homeDir)
  const ledgerReceipts = await readTraceLedgerReceipts(traceSellerDir)
  const reconciled = mergeEarnAndTraceSellerReceipts(rawState.receipts, ledgerReceipts)

  return {
    ok: true,
    refundId: pending.refundId,
    paymentId: sent.paymentId,
    amountSats: pending.amountSats,
    feeSats: sent.feeSats,
    daveNpub: pending.daveNpub,
    daveSparkAddress: pending.daveSparkAddress,
    walletBalanceBeforeSats: pending.walletBalanceBeforeSats,
    walletBalanceAfterSats: sent.balanceAfterSats,
    totalEarnedSats: reconciled.stats.totalEarnedSats,
    totalRefundedSats: reconciled.stats.totalRefundedSats
  }
}

/**
 * Detects explicit user intent in `/earn` or `earn ask` to refund/return sats to Dave
 * (e.g. "return my test sats to Dave", "refund Dave", "send 2 sats back to Dave").
 */
export function parseConciergeRefundIntent(
  rawText: string
): { readonly matched: true; readonly amountSats?: number | undefined } | null {
  const text = rawText.trim()
  if (!text) return null
  const isRefundVerb =
    /\b(?:refund|return|send\s+(?:my\s+)?(?:test\s+)?(?:\d+\s+)?sats?\s+back|give\s+back|pay\s+back)\b/i.test(
      text
    )
  const mentionsDave = /\bdave\b|\btreasury\b|\bbroker\b/i.test(text)
  if (!isRefundVerb || !mentionsDave) return null
  const amtMatch = /\b(\d+)\s*sats?\b/i.exec(text)
  const amountSats = amtMatch?.[1] ? Number.parseInt(amtMatch[1], 10) : undefined
  return {
    matched: true,
    ...(amountSats !== undefined && Number.isFinite(amountSats) && amountSats > 0
      ? { amountSats }
      : {})
  }
}
