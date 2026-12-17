/**
 * Layer 8 — Bidirectional `@openagentsinc/effect-acp` Server Mode (`psionic-code acp`).
 *
 * Exposes full-duplex Agent Client Protocol (ACP v1 & v2) JSON-RPC 2.0 over stdio
 * (or any `AcpTransport`, including `makeMemoryAcpTransportPair()` for in-process tests):
 *   - `initialize` (v1/v2 version negotiation & capabilities)
 *   - `session/new`, `session/list`, `session/close`, `session/delete`, `session/set_title`
 *   - `session/prompt` (streaming `agent_message_chunk`, `agent_thought_chunk`, `tool_call`,
 *     `tool_call_update`, `usage_update`, and `state_update`)
 *   - `session/cancel` (mid-turn `AbortController` interrupt via notification or request)
 *   - `session/set_mode` & `session/set_config_option` (permission mode, model, reasoning effort)
 *   - Bidirectional `session/request_permission` round-trip bridging `ChatSession.onApprovalRequest`
 *     directly to the connected ACP client!
 */
import crypto from "node:crypto"
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  ACP_V1_VERSION,
  ACP_V2_VERSION,
  AGENT_METHODS,
  CLIENT_METHODS,
  AcpProtocolError,
  AcpTransportError,
  makeAcpRpcConnection,
  makeBatchRejectedErrorResponse,
  negotiateProtocolVersion,
  parseJsonRpcText,
  type AcpError,
  type AcpRpcConnection,
  type AcpTransport,
  type JsonRpcMessage
} from "@openagentsinc/effect-acp"
import { resolveModelContextWindowTokens } from "../chat/compaction.ts"
import type { DecisionGateSettings } from "../chat/decisionGate.ts"
import {
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type ToolApprovalDecision,
  type ToolApprovalHandler,
  type ToolApprovalRequest
} from "../chat/permissions.ts"
import {
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  readStoredPreferences,
  type DecoderHarnessProfile,
  type ReasoningEffortProfile
} from "../chat/preferences.ts"
import {
  ChatTurnEvent,
  resolveChatSelection,
  type ExecutionMode
} from "../chat/provider.ts"
import { ChatSession } from "../chat/session.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import type {
  PlanApprovalDecision,
  PlanApprovalHandler,
  PlanApprovalRequest
} from "../tools/planTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import { installStdoutGuard, ndjsonSafeStringify } from "./headless.ts"

const DEFAULT_MAX_ACP_LINE_BYTES = 16 * 1024 * 1024 // 16 MiB
const DEFAULT_PERMISSION_REQUEST_TIMEOUT_MS = 60_000

const AVAILABLE_PERMISSION_MODES: ReadonlyArray<{
  readonly id: AgentPermissionMode
  readonly name: string
  readonly description: string
}> = [
  { id: "auto", name: "Auto", description: "Automatically run workspace tools inside sandbox" },
  { id: "plan", name: "Plan", description: "Read-only exploration mode" },
  { id: "ask", name: "Ask", description: "Prompt before mutating tools or shell commands" },
  { id: "manual", name: "Manual", description: "Prompt before mutating tools or shell commands" },
  {
    id: "acceptEdits",
    name: "Accept Edits",
    description: "Auto-approve file edits; prompt for shell commands"
  },
  { id: "dontAsk", name: "Don't Ask", description: "Deny unapproved mutating tools" },
  {
    id: "bypassPermissions",
    name: "Bypass Permissions",
    description: "Skip mode prompts (explicit deny rules still apply)"
  }
]

const REASONING_EFFORT_OPTIONS: ReadonlyArray<ReasoningEffortProfile> = [
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "auto"
]

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function safeParseJsonOrRaw(raw: string | undefined): unknown {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return {}
  try {
    return JSON.parse(trimmed)
  } catch {
    return { raw }
  }
}

function extractPromptText(rawPrompt: unknown): string {
  if (typeof rawPrompt === "string") return rawPrompt
  if (!Array.isArray(rawPrompt)) return ""
  const parts: Array<string> = []
  for (const item of rawPrompt) {
    if (typeof item === "string") {
      parts.push(item)
      continue
    }
    const block = asRecord(item)
    if (!block) continue
    const blockType = block["type"]
    if (blockType === "text" && typeof block["text"] === "string") {
      parts.push(block["text"])
    } else if (blockType === "resource") {
      const inner = asRecord(block["resource"])
      if (inner && typeof inner["text"] === "string") {
        parts.push(inner["text"])
      } else if (inner && typeof inner["uri"] === "string") {
        parts.push(inner["uri"])
      }
    } else if (blockType === "resource_link") {
      const uri = typeof block["uri"] === "string" ? block["uri"] : ""
      const name = typeof block["name"] === "string" ? block["name"] : ""
      if (name || uri) parts.push(name || uri)
    }
  }
  return parts.join("\n").trim()
}

