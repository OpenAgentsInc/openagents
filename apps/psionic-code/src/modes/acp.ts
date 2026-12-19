/**
 * Layer 8 — Stateless `@openagentsinc/effect-acp` v1/v2 Stdio Adapter (`psionic-code acp`)
 * driving `ServerConnection.resolve({ autostart: false })` + `PsionicClient` (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/cli/src/acp/service.ts`, MIT), preserving
 * Zed / Neovim / JetBrains editor compatibility per `11-intentional-exclusions-and-simplifications.md` §3.1.
 */
import crypto from "node:crypto"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import {
  ServerConnection,
  type PsionicClientError
} from "@openagentsinc/agent/client/index.ts"
import type {
  ApprovalRequestSnapshot,
  SessionSummaryInfo
} from "@openagentsinc/agent/protocol/index.ts"
import {
  ACP_V1_VERSION,
  ACP_V2_VERSION,
  AGENT_METHODS,
  CLIENT_METHODS,
  AcpProtocolError,
  makeAcpRpcConnection,
  negotiateProtocolVersion,
  notifyAcpSkillsChanged,
  registerAcpSkillsHandlers,
  type AcpError,
  type AcpRpcConnection,
  type AcpTransport
} from "@openagentsinc/effect-acp"
import { makeSkillsRegistryService } from "@openagentsinc/agent/skills/index.ts"
import type { DecisionGateSettings } from "../chat/decisionGate.ts"
import { acquireLocalPsionicParentBinding } from "../chat/localPsionic.ts"
import {
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type ToolApprovalDecision
} from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import { ChatTurnEvent, type ExecutionMode } from "../chat/provider.ts"
import type { ChatSession } from "../chat/session.ts"
import { makeChatSessionDriver } from "../daemon/sessionDriver.ts"
import { getCuratedBundledSkills } from "../skills/discovery.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  makeNodeStdioServerAcpTransport,
  type NodeStdioServerAcpTransportOptions
} from "./acpStdioTransport.ts"
import { parseTodoWriteArgsToAcpPlanEntries } from "../tui/todoOverlay.ts"
import { installStdoutGuard } from "./streamJsonProtocol.ts"

export { makeNodeStdioServerAcpTransport, type NodeStdioServerAcpTransportOptions }

const DEFAULT_PERMISSION_REQUEST_TIMEOUT_MS = 60_000

const AVAILABLE_PERMISSION_MODES: ReadonlyArray<{
  readonly id: AgentPermissionMode
  readonly name: string
  readonly description: string
}> = [
  { id: "auto", name: "Auto", description: "Automatically run workspace tools" },
  { id: "ask", name: "Ask", description: "Prompt before mutating tools or shell commands" },
  { id: "manual", name: "Manual", description: "Prompt before mutating tools or shell commands" },
  { id: "acceptEdits", name: "Accept Edits", description: "Auto-approve file edits; prompt for shell commands" },
  { id: "dontAsk", name: "Don't Ask", description: "Deny unapproved mutating tools" },
  { id: "bypassPermissions", name: "Bypass Permissions", description: "Skip mode prompts" }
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
    if (block["type"] === "text" && typeof block["text"] === "string") {
      parts.push(block["text"])
    } else if (block["type"] === "resource") {
      const inner = asRecord(block["resource"])
      if (inner && typeof inner["text"] === "string") parts.push(inner["text"])
      else if (inner && typeof inner["uri"] === "string") parts.push(inner["uri"])
    } else if (block["type"] === "resource_link") {
      const text =
        (typeof block["name"] === "string" && block["name"]) ||
        (typeof block["uri"] === "string" ? block["uri"] : "")
      if (text) parts.push(text)
    }
  }
  return parts.join("\n").trim()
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

function interpretPermissionResponse(raw: unknown): ToolApprovalDecision {
  const rec = asRecord(raw)
  if (!rec) return "deny"
  const outcomeObj = asRecord(rec["outcome"])
  if (outcomeObj) {
    if (outcomeObj["outcome"] === "cancelled") return "deny"
    if (outcomeObj["outcome"] === "selected" && typeof outcomeObj["optionId"] === "string") {
      return mapPermissionOptionId(outcomeObj["optionId"])
    }
  }
  if (typeof rec["optionId"] === "string") return mapPermissionOptionId(rec["optionId"])
  if (typeof rec["decision"] === "string") return mapPermissionOptionId(rec["decision"])
  if (typeof rec["approved"] === "boolean") return rec["approved"] ? "allow" : "deny"
  if (typeof rec["allow"] === "boolean") return rec["allow"] ? "allow" : "deny"
  return "deny"
}

