import * as fs from "node:fs"
import * as path from "node:path"
import {
  EXPLORER_DISCLOSURE_LEVELS,
  type ExplorerDisclosureLevel
} from "@openagentsinc/shared/explorer.ts"
import { Effect } from "effect"
import { WalletPolicyError } from "./errors.ts"

export type { ExplorerDisclosureLevel }

export interface WalletSpendPolicy {
  /**
   * Maximum satoshi total (`amountSats + feeSats`) an agent tool (`wallet_send`)
   * may spend without interactive user approval. Defaults to `0` (always require confirmation).
   */
  readonly autoApproveMaxSats: number
  /**
   * Hard maximum satoshis (`amountSats + feeSats`) allowed in a single agentic send.
   */
  readonly maxSingleSendSats: number
  /**
   * Rolling 24-hour satoshi spend cap (`amountSats + feeSats`) for agentic sends.
   */
  readonly dailySpendLimitSats: number
  /**
   * Whether agentic `wallet_send` is permitted to execute on-chain Bitcoin
   * withdrawals (interactive user `/wallet` modal always allows withdrawals).
   */
  readonly allowOnchainWithdraw: boolean
  /**
   * Optional maximum fee satoshis permitted for an agentic/CLI send (`#authority` fee cap).
   */
  readonly maxFeeSats?: number | undefined
  /**
   * Optional maximum fee basis points (`100 bps = 1%`, `#authority` relative fee cap).
   */
  readonly maxFeeBps?: number | undefined
  /**
   * Default Transaction Explorer (`/explorer`) disclosure tier (`L0_public_full` .. `L3_aggregate_only`).
   * Defaults to `"L0_public_full"`. Zero transactions are ever dropped (`100%` logged).
   */
  readonly explorerDisclosure?: ExplorerDisclosureLevel | undefined
}

export type WalletSpendRecordStatus = "settled" | "pending_unknown"

export interface WalletSpendRecord {
  readonly idempotencyUuid: string
  readonly amountSats: number
  readonly feeSats: number
  readonly kind: "lightning" | "spark" | "onchain" | "lnurl"
  readonly destinationPreview: string
  readonly timestampMs: number
  readonly source: "user_tui" | "agent_tool" | "cli"
  /**
   * Optional lowercase 64-hex BOLT11/HTLC paymentHash for invoice-hash idempotency deduplication.
   */
  readonly paymentHashHex?: string | undefined
  /**
   * `"settled"` for confirmed spends, `"pending_unknown"` for ambiguous transport-timeout
   * reservations that still count against the rolling 24h cap until reconciled by a retry
   * with the same `idempotencyUuid`.
   */
  readonly status?: WalletSpendRecordStatus | undefined
}

export interface WalletPolicyFile {
  readonly schemaVersion: 1
  readonly policy: WalletSpendPolicy
  readonly ledger: ReadonlyArray<WalletSpendRecord>
}

export interface WalletCachedState {
  readonly schemaVersion: 1
  readonly initialized: boolean
  readonly network: "mainnet" | "regtest"
  readonly balanceSats: number
  readonly sparkAddress: string | null
  readonly npub: string | null
  readonly pubkeyHex: string | null
  readonly storageBackend: "keychain" | "dpapi" | "file" | "env" | null
  readonly lastSyncedAtMs: number | null
}

export const DEFAULT_WALLET_SPEND_POLICY: WalletSpendPolicy = {
  autoApproveMaxSats: 0,
  maxSingleSendSats: 100_000,
  dailySpendLimitSats: 250_000,
  allowOnchainWithdraw: true,
  explorerDisclosure: "L0_public_full"
}

export type ExplorerPrivacyShortName = "full" | "pseudonymous" | "redacted" | "aggregate"

const VALID_EXPLORER_DISCLOSURE_SET: ReadonlySet<string> = new Set(EXPLORER_DISCLOSURE_LEVELS)

export function isValidExplorerDisclosureLevel(value: unknown): value is ExplorerDisclosureLevel {
  return typeof value === "string" && VALID_EXPLORER_DISCLOSURE_SET.has(value)
}

/**
 * Parse a CLI `--privacy` / `--explorer-disclosure` flag or canonical `ExplorerDisclosureLevel`.
 * Strictly refuses any "skip logging" / "ecosystem_only" / "off" drop mode (`INV-EXP-06`).
 */
