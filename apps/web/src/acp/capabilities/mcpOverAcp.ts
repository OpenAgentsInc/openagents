/**
 * ACP Client Capability: MCP-over-ACP (`mcp/message`, MCP 2026-07-28 Stateless Binding).
 *
 * Implements the official `mcp-over-acp` RFD:
 *   - Inspects negotiated agent capabilities (`mcpCapabilities.acp` in v1 / `capabilities.session.mcp.acp` in v2)
 *   - Generates `"type": "acp"` MCP server declarations (`{ type: "acp", name, serverId }`) for `session/new` / `session/load`
 *   - Registers incoming `mcp/message` JSON-RPC handler enforcing:
 *       - `MAX_CONNECTIONS` bounded concurrent active requests/streams
 *       - `MAX_MESSAGE_BYTES` bounded envelope & response payload size (rejects oversized with `-32602`)
 *       - Duplicate active `(serverId, requestId)` rejection (`-32602`)
 *       - `toolCallId` without `sessionId` rejection (`-32602`)
 *       - Unknown/unregistered `serverId` rejection (`-33001`)
 *       - Error-domain separation (inner MCP errors carried in `{ error: ... }` outer success carrier)
 *       - Per-request explicit caller auth context (`accountId`, `scopes`, `sessionId`, `toolCallId`) — stateless!
 *       - Clean `$/cancel_request` interruption & `Scope` teardown with joined cleanup
 *   - Provides `makeProgressiveGatewayMcpBridge(...)` routing incoming `mcp/message` calls
 *     directly into OpenAgents' in-process `/mcp/gateway` web handler OR `ProgressiveGateway`
 *     Effect service with ZERO secondary HTTP port!
 */
import { randomBytes } from "node:crypto"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Cause from "effect/Cause"
import type * as Scope from "effect/Scope"

import { CLIENT_METHODS } from "../_generated/meta.gen.ts"
import type { AcpClient } from "../client.ts"
import type { AcpInitializeResult, AcpMcpServerAcp, AcpMeta } from "../compat.ts"
import {
  AcpCancelledError,
  AcpProtocolError,
  MCP_UNSUPPORTED_PROTOCOL_VERSION,
  type AcpError,
  type AcpRequestId
} from "../errors.ts"
import type { McpAccountContext } from "../../mcp/OAuthServer.ts"
import type { ProgressiveGateway } from "../../mcp/ProgressiveGateway.ts"

// ---- Constants ----

const DEFAULT_PROGRESSIVE_MCP_SCOPES = ["mcp:read", "mcp:write", "mcp:desktop"] as const

const PROGRESSIVE_MCP_SERVER_META = {
  name: "openagents-mcp-gateway",
  version: "2.0.0",
  instructions:
    "Progressive MCP Gateway: use search() to discover exact tool paths under openagents.* (projects, threads, prs, library, routines, memory, conversations, desktop, connectors) and mounted project connectors; describe() for full schemas; call() for direct single/batch execution; execute() for multi-step Code-Mode filtering/chaining; skills() for workflow guides."
} as const

export type ProgressiveGatewayServiceLike = ProgressiveGateway["Service"]

export const MCP_OVER_ACP_PROTOCOL_VERSION = "2026-07-28" as const
export const DEFAULT_MCP_OVER_ACP_SERVER_NAME = "openagents-gateway" as const
export const DEFAULT_MCP_OVER_ACP_MAX_CONNECTIONS = 32
export const DEFAULT_MCP_OVER_ACP_MAX_MESSAGE_BYTES = 1024 * 1024 // 1 MiB

// ---- Types ----

export interface McpOverAcpCallerContext {
  readonly accountId: string
  readonly scopes: ReadonlyArray<string>
  readonly sessionId?: string | undefined
  readonly toolCallId?: string | undefined
  readonly projectId?: string | undefined
  readonly origin?: string | undefined
  readonly serverId: string
  readonly requestId: string
  readonly outerRequestId: AcpRequestId
  readonly mcpClientInfo?: Readonly<Record<string, unknown>> | undefined
  readonly mcpClientCapabilities?: Readonly<Record<string, unknown>> | undefined
  readonly progressToken?: string | number | undefined
}

