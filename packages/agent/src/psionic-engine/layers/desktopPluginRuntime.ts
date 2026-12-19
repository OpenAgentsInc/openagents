/**
 * `makeDesktopPluginRuntimeLayer` — Pure Effect v4 `PsionicBackendService` runtime for
 * `OpenAgentsEngine` and `apps/desktop` (`#14899` Slice 4).
 *
 * Eliminates the duplicate `engine/psionic-backend/*` turn loop (`4,594` LOC) by driving
 * every session directly through `PsionicEngine`:
 * - `TurnLoopService` + `StreamingToolExecutorService` + `ToolPipeline` + `TurnStepExecutor`
 * - `CompactionService` + `TurnSnapshotsService` + `TaskRuntimeService` + `SessionRunner`
 * - `#sqlite` `SessionCatalogService` + `0o600` `.jsonl` dual projection (lazy-initialized for `<5ms` boot)
 * - Full Desktop `Plugin.Context` compatibility (`NeonProvider`, `PsionicLocal`, `Fireworks`,
 *   `OaWorkerHarness`, `Swarm`, `CoworkVm`, `Rsi`, `ConvexSync`, `WebSearch`, MCP)
 *
 * Zero interior `Effect.runPromise`, zero `new Promise`.
 */
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  Model,
  PermissionSaved,
  Provider,
  Session,
  SessionMessage,
  Tool
} from "../../engine/pluginContract.ts"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { extractToolInputJsonSchema } from "../../dynamicTools.ts"
import {
  formatStreamTruncationRecoveryReminder,
  isTruncatedStreamError,
  stripLegacyStreamInterruptedUserAdvice
} from "../../harness/prefixFingerprint.ts"
import { extractLastAssistantTextFromContext } from "../../plugin/contextAndSpillHelpers.ts"
import { resolveOpenAgentsSessionsRoot, resolveSessionTerminalsDir } from "../../sessionArtifacts.ts"
import type { WorkspaceTool, WorkspaceToolParameters } from "../../tools/workspaceTools.ts"
import {
  CompactionService,
  compilePsionicEngineLayer,
  ProviderRoundStreamEvent,
  PsionicProviderStreamError,
  SessionEventBus,
  SessionRunner,
  TaskRuntimeService,
  TurnLoopService,
  TurnSnapshotsService,
  type CompactionServiceShape,
  type EngineChatMessage,
  type EngineInferenceStreamRequest,
  type EngineToolCall,
  type InferenceProviderRegistryShape,
  type SessionEventBusShape,
  type SessionRunnerShape,
  type TurnLoopServiceShape
} from "../index.ts"
import {
  SessionCatalogService,
  sessionCatalogLayer,
  type SessionCatalogServiceShape
} from "../sqlite/index.ts"
import type { TaskRuntime } from "../TaskRuntimeService.ts"
import type { TurnSnapshotStore } from "../TurnSnapshotsService.ts"
import {
  consumeOpenAiChatResponse,
  createDesktopBuiltInTools,
  extractStoredToolText,
  hookContextToOpenAiPayload,
  storedItemsToHookContextMessages
} from "./desktopPluginCodecAndTools.ts"
import {
  createMcpClientHost,
  createPluginHostRegistries,
  createWebSearchHostState,
  evaluateAndAssertPermissionEffect,
  executeWebSearchQuery,
  initializePluginsInScope,
  rebuildToolRegistryEffect,
  toolKeyOf,
  type PluginHostBridge,
  type PluginHostRegistries
} from "./desktopPluginRegistries.ts"
import {
  PsionicBackendService,
  type BackendBusEvent,
  type BackendSessionCreateInput,
  type BackendSessionInfo,
  type BackendSessionPromptFile,
  type PendingFormSlot,
  type PendingPermissionSlot,
  type PsionicBackendLayerOptions,
  type PsionicRuntimeBackend,
  type StoredMessagePart,
  type StoredSessionItem,
  type StoredToolPart,
  type TrackedJobEntry,
  type TrackedShellProcess
} from "./desktopPluginTypes.ts"

const READ_ONLY_BUILTIN_TOOLS = new Set(["read", "list", "glob", "grep", "todoread", "websearch"])

interface RoundAssistantExtraMeta {
  readonly extraContent?: Record<string, unknown> | undefined
  readonly reasoningDetails?: ReadonlyArray<unknown> | undefined
}

interface ManagedBackendSession {
  readonly info: BackendSessionInfo
  readonly items: Array<StoredSessionItem>
  stagedRevert: { readonly messageID: string; readonly files: boolean } | null
  readonly pendingResumeSynthetics: Array<string>
  readonly engineScope: Scope.Closeable
  readonly runner: SessionRunnerShape
  readonly turnLoop: TurnLoopServiceShape
  readonly compaction: CompactionServiceShape
  readonly snapshots: TurnSnapshotStore
  readonly taskRuntime: TaskRuntime
  readonly bus: SessionEventBusShape
  readonly executedToolPartsById: Map<string, StoredToolPart>
  readonly toolExtraContentById: Map<string, Record<string, unknown>>
  readonly roundExtraMetaByOrdinal: Map<number, RoundAssistantExtraMeta>
  readonly userFilesByOrdinal: Map<number, ReadonlyArray<BackendSessionPromptFile>>
  readonly userIdByOrdinal: Map<number, string>
  readonly userTypeByOrdinal: Map<number, "user" | "synthetic">
  activeAssistantMsgId: string
  transcriptPath: string | null
  turnCounter: number
}

interface SessionCatalogBridge {
  readonly sessionsDir: string | undefined
  readonly appendRecord: (session: ManagedBackendSession, record: Record<string, unknown>) => void
  readonly syncSummary: (
    session: ManagedBackendSession,
    extra?: {
      readonly promptPreview?: string | undefined
      readonly assistantPreview?: string | undefined
      readonly toolText?: string | undefined
    }
  ) => Effect.Effect<void>
}

function makeLazySessionCatalogBridge(
  sessionsDir: string | undefined,
  hostScope: Scope.Scope
): SessionCatalogBridge {
  const dir = sessionsDir?.trim() ? path.resolve(sessionsDir.trim()) : undefined
  if (!dir) {
    return {
      sessionsDir: undefined,
      appendRecord: () => {},
      syncSummary: () => Effect.void
    }
  }

  let catalogResolved = false
  let catalogInstance: SessionCatalogServiceShape | null = null

  const getCatalogEffect = Effect.gen(function* () {
    if (catalogResolved) return catalogInstance
    catalogResolved = true
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const catCtxOpt = yield* Layer.buildWithScope(
      sessionCatalogLayer({ sessionsDir: dir }),
      hostScope
    ).pipe(Effect.option)
    catalogInstance =
      catCtxOpt._tag === "Some" ? Context.get(catCtxOpt.value, SessionCatalogService) : null
    return catalogInstance
  })

  const ensureTranscriptPath = (session: ManagedBackendSession): string => {
    if (session.transcriptPath) return session.transcriptPath
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const safeId = String(session.info.id).replace(/[^a-zA-Z0-9_-]/g, "_")
    const p = path.join(dir, `${safeId}.jsonl`)
    session.transcriptPath = p
    if (!fs.existsSync(p)) {
      const startLine = JSON.stringify({
        type: "session_start",
        sessionId: String(session.info.id),
        title: session.info.title,
        cwd: session.info.directory,
        model: `${session.info.model.providerID}/${session.info.model.id}`,
        createdAt: new Date(session.info.time.created).toISOString()
      })
      try {
        fs.writeFileSync(p, `${startLine}\n`, { encoding: "utf8", mode: 0o600 })
      } catch {
        // Best-effort write
      }
    }
    return p
  }

  return {
    sessionsDir: dir,
    appendRecord: (session, record) => {
      try {
        const p = ensureTranscriptPath(session)
        fs.appendFileSync(p, `${JSON.stringify(record)}\n`, "utf8")
      } catch {
        // Best-effort transcript append
      }
    },
    syncSummary: (session, extra) =>
      Effect.gen(function* () {
        const catalog = yield* getCatalogEffect
        if (!catalog) return
        const filePath = ensureTranscriptPath(session)
        const firstUser =
          session.items.find((i) => i.type === "user")?.text ?? extra?.promptPreview ?? ""
        yield* catalog
          .upsertSession({
            sessionId: String(session.info.id),
            filePath,
            cwd: session.info.directory,
            provider: session.info.model.providerID,
            model: session.info.model.id,
            startedAt: new Date(session.info.time.created).toISOString(),
            updatedAt: new Date(session.info.time.updated).toISOString(),
            turns: session.turnCounter,
            firstPrompt: firstUser.slice(0, 240),
            sessionName: session.info.title,
            totalTokens: 0,
            ...(session.info.parentID
              ? { parentSessionId: String(session.info.parentID), isSubagent: true }
              : {})
          })
          .pipe(Effect.ignore)
      })
  }
}

export function runSessionHooksEffect(
  registries: PluginHostRegistries,
  stage: string,
  event: Record<string, unknown>,
  providerID?: string
): Effect.Effect<void, Error> {
  return Effect.gen(function* () {
    const hooks = registries.sessionHooks.get(stage) ?? []
    for (const h of hooks) {
      if (h.providerID && providerID && h.providerID !== providerID) continue
      yield* h.fn(event).pipe(
        Effect.mapError((err) =>
          err instanceof Error
            ? err
            : new Error(String((err as { message?: unknown })?.message ?? err))
        )
      )
    }
  })
}