export function parseExplorerDisclosureInput(raw: string): ExplorerDisclosureLevel {
  const clean = raw.trim()
  if (isValidExplorerDisclosureLevel(clean)) {
    return clean
  }
  const lower = clean.toLowerCase()
  switch (lower) {
    case "full":
    case "l0":
    case "l0_public_full":
      return "L0_public_full"
    case "pseudonymous":
    case "l1":
    case "l1_public_pseudonymous":
      return "L1_public_pseudonymous"
    case "redacted":
    case "l2":
    case "l2_public_redacted":
      return "L2_public_redacted"
    case "aggregate":
    case "l3":
    case "l3_aggregate_only":
      return "L3_aggregate_only"
    default:
      throw new Error(
        `Invalid explorer disclosure '${raw}': expected full, pseudonymous, redacted, or aggregate (100% of transactions are logged; zero skip-logging modes).`
      )
  }
}

export function formatExplorerDisclosureShort(
  level?: ExplorerDisclosureLevel | undefined
): ExplorerPrivacyShortName {
  switch (level) {
    case "L1_public_pseudonymous":
      return "pseudonymous"
    case "L2_public_redacted":
      return "redacted"
    case "L3_aggregate_only":
      return "aggregate"
    case "L0_public_full":
    default:
      return "full"
  }
}

export function formatExplorerDisclosureDisplay(
  level?: ExplorerDisclosureLevel | undefined
): string {
  const resolved: ExplorerDisclosureLevel = isValidExplorerDisclosureLevel(level)
    ? level
    : "L0_public_full"
  return `${formatExplorerDisclosureShort(resolved)} (${resolved})`
}

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_LEDGER_ENTRIES = 500

function sanitizePositiveInt(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback
  }
  return Math.floor(value)
}

export function normalizeWalletSpendPolicy(
  raw: Partial<WalletSpendPolicy> | null | undefined
): WalletSpendPolicy {
  const rawDisc = raw?.explorerDisclosure
  const explorerDisclosure: ExplorerDisclosureLevel = isValidExplorerDisclosureLevel(rawDisc)
    ? rawDisc
    : "L0_public_full"
  return {
    autoApproveMaxSats: sanitizePositiveInt(
      raw?.autoApproveMaxSats,
      DEFAULT_WALLET_SPEND_POLICY.autoApproveMaxSats
    ),
    maxSingleSendSats: sanitizePositiveInt(
      raw?.maxSingleSendSats,
      DEFAULT_WALLET_SPEND_POLICY.maxSingleSendSats
    ),
    dailySpendLimitSats: sanitizePositiveInt(
      raw?.dailySpendLimitSats,
      DEFAULT_WALLET_SPEND_POLICY.dailySpendLimitSats
    ),
    allowOnchainWithdraw:
      typeof raw?.allowOnchainWithdraw === "boolean"
        ? raw.allowOnchainWithdraw
        : DEFAULT_WALLET_SPEND_POLICY.allowOnchainWithdraw,
    ...(typeof raw?.maxFeeSats === "number" && Number.isFinite(raw.maxFeeSats) && raw.maxFeeSats >= 0
      ? { maxFeeSats: Math.floor(raw.maxFeeSats) }
      : {}),
    ...(typeof raw?.maxFeeBps === "number" && Number.isFinite(raw.maxFeeBps) && raw.maxFeeBps >= 0
      ? { maxFeeBps: Math.min(10_000, Math.floor(raw.maxFeeBps)) }
      : {}),
    explorerDisclosure
  }
}

export function readWalletPolicyFileSync(policyPath: string): WalletPolicyFile {
  try {
    const text = fs.readFileSync(policyPath, "utf8")
    const parsed = JSON.parse(text) as Partial<WalletPolicyFile>
    const policy = normalizeWalletSpendPolicy(parsed?.policy)
    const ledger: Array<WalletSpendRecord> = []
    if (Array.isArray(parsed?.ledger)) {
      for (const entry of parsed.ledger) {
        if (
          entry &&
          typeof entry.idempotencyUuid === "string" &&
          typeof entry.amountSats === "number" &&
          Number.isFinite(entry.amountSats) &&
          typeof entry.timestampMs === "number" &&
          Number.isFinite(entry.timestampMs)
        ) {
          ledger.push({
            idempotencyUuid: entry.idempotencyUuid,
            amountSats: sanitizePositiveInt(entry.amountSats, 0),
            feeSats: sanitizePositiveInt(entry.feeSats, 0),
            kind:
              entry.kind === "lightning" ||
              entry.kind === "spark" ||
              entry.kind === "onchain" ||
              entry.kind === "lnurl"
                ? entry.kind
                : "lightning",
            destinationPreview:
              typeof entry.destinationPreview === "string" ? entry.destinationPreview : "",
            timestampMs: entry.timestampMs,
            source:
              entry.source === "user_tui" || entry.source === "agent_tool" || entry.source === "cli"
                ? entry.source
                : "agent_tool",
            ...(typeof entry.paymentHashHex === "string" &&
            /^[0-9a-f]{64}$/i.test(entry.paymentHashHex.trim())
              ? { paymentHashHex: entry.paymentHashHex.trim().toLowerCase() }
              : {}),
            ...(entry.status === "settled" || entry.status === "pending_unknown"
              ? { status: entry.status }
              : {})
          })
        }
      }
    }
    return {
      schemaVersion: 1,
      policy,
      ledger
    }
  } catch {
    return {
      schemaVersion: 1,
      policy: { ...DEFAULT_WALLET_SPEND_POLICY },
      ledger: []
    }
  }
}

