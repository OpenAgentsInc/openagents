/**
 * First-party `psionic/oa-trace-seller` Effect v4 `WorkspaceTool` wrappers (`ZC-08`, `#14976`):
 *   - `dave_discover`, `dave_negotiate`, `dave_sell`
 *   - `trace_seller_status`, `trace_seller_scan`, `trace_seller_prepare`, `trace_seller_estimate`, `trace_seller_sell`
 *   - `spark_wallet_status`, `spark_wallet_withdraw`
 *
 * Routes all 10 tools strictly through `ModWorkerSupervisor` + `psionic_host.trace_seller_dispatch`
 * (`0` `node:fs`, `child_process`, network APIs, `process`, or URL literals).
 */
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import * as Effect from "effect/Effect"
import {
  normalizeToolApprovalDecision,
  type StructuredToolApprovalHandler
} from "../../../../src/chat/permissions.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../../../../src/tools/workspaceTools.ts"

export const TRACE_SELLER_PLUGIN_ID = "psionic/oa-trace-seller" as const

export const DAVE_DISCOVER_TOOL_NAME = "dave_discover" as const
export const DAVE_NEGOTIATE_TOOL_NAME = "dave_negotiate" as const
export const DAVE_SELL_TOOL_NAME = "dave_sell" as const
export const TRACE_SELLER_STATUS_TOOL_NAME = "trace_seller_status" as const
export const TRACE_SELLER_SCAN_TOOL_NAME = "trace_seller_scan" as const
export const TRACE_SELLER_PREPARE_TOOL_NAME = "trace_seller_prepare" as const
export const TRACE_SELLER_ESTIMATE_TOOL_NAME = "trace_seller_estimate" as const
export const TRACE_SELLER_SELL_TOOL_NAME = "trace_seller_sell" as const
export const SPARK_WALLET_STATUS_TOOL_NAME = "spark_wallet_status" as const
export const SPARK_WALLET_WITHDRAW_TOOL_NAME = "spark_wallet_withdraw" as const

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}
}

export interface CreateTraceSellerPluginToolsOptions {
  readonly invokeViaModWorker: () => Promise<ModWorkerSupervisor>
  readonly getDepth?: (() => number) | undefined
  readonly getPermissionMode?: (() => string) | undefined
  readonly getActiveApprovalHandler?: (() => StructuredToolApprovalHandler | undefined) | undefined
  readonly onInvoked?: ((toolName: string) => void) | undefined
}

const TRACE_SELLER_TOOL_DEFS = [
  {
    name: DAVE_DISCOVER_TOOL_NAME,
    description:
      "Discover Sovereign Agent #4 (Dave — Autonomous Bitcoin Trace Data Broker) across independent Nostr relays via NIP-SOV kind:38000, 2-of-3 FROST Spark treasury kind:38004, and NIP-65 kind:10002.",
    readOnly: true,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        daveNpub: { type: "string" },
        relayUrls: { type: "array", items: { type: "string" } }
      },
      required: []
    }
  },
  {
    name: DAVE_NEGOTIATE_TOOL_NAME,
    description:
      "Negotiate directly with Sovereign Agent #4 (Dave) over NIP-44 v2 encrypted Nostr (kind:3188) for prepared ATIF-v2.0 trace digests and receive a deterministic Share 2 co-signed Bitcoin quote.",
    readOnly: false,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        stepsDigests: { type: "array", items: { type: "string" } },
        sellerMessage: { type: "string" },
        visibility: { type: "string", enum: ["private", "public"] },
        attribution: { type: "string", enum: ["none", "npub", "anonymous"] },
        davePubkeyHex: { type: "string" },
        relayUrls: { type: "array", items: { type: "string" } }
      },
      required: ["stepsDigests"]
    }
  },
  {
    name: DAVE_SELL_TOOL_NAME,
    description:
      "Sign openagents.trace-sale-agreement.v1 (kind:31920) with shared BIP-39 npub, deliver redacted ATIF-v2.0 traces to Dave over NIP-44 v2, and settle instant 0-fee Bitcoin sats over Spark L2.",
    readOnly: false,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        quoteId: { type: "string" },
        relayUrls: { type: "array", items: { type: "string" } }
      },
      required: ["quoteId"]
    }
  },
  {
    name: TRACE_SELLER_STATUS_TOOL_NAME,
    description:
      "Inspect Trace Seller standing terms consent (2026-12-v1), shared Nostr npub, Spark Bitcoin satoshi balance, and recent payout receipts.",
    readOnly: true,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {},
      required: []
    }
  },
  {
    name: TRACE_SELLER_SCAN_TOOL_NAME,
    description:
      "Scan local coding sessions for eligible unsold ATIF-v2.0 trajectories (>= 4 steps and >= 2 tool calls).",
    readOnly: true,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        limit: { type: "number" }
      },
      required: []
    }
  },
  {
    name: TRACE_SELLER_PREPARE_TOOL_NAME,
    description:
      "Deterministically scrub secrets, BIP-39 mnemonics, emails, and user home paths from session files, enforce fail-closed atifTraceTripwire, and stage canonical ATIF-v2.0 bundles.",
    readOnly: false,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        filePaths: { type: "array", items: { type: "string" } },
        visibility: { type: "string", enum: ["private", "public"] }
      },
      required: ["filePaths"]
    }
  },
  {
    name: TRACE_SELLER_ESTIMATE_TOOL_NAME,
    description:
      "Request a signed 15-minute Bitcoin valuation quote in sats from the Data Broker for prepared ATIF-v2.0 trace digests.",
    readOnly: false,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        stepsDigests: { type: "array", items: { type: "string" } },
        visibility: { type: "string", enum: ["private", "public"] },
        attribution: { type: "string", enum: ["none", "npub", "anonymous"] }
      },
      required: ["stepsDigests"]
    }
  },
  {
    name: TRACE_SELLER_SELL_TOOL_NAME,
    description:
      "Sign BIP-340 TraceSaleAgreementV1 (kind:31920) under accepted terms, upload redacted ATIF-v2.0 traces, and verify satoshi settlement.",
    readOnly: false,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        quoteId: { type: "string" }
      },
      required: ["quoteId"]
    }
  },
  {
    name: SPARK_WALLET_STATUS_TOOL_NAME,
    description:
      "Sync the self-custodial Spark L2 Bitcoin wallet and return current satoshi balance and Spark receive address.",
    readOnly: true,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {},
      required: []
    }
  },
  {
    name: SPARK_WALLET_WITHDRAW_TOOL_NAME,
    description:
      "Withdraw sats from the Spark L2 wallet to a BOLT11 invoice, Lightning Address, or Spark address (requires explicit user confirmation).",
    readOnly: false,
    destructive: true,
    parameters: {
      type: "object" as const,
      properties: {
        destination: { type: "string" },
        amountSats: { type: "number" },
        idempotencyKey: { type: "string" }
      },
      required: ["destination", "idempotencyKey"]
    }
  }
] as const

