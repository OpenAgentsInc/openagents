/**
 * Streamable HTTP MCP Endpoint (`POST /mcp` & `GET /mcp`) over `SessionHost` (`#14967`).
 *
 * Implements MCP Streamable HTTP JSON-RPC 2.0 (`2025-03-26` & `2024-11-05` compatible):
 * - Pre-`JSON.parse` UTF-8 & duplicate-key wire guard (`parseGuardedMcpJsonEffect`)
 * - `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`
 * - Live `SessionHost` tools: `session_list`, `session_create`, `session_get`,
 *   `session_prompt`, `session_approvals`, `session_settle_approval`
 * - `GET /mcp` live SSE notification stream (`Accept: text/event-stream`) or `405`
 * - Pure Effect v4 (`0` interior `Effect.run*` escapes)
 */
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Stream from "effect/Stream"
import { parseGuardedMcpJsonEffect } from "../mcp/mcpWireGuard.ts"
import { PSIONIC_DIRECTORY_HEADER } from "../protocol/api.ts"
import { InvalidRequestError, type PsionicProtocolError } from "../protocol/errors.ts"
import type { ApprovalDecision, ApprovalRequestSnapshot } from "../protocol/events.ts"
import { EventFeed } from "./eventFeed.ts"
import type { MobileClientMcpBroker } from "./mobileClientMcp.ts"
import { SessionHost } from "./sessionHost.ts"
import type { SessionHostShape } from "./sessionTypes.ts"

export {
  DEFAULT_SUBAGENT_MCP_PROXY_TTL_MS,
  MCP_UPSTREAM_PROXY_PREFIX,
  UpstreamMcpProxyRegistry,
  extractMcpUpstreamServerKeyFromPath,
  handleLoopbackMcpUpstreamProxyEffect,
  handleLoopbackMcpUpstreamProxyWebRequest,
  isLoopbackAuthorityHost,
  isLoopbackSocketAddress,
  normalizeUpstreamMcpServerKey,
  startStandaloneLoopbackMcpUpstreamProxy,
  type IssueSubagentMcpProxyTokenOptions,
  type IssuedSubagentMcpProxyToken,
  type ProxyTokenVerificationResult,
  type StartedStandaloneMcpUpstreamProxy,
  type UpstreamMcpResolver,
  type UpstreamMcpServerTarget
} from "./mcpUpstreamProxy.ts"

export const MCP_STREAMABLE_HTTP_PROTOCOL_VERSION = "2025-03-26" as const
export const MCP_LEGACY_PROTOCOL_VERSION = "2024-11-05" as const

export type JsonRpcId = string | number | null

export interface LoopbackMcpJsonRpcRequest {
  readonly jsonrpc: "2.0"
  readonly id?: JsonRpcId | undefined
  readonly method: string
  readonly params?: unknown
}

export interface LoopbackMcpJsonRpcResponse {
  readonly jsonrpc: "2.0"
  readonly id: JsonRpcId
  readonly result?: unknown
  readonly error?: {
    readonly code: number
    readonly message: string
    readonly data?: unknown
  }
}

export interface LoopbackMcpToolDescriptor {
  readonly name:
    | "session_list"
    | "session_create"
    | "session_get"
    | "session_prompt"
    | "session_approvals"
    | "session_settle_approval"
    | "mobile.capture_photo"
    | "mobile.open_url"
    | "mobile.share_file"
  readonly description: string
  readonly inputSchema: {
    readonly type: "object"
    readonly properties: Readonly<Record<string, unknown>>
    readonly required?: ReadonlyArray<string> | undefined
    readonly additionalProperties?: boolean | undefined
  }
  readonly annotations: {
    readonly readOnlyHint: boolean
    readonly destructiveHint: boolean
    readonly idempotentHint: boolean
  }
}

export interface LoopbackMcpHttpOptions {
  readonly defaultDirectory: string
  readonly heartbeatIntervalMs: number
  readonly clientMcp?: MobileClientMcpBroker | undefined
  readonly hasPairedMobileDevices?: (() => boolean) | undefined
}

const MCP_SSE_HEADERS = {
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
  "X-Content-Type-Options": "nosniff"
} as const