function buildConfigOptions(session: ChatSession): ReadonlyArray<Record<string, unknown>> {
  const endpoint = session.getEndpoint()
  const catalog = session.getCatalog()
  const modelIds = new Set<string>([endpoint.model])
  for (const item of catalog) {
    modelIds.add(item.id)
  }

  return [
    {
      id: "model",
      configId: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: endpoint.model,
      options: [...modelIds].map((id) => ({ value: id, name: id }))
    },
    {
      id: "mode",
      configId: "mode",
      name: "Permission Mode",
      category: "mode",
      type: "select",
      currentValue: session.getPermissionMode(),
      options: AVAILABLE_PERMISSION_MODES.map((m) => ({
        value: m.id,
        name: m.name,
        description: m.description
      }))
    },
    {
      id: "reasoning_effort",
      configId: "reasoning_effort",
      name: "Reasoning Effort",
      category: "thought_level",
      type: "select",
      currentValue: session.getReasoningEffort(),
      options: REASONING_EFFORT_OPTIONS.map((level) => ({ value: level, name: level }))
    }
  ]
}

function buildModesState(session: ChatSession): Record<string, unknown> {
  return {
    currentModeId: session.getPermissionMode(),
    availableModes: AVAILABLE_PERMISSION_MODES.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description
    }))
  }
}

function interpretPermissionResponse(raw: unknown): ToolApprovalDecision {
  const rec = asRecord(raw)
  if (!rec) return "deny"

  // Standard ACP v1/v2 RequestPermissionResponse: { outcome: { outcome: "selected", optionId } | { outcome: "cancelled" } }
  const outcomeObj = asRecord(rec["outcome"])
  if (outcomeObj) {
    const kind = outcomeObj["outcome"]
    if (kind === "cancelled") return "deny"
    if (kind === "selected" && typeof outcomeObj["optionId"] === "string") {
      return mapPermissionOptionId(outcomeObj["optionId"])
    }
  }

  // Fallback ergonomic shapes: { optionId }, { decision }, { approved: boolean }
  if (typeof rec["optionId"] === "string") {
    return mapPermissionOptionId(rec["optionId"])
  }
  if (typeof rec["decision"] === "string") {
    return mapPermissionOptionId(rec["decision"])
  }
  if (typeof rec["approved"] === "boolean") {
    return rec["approved"] ? "allow" : "deny"
  }
  if (typeof rec["allow"] === "boolean") {
    return rec["allow"] ? "allow" : "deny"
  }
  return "deny"
}

function mapPermissionOptionId(optionId: string): ToolApprovalDecision {
  const lower = optionId.trim().toLowerCase()
  if (lower === "allow_always" || lower === "allow-session" || lower === "allow_session") {
    return "allow-session"
  }
  if (lower === "allow_once" || lower === "allow" || lower === "approve") {
    return "allow"
  }
  return "deny"
}

// --- Node Stdio Server Transport ---

export interface NodeStdioServerAcpTransportOptions {
  readonly input?: NodeJS.ReadableStream | undefined
  readonly output?: Pick<NodeJS.WritableStream, "write"> | undefined
  readonly writeLine?: ((line: string) => void) | undefined
  readonly maxLineBytes?: number | undefined
  readonly onInputClosed?: (() => void) | undefined
}

/**
 * Server-side newline-delimited JSON-RPC 2.0 `AcpTransport` over Node `stdin`/`stdout`
 * (or any custom readable/writable stream pair).
 */