function storedItemsToEngineHistory(session: ManagedBackendSession): Array<EngineChatMessage> {
  session.userFilesByOrdinal.clear()
  session.userIdByOrdinal.clear()
  session.userTypeByOrdinal.clear()
  session.roundExtraMetaByOrdinal.clear()

  const out: Array<EngineChatMessage> = []
  let userOrdinal = 0
  let assistantOrdinal = 0

  for (const item of session.items) {
    if (item.type === "user" || item.type === "synthetic") {
      const ord = userOrdinal++
      session.userIdByOrdinal.set(ord, item.id)
      session.userTypeByOrdinal.set(ord, item.type)
      if (item.files && item.files.length > 0) {
        session.userFilesByOrdinal.set(ord, item.files)
      }
      out.push({ role: "user", content: item.text ?? "" })
      continue
    }
    if (item.type === "assistant") {
      const ord = assistantOrdinal++
      if (item.extraContent || item.reasoningDetails) {
        session.roundExtraMetaByOrdinal.set(ord, {
          extraContent: item.extraContent,
          reasoningDetails: item.reasoningDetails
        })
      }
      const parts = item.parts ?? item.content ?? []
      let text = ""
      let reasoning = ""
      const toolCalls: Array<EngineToolCall> = []
      const toolMsgs: Array<EngineChatMessage> = []

      for (const p of parts) {
        if (p.type === "text") text += p.text
        else if (p.type === "reasoning") reasoning += p.text
        else if (p.type === "tool") {
          session.executedToolPartsById.set(p.id, p)
          if (p.extraContent) session.toolExtraContentById.set(p.id, p.extraContent)
          toolCalls.push({
            id: p.id,
            name: p.name,
            arguments: JSON.stringify(p.state.input ?? {}),
            ...(p.extraContent ? { extraContent: p.extraContent } : {})
          })
          toolMsgs.push({
            role: "tool",
            toolCallId: p.id,
            toolName: p.name,
            content: extractStoredToolText(p)
          })
        }
      }
      out.push({
        role: "assistant",
        content: text,
        ...(reasoning.length > 0 ? { reasoningContent: reasoning } : {}),
        ...(item.extraContent ? { extraContent: item.extraContent } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {})
      })
      out.push(...toolMsgs)
    }
  }
  return out
}

function engineMessagesToStoredItems(
  session: ManagedBackendSession,
  messages: ReadonlyArray<EngineChatMessage>
): Array<StoredSessionItem> {
  const out: Array<StoredSessionItem> = []
  const toolResultByCallId = new Map<string, string>()
  for (const m of messages) {
    if (m.role === "tool" && m.toolCallId) {
      toolResultByCallId.set(m.toolCallId, m.content)
    }
  }

  let userOrdinal = 0
  let assistantOrdinal = 0
  const now = Date.now()

  for (const m of messages) {
    if (m.role === "user") {
      const ord = userOrdinal++
      const id = session.userIdByOrdinal.get(ord) ?? String(SessionMessage.ID.create())
      session.userIdByOrdinal.set(ord, id)
      const itemType = session.userTypeByOrdinal.get(ord) ?? "user"
      const files = session.userFilesByOrdinal.get(ord)
      const parts: ReadonlyArray<StoredMessagePart> = [{ type: "text", text: m.content }]
      out.push({
        id,
        type: itemType,
        role: "user",
        text: m.content,
        content: parts,
        parts,
        ...(files ? { files } : {}),
        time: { created: now }
      })
      continue
    }
    if (m.role === "assistant") {
      const ord = assistantOrdinal++
      const roundMeta = session.roundExtraMetaByOrdinal.get(ord)
      const extraContent = m.extraContent ?? roundMeta?.extraContent
      const reasoningDetails = roundMeta?.reasoningDetails
      const parts: Array<StoredMessagePart> = []
      if (m.reasoningContent && m.reasoningContent.length > 0) {
        parts.push({ type: "reasoning", text: m.reasoningContent })
      }
      if (m.content.length > 0) {
        parts.push({ type: "text", text: m.content })
      }
      for (const tc of m.toolCalls ?? []) {
        const cachedPart = session.executedToolPartsById.get(tc.id)
        const tcExtra = tc.extraContent ?? session.toolExtraContentById.get(tc.id)
        if (cachedPart) {
          parts.push(
            tcExtra && !cachedPart.extraContent ? { ...cachedPart, extraContent: tcExtra } : cachedPart
          )
        } else {
          let parsedIn: Record<string, unknown> = {}
          try {
            const c = JSON.parse(tc.arguments) as unknown
            if (typeof c === "object" && c !== null && !Array.isArray(c)) {
              parsedIn = c as Record<string, unknown>
            }
          } catch {
            parsedIn = {}
          }
          const txt = toolResultByCallId.get(tc.id) ?? ""
          parts.push({
            type: "tool",
            id: tc.id,
            name: tc.name,
            ...(tcExtra ? { extraContent: tcExtra } : {}),
            state: {
              status: "completed",
              input: parsedIn,
              content: [{ type: "text", text: txt }]
            },
            time: { ran: now, completed: now }
          })
        }
      }
      out.push({
        id: String(SessionMessage.ID.create()),
        type: "assistant",
        role: "assistant",
        content: parts,
        parts,
        ...(extraContent ? { extraContent } : {}),
        ...(reasoningDetails ? { reasoningDetails } : {}),
        time: { created: now, completed: now }
      })
    }
  }
  return out
}

function toWorkspaceParameters(rawSchema: unknown): WorkspaceToolParameters {
  const json = extractToolInputJsonSchema(rawSchema)
  if (typeof json === "object" && json !== null && !Array.isArray(json)) {
    const rec = json as Record<string, unknown>
    const props =
      typeof rec["properties"] === "object" && rec["properties"] !== null && !Array.isArray(rec["properties"])
        ? (rec["properties"] as WorkspaceToolParameters["properties"])
        : {}
    const req = Array.isArray(rec["required"])
      ? rec["required"].filter((k): k is string => typeof k === "string")
      : []
    return { type: "object", properties: props, required: req }
  }
  return { type: "object", properties: {}, required: [] }
}

