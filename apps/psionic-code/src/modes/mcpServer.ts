/**
 * Layer 8 — Inverted MCP (Model Context Protocol) JSON-RPC 2.0 stdio Server Mode
 * (`psionic-code mcp serve`).
 *
 * Exposes Psionic Code's canonical workspace tools (`read`, `list`, `glob`, `grep`,
 * `env_info`, `write`, `edit`, `bash`) over MCP stdio JSON-RPC 2.0:
 *   - Dual framing: supports BOTH newline-delimited JSON-RPC AND `Content-Length` framed JSON-RPC
 *   - Methods: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`
 *   - Enforces `FileStateCache` (read-before-edit & staleness checks),
 *     secret env scrubbing, workspace trust gate, and active permission mode / rules!
 */
import crypto from "node:crypto"
import * as Effect from "effect/Effect"
import * as FiberSet from "effect/FiberSet"
import {
  evaluatePermission,
  extractBlanketDeniedToolNames,
  isFileEditToolName,
  loadPersistedPermissionRules,
  toContractPermissionMode,
  type AgentPermissionMode,
  type PermissionRule,
  type ToolApprovalHandler
} from "../chat/permissions.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import {
  FileStateCache,
  createDefaultWorkspaceTools,
  validateToolParameters,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolSandboxOptions
} from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import { installStdoutGuard, ndjsonSafeStringify } from "./headless.ts"

export const MCP_SERVER_PROTOCOL_VERSION = "2024-11-05" as const
const MAX_MCP_FRAME_BYTES = 16 * 1024 * 1024 // 16 MiB

export type McpWireFraming = "newline" | "content-length"

export interface McpJsonRpcRequest {
  readonly jsonrpc: "2.0"
  readonly id?: string | number | null | undefined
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
    readonly data?: unknown
  }
}

export interface PsionicMcpServerOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly permissionRules?: ReadonlyArray<PermissionRule> | undefined
  readonly loadSettingsPermissions?: boolean | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly managedSettingsPath?: string | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly sandbox?: WorkspaceToolSandboxOptions | undefined
  readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly fileStateCache?: FileStateCache | undefined
  readonly tools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly onApprovalRequest?: ToolApprovalHandler | undefined
  readonly sessionId?: string | undefined
  readonly runToolEffect?: (<A, E>(eff: Effect.Effect<A, E>) => Promise<A>) | undefined
}

export interface McpToolDescriptor {
  readonly name: string
  readonly description: string
  readonly inputSchema: {
    readonly type: "object"
    readonly properties: WorkspaceTool["parameters"]["properties"]
    readonly required: WorkspaceTool["parameters"]["required"]
    readonly additionalProperties?: WorkspaceTool["parameters"]["additionalProperties"] | undefined
  }
  readonly annotations: {
    readonly readOnlyHint: boolean
    readonly destructiveHint: boolean
    readonly idempotentHint: boolean
  }
}

export interface PsionicMcpServer {
  readonly handleJsonRpc: (message: unknown) => Promise<McpJsonRpcResponse | undefined>
  readonly listTools: () => ReadonlyArray<McpToolDescriptor>
  readonly getFileStateCache: () => FileStateCache
  readonly getPermissionMode: () => AgentPermissionMode
  readonly setPermissionMode: (mode: AgentPermissionMode) => void
  readonly attachStreams: (options: {
    readonly input: NodeJS.ReadableStream
    readonly output: Pick<NodeJS.WritableStream, "write">
    readonly writeRaw?: ((chunk: string) => void) | undefined
    readonly framing?: "auto" | McpWireFraming | undefined
  }) => {
    readonly done: Promise<void>
    readonly close: () => void
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function encodeMcpFrame(response: McpJsonRpcResponse, framing: McpWireFraming): string {
  const json = ndjsonSafeStringify(response)
  if (framing === "content-length") {
    const byteLength = Buffer.byteLength(json, "utf8")
    return `Content-Length: ${byteLength}\r\n\r\n${json}`
  }
  return `${json}\n`
}

function isJsonRpcId(value: unknown): value is string | number | null {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isInteger(value))
  )
}