function buildConfigOptions(summary: SessionSummaryInfo): ReadonlyArray<Record<string, unknown>> {
  const modelIds = new Set<string>([summary.model, ...(summary.availableModels ?? [])])
  return [
    {
      id: "model",
      configId: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: summary.model,
      options: [...modelIds].map((id) => ({ value: id, name: id }))
    },
    {
      id: "mode",
      configId: "mode",
      name: "Permission Mode",
      category: "mode",
      type: "select",
      currentValue: summary.permissionMode,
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
      currentValue: summary.reasoningEffort ?? "medium",
      options: REASONING_EFFORT_OPTIONS.map((level) => ({ value: level, name: level }))
    }
  ]
}

function buildModesState(summary: SessionSummaryInfo): Record<string, unknown> {
  return {
    currentModeId: summary.permissionMode,
    availableModes: AVAILABLE_PERMISSION_MODES.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description
    }))
  }
}

function mapClientErrorToAcp(err: PsionicClientError): AcpError {
  if (err._tag === "SessionNotFoundError" || err._tag === "ApprovalNotFoundError") {
    return AcpProtocolError.resourceNotFound(err.message)
  }
  if (err._tag === "InvalidRequestError") {
    return AcpProtocolError.invalidParams(err.message)
  }
  return AcpProtocolError.internalError(err.message)
}