function buildDesktopWorkspaceToolsForSession(
  session: ManagedBackendSession,
  registries: PluginHostRegistries,
  catalogBridge: SessionCatalogBridge,
  emitEvent: (ev: BackendBusEvent) => void
): ReadonlyArray<WorkspaceTool> {
  const sid = String(session.info.id)

  const invokeToolById = (
    targetId: string,
    args: unknown,
    callId: string,
    signal?: AbortSignal
  ): Effect.Effect<Tool.Result<any>, Tool.Error> => {
    const found =
      registries.tools.get(targetId) ??
      [...registries.tools.values()].find((t) => toolKeyOf(t) === targetId || t.name === targetId)
    if (!found) {
      return Effect.fail(new Tool.Error({ message: `Unknown tool "${targetId}".` }))
    }
    let nestedSeq = 0
    const invokeNestedWithHooks = (
      parentName: string,
      nestedId: string,
      nestedArgs: unknown
    ): Effect.Effect<Tool.Result<any>, Tool.Error> =>
      Effect.gen(function* () {
        const nestedCallId = `${callId}:sub_${++nestedSeq}`
        const isCodeMode = parentName === "execute_batch"
        const nestedBeforeEv: Record<string, unknown> = {
          id: nestedCallId,
          sessionID: sid,
          messageID: session.activeAssistantMsgId,
          agent: session.info.agent,
          tool: nestedId,
          input:
            typeof nestedArgs === "object" && nestedArgs !== null && !Array.isArray(nestedArgs)
              ? { ...(nestedArgs as Record<string, unknown>) }
              : {},
          ...(isCodeMode ? { codemode: true } : {})
        }
        for (const hook of registries.toolHooksBefore) {
          const hRes = yield* hook(nestedBeforeEv as any).pipe(Effect.result)
          if (hRes._tag === "Failure") {
            const msg = String((hRes.failure as { message?: unknown })?.message ?? hRes.failure)
            return yield* Effect.fail(new Tool.Error({ message: msg }))
          }
        }
        const effName = String(nestedBeforeEv["tool"] ?? nestedId)
        const effArgs = nestedBeforeEv["input"]
        const nestedExec = yield* invokeToolById(effName, effArgs, nestedCallId, signal).pipe(Effect.result)
        const nestedOk = nestedExec._tag === "Success"
        const nestedErrMsg = !nestedOk
          ? String((nestedExec.failure as { message?: unknown })?.message ?? nestedExec.failure)
          : ""
        const nestedContent: ReadonlyArray<Record<string, unknown>> = nestedOk
          ? ((nestedExec.success.content as ReadonlyArray<Record<string, unknown>>) ?? [])
          : [{ type: "text", text: nestedErrMsg }]
        const nestedMeta =
          nestedOk && typeof nestedExec.success.metadata === "object" && nestedExec.success.metadata !== null
            ? (nestedExec.success.metadata as Record<string, unknown>)
            : undefined
        const nestedAfterEv: Record<string, unknown> = {
          id: nestedCallId,
          sessionID: sid,
          messageID: session.activeAssistantMsgId,
          agent: session.info.agent,
          tool: effName,
          input: effArgs,
          status: nestedOk ? "completed" : "error",
          result: {
            content: nestedContent,
            ...(nestedMeta ? { metadata: nestedMeta } : {})
          },
          ...(nestedOk ? {} : { error: { message: nestedErrMsg } }),
          ...(isCodeMode ? { codemode: true } : {})
        }
        for (const hook of registries.toolHooksAfter) {
          yield* hook(nestedAfterEv as any).pipe(Effect.orElseSucceed(() => undefined))
        }
        if (!nestedOk) {
          return yield* Effect.fail(new Tool.Error({ message: nestedErrMsg }))
        }
        const finalNestedRes = (nestedAfterEv["result"] as {
          content?: ReadonlyArray<Record<string, unknown>>
          metadata?: Record<string, unknown>
        }) ?? { content: nestedContent }
        return {
          ...nestedExec.success,
          content: (finalNestedRes.content ?? nestedContent) as any,
          ...(finalNestedRes.metadata
            ? { metadata: finalNestedRes.metadata }
            : nestedMeta
              ? { metadata: nestedMeta }
              : {})
        }
      })

    const toolCtx = {
      sessionID: sid,
      messageID: session.activeAssistantMsgId,
      callID: callId,
      agent: session.info.agent,
      cwd: session.info.directory,
      abort: signal,
      progress: (meta: unknown) =>
        Effect.sync(() => {
          emitEvent({
            type: "session.tool.progress",
            data: { sessionID: sid, id: callId, progress: meta, metadata: meta }
          })
        }),
      tool: {
        call: (nestedId: string, nestedArgs: unknown) =>
          invokeNestedWithHooks(found.name, nestedId, nestedArgs)
      }
    } as unknown as Tool.Context

    let decodedArgs: unknown = args
    if (Schema.isSchema(found.input)) {
      try {
        decodedArgs = Schema.decodeUnknownSync(
          found.input as Schema.Codec<unknown, unknown, never, never>
        )(args)
      } catch (err) {
        return Effect.fail(
          new Tool.Error({
            message: `Invalid arguments for tool "${found.name}": ${err instanceof Error ? err.message : String(err)}`
          })
        )
      }
    }
    return (found.execute(decodedArgs as never, toolCtx) as Effect.Effect<Tool.Result<any>, Tool.Error>).pipe(
      Effect.catchDefect((defect) =>
        Effect.fail(
          new Tool.Error({
            message: defect instanceof Error ? defect.message : String(defect)
          })
        )
      )
    )
  }

  const makeWrappedTool = (exposedName: string, info: Tool.Info): WorkspaceTool => {
    const isRo = READ_ONLY_BUILTIN_TOOLS.has(exposedName)
    return {
      name: exposedName,
      description: info.description ?? "",
      origin: "builtin",
      parameters: toWorkspaceParameters(info.input),
      readOnly: isRo,
      concurrencySafe: isRo,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => isRo,
      isConcurrencySafe: () => isRo,
      isDestructive: () => false,
      summarizeArgs: (raw) => raw.slice(0, 80),
      executeRaw: (rawArgs, wsCtx) =>
        Effect.gen(function* () {
          const callId = wsCtx.toolCallId ?? `call_${randomUUID().slice(0, 8)}`
          const startedAt = Date.now()
          let initialInput: Record<string, unknown> = {}
          try {
            const parsed = JSON.parse(rawArgs || "{}") as unknown
            if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
              initialInput = parsed as Record<string, unknown>
            }
          } catch {
            initialInput = {}
          }

          const beforeEv: Record<string, unknown> = {
            id: callId,
            sessionID: sid,
            messageID: session.activeAssistantMsgId,
            agent: session.info.agent,
            tool: exposedName,
            input: initialInput
          }
          for (const hook of registries.toolHooksBefore) {
            const hookRes = yield* hook(beforeEv as any).pipe(Effect.result)
            if (hookRes._tag === "Failure") {
              const msg = String((hookRes.failure as { message?: unknown })?.message ?? hookRes.failure)
              const effInput = (beforeEv["input"] as Record<string, unknown>) ?? {}
              emitEvent({
                type: "session.tool.called",
                data: { sessionID: sid, id: callId, name: String(beforeEv["tool"]), input: effInput }
              })
              emitEvent({
                type: "session.tool.failed",
                data: {
                  sessionID: sid,
                  id: callId,
                  name: String(beforeEv["tool"]),
                  error: { message: msg },
                  content: [{ type: "text", text: msg }]
                }
              })
              const deniedPart: StoredToolPart = {
                type: "tool",
                id: callId,
                name: String(beforeEv["tool"]),
                state: {
                  status: "error",
                  input: effInput,
                  content: [{ type: "text", text: msg }]
                },
                time: { ran: startedAt, completed: Date.now() }
              }
              session.executedToolPartsById.set(callId, deniedPart)
              return { ok: false, preview: "blocked by hook", content: msg }
            }
          }

          const effectiveToolName = String(beforeEv["tool"] ?? exposedName)
          const effectiveInput =
            typeof beforeEv["input"] === "object" && beforeEv["input"] !== null
              ? (beforeEv["input"] as Record<string, unknown>)
              : {}
          emitEvent({
            type: "session.tool.called",
            data: { sessionID: sid, id: callId, name: effectiveToolName, input: effectiveInput }
          })

          const execRes = yield* invokeToolById(
            effectiveToolName,
            effectiveInput,
            callId,
            wsCtx.signal
          ).pipe(Effect.result)

          const isOk = execRes._tag === "Success"
          const rawErrMsg = !isOk
            ? String((execRes.failure as { message?: unknown })?.message ?? execRes.failure)
            : ""
          const initialContent: ReadonlyArray<Record<string, unknown>> = isOk
            ? ((execRes.success.content as ReadonlyArray<Record<string, unknown>>) ?? [])
            : [{ type: "text", text: rawErrMsg }]
          const initialMeta =
            isOk && typeof execRes.success.metadata === "object" && execRes.success.metadata !== null
              ? (execRes.success.metadata as Record<string, unknown>)
              : undefined

          const afterEv: Record<string, unknown> = {
            id: callId,
            sessionID: sid,
            messageID: session.activeAssistantMsgId,
            agent: session.info.agent,
            tool: effectiveToolName,
            input: effectiveInput,
            status: isOk ? "completed" : "error",
            result: {
              content: initialContent,
              ...(initialMeta ? { metadata: initialMeta } : {})
            },
            ...(isOk ? {} : { error: { message: rawErrMsg } })
          }
          for (const hook of registries.toolHooksAfter) {
            yield* hook(afterEv as any).pipe(Effect.orElseSucceed(() => undefined))
          }

          const finalResult = (afterEv["result"] as {
            content?: ReadonlyArray<Record<string, unknown>>
            metadata?: Record<string, unknown>
          }) ?? { content: initialContent }
          const finalContent = finalResult.content ?? initialContent
          const finalMeta = finalResult.metadata ?? initialMeta
          const completedAt = Date.now()

          catalogBridge.appendRecord(session, {
            type: "tool_call",
            sessionId: sid,
            toolCallId: callId,
            toolName: effectiveToolName,
            status: isOk ? "completed" : "error",
            timestamp: new Date(completedAt).toISOString()
          })

          if (isOk) {
            emitEvent({
              type: "session.tool.success",
              data: {
                sessionID: sid,
                id: callId,
                name: effectiveToolName,
                content: finalContent,
                ...(finalMeta ? { metadata: finalMeta } : {})
              }
            })
          } else {
            emitEvent({
              type: "session.tool.failed",
              data: {
                sessionID: sid,
                id: callId,
                name: effectiveToolName,
                error: { message: rawErrMsg },
                content: finalContent
              }
            })
          }

          const part: StoredToolPart = {
            type: "tool",
            id: callId,
            name: effectiveToolName,
            state: {
              status: isOk ? "completed" : "error",
              input: effectiveInput,
              content: finalContent,
              ...(finalMeta ? { metadata: finalMeta } : {})
            },
            time: { ran: startedAt, completed: completedAt }
          }
          session.executedToolPartsById.set(callId, part)
          const textOut = extractStoredToolText(part) || (isOk ? "" : rawErrMsg)
          return {
            ok: isOk,
            preview: isOk ? "completed" : "error",
            content: textOut
          }
        })
    }
  }

  const byName = new Map<string, WorkspaceTool>()
  for (const [key, info] of registries.tools.entries()) {
    byName.set(key, makeWrappedTool(key, info))
    if (!byName.has(info.name)) {
      byName.set(info.name, makeWrappedTool(info.name, info))
    }
  }
  return [...byName.values()]
}

