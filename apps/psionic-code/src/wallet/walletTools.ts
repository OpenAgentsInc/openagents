/**
 * Programmatic agentic Bitcoin / Lightning / Spark wallet tools for Psionic Code.
 *
 * Allows the agent to check balance, generate BOLT11 / Spark / on-chain receive
 * requests, inspect transaction history, claim unclaimed on-chain deposits, and
 * send Bitcoin/Lightning/Spark payments governed by the user's SpendPolicy and
 * interactive approval gate.
 */
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  formatSatsNumber,
  parseExplorerDisclosureInput,
  type ExplorerDisclosureLevel,
  type OnchainConfirmationSpeed,
  type WalletReceiveMethod
} from "@openagentsinc/wallet"
import type { WorkspaceTool, WorkspaceToolOutput } from "../tools/workspaceTools.ts"
import {
  WalletRuntimeService,
  getPsionicWalletRuntime,
  makeWalletRuntimeServiceFromRuntime,
  type PsionicWalletRuntime,
  type WalletRuntimeServiceShape
} from "./walletRuntime.ts"

export { WalletRuntimeService, makeWalletRuntimeServiceFromRuntime, type WalletRuntimeServiceShape }

class WalletSpendApprovalError extends Data.TaggedError("WalletSpendApprovalError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const WALLET_BALANCE_TOOL_NAME = "wallet_balance" as const
export const WALLET_RECEIVE_TOOL_NAME = "wallet_receive" as const
export const WALLET_SEND_TOOL_NAME = "wallet_send" as const
export const WALLET_HISTORY_TOOL_NAME = "wallet_history" as const
export const WALLET_CLAIM_DEPOSITS_TOOL_NAME = "wallet_claim_deposits" as const

export const ALL_WALLET_TOOL_NAMES = [
  WALLET_BALANCE_TOOL_NAME,
  WALLET_RECEIVE_TOOL_NAME,
  WALLET_SEND_TOOL_NAME,
  WALLET_HISTORY_TOOL_NAME,
  WALLET_CLAIM_DEPOSITS_TOOL_NAME
] as const

export interface WalletSendApprovalRequest {
  readonly destination: string
  readonly amountSats: number
  readonly feeSats: number
  readonly totalSats?: number | undefined
  readonly method: string
  readonly memo?: string | undefined
  readonly reason: string
}

export interface WalletToolsDependencies {
  readonly getRuntime?: (() => PsionicWalletRuntime) | undefined
  /**
   * Optional interactive user approval callback invoked whenever a `wallet_send`
   * call exceeds `policy.autoApproveMaxSats` (within `maxSingleSendSats` and `dailySpendLimitSats`).
   * Return `true` to approve and broadcast, `false` to deny.
   */
  readonly requestSpendApproval?:
    | ((request: WalletSendApprovalRequest) => Promise<boolean>)
    | undefined
}

function fmtSatsBadge(sats: number): string {
  return `₿ ${formatSatsNumber(sats)} sats`
}

function parseJsonObject(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return {}
  try {
    const parsed = JSON.parse(trimmed)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function toNumberArg(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return Math.floor(value)
  if (typeof value === "string" && value.trim().length > 0) {
    const n = Number(value.trim())
    if (Number.isFinite(n)) return Math.floor(n)
  }
  return undefined
}

function toStringArg(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function normalizeReceiveMethod(raw: string | undefined): WalletReceiveMethod {
  const lower = (raw ?? "lightning").toLowerCase()
  if (lower === "spark" || lower === "spark_address" || lower === "spark_invoice") return "spark"
  if (
    lower === "onchain" ||
    lower === "bitcoin" ||
    lower === "btc" ||
    lower === "bitcoin_address"
  ) {
    return "onchain"
  }
  return "lightning"
}

function normalizeConfirmationSpeed(raw: string | undefined): OnchainConfirmationSpeed | undefined {
  const lower = (raw ?? "").toLowerCase()
  if (lower === "fast" || lower === "medium" || lower === "slow") return lower
  return undefined
}

export function createWalletWorkspaceTools(
  deps: WalletToolsDependencies = {}
): ReadonlyArray<WorkspaceTool> {
  const resolveServiceEffect: Effect.Effect<WalletRuntimeServiceShape> = Effect.map(
    Effect.serviceOption(WalletRuntimeService),
    (opt) =>
      Option.isSome(opt) && deps.getRuntime === undefined
        ? opt.value
        : makeWalletRuntimeServiceFromRuntime(
            deps.getRuntime ? deps.getRuntime() : getPsionicWalletRuntime()
          )
  )

  const walletBalanceTool: WorkspaceTool = {
    name: WALLET_BALANCE_TOOL_NAME,
    origin: "builtin",
    description:
      "Check the local self-custodial Bitcoin / Lightning / Spark wallet balance, addresses, network, and agent spend policy limits.",
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: () => "balance",
    parameters: {
      type: "object",
      properties: {
        sync: {
          type: "boolean",
          description:
            "When true, force a live Spark network sync before returning balance (default true)."
        }
      },
      required: [],
      additionalProperties: false
    },
    executeRaw: (rawArgs: string): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const args = parseJsonObject(rawArgs)
        const sync = args?.sync !== false
        const svc = yield* resolveServiceEffect
        const snapExit = yield* Effect.result(sync ? svc.refresh() : svc.getSnapshot())
        if (snapExit._tag === "Failure") {
          return {
            ok: false,
            content: `Wallet balance check failed: ${snapExit.failure.message}`,
            preview: "wallet error"
          }
        }
        const snap = snapExit.success
        if (!snap.initialized) {
          return {
            ok: true,
            content: JSON.stringify(
              {
                initialized: false,
                balanceSats: 0,
                badge: fmtSatsBadge(0),
                network: snap.network,
                message:
                  "Bitcoin wallet is not initialized yet. Ask the user to open /wallet to create or import a 12-word recovery phrase."
              },
              null,
              2
            ),
            preview: "Wallet not initialized (₿ 0 sats)"
          }
        }
        return {
          ok: true,
          content: JSON.stringify(
            {
              initialized: true,
              connected: snap.connected,
              network: snap.network,
              balanceSats: snap.balanceSats,
              badge: fmtSatsBadge(snap.balanceSats),
              sparkAddress: snap.sparkAddress,
              npub: snap.npub,
              storageBackend: snap.storageBackend,
              policy: snap.policy,
              spentLast24hSats: snap.spentLast24hSats,
              remainingDailySats: snap.remainingDailySats
            },
            null,
            2
          ),
          preview: `${fmtSatsBadge(snap.balanceSats)} (${snap.network})`
        }
      })
  }

  const walletReceiveTool: WorkspaceTool = {
    name: WALLET_RECEIVE_TOOL_NAME,
    origin: "builtin",
    description:
      "Generate a Bitcoin receive request: a BOLT11 Lightning invoice ('lightning'), a Spark address/invoice ('spark'), or an on-chain Bitcoin deposit address ('onchain').",
    readOnly: false,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const a = parseJsonObject(rawArgs)
      const method = toStringArg(a?.method) ?? "lightning"
      const amt = toNumberArg(a?.amount_sats ?? a?.amountSats)
      return amt ? `${method} ${amt} sats` : method
    },
    parameters: {
      type: "object",
      properties: {
        method: {
          type: "string",
          enum: ["lightning", "spark", "onchain"],
          description:
            "Receive rail: 'lightning' (BOLT11 invoice), 'spark' (Spark address/invoice), or 'onchain' (BTC deposit address)."
        },
        amount_sats: {
          type: "number",
          description: "Optional satoshi amount for BOLT11 or Spark invoice."
        },
        description: {
          type: "string",
          description: "Optional invoice memo / description."
        }
      },
      required: ["method"],
      additionalProperties: false
    },
    executeRaw: (rawArgs: string): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const args = parseJsonObject(rawArgs)
        if (!args) {
          return {
            ok: false,
            content: "Invalid JSON arguments for wallet_receive.",
            preview: "invalid args"
          }
        }
        const method = normalizeReceiveMethod(toStringArg(args.method))
        const amountSats = toNumberArg(args.amount_sats ?? args.amountSats)
        const description = toStringArg(args.description ?? args.memo)
        const svc = yield* resolveServiceEffect
        const resExit = yield* Effect.result(svc.receive({ method, amountSats, description }))
        if (resExit._tag === "Failure") {
          return {
            ok: false,
            content: `wallet_receive failed: ${resExit.failure.message}`,
            preview: "receive error"
          }
        }
        const res = resExit.success
        return {
          ok: true,
          content: JSON.stringify(res, null, 2),
          preview: `Receive (${res.method}): ${res.paymentRequest.slice(0, 32)}…`
        }
      })
  }

  const walletSendTool: WorkspaceTool = {
    name: WALLET_SEND_TOOL_NAME,
    origin: "builtin",
    description:
      "Prepare or execute a Bitcoin / Lightning / Spark payment (BOLT11 invoice, Lightning Address user@domain, LNURL-pay, Spark address, or on-chain BTC withdrawal). Enforces the user's SpendPolicy and requires interactive approval above autoApproveMaxSats.",
    readOnly: false,
    concurrencySafe: false,
    destructive: true,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => true,
    summarizeArgs: (rawArgs) => {
      const a = parseJsonObject(rawArgs)
      const dest = toStringArg(a?.destination)?.slice(0, 24) ?? "dest"
      const amt = toNumberArg(a?.amount_sats ?? a?.amountSats)
      return amt ? `${amt} sats → ${dest}` : dest
    },
    parameters: {
      type: "object",
      properties: {
        destination: {
          type: "string",
          description:
            "BOLT11 invoice, Lightning Address (user@domain), LNURL, Spark address, or on-chain Bitcoin address."
        },
        amount_sats: {
          type: "number",
          description: "Amount in satoshis (optional when paying a fixed-amount BOLT11 invoice)."
        },
        comment: {
          type: "string",
          description: "Optional payment memo / LNURL comment."
        },
        confirmation_speed: {
          type: "string",
          enum: ["fast", "medium", "slow"],
          description: "Optional on-chain withdrawal confirmation speed."
        },
        privacy: {
          type: "string",
          enum: ["full", "pseudonymous", "redacted", "aggregate"],
          description:
            "Optional Transaction Explorer disclosure tier override for this send (defaults to policy explorerDisclosure)."
        },
        dry_run: {
          type: "boolean",
          description:
            "When true, prepare and return fee quote + policy check without sending funds."
        }
      },
      required: ["destination"],
      additionalProperties: false
    },
    executeRaw: (rawArgs: string): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const args = parseJsonObject(rawArgs)
        if (!args) {
          return {
            ok: false,
            content: "Invalid JSON arguments for wallet_send.",
            preview: "invalid args"
          }
        }
        const destination = toStringArg(args.destination)
        if (!destination) {
          return {
            ok: false,
            content: "wallet_send requires a non-empty 'destination'.",
            preview: "missing destination"
          }
        }
        const amountSats = toNumberArg(args.amount_sats ?? args.amountSats)
        const comment = toStringArg(args.comment ?? args.memo)
        const confirmationSpeed = normalizeConfirmationSpeed(
          toStringArg(args.confirmation_speed ?? args.confirmationSpeed)
        )
        let explorerPrivacy: ExplorerDisclosureLevel | undefined
        const rawPrivacy = toStringArg(args.privacy ?? args.explorerPrivacy)
        if (rawPrivacy) {
          try {
            explorerPrivacy = parseExplorerDisclosureInput(rawPrivacy)
          } catch (err) {
            return {
              ok: false,
              content: `wallet_send failed: ${err instanceof Error ? err.message : String(err)}`,
              preview: "invalid privacy"
            }
          }
        }
        const dryRun = args.dry_run === true || args.dryRun === true

        const svc = yield* resolveServiceEffect
        const quoteExit = yield* Effect.result(
          svc.prepareSend({
            destination,
            amountSats,
            confirmationSpeed,
            comment,
            source: "agent_tool"
          })
        )
        if (quoteExit._tag === "Failure") {
          return {
            ok: false,
            content: `wallet_send failed: ${quoteExit.failure.message}`,
            preview: "send error"
          }
        }
        const quote = quoteExit.success
        const evalRes = quote.policyEvaluation
        if (!evalRes.allowed) {
          return {
            ok: false,
            content: JSON.stringify(
              {
                status: "denied_by_policy",
                reason:
                  evalRes.reason ??
                  `Payment exceeds spend policy (max single: ${evalRes.policy.maxSingleSendSats} sats, remaining 24h: ${evalRes.remainingDailySats} sats).`,
                quote
              },
              null,
              2
            ),
            preview: "Denied by wallet spend policy"
          }
        }

        if (dryRun) {
          const decisionLabel = evalRes.requiresInteractiveApproval
            ? "require_approval"
            : "auto_approve"
          return {
            ok: true,
            content: JSON.stringify(
              {
                status: "dry_run_quote",
                decision: decisionLabel,
                quote
              },
              null,
              2
            ),
            preview: `Quote ₿ ${quote.amountSats} sats (+${quote.feeSats} fee = ${quote.totalSats} total) · ${decisionLabel}`
          }
        }

        if (evalRes.requiresInteractiveApproval) {
          if (!deps.requestSpendApproval) {
            return {
              ok: false,
              content: JSON.stringify(
                {
                  status: "approval_required",
                  reason: `Payment total ${quote.totalSats} sats (${quote.amountSats} sats + ${quote.feeSats} sats fee) exceeds autoApproveMaxSats (${evalRes.policy.autoApproveMaxSats} sats) and no interactive approval handler is attached. Ask the user to approve via /wallet or raise autoApproveMaxSats.`,
                  quote
                },
                null,
                2
              ),
              preview: `Approval required for ₿ ${quote.totalSats} sats total`
            }
          }
          const approvalExit = yield* Effect.result(
            Effect.tryPromise({
              try: () =>
                deps.requestSpendApproval!({
                  destination,
                  amountSats: quote.amountSats,
                  feeSats: quote.feeSats,
                  totalSats: quote.totalSats,
                  method: quote.destinationKind,
                  memo: comment,
                  reason: `Total ${quote.totalSats} sats (${quote.amountSats} sats + ${quote.feeSats} sats fee) exceeds auto-approve cap (${evalRes.policy.autoApproveMaxSats} sats).`
                }),
              catch: (err) =>
                err instanceof WalletSpendApprovalError
                  ? err
                  : new WalletSpendApprovalError({
                      message: err instanceof Error ? err.message : String(err),
                      cause: err
                    })
            })
          )
          if (approvalExit._tag === "Failure") {
            return {
              ok: false,
              content: `wallet_send failed: ${approvalExit.failure.message}`,
              preview: "send error"
            }
          }
          if (!approvalExit.success) {
            return {
              ok: false,
              content: JSON.stringify(
                {
                  status: "denied_by_user",
                  reason: "User declined the wallet_send payment approval prompt.",
                  quote
                },
                null,
                2
              ),
              preview: "Payment declined by user"
            }
          }
        }

        const sendExit = yield* Effect.result(
          svc.send({
            destination,
            amountSats: quote.amountSats,
            confirmationSpeed,
            comment,
            source: "agent_tool",
            maxApprovedTotalSats: quote.totalSats,
            maxApprovedFeeSats: quote.feeSats,
            ...(explorerPrivacy !== undefined ? { explorerPrivacy } : {})
          })
        )
        if (sendExit._tag === "Failure") {
          return {
            ok: false,
            content: `wallet_send failed: ${sendExit.failure.message}`,
            preview: "send error"
          }
        }
        const receipt = sendExit.success
        return {
          ok: true,
          content: JSON.stringify(
            {
              status: receipt.status,
              paymentId: receipt.paymentId,
              idempotencyKey: receipt.idempotencyKey,
              destinationKind: receipt.destinationKind,
              amountSats: receipt.amountSats,
              feeSats: receipt.feeSats,
              balanceAfterSats: receipt.balanceAfterSats,
              badge: fmtSatsBadge(receipt.balanceAfterSats),
              txId: receipt.txId
            },
            null,
            2
          ),
          preview: `Sent ₿ ${receipt.amountSats} sats (+${receipt.feeSats} fee) · bal ${fmtSatsBadge(receipt.balanceAfterSats)}`,
          mutated: true
        }
      })
  }

  const walletHistoryTool: WorkspaceTool = {
    name: WALLET_HISTORY_TOOL_NAME,
    origin: "builtin",
    description: "List recent sent and received Bitcoin / Lightning / Spark payments.",
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const a = parseJsonObject(rawArgs)
      const limit = toNumberArg(a?.limit) ?? 20
      return `last ${limit}`
    },
    parameters: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          description: "Maximum number of payments to return (default 20, max 100)."
        }
      },
      required: [],
      additionalProperties: false
    },
    executeRaw: (rawArgs: string): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const args = parseJsonObject(rawArgs)
        const rawLimit = toNumberArg(args?.limit)
        const limit = rawLimit !== undefined ? Math.min(100, Math.max(1, rawLimit)) : 20
        const svc = yield* resolveServiceEffect
        const paymentsExit = yield* Effect.result(svc.listPayments(limit))
        if (paymentsExit._tag === "Failure") {
          return {
            ok: false,
            content: `wallet_history failed: ${paymentsExit.failure.message}`,
            preview: "history error"
          }
        }
        const payments = paymentsExit.success
        return {
          ok: true,
          content: JSON.stringify({ count: payments.length, payments }, null, 2),
          preview: `${payments.length} wallet payment(s)`
        }
      })
  }

  const walletClaimDepositsTool: WorkspaceTool = {
    name: WALLET_CLAIM_DEPOSITS_TOOL_NAME,
    origin: "builtin",
    description:
      "List and claim any unclaimed on-chain Bitcoin deposits sent to the wallet's deposit address.",
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: () => "claim deposits",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false
    },
    executeRaw: (): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const svc = yield* resolveServiceEffect
        const summaryExit = yield* Effect.result(svc.claimDeposits())
        if (summaryExit._tag === "Failure") {
          return {
            ok: false,
            content: `wallet_claim_deposits failed: ${summaryExit.failure.message}`,
            preview: "claim error"
          }
        }
        const summary = summaryExit.success
        return {
          ok: true,
          content: JSON.stringify(summary, null, 2),
          preview: `Claimed ${summary.claimed.length} deposit(s) (+${summary.claimedSats} sats)`,
          mutated: summary.claimed.length > 0
        }
      })
  }

  return [
    walletBalanceTool,
    walletReceiveTool,
    walletSendTool,
    walletHistoryTool,
    walletClaimDepositsTool
  ]
}