let atomicWriteSeq = 0

function writeJsonAtomicSync(filePath: string, data: unknown, mode = 0o600): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    // Ignore on platforms where chmod is unsupported
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++atomicWriteSeq}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode })
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, mode)
  } catch {
    // Ignore chmod failures
  }
}

export function saveWalletSpendPolicySync(
  policyPath: string,
  patch: Partial<WalletSpendPolicy>
): WalletSpendPolicy {
  const current = readWalletPolicyFileSync(policyPath)
  const nextPolicy = normalizeWalletSpendPolicy({
    ...current.policy,
    ...patch
  })
  writeJsonAtomicSync(policyPath, {
    schemaVersion: 1,
    policy: nextPolicy,
    ledger: current.ledger
  } satisfies WalletPolicyFile)
  return nextPolicy
}

export function computeSpentLast24hSats(
  ledger: ReadonlyArray<WalletSpendRecord>,
  nowMs = Date.now(),
  sourceFilter?: "agent_tool" | "policy_enforced" | "all",
  excludePendingIdempotencyUuid?: string
): number {
  const cutoff = nowMs - DAY_MS
  let total = 0
  for (const entry of ledger) {
    if (entry.timestampMs < cutoff) continue
    if (sourceFilter === "agent_tool" && entry.source !== "agent_tool") continue
    if (
      sourceFilter === "policy_enforced" &&
      entry.source !== "agent_tool" &&
      entry.source !== "cli"
    ) {
      continue
    }
    if (
      excludePendingIdempotencyUuid !== undefined &&
      entry.status === "pending_unknown" &&
      entry.idempotencyUuid === excludePendingIdempotencyUuid
    ) {
      // Same idempotencyUuid retry reconciles its own pending reservation rather than double-counting.
      continue
    }
    const amt = sanitizePositiveInt(entry.amountSats, 0)
    const fee = sanitizePositiveInt(entry.feeSats, 0)
    total += amt + fee
  }
  return total
}

export function recordWalletSpendSync(
  policyPath: string,
  record: WalletSpendRecord
): WalletPolicyFile {
  const current = readWalletPolicyFileSync(policyPath)
  const normalizedRecord: WalletSpendRecord = {
    ...record,
    amountSats: sanitizePositiveInt(record.amountSats, 0),
    feeSats: sanitizePositiveInt(record.feeSats, 0),
    ...(record.paymentHashHex && /^[0-9a-f]{64}$/i.test(record.paymentHashHex.trim())
      ? { paymentHashHex: record.paymentHashHex.trim().toLowerCase() }
      : {}),
    status: record.status ?? "settled"
  }
  const filtered = current.ledger.filter(
    (item) => item.idempotencyUuid !== normalizedRecord.idempotencyUuid
  )
  const nextLedger = [...filtered, normalizedRecord].slice(-MAX_LEDGER_ENTRIES)
  const next: WalletPolicyFile = {
    schemaVersion: 1,
    policy: current.policy,
    ledger: nextLedger
  }
  writeJsonAtomicSync(policyPath, next)
  return next
}

export interface SpendPolicyEvaluation {
  readonly allowed: boolean
  readonly requiresInteractiveApproval: boolean
  readonly spentLast24hSats: number
  readonly remainingDailySats: number
  readonly policy: WalletSpendPolicy
  readonly reason?: string | undefined
}