function makeSessionInferenceRegistry(
  getSession: () => ManagedBackendSession,
  registries: PluginHostRegistries,
  fetchImpl: typeof fetch,
  emitEvent: (ev: BackendBusEvent) => void
): InferenceProviderRegistryShape {
  const streamRound = (
    req: EngineInferenceStreamRequest
  ): Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const session = getSession()
        const sid = String(session.info.id)
        const signal = req.signal

        const initialRef = Model.Ref.make({
          providerID: Provider.ID.make(session.info.model.providerID),
          id: Model.ID.make(session.info.model.id)
        })
        const resolveEv: Record<string, unknown> = {
          sessionID: sid,
          agent: session.info.agent,
          model: initialRef,
          kind: "primary"
        }
        yield* runSessionHooksEffect(
          registries,
          "experimental.model.resolve",
          resolveEv,
          session.info.model.providerID
        ).pipe(Effect.orElseSucceed(() => undefined))

        const resolvedModel = resolveEv["model"] as { providerID: unknown; id: unknown }
        const providerID = String(resolvedModel?.providerID ?? session.info.model.providerID)
        const modelID = String(resolvedModel?.id ?? session.info.model.id)
        const providerEntry = registries.providers.get(providerID)
        const modelInfo = providerEntry?.models.find((m: Model.Info) => String(m.id) === modelID)
        const supportsTools = modelInfo?.capabilities?.tools !== false

        const agentInfo =
          registries.agents.get(session.info.agent) ??
          registries.agents.get(registries.defaultAgentId)
        const toolsMap: Record<string, { description: string; input: unknown }> = {}
        if (supportsTools) {
          for (const [, t] of registries.tools.entries()) {
            if ((t.options?.namespace?.trim() ?? "") !== "" || t.options?.codemode !== false) {
              continue
            }
            toolsMap[t.name] = {
              description: t.description ?? "",
              input: extractToolInputJsonSchema(t.input)
            }
          }
        }
        const settings = (providerEntry?.info?.settings ?? {}) as Record<string, unknown>
        const baseUrl = String(settings["baseURL"] ?? "http://127.0.0.1/v1").replace(/\/+$/, "")
        const apiKey = typeof settings["apiKey"] === "string" ? settings["apiKey"] : ""
        const endpointUrl = baseUrl.endsWith("/chat/completions")
          ? baseUrl
          : `${baseUrl}/chat/completions`

        const queue = yield* Queue.unbounded<
          ProviderRoundStreamEvent,
          PsionicProviderStreamError | Cause.Done
        >()

        const pump = Effect.gen(function* () {
          let injectTruncationCueOnRetry = false
          const roundStoredItems = engineMessagesToStoredItems(
            session,
            req.messages as ReadonlyArray<EngineChatMessage>
          )
          const assistantOrdinal = roundStoredItems.filter((i) => i.type === "assistant").length

          for (let attempt = 1; ; attempt += 1) {
            const systemBlocks: Array<{ type: string; text: string }> =
              agentInfo?.system && String(agentInfo.system).trim().length > 0
                ? [{ type: "text", text: String(agentInfo.system) }]
                : []
            const contextMessages = storedItemsToHookContextMessages(roundStoredItems)
            const contextEv: Record<string, unknown> = {
              sessionID: sid,
              agent: session.info.agent,
              model: Model.Ref.make({
                providerID: Provider.ID.make(providerID),
                id: Model.ID.make(modelID)
              }),
              system: systemBlocks,
              messages: contextMessages,
              tools: { ...toolsMap },
              toolChoice: "auto"
            }
            yield* runSessionHooksEffect(registries, "context", contextEv, providerID).pipe(
              Effect.mapError(
                (err) =>
                  new PsionicProviderStreamError({
                    provider: providerID,
                    message: err.message,
                    retryable: false
                  })
              )
            )

            const payloadMessages = [...((contextEv["messages"] as Array<unknown>) ?? [])]
            if (injectTruncationCueOnRetry) {
              const serializedTail = JSON.stringify(payloadMessages[payloadMessages.length - 1] ?? "")
              if (!serializedTail.includes("[Stream Truncation Recovery]")) {
                payloadMessages.push({
                  role: "user",
                  content: [{ type: "text", text: formatStreamTruncationRecoveryReminder() }]
                })
              }
            }
            const openAiPayload = hookContextToOpenAiPayload({
              modelId: modelID,
              system: (contextEv["system"] as Array<{ type: string; text?: string }>) ?? [],
              messages: payloadMessages,
              tools: supportsTools
                ? ((contextEv["tools"] as Record<string, { description?: string; input?: unknown }>) ?? {})
                : {},
              toolChoice: contextEv["toolChoice"]
            })
            const baseHeaders: Record<string, string> = { "content-type": "application/json" }
            if (apiKey.trim().length > 0) baseHeaders["authorization"] = `Bearer ${apiKey.trim()}`
            const initialReq = new Request(endpointUrl, {
              method: "POST",
              headers: baseHeaders,
              body: JSON.stringify(openAiPayload),
              ...(signal ? { signal } : {})
            })
            const httpReqEv: Record<string, unknown> = {
              sessionID: sid,
              providerID,
              model: contextEv["model"],
              kind: "primary",
              request: initialReq
            }

            const roundAttempt = yield* Effect.gen(function* () {
              yield* runSessionHooksEffect(registries, "http.request", httpReqEv, providerID)
              const activeReq = httpReqEv["request"] as Request
              const rawResp = yield* Effect.tryPromise({
                try: () => fetchImpl(activeReq),
                catch: (e) => e
              })
              const httpRespEv: Record<string, unknown> = {
                sessionID: sid,
                providerID,
                model: contextEv["model"],
                kind: "primary",
                request: activeReq,
                response: rawResp
              }
              yield* runSessionHooksEffect(registries, "http.response", httpRespEv, providerID)
              const finalResp = httpRespEv["response"] as Response
              if (!finalResp.ok) {
                const errBody = yield* Effect.tryPromise({
                  try: () => finalResp.text(),
                  catch: () => ""
                })
                let parsedErrMsg = errBody.trim()
                if (parsedErrMsg.startsWith("{")) {
                  try {
                    const errJson = JSON.parse(parsedErrMsg) as {
                      error?: { message?: unknown } | string
                      message?: unknown
                    }
                    if (typeof errJson.error === "string" && errJson.error.trim()) {
                      parsedErrMsg = errJson.error.trim()
                    } else if (
                      typeof errJson.error === "object" &&
                      errJson.error !== null &&
                      typeof errJson.error.message === "string" &&
                      errJson.error.message.trim()
                    ) {
                      parsedErrMsg = errJson.error.message.trim()
                    } else if (typeof errJson.message === "string" && errJson.message.trim()) {
                      parsedErrMsg = errJson.message.trim()
                    }
                  } catch {
                    // Keep raw body
                  }
                }
                return yield* Effect.fail({
                  message: parsedErrMsg || `HTTP ${finalResp.status}`,
                  status: finalResp.status
                })
              }
              return yield* Effect.tryPromise({
                try: () =>
                  consumeOpenAiChatResponse(finalResp, {
                    onReasoningDelta: (delta) => {
                      emitEvent({ type: "session.reasoning.delta", data: { sessionID: sid, delta } })
                      Queue.offerUnsafe(queue, ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: delta }))
                    },
                    onTextDelta: (delta) => {
                      emitEvent({ type: "session.text.delta", data: { sessionID: sid, delta } })
                      Queue.offerUnsafe(queue, ProviderRoundStreamEvent.cases.Delta.make({ text: delta }))
                    },
                    onToolInputStarted: (id, name) => {
                      emitEvent({ type: "session.tool.input.started", data: { sessionID: sid, id, name } })
                      Queue.offerUnsafe(
                        queue,
                        ProviderRoundStreamEvent.cases.ToolCallDraft.make({ id, name, argumentsLength: 0 })
                      )
                    }
                  }),
                catch: (e) => e
              })
            }).pipe(Effect.result)

            if (roundAttempt._tag === "Success") {
              const parsed = roundAttempt.success
              session.activeAssistantMsgId = String(SessionMessage.ID.create())
              if (parsed.extraContent || parsed.reasoningDetails) {
                session.roundExtraMetaByOrdinal.set(assistantOrdinal, {
                  extraContent: parsed.extraContent,
                  reasoningDetails: parsed.reasoningDetails
                })
              }
              emitEvent({
                type: "session.usage.recorded",
                data: {
                  sessionID: sid,
                  tokens: {
                    input: Math.max(0, parsed.usage.inputTokens - parsed.usage.cacheReadTokens),
                    output: parsed.usage.outputTokens,
                    reasoning: parsed.usage.reasoningTokens,
                    cache: { read: parsed.usage.cacheReadTokens, write: 0 }
                  },
                  cost: 0
                }
              })
              const engineCalls: Array<EngineToolCall> = parsed.toolCalls.map((tc) => {
                if (tc.extraContent) {
                  session.toolExtraContentById.set(tc.id, tc.extraContent)
                }
                return {
                  id: tc.id,
                  name: tc.name,
                  arguments: tc.rawArguments,
                  ...(tc.extraContent ? { extraContent: tc.extraContent } : {})
                }
              })
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.Done.make({
                  text: parsed.text,
                  ...(parsed.reasoning.length > 0 ? { reasoningText: parsed.reasoning } : {}),
                  ...(parsed.extraContent ? { extraContent: parsed.extraContent } : {}),
                  toolCalls: engineCalls,
                  usage: {
                    inputTokens: parsed.usage.inputTokens,
                    outputTokens: parsed.usage.outputTokens,
                    ...(parsed.usage.cacheReadTokens > 0
                      ? { cachedInputTokens: parsed.usage.cacheReadTokens }
                      : {})
                  }
                })
              )
              return
            }

            if (signal?.aborted || session.runner.interruption(sid) !== undefined) {
              return
            }

            const rawErr = roundAttempt.failure as { message?: unknown; status?: unknown }
            const rawErrMsg =
              rawErr instanceof Error ? rawErr.message : String(rawErr?.message ?? rawErr)
            const errMsg = stripLegacyStreamInterruptedUserAdvice(rawErrMsg) || rawErrMsg
            const errStatus = typeof rawErr?.status === "number" ? rawErr.status : undefined
            const truncatedErr = isTruncatedStreamError(errMsg)
            const retryEv: Record<string, unknown> = {
              sessionID: sid,
              attempt,
              error: { message: errMsg, ...(errStatus !== undefined ? { status: errStatus } : {}) },
              decision: truncatedErr ? { retry: true, delay: 400 } : { retry: false }
            }
            yield* runSessionHooksEffect(registries, "retry", retryEv, providerID).pipe(
              Effect.orElseSucceed(() => undefined)
            )
            const decision = retryEv["decision"] as { retry?: boolean; delay?: number } | undefined
            if (decision?.retry === true && attempt < 4) {
              if (truncatedErr) {
                injectTruncationCueOnRetry = true
              }
              yield* Effect.sleep(Duration.millis(Math.max(10, decision.delay ?? 250)))
              continue
            }
            return yield* Effect.fail(
              new PsionicProviderStreamError({
                provider: providerID,
                ...(errStatus !== undefined ? { status: errStatus } : {}),
                message: errMsg,
                retryable: false
              })
            )
          }
        })

        yield* Effect.forkScoped(
          pump.pipe(
            Effect.matchCauseEffect({
              onFailure: (cause) => Effect.sync(() => { Queue.failCauseUnsafe(queue, cause) }),
              onSuccess: () => Effect.sync(() => { Queue.endUnsafe(queue) })
            })
          )
        )
        return Stream.fromQueue(queue)
      })
    )

  return {
    streamRaw: (req) => streamRound(req),
    streamRound,
    prewarmPrefix: () => Effect.void,
    abortPrewarm: () => Effect.void
  }
}