export function createPsionicMcpServer(options: PsionicMcpServerOptions = {}): PsionicMcpServer {
  const cwd = options.cwd ?? process.cwd()
  const sessionId = options.sessionId ?? `mcp_${crypto.randomUUID()}`
  const fileStateCache = options.fileStateCache ?? new FileStateCache()
  let permissionMode: AgentPermissionMode = options.permissionMode ?? "bypassPermissions"
  const trustedWorkspace = !isWorkspaceTrustFeatureEnabled() || (options.trustWorkspace ?? false)
  const persistedRules: ReadonlyArray<PermissionRule> =
    options.loadSettingsPermissions !== false
      ? loadPersistedPermissionRules({
          cwd,
          homeDir: options.homeDir,
          trustedWorkspace: options.enforceWorkspaceTrust === false ? true : trustedWorkspace,
          managedSettingsPath: options.managedSettingsPath
        })
      : []
  const explicitRules: ReadonlyArray<PermissionRule> = options.permissionRules ?? []
  const sessionAllowRules: Array<PermissionRule> = []

  const allTools = options.tools ?? createDefaultWorkspaceTools()
  const getActiveRules = (): ReadonlyArray<PermissionRule> => [
    ...persistedRules,
    ...explicitRules,
    ...sessionAllowRules
  ]

  const getVisibleTools = (): ReadonlyArray<WorkspaceTool> => {
    const enabled = allTools.filter((t) => t.isEnabled())
    const denied = extractBlanketDeniedToolNames(
      enabled.map((t) => t.name),
      getActiveRules()
    )
    return enabled.filter((t) => !denied.has(t.name))
  }

  const listTools = (): ReadonlyArray<McpToolDescriptor> =>
    getVisibleTools().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: {
        type: "object",
        properties: tool.parameters.properties ?? {},
        required: tool.parameters.required ?? [],
        ...(tool.parameters.additionalProperties !== undefined
          ? { additionalProperties: tool.parameters.additionalProperties }
          : {})
      },
      annotations: {
        readOnlyHint: tool.readOnly === true,
        destructiveHint: tool.destructive === true,
        idempotentHint: tool.readOnly === true
      }
    }))

  const handleToolsCall = async (
    rawParams: unknown
  ): Promise<
    | { readonly ok: true; readonly result: Record<string, unknown> }
    | { readonly ok: false; readonly code: number; readonly message: string }
  > => {
    const params = asRecord(rawParams)
    const toolName = typeof params?.["name"] === "string" ? params["name"].trim() : ""
    if (!toolName) {
      return { ok: false, code: -32602, message: "Invalid params: missing tool 'name'" }
    }

    const tool = getVisibleTools().find((t) => t.name === toolName)
    if (!tool) {
      return { ok: false, code: -32602, message: `Unknown or disabled tool: '${toolName}'` }
    }

    const rawArgsValue = params?.["arguments"]
    if (rawArgsValue !== undefined && !asRecord(rawArgsValue)) {
      return {
        ok: true,
        result: {
          content: [
            {
              type: "text",
              text: `Invalid arguments for '${toolName}': expected JSON object.`
            }
          ],
          isError: true
        }
      }
    }
    const argsObj: Record<string, unknown> = asRecord(rawArgsValue) ?? {}
    const rawArgsJson = JSON.stringify(argsObj)

    const schemaValidation = validateToolParameters(tool.parameters, argsObj)
    if (!schemaValidation.ok) {
      return {
        ok: true,
        result: {
          content: [
            {
              type: "text",
              text: `Invalid arguments for '${toolName}': ${schemaValidation.error}`
            }
          ],
          isError: true
        }
      }
    }

    const toolContext: WorkspaceToolContext = {
      cwd,
      sessionId,
      agentId: "mcp-server",
      confineWorkspace: options.confineWorkspace,
      sandbox: options.sandbox,
      fileStateCache,
      scrubEnv: options.scrubEnv ?? true,
      envAllowlist: options.envAllowlist
    }

    if (tool.validateInput) {
      const customValidation = tool.validateInput(argsObj, toolContext)
      if (!customValidation.ok) {
        return {
          ok: true,
          result: {
            content: [
              {
                type: "text",
                text: `Validation error for '${toolName}': ${customValidation.error}`
              }
            ],
            isError: true
          }
        }
      }
    }

    // Enforce permission mode and rules
    const isReadOnly = tool.isReadOnly(argsObj)
    const permDecision = evaluatePermission({
      toolName,
      isReadOnly,
      isFileEdit: isFileEditToolName(toolName),
      mode: toContractPermissionMode(permissionMode),
      rules: getActiveRules(),
      rawArgs: rawArgsJson,
      input: argsObj
    })

    const formatPermissionReason = (): string => {
      const r = permDecision.reason
      switch (r._tag) {
        case "Rule":
          return `rule [${r.rule.source}] ${r.rule.behavior} ${r.rule.toolName}${r.rule.pattern ? `(${r.rule.pattern})` : ""}`
        case "Mode":
          return `permission mode '${r.mode}'`
        case "SafetyCheck":
          return `safety check: ${r.check}`
        case "Other":
          return r.detail
        default:
          return r._tag
      }
    }

    if (permDecision.behavior === "deny") {
      return {
        ok: true,
        result: {
          content: [
            {
              type: "text",
              text: `Permission denied for '${toolName}' (mode: ${permissionMode}): ${formatPermissionReason()}`
            }
          ],
          isError: true
        }
      }
    }

    if (permDecision.behavior === "ask") {
      if (!options.onApprovalRequest) {
        return {
          ok: true,
          result: {
            content: [
              {
                type: "text",
                text: `Permission required for '${toolName}' (mode: ${permissionMode}): ${formatPermissionReason()}. Non-interactive MCP server denied execution.`
              }
            ],
            isError: true
          }
        }
      }
      const approval = await options.onApprovalRequest({
        toolName,
        summary: tool.summarizeArgs(rawArgsJson),
        rawArgs: rawArgsJson,
        reason: formatPermissionReason()
      })
      if (approval === "deny") {
        return {
          ok: true,
          result: {
            content: [
              {
                type: "text",
                text: `Permission denied by approver for '${toolName}'.`
              }
            ],
            isError: true
          }
        }
      }
      if (approval === "allow-session") {
        sessionAllowRules.push({
          toolName,
          behavior: "allow",
          source: "session"
        })
      }
    }

    try {
      if (!options.runToolEffect) {
        throw new Error(
          "createPsionicMcpServer requires options.runToolEffect (supplied automatically by runMcpStdioServerEffect)."
        )
      }
      const output = await options.runToolEffect(tool.executeRaw(rawArgsJson, toolContext))
      return {
        ok: true,
        result: {
          content: [{ type: "text", text: output.content }],
          isError: !output.ok
        }
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        ok: true,
        result: {
          content: [{ type: "text", text: `Tool '${toolName}' failed: ${detail}` }],
          isError: true
        }
      }
    }
  }

  const handleJsonRpc = async (rawMessage: unknown): Promise<McpJsonRpcResponse | undefined> => {
    const rec = asRecord(rawMessage)
    if (!rec || rec["jsonrpc"] !== "2.0" || typeof rec["method"] !== "string") {
      const id = rec && isJsonRpcId(rec["id"]) ? rec["id"] : null
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" }
      }
    }

    const method = rec["method"]
    const hasId = "id" in rec && rec["id"] !== undefined
    const id = hasId ? (isJsonRpcId(rec["id"]) ? rec["id"] : null) : undefined
    const params = rec["params"]

    // Notifications do not receive responses
    if (!hasId) {
      return undefined
    }

    if (method === "initialize") {
      const p = asRecord(params)
      const requestedVersion =
        typeof p?.["protocolVersion"] === "string" && p["protocolVersion"].trim().length > 0
          ? p["protocolVersion"].trim()
          : MCP_SERVER_PROTOCOL_VERSION
      return {
        jsonrpc: "2.0",
        id: id!,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: {}
          },
          serverInfo: {
            name: "psionic-code",
            version: PSIONIC_CODE_VERSION
          }
        }
      }
    }

    if (method === "ping") {
      return {
        jsonrpc: "2.0",
        id: id!,
        result: {}
      }
    }

    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: id!,
        result: {
          tools: listTools()
        }
      }
    }

    if (method === "tools/call") {
      const callOutcome = await handleToolsCall(params)
      if (!callOutcome.ok) {
        return {
          jsonrpc: "2.0",
          id: id!,
          error: { code: callOutcome.code, message: callOutcome.message }
        }
      }
      return {
        jsonrpc: "2.0",
        id: id!,
        result: callOutcome.result
      }
    }

    if (method === "notifications/initialized") {
      return {
        jsonrpc: "2.0",
        id: id!,
        result: {}
      }
    }

    return {
      jsonrpc: "2.0",
      id: id!,
      error: { code: -32601, message: `Method not found: ${method}` }
    }
  }

  const attachStreams = (streamOpts: {
    readonly input: NodeJS.ReadableStream
    readonly output: Pick<NodeJS.WritableStream, "write">
    readonly writeRaw?: ((chunk: string) => void) | undefined
    readonly framing?: "auto" | McpWireFraming | undefined
  }): { readonly done: Promise<void>; readonly close: () => void } => {
    const { input, output } = streamOpts
    const configuredFraming = streamOpts.framing ?? "auto"
    const writeOut = streamOpts.writeRaw ?? ((chunk: string) => output.write(chunk))

    let buffer: Buffer = Buffer.alloc(0)
    let closed = false
    let processingChain: Promise<void> = Promise.resolve()
    let resolveDone: (() => void) | undefined
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve
    })

    const sendResponse = (response: McpJsonRpcResponse, detectedFraming: McpWireFraming): void => {
      if (closed) return
      const effectiveFraming: McpWireFraming =
        configuredFraming === "auto" ? detectedFraming : configuredFraming
      writeOut(encodeMcpFrame(response, effectiveFraming))
    }

    const enqueueRawMessage = (rawText: string, detectedFraming: McpWireFraming): void => {
      processingChain = processingChain.then(async () => {
        if (closed) return
        let parsed: unknown
        try {
          parsed = JSON.parse(rawText)
        } catch (err) {
          sendResponse(
            {
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32700,
                message: `Parse error: ${err instanceof Error ? err.message : String(err)}`
              }
            },
            detectedFraming
          )
          return
        }
        const response = await handleJsonRpc(parsed)
        if (response !== undefined) {
          sendResponse(response, detectedFraming)
        }
      })
    }

    const drainBuffer = (): void => {
      while (buffer.byteLength > 0 && !closed) {
        // Strip leading blank lines / CR / LF before checking framing
        let lead = 0
        while (
          lead < buffer.byteLength &&
          (buffer[lead] === 0x0a ||
            buffer[lead] === 0x0d ||
            buffer[lead] === 0x20 ||
            buffer[lead] === 0x09)
        ) {
          lead += 1
        }
        if (lead > 0) {
          buffer = buffer.subarray(lead)
        }
        if (buffer.byteLength === 0) break

        // Check for Content-Length framed header (`Content-Length: N\r\n\r\n` or `\n\n`)
        const prefixAscii = buffer.subarray(0, Math.min(32, buffer.byteLength)).toString("latin1")
        if (/^content-length\s*:/i.test(prefixAscii)) {
          let sepIdx = buffer.indexOf("\r\n\r\n")
          let sepLen = 4
          if (sepIdx === -1) {
            sepIdx = buffer.indexOf("\n\n")
            sepLen = 2
          }
          if (sepIdx === -1) {
            if (buffer.byteLength > 16_384) {
              buffer = Buffer.alloc(0)
              sendResponse(
                {
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32600, message: "MCP header block exceeded maximum size" }
                },
                "content-length"
              )
            }
            return
          }
          const headerText = buffer.subarray(0, sepIdx).toString("latin1")
          const clMatch = /^content-length\s*:\s*(\d+)\s*$/im.exec(headerText)
          if (!clMatch || !clMatch[1]) {
            buffer = buffer.subarray(sepIdx + sepLen)
            sendResponse(
              {
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: "Missing or invalid Content-Length header" }
              },
              "content-length"
            )
            continue
          }
          const contentLength = Number.parseInt(clMatch[1], 10)
          if (
            !Number.isFinite(contentLength) ||
            contentLength < 0 ||
            contentLength > MAX_MCP_FRAME_BYTES
          ) {
            buffer = Buffer.alloc(0)
            sendResponse(
              {
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: `Invalid Content-Length: ${contentLength}` }
              },
              "content-length"
            )
            return
          }
          const bodyStart = sepIdx + sepLen
          if (buffer.byteLength < bodyStart + contentLength) {
            return
          }
          const bodyText = buffer.subarray(bodyStart, bodyStart + contentLength).toString("utf8")
          buffer = buffer.subarray(bodyStart + contentLength)
          enqueueRawMessage(bodyText, "content-length")
          continue
        }

        // Otherwise newline-delimited JSON-RPC
        const nlIdx = buffer.indexOf(0x0a)
        if (nlIdx === -1) {
          if (buffer.byteLength > MAX_MCP_FRAME_BYTES) {
            buffer = Buffer.alloc(0)
            sendResponse(
              {
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: "Incoming MCP line exceeded max frame bytes" }
              },
              "newline"
            )
          }
          return
        }
        const lineText = buffer.subarray(0, nlIdx).toString("utf8").replace(/\r$/, "").trim()
        buffer = buffer.subarray(nlIdx + 1)
        if (lineText.length > 0) {
          enqueueRawMessage(lineText, "newline")
        }
      }
    }

    const finish = (): void => {
      if (closed) return
      if (buffer.byteLength > 0) {
        const tail = buffer.toString("utf8").trim()
        buffer = Buffer.alloc(0)
        if (tail.length > 0 && tail.startsWith("{")) {
          enqueueRawMessage(tail, "newline")
        }
      }
      void processingChain.finally(() => {
        closed = true
        cleanupListeners()
        resolveDone?.()
      })
    }

    const onData = (chunk: Buffer | string): void => {
      if (closed) return
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk
      if (buf.byteLength === 0) return
      buffer = buffer.byteLength === 0 ? Buffer.from(buf) : Buffer.concat([buffer, buf])
      drainBuffer()
    }

    const onEnd = (): void => {
      finish()
    }

    const onError = (): void => {
      finish()
    }

    const cleanupListeners = (): void => {
      input.removeListener("data", onData)
      input.removeListener("end", onEnd)
      input.removeListener("close", onEnd)
      input.removeListener("error", onError)
    }

    const close = (): void => {
      if (closed) return
      closed = true
      cleanupListeners()
      resolveDone?.()
    }

    input.on("data", onData)
    input.once("end", onEnd)
    input.once("close", onEnd)
    input.once("error", onError)
    ;(input as Partial<NodeJS.ReadStream>).resume?.()

    return { done, close }
  }

  return {
    handleJsonRpc,
    listTools,
    getFileStateCache: () => fileStateCache,
    getPermissionMode: () => permissionMode,
    setPermissionMode: (mode: AgentPermissionMode) => {
      permissionMode = mode
    },
    attachStreams
  }
}