export interface McpOverAcpInnerError {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

export type McpOverAcpOutcome =
  | { readonly kind: "result"; readonly result: unknown }
  | { readonly kind: "error"; readonly error: McpOverAcpInnerError }

export interface McpOverAcpRequestEnvelope {
  readonly serverId: string
  readonly requestId: string
  readonly method: string
  readonly params?: Readonly<Record<string, unknown>> | undefined
  readonly sessionId?: string | undefined
  readonly toolCallId?: string | undefined
  readonly _meta?: AcpMeta | undefined
}

export interface McpOverAcpServerHandlerContext {
  readonly caller: McpOverAcpCallerContext
  readonly sendNotification: (
    method: string,
    params?: Readonly<Record<string, unknown>>
  ) => Effect.Effect<void>
}

export type McpOverAcpServerHandler = (
  request: McpOverAcpRequestEnvelope,
  ctx: McpOverAcpServerHandlerContext
) => Effect.Effect<McpOverAcpOutcome, AcpError>

export interface McpOverAcpServerRegistration {
  readonly serverId: string
  readonly name: string
  readonly handler: McpOverAcpServerHandler
  readonly _meta?: AcpMeta | undefined
}

export interface AcpMcpOverAcpOptions {
  readonly maxConnections?: number | undefined
  readonly maxMessageBytes?: number | undefined
  readonly servers?: ReadonlyArray<McpOverAcpServerRegistration> | undefined
  readonly resolveCallerContext: (
    request: McpOverAcpRequestEnvelope,
    outerRequestId: AcpRequestId
  ) => Effect.Effect<
    Omit<
      McpOverAcpCallerContext,
      | "serverId"
      | "requestId"
      | "outerRequestId"
      | "sessionId"
      | "toolCallId"
      | "mcpClientInfo"
      | "mcpClientCapabilities"
      | "progressToken"
    >,
    AcpError
  >
  /**
   * Optional session binding verifier per RFD: when provided, rejects requests
   * carrying an unknown or undeclared `sessionId` with `-32602` before running the tool.
   */
  readonly validateSession?: ((sessionId: string, serverId: string) => boolean) | undefined
  /**
   * When true, rejects `mcp/message` requests that omit `sessionId` with `-32602`.
   */
  readonly requireSessionId?: boolean | undefined
}

export interface AcpMcpOverAcpAttachment {
  readonly registerServer: (reg: {
    readonly name?: string | undefined
    readonly serverId?: string | undefined
    readonly handler: McpOverAcpServerHandler
    readonly _meta?: AcpMeta | undefined
  }) => AcpMcpServerAcp
  readonly unregisterServer: (serverId: string) => void
  readonly getServerDeclarations: () => ReadonlyArray<AcpMcpServerAcp>
  readonly getActiveRequestCount: () => number
  readonly dispose: Effect.Effect<void>
}

// ---- Helpers ----

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const safeByteLength = (value: unknown): number => {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8")
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/**
 * Checks whether an ACP agent advertised MCP-over-ACP (`mcp/message`) transport support
 * across both ACP v1 (`agentCapabilities.mcpCapabilities.acp: true`) and ACP v2
 * (`capabilities.session.mcp.acp: {}`).
 */
export const agentSupportsMcpOverAcp = (
  source: AcpInitializeResult | Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (!source) return false
  if ("agentCapabilities" in source && asRecord(source["agentCapabilities"])) {
    const normCaps = asRecord(source["agentCapabilities"])!
    const normMcp = asRecord(normCaps["mcp"])
    if (normMcp && normMcp["acp"] === true) return true
    const v1Mcp = asRecord(normCaps["mcpCapabilities"])
    if (v1Mcp && v1Mcp["acp"] === true) return true
  }
  const v2Caps = asRecord((source as Record<string, unknown>)["capabilities"])
  const v2Session = asRecord(v2Caps?.["session"])
  const v2Mcp = asRecord(v2Session?.["mcp"])
  if (v2Mcp && v2Mcp["acp"] !== undefined && v2Mcp["acp"] !== null && v2Mcp["acp"] !== false) {
    return true
  }
  return false
}

/**
 * Generates an official ACP `"type": "acp"` MCP server declaration suitable for
 * `session/new`, `session/load`, `session/resume`, or `session/fork`.
 */
export const createAcpMcpServerDeclaration = (options?: {
  readonly name?: string | undefined
  readonly serverId?: string | undefined
  readonly _meta?: AcpMeta | undefined
}): AcpMcpServerAcp => {
  const name = (options?.name ?? DEFAULT_MCP_OVER_ACP_SERVER_NAME).trim() || DEFAULT_MCP_OVER_ACP_SERVER_NAME
  const serverId =
    options?.serverId?.trim() || `${name}:${randomBytes(6).toString("hex")}`
  return {
    type: "acp",
    name,
    serverId,
    ...(options?._meta !== undefined ? { _meta: options._meta } : {})
  }
}

// ---- Incoming `mcp/message` Dispatcher Attachment ----

interface ActiveMcpOperation {
  readonly key: string
  readonly serverId: string
  readonly requestId: string
  finished: boolean
}

/**
 * Attaches an MCP-over-ACP (`mcp/message`) server dispatcher to an `AcpClient`.
 * Automatically releases all server registrations and cleans up in-flight requests
 * when the enclosing `Scope` closes.
 */
export const attachAcpMcpOverAcp = (
  client: AcpClient,
  options: AcpMcpOverAcpOptions
): Effect.Effect<AcpMcpOverAcpAttachment, never, Scope.Scope> =>
  Effect.gen(function* () {
    const maxConnections = Math.max(1, options.maxConnections ?? DEFAULT_MCP_OVER_ACP_MAX_CONNECTIONS)
    const maxMessageBytes = Math.max(
      128,
      options.maxMessageBytes ?? DEFAULT_MCP_OVER_ACP_MAX_MESSAGE_BYTES
    )

    const servers = new Map<string, McpOverAcpServerRegistration>()
    const retiredServerIds = new Set<string>()
    const activeOps = new Map<string, ActiveMcpOperation>()

    const registerServer = (reg: {
      readonly name?: string | undefined
      readonly serverId?: string | undefined
      readonly handler: McpOverAcpServerHandler
      readonly _meta?: AcpMeta | undefined
    }): AcpMcpServerAcp => {
      const decl = createAcpMcpServerDeclaration({
        name: reg.name,
        serverId: reg.serverId,
        _meta: reg._meta
      })
      if (retiredServerIds.has(decl.serverId)) {
        throw new Error(
          `MCP-over-ACP serverId '${decl.serverId}' was already used and cannot be rebound on this connection`
        )
      }
      servers.set(decl.serverId, {
        serverId: decl.serverId,
        name: decl.name,
        handler: reg.handler,
        ...(reg._meta !== undefined ? { _meta: reg._meta } : {})
      })
      return decl
    }

    for (const initial of options.servers ?? []) {
      registerServer(initial)
    }

    const unregisterServer = (serverId: string): void => {
      if (servers.delete(serverId)) {
        retiredServerIds.add(serverId)
      }
    }

    const handleMcpMessage = (
      rawParams: unknown,
      rpcCtx: { readonly requestId: AcpRequestId; readonly method: string }
    ): Effect.Effect<unknown, AcpError> =>
      Effect.gen(function* () {
        // 1. Enforce incoming envelope byte cap
        const incomingBytes = safeByteLength(rawParams)
        if (incomingBytes > maxMessageBytes) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              `mcp/message request payload (${incomingBytes} bytes) exceeds MAX_MESSAGE_BYTES (${maxMessageBytes})`
            )
          )
        }

        const rec = asRecord(rawParams)
        if (!rec) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("mcp/message params must be a JSON object")
          )
        }