function createManagedSessionEffect(input: {
  readonly createReq: BackendSessionCreateInput
  readonly fallbackCwd: string
  readonly sessionsDir: string | undefined
  readonly registries: PluginHostRegistries
  readonly fetchImpl: typeof fetch
  readonly hostScope: Scope.Scope
  readonly catalogBridge: SessionCatalogBridge
  readonly emitEvent: (ev: BackendBusEvent) => void
  readonly explicitId?: string | undefined
}): Effect.Effect<ManagedBackendSession> {
  return Effect.gen(function* () {
    const now = Date.now()
    const id = input.explicitId?.trim()
      ? Session.ID.make(input.explicitId.trim())
      : Session.ID.create()
    const rawId = String(id)
    const dir = input.createReq.location?.directory?.trim() || input.fallbackCwd
    const model = input.createReq.model
      ? { providerID: String(input.createReq.model.providerID), id: String(input.createReq.model.id) }
      : { ...input.registries.defaultModelRef }
    const agent = input.createReq.agent ? String(input.createReq.agent) : input.registries.defaultAgentId
    const parentID = input.createReq.parentID ? Session.ID.make(String(input.createReq.parentID)) : undefined
    const title = input.createReq.title?.trim() || "New Session"

    let managedRef!: ManagedBackendSession
    const sessionsRoot = resolveOpenAgentsSessionsRoot(input.sessionsDir)
    const tasksDir = resolveSessionTerminalsDir(rawId, sessionsRoot)
    const snapshotDir = input.sessionsDir
      ? path.join(path.resolve(input.sessionsDir), "snapshots", rawId)
      : undefined

    const engineScope = yield* Scope.make()
    yield* Scope.addFinalizer(input.hostScope, Scope.close(engineScope, Exit.void))
    const engineCtx = yield* Layer.buildWithScope(
      compilePsionicEngineLayer({
        sessionId: rawId,
        ...(snapshotDir ? { snapshotDir } : {}),
        tasksDir,
        initialPermissionMode: "bypassPermissions",
        inferenceProvider: makeSessionInferenceRegistry(
          () => managedRef,
          input.registries,
          input.fetchImpl,
          input.emitEvent
        )
      }),
      engineScope
    )

    const info: BackendSessionInfo = {
      id,
      ...(parentID ? { parentID } : {}),
      title,
      agent,
      model,
      directory: dir,
      location: { directory: dir },
      ...(input.createReq.metadata ? { metadata: { ...input.createReq.metadata } } : {}),
      time: { created: now, updated: now }
    }

    managedRef = {
      info,
      items: [],
      stagedRevert: null,
      pendingResumeSynthetics: [],
      engineScope,
      runner: Context.get(engineCtx, SessionRunner),
      turnLoop: Context.get(engineCtx, TurnLoopService),
      compaction: Context.get(engineCtx, CompactionService),
      snapshots: Context.get(engineCtx, TurnSnapshotsService),
      taskRuntime: Context.get(engineCtx, TaskRuntimeService),
      bus: Context.get(engineCtx, SessionEventBus),
      executedToolPartsById: new Map(),
      toolExtraContentById: new Map(),
      roundExtraMetaByOrdinal: new Map(),
      userFilesByOrdinal: new Map(),
      userIdByOrdinal: new Map(),
      userTypeByOrdinal: new Map(),
      activeAssistantMsgId: String(SessionMessage.ID.create()),
      transcriptPath: null,
      turnCounter: 0
    }

    yield* input.catalogBridge.syncSummary(managedRef)
    input.emitEvent({
      type: "session.created",
      data: {
        sessionID: rawId,
        id: rawId,
        ...(parentID ? { parentID: String(parentID) } : {}),
        title,
        agent,
        location: { directory: dir },
        metadata: info.metadata ?? {}
      }
    })
    return managedRef
  })
}