export const makeNodeStdioServerAcpTransport = (
  options: NodeStdioServerAcpTransportOptions = {}
): Effect.Effect<AcpTransport, never, Scope.Scope> =>
  Effect.gen(function* () {
    const input = options.input ?? process.stdin
    const output = options.output ?? process.stdout
    const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_ACP_LINE_BYTES
    const incomingQueue = yield* Queue.unbounded<JsonRpcMessage, AcpTransportError | Cause.Done>()

    let runtimeDisposed = false
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() => ManagedRuntime.make(Layer.empty)),
      (rt) =>
        Effect.suspend(() => {
          runtimeDisposed = true
          return Effect.promise(() => rt.dispose().catch(() => undefined))
        })
    )

    let closed = false
    let queueTerminated = false
    let lineBuffer: Buffer = Buffer.alloc(0)

    const endQueue = (): void => {
      if (queueTerminated) return
      queueTerminated = true
      if (!runtimeDisposed) {
        runtime.runSync(Queue.end(incomingQueue))
      }
    }

    const failQueue = (error: AcpTransportError): void => {
      if (queueTerminated) return
      queueTerminated = true
      if (!runtimeDisposed) {
        runtime.runSync(Queue.failCause(incomingQueue, Cause.fail(error)))
      }
    }

    const writeRawLine = (line: string): void => {
      if (options.writeLine) {
        options.writeLine(line)
      } else {
        output.write(line)
      }
    }

    const processLineBytes = (rawBytes: Buffer): void => {
      if (rawBytes.byteLength > maxLineBytes) {
        writeRawLine(
          `${ndjsonSafeStringify({
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: `Incoming ACP stdio line exceeded maxLineBytes (${rawBytes.byteLength} > ${maxLineBytes})`
            }
          })}\n`
        )
        return
      }
      const line = rawBytes.toString("utf8").replace(/\r$/, "").trim()
      if (line.length === 0) return

      const parsed = parseJsonRpcText(line)
      if (parsed.kind === "message") {
        if (!runtimeDisposed) {
          runtime.runSync(Queue.offer(incomingQueue, parsed.message))
        }
        return
      }
      if (parsed.kind === "batch") {
        writeRawLine(`${ndjsonSafeStringify(makeBatchRejectedErrorResponse())}\n`)
        return
      }
      writeRawLine(
        `${ndjsonSafeStringify({
          jsonrpc: "2.0",
          id: null,
          error: {
            code: parsed.kind === "parse_error" ? -32700 : -32600,
            message: parsed.reason
          }
        })}\n`
      )
    }

    const onData = (chunk: Buffer | string): void => {
      if (queueTerminated || closed) return
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk
      let offset = 0
      while (offset < buf.byteLength) {
        const nlIdx = buf.indexOf(0x0a, offset)
        if (nlIdx === -1) {
          const tail = buf.subarray(offset)
          if (lineBuffer.byteLength + tail.byteLength > maxLineBytes) {
            lineBuffer = Buffer.alloc(0)
            writeRawLine(
              `${ndjsonSafeStringify({
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: "Incoming ACP stdio line exceeded maxLineBytes" }
              })}\n`
            )
            return
          }
          lineBuffer =
            lineBuffer.byteLength === 0 ? Buffer.from(tail) : Buffer.concat([lineBuffer, tail])
          return
        }
        const segment = buf.subarray(offset, nlIdx)
        const fullLine =
          lineBuffer.byteLength === 0 ? segment : Buffer.concat([lineBuffer, segment])
        lineBuffer = Buffer.alloc(0)
        processLineBytes(fullLine)
        if (queueTerminated) return
        offset = nlIdx + 1
      }
    }

    const onEnd = (): void => {
      if (!queueTerminated && lineBuffer.byteLength > 0) {
        const remaining = lineBuffer
        lineBuffer = Buffer.alloc(0)
        processLineBytes(remaining)
      }
      endQueue()
      options.onInputClosed?.()
    }

    const onError = (err: Error): void => {
      failQueue(
        new AcpTransportError({
          transport: "stdio",
          operation: "read",
          detail: `ACP server stdin error: ${err.message}`,
          cause: err
        })
      )
      options.onInputClosed?.()
    }

    input.on("data", onData)
    input.once("end", onEnd)
    input.once("close", onEnd)
    input.once("error", onError)
    ;(input as Partial<NodeJS.ReadStream>).resume?.()

    const close: Effect.Effect<void> = Effect.sync(() => {
      if (closed) return
      closed = true
      input.removeListener("data", onData)
      input.removeListener("end", onEnd)
      input.removeListener("close", onEnd)
      input.removeListener("error", onError)
      endQueue()
    })

    yield* Effect.addFinalizer(() => close)

    const send = (message: JsonRpcMessage): Effect.Effect<void, AcpTransportError> =>
      Effect.suspend(() => {
        if (closed) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Cannot send ACP message on closed stdio server transport"
            })
          )
        }
        let encoded: string
        try {
          encoded = ndjsonSafeStringify(message)
        } catch (cause) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "encode",
              detail: "Failed to serialize ACP JSON-RPC message",
              cause
            })
          )
        }
        try {
          writeRawLine(`${encoded}\n`)
          return Effect.void
        } catch (cause) {
          return Effect.fail(
            new AcpTransportError({
              transport: "stdio",
              operation: "send",
              detail: "Failed to write ACP JSON-RPC message to stdout",
              cause
            })
          )
        }
      })

    return {
      kind: "stdio",
      send,
      incoming: Stream.fromQueue(incomingQueue),
      close
    }
  })

// --- Psionic ACP Server ---

export interface PsionicAcpServerOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly decisionSettings?: Partial<DecisionGateSettings> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly permissionRequestTimeoutMs?: number | undefined
  readonly onPlanApprovalRequest?: PlanApprovalHandler | undefined
  readonly onTransportClosed?: (() => void) | undefined
  readonly createSession?:
    | ((input: {
        readonly cwd: string
        readonly systemPrompt?: string | undefined
        readonly model?: string | undefined
        readonly permissionMode?: AgentPermissionMode | undefined
      }) => Promise<ChatSession> | ChatSession)
    | undefined
}

interface ManagedAcpSession {
  readonly sessionId: string
  readonly session: ChatSession
  readonly cwd: string
  title: string
  updatedAt: string
  activeAbort: AbortController | undefined
}

export interface PsionicAcpServer {
  readonly rpc: AcpRpcConnection
  readonly listManagedSessionIds: () => ReadonlyArray<string>
  readonly getSession: (sessionId: string) => ChatSession | undefined
  readonly close: Effect.Effect<void>
}