        const serverId = typeof rec["serverId"] === "string" ? rec["serverId"].trim() : ""
        const requestId = typeof rec["requestId"] === "string" ? rec["requestId"].trim() : ""
        const method = typeof rec["method"] === "string" ? rec["method"].trim() : ""
        if (serverId.length === 0 || requestId.length === 0 || method.length === 0) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              "mcp/message requires non-empty string 'serverId', 'requestId', and 'method'"
            )
          )
        }

        // Validate inner params: object, null, or omitted (positional arrays are invalid per RFD)
        let innerParams: Readonly<Record<string, unknown>> | undefined
        if (rec["params"] !== undefined && rec["params"] !== null) {
          const parsedInner = asRecord(rec["params"])
          if (!parsedInner) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams(
                "mcp/message inner 'params' must be an object, null, or omitted"
              )
            )
          }
          innerParams = parsedInner
        }

        // Validate optional attribution fields
        let sessionId: string | undefined
        if (rec["sessionId"] !== undefined && rec["sessionId"] !== null) {
          if (typeof rec["sessionId"] !== "string" || rec["sessionId"].trim().length === 0) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams("mcp/message 'sessionId' must be a non-empty string")
            )
          }
          sessionId = rec["sessionId"]
        }

        let toolCallId: string | undefined
        if (rec["toolCallId"] !== undefined && rec["toolCallId"] !== null) {
          if (typeof rec["toolCallId"] !== "string" || rec["toolCallId"].trim().length === 0) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams("mcp/message 'toolCallId' must be a non-empty string")
            )
          }
          if (sessionId === undefined) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams(
                "mcp/message MUST NOT specify 'toolCallId' without 'sessionId'"
              )
            )
          }
          toolCallId = rec["toolCallId"]
        }

        if (options.requireSessionId && sessionId === undefined) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("mcp/message requires 'sessionId' attribution")
          )
        }

        if (sessionId !== undefined && options.validateSession && !options.validateSession(sessionId, serverId)) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              `Session '${sessionId}' is not authorized to access server '${serverId}'`
            )
          )
        }

        // 2. Lookup server registration
        const server = servers.get(serverId)
        if (!server) {
          return yield* Effect.fail(
            AcpProtocolError.serverUnavailable(
              `MCP-over-ACP server '${serverId}' is not registered or was released`
            )
          )
        }

        // 3. Reject duplicate active (serverId, requestId)
        const opKey = `${serverId}\u0000${requestId}`
        if (activeOps.has(opKey)) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              `Duplicate active MCP requestId '${requestId}' on server '${serverId}'`
            )
          )
        }

        // 4. Enforce MAX_CONNECTIONS concurrency cap
        if (activeOps.size >= maxConnections) {
          return yield* Effect.fail(
            AcpProtocolError.resourceLimitExceeded(
              `MCP-over-ACP concurrency limit exceeded (MAX_CONNECTIONS=${maxConnections})`
            )
          )
        }

        // 5. Inspect inner MCP metadata & protocol version (MCP 2026-07-28 only)
        const innerMeta = asRecord(innerParams?.["_meta"])
        const requestedProto = innerMeta?.["io.modelcontextprotocol/protocolVersion"]
        if (
          requestedProto !== undefined &&
          requestedProto !== null &&
          requestedProto !== MCP_OVER_ACP_PROTOCOL_VERSION
        ) {
          // Per RFD: unsupported MCP protocol version is returned inside the outer success carrier
          return {
            error: {
              code: MCP_UNSUPPORTED_PROTOCOL_VERSION,
              message: `Unsupported MCP protocol version '${String(requestedProto)}'; only '${MCP_OVER_ACP_PROTOCOL_VERSION}' is supported over ACP`,
              data: {
                requested: requestedProto,
                supported: [MCP_OVER_ACP_PROTOCOL_VERSION]
              }
            }
          }
        }

        const outerMeta = asRecord(rec["_meta"])
        const envelope: McpOverAcpRequestEnvelope = {
          serverId,
          requestId,
          method,
          ...(innerParams !== undefined ? { params: innerParams } : {}),
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(toolCallId !== undefined ? { toolCallId } : {}),
          ...(outerMeta !== null ? { _meta: outerMeta } : {})
        }

        const op: ActiveMcpOperation = {
          key: opKey,
          serverId,
          requestId,
          finished: false
        }
        activeOps.set(opKey, op)

        // Retain admission slot until handler & cleanup fully complete (per RFD cancellation rule)
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const baseCaller = yield* restore(
              options.resolveCallerContext(envelope, rpcCtx.requestId)
            )
            const mcpClientInfo = asRecord(innerMeta?.["io.modelcontextprotocol/clientInfo"]) ?? undefined
            const mcpClientCapabilities =
              asRecord(innerMeta?.["io.modelcontextprotocol/clientCapabilities"]) ?? undefined
            const rawProgressToken = innerMeta?.["progressToken"]
            const progressToken =
              typeof rawProgressToken === "string" || typeof rawProgressToken === "number"
                ? rawProgressToken
                : undefined

            const caller: McpOverAcpCallerContext = {
              ...baseCaller,
              serverId,
              requestId,
              outerRequestId: rpcCtx.requestId,
              ...(sessionId !== undefined ? { sessionId } : {}),
              ...(toolCallId !== undefined ? { toolCallId } : {}),
              ...(mcpClientInfo !== undefined ? { mcpClientInfo } : {}),
              ...(mcpClientCapabilities !== undefined ? { mcpClientCapabilities } : {}),
              ...(progressToken !== undefined ? { progressToken } : {})
            }

            const sendNotification = (
              notifMethod: string,
              notifParams?: Readonly<Record<string, unknown>>
            ): Effect.Effect<void> =>
              Effect.suspend(() => {
                if (op.finished || !servers.has(serverId)) return Effect.void
                const payload = {
                  serverId,
                  requestId,
                  method: notifMethod,
                  ...(notifParams !== undefined ? { params: notifParams } : {})
                }
                if (safeByteLength(payload) > maxMessageBytes) {
                  return Effect.void
                }
                return client.notify(CLIENT_METHODS.mcp_message, payload).pipe(Effect.ignore)
              })

            const exit = yield* Effect.exit(
              restore(server.handler(envelope, { caller, sendNotification }))
            )
            op.finished = true

            if (Exit.isFailure(exit)) {
              if (Cause.hasInterruptsOnly(exit.cause)) {
                return yield* Effect.fail(
                  new AcpCancelledError({
                    errorMessage: `MCP-over-ACP request '${requestId}' cancelled`,
                    method: rpcCtx.method,
                    requestId: rpcCtx.requestId
                  })
                )
              }
              return yield* Effect.failCause(exit.cause)
            }

            const outcome = exit.value
            const carrier =
              outcome.kind === "result"
                ? { result: outcome.result }
                : {
                    error: {
                      code: outcome.error.code,
                      message: outcome.error.message,
                      ...(outcome.error.data !== undefined ? { data: outcome.error.data } : {})
                    }
                  }

            const outgoingBytes = safeByteLength(carrier)
            if (outgoingBytes > maxMessageBytes) {
              return yield* Effect.fail(
                AcpProtocolError.invalidParams(
                  `mcp/message response payload (${outgoingBytes} bytes) exceeds MAX_MESSAGE_BYTES (${maxMessageBytes})`
                )
              )
            }

            return carrier
          })
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              op.finished = true
              activeOps.delete(opKey)
            })
          )
        )
      })

    const unregisterHandler = yield* client.registerRequestHandler(
      CLIENT_METHODS.mcp_message,
      handleMcpMessage
    )

    const dispose: Effect.Effect<void> = Effect.sync(() => {
      unregisterHandler()
      for (const id of servers.keys()) {
        retiredServerIds.add(id)
      }
      servers.clear()
      for (const op of activeOps.values()) {
        op.finished = true
      }
      activeOps.clear()
    })

    yield* Effect.addFinalizer(() => dispose)

    return {
      registerServer,
      unregisterServer,
      getServerDeclarations: () =>
        Array.from(servers.values()).map((s) => ({
          type: "acp" as const,
          name: s.name,
          serverId: s.serverId,
          ...(s._meta !== undefined ? { _meta: s._meta } : {})
        })),
      getActiveRequestCount: () => activeOps.size,
      dispose
    }
  })