function executeSessionTurnOnPsionicEngine(
  session: ManagedBackendSession,
  deps: {
    readonly registries: PluginHostRegistries
    readonly catalogBridge: SessionCatalogBridge
    readonly fetchImpl: typeof fetch
    readonly emitEvent: (ev: BackendBusEvent) => void
    readonly jobs: Map<string, TrackedJobEntry>
    readonly onSlotAcquired?: (() => Effect.Effect<void>) | undefined
    readonly onScheduleFollowupTurn?: ((session: ManagedBackendSession) => Effect.Effect<void>) | undefined
  }
): Effect.Effect<void> {
  return Effect.scoped(
    Effect.gen(function* () {
      const sid = String(session.info.id)
      const acquired = yield* session.runner.acquireTurnSlot(sid)
      const signal = acquired.slot.abortController.signal
      const turnNumber = ++session.turnCounter
      const turnId = `turn_${turnNumber}`
      acquired.slot.setTurnId(turnId)

      yield* Effect.addFinalizer(() => acquired.release)
      if (deps.onSlotAcquired) {
        yield* deps.onSlotAcquired()
      }
      yield* session.bus.publish({
        sessionId: sid,
        kind: "turn.started",
        turnId,
        payload: { turnNumber }
      })
      deps.emitEvent({ type: "session.execution.started", data: { sessionID: sid } })

      const isAborted = (): boolean =>
        signal.aborted || session.runner.interruption(sid) !== undefined

      const finishTurn = (
        outcome: "succeeded" | "failed" | "interrupted",
        err?: { readonly message: string; readonly status?: number | undefined }
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          const now = Date.now()
          session.info.time.updated = now
          session.items.push({
            id: `idle_${randomUUID().slice(0, 8)}`,
            type: "idle",
            outcome,
            ...(err ? { error: err } : {}),
            time: { created: now }
          })
          yield* session.bus.publish({
            sessionId: sid,
            kind: outcome === "interrupted" ? "turn.aborted" : "turn.completed",
            turnId,
            payload: { outcome, ...(err ? { error: err.message } : {}) }
          })
          deps.emitEvent({
            type: `session.execution.${outcome}`,
            data: { sessionID: sid, ...(err ? { error: err } : {}) }
          })
          yield* deps.catalogBridge.syncSummary(session)
        })

      const runLoop = Effect.gen(function* () {
        while (true) {
          if (isAborted()) {
            yield* finishTurn("interrupted")
            return
          }

          const lastPromptIdx = (() => {
            for (let i = session.items.length - 1; i >= 0; i -= 1) {
              const t = session.items[i]!.type
              if (t === "user" || t === "synthetic") return i
            }
            return -1
          })()
          if (lastPromptIdx < 0) {
            yield* finishTurn("succeeded")
            return
          }

          const promptItem = session.items[lastPromptIdx]!
          const priorItems = session.items.slice(0, lastPromptIdx)
          session.items.splice(0, session.items.length, ...priorItems)
          const baseHistory = storedItemsToEngineHistory(session)
          const promptUserOrd = session.userIdByOrdinal.size
          session.userIdByOrdinal.set(promptUserOrd, promptItem.id)
          session.userTypeByOrdinal.set(
            promptUserOrd,
            promptItem.type === "synthetic" ? "synthetic" : "user"
          )
          if (promptItem.files && promptItem.files.length > 0) {
            session.userFilesByOrdinal.set(promptUserOrd, promptItem.files)
          }
          // Keep full items visible during in-flight turn for `sessions.context()`
          session.items.push(promptItem)

          const tools = buildDesktopWorkspaceToolsForSession(
            session,
            deps.registries,
            deps.catalogBridge,
            deps.emitEvent
          )

          let committedMessages: ReadonlyArray<EngineChatMessage> | null = null
          let finalAssistantText = ""
          const executedToolsInTurn: Array<string> = []

          const turnExit = yield* session.turnLoop
            .streamTurn({
              sessionId: sid,
              turnNumber,
              userPrompt: promptItem.text ?? "",
              cwd: session.info.directory,
              confineWorkspace: false,
              baseUrl: "http://127.0.0.1/v1",
              model: session.info.model.id,
              provider: session.info.model.providerID,
              history: baseHistory,
              onHistoryCommitted: (nextHistory) => {
                committedMessages = nextHistory
                const rebuilt = engineMessagesToStoredItems(session, nextHistory)
                session.items.splice(0, session.items.length, ...rebuilt)
              },
              tools,
              signal,
              fetchImpl: deps.fetchImpl,
              commitPartialOnAbort: true,
              acquireSlot: false
            })
            .pipe(
              Stream.runForEach((ev) =>
                Effect.sync(() => {
                  if (ev._tag === "ToolCallResult") {
                    executedToolsInTurn.push(ev.name)
                  } else if (ev._tag === "Done") {
                    finalAssistantText = ev.text
                  }
                })
              ),
              Effect.exit
            )

          if (Exit.isFailure(turnExit)) {
            if (isAborted() || Cause.hasInterruptsOnly(turnExit.cause)) {
              yield* finishTurn("interrupted")
              return
            }
            const failureOpt = turnExit.cause.reasons.find((r) => r._tag === "Fail")
            const errObj = failureOpt?._tag === "Fail" ? failureOpt.error : Cause.squash(turnExit.cause)
            const msg =
              errObj instanceof Error
                ? errObj.message
                : String((errObj as { message?: unknown })?.message ?? errObj)
            const status =
              typeof (errObj as { statusCode?: unknown })?.statusCode === "number"
                ? ((errObj as { statusCode: number }).statusCode)
                : undefined
            yield* finishTurn("failed", { message: msg, ...(status !== undefined ? { status } : {}) })
            return
          }

          if (isAborted()) {
            yield* finishTurn("interrupted")
            return
          }

          if (committedMessages) {
            deps.catalogBridge.appendRecord(session, {
              type: "assistant_turn",
              sessionId: sid,
              text: finalAssistantText,
              toolCalls: executedToolsInTurn,
              timestamp: new Date().toISOString()
            })
            yield* deps.catalogBridge.syncSummary(session, {
              assistantPreview: finalAssistantText,
              toolText: executedToolsInTurn.join(" ")
            })
          }

          // Title generation for untitled primary sessions
          const providerID = session.info.model.providerID
          const modelID = session.info.model.id
          if (!session.info.parentID && session.info.title === "New Session") {
            const titleEv: Record<string, unknown> = {
              sessionID: sid,
              messages: storedItemsToHookContextMessages(session.items),
              result: undefined
            }
            yield* runSessionHooksEffect(deps.registries, "title", titleEv, providerID).pipe(
              Effect.orElseSucceed(() => undefined)
            )
            if (typeof titleEv["result"] === "string" && titleEv["result"].trim().length > 0) {
              session.info.title = titleEv["result"].trim()
            } else {
              const initialRef = Model.Ref.make({
                providerID: Provider.ID.make(providerID),
                id: Model.ID.make(modelID)
              })
              const titleResolveEv: Record<string, unknown> = {
                sessionID: sid,
                agent: session.info.agent,
                model: initialRef,
                kind: "title"
              }
              yield* runSessionHooksEffect(
                deps.registries,
                "experimental.model.resolve",
                titleResolveEv,
                providerID
              ).pipe(Effect.orElseSucceed(() => undefined))
              const tModelRef = titleResolveEv["model"] as { providerID: unknown; id: unknown }
              const tProviderID = String(tModelRef?.providerID ?? providerID)
              const tModelID = String(tModelRef?.id ?? modelID)
              const tProvEntry = deps.registries.providers.get(tProviderID)
              const tSettings = (tProvEntry?.info?.settings ?? {}) as Record<string, unknown>
              const tBaseUrl = String(tSettings["baseURL"] ?? "http://127.0.0.1/v1").replace(/\/+$/, "")
              const tApiKey = typeof tSettings["apiKey"] === "string" ? tSettings["apiKey"] : ""
              const tEndpoint = tBaseUrl.endsWith("/chat/completions") ? tBaseUrl : `${tBaseUrl}/chat/completions`
              const firstUserPrompt = session.items.find((i) => i.type === "user")?.text ?? ""
              if (firstUserPrompt.trim().length > 0) {
                const tHeaders: Record<string, string> = { "content-type": "application/json" }
                if (tApiKey.trim().length > 0) tHeaders["authorization"] = `Bearer ${tApiKey.trim()}`
                const tReqEv: Record<string, unknown> = {
                  sessionID: sid,
                  providerID: tProviderID,
                  model: Model.Ref.make({ providerID: Provider.ID.make(tProviderID), id: Model.ID.make(tModelID) }),
                  kind: "title",
                  request: new Request(tEndpoint, {
                    method: "POST",
                    headers: tHeaders,
                    body: JSON.stringify({
                      model: tModelID,
                      messages: [
                        { role: "system", content: "Generate a concise 3-6 word title for this conversation." },
                        { role: "user", content: firstUserPrompt.slice(0, 500) }
                      ],
                      stream: true
                    }),
                    signal
                  })
                }
                const generatedTitle = yield* Effect.gen(function* () {
                  yield* runSessionHooksEffect(deps.registries, "http.request", tReqEv, tProviderID)
                  const rawResp = yield* Effect.tryPromise({
                    try: () => deps.fetchImpl(tReqEv["request"] as Request),
                    catch: (e) => e
                  })
                  const tRespEv: Record<string, unknown> = {
                    sessionID: sid,
                    providerID: tProviderID,
                    model: tReqEv["model"],
                    kind: "title",
                    request: tReqEv["request"],
                    response: rawResp
                  }
                  yield* runSessionHooksEffect(deps.registries, "http.response", tRespEv, tProviderID)
                  const finalTResp = tRespEv["response"] as Response
                  if (!finalTResp.ok) return ""
                  const parsedT = yield* Effect.tryPromise({
                    try: () =>
                      consumeOpenAiChatResponse(finalTResp, {
                        onReasoningDelta: () => {},
                        onTextDelta: () => {},
                        onToolInputStarted: () => {}
                      }),
                    catch: () => ({ text: "" })
                  })
                  return parsedT.text.trim()
                }).pipe(Effect.orElseSucceed(() => ""))
                if (generatedTitle.length > 0) {
                  session.info.title = generatedTitle.slice(0, 120)
                }
              }
            }
          }

          const runningBg = [...deps.jobs.values()].filter(
            (j) => j.sessionID === sid && j.status === "running"
          )
          yield* runSessionHooksEffect(
            deps.registries,
            "experimental.idle",
            { sessionID: sid, background: runningBg },
            providerID
          ).pipe(Effect.orElseSucceed(() => undefined))

          if (session.pendingResumeSynthetics.length > 0) {
            const nextText = session.pendingResumeSynthetics.shift()!
            const synNow = Date.now()
            session.items.push({
              id: String(SessionMessage.ID.create()),
              type: "synthetic",
              role: "user",
              text: nextText,
              content: [{ type: "text", text: nextText }],
              parts: [{ type: "text", text: nextText }],
              time: { created: synNow }
            })
            if (nextText.includes("<background-result") && deps.onScheduleFollowupTurn) {
              yield* finishTurn("succeeded")
              yield* acquired.release
              yield* deps.onScheduleFollowupTurn(session)
              return
            }
            continue
          }

          yield* finishTurn("succeeded")
          return
        }
      })

      yield* runLoop.pipe(
        Effect.catchCause((cause) => {
          if (isAborted() || Cause.hasInterruptsOnly(cause)) {
            return finishTurn("interrupted")
          }
          const squashed = Cause.squash(cause)
          return finishTurn("failed", {
            message: squashed instanceof Error ? squashed.message : Cause.pretty(cause)
          })
        })
      )
    })
  )
}

function compactManagedSessionEffect(
  session: ManagedBackendSession,
  registries: PluginHostRegistries,
  catalogBridge: SessionCatalogBridge
): Effect.Effect<void, Error> {
  return Effect.gen(function* () {
    const sid = String(session.info.id)
    const modelRef = Model.Ref.make({
      providerID: Provider.ID.make(session.info.model.providerID),
      id: Model.ID.make(session.info.model.id)
    })
    const messages = storedItemsToHookContextMessages(session.items)
    const compEv: Record<string, unknown> = {
      sessionID: sid,
      model: modelRef,
      messages,
      result: undefined
    }
    yield* runSessionHooksEffect(registries, "compaction", compEv, session.info.model.providerID)
    const hookResult = compEv["result"] as { summary?: string } | undefined
    let summaryText = hookResult?.summary?.trim() ?? ""
    if (!summaryText) {
      const engineHistory = storedItemsToEngineHistory(session)
      const engineCompacted = yield* session.compaction.compactHistory({
        sessionId: sid,
        messages: engineHistory,
        cwd: session.info.directory,
        contextWindowTokens: 65_536
      })
      summaryText =
        engineCompacted.summary.trim() ||
        `Compacted ${messages.length} messages in ${session.info.directory}.`
    }
    const checkpoint = summaryText.includes("<conversation-checkpoint>")
      ? summaryText
      : `<conversation-checkpoint>\n${summaryText}\n</conversation-checkpoint>`
    const now = Date.now()
    session.items.splice(0, session.items.length, {
      id: String(SessionMessage.ID.create()),
      type: "user",
      role: "user",
      text: checkpoint,
      content: [{ type: "text", text: checkpoint }],
      parts: [{ type: "text", text: checkpoint }],
      time: { created: now }
    })
    session.info.time.updated = now
    catalogBridge.appendRecord(session, {
      type: "compaction",
      sessionId: sid,
      summary: summaryText,
      timestamp: new Date(now).toISOString()
    })
    yield* catalogBridge.syncSummary(session)
  })
}