export const createPsionicAcpServer = (
  transport: AcpTransport,
  options: PsionicAcpServerOptions = {}
): Effect.Effect<PsionicAcpServer, never, Scope.Scope> =>
  Effect.gen(function* () {
    let incomingRequestCount = 0
    let respondedRequestCount = 0
    let transportClosed = false
    let drainedNotified = false
    const notifyIfDrained = (): void => {
      if (transportClosed && respondedRequestCount >= incomingRequestCount && !drainedNotified) {
        drainedNotified = true
        options.onTransportClosed?.()
      }
    }

    const trackedTransport: AcpTransport = {
      ...transport,
      incoming: transport.incoming.pipe(
        Stream.tap((msg) =>
          Effect.sync(() => {
            const rec = msg as unknown as Record<string, unknown>
            if (typeof rec["method"] === "string" && rec["id"] !== undefined && rec["id"] !== null) {
              incomingRequestCount += 1
            }
          })
        )
      ),
      send: (msg) =>
        transport.send(msg).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              const rec = msg as unknown as Record<string, unknown>
              if (
                rec["id"] !== undefined &&
                rec["id"] !== null &&
                ("result" in rec || "error" in rec)
              ) {
                respondedRequestCount += 1
                notifyIfDrained()
              }
            })
          )
        )
    }

    const rpc = yield* makeAcpRpcConnection(trackedTransport, {
      defaultTimeoutMs: options.permissionRequestTimeoutMs ?? DEFAULT_PERMISSION_REQUEST_TIMEOUT_MS,
      onTransportClosed: () =>
        Effect.sync(() => {
          transportClosed = true
          notifyIfDrained()
        })
    })

    const registerTrackedHandler = (
      method: string,
      handler: (params: unknown) => Effect.Effect<unknown, AcpError>
    ) => rpc.registerRequestHandler(method, handler)
    const sessions = new Map<string, ManagedAcpSession>()
    let permSeq = 0

    const disposeAllSessions = (): void => {
      for (const managed of sessions.values()) {
        managed.activeAbort?.abort()
        try {
          managed.session.disposeLsp()
        } catch {
          // Best-effort cleanup
        }
      }
      sessions.clear()
    }

    yield* Effect.addFinalizer(() => Effect.sync(disposeAllSessions))

    const getManagedSessionOrFail = (
      sessionId: string
    ): Effect.Effect<ManagedAcpSession, AcpError> => {
      const managed = sessions.get(sessionId)
      if (!managed) {
        return Effect.fail(AcpProtocolError.resourceNotFound(`Unknown ACP session: ${sessionId}`))
      }
      return Effect.succeed(managed)
    }

    // 1. initialize
    yield* registerTrackedHandler(AGENT_METHODS.initialize, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const requested =
          typeof params["protocolVersion"] === "number" ? params["protocolVersion"] : ACP_V2_VERSION
        const negotiated = negotiateProtocolVersion(requested, [ACP_V1_VERSION, ACP_V2_VERSION])
        if (negotiated === null) {
          return yield* Effect.fail(
            AcpProtocolError.unsupportedProtocolVersion(requested, [ACP_V1_VERSION, ACP_V2_VERSION])
          )
        }

        const impl = {
          name: "psionic-code",
          version: PSIONIC_CODE_VERSION,
          title: "Psionic Code"
        }

        return {
          protocolVersion: negotiated,
          info: impl,
          agentInfo: impl,
          capabilities: {
            session: {
              prompt: { image: false, audio: false, embeddedContext: true },
              mcp: { stdio: true, http: true, sse: false, acp: false },
              options: {},
              title: {}
            }
          },
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { stdio: true, http: true, sse: false, acp: false },
            sessionCapabilities: { list: {}, close: {}, delete: {}, options: {}, title: {} }
          },
          authMethods: []
        }
      })
    )

    // 2. session/new
    yield* registerTrackedHandler(AGENT_METHODS.session_new, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const cwd =
          typeof params["cwd"] === "string" && params["cwd"].trim().length > 0
            ? params["cwd"]
            : (options.cwd ?? process.cwd())
        const explicitSystemPrompt =
          typeof params["systemPrompt"] === "string"
            ? params["systemPrompt"]
            : options.systemPrompt

        let requestedModel = options.model
        let requestedPermissionMode: AgentPermissionMode | undefined = options.permissionMode
        if (Array.isArray(params["configOptions"])) {
          for (const entry of params["configOptions"]) {
            const rec = asRecord(entry)
            if (!rec) continue
            const id =
              typeof rec["configId"] === "string"
                ? rec["configId"]
                : typeof rec["id"] === "string"
                  ? rec["id"]
                  : undefined
            const val = rec["value"] ?? rec["currentValue"]
            if (id === "model" && typeof val === "string" && val.trim().length > 0) {
              requestedModel = val.trim()
            } else if (
              (id === "mode" || id === "permission_mode" || id === "permissionMode") &&
              typeof val === "string"
            ) {
              const parsedMode = parseAgentPermissionMode(val)
              if (parsedMode) requestedPermissionMode = parsedMode
            }
          }
        }

        const sessionId = `acp_${crypto.randomUUID()}`

        const onPlanApprovalRequest: PlanApprovalHandler = async (
          req: PlanApprovalRequest
        ): Promise<PlanApprovalDecision> => {
          const activeAbort = sessions.get(sessionId)?.activeAbort
          if (activeAbort?.signal.aborted) {
            return {
              approved: false,
              option: "cancel",
              clearContext: false,
              feedback: "Plan approval requires interactive confirmation."
            }
          }
          if (options.onPlanApprovalRequest) {
            return options.onPlanApprovalRequest(req)
          }
          permSeq += 1
          const toolCallId = `plan_perm_${permSeq}`
          const toolCallSummary = {
            toolCallId,
            title: req.title ? `exit_plan_mode(${req.title})` : "exit_plan_mode(submit plan)",
            name: "exit_plan_mode",
            status: "pending",
            rawInput: {
              planPath: req.planPath,
              ...(req.title ? { title: req.title } : {}),
              allowedPrompts: req.allowedPrompts
            }
          }
          try {
            const response = await Effect.runPromise(
              rpc.request(
                CLIENT_METHODS.session_request_permission,
                {
                  sessionId,
                  title: req.title
                    ? `Approve plan "${req.title}" and exit Plan Mode?`
                    : "Approve implementation plan and exit Plan Mode?",
                  description: req.planContent,
                  toolCall: toolCallSummary,
                  subject: {
                    type: "tool_call",
                    toolCall: toolCallSummary
                  },
                  options: [
                    {
                      optionId: "allow_once",
                      name: "Approve plan (ask before edits)",
                      kind: "allow_once"
                    },
                    {
                      optionId: "allow_always",
                      name: "Approve plan (accept edits)",
                      kind: "allow_always"
                    },
                    {
                      optionId: "reject_once",
                      name: "Keep in Plan Mode",
                      kind: "reject_once"
                    }
                  ]
                },
                {
                  timeoutMs:
                    options.permissionRequestTimeoutMs ?? DEFAULT_PERMISSION_REQUEST_TIMEOUT_MS
                }
              )
            )
            const rec = asRecord(response)
            const feedback =
              typeof rec?.["feedback"] === "string" && rec["feedback"].trim().length > 0
                ? rec["feedback"].trim()
                : undefined
            const decision = interpretPermissionResponse(response)
            if (decision === "allow-session") {
              return {
                approved: true,
                option: "keep-context-auto-accept",
                clearContext: false,
                nextPermissionMode: "acceptEdits",
                ...(feedback ? { feedback } : {})
              }
            }
            if (decision === "allow") {
              return {
                approved: true,
                option: "manual-approve",
                clearContext: false,
                nextPermissionMode: "ask",
                ...(feedback ? { feedback } : {})
              }
            }
            return {
              approved: false,
              option: "feedback",
              clearContext: false,
              feedback: feedback ?? "Plan approval requires interactive confirmation."
            }
          } catch {
            // Fail-closed if client declines, disconnects, or does not implement request_permission
            return {
              approved: false,
              option: "feedback",
              clearContext: false,
              feedback: "Plan approval requires interactive confirmation."
            }
          }
        }

        const session = options.createSession
          ? yield* Effect.tryPromise({
              try: async () =>
                options.createSession!({
                  cwd,
                  systemPrompt: explicitSystemPrompt,
                  model: requestedModel,
                  permissionMode: requestedPermissionMode
                }),
              catch: (err) =>
                AcpProtocolError.internalError(
                  `Failed to create ACP session: ${err instanceof Error ? err.message : String(err)}`
                )
            })
          : yield* Effect.tryPromise({
              try: async () => {
                const effectiveMode: ExecutionMode | undefined = cloudCapabilities.cloudEnabled
                  ? options.mode
                  : "local"
                const selection = await Effect.runPromise(
                  resolveChatSelection({
                    mode: effectiveMode,
                    baseUrl: options.baseUrl,
                    model: requestedModel,
                    apiKey: options.apiKey,
                    homeDir: options.homeDir,
                    fetchImpl: options.fetchImpl
                  })
                )
                const storedPrefs = readStoredPreferences(options.homeDir)
                const decoderHarness: DecoderHarnessProfile =
                  options.decoderHarness ??
                  storedPrefs?.decoderHarness ??
                  DEFAULT_DECODER_HARNESS_PROFILE
                const reasoningEffort: ReasoningEffortProfile =
                  options.reasoningEffort ??
                  storedPrefs?.reasoningEffort ??
                  DEFAULT_REASONING_EFFORT
                const trustGate = await resolveWorkspaceTrustGate(cwd, {
                  homeDir: options.homeDir,
                  trustWorkspaceFlag: options.trustWorkspace,
                  headless: true
                })
                const trustedWorkspace =
                  options.enforceWorkspaceTrust === false ? true : trustGate.trusted

                return new ChatSession(
                  selection.endpoint,
                  explicitSystemPrompt,
                  selection.catalog,
                  cloudCapabilities.cloudEnabled ? selection.mode : "local",
                  cloudCapabilities.cloudEnabled ? selection.cloudAuth : undefined,
                  undefined,
                  cwd,
                  undefined,
                  {
                    decoderHarness,
                    reasoningEffort,
                    permissionMode: requestedPermissionMode ?? "auto",
                    homeDir: options.homeDir,
                    decisionSettings: options.decisionSettings,
                    trustedWorkspace,
                    onPlanApprovalRequest,
                    headless: true
                  }
                )
              },
              catch: (err) =>
                AcpProtocolError.internalError(
                  `Failed to resolve ChatSession for ACP: ${err instanceof Error ? err.message : String(err)}`
                )
            })

        if (
          options.createSession &&
          (session as unknown as { readonly planApprovalHandler?: unknown }).planApprovalHandler ===
            undefined
        ) {
          session.setPlanApprovalHandler(onPlanApprovalRequest)
        }

        if (requestedPermissionMode !== undefined) {
          session.setPermissionMode(requestedPermissionMode)
        }
        if (requestedModel !== undefined && requestedModel.trim().length > 0) {
          session.setModel(requestedModel)
        }

        const managed: ManagedAcpSession = {
          sessionId,
          session,
          cwd,
          title: "Psionic Code Session",
          updatedAt: new Date().toISOString(),
          activeAbort: undefined
        }
        sessions.set(sessionId, managed)

        return {
          sessionId,
          configOptions: buildConfigOptions(session),
          modes: buildModesState(session)
        }
      })
    )

    // 3. session/list
    yield* registerTrackedHandler(AGENT_METHODS.session_list, (rawParams) =>
      Effect.sync(() => {
        const params = asRecord(rawParams) ?? {}
        const filterCwd = typeof params["cwd"] === "string" ? params["cwd"] : undefined
        const list = [...sessions.values()]
          .filter((m) => (filterCwd ? m.cwd === filterCwd : true))
          .map((m) => ({
            sessionId: m.sessionId,
            cwd: m.cwd,
            title: m.title,
            updatedAt: m.updatedAt
          }))
        return { sessions: list }
      })
    )

    // 4. session/close & session/delete
    const handleCloseOrDelete = (rawParams: unknown): Effect.Effect<unknown, AcpError> =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
        if (!sessionId) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId"))
        }
        const managed = yield* getManagedSessionOrFail(sessionId)
        managed.activeAbort?.abort()
        try {
          managed.session.disposeLsp()
        } catch {
          // Best-effort cleanup
        }
        sessions.delete(sessionId)
        return {}
      })

    yield* registerTrackedHandler(AGENT_METHODS.session_close, handleCloseOrDelete)
    yield* registerTrackedHandler(AGENT_METHODS.session_delete, handleCloseOrDelete)

    // 5. session/set_title
    yield* registerTrackedHandler(AGENT_METHODS.session_set_title, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
        const title = typeof params["title"] === "string" ? params["title"] : ""
        if (!sessionId || !title) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId or title"))
        }
        const managed = yield* getManagedSessionOrFail(sessionId)
        managed.title = title
        managed.updatedAt = new Date().toISOString()
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: {
              sessionUpdate: "session_info_update",
              title: managed.title,
              updatedAt: managed.updatedAt
            }
          })
          .pipe(Effect.ignore)
        return { title: managed.title }
      })
    )

    // 6. session/set_mode
    yield* registerTrackedHandler(AGENT_METHODS.session_set_mode, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
        const modeId = typeof params["modeId"] === "string" ? params["modeId"] : ""
        if (!sessionId || !modeId) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId or modeId"))
        }
        const managed = yield* getManagedSessionOrFail(sessionId)
        const parsedMode = parseAgentPermissionMode(modeId)
        if (!parsedMode) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              `Invalid modeId '${modeId}'. Expected one of: ${AVAILABLE_PERMISSION_MODES.map((m) => m.id).join(", ")}`
            )
          )
        }
        managed.session.setPermissionMode(parsedMode)
        managed.updatedAt = new Date().toISOString()
        const configOptions = buildConfigOptions(managed.session)
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: {
              sessionUpdate: "current_mode_update",
              currentModeId: managed.session.getPermissionMode()
            }
          })
          .pipe(Effect.ignore)
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: {
              sessionUpdate: "config_option_update",
              configOptions
            }
          })
          .pipe(Effect.ignore)
        return { modeId: managed.session.getPermissionMode(), configOptions }
      })
    )

    // 7. session/set_config_option
    yield* registerTrackedHandler(AGENT_METHODS.session_set_config_option, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
        const configId =
          typeof params["configId"] === "string"
            ? params["configId"]
            : typeof params["id"] === "string"
              ? params["id"]
              : ""
        if (!sessionId || !configId) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId or configId"))
        }
        const managed = yield* getManagedSessionOrFail(sessionId)
        const rawValue = params["value"]

        if (configId === "model") {
          const nextModel = typeof rawValue === "string" ? rawValue.trim() : ""
          if (!nextModel) {
            return yield* Effect.fail(AcpProtocolError.invalidParams("Invalid model value"))
          }
          managed.session.setModel(nextModel)
        } else if (
          configId === "mode" ||
          configId === "permission_mode" ||
          configId === "permissionMode"
        ) {
          const parsedMode =
            typeof rawValue === "string" ? parseAgentPermissionMode(rawValue) : undefined
          if (!parsedMode) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams(`Invalid permission mode '${String(rawValue)}'`)
            )
          }
          managed.session.setPermissionMode(parsedMode)
        } else if (configId === "reasoning_effort" || configId === "effort") {
          const val = typeof rawValue === "string" ? rawValue.toLowerCase() : ""
          if (!REASONING_EFFORT_OPTIONS.includes(val as ReasoningEffortProfile)) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams(`Invalid reasoning_effort '${String(rawValue)}'`)
            )
          }
          managed.session.setReasoningEffort(val as ReasoningEffortProfile)
        } else {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(`Unknown configId '${configId}'`)
          )
        }

        managed.updatedAt = new Date().toISOString()
        const configOptions = buildConfigOptions(managed.session)
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: {
              sessionUpdate: "config_option_update",
              configOptions
            }
          })
          .pipe(Effect.ignore)
        return { configOptions }
      })
    )

    // 8. session/cancel (notification AND request support)
    const triggerCancel = (rawParams: unknown): void => {
      const params = asRecord(rawParams)
      const sessionId = typeof params?.["sessionId"] === "string" ? params["sessionId"] : undefined
      if (!sessionId) return
      const managed = sessions.get(sessionId)
      if (managed?.activeAbort) {
        managed.activeAbort.abort()
      }
    }

    const detachCancelListener = rpc.addNotificationListener((notification) => {
      if (notification.method === AGENT_METHODS.session_cancel) {
        triggerCancel(notification.params)
      }
    })
    yield* Effect.addFinalizer(() => Effect.sync(detachCancelListener))

    yield* registerTrackedHandler(AGENT_METHODS.session_cancel, (rawParams) =>
      Effect.sync(() => {
        triggerCancel(rawParams)
        return {}
      })
    )

    // 9. session/prompt (streaming updates + bidirectional session/request_permission + mid-turn cancel)
    yield* registerTrackedHandler(AGENT_METHODS.session_prompt, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
        if (!sessionId) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId"))
        }
        const managed = yield* getManagedSessionOrFail(sessionId)
        const promptText = extractPromptText(params["prompt"])
        if (promptText.length === 0) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("Prompt must contain at least one non-empty text block")
          )
        }

        const abortCtrl = new AbortController()
        managed.activeAbort = abortCtrl

        const notifyUpdate = (update: Record<string, unknown>): Effect.Effect<void> =>
          rpc
            .notify(CLIENT_METHODS.session_update, {
              sessionId,
              update
            })
            .pipe(Effect.ignore)

        const onApprovalRequest: ToolApprovalHandler = async (
          req: ToolApprovalRequest
        ): Promise<ToolApprovalDecision> => {
          if (abortCtrl.signal.aborted) return "deny"
          permSeq += 1
          const toolCallId = `perm_${permSeq}`
          const parsedInput = safeParseJsonOrRaw(req.rawArgs)
          const toolCallSummary = {
            toolCallId,
            title: `${req.toolName}(${req.summary})`,
            name: req.toolName,
            status: "pending",
            rawInput: parsedInput
          }
          try {
            const response = await Effect.runPromise(
              rpc.request(
                CLIENT_METHODS.session_request_permission,
                {
                  sessionId,
                  title: `Allow ${req.toolName}?`,
                  description: req.reason ?? req.summary,
                  toolCall: toolCallSummary,
                  subject: {
                    type: "tool_call",
                    toolCall: toolCallSummary
                  },
                  options: [
                    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                    {
                      optionId: "allow_always",
                      name: "Allow for session",
                      kind: "allow_always"
                    },
                    { optionId: "reject_once", name: "Deny", kind: "reject_once" }
                  ]
                },
                {
                  timeoutMs:
                    options.permissionRequestTimeoutMs ?? DEFAULT_PERMISSION_REQUEST_TIMEOUT_MS
                }
              )
            )
            return interpretPermissionResponse(response)
          } catch {
            // Fail-closed if client declines, disconnects, or does not implement request_permission
            return "deny"
          }
        }

        let lastUsage: Record<string, unknown> | undefined
        let turnError: string | undefined

        const runTurn = managed.session
          .streamTurn(promptText, {
            signal: abortCtrl.signal,
            fetchImpl: options.fetchImpl,
            onApprovalRequest
          })
          .pipe(
            Stream.runForEach((event: ChatTurnEvent) => {
              if (ChatTurnEvent.guards.Delta(event)) {
                return notifyUpdate({
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: event.text }
                })
              }
              if (ChatTurnEvent.guards.ReasoningDelta(event)) {
                return notifyUpdate({
                  sessionUpdate: "agent_thought_chunk",
                  content: { type: "text", text: event.text }
                })
              }
              if (ChatTurnEvent.guards.ToolCallStart(event)) {
                return notifyUpdate({
                  sessionUpdate: "tool_call",
                  toolCallId: String(event.id),
                  name: event.name,
                  title: `${event.name}(${event.summary})`,
                  status: "in_progress",
                  ...(event.rawArgs !== undefined
                    ? { rawInput: safeParseJsonOrRaw(event.rawArgs) }
                    : {})
                })
              }
              if (ChatTurnEvent.guards.ToolCallProgress(event)) {
                return notifyUpdate({
                  sessionUpdate: "tool_call_update",
                  toolCallId: String(event.id),
                  name: event.name,
                  status: "in_progress",
                  content: [
                    {
                      type: "content",
                      content: { type: "text", text: event.detail }
                    }
                  ]
                })
              }
              if (ChatTurnEvent.guards.ToolCallResult(event)) {
                return notifyUpdate({
                  sessionUpdate: "tool_call_update",
                  toolCallId: String(event.id),
                  name: event.name,
                  title: `${event.name}(${event.summary})`,
                  status: event.ok ? "completed" : "failed",
                  rawOutput: {
                    ok: event.ok,
                    preview: event.preview,
                    durationMs: event.durationMs
                  }
                })
              }
              if (ChatTurnEvent.guards.Done(event)) {
                if (event.usage) {
                  const totalTokens = event.usage.inputTokens + event.usage.outputTokens
                  lastUsage = {
                    inputTokens: event.usage.inputTokens,
                    outputTokens: event.usage.outputTokens,
                    totalTokens
                  }
                  return notifyUpdate({
                    sessionUpdate: "usage_update",
                    used: totalTokens,
                    size: resolveModelContextWindowTokens(managed.session.getEndpoint())
                  })
                }
              }
              return Effect.void
            }),
            Effect.catch((err) =>
              Effect.sync(() => {
                turnError = err.message
              })
            ),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                abortCtrl.abort()
              })
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (managed.activeAbort === abortCtrl) {
                  managed.activeAbort = undefined
                }
                managed.updatedAt = new Date().toISOString()
              })
            )
          )

        yield* runTurn

        const stopReason = abortCtrl.signal.aborted ? "cancelled" : "end_turn"
        if (turnError && !abortCtrl.signal.aborted) {
          yield* notifyUpdate({
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: "refusal",
            error: { code: -32603, message: turnError }
          })
          return yield* Effect.fail(AcpProtocolError.internalError(turnError))
        }

        const stats = managed.session.getStats()
        const usage = lastUsage ?? {
          inputTokens: stats.totalInputTokens,
          outputTokens: stats.totalOutputTokens,
          totalTokens: stats.totalInputTokens + stats.totalOutputTokens
        }

        yield* notifyUpdate({
          sessionUpdate: "state_update",
          state: "idle",
          stopReason,
          usage
        })

        return {
          stopReason,
          usage
        }
      })
    )

    return {
      rpc,
      listManagedSessionIds: () => [...sessions.keys()],
      getSession: (sessionId: string) => sessions.get(sessionId)?.session,
      close: Effect.gen(function* () {
        disposeAllSessions()
        yield* rpc.close
      })
    }
  })