export interface RunMcpStdioServerOptions extends PsionicMcpServerOptions {
  readonly input?: NodeJS.ReadableStream | undefined
  readonly output?: Pick<NodeJS.WritableStream, "write"> | undefined
  readonly framing?: "auto" | McpWireFraming | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly enableStdoutGuard?: boolean | undefined
}

/**
 * Runs Psionic Code as an MCP stdio JSON-RPC 2.0 server (`psionic-code mcp serve`)
 * until stdin reaches EOF or SIGINT/SIGTERM arrives.
 */
export const runMcpStdioServerEffect = (
  options: RunMcpStdioServerOptions = {}
): Effect.Effect<number> =>
  Effect.scoped(
    Effect.gen(function* () {
      const runToolEffect = yield* FiberSet.makeRuntimePromise<never>()
      return yield* Effect.promise(() =>
        runMcpStdioServer({
          ...options,
          runToolEffect
        })
      )
    })
  )

export async function runMcpStdioServer(options: RunMcpStdioServerOptions = {}): Promise<number> {
  const effectiveCwd = options.cwd ?? process.cwd()
  const trustGate = await resolveWorkspaceTrustGate(effectiveCwd, {
    homeDir: options.homeDir,
    trustWorkspaceFlag: options.trustWorkspace,
    headless: true
  })
  const trustedWorkspace = options.enforceWorkspaceTrust === false ? true : trustGate.trusted

  const useStdoutGuard = options.enableStdoutGuard !== false && options.output === undefined
  const stdoutGuard = useStdoutGuard ? installStdoutGuard() : undefined

  try {
    const server = createPsionicMcpServer({
      ...options,
      cwd: effectiveCwd,
      trustWorkspace: trustedWorkspace
    })

    const handle = server.attachStreams({
      input: options.input ?? process.stdin,
      output: options.output ?? process.stdout,
      writeRaw: stdoutGuard ? stdoutGuard.writeProtocol : undefined,
      framing: options.framing ?? "auto"
    })

    const onSignal = (): void => {
      handle.close()
    }
    if (options.installSignalHandlers !== false) {
      process.once("SIGINT", onSignal)
      process.once("SIGTERM", onSignal)
    }

    try {
      await handle.done
      return 0
    } finally {
      if (options.installSignalHandlers !== false) {
        process.removeListener("SIGINT", onSignal)
        process.removeListener("SIGTERM", onSignal)
      }
      handle.close()
    }
  } finally {
    stdoutGuard?.restore()
  }
}
