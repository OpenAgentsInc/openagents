/**
 * Layer 8 — Stateless `@openagentsinc/effect-acp` v1/v2 Stdio Adapter (`psionic-code acp`)
 * driving `ServerConnection.resolve({ autostart: false })` + `PsionicClient` (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/cli/src/acp/service.ts`, MIT), preserving
 * Zed / Neovim / JetBrains editor compatibility per `11-intentional-exclusions-and-simplifications.md` §3.1.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Queue from "effect/Queue"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import {
  ServerConnection,
  type PsionicClientError
} from "@openagentsinc/agent/client/index.ts"
import type {
  ApprovalRequestSnapshot,
  SessionLogEntry,
  SessionSummaryInfo
} from "@openagentsinc/agent/protocol/index.ts"
import {
  ACP_EXTENSION_METHODS,
  ACP_V1_VERSION,
  ACP_V2_VERSION,
  AGENT_METHODS,
  CLIENT_METHODS,
  AcpProtocolError,
  asciiSafeLabel,
  buildInitializeResponse,
  encodeConfigOptionForGeneration,
  isProviderSafetyRefusal,
  makeAcpRpcConnection,
  negotiateProtocolVersion,
  notifyAcpSkillsChanged,
  registerAcpSkillsHandlers,
  type AcpError,
  type AcpProtocolGeneration,
  type AcpRpcConnection,
  type AcpServerConfigOptionInput,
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

export {
  asciiSafeLabel,
  makeNodeStdioServerAcpTransport,
  type NodeStdioServerAcpTransportOptions
}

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

function extractSteeringText(params: Record<string, unknown>): string {
  const fromPrompt = extractPromptText(params["prompt"])
  if (fromPrompt.length > 0) return fromPrompt
  if (typeof params["text"] === "string" && params["text"].trim().length > 0) {
    return params["text"].trim()
  }
  if (typeof params["message"] === "string" && params["message"].trim().length > 0) {
    return params["message"].trim()
  }
  const contentVal = params["content"]
  if (typeof contentVal === "string" && contentVal.trim().length > 0) {
    return contentVal.trim()
  }
  if (Array.isArray(contentVal)) {
    return extractPromptText(contentVal)
  }
  const contentBlock = asRecord(contentVal)
  if (contentBlock && typeof contentBlock["text"] === "string") {
    return contentBlock["text"].trim()
  }
  return ""
}

function extractSystemPromptParam(
  rawSystemPrompt: unknown,
  fallback: string | undefined
): string | undefined {
  if (typeof rawSystemPrompt === "string") return rawSystemPrompt
  const rec = asRecord(rawSystemPrompt)
  if (rec && Array.isArray(rec["content"])) {
    const text = extractPromptText(rec["content"])
    if (text.length > 0) {
      if (rec["mode"] === "append" && fallback && fallback.trim().length > 0) {
        return `${fallback}\n\n${text}`
      }
      return text
    }
  }
  return fallback
}

function validateDirectoryPath(
  rawPath: string,
  label = "Working directory"
): Effect.Effect<string, AcpError> {
  return Effect.suspend(() => {
    const resolved = path.resolve(rawPath)
    let stat: fs.Stats
    try {
      stat = fs.statSync(resolved)
    } catch {
      return Effect.fail(
        AcpProtocolError.invalidParams(`${label} does not exist: ${resolved}`, { path: resolved })
      )
    }
    if (!stat.isDirectory()) {
      return Effect.fail(
        AcpProtocolError.invalidParams(`${label} path is not a directory: ${resolved}`, {
          path: resolved
        })
      )
    }
    return Effect.succeed(resolved)
  })
}

function validateAdditionalDirectories(
  rawDirs: unknown
): Effect.Effect<ReadonlyArray<string>, AcpError> {
  if (rawDirs === undefined || rawDirs === null) {
    return Effect.succeed([])
  }
  if (!Array.isArray(rawDirs)) {
    return Effect.fail(
      AcpProtocolError.invalidParams("additionalDirectories must be an array of directory paths")
    )
  }
  return Effect.forEach(rawDirs, (entry, idx) => {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      return Effect.fail(
        AcpProtocolError.invalidParams(
          `additionalDirectories[${idx}] must be a non-empty directory path`
        )
      )
    }
    return validateDirectoryPath(entry.trim(), `additionalDirectories[${idx}]`)
  })
}

function buildConfigOptionSpecs(input: {
  readonly model: string
  readonly availableModels?: ReadonlyArray<string> | undefined
  readonly permissionMode: string
  readonly reasoningEffort?: string | undefined
}): ReadonlyArray<AcpServerConfigOptionInput> {
  const modelIds = new Set<string>([input.model, ...(input.availableModels ?? [])])
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: input.model,
      options: [...modelIds].map((id) => ({ value: id, name: asciiSafeLabel(id) }))
    },
    {
      id: "mode",
      name: "Permission Mode",
      category: "mode",
      type: "select",
      currentValue: input.permissionMode,
      options: AVAILABLE_PERMISSION_MODES.map((m) => ({
        value: m.id,
        name: asciiSafeLabel(m.name),
        description: asciiSafeLabel(m.description)
      }))
    },
    {
      id: "reasoning_effort",
      name: "Reasoning Effort",
      category: "thought_level",
      type: "select",
      currentValue: input.reasoningEffort ?? "medium",
      options: REASONING_EFFORT_OPTIONS.map((level) => ({
        value: level,
        name: asciiSafeLabel(level)
      }))
    }
  ]
}

function buildConfigOptions(
  summary: SessionSummaryInfo,
  generation: AcpProtocolGeneration
): ReadonlyArray<Record<string, unknown>> {
  return buildConfigOptionSpecs(summary).map((opt) =>
    encodeConfigOptionForGeneration(opt, generation)
  )
}

function buildModesState(summary: SessionSummaryInfo): Record<string, unknown> {
  return {
    currentModeId: summary.permissionMode,
    availableModes: AVAILABLE_PERMISSION_MODES.map((m) => ({
      id: m.id,
      name: asciiSafeLabel(m.name),
      description: asciiSafeLabel(m.description)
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
  if (err._tag === "SessionBusyError") {
    return AcpProtocolError.invalidRequest(err.message, { sessionId: err.sessionID })
  }
  return AcpProtocolError.internalError(err.message)
}

interface ActiveTurnState {
  readonly turnCancelCtrl: AbortController
  readonly logStopCtrl: AbortController
  readonly messageId: string
  pendingSteer: boolean
}

const MAX_IDEMPOTENCY_RECEIPTS = 512

function parseReplayAfterSeq(
  params: Record<string, unknown>,
  defaultShouldReplay: boolean
): { readonly shouldReplay: boolean; readonly afterSeq: number } {
  const meta = asRecord(params["_meta"])
  const replayFrom = asRecord(params["replayFrom"])

  const rawAfter = params["afterSeq"] ?? meta?.["afterSeq"] ?? replayFrom?.["afterSeq"]
  if (typeof rawAfter === "number" && Number.isFinite(rawAfter) && rawAfter >= 0) {
    return { shouldReplay: true, afterSeq: Math.floor(rawAfter) }
  }

  const rawFrom = params["fromSeq"] ?? meta?.["fromSeq"] ?? replayFrom?.["fromSeq"]
  if (typeof rawFrom === "number" && Number.isFinite(rawFrom) && rawFrom >= 0) {
    const floored = Math.floor(rawFrom)
    return { shouldReplay: true, afterSeq: floored <= 0 ? 0 : floored - 1 }
  }

  if (replayFrom) {
    if (replayFrom["type"] === "start") {
      return { shouldReplay: true, afterSeq: 0 }
    }
    if (
      typeof replayFrom["seq"] === "number" &&
      Number.isFinite(replayFrom["seq"]) &&
      replayFrom["seq"] >= 0
    ) {
      return { shouldReplay: true, afterSeq: Math.floor(replayFrom["seq"]) }
    }
    return { shouldReplay: true, afterSeq: 0 }
  }

  return { shouldReplay: defaultShouldReplay, afterSeq: 0 }
}

function projectReplayUpdatesForEntry(
  sessionId: string,
  entry: SessionLogEntry
): ReadonlyArray<Record<string, unknown>> {
  const turnNo = entry.turnNumber ?? 0
  const userMessageId = `msg_user_${sessionId}_${turnNo}`
  const assistantMessageId = `msg_asst_${sessionId}_${turnNo}`
  const replayMeta = { seq: entry.seq, replay: true }

  if (entry.type === "turn_start" && typeof entry.prompt === "string" && entry.prompt.length > 0) {
    return [
      {
        sessionUpdate: "user_message_chunk",
        messageId: userMessageId,
        content: { type: "text", text: entry.prompt },
        _meta: replayMeta
      }
    ]
  }

  if (entry.type === "turn_event" && entry.event !== undefined) {
    const event = entry.event as ChatTurnEvent
    if (ChatTurnEvent.guards.Delta(event)) {
      return [
        {
          sessionUpdate: "agent_message_chunk",
          messageId: assistantMessageId,
          content: { type: "text", text: event.text },
          _meta: replayMeta
        }
      ]
    }
    if (ChatTurnEvent.guards.ReasoningDelta(event)) {
      return [
        {
          sessionUpdate: "agent_thought_chunk",
          messageId: assistantMessageId,
          content: { type: "text", text: event.text },
          _meta: replayMeta
        }
      ]
    }
    if (ChatTurnEvent.guards.ToolCallStart(event)) {
      return [
        {
          sessionUpdate: "tool_call",
          toolCallId: String(event.id),
          name: event.name,
          title: `${event.name}(${event.summary})`,
          status: "in_progress",
          ...(event.rawArgs !== undefined ? { rawInput: safeParseJsonOrRaw(event.rawArgs) } : {}),
          _meta: replayMeta
        }
      ]
    }
    if (ChatTurnEvent.guards.ToolCallProgress(event)) {
      return [
        {
          sessionUpdate: "tool_call_update",
          toolCallId: String(event.id),
          name: event.name,
          status: "in_progress",
          content: [{ type: "content", content: { type: "text", text: event.detail } }],
          _meta: replayMeta
        }
      ]
    }
    if (ChatTurnEvent.guards.ToolCallResult(event)) {
      return [
        {
          sessionUpdate: "tool_call_update",
          toolCallId: String(event.id),
          name: event.name,
          title: `${event.name}(${event.summary})`,
          status: event.ok ? "completed" : "failed",
          rawOutput: { ok: event.ok, preview: event.preview, durationMs: event.durationMs },
          _meta: replayMeta
        }
      ]
    }
  }

  return []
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

    const serverScope = yield* Effect.scope
    const client = connection.client
    const trackedSessionIds = new Set<string>()
    const activeTurnStates = new Map<string, ActiveTurnState>()
    const activeTurnFibers = new Set<Fiber.Fiber<void, never>>()
    const idempotencyReceipts = new Map<string, string>()
    let negotiatedGeneration: AcpProtocolGeneration = 2

    let incomingRequestCount = 0
    let respondedRequestCount = 0
    let activeAsyncTurnCount = 0
    let transportClosed = false
    let drainedNotified = false
    const notifyIfDrained = (): void => {
      if (
        transportClosed &&
        respondedRequestCount >= incomingRequestCount &&
        activeAsyncTurnCount === 0 &&
        !drainedNotified
      ) {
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
      for (const state of activeTurnStates.values()) {
        state.pendingSteer = false
        state.turnCancelCtrl.abort()
        state.logStopCtrl.abort()
      }
      for (const fiber of [...activeTurnFibers]) {
        yield* Fiber.interrupt(fiber).pipe(Effect.ignore)
      }
      for (const id of [...trackedSessionIds]) {
        yield* client.removeSession(id).pipe(Effect.ignore)
      }
      trackedSessionIds.clear()
      activeTurnStates.clear()
      activeTurnFibers.clear()
      idempotencyReceipts.clear()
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
        negotiatedGeneration = negotiated === ACP_V1_VERSION ? 1 : 2
        const impl = { name: "psionic-code", version: PSIONIC_CODE_VERSION, title: "Psionic Code" }
        return buildInitializeResponse(
          {
            agentInfo: impl,
            capabilities: {
              loadSession: true,
              session: {
                list: true,
                resume: true,
                close: true,
                delete: true,
                options: true,
                status: true,
                title: true,
                additionalDirectories: true
              },
              prompt: { image: false, audio: false, embeddedContext: true },
              mcp: { stdio: true, http: true, sse: false, acp: false },
              steering: true
            },
            authMethods: []
          },
          negotiatedGeneration
        )
      })
    )

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_new, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        if (
          params["cwd"] !== undefined &&
          (typeof params["cwd"] !== "string" || params["cwd"].trim().length === 0)
        ) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              "session/new parameter 'cwd' must be a non-empty directory path"
            )
          )
        }
        const rawCwd = typeof params["cwd"] === "string" ? params["cwd"].trim() : defaultCwd
        const cwd = yield* validateDirectoryPath(rawCwd)
        yield* validateAdditionalDirectories(params["additionalDirectories"])

        const explicitSystemPrompt = extractSystemPromptParam(
          params["systemPrompt"],
          options.systemPrompt
        )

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
          configOptions: buildConfigOptions(created, negotiatedGeneration),
          ...(negotiatedGeneration === 1 ? { modes: buildModesState(created) } : {})
        }
      })
    )

    const loadOrResumeSession = (
      rawParams: unknown,
      defaultShouldReplay: boolean
    ): Effect.Effect<unknown, AcpError> =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"].trim() : ""
        if (!sessionId) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId"))
        }
        if (params["cwd"] !== undefined) {
          if (typeof params["cwd"] !== "string" || params["cwd"].trim().length === 0) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams("cwd must be a non-empty directory path")
            )
          }
          yield* validateDirectoryPath(params["cwd"].trim())
        }
        yield* validateAdditionalDirectories(params["additionalDirectories"])

        const summary = yield* client
          .getSession(sessionId)
          .pipe(Effect.mapError(mapClientErrorToAcp))
        trackedSessionIds.add(summary.id)

        const { shouldReplay, afterSeq } = parseReplayAfterSeq(params, defaultShouldReplay)
        let highWaterSeq = summary.latestSeq

        if (shouldReplay) {
          const entries = yield* client
            .readSessionLog(sessionId, { afterSeq })
            .pipe(Effect.mapError(mapClientErrorToAcp))

          for (const entry of entries) {
            if (entry.seq > highWaterSeq) highWaterSeq = entry.seq
            const projected = projectReplayUpdatesForEntry(sessionId, entry)
            for (const update of projected) {
              yield* rpc
                .notify(CLIENT_METHODS.session_update, { sessionId, update })
                .pipe(Effect.ignore)
            }
          }

          if (negotiatedGeneration === 2) {
            yield* rpc
              .notify(CLIENT_METHODS.session_update, {
                sessionId,
                update: {
                  sessionUpdate: "replay_complete",
                  _meta: { latestSeq: highWaterSeq, nextSeq: highWaterSeq + 1 }
                }
              })
              .pipe(Effect.ignore)
          }
        }

        return {
          configOptions: buildConfigOptions(summary, negotiatedGeneration),
          ...(negotiatedGeneration === 1 ? { modes: buildModesState(summary) } : {}),
          _meta: {
            latestSeq: highWaterSeq,
            nextSeq: highWaterSeq + 1
          }
        }
      })

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_load, (rawParams) =>
      loadOrResumeSession(rawParams, true)
    )
    yield* rpc.registerRequestHandler(AGENT_METHODS.session_resume, (rawParams) =>
      loadOrResumeSession(rawParams, false)
    )

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_options, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        if (typeof params["sessionId"] === "string" && params["sessionId"].trim().length > 0) {
          const summary = yield* client
            .getSession(params["sessionId"].trim())
            .pipe(Effect.mapError(mapClientErrorToAcp))
          return {
            configOptions: buildConfigOptions(summary, negotiatedGeneration)
          }
        }
        const rawCwd =
          typeof params["cwd"] === "string" && params["cwd"].trim().length > 0
            ? params["cwd"].trim()
            : defaultCwd
        yield* validateDirectoryPath(rawCwd)
        yield* validateAdditionalDirectories(params["additionalDirectories"])
        const defaultSpecs = buildConfigOptionSpecs({
          model: options.model ?? "local/pq4a",
          permissionMode: options.permissionMode ?? "auto",
          reasoningEffort: options.reasoningEffort ?? "medium"
        })
        return {
          configOptions: defaultSpecs.map((opt) =>
            encodeConfigOptionForGeneration(opt, negotiatedGeneration)
          )
        }
      })
    )

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_status, (rawParams) =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"].trim() : ""
        if (!sessionId) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId"))
        }
        const summary = yield* client
          .getSession(sessionId)
          .pipe(Effect.mapError(mapClientErrorToAcp))
        const isRunning =
          activeTurnStates.has(sessionId) ||
          summary.status === "running" ||
          summary.status === "waiting_approval"
        return {
          status: "open",
          state: isRunning ? { state: "running" } : { state: "idle" }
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
        const active = activeTurnStates.get(sessionId)
        if (active) {
          active.pendingSteer = false
          active.turnCancelCtrl.abort()
          active.logStopCtrl.abort()
          activeTurnStates.delete(sessionId)
        }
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
        const configOptions = buildConfigOptions(updated, negotiatedGeneration)
        if (negotiatedGeneration === 1) {
          yield* rpc
            .notify(CLIENT_METHODS.session_update, {
              sessionId,
              update: { sessionUpdate: "current_mode_update", currentModeId: updated.permissionMode }
            })
            .pipe(Effect.ignore)
        }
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
        const configOptions = buildConfigOptions(updated, negotiatedGeneration)
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: { sessionUpdate: "config_option_update", configOptions }
          })
          .pipe(Effect.ignore)
        return { configOptions }
      })
    )

    const cancelSessionEffect = (rawParams: unknown): Effect.Effect<void> =>
      Effect.gen(function* () {
        const params = asRecord(rawParams)
        const sessionId =
          typeof params?.["sessionId"] === "string" ? params["sessionId"].trim() : ""
        if (!sessionId) return
        const active = activeTurnStates.get(sessionId)
        if (active) {
          active.pendingSteer = false
          active.turnCancelCtrl.abort()
        }
        yield* client.abort(sessionId, { reason: "user", stopSession: false }).pipe(Effect.ignore)
      })

    const steerSessionEffect = (
      rawParams: unknown
    ): Effect.Effect<
      { readonly accepted: true; readonly messageId: string; readonly queued: boolean },
      AcpError
    > =>
      Effect.gen(function* () {
        const params = asRecord(rawParams) ?? {}
        const sessionId =
          typeof params["sessionId"] === "string" ? params["sessionId"].trim() : ""
        if (!sessionId) {
          return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId"))
        }
        const steerText = extractSteeringText(params)
        if (!steerText) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("Steering message must contain non-empty text")
          )
        }

        const summary = yield* client
          .getSession(sessionId)
          .pipe(Effect.mapError(mapClientErrorToAcp))
        const active = activeTurnStates.get(sessionId)
        const isTurnActive =
          (active !== undefined && !active.turnCancelCtrl.signal.aborted) ||
          summary.status === "running" ||
          summary.status === "waiting_approval"

        if (!isTurnActive) {
          return yield* Effect.fail(
            AcpProtocolError.invalidRequest(
              `Cannot steer session '${sessionId}': no active turn in progress`,
              { sessionId, state: "idle" }
            )
          )
        }

        if (active) {
          active.pendingSteer = true
        }

        const steerRes = yield* client
          .prompt(sessionId, { prompt: steerText, delivery: "steer" })
          .pipe(Effect.mapError(mapClientErrorToAcp))

        const steerMessageId = `msg_steer_${crypto.randomUUID()}`
        yield* rpc
          .notify(CLIENT_METHODS.session_update, {
            sessionId,
            update: {
              sessionUpdate: "user_message_chunk",
              messageId: steerMessageId,
              content: { type: "text", text: steerText },
              _meta: { steered: true }
            }
          })
          .pipe(Effect.ignore)

        return {
          accepted: true as const,
          messageId: steerMessageId,
          queued: steerRes.queued ?? true
        }
      })

    const inboundControlQueue = yield* Queue.unbounded<
      | { readonly kind: "cancel"; readonly params: unknown }
      | { readonly kind: "steer"; readonly params: unknown }
    >()

    yield* Stream.fromQueue(inboundControlQueue).pipe(
      Stream.runForEach((item) =>
        item.kind === "cancel"
          ? cancelSessionEffect(item.params)
          : steerSessionEffect(item.params).pipe(Effect.ignore)
      ),
      Effect.forkScoped
    )

    const detachNotificationListener = rpc.addNotificationListener((notification) => {
      if (notification.method === AGENT_METHODS.session_cancel) {
        const params = asRecord(notification.params)
        const sessionId =
          typeof params?.["sessionId"] === "string" ? params["sessionId"].trim() : ""
        const active = sessionId ? activeTurnStates.get(sessionId) : undefined
        if (active) {
          active.pendingSteer = false
          active.turnCancelCtrl.abort()
        }
        Queue.offerUnsafe(inboundControlQueue, { kind: "cancel", params: notification.params })
      } else if (notification.method === ACP_EXTENSION_METHODS.session_steering) {
        Queue.offerUnsafe(inboundControlQueue, { kind: "steer", params: notification.params })
      }
    })
    yield* Effect.addFinalizer(() => Effect.sync(detachNotificationListener))

    yield* rpc.registerRequestHandler(AGENT_METHODS.session_cancel, (rawParams) =>
      cancelSessionEffect(rawParams).pipe(Effect.as({}))
    )

    yield* rpc.registerRequestHandler(ACP_EXTENSION_METHODS.session_steering, (rawParams) =>
      steerSessionEffect(rawParams)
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
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"].trim() : ""
        if (!sessionId) return yield* Effect.fail(AcpProtocolError.invalidParams("Missing sessionId"))
        const promptText = extractPromptText(params["prompt"])
        if (!promptText) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("Prompt must contain at least one non-empty text block")
          )
        }

        const promptGeneration = negotiatedGeneration
        const idempotencyKey =
          promptGeneration === 2 &&
          typeof params["idempotencyKey"] === "string" &&
          params["idempotencyKey"].trim().length > 0
            ? params["idempotencyKey"].trim()
            : undefined
        const idempotencyMapKey =
          idempotencyKey !== undefined ? `${sessionId}\u0000${idempotencyKey}` : undefined

        if (idempotencyMapKey !== undefined) {
          const cachedReceipt = idempotencyReceipts.get(idempotencyMapKey)
          if (cachedReceipt !== undefined) {
            return { messageId: cachedReceipt }
          }
        }

        if (activeTurnStates.has(sessionId)) {
          return yield* Effect.fail(
            AcpProtocolError.invalidRequest(
              `Session '${sessionId}' already has an active turn in progress; use _session/steering to steer or session/cancel first`,
              { sessionId }
            )
          )
        }

        const before = yield* client.getSession(sessionId).pipe(Effect.mapError(mapClientErrorToAcp))
        if (before.status === "running" || before.status === "waiting_approval") {
          return yield* Effect.fail(
            AcpProtocolError.invalidRequest(
              `Session '${sessionId}' already has an active turn in progress`,
              { sessionId }
            )
          )
        }

        const messageId =
          idempotencyKey !== undefined
            ? `msg_${crypto.createHash("sha256").update(`${sessionId}:${idempotencyKey}`).digest("hex").slice(0, 24)}`
            : `msg_${crypto.randomUUID()}`

        const turnCancelCtrl = new AbortController()
        const logStopCtrl = new AbortController()
        const activeState: ActiveTurnState = {
          turnCancelCtrl,
          logStopCtrl,
          messageId,
          pendingSteer: false
        }
        activeTurnStates.set(sessionId, activeState)

        const accepted = yield* client
          .prompt(sessionId, { prompt: promptText })
          .pipe(
            Effect.mapError(mapClientErrorToAcp),
            Effect.tapError(() =>
              Effect.sync(() => {
                if (activeTurnStates.get(sessionId) === activeState) {
                  activeTurnStates.delete(sessionId)
                }
              })
            )
          )

        if (idempotencyMapKey !== undefined) {
          if (idempotencyReceipts.size >= MAX_IDEMPOTENCY_RECEIPTS) {
            const oldestKey = idempotencyReceipts.keys().next().value
            if (oldestKey !== undefined) {
              idempotencyReceipts.delete(oldestKey)
            }
          }
          idempotencyReceipts.set(idempotencyMapKey, messageId)
        }

        const notifyUpdate = (update: Record<string, unknown>): Effect.Effect<void> =>
          transportClosed
            ? Effect.void
            : rpc.notify(CLIENT_METHODS.session_update, { sessionId, update }).pipe(Effect.ignore)

        const streamAndSettleTurn = Effect.gen(function* () {
          let currentAssistantMessageId = `msg_asst_${crypto.randomUUID()}`
          const toolRawArgsById = new Map<string, string>()
          const emittedPlanCallIds = new Set<string>()
          let lastUsage: Record<string, unknown> | undefined
          let lastFinishReason: string | undefined
          let turnError: string | undefined
          let wasAborted = false

          if (promptGeneration === 2) {
            yield* notifyUpdate({
              sessionUpdate: "state_update",
              state: "running",
              _meta: { messageId }
            })
            yield* notifyUpdate({
              sessionUpdate: "user_message_chunk",
              messageId,
              content: { type: "text", text: promptText }
            })
          }

          yield* client
            .followSessionLog(sessionId, {
              afterSeq: before.latestSeq,
              follow: true,
              signal: logStopCtrl.signal
            })
            .pipe(
              Stream.runForEach((entry) => {
                if (entry.type === "turn_start") {
                  if ((entry.turnNumber ?? 0) > accepted.turnNumber) {
                    activeState.pendingSteer = false
                    currentAssistantMessageId = `msg_asst_${crypto.randomUUID()}`
                  }
                  return Effect.void
                }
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
                      messageId: currentAssistantMessageId,
                      content: { type: "text", text: event.text }
                    })
                  }
                  if (ChatTurnEvent.guards.ReasoningDelta(event)) {
                    return notifyUpdate({
                      sessionUpdate: "agent_thought_chunk",
                      messageId: currentAssistantMessageId,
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
                      ...(event.rawArgs !== undefined
                        ? { rawInput: safeParseJsonOrRaw(event.rawArgs) }
                        : {})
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
                      rawOutput: {
                        ok: event.ok,
                        preview: event.preview,
                        durationMs: event.durationMs
                      }
                    })
                    if (event.name === "todowrite" && event.ok && !emittedPlanCallIds.has(callId)) {
                      const entries = parseTodoWriteArgsToAcpPlanEntries(
                        toolRawArgsById.get(callId)
                      )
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
                  if (ChatTurnEvent.guards.Done(event)) {
                    if (event.finishReason !== undefined) {
                      lastFinishReason = event.finishReason
                    }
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
                        size: before.contextWindowTokens ?? 32_768
                      })
                    }
                  }
                  return Effect.void
                }
                if (entry.type === "turn_aborted") {
                  wasAborted = true
                  activeState.pendingSteer = false
                  logStopCtrl.abort()
                  return Effect.void
                }
                if (entry.type === "turn_error") {
                  turnError = entry.error ?? "ACP turn failed"
                  activeState.pendingSteer = false
                  logStopCtrl.abort()
                  return Effect.void
                }
                if (entry.type === "turn_complete") {
                  if (activeState.pendingSteer && !turnCancelCtrl.signal.aborted) {
                    return Effect.void
                  }
                  logStopCtrl.abort()
                  return Effect.void
                }
                return Effect.void
              }),
              Effect.ignore,
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  activeState.pendingSteer = false
                  turnCancelCtrl.abort()
                  logStopCtrl.abort()
                }).pipe(
                  Effect.andThen(client.abort(sessionId, { reason: "user", stopSession: false })),
                  Effect.ignore
                )
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  if (activeTurnStates.get(sessionId) === activeState) {
                    activeTurnStates.delete(sessionId)
                  }
                })
              )
            )

          const cancelled = wasAborted || turnCancelCtrl.signal.aborted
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

          if (turnError && !cancelled) {
            if (isProviderSafetyRefusal({ finishReason: lastFinishReason, errorMessage: turnError })) {
              yield* notifyUpdate({
                sessionUpdate: "state_update",
                state: "idle",
                stopReason: "refusal",
                usage,
                _meta: { messageId }
              })
              return { kind: "completed" as const, stopReason: "refusal" as const, usage }
            }

            yield* notifyUpdate({
              sessionUpdate: "state_update",
              state: "idle",
              stopReason: "error",
              error: { code: -32603, message: turnError },
              _meta: { messageId }
            })
            return { kind: "error" as const, turnError }
          }

          const stopReason = cancelled
            ? "cancelled"
            : isProviderSafetyRefusal({ finishReason: lastFinishReason })
              ? "refusal"
              : lastFinishReason === "length" || lastFinishReason === "max_tokens"
                ? "max_tokens"
                : "end_turn"

          yield* notifyUpdate({
            sessionUpdate: "state_update",
            state: "idle",
            stopReason,
            usage,
            _meta: { messageId }
          })
          return { kind: "completed" as const, stopReason, usage }
        })

        if (promptGeneration === 2) {
          activeAsyncTurnCount += 1
          const bgEffect = Effect.yieldNow.pipe(
            Effect.andThen(streamAndSettleTurn),
            Effect.ignore
          )
          const fiber = yield* Effect.forkIn(bgEffect, serverScope)
          activeTurnFibers.add(fiber)
          fiber.addObserver(() => {
            activeTurnFibers.delete(fiber)
            activeAsyncTurnCount = Math.max(0, activeAsyncTurnCount - 1)
            notifyIfDrained()
          })
          return { messageId }
        }

        const outcome = yield* streamAndSettleTurn
        if (outcome.kind === "error") {
          return yield* Effect.fail(AcpProtocolError.internalError(outcome.turnError))
        }
        return { stopReason: outcome.stopReason, usage: outcome.usage }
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
