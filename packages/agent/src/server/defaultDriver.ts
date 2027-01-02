/**
 * `PsionicEngineSessionDriver` — Real production `PsionicSessionDriver` wired directly
 * to `PsionicEngineGraph` (`TurnLoopService`, `StreamingToolExecutorService`,
 * `CompactionService`, `TurnSnapshotsService`, `PermissionService`, `HookRunnerService`,
 * `TaskRuntimeService`, `SubagentService`, `InferenceProviderRegistry`) (`#14899`).
 *
 * Pure local core — zero cloud URLs, zero third-party provider literals, zero fake stubs,
 * zero interior `Effect.runPromise`, zero `new Promise`.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { sanitizeCapabilityProvenanceList } from "@openagentsinc/shared/plugin-vnext.ts"
import {
  EngineTurnEvent,
  WEIGHTS_ONLY_PROVENANCE_ITEM,
  type CapabilityProvenanceItem
} from "../psionic-engine/contracts.ts"
import {
  CompactionService,
  PermissionService,
  SubagentService,
  TaskRuntimeService,
  TurnLoopService,
  TurnSnapshotsService,
  normalizeProtocolRewindMode,
  parseEnginePermissionMode,
  registerActiveCheckoutSession,
  type EngineApprovalDecision,
  type EngineChatMessage,
  type EngineImageAttachment,
  type EngineUsage
} from "../psionic-engine/index.ts"
import { InvalidRequestError } from "../protocol/errors.ts"
import { ShellOutputWatchdog } from "../sandbox/shellOutputWatchdog.ts"
import { FileStateCache } from "../tools/fileStateCache.ts"
import {
  createWorkspaceTools,
  type CreateWorkspaceToolsOptions,
  type WorkspaceTool
} from "../tools/workspaceTools.ts"
import {
  MOBILE_OPT_IN_LLM_TOOL_SPECS,
  type MobileClientMcpBroker,
  type MobileClientMcpLlmToolName,
  type MobileClientMcpToolName
} from "./mobileClientMcp.ts"
import type {
  CreateSessionDriverContext,
  PsionicSessionDriver,
  PsionicSessionInstance,
  SessionDriverTurnContext
} from "./sessionTypes.ts"

export const DEFAULT_LOCAL_PSIONIC_BASE_URL = "http://127.0.0.1:8093/v1"
export const DEFAULT_LOCAL_PSIONIC_MODEL = "local/pq4a"
export const DEFAULT_LOCAL_PSIONIC_PROVIDER = "psionic-pq4a"
export const DEFAULT_LOCAL_CONTEXT_WINDOW_TOKENS = 32_768

export interface PsionicEngineSessionDriverOptions {
  readonly defaultModel?: string | undefined
  readonly defaultProvider?: string | undefined
  readonly defaultBaseUrl?: string | undefined
  readonly defaultSystemPrompt?: string | undefined
  readonly defaultPermissionMode?: string | undefined
  readonly defaultReasoningEffort?: string | undefined
  readonly defaultContextWindowTokens?: number | undefined
  readonly availableModels?: ReadonlyArray<string> | undefined
  readonly protocol?: "openai" | "openai-responses" | "anthropic" | undefined
  readonly apiKey?: string | undefined
  readonly resolveApiKey?: ((model: string, provider: string) => string | undefined) | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly resolveHeaders?:
    | ((model: string, provider: string) => Readonly<Record<string, string>> | undefined)
    | undefined
  readonly resolveBaseUrl?: ((model: string, requestedBaseUrl?: string) => string) | undefined
  readonly resolveProvider?: ((model: string, baseUrl: string) => string) | undefined
  readonly resolveProtocol?:
    | ((model: string, provider: string) => "openai" | "openai-responses" | "anthropic")
    | undefined
  readonly singleSlotLocal?: boolean | ((model: string, baseUrl: string) => boolean) | undefined
  readonly workspaceToolsOptions?: CreateWorkspaceToolsOptions | undefined
  readonly extraTools?:
    | ReadonlyArray<WorkspaceTool>
    | ((ctx: CreateSessionDriverContext) => ReadonlyArray<WorkspaceTool>)
    | undefined
  readonly deferredCandidatePool?: ReadonlyArray<WorkspaceTool> | undefined
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined
  readonly listPersistedSessions?: PsionicSessionDriver["listPersistedSessions"]
  readonly clientMcp?:
    | MobileClientMcpBroker
    | (() => MobileClientMcpBroker | undefined)
    | undefined
  readonly hasPairedMobileDevices?: (() => boolean) | undefined
}

function toEngineImageAttachment(value: unknown): EngineImageAttachment | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const rec = value as Record<string, unknown>
  const media =
    typeof rec["mediaType"] === "string"
      ? rec["mediaType"]
      : typeof rec["mimeType"] === "string"
        ? rec["mimeType"]
        : undefined
  const rawB64 =
    typeof rec["dataBase64"] === "string"
      ? rec["dataBase64"]
      : typeof rec["base64Data"] === "string"
        ? rec["base64Data"]
        : typeof rec["base64"] === "string"
          ? rec["base64"]
          : undefined
  if (!rawB64) return undefined
  const dataUrlMatch = /^data:([^;]+);base64,(.+)$/i.exec(rawB64.trim())
  const b64 = dataUrlMatch ? dataUrlMatch[2]! : rawB64.trim()
  const resolvedMedia = media ?? dataUrlMatch?.[1] ?? "image/png"
  if (!b64) return undefined
  const normalizedMedia: EngineImageAttachment["mediaType"] =
    resolvedMedia === "image/jpeg" ||
    resolvedMedia === "image/gif" ||
    resolvedMedia === "image/webp"
      ? resolvedMedia
      : "image/png"
  return {
    mediaType: normalizedMedia,
    base64Data: b64
  }
}

function truncateHistoryByUserTurns(
  history: ReadonlyArray<EngineChatMessage>,
  turnsToRemove: number
): { readonly nextHistory: Array<EngineChatMessage>; readonly removedTurns: number } {
  if (turnsToRemove <= 0 || history.length === 0) {
    return { nextHistory: [...history], removedTurns: 0 }
  }
  const userIndices: Array<number> = []
  for (let i = 0; i < history.length; i += 1) {
    const msg = history[i]!
    if (msg.role === "user") {
      userIndices.push(i)
    }
  }
  if (userIndices.length === 0) {
    return { nextHistory: [...history], removedTurns: 0 }
  }
  const actualRemove = Math.min(turnsToRemove, userIndices.length)
  const cutIndex = userIndices[userIndices.length - actualRemove]!
  return {
    nextHistory: history.slice(0, cutIndex),
    removedTurns: actualRemove
  }
}

export function makePsionicEngineSessionDriver(
  options: PsionicEngineSessionDriverOptions = {}
): PsionicSessionDriver {
  return {
    ...(options.listPersistedSessions !== undefined
      ? { listPersistedSessions: options.listPersistedSessions }
      : {}),
    createSession: (ctx: CreateSessionDriverContext) =>
      Effect.sync((): PsionicSessionInstance => {
        const turnLoop = Context.get(ctx.engineContext, TurnLoopService)
        const snapshots = Context.get(ctx.engineContext, TurnSnapshotsService)
        const compaction = Context.get(ctx.engineContext, CompactionService)
        const permissions = Context.get(ctx.engineContext, PermissionService)
        const taskRuntime = Context.get(ctx.engineContext, TaskRuntimeService)
        const subagents = Context.get(ctx.engineContext, SubagentService)

        let title = ctx.request.title?.trim() || "Psionic Session"
        let model = ctx.request.model?.trim() || options.defaultModel || DEFAULT_LOCAL_PSIONIC_MODEL
        const requestedBaseUrl = ctx.request.baseUrl?.trim()
        const computeBaseUrl = (currentModel: string): string =>
          options.resolveBaseUrl
            ? options.resolveBaseUrl(currentModel, requestedBaseUrl)
            : requestedBaseUrl || options.defaultBaseUrl || DEFAULT_LOCAL_PSIONIC_BASE_URL
        let baseUrl = computeBaseUrl(model)
        const computeProvider = (currentModel: string, currentBase: string): string =>
          options.resolveProvider
            ? options.resolveProvider(currentModel, currentBase)
            : options.defaultProvider || DEFAULT_LOCAL_PSIONIC_PROVIDER
        let provider = ctx.request.provider?.trim() || computeProvider(model, baseUrl)

        let permissionMode =
          ctx.request.permissionMode?.trim() || options.defaultPermissionMode || "bypassPermissions"
        permissions.setMode(parseEnginePermissionMode(permissionMode) ?? "bypassPermissions")

        let reasoningEffort =
          ctx.request.reasoningEffort?.trim() || options.defaultReasoningEffort || "medium"
        const systemPrompt = ctx.request.systemPrompt ?? options.defaultSystemPrompt
        let contextWindowTokens =
          ctx.request.contextLimit ??
          options.defaultContextWindowTokens ??
          DEFAULT_LOCAL_CONTEXT_WINDOW_TOKENS

        const rawMetaHistory =
          ctx.driverMeta?.["history"] ?? ctx.request.driverMeta?.["history"]
        let history: Array<EngineChatMessage> = Array.isArray(rawMetaHistory)
          ? [...(rawMetaHistory as ReadonlyArray<EngineChatMessage>)]
          : []
        let lastSessionTurnProvenance: ReadonlyArray<CapabilityProvenanceItem> | undefined
        let activeTurnCtx: SessionDriverTurnContext | undefined
        const fileStateCache = new FileStateCache()
        let sessionActive = true
        const unregisterCheckout = registerActiveCheckoutSession({
          sessionId: ctx.sessionID,
          getCwd: () => ctx.cwd,
          getTurnSnapshots: () => snapshots,
          getFileStateCache: () => fileStateCache,
          isActive: () => sessionActive
        })
        const shellWatchdog = new ShellOutputWatchdog({
          pollIntervalMs: 50,
          shellOutputDirs: []
        })

        let sessionTodos: Array<{
          readonly id: string
          readonly content: string
          readonly status: "pending" | "in_progress" | "completed" | "cancelled"
          readonly priority?: "high" | "medium" | "low" | undefined
        }> = []

        const parseTodoItems = (rawInput: unknown): typeof sessionTodos | null => {
          if (typeof rawInput !== "object" || rawInput === null) return null
          const rec = rawInput as Record<string, unknown>
          let arr: unknown = rec["todos"]
          if (typeof arr === "string") {
            try {
              arr = JSON.parse(arr)
            } catch {
              return null
            }
          }
          if (!Array.isArray(arr)) return null
          const out: Array<(typeof sessionTodos)[number]> = []
          for (const item of arr) {
            if (typeof item !== "object" || item === null) return null
            const r = item as Record<string, unknown>
            const id = typeof r["id"] === "string" && r["id"].trim() ? r["id"].trim() : ""
            const content =
              typeof r["content"] === "string" && r["content"].trim() ? r["content"].trim() : ""
            const st = r["status"]
            if (
              !id ||
              !content ||
              (st !== "pending" && st !== "in_progress" && st !== "completed" && st !== "cancelled")
            ) {
              return null
            }
            const pr = r["priority"]
            out.push({
              id,
              content,
              status: st,
              ...(pr === "high" || pr === "medium" || pr === "low" ? { priority: pr } : {})
            })
          }
          return out
        }

        const builtinTodoTools: ReadonlyArray<WorkspaceTool> = [
          {
            name: "todowrite",
            description:
              "Create or update the structured session task checklist (`todos`: array of `{ id, content, status: 'pending'|'in_progress'|'completed'|'cancelled', priority?: 'high'|'medium'|'low' }`).",
            origin: "builtin",
            parameters: {
              type: "object",
              properties: {
                todos: {
                  type: "string",
                  description:
                    "JSON array of todo objects `{ id, content, status, priority? }` representing the complete updated checklist."
                }
              },
              required: ["todos"]
            },
            readOnly: false,
            concurrencySafe: false,
            destructive: false,
            isEnabled: () => true,
            isConcurrencySafe: () => false,
            isReadOnly: () => false,
            isDestructive: () => false,
            summarizeArgs: (rawArgs) => {
              try {
                const parsed = parseTodoItems(JSON.parse(rawArgs))
                return parsed ? `${parsed.length} todo(s)` : "todos"
              } catch {
                return "todos"
              }
            },
            executeRaw: (rawArgs) =>
              Effect.sync(() => {
                let parsedObj: unknown = {}
                try {
                  parsedObj = JSON.parse(rawArgs || "{}")
                } catch {
                  return {
                    ok: false,
                    preview: "invalid json",
                    content: "Invalid JSON arguments for todowrite."
                  }
                }
                const next = parseTodoItems(parsedObj)
                if (!next) {
                  return {
                    ok: false,
                    preview: "invalid todos",
                    content:
                      "Invalid `todowrite` arguments. Expected `{ todos: [{ id, content, status }] }`."
                  }
                }
                sessionTodos = next
                const done = next.filter((t) => t.status === "completed").length
                return {
                  ok: true,
                  preview: `${done}/${next.length} completed`,
                  content: JSON.stringify({
                    ok: true,
                    completed: done,
                    total: next.length,
                    todos: next
                  })
                }
              })
          },
          {
            name: "todoread",
            description: "Read the current structured session task checklist.",
            origin: "builtin",
            parameters: { type: "object", properties: {}, required: [] },
            readOnly: true,
            concurrencySafe: true,
            destructive: false,
            isEnabled: () => true,
            isConcurrencySafe: () => true,
            isReadOnly: () => true,
            isDestructive: () => false,
            summarizeArgs: () => "",
            executeRaw: () =>
              Effect.sync(() => ({
                ok: true,
                preview: `${sessionTodos.length} todo(s)`,
                content: JSON.stringify(sessionTodos)
              }))
          },
          {
            name: "ask_user_question",
            description:
              "Ask the user 1 to 4 structured multiple-choice clarification questions (single-select or multi-select, with optional Other free-text).",
            origin: "builtin",
            parameters: {
              type: "object",
              properties: {
                questions: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      question: { type: "string" },
                      header: { type: "string" },
                      multiSelect: { type: "boolean" },
                      options: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            label: { type: "string" },
                            description: { type: "string" }
                          },
                          required: ["label"]
                        }
                      }
                    },
                    required: ["question", "header", "options"]
                  }
                }
              },
              required: ["questions"]
            },
            readOnly: true,
            concurrencySafe: false,
            destructive: false,
            isEnabled: () => true,
            isConcurrencySafe: () => false,
            isReadOnly: () => true,
            isDestructive: () => false,
            summarizeArgs: (rawArgs) => {
              try {
                const parsed = JSON.parse(rawArgs || "{}") as { questions?: ReadonlyArray<unknown> }
                const count = Array.isArray(parsed.questions) ? parsed.questions.length : 0
                return count > 0 ? `${count} question${count === 1 ? "" : "s"}` : "question"
              } catch {
                return "question"
              }
            },
            executeRaw: (rawArgs) =>
              Effect.gen(function* () {
                const turnCtx = activeTurnCtx
                if (!turnCtx) {
                  return {
                    ok: false,
                    preview: "interactive prompt unavailable",
                    content: JSON.stringify({
                      ok: false,
                      status: "cancelled",
                      error: "No active turn approval context available."
                    })
                  }
                }
                const settled = yield* turnCtx.requestApproval({
                  toolName: "ask_user_question",
                  summary: "Clarification requested",
                  rawArgs: rawArgs.trim() || "{}",
                  kind: "question"
                })
                if (settled.decision === "deny") {
                  return {
                    ok: false,
                    preview: "questions cancelled",
                    content: JSON.stringify({
                      ok: false,
                      status: "cancelled",
                      answers: settled.answers ?? {},
                      ...(settled.feedback ? { note: settled.feedback } : {})
                    })
                  }
                }
                const answers = settled.answers ?? {}
                const count = Object.keys(answers).length
                return {
                  ok: true,
                  preview: `answered ${count || 1} question${count === 1 || count === 0 ? "" : "s"}`,
                  content: JSON.stringify({
                    ok: true,
                    status: "submitted",
                    answers,
                    ...(settled.feedback ? { note: settled.feedback } : {})
                  })
                }
              })
          },
          {
            name: "exit_plan_mode",
            description:
              "Submit a structured Markdown implementation plan for user approval or revision before executing mutating changes.",
            origin: "builtin",
            parameters: {
              type: "object",
              properties: {
                plan: {
                  type: "string",
                  description: "Markdown implementation plan to review"
                }
              },
              required: ["plan"]
            },
            readOnly: true,
            concurrencySafe: false,
            destructive: false,
            isEnabled: () => true,
            isConcurrencySafe: () => false,
            isReadOnly: () => true,
            isDestructive: () => false,
            summarizeArgs: () => "Approve execution plan",
            executeRaw: (rawArgs) =>
              Effect.gen(function* () {
                const turnCtx = activeTurnCtx
                if (!turnCtx) {
                  return {
                    ok: false,
                    preview: "plan approval unavailable",
                    content: JSON.stringify({
                      ok: false,
                      approved: false,
                      error: "No active turn approval context available."
                    })
                  }
                }
                const settled = yield* turnCtx.requestApproval({
                  toolName: "exit_plan_mode",
                  summary: "Approve execution plan",
                  rawArgs: rawArgs.trim() || "{}",
                  kind: "plan"
                })
                if (settled.decision === "deny") {
                  return {
                    ok: false,
                    preview: "plan revision requested",
                    content: JSON.stringify({
                      ok: false,
                      approved: false,
                      ...(settled.feedback ? { feedback: settled.feedback } : {})
                    })
                  }
                }
                if (permissionMode === "plan") {
                  permissionMode = "default"
                  permissions.setMode("ask")
                }
                return {
                  ok: true,
                  preview: "plan approved",
                  content: JSON.stringify({
                    ok: true,
                    approved: true,
                    ...(settled.feedback ? { feedback: settled.feedback } : {})
                  })
                }
              })
          }
        ]

        const resolveClientMcp = (): MobileClientMcpBroker | undefined =>
          typeof options.clientMcp === "function" ? options.clientMcp() : options.clientMcp

        const isMobileClientMcpEnabled = (): boolean =>
          resolveClientMcp() !== undefined &&
          (options.hasPairedMobileDevices ? options.hasPairedMobileDevices() : true)

        const makeMobileClientMcpTool = (
          llmToolName: MobileClientMcpLlmToolName,
          canonicalToolName: MobileClientMcpToolName,
          description: string,
          parameters: WorkspaceTool["parameters"],
          summarize: (rawArgs: string) => string
        ): WorkspaceTool => ({
          name: llmToolName,
          description,
          origin: "builtin",
          parameters,
          readOnly: false,
          concurrencySafe: false,
          destructive: false,
          isEnabled: isMobileClientMcpEnabled,
          isConcurrencySafe: () => false,
          isReadOnly: () => false,
          isDestructive: () => false,
          summarizeArgs: summarize,
          executeRaw: (rawArgs) =>
            Effect.gen(function* () {
              const broker = resolveClientMcp()
              if (!broker || !isMobileClientMcpEnabled()) {
                return {
                  ok: false,
                  preview: "mobile client MCP unavailable",
                  content: JSON.stringify({
                    ok: false,
                    approved: false,
                    error: "No paired mobile device is currently connected to this SessionHost."
                  })
                }
              }
              let parsedArgs: Record<string, unknown> = {}
              try {
                const raw = JSON.parse(rawArgs || "{}") as unknown
                if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
                  parsedArgs = raw as Record<string, unknown>
                } else {
                  return {
                    ok: false,
                    preview: "invalid json args",
                    content: JSON.stringify({
                      ok: false,
                      approved: false,
                      error: `${llmToolName} arguments must be a JSON object.`
                    })
                  }
                }
              } catch {
                return {
                  ok: false,
                  preview: "invalid json",
                  content: JSON.stringify({
                    ok: false,
                    approved: false,
                    error: `Invalid JSON arguments for ${llmToolName}.`
                  })
                }
              }
              const timeoutMs =
                typeof parsedArgs["timeoutMs"] === "number" &&
                Number.isFinite(parsedArgs["timeoutMs"])
                  ? Math.trunc(parsedArgs["timeoutMs"])
                  : undefined
              const resolution = yield* broker.requestToolEffect({
                sessionID: ctx.sessionID,
                toolName: canonicalToolName,
                args: parsedArgs,
                timeoutMs
              })
              return {
                ok: resolution.approved,
                preview: resolution.approved
                  ? `${canonicalToolName} approved`
                  : resolution.timedOut
                    ? `${canonicalToolName} timed out`
                    : `${canonicalToolName} denied`,
                content: JSON.stringify({
                  ok: resolution.approved,
                  ...resolution
                })
              }
            })
        })

        const mobileClientMcpTools: ReadonlyArray<WorkspaceTool> =
          options.clientMcp !== undefined
            ? [
                makeMobileClientMcpTool(
                  "mobile_capture_photo",
                  "mobile.capture_photo",
                  "Request explicit on-device user consent on a paired Psionic Code Mobile device to capture or attach a photo.",
                  {
                    type: "object",
                    properties: {
                      prompt: {
                        type: "string",
                        description: "Optional capture guidance displayed on the consent sheet."
                      },
                      preferCamera: {
                        type: "boolean",
                        description: "Prefer camera over photo library (default: true)."
                      }
                    }
                  },
                  () => "Capture photo on paired mobile device"
                ),
                makeMobileClientMcpTool(
                  "mobile_open_url",
                  "mobile.open_url",
                  "Request explicit on-device user consent on a paired Psionic Code Mobile device to open an http(s) URL.",
                  {
                    type: "object",
                    properties: {
                      url: {
                        type: "string",
                        description: "HTTP or HTTPS URL to open after user confirmation."
                      }
                    },
                    required: ["url"]
                  },
                  (rawArgs) => {
                    try {
                      const p = JSON.parse(rawArgs || "{}") as { url?: string }
                      return typeof p.url === "string" && p.url.trim()
                        ? `Open ${p.url.trim().slice(0, 64)}`
                        : "Open URL on mobile"
                    } catch {
                      return "Open URL on mobile"
                    }
                  }
                ),
                makeMobileClientMcpTool(
                  "mobile_share_file",
                  "mobile.share_file",
                  "Request explicit on-device user consent on a paired Psionic Code Mobile device to open the native share sheet.",
                  {
                    type: "object",
                    properties: {
                      title: { type: "string" },
                      text: { type: "string" },
                      filePath: { type: "string" },
                      url: { type: "string" },
                      mediaType: { type: "string" },
                      fileName: { type: "string" },
                      base64Data: { type: "string" }
                    }
                  },
                  () => "Share content on paired mobile device"
                ),
                ...MOBILE_OPT_IN_LLM_TOOL_SPECS.map((spec) =>
                  makeMobileClientMcpTool(
                    spec.llmToolName,
                    spec.canonicalToolName,
                    spec.description,
                    spec.parameters,
                    () => spec.defaultSummary
                  )
                )
              ]
            : []

        const baseWorkspaceTools = createWorkspaceTools(options.workspaceToolsOptions)
        const resolvedExtraTools =
          typeof options.extraTools === "function"
            ? options.extraTools(ctx)
            : (options.extraTools ?? [])
        const mergedByName = new Map<string, WorkspaceTool>()
        for (const tool of baseWorkspaceTools) {
          mergedByName.set(tool.name, tool)
        }
        for (const todoTool of builtinTodoTools) {
          mergedByName.set(todoTool.name, todoTool)
        }
        for (const mcpTool of mobileClientMcpTools) {
          mergedByName.set(mcpTool.name, mcpTool)
        }
        for (const extra of resolvedExtraTools) {
          mergedByName.set(extra.name, extra)
        }
        const tools = [...mergedByName.values()].sort((a, b) =>
          a.name < b.name ? -1 : a.name > b.name ? 1 : 0
        )

        const isSingleSlotLocal = (): boolean => {
          if (typeof options.singleSlotLocal === "function") {
            return options.singleSlotLocal(model, baseUrl)
          }
          if (typeof options.singleSlotLocal === "boolean") {
            return options.singleSlotLocal
          }
          return provider === DEFAULT_LOCAL_PSIONIC_PROVIDER || model.startsWith("local/")
        }

        return {
          getTitle: () => title,
          setTitle: (next) => {
            title = next
          },
          getModel: () => model,
          setModel: (next) => {
            model = next
            baseUrl = computeBaseUrl(model)
            provider = computeProvider(model, baseUrl)
          },
          setEndpoint: (patch) => {
            if (patch.model !== undefined && patch.model.trim().length > 0) {
              model = patch.model.trim()
            }
            if (patch.baseUrl !== undefined && patch.baseUrl.trim().length > 0) {
              baseUrl = patch.baseUrl.trim()
            } else if (patch.model !== undefined) {
              baseUrl = computeBaseUrl(model)
            }
            if (patch.provider !== undefined && patch.provider.trim().length > 0) {
              provider = patch.provider.trim()
            } else {
              provider = computeProvider(model, baseUrl)
            }
            if (patch.contextLimit !== undefined && patch.contextLimit > 0) {
              contextWindowTokens = patch.contextLimit
            }
          },
          getProvider: () => provider,
          getBaseUrl: () => baseUrl,
          getPermissionMode: () => permissionMode,
          setPermissionMode: (next) => {
            permissionMode = next
            const parsed = parseEnginePermissionMode(next)
            if (parsed) permissions.setMode(parsed)
          },
          getReasoningEffort: () => reasoningEffort,
          setReasoningEffort: (next) => {
            reasoningEffort = next
          },
          getContextWindowTokens: () => contextWindowTokens,
          getAvailableModels: () =>
            options.availableModels ? [...options.availableModels] : [model],
          getHasForegroundTask: () => taskRuntime.hasForegroundTask(),
          getRunningBackgroundBashCount: () => taskRuntime.getRunningBackgroundBashCount(),
          getRunningTaskCount: () => taskRuntime.getRunningTaskCount(),
          getDriverKind: () => ctx.driverKind ?? "psionic",
          getDriverMeta: () =>
            history.length > 0 ? { history: [...history] } : undefined,
          runTurn: (turnCtx) =>
            Effect.gen(function* () {
              if (turnCtx.signal.aborted) {
                return { text: "" }
              }
              activeTurnCtx = turnCtx
              const parsedImages = turnCtx.images
                ?.map(toEngineImageAttachment)
                .filter((x): x is EngineImageAttachment => x !== undefined)
              const resolvedApiKey = options.resolveApiKey
                ? options.resolveApiKey(model, provider)
                : options.apiKey
              const resolvedHeaders = options.resolveHeaders
                ? options.resolveHeaders(model, provider)
                : options.headers
              const resolvedProtocol = options.resolveProtocol
                ? options.resolveProtocol(model, provider)
                : options.protocol

              let finalText = ""
              let finalUsage: EngineUsage | undefined
              let finalProvenance: ReadonlyArray<CapabilityProvenanceItem> | undefined

              const turnStream = turnLoop.streamTurn({
                sessionId: ctx.sessionID,
                turnNumber: turnCtx.turnNumber,
                userPrompt: turnCtx.prompt,
                ...(parsedImages && parsedImages.length > 0 ? { images: parsedImages } : {}),
                cwd: ctx.cwd,
                baseUrl,
                model,
                provider,
                ...(resolvedProtocol !== undefined ? { protocol: resolvedProtocol } : {}),
                ...(resolvedApiKey !== undefined ? { apiKey: resolvedApiKey } : {}),
                ...(resolvedHeaders !== undefined ? { headers: resolvedHeaders } : {}),
                ...(systemPrompt !== undefined ? { systemPrompt } : {}),
                reasoningEffort,
                singleSlotLocal: isSingleSlotLocal(),
                contextWindowTokens,
                history,
                onHistoryCommitted: (nextHistory) => {
                  history = [...nextHistory]
                },
                tools: tools.filter((t) => t.isEnabled()),
                ...(options.deferredCandidatePool !== undefined
                  ? { deferredCandidatePool: options.deferredCandidatePool }
                  : {}),
                fileStateCache,
                shellWatchdog,
                signal: turnCtx.signal,
                ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
                acquireSlot: false,
                requestApproval: (approvalReq) => {
                  const lowerName = approvalReq.toolName.trim().toLowerCase()
                  const resolvedKind =
                    approvalReq.kind ??
                    (lowerName === "ask_user_question" || lowerName === "question"
                      ? "question"
                      : lowerName === "exit_plan_mode"
                        ? "plan"
                        : "permission")
                  return turnCtx
                    .requestApproval({
                      toolName: approvalReq.toolName,
                      summary: approvalReq.summary,
                      rawArgs: approvalReq.rawArgs,
                      ...(approvalReq.reason !== undefined ? { reason: approvalReq.reason } : {}),
                      kind: resolvedKind
                    })
                    .pipe(
                      Effect.map((settled): EngineApprovalDecision => ({
                        kind:
                          settled.decision === "deny"
                            ? "deny"
                            : settled.decision === "allow-session"
                              ? "allow-session"
                              : "allow",
                        ...(settled.feedback !== undefined ? { feedback: settled.feedback } : {}),
                        ...(settled.answers !== undefined
                          ? { updatedInput: settled.answers }
                          : {})
                      }))
                    )
                }
              })

              yield* Stream.runForEach(turnStream, (ev) =>
                Effect.gen(function* () {
                  if (ev._tag === "Delta") {
                    finalText += ev.text
                  } else if (ev._tag === "Done") {
                    if (ev.text.length > 0) {
                      finalText = ev.text
                    }
                    finalUsage = ev.usage
                    finalProvenance = sanitizeCapabilityProvenanceList(ev.capabilityProvenance) ?? [
                      WEIGHTS_ONLY_PROVENANCE_ITEM
                    ]
                    lastSessionTurnProvenance = finalProvenance
                    yield* turnCtx.emitTurnEvent(
                      EngineTurnEvent.cases.Done.make({
                        ...ev,
                        capabilityProvenance: [...finalProvenance]
                      })
                    )
                    return
                  }
                  yield* turnCtx.emitTurnEvent(ev)
                })
              ).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    if (activeTurnCtx === turnCtx) {
                      activeTurnCtx = undefined
                    }
                  })
                )
              )

              return {
                text: finalText,
                ...(finalUsage !== undefined
                  ? {
                      usage: {
                        inputTokens: finalUsage.inputTokens,
                        outputTokens: finalUsage.outputTokens
                      }
                    }
                  : {})
              }
            }),
          rewind: (req) =>
            Effect.gen(function* () {
              const mode = normalizeProtocolRewindMode(req.mode)
              const snapshotList = snapshots.listTurns()
              const drainPostTarget = (targetTurn: number) =>
                Effect.all(
                  [
                    taskRuntime.retireTasksAfterTurnEffect(targetTurn),
                    subagents.retireAfterTurn
                      ? subagents.retireAfterTurn(ctx.sessionID, targetTurn)
                      : Effect.void
                  ],
                  { discard: true }
                )
              if (req.targetTurn !== undefined) {
                if (req.targetTurn < 0) {
                  return yield* new InvalidRequestError({
                    field: "targetTurn",
                    message: "Rewind targetTurn must be >= 0"
                  })
                }
                if (snapshotList.length === 0) {
                  yield* drainPostTarget(req.targetTurn)
                  const totalUserTurns = truncateHistoryByUserTurns(
                    history,
                    Number.MAX_SAFE_INTEGER
                  ).removedTurns
                  const turnsRemoved = Math.max(0, totalUserTurns - req.targetTurn)
                  if (mode !== "code-only" && turnsRemoved > 0) {
                    history = truncateHistoryByUserTurns(history, turnsRemoved).nextHistory
                  }
                  return {
                    ok: turnsRemoved > 0,
                    rewoundTurns: turnsRemoved,
                    message:
                      turnsRemoved > 0
                        ? `Rewound ${turnsRemoved} turn(s)`
                        : "No turn snapshots recorded yet."
                  }
                }
                const snapRes = yield* snapshots.rewindEffect({
                  selector: { kind: "to-turn", turn: req.targetTurn },
                  mode,
                  force: req.force,
                  fileStateCache,
                  cwd: ctx.cwd,
                  drainAfterTurn: drainPostTarget
                })
                const turnsRemoved =
                  snapRes.ok && snapRes.rewoundTurns > 0
                    ? snapRes.rewoundTurns
                    : Math.max(0, snapshotList.length - req.targetTurn)
                if (mode !== "code-only" && turnsRemoved > 0) {
                  history = truncateHistoryByUserTurns(history, turnsRemoved).nextHistory
                }
                return {
                  ok: snapRes.ok || turnsRemoved > 0,
                  rewoundTurns: turnsRemoved,
                  message: snapRes.message,
                  restoredFiles: snapRes.restoredFiles,
                  removedFiles: snapRes.removedFiles
                }
              }

              const count = req.turns ?? 1
              if (count < 1) {
                return yield* new InvalidRequestError({
                  field: "turns",
                  message: "Rewind turns must be >= 1"
                })
              }
              if (snapshotList.length > 0) {
                const snapRes = yield* snapshots.rewindEffect({
                  selector: { kind: "steps", steps: count },
                  mode,
                  force: req.force,
                  fileStateCache,
                  cwd: ctx.cwd,
                  drainAfterTurn: drainPostTarget
                })
                if (mode !== "code-only" && snapRes.rewoundTurns > 0) {
                  history = truncateHistoryByUserTurns(history, snapRes.rewoundTurns).nextHistory
                }
                return {
                  ok: snapRes.ok,
                  rewoundTurns: snapRes.rewoundTurns,
                  message: snapRes.message,
                  restoredFiles: snapRes.restoredFiles,
                  removedFiles: snapRes.removedFiles
                }
              }
              const truncated = truncateHistoryByUserTurns(history, count)
              const remainingUserTurns = truncateHistoryByUserTurns(
                truncated.nextHistory,
                Number.MAX_SAFE_INTEGER
              ).removedTurns
              yield* drainPostTarget(remainingUserTurns)
              history = truncated.nextHistory
              return {
                ok: true,
                rewoundTurns: truncated.removedTurns,
                message: `Rewound ${truncated.removedTurns} turn(s)`
              }
            }),
          executeCommand: (cmdReq) =>
            Effect.gen(function* () {
              const trimmedCmd = cmdReq.command.trim().replace(/^\/+/, "")
              const parts = trimmedCmd.split(/\s+/)
              const name = (parts[0] ?? "").toLowerCase()
              if (name === "clear") {
                history = []
                lastSessionTurnProvenance = undefined
                fileStateCache.clear()
                return {
                  ok: true,
                  kind: "clear",
                  output: "Cleared session conversation history."
                }
              }
              if (name === "rewind") {
                const argToken = parts[1]
                const parsedSteps =
                  argToken && /^\d+$/.test(argToken) ? Number(argToken) : undefined
                const turnsArg =
                  typeof cmdReq.args?.["turns"] === "number" &&
                  Number.isFinite(cmdReq.args["turns"])
                    ? Math.trunc(cmdReq.args["turns"])
                    : (parsedSteps ?? 1)
                if (turnsArg < 1) {
                  return yield* new InvalidRequestError({
                    field: "turns",
                    message: "Rewind turns must be >= 1"
                  })
                }
                const truncated = truncateHistoryByUserTurns(history, turnsArg)
                const remainingUserTurns = truncateHistoryByUserTurns(
                  truncated.nextHistory,
                  Number.MAX_SAFE_INTEGER
                ).removedTurns
                yield* Effect.all(
                  [
                    taskRuntime.retireTasksAfterTurnEffect(remainingUserTurns),
                    subagents.retireAfterTurn
                      ? subagents.retireAfterTurn(ctx.sessionID, remainingUserTurns)
                      : Effect.void
                  ],
                  { discard: true }
                )
                history = truncated.nextHistory
                return {
                  ok: true,
                  kind: "rewind",
                  output: `Rewound ${truncated.removedTurns} turn(s)`,
                  data: { rewoundTurns: truncated.removedTurns }
                }
              }
              if (name === "compact") {
                const instructions =
                  typeof cmdReq.args?.["instructions"] === "string"
                    ? cmdReq.args["instructions"]
                    : undefined
                const compacted = yield* compaction.compactHistory({
                  sessionId: ctx.sessionID,
                  messages: history,
                  contextWindowTokens,
                  cwd: ctx.cwd,
                  ...(instructions !== undefined ? { focus: instructions } : {})
                })
                history = [...compacted.messages]
                return {
                  ok: true,
                  kind: "compact",
                  output: `Compacted session (${compacted.beforeTokens} -> ${compacted.afterTokens} tokens).`
                }
              }
              if (name === "tasks") {
                return {
                  ok: true,
                  kind: "tasks",
                  output: taskRuntime.formatTaskList()
                }
              }
              return yield* new InvalidRequestError({
                field: "command",
                message: `Unsupported session command '${cmdReq.command}'`
              })
            }),
          getStateSnapshot: () =>
            Effect.sync(() => ({
              history: [...history],
              turnSnapshots: snapshots.listTurns(),
              slashCommands: [
                "clear",
                "compact",
                "tasks",
                "rewind",
                "model",
                "permissions",
                "effort"
              ]
            })),
          dispose: () =>
            Effect.sync(() => {
              sessionActive = false
              unregisterCheckout()
              shellWatchdog.dispose()
            }),
          raw: {
            getHistory: (): ReadonlyArray<EngineChatMessage> => history,
            getLastTurnCapabilityProvenance: () => lastSessionTurnProvenance,
            fileStateCache,
            engineContext: ctx.engineContext
          }
        }
      })
  }
}

export const makeDefaultSessionDriver = makePsionicEngineSessionDriver