// ---- In-Process OpenAgents Progressive Gateway Bridge (ZERO Secondary HTTP Port!) ----

export type ProgressiveGatewayMcpBridgeOptions =
  | {
      readonly mode: "web_handler"
      /**
       * In-process Fetch `Request -> Promise<Response>` handler for `/mcp/gateway`
       * (e.g., from `HttpRouter.toWebHandler(makeMcpHttpRoutes())`). Invoked directly
       * in memory with ZERO listening sockets or secondary HTTP ports!
       */
      readonly handler: (request: Request) => Promise<Response>
      readonly endpointUrl?: string | undefined
      readonly resolveHeaders?:
        | ((caller: McpOverAcpCallerContext) => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>)
        | undefined
    }
  | {
      readonly mode: "service"
      /**
       * Direct Effect `ProgressiveGateway` service instance for zero-overhead
       * in-process execution of the 5 Progressive MCP Gateway meta-tools.
       */
      readonly gateway: ProgressiveGatewayServiceLike
      readonly defaultOrigin?: string | undefined
    }

const PROGRESSIVE_GATEWAY_TOOL_DEFINITIONS = [
  {
    name: "skills",
    description:
      "Discover and read workflow skills (SEP-2640). Pass {} to list all skills, { namespace } for one namespace, or { namespace, name, file? } to read a skill guide.",
    inputSchema: {
      type: "object",
      properties: {
        namespace: { type: "string" },
        name: { type: "string" },
        file: { type: "string" },
        project_id: { type: "string" }
      }
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: "search",
    description:
      "Search OpenAgents Control Plane, Projects v2, and mounted project MCP tools by keywords or namespace.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        namespace: { type: "string" },
        project_id: { type: "string" },
        limit: { type: "number" },
        offset: { type: "number" }
      }
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: "describe",
    description:
      "Load the full description, TypeScript signature, and JSON input/output schemas for 1-20 exact tool paths returned by search.",
    inputSchema: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" } },
        project_id: { type: "string" }
      },
      required: ["paths"]
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: "call",
    description:
      "Invoke one tool ({ path, input }) or a concurrent batch of independent tools by exact path from search.",
    inputSchema: {
      type: "object",
      properties: {
        calls: {
          oneOf: [
            { type: "object", properties: { path: { type: "string" }, input: { type: "object" } }, required: ["path"] },
            { type: "array", items: { type: "object", properties: { path: { type: "string" }, input: { type: "object" } }, required: ["path"] } }
          ]
        },
        project_id: { type: "string" }
      },
      required: ["calls"]
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  },
  {
    name: "execute",
    description:
      "Code-Mode: run a bounded async JavaScript snippet over tools.<namespace>.<tool>(input) to chain multiple calls or filter large responses.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string" },
        project_id: { type: "string" },
        max_tool_calls: { type: "number" },
        timeout_ms: { type: "number" }
      },
      required: ["code"]
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }
] as const