export interface PsionicAcpServerOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly configDir?: string | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly managedSettingsPath?: string | null | undefined
  readonly skillsDebounceMs?: number | undefined
  readonly watchSkillsFs?: boolean | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly decisionSettings?: Partial<DecisionGateSettings> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly server?: string | undefined
  readonly token?: string | undefined
  readonly standalone?: boolean | undefined
  readonly serviceFile?: string | undefined
  readonly permissionRequestTimeoutMs?: number | undefined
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
    const defaultCwd = options.cwd ?? process.cwd()
    const forceStandalone =
      options.standalone ?? Boolean(options.createSession || options.fetchImpl)

    const driver = makeChatSessionDriver({
      homeDir: options.homeDir,
      mode: options.mode,
      baseUrl: options.baseUrl,
      model: options.model,
      apiKey: options.apiKey,
      systemPrompt: options.systemPrompt,
      reasoningEffort: options.reasoningEffort,
      permissionMode: options.permissionMode,
      trustWorkspace: options.trustWorkspace,
      enforceWorkspaceTrust: options.enforceWorkspaceTrust,
      decisionSettings: options.decisionSettings,
      fetchImpl: options.fetchImpl,
      sessionFactory: options.createSession
        ? ({ cwd, input }) =>
            options.createSession!({
              cwd,
              systemPrompt: input.systemPrompt,
              model: input.model,
              permissionMode: input.permissionMode
            })
        : undefined
    })

    const connection = yield* ServerConnection.resolve({
      autostart: false,
      server: options.server,
      token: options.token,
      standalone: forceStandalone,
      serviceFile: options.serviceFile,
      directory: defaultCwd,
      version: PSIONIC_CODE_VERSION,
      serverOptions: { driver }
    }).pipe(Effect.orDie)

    const releaseParentBinding =
      "fetchHandle" in connection && connection.fetchHandle !== undefined
        ? acquireLocalPsionicParentBinding()
        : undefined

    const client = connection.client
    const trackedSessionIds = new Set<string>()
    const activeTurnAborts = new Map<string, AbortController>()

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
              if (rec["id"] !== undefined && rec["id"] !== null && ("result" in rec || "error" in rec)) {
                respondedRequestCount += 1
                notifyIfDrained()
              }
            })
          )
        )
    }

    const skillsService = yield* makeSkillsRegistryService({
      defaultCwd,
      homeDir: options.homeDir,
      configDir: options.configDir,
      adminSkillsDir: options.adminSkillsDir,
      managedSettingsPath: options.managedSettingsPath,
      debounceMs: options.skillsDebounceMs,
      watchFs: options.watchSkillsFs,
      includeBundled: true,
      bundledSkills: getCuratedBundledSkills()
    })

    const rpc = yield* makeAcpRpcConnection(trackedTransport, {
      defaultTimeoutMs: options.permissionRequestTimeoutMs ?? DEFAULT_PERMISSION_REQUEST_TIMEOUT_MS,
      onTransportClosed: () =>
        skillsService.dispose.pipe(
          Effect.andThen(
            Effect.sync(() => {
              transportClosed = true
              notifyIfDrained()
            })
          )
        )
    })

    yield* skillsService.changes.pipe(
      Stream.runForEach((ev) =>
        transportClosed ? Effect.void : notifyAcpSkillsChanged(rpc, ev).pipe(Effect.ignore)
      ),
      Effect.forkScoped
    )

    const cleanupSessions = Effect.gen(function* () {
      yield* skillsService.dispose.pipe(Effect.ignore)
      releaseParentBinding?.()
      for (const id of [...trackedSessionIds]) {
        activeTurnAborts.get(id)?.abort()
        yield* client.removeSession(id).pipe(Effect.ignore)
      }
      trackedSessionIds.clear()
      activeTurnAborts.clear()
    })
    yield* Effect.addFinalizer(() => cleanupSessions)

    yield* registerAcpSkillsHandlers(rpc, {
      list: (input) =>
        skillsService.listSkills({
          cwd: input.cwd && input.cwd.trim().length > 0 ? input.cwd : defaultCwd,
          forceReload: input.forceReload,
          extraRoots: input.extraRoots,
          includeDisabled: input.includeDisabled
        }),
      writeConfig: (input) =>
        skillsService
          .writeConfigRule({
            cwd: input.cwd && input.cwd.trim().length > 0 ? input.cwd : defaultCwd,
            scope: input.scope,
            rule: input.rule
          })
          .pipe(Effect.mapError((err) => AcpProtocolError.invalidParams(err.message))),
      setExtraRoots: (input) =>
        skillsService.setExtraRoots({
          cwd: input.cwd && input.cwd.trim().length > 0 ? input.cwd : defaultCwd,
          roots: input.roots
        })
    })

    yield* rpc.registerRequestHandler(AGENT_METHODS.initialize, (rawParams) =>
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
        const impl = { name: "psionic-code", version: PSIONIC_CODE_VERSION, title: "Psionic Code" }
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

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_new, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const cwd =
          typeof params["cwd"] === "string" && params["cwd"].trim().length > 0
            ? params["cwd"]
            : defaultCwd
        const explicitSystemPrompt =
          typeof params["systemPrompt"] === "string" ? params["systemPrompt"] : options.systemPrompt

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

        const sessionID = `acp_${crypto.randomUUID()}`
        const created = yield* client
          .createSession({
            sessionID,
            cwd,
            systemPrompt: explicitSystemPrompt,
            model: requestedModel,
            permissionMode: requestedPermissionMode ?? "auto",
            title: "Psionic Code Session"
          })
          .pipe(Effect.mapError(mapClientErrorToAcp))

        trackedSessionIds.add(created.id)
        return {
          sessionId: created.id,
          configOptions: buildConfigOptions(created),
          modes: buildModesState(created)
        }
      })
    )

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_list, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const filterCwd = typeof params["cwd"] === "string" ? params["cwd"] : undefined
        const listed = yield* client
          .listSessions({ directory: filterCwd })
          .pipe(Effect.mapError(mapClientErrorToAcp))
        return {
          sessions: listed
            .filter((s) => trackedSessionIds.has(s.id))
            .map((s) => ({
              sessionId: s.id,
              cwd: s.cwd,
              title: s.title,
              updatedAt: s.updatedAt
            }))
        }
      })
    )

    const closeOrDelete = (rawParams: unknown): Effect.Effect<unknown, AcpError> =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
        if (!sessionId) return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId"))
        activeTurnAborts.get(sessionId)?.abort()
        activeTurnAborts.delete(sessionId)
        trackedSessionIds.delete(sessionId)
        yield* client.removeSession(sessionId).pipe(Effect.mapError(mapClientErrorToAcp))
        return {}
      })

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_close, closeOrDelete)
    yield* rpc.registerRequestHandler(AGENT_METHODS.session_delete, closeOrDelete)

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_set_title, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
        const title = typeof params["title"] === "string" ? params["title"] : ""
        if (!sessionId || !title) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId or title"))
        }
        const updated = yield* client
          .configureSession(sessionId, { title })
          .pipe(Effect.mapError(mapClientErrorToAcp))
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: {
              sessionUpdate: "session_info_update",
              title: updated.title,
              updatedAt: updated.updatedAt
            }
          })
          .pipe(Effect.ignore)
        return { title: updated.title }
      })
    )

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_set_mode, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
        const modeId = typeof params["modeId"] === "string" ? params["modeId"] : ""
        if (!sessionId || !modeId) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId or modeId"))
        }
        const parsedMode = parseAgentPermissionMode(modeId)
        if (!parsedMode) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              `Invalid modeId '${modeId}'. Expected one of: ${AVAILABLE_PERMISSION_MODES.map((m) => m.id).join(", ")}`
            )
          )
        }
        const updated = yield* client
          .configureSession(sessionId, { permissionMode: parsedMode })
          .pipe(Effect.mapError(mapClientErrorToAcp))
        const configOptions = buildConfigOptions(updated)
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: { sessionUpdate: "current_mode_update", currentModeId: updated.permissionMode }
          })
          .pipe(Effect.ignore)
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: { sessionUpdate: "config_option_update", configOptions }
          })
          .pipe(Effect.ignore)
        return { modeId: updated.permissionMode, configOptions }
      })
    )

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_set_config_option, (rawParams) =>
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
        const rawValue = params["value"]
        let patch: { model?: string; permissionMode?: string; reasoningEffort?: string }
        if (configId === "model") {
          const nextModel = typeof rawValue === "string" ? rawValue.trim() : ""
          if (!nextModel) return yield* Effect.fail(AcpProtocolError.invalidParams("Invalid model value"))
          patch = { model: nextModel }
        } else if (configId === "mode" || configId === "permission_mode" || configId === "permissionMode") {
          const parsedMode = typeof rawValue === "string" ? parseAgentPermissionMode(rawValue) : undefined
          if (!parsedMode) {
            return yield* Effect.fail(AcpProtocolError.invalidParams(`Invalid permission mode '${String(rawValue)}'`))
          }
          patch = { permissionMode: parsedMode }
        } else if (configId === "reasoning_effort" || configId === "effort") {
          const val = typeof rawValue === "string" ? rawValue.toLowerCase() : ""
          if (!REASONING_EFFORT_OPTIONS.includes(val as ReasoningEffortProfile)) {
            return yield* Effect.fail(AcpProtocolError.invalidParams(`Invalid reasoning_effort '${String(rawValue)}'`))
          }
          patch = { reasoningEffort: val }
        } else {
          return yield* Effect.fail(AcpProtocolError.invalidParams(`Unknown configId '${configId}'`))
        }

        const updated = yield* client
          .configureSession(sessionId, patch)
          .pipe(Effect.mapError(mapClientErrorToAcp))
        const configOptions = buildConfigOptions(updated)
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: { sessionUpdate: "config_option_update", configOptions }
          })
          .pipe(Effect.ignore)
        return { configOptions }
      })
    )

    const triggerCancel = (rawParams: unknown): void => {
      const params = asRecord(rawParams)
      const sessionId = typeof params?.["sessionId"] === "string" ? params["sessionId"] : undefined
      if (!sessionId) return
      activeTurnAborts.get(sessionId)?.abort()
      Effect.runFork(client.abort(sessionId, { reason: "user", stopSession: false }).pipe(Effect.ignore))
    }

    const detachCancelListener = rpc.addNotificationListener((notification) => {
      if (notification.method === AGENT_METHODS.session_cancel) {
        triggerCancel(notification.params)
      }
    })
    yield* Effect.addFinalizer(() => Effect.sync(detachCancelListener))

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_cancel, (rawParams) =>
      Effect.sync(() => {
        triggerCancel(rawParams)
        return {}
      })
    )

    const forwardApprovalToClient = (
      sessionId: string,
      approval: ApprovalRequestSnapshot
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const toolCallSummary = {
          toolCallId: approval.approvalID,
          title: `${approval.toolName}(${approval.summary})`,
          name: approval.toolName,
          status: "pending",
          rawInput: safeParseJsonOrRaw(approval.rawArgs)
        }
        const permResult = yield* rpc
          .request(
            CLIENT_METHODS.session_request_permission,
            {
              sessionId,
              title: `Allow ${approval.toolName}?`,
              description: approval.reason ?? approval.summary,
              toolCall: toolCallSummary,
              subject: { type: "tool_call", toolCall: toolCallSummary },
              options: [
                { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                { optionId: "allow_always", name: "Allow for session", kind: "allow_always" },
                { optionId: "reject_once", name: "Deny", kind: "reject_once" }
              ]
            },
            {
              timeoutMs: options.permissionRequestTimeoutMs ?? DEFAULT_PERMISSION_REQUEST_TIMEOUT_MS
            }
          )
          .pipe(Effect.option)

        const decision = permResult._tag === "Some" ? interpretPermissionResponse(permResult.value) : "deny"
        const rec = permResult._tag === "Some" ? asRecord(permResult.value) : undefined
        const feedback =
          typeof rec?.["feedback"] === "string" && rec["feedback"].trim().length > 0
            ? rec["feedback"].trim()
            : undefined

        yield* client
          .settleApproval(sessionId, approval.approvalID, {
            decision,
            source: "acp",
            ...(feedback ? { feedback } : {})
          })
          .pipe(Effect.ignore)
      })

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_prompt, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
        if (!sessionId) return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId"))
        const promptText = extractPromptText(params["prompt"])
        if (!promptText) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("Prompt must contain at least one non-empty text block")
          )
        }

        const before = yield* client.getSession(sessionId).pipe(Effect.mapError(mapClientErrorToAcp))
        const turnCancelCtrl = new AbortController()
        const logStopCtrl = new AbortController()
        activeTurnAborts.set(sessionId, turnCancelCtrl)

        const notifyUpdate = (update: Record<string, unknown>): Effect.Effect<void> =>
          rpc.notify(CLIENT_METHODS.session_update, { sessionId, update }).pipe(Effect.ignore)

        const toolRawArgsById = new Map<string, string>()
        const emittedPlanCallIds = new Set<string>()
        let lastUsage: Record<string, unknown> | undefined
        let turnError: string | undefined
        let wasAborted = false

        yield* client
          .prompt(sessionId, { prompt: promptText })
          .pipe(Effect.mapError(mapClientErrorToAcp))

        yield* client
          .followSessionLog(sessionId, {
            afterSeq: before.latestSeq,
            follow: true,
            signal: logStopCtrl.signal
          })
          .pipe(
            Stream.runForEach((entry) => {
              if (entry.type === "approval_required" && entry.approval) {
                if (turnCancelCtrl.signal.aborted) {
                  return client
                    .settleApproval(sessionId, entry.approval.approvalID, {
                      decision: "deny",
                      source: "acp-cancel"
                    })
                    .pipe(Effect.ignore)
                }
                return forwardApprovalToClient(sessionId, entry.approval)
              }
              if (entry.type === "turn_event" && entry.event !== undefined) {
                const event = entry.event as ChatTurnEvent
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
                  const callId = String(event.id)
                  if (event.rawArgs !== undefined) {
                    toolRawArgsById.set(callId, event.rawArgs)
                  }
                  const startEffect = notifyUpdate({
                    sessionUpdate: "tool_call",
                    toolCallId: callId,
                    name: event.name,
                    title: `${event.name}(${event.summary})`,
                    status: "in_progress",
                    ...(event.rawArgs !== undefined ? { rawInput: safeParseJsonOrRaw(event.rawArgs) } : {})
                  })
                  if (event.name === "todowrite") {
                    const entries = parseTodoWriteArgsToAcpPlanEntries(event.rawArgs)
                    if (entries !== undefined) {
                      emittedPlanCallIds.add(callId)
                      return Effect.andThen(
                        startEffect,
                        notifyUpdate({ sessionUpdate: "plan", entries })
                      )
                    }
                  }
                  return startEffect
                }
                if (ChatTurnEvent.guards.ToolCallProgress(event)) {
                  return notifyUpdate({
                    sessionUpdate: "tool_call_update",
                    toolCallId: String(event.id),
                    name: event.name,
                    status: "in_progress",
                    content: [{ type: "content", content: { type: "text", text: event.detail } }]
                  })
                }
                if (ChatTurnEvent.guards.ToolCallResult(event)) {
                  const callId = String(event.id)
                  const resultEffect = notifyUpdate({
                    sessionUpdate: "tool_call_update",
                    toolCallId: callId,
                    name: event.name,
                    title: `${event.name}(${event.summary})`,
                    status: event.ok ? "completed" : "failed",
                    rawOutput: { ok: event.ok, preview: event.preview, durationMs: event.durationMs }
                  })
                  if (event.name === "todowrite" && event.ok && !emittedPlanCallIds.has(callId)) {
                    const entries = parseTodoWriteArgsToAcpPlanEntries(toolRawArgsById.get(callId))
                    if (entries !== undefined) {
                      emittedPlanCallIds.add(callId)
                      return Effect.andThen(
                        resultEffect,
                        notifyUpdate({ sessionUpdate: "plan", entries })
                      )
                    }
                  }
                  return resultEffect
                }
                if (ChatTurnEvent.guards.Done(event) && event.usage) {
                  const totalTokens = event.usage.inputTokens + event.usage.outputTokens
                  lastUsage = {
                    inputTokens: event.usage.inputTokens,
                    outputTokens: event.usage.outputTokens,
                    totalTokens
                  }
                  return notifyUpdate({
                    sessionUpdate: "usage_update",
                    used: totalTokens,
                    size: before.contextWindowTokens ?? 32_768
                  })
                }
                return Effect.void
              }
              if (entry.type === "turn_aborted") {
                wasAborted = true
                logStopCtrl.abort()
                return Effect.void
              }
              if (entry.type === "turn_error") {
                turnError = entry.error ?? "ACP turn failed"
                logStopCtrl.abort()
                return Effect.void
              }
              if (entry.type === "turn_complete") {
                logStopCtrl.abort()
                return Effect.void
              }
              return Effect.void
            }),
            Effect.ignore,
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                turnCancelCtrl.abort()
                logStopCtrl.abort()
              }).pipe(
                Effect.andThen(client.abort(sessionId, { reason: "user", stopSession: false })),
                Effect.ignore
              )
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (activeTurnAborts.get(sessionId) === turnCancelCtrl) {
                  activeTurnAborts.delete(sessionId)
                }
              })
            )
          )

        const cancelled = wasAborted || turnCancelCtrl.signal.aborted
        if (turnError && !cancelled) {
          yield* notifyUpdate({
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: "refusal",
            error: { code: -32603, message: turnError }
          })
          return yield* Effect.fail(AcpProtocolError.internalError(turnError))
        }

        const after = yield* client.getSession(sessionId).pipe(Effect.option)
        const usage =
          lastUsage ??
          (after._tag === "Some"
            ? {
                inputTokens: after.value.totalInputTokens,
                outputTokens: after.value.totalOutputTokens,
                totalTokens: after.value.totalInputTokens + after.value.totalOutputTokens
              }
            : { inputTokens: 0, outputTokens: 0, totalTokens: 0 })

        const stopReason = cancelled ? "cancelled" : "end_turn"
        yield* notifyUpdate({
          sessionUpdate: "state_update",
          state: "idle",
          stopReason,
          usage
        })
        return { stopReason, usage }
      })
    )

    return {
      rpc,
      listManagedSessionIds: () => [...trackedSessionIds],
      getSession: (sessionId: string) =>
        ("fetchHandle" in connection ? connection.fetchHandle : undefined)?.host.getRawSession(
          sessionId
        ) as ChatSession | undefined,
      close: cleanupSessions.pipe(Effect.andThen(rpc.close))
    }
  })

export interface RunAcpServerOptions extends PsionicAcpServerOptions {
  readonly input?: NodeJS.ReadableStream | undefined
  readonly output?: Pick<NodeJS.WritableStream, "write"> | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly enableStdoutGuard?: boolean | undefined
}

export async function runAcpServer(options: RunAcpServerOptions = {}): Promise<number> {
  const useStdoutGuard = options.enableStdoutGuard !== false && options.output === undefined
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
