import * as fs from "node:fs"
import * as path from "node:path"
import { Effect } from "effect"
import { WalletPolicyError } from "./errors.ts"

export interface WalletSpendPolicy {
  /**
   * Maximum satoshi amount an agent tool (`wallet_send`) may spend without
   * interactive user approval. Defaults to `0` (always require confirmation).
   */
  readonly autoApproveMaxSats: number
  /**
   * Hard maximum satoshis allowed in a single agentic send.
   */
  readonly maxSingleSendSats: number
  /**
   * Rolling 24-hour satoshi spend cap for agentic sends.
   */
  readonly dailySpendLimitSats: number
  /**
   * Whether agentic `wallet_send` is permitted to execute on-chain Bitcoin
   * withdrawals (interactive user `/wallet` modal always allows withdrawals).
   */
  readonly allowOnchainWithdraw: boolean
}

export interface WalletSpendRecord {
  readonly idempotencyUuid: string
  readonly amountSats: number
  readonly feeSats: number
  readonly kind: "lightning" | "spark" | "onchain" | "lnurl"
  readonly destinationPreview: string
  readonly timestampMs: number
  readonly source: "user_tui" | "agent_tool" | "cli"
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
  readonly storageBackend: "keychain" | "file" | "env" | null
  readonly lastSyncedAtMs: number | null
}

export const DEFAULT_WALLET_SPEND_POLICY: WalletSpendPolicy = {
  autoApproveMaxSats: 0,
  maxSingleSendSats: 100_000,
  dailySpendLimitSats: 250_000,
  allowOnchainWithdraw: true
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
        : DEFAULT_WALLET_SPEND_POLICY.allowOnchainWithdraw
  }
}

export function readWalletPolicyFileSync(policyPath: string): WalletPolicyFile {
  try {
    const text = fs.readFileSync(policyPath, "utf8")
    const parsed = JSON.parse(text) as Partial<WalletPolicyFile>
    const policy = normalizeWalletSpendPolicy(parsed?.policy)
    const ledger = Array.isArray(parsed?.ledger)
      ? parsed.ledger.filter(
          (entry): entry is WalletSpendRecord =>
            Boolean(entry) &&
            typeof entry.idempotencyUuid === "string" &&
            typeof entry.amountSats === "number" &&
            Number.isFinite(entry.amountSats) &&
            typeof entry.timestampMs === "number"
        )
      : []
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

function writeJsonAtomicSync(filePath: string, data: unknown, mode = 0o600): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    // Ignore on platforms where chmod is unsupported
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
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
  sourceFilter?: "agent_tool" | "all"
): number {
  const cutoff = nowMs - DAY_MS
  let total = 0
  for (const entry of ledger) {
    if (entry.timestampMs < cutoff) continue
    if (sourceFilter === "agent_tool" && entry.source !== "agent_tool") continue
    total += Math.max(0, Math.floor(entry.amountSats))
  }
  return total
}

export function recordWalletSpendSync(
  policyPath: string,
  record: WalletSpendRecord
): WalletPolicyFile {
  const current = readWalletPolicyFileSync(policyPath)
  const filtered = current.ledger.filter(
    (item) => item.idempotencyUuid !== record.idempotencyUuid
  )
  const nextLedger = [...filtered, record].slice(-MAX_LEDGER_ENTRIES)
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
}

/**
 * Evaluate a proposed satoshi send against `WalletSpendPolicy` and the 24h ledger.
 *
 * For `source === "agent_tool"`, enforces:
 * - `allowOnchainWithdraw` when `isOnchain === true`
 * - `amountSats <= maxSingleSendSats`
 * - `spentLast24hSats + amountSats <= dailySpendLimitSats`
 * - `requiresInteractiveApproval = amountSats > autoApproveMaxSats`
 *
 * For `source === "user_tui"` / `"cli"`, the human is explicitly driving the action,
 * so policy limits do not block manual withdrawals, though we still report telemetry.
 */
export function evaluateSpendPolicy(input: {
  readonly policyFile: WalletPolicyFile
  readonly amountSats: number
  readonly isOnchain: boolean
  readonly source: "user_tui" | "agent_tool" | "cli"
  readonly nowMs?: number | undefined
}): Effect.Effect<SpendPolicyEvaluation, WalletPolicyError> {
  const nowMs = input.nowMs ?? Date.now()
  const { policy, ledger } = input.policyFile
  const spentLast24hSats = computeSpentLast24hSats(ledger, nowMs, "agent_tool")
  const remainingDailySats = Math.max(0, policy.dailySpendLimitSats - spentLast24hSats)

  if (!Number.isFinite(input.amountSats) || input.amountSats < 0) {
    return Effect.fail(
      new WalletPolicyError({
        code: "invalid_amount",
        message: `Invalid send amount: ${String(input.amountSats)} sats.`,
        requestedSats: 0
      })
    )
  }

  if (input.source === "agent_tool") {
    if (input.isOnchain && !policy.allowOnchainWithdraw) {
      return Effect.fail(
        new WalletPolicyError({
          code: "onchain_withdraw_disabled",
          message:
            "Agentic on-chain Bitcoin withdrawals are disabled by wallet spend policy. Enable `allowOnchainWithdraw` in /wallet → Policy or withdraw manually.",
          requestedSats: input.amountSats
        })
      )
    }

    if (input.amountSats > policy.maxSingleSendSats) {
      return Effect.fail(
        new WalletPolicyError({
          code: "exceeds_single_send_limit",
          message: `Requested ${input.amountSats.toLocaleString("en-US")} sats exceeds single-send limit of ${policy.maxSingleSendSats.toLocaleString("en-US")} sats. Update limits in /wallet → Policy.`,
          requestedSats: input.amountSats,
          limitSats: policy.maxSingleSendSats
        })
      )
    }

    if (spentLast24hSats + input.amountSats > policy.dailySpendLimitSats) {
      return Effect.fail(
        new WalletPolicyError({
          code: "exceeds_daily_spend_limit",
          message: `Requested ${input.amountSats.toLocaleString("en-US")} sats would exceed the 24h spend limit (${spentLast24hSats.toLocaleString("en-US")} / ${policy.dailySpendLimitSats.toLocaleString("en-US")} sats used; ${remainingDailySats.toLocaleString("en-US")} sats remaining).`,
          requestedSats: input.amountSats,
          limitSats: remainingDailySats
        })
      )
    }
  }

  const requiresInteractiveApproval =
    input.source === "agent_tool" && input.amountSats > policy.autoApproveMaxSats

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
