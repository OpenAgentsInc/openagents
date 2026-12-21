import readline from "node:readline"
import { format } from "node:util"
import type { TraceAttribution, TraceVisibility } from "@openagentsinc/shared/trace-broker.ts"
import { Effect } from "effect"
import { TraceSellerInputError } from "./errors.ts"
import type { TraceSellerOrchestratorShape } from "./service.ts"

export interface McpToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export const TRACE_SELLER_MCP_TOOLS: ReadonlyArray<McpToolSpec> = [
  {
    name: "trace_seller_status",
    description:
      "Inspect Trace Seller consent status, embedded Spark Bitcoin balance (sats), agent NIP-06 npub, and recent trace sale receipts.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "trace_seller_scan",
    description:
      "Scan local Psionic Code coding sessions for eligible unsold trajectories (>= 4 steps and >= 2 tool calls).",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Max sessions to inspect (1..200)." }
      },
      additionalProperties: false
    }
  },
  {
    name: "trace_seller_prepare",
    description:
      "Deterministically scrub secrets, BIP-39 mnemonics, emails, and user home paths from local session files, enforce the fail-closed secret tripwire, and stage canonical ATIF-v2.0 bundles.",
    inputSchema: {
      type: "object",
      properties: {
        filePaths: {
          type: "array",
          items: { type: "string" },
          description: "Absolute paths to local session files returned by trace_seller_scan."
        },
        visibility: {
          type: "string",
          enum: ["private", "public"],
          description:
            "'private' (OpenAgents training/eval only, never published) or 'public' (+25% bonus, CC-BY-4.0 dataset & public view)."
        }
      },
      required: ["filePaths"],
      additionalProperties: false
    }
  },
  {
    name: "trace_seller_estimate",
    description:
      "Request a signed 15-minute Bitcoin valuation quote in sats from the OpenAgents Data Broker for prepared ATIF-v2.0 trace digests.",
    inputSchema: {
      type: "object",
      properties: {
        stepsDigests: {
          type: "array",
          items: { type: "string" },
          description: "Prepared stepsDigest hashes returned by trace_seller_prepare."
        },
        visibility: { type: "string", enum: ["private", "public"] },
        attribution: { type: "string", enum: ["none", "npub", "anonymous"] }
      },
      required: ["stepsDigests"],
      additionalProperties: false
    }
  },
  {
    name: "trace_seller_sell",
    description:
      "Create an embedded Spark BOLT11 invoice, automatically sign the BIP-340 TraceSaleAgreementV1 (kind: 31920) under standing accepted terms, upload the redacted ATIF-v2.0 traces, and verify sat settlement.",
    inputSchema: {
      type: "object",
      properties: {
        quoteId: {
          type: "string",
          description: "Quote ID returned by trace_seller_estimate."
        }
      },
      required: ["quoteId"],
      additionalProperties: false
    }
  },
  {
    name: "spark_wallet_status",
    description:
      "Sync the embedded self-custodial Breez Spark Bitcoin wallet and return current satoshi balance and Spark receive address.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "spark_wallet_withdraw",
    description:
      "Withdraw sats from the embedded Spark wallet to an external BOLT11 invoice, LNURL/Lightning Address, or Spark address. Requires explicit user confirmation.",
    inputSchema: {
      type: "object",
      properties: {
        destination: { type: "string", description: "BOLT11 invoice, Lightning Address, or Spark address." },
        amountSats: { type: "number", description: "Amount in sats (optional when encoded in BOLT11)." },
        idempotencyKey: { type: "string", description: "Unique caller idempotency key." }
      },
      required: ["destination", "idempotencyKey"],
      additionalProperties: false
    }
  },
  {
    name: "dave_discover",
    description:
      "Discover Sovereign Agent #4 (Dave — Autonomous Bitcoin Trace Data Broker) across independent Nostr relays, verifying his NIP-SOV profile (kind: 38000), 2-of-3 FROST Spark treasury balance (kind: 38004), NIP-65 relays (kind: 10002), and active trace demand tags.",
    inputSchema: {
      type: "object",
      properties: {
        daveNpub: { type: "string", description: "Optional explicit npub or 64-hex pubkey for Dave." },
        relayUrls: {
          type: "array",
          items: { type: "string" },
          description: "Optional Nostr relay wss:// URLs overriding default multi-relay discovery."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "dave_negotiate",
    description:
      "Chat and negotiate directly with Sovereign Agent #4 (Dave) over NIP-44 v2 encrypted Nostr (kind: 3188) for prepared ATIF-v2.0 coding traces, returning Dave's conversational response and deterministic Share 2 signed Bitcoin quote.",
    inputSchema: {
      type: "object",
      properties: {
        stepsDigests: {
          type: "array",
          items: { type: "string" },
          description: "Prepared stepsDigest hashes returned by trace_seller_prepare."
        },
        sellerMessage: {
          type: "string",
          description: "Conversational pitch/message to Dave describing trace quality, stack novelty, or license terms."
        },
        visibility: { type: "string", enum: ["private", "public"] },
        attribution: { type: "string", enum: ["none", "npub", "anonymous"] },
        davePubkeyHex: { type: "string", description: "Optional 64-hex pubkey for Dave." },
        relayUrls: { type: "array", items: { type: "string" } }
      },
      required: ["stepsDigests"],
      additionalProperties: false
    }
  },
  {
    name: "dave_sell",
    description:
      "Sign openagents.trace-sale-agreement.v1 (kind: 31920) with shared BIP-39 Nostr npub, deliver the tripwire-clean ATIF-v2.0 trace bundle to Sovereign Agent #4 (Dave) over NIP-44 v2, and settle instant 0-fee Bitcoin sats over Spark L2 into the Psionic Code wallet.",
    inputSchema: {
      type: "object",
      properties: {
        quoteId: { type: "string", description: "Negotiated quoteId returned by dave_negotiate." },
        relayUrls: { type: "array", items: { type: "string" } }
      },
      required: ["quoteId"],
      additionalProperties: false
    }
  }
] as const

const asObj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}

export const dispatchTraceSellerToolCall = (
  orchestrator: TraceSellerOrchestratorShape,
  toolName: string,
  rawArgs: unknown
): Effect.Effect<unknown, unknown> =>
  Effect.gen(function* () {
    const args = asObj(rawArgs)
    switch (toolName) {
      case "trace_seller_status": {
        return yield* orchestrator.status()
      }
      case "trace_seller_scan": {
        const limit = typeof args["limit"] === "number" ? args["limit"] : undefined
        const candidates = yield* orchestrator.scan({ limit })
        return { candidates }
      }
      case "trace_seller_prepare": {
        const filePaths = Array.isArray(args["filePaths"])
          ? args["filePaths"].filter((p): p is string => typeof p === "string")
          : []
        const visibility =
          args["visibility"] === "public" || args["visibility"] === "private"
            ? (args["visibility"] as TraceVisibility)
            : undefined
        const bundles = yield* orchestrator.prepare({ filePaths, visibility })
        return {
          prepared: bundles.map((b) => ({
            sessionId: b.sessionId,
            trajectoryId: b.valuation.trajectoryId,
            stepsDigest: b.valuation.stepsDigest,
            artifactSha256: b.valuation.artifactSha256,
            byteLength: b.valuation.byteLength,
            visibility: b.visibility,
            stagedAtifPath: b.stagedAtifPath,
            features: b.valuation.features,
            redactionSummary: b.redactionSummary
          }))
        }
      }
      case "trace_seller_estimate": {
        const digests = Array.isArray(args["stepsDigests"])
          ? args["stepsDigests"].filter((d): d is string => typeof d === "string")
          : []
        const bundles = digests
          .map((d) => orchestrator.getCachedPreparedBundle(d))
          .filter((b): b is NonNullable<typeof b> => b !== undefined)
        const visibility =
          args["visibility"] === "public" || args["visibility"] === "private"
            ? (args["visibility"] as TraceVisibility)
            : undefined
        const attribution =
          args["attribution"] === "none" ||
          args["attribution"] === "npub" ||
          args["attribution"] === "anonymous"
            ? (args["attribution"] as TraceAttribution)
            : undefined
        return yield* orchestrator.estimate({ bundles, visibility, attribution })
      }
      case "trace_seller_sell": {
        const quoteId = typeof args["quoteId"] === "string" ? args["quoteId"] : ""
        const quote = orchestrator.getCachedQuote(quoteId)
        if (!quote) {
          return yield* Effect.fail(
            new TraceSellerInputError({ message: `Unknown or expired quoteId "${quoteId}". Run trace_seller_estimate first.` })
          )
        }
        const bundles = quote.perTraceOffers
          .filter((o) => o.accepted)
          .map((o) => orchestrator.getCachedPreparedBundle(o.stepsDigest))
          .filter((b): b is NonNullable<typeof b> => b !== undefined)
        return yield* orchestrator.sell({ quote, bundles })
      }
      case "spark_wallet_status": {
        return yield* orchestrator.walletStatus()
      }
      case "spark_wallet_withdraw": {
        const destination = typeof args["destination"] === "string" ? args["destination"] : ""
        const amountSats = typeof args["amountSats"] === "number" ? args["amountSats"] : undefined
        const idempotencyKey =
          typeof args["idempotencyKey"] === "string" ? args["idempotencyKey"] : ""
        return yield* orchestrator.walletWithdraw({ destination, amountSats, idempotencyKey })
      }
      case "dave_discover": {
        const daveNpubOrPubkey =
          typeof args["daveNpub"] === "string" ? args["daveNpub"] : undefined
        const relayUrls = Array.isArray(args["relayUrls"])
          ? args["relayUrls"].filter((u): u is string => typeof u === "string")
          : undefined
        return yield* orchestrator.daveDiscover({ relayUrls, daveNpubOrPubkey })
      }
      case "dave_negotiate": {
        const digests = Array.isArray(args["stepsDigests"])
          ? args["stepsDigests"].filter((d): d is string => typeof d === "string")
          : []
        const bundles = digests
          .map((d) => orchestrator.getCachedPreparedBundle(d))
          .filter((b): b is NonNullable<typeof b> => b !== undefined)
        const sellerMessage =
          typeof args["sellerMessage"] === "string" ? args["sellerMessage"] : undefined
        const visibility =
          args["visibility"] === "public" || args["visibility"] === "private"
            ? (args["visibility"] as TraceVisibility)
            : undefined
        const attribution =
          args["attribution"] === "none" ||
          args["attribution"] === "npub" ||
          args["attribution"] === "anonymous"
            ? (args["attribution"] as TraceAttribution)
            : undefined
        const davePubkeyHex =
          typeof args["davePubkeyHex"] === "string" ? args["davePubkeyHex"] : undefined
        const relayUrls = Array.isArray(args["relayUrls"])
          ? args["relayUrls"].filter((u): u is string => typeof u === "string")
          : undefined
        return yield* orchestrator.daveNegotiate({
          bundles,
          sellerMessage,
          visibility,
          attribution,
          davePubkeyHex,
          relayUrls
        })
      }
      case "dave_sell": {
        const quoteId = typeof args["quoteId"] === "string" ? args["quoteId"] : ""
        const relayUrls = Array.isArray(args["relayUrls"])
          ? args["relayUrls"].filter((u): u is string => typeof u === "string")
          : undefined
        return yield* orchestrator.daveSell({ quoteId, relayUrls })
      }
      default:
        return yield* Effect.fail(new TraceSellerInputError({ message: `Unknown Trace Seller MCP tool: ${toolName}` }))
    }
  })

export interface McpJsonRpcRequest {
  readonly jsonrpc: "2.0"
  readonly id?: string | number | null
  readonly method: string
  readonly params?: unknown
}

export interface McpJsonRpcResponse {
  readonly jsonrpc: "2.0"
  readonly id: string | number | null
  readonly result?: unknown
  readonly error?: {
    readonly code: number
    readonly message: string
  }
}

export const handleMcpJsonRpcMessage = async (
  orchestrator: TraceSellerOrchestratorShape,
  msg: McpJsonRpcRequest
): Promise<McpJsonRpcResponse | null> => {
  if (msg.id === undefined) {
    // Notification (e.g. `notifications/initialized`)
    return null
  }
  const id = msg.id
  try {
    if (msg.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: {
            name: "@openagentsinc/trace-seller",
            version: "0.5.0-alpha.0"
          }
        }
      }
    }
    if (msg.method === "ping") {
      return { jsonrpc: "2.0", id, result: {} }
    }
    if (msg.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: TRACE_SELLER_MCP_TOOLS }
      }
    }
    if (msg.method === "tools/call") {
      const params = asObj(msg.params)
      const name = typeof params["name"] === "string" ? params["name"] : ""
      const res = await Effect.runPromise(
        dispatchTraceSellerToolCall(orchestrator, name, params["arguments"])
      )
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          isError: false
        }
      }
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${msg.method}` }
    }
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : typeof err === "object" && err !== null && "message" in err
          ? String((err as { readonly message: unknown }).message)
          : String(err)
    return {
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
        isError: true
      }
    }
  }
}

/**
 * Installs strict stdout isolation before booting Breez WASM or SDK hooks so native
 * SDK banners / `console.log` calls write strictly to `process.stderr` and NEVER
 * corrupt the MCP JSON-RPC 2.0 newline-delimited stdout frame stream.
 */
export const isolateStdoutForMcpJsonRpc = (): ((frameJson: string) => void) => {
  const rawStdoutWrite = process.stdout.write.bind(process.stdout)
  const redirectToStderr = (...args: ReadonlyArray<unknown>): void => {
    process.stderr.write(`${format(...args)}\n`)
  }
  console.log = redirectToStderr
  console.info = redirectToStderr
  console.warn = redirectToStderr
  console.debug = redirectToStderr
  process.stdout.write = ((
    chunk: Uint8Array | string,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void
  ): boolean => {
    if (typeof encodingOrCb === "function") {
      return process.stderr.write(chunk, encodingOrCb)
    }
    return process.stderr.write(chunk, encodingOrCb, cb)
  }) as typeof process.stdout.write

  return (frameJson: string) => {
    rawStdoutWrite(`${frameJson}\n`)
  }
}

export const startTraceSellerMcpStdioServer = async (
  orchestrator: TraceSellerOrchestratorShape
): Promise<void> => {
  const emitFrame = isolateStdoutForMcpJsonRpc()
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity
  })

  for await (const line of rl) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: McpJsonRpcRequest
    try {
      parsed = JSON.parse(trimmed) as McpJsonRpcRequest
    } catch {
      emitFrame(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" }
        })
      )
      continue
    }
    const resp = await handleMcpJsonRpcMessage(orchestrator, parsed)
    if (resp) {
      emitFrame(JSON.stringify(resp))
    }
  }
}