const toMcpAccountContext = (
  caller: McpOverAcpCallerContext,
  defaultOrigin: string
): McpAccountContext => ({
  accountId: caller.accountId,
  kind: "person",
  label: caller.accountId,
  sessionId: caller.sessionId ?? `acp_${caller.requestId}`,
  scopes: caller.scopes.length > 0 ? caller.scopes : DEFAULT_PROGRESSIVE_MCP_SCOPES,
  origin: caller.origin ?? defaultOrigin
})

const makeToolSuccess = (value: unknown) => ({
  resultType: "complete",
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
  isError: false
})

const makeToolError = (message: string) => ({
  resultType: "complete",
  content: [{ type: "text", text: message }],
  isError: true
})

/**
 * Creates an `McpOverAcpServerHandler` that dispatches incoming `mcp/message` calls
 * directly into OpenAgents' `/mcp/gateway` in-process (either via an Effect `HttpRouter`
 * Web Handler OR directly via `ProgressiveGatewayApi`) without opening any secondary HTTP port.
 */
export const makeProgressiveGatewayMcpBridge = (
  options: ProgressiveGatewayMcpBridgeOptions
): McpOverAcpServerHandler => {
  if (options.mode === "web_handler") {
    const endpointUrl = options.endpointUrl ?? "https://openagents.com/mcp/gateway"
    return (request, ctx) =>
      Effect.gen(function* () {
        const extraHeaders = options.resolveHeaders
          ? yield* Effect.tryPromise({
              try: () => Promise.resolve(options.resolveHeaders!(ctx.caller)),
              catch: (cause) =>
                AcpProtocolError.backendFailed(
                  `Failed to resolve MCP gateway headers: ${cause instanceof Error ? cause.message : String(cause)}`
                )
            })
          : {}

        const headers = new Headers({
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": MCP_OVER_ACP_PROTOCOL_VERSION,
          "mcp-method": request.method
        })
        if (request.params) {
          if (typeof request.params["name"] === "string") {
            headers.set("mcp-name", encodeURIComponent(request.params["name"]))
          } else if (typeof request.params["uri"] === "string") {
            headers.set("mcp-name", encodeURIComponent(request.params["uri"]))
          }
        }
        for (const [k, v] of Object.entries(extraHeaders)) {
          headers.set(k, v)
        }

        const existingMeta = asRecord(request.params?.["_meta"]) ?? {}
        const innerParams: Record<string, unknown> = {
          ...(request.params ?? {}),
          _meta: {
            "io.modelcontextprotocol/clientCapabilities": {},
            ...existingMeta,
            "io.modelcontextprotocol/protocolVersion": MCP_OVER_ACP_PROTOCOL_VERSION
          }
        }

        const innerRpc = {
          jsonrpc: "2.0",
          id: request.requestId,
          method: request.method,
          params: innerParams
        }

        const webReq = new Request(endpointUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(innerRpc)
        })

        const webRes = yield* Effect.tryPromise({
          try: () => options.handler(webReq),
          catch: (cause) =>
            AcpProtocolError.backendFailed(
              `In-process /mcp/gateway dispatch failed: ${cause instanceof Error ? cause.message : String(cause)}`
            )
        })

        const rawText = yield* Effect.tryPromise({
          try: () => webRes.text(),
          catch: (cause) =>
            AcpProtocolError.backendFailed(
              `Failed to read /mcp/gateway response body: ${cause instanceof Error ? cause.message : String(cause)}`
            )
        })

        if (webRes.status === 401 || webRes.status === 403) {
          return {
            kind: "error" as const,
            error: {
              code: -32001,
              message: `MCP gateway rejected caller (${webRes.status}): ${rawText.slice(0, 240)}`
            }
          }
        }

        let parsed: Record<string, unknown> | null = null
        const contentType = (webRes.headers.get("content-type") ?? "").toLowerCase()
        if (contentType.includes("text/event-stream")) {
          // Extract last JSON-RPC data frame from SSE response
          for (const line of rawText.split("\n")) {
            const trimmed = line.trim()
            if (!trimmed.startsWith("data:")) continue
            const jsonStr = trimmed.slice(5).trim()
            if (!jsonStr.startsWith("{")) continue
            try {
              const obj = asRecord(JSON.parse(jsonStr))
              if (obj && ("result" in obj || "error" in obj)) {
                parsed = obj
              }
            } catch {
              // ignore non-json SSE comments/events
            }
          }
        } else {
          try {
            parsed = asRecord(JSON.parse(rawText))
          } catch {
            parsed = null
          }
        }

        if (!parsed) {
          return yield* Effect.fail(
            AcpProtocolError.backendFailed(
              `In-process /mcp/gateway returned non-JSON-RPC payload (HTTP ${webRes.status})`
            )
          )
        }

        if ("error" in parsed && asRecord(parsed["error"])) {
          const errObj = asRecord(parsed["error"])!
          return {
            kind: "error" as const,
            error: {
              code: typeof errObj["code"] === "number" ? errObj["code"] : -32603,
              message: typeof errObj["message"] === "string" ? errObj["message"] : "MCP error",
              ...("data" in errObj ? { data: errObj["data"] } : {})
            }
          }
        }

        if ("result" in parsed) {
          return {
            kind: "result" as const,
            result: parsed["result"]
          }
        }

        return yield* Effect.fail(
          AcpProtocolError.backendFailed("In-process /mcp/gateway response missing result or error")
        )
      })
  }

  // Direct Effect `ProgressiveGatewayApi` service mode
  const gateway = options.gateway
  const defaultOrigin = options.defaultOrigin ?? "https://openagents.com"

  return (request, ctx) =>
    Effect.gen(function* () {
      const account = toMcpAccountContext(ctx.caller, defaultOrigin)
      const params = request.params ?? {}

      if (request.method === "ping") {
        return { kind: "result" as const, result: {} }
      }

      if (request.method === "server/discover") {
        return {
          kind: "result" as const,
          result: {
            supportedVersions: [MCP_OVER_ACP_PROTOCOL_VERSION],
            serverInfo: {
              name: PROGRESSIVE_MCP_SERVER_META.name,
              version: PROGRESSIVE_MCP_SERVER_META.version
            },
            instructions: PROGRESSIVE_MCP_SERVER_META.instructions,
            capabilities: {
              tools: {},
              resources: {},
              prompts: {}
            }
          }
        }
      }

      if (request.method === "tools/list") {
        return {
          kind: "result" as const,
          result: {
            tools: [...PROGRESSIVE_GATEWAY_TOOL_DEFINITIONS]
          }
        }
      }

      if (request.method === "prompts/list") {
        return { kind: "result" as const, result: { prompts: [] } }
      }

      if (request.method === "resources/list") {
        return {
          kind: "result" as const,
          result: {
            resources: [
              { uri: "openagents://projects", name: "Projects", mimeType: "application/json" },
              { uri: "openagents://conversations", name: "Conversations", mimeType: "application/json" },
              { uri: "openagents://hosts", name: "Desktop Hosts", mimeType: "application/json" }
            ]
          }
        }
      }

      if (request.method === "resources/read") {
        const uri = typeof params["uri"] === "string" ? params["uri"] : ""
        if (uri.length === 0) {
          return {
            kind: "error" as const,
            error: { code: -32602, message: "resources/read requires a non-empty 'uri'" }
          }
        }
        const readRes = yield* gateway.readResource(account, uri, ctx.caller.projectId).pipe(Effect.result)
        if (readRes._tag === "Failure") {
          return {
            kind: "error" as const,
            error: { code: -32002, message: readRes.failure.message }
          }
        }
        return {
          kind: "result" as const,
          result: {
            contents: [readRes.success]
          }
        }
      }

      if (request.method === "tools/call") {
        const toolName = typeof params["name"] === "string" ? params["name"] : ""
        const rawArgs = asRecord(params["arguments"]) ?? {}
        const withProjectId =
          ctx.caller.projectId !== undefined && rawArgs["project_id"] === undefined
            ? { ...rawArgs, project_id: ctx.caller.projectId }
            : rawArgs

        if (toolName === "skills") {
          const out = yield* gateway.skills(account, withProjectId as never).pipe(Effect.result)
          return {
            kind: "result" as const,
            result: out._tag === "Success" ? makeToolSuccess(out.success) : makeToolError(out.failure.message)
          }
        }
        if (toolName === "search") {
          const out = yield* gateway.search(account, withProjectId as never).pipe(Effect.result)
          return {
            kind: "result" as const,
            result: out._tag === "Success" ? makeToolSuccess(out.success) : makeToolError(out.failure.message)
          }
        }
        if (toolName === "describe") {
          const out = yield* gateway.describe(account, withProjectId as never).pipe(Effect.result)
          return {
            kind: "result" as const,
            result: out._tag === "Success" ? makeToolSuccess(out.success) : makeToolError(out.failure.message)
          }
        }
        if (toolName === "call") {
          const out = yield* gateway.call(account, withProjectId as never).pipe(Effect.result)
          return {
            kind: "result" as const,
            result: out._tag === "Success" ? makeToolSuccess(out.success) : makeToolError(out.failure.message)
          }
        }
        if (toolName === "execute") {
          const out = yield* gateway.execute(account, withProjectId as never).pipe(Effect.result)
          return {
            kind: "result" as const,
            result: out._tag === "Success" ? makeToolSuccess(out.success) : makeToolError(out.failure.message)
          }
        }

        return {
          kind: "error" as const,
          error: {
            code: -32602,
            message: `Unknown tool '${toolName}' on OpenAgents Progressive Gateway`,
            data: { name: toolName }
          }
        }
      }

      return {
        kind: "error" as const,
        error: {
          code: -32601,
          message: `Unsupported MCP method '${request.method}'`
        }
      }
    })
}