export function makeDesktopPluginRuntimeLayer(
  options: PsionicBackendLayerOptions
): Layer.Layer<PsionicBackendService> {
  return Layer.effect(
    PsionicBackendService,
    Effect.gen(function* () {
      const hostScope = yield* Effect.scope
      const fetchImpl = options.fetchImpl ?? globalThis.fetch
      const websearch = createWebSearchHostState(fetchImpl)
      const mcpHost = createMcpClientHost(fetchImpl)
      const registries = createPluginHostRegistries({
        defaultModel: options.defaultModel,
        websearch,
        mcpHost
      })
      const catalogBridge = makeLazySessionCatalogBridge(options.sessionsDir, hostScope)

      const sessions = new Map<string, ManagedBackendSession>()
      const pendingPermissions = new Map<string, PendingPermissionSlot>()
      const pendingForms = new Map<string, PendingFormSlot>()
      const shells = new Map<string, TrackedShellProcess>()
      const jobs = new Map<string, TrackedJobEntry>()
      const subscribers = new Set<{
        readonly types: ReadonlySet<string> | null
        readonly queue: Queue.Queue<BackendBusEvent, Cause.Done>
      }>()

      let hostClosed = false
      yield* Scope.addFinalizer(
        hostScope,
        Effect.sync(() => {
          hostClosed = true
          for (const sh of shells.values()) {
            if (sh.status === "running") sh.kill()
          }
          mcpHost.closeAll()
          for (const sub of subscribers) {
            void Queue.endUnsafe(sub.queue)
          }
          subscribers.clear()
        })
      )

      const emitEvent = (ev: BackendBusEvent): void => {
        for (const sub of [...subscribers]) {
          if (sub.types && !sub.types.has(ev.type)) continue
          if (!Queue.offerUnsafe(sub.queue, ev)) {
            subscribers.delete(sub)
          }
        }
      }

      const subscribeEvents = (types?: ReadonlyArray<string>): Stream.Stream<BackendBusEvent> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const queue = yield* Queue.unbounded<BackendBusEvent, Cause.Done>()
            const filterSet = types && types.length > 0 ? new Set(types) : null
            const entry = { types: filterSet, queue }
            subscribers.add(entry)
            if (!filterSet || filterSet.has("server.connected")) {
              Queue.offerUnsafe(queue, { type: "server.connected", data: {} })
            }
            return Stream.fromQueue(queue).pipe(
              Stream.ensuring(
                Effect.sync(() => {
                  subscribers.delete(entry)
                  Queue.endUnsafe(queue)
                })
              )
            )
          })
        )

      let backendRef!: PsionicRuntimeBackend
      let builtInsRef: ReadonlyArray<Tool.Info> = []

      const pluginBridge: PluginHostBridge = {
        cwd: options.cwd,
        configDir: options.configDir,
        registries,
        builtInTools: () => builtInsRef,
        getBackend: () => backendRef,
        getSessionAgent: (sid) => sessions.get(sid)?.info.agent ?? registries.defaultAgentId,
        emitEvent,
        subscribeEvents,
        pendingPermissions
      }

      const startTurnOnSession = (managed: ManagedBackendSession): Effect.Effect<void> =>
        Effect.gen(function* () {
          const slotAcquired = yield* Deferred.make<void>()
          managed.runner.forkBackgroundSync(
            `turn:${managed.info.id}`,
            executeSessionTurnOnPsionicEngine(managed, {
              registries,
              catalogBridge,
              fetchImpl,
              emitEvent,
              jobs,
              onSlotAcquired: () => Deferred.succeed(slotAcquired, undefined).pipe(Effect.asVoid),
              onScheduleFollowupTurn: (s) => startTurnOnSession(s)
            }).pipe(
              Effect.ensuring(Deferred.succeed(slotAcquired, undefined).pipe(Effect.ignore))
            )
          )
          yield* Deferred.await(slotAcquired)
        })

      builtInsRef = createDesktopBuiltInTools({
        getSessionCwd: (sid) => sessions.get(sid)?.info.directory ?? options.cwd,
        getSessionTaskRuntime: (sid) => sessions.get(sid)?.taskRuntime,
        sessionsDir: options.sessionsDir,
        assertPermission: (inp) => evaluateAndAssertPermissionEffect(pluginBridge, inp),
        runBeforeShellHooks: (inv) =>
          Effect.gen(function* () {
            for (const h of registries.shellHooksBefore) {
              yield* h(inv).pipe(Effect.orElseSucceed(() => undefined))
            }
          }),
        onBackgroundShellExited: (info) => {
          if (hostClosed) return
          const parent = sessions.get(info.sessionID)
          if (!parent) return
          const tail = info.output.slice(-4_000).trim() || `(exit ${info.exit ?? 0})`
          parent.runner.forkBackgroundSync(
            `shell-wakeup:${info.shellID}`,
            backendRef.sessions
              .synthetic({
                sessionID: info.sessionID,
                text: `<background-result kind="shell" shell_id="${info.shellID}" exit="${info.exit ?? 0}">\n${tail}\n</background-result>`,
                resume: true
              })
              .pipe(Effect.ignore)
          )
        },
        shells,
        jobs,
        queryWebSearch: (query) =>
          executeWebSearchQuery(registries.websearch, query).pipe(Effect.map((r) => r.data)),
        fetchImpl,
        emitEvent,
        forms: pendingForms,
        runSubagentCall: (inp) =>
          Effect.gen(function* () {
            const parent = sessions.get(inp.parentSessionID)
            const parentCwd = parent?.info.directory ?? options.cwd
            const slash = inp.model?.indexOf("/") ?? -1
            const modelRef =
              inp.model && slash > 0
                ? { providerID: inp.model.slice(0, slash), id: inp.model.slice(slash + 1) }
                : parent?.info.model ?? registries.defaultModelRef
            let child = inp.sessionID ? sessions.get(inp.sessionID) : undefined
            if (!child) {
              const createdInfo = yield* backendRef.sessions.create({
                location: { directory: parentCwd },
                parentID: inp.parentSessionID,
                agent: inp.agent,
                title: inp.description,
                model: modelRef
              })
              child = sessions.get(String(createdInfo.id))!
            }
            const childId = String(child.info.id)
            const startedAt = Date.now()
            const childRef = child
            const job: TrackedJobEntry = {
              id: childId,
              sessionID: inp.parentSessionID,
              childSessionID: childId,
              kind: "subagent",
              status: "running",
              title: inp.description,
              description: inp.description,
              agent: inp.agent,
              time: { started: startedAt },
              cancel: () => {
                childRef.runner.forkBackgroundSync(
                  `interrupt-subagent:${childId}`,
                  backendRef.sessions.interrupt({ sessionID: childId }).pipe(Effect.ignore)
                )
              }
            }
            jobs.set(childId, job)
            emitEvent({ type: "experimental.job.updated", data: { info: job } })

            const directive = `You are a subagent spawned by another session.\n\n${inp.prompt}`
            if (inp.background && parent) {
              parent.runner.forkBackgroundSync(
                `subagent:${childId}`,
                Effect.gen(function* () {
                  yield* backendRef.sessions.prompt({ sessionID: childId, text: directive }).pipe(Effect.ignore)
                  yield* backendRef.sessions.wait({ sessionID: childId }).pipe(Effect.ignore)
                  const reply = extractLastAssistantTextFromContext(childRef.items) || "(Completed.)"
                  job.status = "completed"
                  job.time.completed = Date.now()
                  emitEvent({ type: "experimental.job.updated", data: { info: job } })
                  yield* backendRef.sessions
                    .synthetic({
                      sessionID: inp.parentSessionID,
                      text: `<background-result kind="subagent" session_id="${childId}" agent="${inp.agent}">\n${reply}\n</background-result>`,
                      resume: true
                    })
                    .pipe(Effect.ignore)
                })
              )
              return { childSessionID: childId, output: `Spawned background subagent (${childId}).` }
            }

            yield* backendRef.sessions.prompt({ sessionID: childId, text: directive })
            yield* backendRef.sessions.wait({ sessionID: childId })
            const reply = extractLastAssistantTextFromContext(childRef.items)
            job.status = "completed"
            job.time.completed = Date.now()
            emitEvent({ type: "experimental.job.updated", data: { info: job } })
            return { childSessionID: childId, output: reply || "(Subagent completed.)" }
          })
      })

      const reloadTools = () => rebuildToolRegistryEffect(registries, builtInsRef)

      backendRef = {
        sessions: {
          list: (inp) =>
            Effect.sync(() => {
              let list = [...sessions.values()].map((s) => s.info)
              if (inp?.directory) list = list.filter((s) => s.directory === inp.directory)
              if (inp?.parentID) {
                const pid = String(inp.parentID)
                list = list.filter((s) => String(s.parentID ?? "") === pid)
              }
              list.sort((a, b) => b.time.updated - a.time.updated)
              if (inp?.limit && inp.limit > 0) list = list.slice(0, inp.limit)
              return { data: list }
            }),
          get: (inp) => Effect.sync(() => sessions.get(String(inp.sessionID))?.info ?? null),
          active: () =>
            Effect.sync(() => {
              const out: Record<string, boolean> = {}
              for (const [sid, s] of sessions.entries()) {
                if (s.runner.isActiveSync(sid)) out[sid] = true
              }
              return out
            }),
          create: (inp) =>
            Effect.gen(function* () {
              const created = yield* createManagedSessionEffect({
                createReq: inp,
                fallbackCwd: options.cwd,
                sessionsDir: options.sessionsDir,
                registries,
                fetchImpl,
                hostScope,
                catalogBridge,
                emitEvent
              })
              sessions.set(String(created.info.id), created)
              return created.info
            }),
          switchAgent: (inp) =>
            Effect.sync(() => {
              const s = sessions.get(String(inp.sessionID))
              if (s) s.info.agent = String(inp.agent)
            }),
          switchModel: (inp) =>
            Effect.sync(() => {
              const s = sessions.get(String(inp.sessionID))
              if (s) {
                s.info.model = { providerID: String(inp.model.providerID), id: String(inp.model.id) }
              }
            }),
          context: (inp) =>
            Effect.sync(() => [...(sessions.get(String(inp.sessionID))?.items ?? [])]),
          synthetic: (inp) =>
            Effect.gen(function* () {
              const s = sessions.get(String(inp.sessionID))
              if (!s) return
              if (inp.resume && s.runner.isActiveSync(String(inp.sessionID))) {
                s.pendingResumeSynthetics.push(inp.text)
                return
              }
              const now = Date.now()
              const parts: ReadonlyArray<StoredMessagePart> = [{ type: "text", text: inp.text }]
              s.items.push({
                id: String(SessionMessage.ID.create()),
                type: "synthetic",
                role: "user",
                text: inp.text,
                content: parts,
                parts,
                time: { created: now }
              })
              s.info.time.updated = now
              if (inp.resume) {
                yield* startTurnOnSession(s)
              }
            }),
          prompt: (inp) =>
            Effect.gen(function* () {
              const sid = String(inp.sessionID)
              const s = sessions.get(sid)
              if (!s) return yield* Effect.fail(new Error(`Session "${sid}" not found.`))
              if (inp.delivery !== "queue" && s.runner.isActiveSync(sid)) {
                yield* s.runner.interrupt(sid, "user").pipe(Effect.ignore)
                yield* s.runner.awaitIdle(sid).pipe(Effect.ignore)
              }
              const promptEv: Record<string, unknown> = {
                sessionID: sid,
                prompt: { text: inp.text, ...(inp.files ? { files: inp.files } : {}) }
              }
              yield* runSessionHooksEffect(registries, "prompt", promptEv, s.info.model.providerID).pipe(
                Effect.orElseSucceed(() => undefined)
              )
              const finalPromptObj = promptEv["prompt"] as { text?: string } | undefined
              const finalText = typeof finalPromptObj?.text === "string" ? finalPromptObj.text : inp.text
              const now = Date.now()
              const parts: Array<StoredMessagePart> = [{ type: "text", text: finalText }]
              s.items.push({
                id: String(SessionMessage.ID.create()),
                type: "user",
                role: "user",
                text: finalText,
                content: parts,
                parts,
                ...(inp.files ? { files: inp.files } : {}),
                time: { created: now }
              })
              s.info.time.updated = now
              catalogBridge.appendRecord(s, {
                type: "user_prompt",
                sessionId: sid,
                text: finalText,
                timestamp: new Date(now).toISOString()
              })
              yield* catalogBridge.syncSummary(s, { promptPreview: finalText })
              yield* startTurnOnSession(s)
            }),
          interrupt: (inp) =>
            Effect.gen(function* () {
              const sid = String(inp.sessionID)
              const s = sessions.get(sid)
              if (!s) return
              for (const [pid, slot] of pendingPermissions.entries()) {
                if (slot.sessionID === sid) {
                  pendingPermissions.delete(pid)
                  Deferred.doneUnsafe(slot.deferred, Exit.succeed({ decision: "reject", message: "Interrupted" }))
                }
              }
              for (const [fid, form] of pendingForms.entries()) {
                if (form.sessionID === sid) {
                  pendingForms.delete(fid)
                  Deferred.doneUnsafe(form.deferred, Exit.succeed({ kind: "cancelled", message: "Interrupted" }))
                }
              }
              yield* s.runner.interrupt(sid, "user").pipe(Effect.ignore)
            }),
          wait: (inp) =>
            Effect.gen(function* () {
              const sid = String(inp.sessionID)
              const s = sessions.get(sid)
              if (!s) return
              yield* s.runner.awaitIdle(sid)
            }),
          compact: (inp) => {
            const s = sessions.get(String(inp.sessionID))
            if (!s) return Effect.fail(new Error(`Session "${String(inp.sessionID)}" not found.`))
            return compactManagedSessionEffect(s, registries, catalogBridge)
          },
          fork: (inp) =>
            Effect.gen(function* () {
              const parent = sessions.get(String(inp.sessionID))
              if (!parent) return yield* Effect.fail(new Error(`Session "${String(inp.sessionID)}" not found.`))
              const forked = yield* createManagedSessionEffect({
                createReq: {
                  location: { directory: parent.info.directory },
                  title: `${parent.info.title} (fork)`,
                  agent: parent.info.agent,
                  model: parent.info.model
                },
                fallbackCwd: options.cwd,
                sessionsDir: options.sessionsDir,
                registries,
                fetchImpl,
                hostScope,
                catalogBridge,
                emitEvent
              })
              forked.items.push(...structuredClone(parent.items))
              sessions.set(String(forked.info.id), forked)
              yield* runSessionHooksEffect(
                registries,
                "fork",
                { sessionID: String(forked.info.id), parentID: String(parent.info.id) },
                forked.info.model.providerID
              ).pipe(Effect.orElseSucceed(() => undefined))
              return forked.info
            }),
          revert: {
            stage: (inp) =>
              Effect.sync(() => {
                const s = sessions.get(String(inp.sessionID))
                if (s) {
                  s.stagedRevert = {
                    messageID: String(inp.messageID),
                    files: inp.files !== false
                  }
                }
              }),
            commit: (inp) =>
              Effect.sync(() => {
                const s = sessions.get(String(inp.sessionID))
                if (!s || !s.stagedRevert) return
                const idx = s.items.findIndex((item) => item.id === s.stagedRevert!.messageID)
                if (idx >= 0) {
                  const removedUserTurns = s.items
                    .slice(idx)
                    .filter((item) => item.type === "user").length
                  if (s.stagedRevert.files && removedUserTurns > 0) {
                    try {
                      s.snapshots.rewind({
                        selector: { kind: "steps", steps: removedUserTurns },
                        mode: "code-only"
                      })
                    } catch {
                      // Best-effort snapshot restore
                    }
                  }
                  s.items.splice(idx)
                }
                s.stagedRevert = null
              })
          },
          form: {
            reply: (inp) =>
              Effect.gen(function* () {
                const fid = String(inp.formID)
                const slot = pendingForms.get(fid)
                if (!slot) return yield* Effect.fail(new Error(`Form "${fid}" not found.`))
                pendingForms.delete(fid)
                yield* Deferred.succeed(slot.deferred, { kind: "replied", answer: inp.answer })
                emitEvent({
                  type: "form.replied",
                  data: { id: fid, sessionID: slot.sessionID, answer: inp.answer }
                })
              }),
            cancel: (inp) =>
              Effect.gen(function* () {
                const fid = String(inp.formID)
                const slot = pendingForms.get(fid)
                if (!slot) return yield* Effect.fail(new Error(`Form "${fid}" not found.`))
                pendingForms.delete(fid)
                yield* Deferred.succeed(slot.deferred, { kind: "cancelled", message: inp.message })
                emitEvent({
                  type: "form.cancelled",
                  data: { id: fid, sessionID: slot.sessionID, ...(inp.message ? { message: inp.message } : {}) }
                })
              })
          }
        },
        model: {
          list: () =>
            Effect.sync(() => ({ data: [...registries.providers.values()].flatMap((p) => p.models) }))
        },
        provider: {
          list: () =>
            Effect.sync(() => ({ data: [...registries.providers.values()].map((p) => p.info) }))
        },
        plugin: {
          list: () => Effect.sync(() => ({ data: [...registries.activePlugins] }))
        },
        websearch: {
          query: (inp) => executeWebSearchQuery(registries.websearch, inp.query)
        },
        permission: {
          reply: (inp) =>
            Effect.gen(function* () {
              const rid = String(inp.requestID)
              const slot = pendingPermissions.get(rid)
              if (!slot) return yield* Effect.fail(new Error(`Permission request "${rid}" not found.`))
              pendingPermissions.delete(rid)
              if (inp.decision === "always") {
                for (const res of slot.save) {
                  const sid = String(PermissionSaved.ID.create())
                  registries.savedPermissions.set(sid, { id: sid, action: slot.action, resource: res })
                }
              }
              yield* Deferred.succeed(slot.deferred, { decision: inp.decision, message: inp.message })
              emitEvent({
                type: "permission.replied",
                data: { sessionID: slot.sessionID, requestID: rid, reply: inp.decision }
              })
            }),
          saved: {
            list: () => Effect.sync(() => [...registries.savedPermissions.values()]),
            remove: (inp) =>
              Effect.sync(() => {
                registries.savedPermissions.delete(String(inp.id))
              })
          }
        },
        mcp: {
          list: () => Effect.sync(() => ({ data: mcpHost.listServerStatuses() })),
          connect: (inp) => mcpHost.connectServer(inp.server, reloadTools),
          disconnect: (inp) => mcpHost.disconnectServer(inp.server, reloadTools)
        },
        experimental: {
          mcp: {
            add: (inp) => mcpHost.addServer(inp.server, inp.config as any, reloadTools),
            remove: (inp) => mcpHost.removeServer(inp.server, reloadTools)
          },
          job: {
            list: (inp) =>
              Effect.sync(() => {
                let list = [...jobs.values()]
                if (inp?.sessionID) {
                  const sid = String(inp.sessionID)
                  if (inp.descendants === true) {
                    const allowed = new Set<string>([sid])
                    let grew = true
                    while (grew) {
                      grew = false
                      for (const [id, st] of sessions.entries()) {
                        if (st.info.parentID && allowed.has(String(st.info.parentID)) && !allowed.has(id)) {
                          allowed.add(id)
                          grew = true
                        }
                      }
                    }
                    list = list.filter((j) => allowed.has(j.sessionID))
                  } else {
                    list = list.filter((j) => j.sessionID === sid)
                  }
                }
                if (inp?.kind) list = list.filter((j) => j.kind === inp.kind)
                return list
              }),
            cancel: (inp) =>
              Effect.sync(() => {
                const j = jobs.get(inp.id)
                if (j) {
                  j.status = "stopped"
                  j.time.completed = Date.now()
                  j.cancel?.()
                  emitEvent({ type: "experimental.job.updated", data: { info: j } })
                }
              })
          }
        },
        shell: {
          get: (inp) => Effect.sync(() => ({ data: shells.get(String(inp.id)) ?? null })),
          list: (_inp) => Effect.sync(() => ({ data: [...shells.values()] })),
          output: (inp) =>
            Effect.sync(() => {
              const sh = shells.get(String(inp.id))
              if (!sh) return { data: null }
              const cur = Math.max(0, inp.cursor ?? 0)
              const lim = inp.limit && inp.limit > 0 ? inp.limit : sh.output.length
              const slice = sh.output.slice(cur, cur + lim)
              return {
                data: {
                  output: slice,
                  size: Buffer.byteLength(sh.output, "utf8"),
                  truncated: cur + lim < sh.output.length
                }
              }
            })
        },
        events: {
          subscribe: (inp) => subscribeEvents(inp?.types)
        },
        listTools: () =>
          Effect.sync(() => [...registries.tools.entries()].map(([id, t]) => ({ ...t, id })))
      }

      yield* initializePluginsInScope(pluginBridge, options.plugins, hostScope)
      return backendRef
    })
  )
}