export const SESSION_HOST_MCP_TOOLS: ReadonlyArray<LoopbackMcpToolDescriptor> = [
  {
    name: "session_list",
    description: "List active and optional persisted sessions on SessionHost.",
    inputSchema: {
      type: "object",
      properties: {
        directory: { type: "string", description: "Optional workspace directory filter." },
        includeCatalog: {
          type: "boolean",
          description: "Include persisted SQLite catalog sessions when available."
        }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
  },
  {
    name: "session_create",
    description: "Create a managed coding session in a workspace directory.",
    inputSchema: {
      type: "object",
      properties: {
        directory: { type: "string", description: "Fallback workspace directory." },
        cwd: { type: "string", description: "Explicit working directory for the session." },
        sessionID: { type: "string", description: "Optional explicit session identifier." },
        title: { type: "string", description: "Optional session display title." },
        model: { type: "string", description: "Optional model identifier." },
        provider: { type: "string", description: "Optional inference provider identifier." },
        baseUrl: { type: "string", description: "Optional inference base URL." },
        permissionMode: {
          type: "string",
          description: "Permission mode (e.g. ask, auto, acceptEdits, bypassPermissions)."
        },
        reasoningEffort: { type: "string", description: "Optional reasoning effort level." },
        systemPrompt: { type: "string", description: "Optional system prompt override." }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  },
  {
    name: "session_get",
    description: "Inspect session status and recent monotonically sequenced log entries.",
    inputSchema: {
      type: "object",
      properties: {
        sessionID: { type: "string", description: "Target session ID." },
        afterSeq: {
          type: "integer",
          minimum: 0,
          description: "Return log entries strictly after this sequence number (default: 0)."
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 4096,
          description: "Maximum number of buffered log entries to return (default: 100)."
        }
      },
      required: ["sessionID"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
  },
  {
    name: "session_prompt",
    description: "Dispatch a user prompt, mid-turn steer message, or slash command to a session.",
    inputSchema: {
      type: "object",
      properties: {
        sessionID: { type: "string", description: "Target session ID." },
        prompt: { type: "string", description: "Prompt text to send to the session." },
        command: {
          type: "string",
          description: "Optional slash command name (e.g. /tasks, /clear) instead of a prompt."
        },
        commandArgs: {
          type: "object",
          description: "Optional structured arguments when executing a slash command."
        },
        delivery: {
          type: "string",
          enum: ["prompt", "steer"],
          description: "Dispatch mode: 'prompt' (new turn) or 'steer' (queue mid-turn)."
        },
        wait: {
          type: "boolean",
          description: "Wait for turn completion before returning (default: false)."
        }
      },
      required: ["sessionID"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  },
  {
    name: "session_approvals",
    description: "List pending tool approvals for one session or across all active sessions.",
    inputSchema: {
      type: "object",
      properties: {
        sessionID: {
          type: "string",
          description: "Optional session ID filter; lists across all active sessions when omitted."
        }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
  },
  {
    name: "session_settle_approval",
    description: "Approve or deny a pending tool approval with single-winner settlement.",
    inputSchema: {
      type: "object",
      properties: {
        sessionID: { type: "string", description: "Target session ID." },
        approvalID: { type: "string", description: "Pending approval ID to settle." },
        decision: {
          type: "string",
          enum: ["allow", "allow-session", "deny"],
          description: "Approval decision."
        },
        source: { type: "string", description: "Optional client label recording who settled." },
        feedback: { type: "string", description: "Optional feedback message." },
        answers: {
          type: "object",
          description: "Optional structured question answers."
        }
      },
      required: ["sessionID", "approvalID", "decision"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  },
  {
    name: "mobile.capture_photo",
    description:
      "Request an explicit consent-gated photo capture from a paired Psionic Code Mobile device.",
    inputSchema: {
      type: "object",
      properties: {
        sessionID: { type: "string", description: "Target session ID." },
        prompt: { type: "string", description: "Optional user-facing capture prompt." },
        preferCamera: { type: "boolean", description: "Prefer camera over library (default: true)." },
        timeoutMs: { type: "integer", minimum: 100, maximum: 180000 }
      },
      required: ["sessionID"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  },
  {
    name: "mobile.open_url",
    description:
      "Request explicit user consent on a paired Psionic Code Mobile device to open an http(s) URL.",
    inputSchema: {
      type: "object",
      properties: {
        sessionID: { type: "string", description: "Target session ID." },
        url: { type: "string", description: "HTTP or HTTPS URL to open after user confirmation." },
        timeoutMs: { type: "integer", minimum: 100, maximum: 180000 }
      },
      required: ["sessionID", "url"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  },
  {
    name: "mobile.share_file",
    description:
      "Request explicit user consent on a paired Psionic Code Mobile device to present the native share sheet.",
    inputSchema: {
      type: "object",
      properties: {
        sessionID: { type: "string", description: "Target session ID." },
        title: { type: "string" },
        text: { type: "string" },
        filePath: { type: "string" },
        url: { type: "string" },
        mediaType: { type: "string" },
        fileName: { type: "string" },
        base64Data: { type: "string" },
        timeoutMs: { type: "integer", minimum: 100, maximum: 180000 }
      },
      required: ["sessionID"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  }
]

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  )
}

function optTrimmedString(rec: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const val = rec[key]
  if (typeof val !== "string") return undefined
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function decodeHeaderDirectory(raw: string | undefined, fallback: string): string {
  if (!raw || raw.trim().length === 0) return fallback
  try {
    return decodeURIComponent(raw.trim())
  } catch {
    return raw.trim()
  }
}

function makeToolResult(payload: Readonly<Record<string, unknown>>, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(isError ? { isError: true as const } : {})
  }
}

function formatProtocolToolError(err: PsionicProtocolError) {
  return makeToolResult(
    {
      ok: false,
      error: err._tag,
      message: err.message,
      ...("sessionID" in err ? { sessionID: err.sessionID } : {}),
      ...("approvalID" in err ? { approvalID: err.approvalID } : {}),
      ...("settledDecision" in err && err.settledDecision !== undefined
        ? { settledDecision: err.settledDecision }
        : {})
    },
    true
  )
}

function callSessionHostTool(
  host: SessionHostShape,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  requestDefaultDirectory: string,
  clientMcp?: MobileClientMcpBroker | undefined
): Effect.Effect<
  | { readonly kind: "ok"; readonly value: ReturnType<typeof makeToolResult> }
  | { readonly kind: "rpc_error"; readonly code: number; readonly message: string }
> {
  switch (toolName) {
    case "session_list": {
      const directory = optTrimmedString(args, "directory")
      const includeCatalog = args["includeCatalog"] === true
      return host
        .listSessions({
          ...(directory ? { directory } : {}),
          includeCatalog
        })
        .pipe(
          Effect.map((sessions) => ({
            kind: "ok" as const,
            value: makeToolResult({ sessions: [...sessions], count: sessions.length })
          }))
        )
    }

    case "session_create": {
      const explicitCwd = optTrimmedString(args, "cwd")
      const dirArg = optTrimmedString(args, "directory")
      const fallbackDir = dirArg ?? requestDefaultDirectory
      if ((explicitCwd && explicitCwd.includes("\0")) || fallbackDir.includes("\0")) {
        return Effect.succeed({
          kind: "ok" as const,
          value: formatProtocolToolError(
            new InvalidRequestError({
              field: "directory",
              message: "Directory path must not contain null bytes"
            })
          )
        })
      }
      return host
        .createSession(
          {
            sessionID: optTrimmedString(args, "sessionID"),
            title: optTrimmedString(args, "title"),
            cwd: explicitCwd,
            model: optTrimmedString(args, "model"),
            provider: optTrimmedString(args, "provider"),
            baseUrl: optTrimmedString(args, "baseUrl"),
            permissionMode: optTrimmedString(args, "permissionMode"),
            reasoningEffort: optTrimmedString(args, "reasoningEffort"),
            systemPrompt:
              typeof args["systemPrompt"] === "string" ? args["systemPrompt"] : undefined
          },
          fallbackDir
        )
        .pipe(
          Effect.match({
            onSuccess: (session) => ({
              kind: "ok" as const,
              value: makeToolResult({ ok: true, session })
            }),
            onFailure: (err) => ({
              kind: "ok" as const,
              value: formatProtocolToolError(err)
            })
          })
        )
    }

    case "session_get": {
      const sessionID = optTrimmedString(args, "sessionID")
      if (!sessionID) {
        return Effect.succeed({
          kind: "ok" as const,
          value: makeToolResult(
            { ok: false, error: "InvalidRequestError", message: "Missing required 'sessionID'" },
            true
          )
        })
      }
      const rawAfter = args["afterSeq"]
      const afterSeq =
        typeof rawAfter === "number" && Number.isFinite(rawAfter) && rawAfter >= 0
          ? Math.floor(rawAfter)
          : 0
      const rawLimit = args["limit"]
      const limit =
        typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit >= 1
          ? Math.min(4096, Math.floor(rawLimit))
          : 100
      return Effect.scoped(
        Effect.gen(function* () {
          const session = yield* host.getSession(sessionID)
          const logStream = yield* host.followSessionLog(sessionID, {
            after: afterSeq,
            follow: false,
            limit
          })
          const collected = yield* Stream.runCollect(logStream)
          return makeToolResult({
            ok: true,
            session,
            latestSeq: session.latestSeq,
            oldestBufferedSeq: session.oldestBufferedSeq,
            logs: Array.from(collected)
          })
        })
      ).pipe(
        Effect.match({
          onSuccess: (value) => ({ kind: "ok" as const, value }),
          onFailure: (err) => ({ kind: "ok" as const, value: formatProtocolToolError(err) })
        })
      )
    }

    case "session_prompt": {
      const sessionID = optTrimmedString(args, "sessionID")
      if (!sessionID) {
        return Effect.succeed({
          kind: "ok" as const,
          value: makeToolResult(
            { ok: false, error: "InvalidRequestError", message: "Missing required 'sessionID'" },
            true
          )
        })
      }
      const command = optTrimmedString(args, "command")
      if (command) {
        return host
          .executeSessionCommand(sessionID, {
            command,
            args: asRecord(args["commandArgs"])
          })
          .pipe(
            Effect.match({
              onSuccess: (res) => ({
                kind: "ok" as const,
                value: makeToolResult({ ...res })
              }),
              onFailure: (err) => ({
                kind: "ok" as const,
                value: formatProtocolToolError(err)
              })
            })
          )
      }
      const prompt = typeof args["prompt"] === "string" ? args["prompt"] : ""
      if (prompt.trim().length === 0) {
        return Effect.succeed({
          kind: "ok" as const,
          value: makeToolResult(
            {
              ok: false,
              error: "InvalidRequestError",
              message: "Either non-empty 'prompt' or 'command' is required"
            },
            true
          )
        })
      }
      const delivery = args["delivery"] === "steer" ? ("steer" as const) : ("prompt" as const)
      const wait = args["wait"] === true
      return host
        .promptSession(sessionID, { prompt, delivery, wait })
        .pipe(
          Effect.match({
            onSuccess: (res) => ({
              kind: "ok" as const,
              value: makeToolResult({ ...res })
            }),
            onFailure: (err) => ({
              kind: "ok" as const,
              value: formatProtocolToolError(err)
            })
          })
        )
    }

    case "session_approvals": {
      const sessionID = optTrimmedString(args, "sessionID")
      if (sessionID) {
        return host.getSession(sessionID).pipe(
          Effect.match({
            onSuccess: (session) => ({
              kind: "ok" as const,
              value: makeToolResult({
                ok: true,
                sessionID: session.id,
                status: session.status,
                count: session.pendingApprovals.length,
                pendingApprovals: [...session.pendingApprovals]
              })
            }),
            onFailure: (err) => ({
              kind: "ok" as const,
              value: formatProtocolToolError(err)
            })
          })
        )
      }
      return host.listSessions().pipe(
        Effect.map((sessions) => {
          const pendingApprovals: Array<ApprovalRequestSnapshot> = []
          for (const s of sessions) {
            for (const p of s.pendingApprovals) {
              pendingApprovals.push(p)
            }
          }
          return {
            kind: "ok" as const,
            value: makeToolResult({
              ok: true,
              count: pendingApprovals.length,
              pendingApprovals
            })
          }
        })
      )
    }

    case "session_settle_approval": {
      const sessionID = optTrimmedString(args, "sessionID")
      const approvalID = optTrimmedString(args, "approvalID")
      const rawDecision = optTrimmedString(args, "decision")
      if (!sessionID || !approvalID || !rawDecision) {
        return Effect.succeed({
          kind: "ok" as const,
          value: makeToolResult(
            {
              ok: false,
              error: "InvalidRequestError",
              message: "'sessionID', 'approvalID', and 'decision' are required"
            },
            true
          )
        })
      }
      if (rawDecision !== "allow" && rawDecision !== "allow-session" && rawDecision !== "deny") {
        return Effect.succeed({
          kind: "ok" as const,
          value: makeToolResult(
            {
              ok: false,
              error: "InvalidRequestError",
              message: "decision must be 'allow', 'allow-session', or 'deny'"
            },
            true
          )
        })
      }
      const decision: ApprovalDecision = rawDecision
      return host
        .settleApproval(sessionID, approvalID, {
          decision,
          source: optTrimmedString(args, "source") ?? "mcp",
          feedback: optTrimmedString(args, "feedback"),
          answers: asRecord(args["answers"])
        })
        .pipe(
          Effect.match({
            onSuccess: (settled) => ({
              kind: "ok" as const,
              value: makeToolResult({ ...settled })
            }),
            onFailure: (err) => ({
              kind: "ok" as const,
              value: formatProtocolToolError(err)
            })
          })
        )
    }

    case "mobile_capture_photo":
    case "mobile_open_url":
    case "mobile_share_file":
    case "mobile.capture_photo":
    case "mobile.open_url":
    case "mobile.share_file": {
      const canonicalToolName =
        toolName === "mobile_capture_photo"
          ? "mobile.capture_photo"
          : toolName === "mobile_open_url"
            ? "mobile.open_url"
            : toolName === "mobile_share_file"
              ? "mobile.share_file"
              : toolName
      const sessionID = optTrimmedString(args, "sessionID")
      if (!sessionID) {
        return Effect.succeed({
          kind: "ok" as const,
          value: makeToolResult(
            {
              ok: false,
              error: "InvalidRequestError",
              message: `'sessionID' is required for '${toolName}'`
            },
            true
          )
        })
      }
      if (!clientMcp) {
        return Effect.succeed({
          kind: "ok" as const,
          value: makeToolResult(
            {
              ok: false,
              error: "ClientMcpUnavailableError",
              message: "No mobile client MCP broker is bound on this SessionHost"
            },
            true
          )
        })
      }
      const timeoutMs =
        typeof args["timeoutMs"] === "number" && Number.isFinite(args["timeoutMs"])
          ? Math.trunc(args["timeoutMs"])
          : undefined
      const { sessionID: _sid, timeoutMs: _tm, ...toolArgs } = args
      return host.getSession(sessionID).pipe(
        Effect.matchEffect({
          onFailure: (err) =>
            Effect.succeed({
              kind: "ok" as const,
              value: formatProtocolToolError(err)
            }),
          onSuccess: () =>
            clientMcp
              .requestToolEffect({
                sessionID,
                toolName: canonicalToolName,
                args: toolArgs,
                timeoutMs
              })
              .pipe(
                Effect.map((resolution) => ({
                  kind: "ok" as const,
                  value: makeToolResult(
                    {
                      ok: resolution.approved,
                      ...resolution
                    },
                    !resolution.approved
                  )
                }))
              )
        })
      )
    }

    default:
      return Effect.succeed({
        kind: "rpc_error" as const,
        code: -32602,
        message: `Unknown MCP tool: '${toolName}'`
      })
  }
}

function dispatchSingleJsonRpcMessage(
  host: SessionHostShape,
  rawMsg: unknown,
  requestDefaultDirectory: string,
  clientMcp?: MobileClientMcpBroker | undefined,
  hasPairedMobileDevices?: (() => boolean) | undefined
): Effect.Effect<LoopbackMcpJsonRpcResponse | undefined> {
  const rec = asRecord(rawMsg)
  if (!rec || rec["jsonrpc"] !== "2.0" || typeof rec["method"] !== "string") {
    const id = rec && isJsonRpcId(rec["id"]) ? rec["id"] : null
    return Effect.succeed({
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" }
    })
  }

  const hasId = "id" in rec && rec["id"] !== undefined
  if (hasId && !isJsonRpcId(rec["id"])) {
    return Effect.succeed({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request id" }
    })
  }

  const method = rec["method"]
  const params = asRecord(rec["params"])

  // Notifications (`notifications/initialized`, `notifications/cancelled`, etc.) produce no response
  if (!hasId) {
    return Effect.succeed(undefined)
  }

  const id = rec["id"] as JsonRpcId

  switch (method) {
    case "initialize": {
      const requestedVersion = params ? optTrimmedString(params, "protocolVersion") : undefined
      const negotiatedVersion =
        requestedVersion === MCP_LEGACY_PROTOCOL_VERSION
          ? MCP_LEGACY_PROTOCOL_VERSION
          : MCP_STREAMABLE_HTTP_PROTOCOL_VERSION
      return Effect.succeed({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiatedVersion,
          capabilities: {
            tools: { listChanged: false }
          },
          serverInfo: {
            name: "psionic-session-host",
            version: host.version
          }
        }
      })
    }

    case "notifications/initialized":
    case "ping":
      return Effect.succeed({ jsonrpc: "2.0", id, result: {} })

    case "tools/list": {
      const includeMobileTools =
        clientMcp !== undefined &&
        (hasPairedMobileDevices ? hasPairedMobileDevices() : true)
      const visibleTools = includeMobileTools
        ? SESSION_HOST_MCP_TOOLS
        : SESSION_HOST_MCP_TOOLS.filter((t) => !t.name.startsWith("mobile."))
      return Effect.succeed({
        jsonrpc: "2.0",
        id,
        result: {
          tools: visibleTools
        }
      })
    }

    case "tools/call": {
      const toolName = params ? optTrimmedString(params, "name") : undefined
      if (!toolName) {
        return Effect.succeed({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid params: missing tool 'name'" }
        })
      }
      const rawArgs = params?.["arguments"]
      if (rawArgs !== undefined && !asRecord(rawArgs)) {
        return Effect.succeed({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid params: 'arguments' must be a JSON object" }
        })
      }
      return callSessionHostTool(
        host,
        toolName,
        asRecord(rawArgs) ?? {},
        requestDefaultDirectory,
        clientMcp
      ).pipe(
        Effect.map((outcome): LoopbackMcpJsonRpcResponse =>
          outcome.kind === "ok"
            ? { jsonrpc: "2.0", id, result: outcome.value }
            : { jsonrpc: "2.0", id, error: { code: outcome.code, message: outcome.message } }
        )
      )
    }

    default:
      return Effect.succeed({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: '${method}'` }
      })
  }
}

function prefersSseOnly(acceptHeader: string | undefined): boolean {
  if (!acceptHeader) return false
  const lower = acceptHeader.toLowerCase()
  return (
    lower.includes("text/event-stream") &&
    !lower.includes("application/json") &&
    !lower.includes("*/*")
  )
}

export const handleLoopbackMcpHttpEffect = (
  options: LoopbackMcpHttpOptions
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest | SessionHost | EventFeed
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const host = yield* SessionHost
    const feed = yield* EventFeed
    const baseHeaders = {
      "mcp-session-id": host.serverId,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }

    if (req.method === "GET") {
      const accept = req.headers["accept"] ?? ""
      if (!accept.toLowerCase().includes("text/event-stream")) {
        return HttpServerResponse.jsonUnsafe(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32000,
              message:
                "Method Not Allowed: GET /mcp requires Accept: text/event-stream; send JSON-RPC requests via POST /mcp"
            }
          },
          {
            status: 405,
            headers: {
              ...baseHeaders,
              allow: "POST, GET, DELETE"
            }
          }
        )
      }

      const heartbeatMs = Math.max(25, options.heartbeatIntervalMs)
      const notificationStream = Stream.unwrap(
        feed.subscribe().pipe(
          Effect.map((sub) => {
            const liveFrames = sub.events.pipe(
              Stream.map(
                (ev) =>
                  `event: message\ndata: ${JSON.stringify({
                    jsonrpc: "2.0",
                    method: "notifications/psionic/event",
                    params: ev
                  })}\n\n`
              ),
              Stream.catchTag("SubscriberOverflowError", (err) =>
                Stream.make(
                  `event: message\ndata: ${JSON.stringify({
                    jsonrpc: "2.0",
                    method: "notifications/psionic/overflow",
                    params: { capacity: err.capacity, message: err.message }
                  })}\n\n`
                )
              )
            )
            return Stream.make(": connected\n\n").pipe(Stream.concat(liveFrames))
          })
        )
      )
      const heartbeat = Stream.tick(Duration.millis(heartbeatMs)).pipe(
        Stream.map(() => ": heartbeat\n\n")
      )
      return HttpServerResponse.stream(
        notificationStream.pipe(
          Stream.merge(heartbeat, { haltStrategy: "left" }),
          Stream.encodeText
        ),
        {
          contentType: "text/event-stream",
          headers: {
            ...MCP_SSE_HEADERS,
            "mcp-session-id": host.serverId
          }
        }
      )
    }

    if (req.method === "DELETE") {
      return HttpServerResponse.jsonUnsafe({ ok: true }, { status: 200, headers: baseHeaders })
    }

    if (req.method !== "POST") {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32000, message: `Method '${req.method}' not allowed on /mcp` }
        },
        {
          status: 405,
          headers: {
            ...baseHeaders,
            allow: "POST, GET, DELETE"
          }
        }
      )
    }

    const rawBytesOpt = yield* req.arrayBuffer.pipe(
      Effect.map((ab) => new Uint8Array(ab)),
      Effect.option
    )
    if (rawBytesOpt._tag === "None") {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: unable to read request body" }
        },
        { status: 400, headers: baseHeaders }
      )
    }

    const parsedWire = yield* Effect.result(parseGuardedMcpJsonEffect(rawBytesOpt.value))
    if (parsedWire._tag === "Failure") {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32700,
            message: `Parse error: ${parsedWire.failure.message}`,
            data: { reason: parsedWire.failure.reason }
          }
        },
        { status: 400, headers: baseHeaders }
      )
    }

    const urlParams = new URL(req.url, "http://127.0.0.1").searchParams
    const rawHeaderDir = req.headers[PSIONIC_DIRECTORY_HEADER]
    const requestDefaultDirectory =
      urlParams.get("directory") ??
      decodeHeaderDirectory(
        typeof rawHeaderDir === "string" ? rawHeaderDir : undefined,
        options.defaultDirectory
      )

    const payload = parsedWire.success
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return HttpServerResponse.jsonUnsafe(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Invalid JSON-RPC 2.0 empty batch" }
          },
          { status: 400, headers: baseHeaders }
        )
      }
      const batchResponses: Array<LoopbackMcpJsonRpcResponse> = []
      for (const item of payload) {
        const res = yield* dispatchSingleJsonRpcMessage(
          host,
          item,
          requestDefaultDirectory,
          options.clientMcp,
          options.hasPairedMobileDevices
        )
        if (res !== undefined) {
          batchResponses.push(res)
        }
      }
      if (batchResponses.length === 0) {
        return HttpServerResponse.empty({ status: 202, headers: baseHeaders })
      }
      if (prefersSseOnly(req.headers["accept"])) {
        const frames = batchResponses
          .map((item) => `event: message\ndata: ${JSON.stringify(item)}\n\n`)
          .join("")
        return HttpServerResponse.text(frames, {
          status: 200,
          contentType: "text/event-stream",
          headers: { ...MCP_SSE_HEADERS, "mcp-session-id": host.serverId }
        })
      }
      return HttpServerResponse.jsonUnsafe(batchResponses, { status: 200, headers: baseHeaders })
    }

    const singleResponse = yield* dispatchSingleJsonRpcMessage(
      host,
      payload,
      requestDefaultDirectory,
      options.clientMcp,
      options.hasPairedMobileDevices
    )
    if (singleResponse === undefined) {
      return HttpServerResponse.empty({ status: 202, headers: baseHeaders })
    }

    if (prefersSseOnly(req.headers["accept"])) {
      return HttpServerResponse.text(`event: message\ndata: ${JSON.stringify(singleResponse)}\n\n`, {
        status: 200,
        contentType: "text/event-stream",
        headers: { ...MCP_SSE_HEADERS, "mcp-session-id": host.serverId }
      })
    }

    return HttpServerResponse.jsonUnsafe(singleResponse, { status: 200, headers: baseHeaders })
  })