export interface RunAcpServerOptions extends PsionicAcpServerOptions {
  readonly input?: NodeJS.ReadableStream | undefined
  readonly output?: Pick<NodeJS.WritableStream, "write"> | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly enableStdoutGuard?: boolean | undefined
}

/**
 * Runs Psionic Code's bidirectional ACP server over stdio until EOF or SIGINT/SIGTERM.
 */
export async function runAcpServer(options: RunAcpServerOptions = {}): Promise<number> {
  const useStdoutGuard =
    options.enableStdoutGuard !== false && options.output === undefined
  const stdoutGuard = useStdoutGuard ? installStdoutGuard() : undefined

  try {
    return await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const doneDeferred = yield* Deferred.make<number>()
          const transport = yield* makeNodeStdioServerAcpTransport({
            input: options.input,
            output: options.output,
            writeLine: stdoutGuard ? stdoutGuard.writeProtocol : undefined
          })
          const server = yield* createPsionicAcpServer(transport, {
            ...options,
            onTransportClosed: () => {
              Deferred.doneUnsafe(doneDeferred, Exit.succeed(0))
            }
          })

          const onSignal = (): void => {
            Deferred.doneUnsafe(doneDeferred, Exit.succeed(0))
          }

          if (options.installSignalHandlers !== false) {
            process.once("SIGINT", onSignal)
            process.once("SIGTERM", onSignal)
          }

          try {
            return yield* Deferred.await(doneDeferred)
          } finally {
            if (options.installSignalHandlers !== false) {
              process.removeListener("SIGINT", onSignal)
              process.removeListener("SIGTERM", onSignal)
            }
            yield* server.close.pipe(Effect.ignore)
          }
        })
      )
    )
  } finally {
    stdoutGuard?.restore()
  }
}