/**
 * Evaluate a proposed satoshi send (`totalSats = amountSats + feeSats`) against
 * `WalletSpendPolicy` and the rolling 24h ledger (including pending ambiguous reservations).
 *
 * For `source === "agent_tool"` and `source === "cli"`, enforces:
 * - `allowOnchainWithdraw` when `isOnchain === true`
 * - `totalSats <= maxSingleSendSats`
 * - `spentLast24hSats + totalSats <= dailySpendLimitSats`
 * - `requiresInteractiveApproval = source === "agent_tool" && totalSats > autoApproveMaxSats`
 *
 * For `source === "user_tui"`, the human is explicitly driving the interactive `/wallet` modal,
 * so policy limits do not block manual withdrawals, though we still report telemetry.
 */
export function evaluateSpendPolicy(input: {
  readonly policyFile: WalletPolicyFile
  readonly amountSats: number
  readonly feeSats?: number | undefined
  readonly isOnchain: boolean
  readonly source: "user_tui" | "agent_tool" | "cli"
  readonly nowMs?: number | undefined
  readonly idempotencyUuid?: string | undefined
  readonly paymentHashHex?: string | undefined
  readonly enforceInteractiveApproval?: boolean | undefined
  readonly interactiveApprovalGranted?: boolean | undefined
}): Effect.Effect<SpendPolicyEvaluation, WalletPolicyError> {
  const nowMs = input.nowMs ?? Date.now()
  const { policy, ledger } = input.policyFile

  if (!Number.isFinite(input.amountSats) || input.amountSats < 0) {
    return Effect.fail(
      new WalletPolicyError({
        code: "invalid_amount",
        message: `Invalid send amount: ${String(input.amountSats)} sats.`,
        requestedSats: 0
      })
    )
  }

  const rawFee = input.feeSats ?? 0
  if (!Number.isFinite(rawFee) || rawFee < 0) {
    return Effect.fail(
      new WalletPolicyError({
        code: "invalid_amount",
        message: `Invalid fee amount: ${String(rawFee)} sats.`,
        requestedSats: 0
      })
    )
  }

  const amountSats = Math.floor(input.amountSats)
  const feeSats = Math.floor(rawFee)
  const totalSats = amountSats + feeSats

  const spentLast24hSats = computeSpentLast24hSats(
    ledger,
    nowMs,
    "policy_enforced",
    input.idempotencyUuid
  )
  const remainingDailySats = Math.max(0, policy.dailySpendLimitSats - spentLast24hSats)

  // Invoice-hash idempotency: block duplicate payment of an already settled (or different-key pending) BOLT11/HTLC hash
  const normalizedInvoiceHash =
    input.paymentHashHex && /^[0-9a-f]{64}$/i.test(input.paymentHashHex.trim())
      ? input.paymentHashHex.trim().toLowerCase()
      : undefined
  if (normalizedInvoiceHash) {
    const cutoff = nowMs - DAY_MS
    const existingByHash = ledger.find(
      (entry) =>
        entry.timestampMs >= cutoff &&
        entry.paymentHashHex === normalizedInvoiceHash &&
        (entry.status !== "pending_unknown" || entry.idempotencyUuid !== input.idempotencyUuid)
    )
    if (existingByHash) {
      return Effect.fail(
        new WalletPolicyError({
          code: "duplicate_invoice_hash",
          message: `Invoice paymentHash ${normalizedInvoiceHash.slice(0, 16)}… was already paid or reserved (idempotencyUuid=${existingByHash.idempotencyUuid}).`,
          requestedSats: totalSats
        })
      )
    }
  }

  if (input.source === "agent_tool" || input.source === "cli") {
    if (policy.maxFeeSats !== undefined && feeSats > policy.maxFeeSats) {
      return Effect.fail(
        new WalletPolicyError({
          code: "exceeds_max_fee_sats",
          message: `Fee ${feeSats.toLocaleString("en-US")} sats exceeds maxFeeSats policy cap of ${policy.maxFeeSats.toLocaleString("en-US")} sats.`,
          requestedSats: feeSats,
          limitSats: policy.maxFeeSats
        })
      )
    }

    if (
      policy.maxFeeBps !== undefined &&
      amountSats > 0 &&
      BigInt(feeSats) * 10_000n > BigInt(amountSats) * BigInt(policy.maxFeeBps)
    ) {
      const maxAllowedFee = Number((BigInt(amountSats) * BigInt(policy.maxFeeBps)) / 10_000n)
      return Effect.fail(
        new WalletPolicyError({
          code: "exceeds_max_fee_bps",
          message: `Fee ${feeSats.toLocaleString("en-US")} sats exceeds maxFeeBps policy cap (${policy.maxFeeBps} bps = ${maxAllowedFee.toLocaleString("en-US")} sats).`,
          requestedSats: feeSats,
          limitSats: maxAllowedFee
        })
      )
    }
    if (input.isOnchain && !policy.allowOnchainWithdraw) {
      return Effect.fail(
        new WalletPolicyError({
          code: "onchain_withdraw_disabled",
          message:
            "On-chain Bitcoin withdrawals are disabled by wallet spend policy. Enable `allowOnchainWithdraw` in /wallet → Policy or via `psionic-code wallet policy --allow-onchain true`.",
          requestedSats: totalSats
        })
      )
    }

    if (totalSats > policy.maxSingleSendSats) {
      return Effect.fail(
        new WalletPolicyError({
          code: "exceeds_single_send_limit",
          message: `Requested ${totalSats.toLocaleString("en-US")} sats (${amountSats.toLocaleString("en-US")} + ${feeSats.toLocaleString("en-US")} fee) exceeds single-send limit of ${policy.maxSingleSendSats.toLocaleString("en-US")} sats. Update limits in /wallet → Policy.`,
          requestedSats: totalSats,
          limitSats: policy.maxSingleSendSats
        })
      )
    }

    if (spentLast24hSats + totalSats > policy.dailySpendLimitSats) {
      return Effect.fail(
        new WalletPolicyError({
          code: "exceeds_daily_spend_limit",
          message: `Requested ${totalSats.toLocaleString("en-US")} sats (${amountSats.toLocaleString("en-US")} + ${feeSats.toLocaleString("en-US")} fee) would exceed the 24h spend limit (${spentLast24hSats.toLocaleString("en-US")} / ${policy.dailySpendLimitSats.toLocaleString("en-US")} sats used; ${remainingDailySats.toLocaleString("en-US")} sats remaining).`,
          requestedSats: totalSats,
          limitSats: remainingDailySats
        })
      )
    }
  }

  const requiresInteractiveApproval =
    input.source === "agent_tool" && totalSats > policy.autoApproveMaxSats

  if (
    requiresInteractiveApproval &&
    input.enforceInteractiveApproval === true &&
    input.interactiveApprovalGranted !== true
  ) {
    return Effect.fail(
      new WalletPolicyError({
        code: "interactive_approval_required",
        message: `Agent spend of ${totalSats.toLocaleString("en-US")} sats exceeds autoApproveMaxSats (${policy.autoApproveMaxSats.toLocaleString("en-US")} sats) and requires interactive TTY/TUI approval.`,
        requestedSats: totalSats,
        limitSats: policy.autoApproveMaxSats
      })
    )
  }

  return Effect.succeed({
    allowed: true,
    requiresInteractiveApproval,
    spentLast24hSats,
    remainingDailySats,
    policy
  })
}