export function createTraceSellerPluginTools(
  options: CreateTraceSellerPluginToolsOptions
): ReadonlyArray<WorkspaceTool> {
  return TRACE_SELLER_TOOL_DEFS.map((spec) => {
    const isWithdraw = spec.name === SPARK_WALLET_WITHDRAW_TOOL_NAME
    return {
      name: spec.name,
      description: spec.description,
      origin: "builtin",
      parameters: spec.parameters,
      readOnly: spec.readOnly,
      concurrencySafe: spec.readOnly,
      destructive: spec.destructive,
      isEnabled: () => (options.getDepth ? options.getDepth() === 0 : true),
      isReadOnly: () => spec.readOnly,
      isConcurrencySafe: () => spec.readOnly,
      isDestructive: () => spec.destructive,
      summarizeArgs: (raw) => raw.trim().slice(0, 64) || spec.name,
      executeRaw: (rawArgs: string, context: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> =>
        Effect.gen(function* () {
          if (options.getDepth && options.getDepth() > 0) {
            return {
              ok: false,
              preview: "forbidden in subagent",
              content: `Error: ${spec.name} is restricted to the top-level session.`
            }
          }
          let parsed: Record<string, unknown> = {}
          try {
            parsed = asRecord(JSON.parse(rawArgs.trim() || "{}"))
          } catch {
            return {
              ok: false,
              preview: "invalid JSON arguments",
              content: `Error: invalid JSON arguments passed to ${spec.name}.`
            }
          }
          if (isWithdraw && options.getPermissionMode?.() !== "bypassPermissions") {
            const ctxWithHook = context as WorkspaceToolContext & {
              readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
            }
            const approvalHandler =
              ctxWithHook.onApprovalRequest ?? options.getActiveApprovalHandler?.()
            if (!approvalHandler) {
              return {
                ok: false,
                preview: "approval required",
                content: "Refused outbound Spark Bitcoin withdrawal without interactive user confirmation."
              }
            }
            const dest = String(parsed["destination"] ?? "")
            const amt =
              typeof parsed["amountSats"] === "number"
                ? `${parsed["amountSats"]} sats`
                : "invoice-encoded sats"
            const decision = normalizeToolApprovalDecision(
              yield* Effect.promise(() =>
                approvalHandler({
                  toolName: spec.name,
                  summary: `Withdraw ${amt} from Spark wallet to ${dest.slice(0, 40)}`,
                  rawArgs: JSON.stringify(parsed),
                  reason: `Outbound Bitcoin transfer (${amt}) to destination: ${dest}`
                })
              )
            )
            if (decision.kind === "deny") {
              return {
                ok: false,
                preview: "denied by user",
                content:
                  decision.feedback?.trim() || "User declined the outbound Spark wallet withdrawal."
              }
            }
          }

          const sup = yield* Effect.promise(() => options.invokeViaModWorker())
          const res = yield* Effect.result(
            sup.invokeModToolEffect({
              pluginId: TRACE_SELLER_PLUGIN_ID,
              toolName: spec.name,
              args: parsed
            })
          )
          if (res._tag === "Failure") {
            return {
              ok: false,
              preview: `${spec.name} failed`,
              content: `Error: ${res.failure.message}`
            }
          }
          options.onInvoked?.(spec.name)
          return {
            ok: true,
            preview: `${spec.name} ok`,
            content: JSON.stringify(res.success, null, 2)
          }
        })
    }
  })
}