export function readCachedWalletStateSync(statePath: string): WalletCachedState | null {
  try {
    const raw = fs.readFileSync(statePath, "utf8")
    const parsed = JSON.parse(raw) as Partial<WalletCachedState>
    if (parsed?.schemaVersion !== 1 || typeof parsed.initialized !== "boolean") {
      return null
    }
    return {
      schemaVersion: 1,
      initialized: parsed.initialized,
      network: parsed.network === "regtest" ? "regtest" : "mainnet",
      balanceSats:
        typeof parsed.balanceSats === "number" && Number.isFinite(parsed.balanceSats)
          ? Math.max(0, Math.floor(parsed.balanceSats))
          : 0,
      sparkAddress: typeof parsed.sparkAddress === "string" ? parsed.sparkAddress : null,
      npub: typeof parsed.npub === "string" ? parsed.npub : null,
      pubkeyHex: typeof parsed.pubkeyHex === "string" ? parsed.pubkeyHex : null,
      storageBackend:
        parsed.storageBackend === "keychain" ||
        parsed.storageBackend === "dpapi" ||
        parsed.storageBackend === "file" ||
        parsed.storageBackend === "env"
          ? parsed.storageBackend
          : null,
      lastSyncedAtMs:
        typeof parsed.lastSyncedAtMs === "number" && Number.isFinite(parsed.lastSyncedAtMs)
          ? parsed.lastSyncedAtMs
          : null
    }
  } catch {
    return null
  }
}

export function writeCachedWalletStateSync(
  statePath: string,
  state: WalletCachedState
): void {
  writeJsonAtomicSync(statePath, state, 0o600)
}
