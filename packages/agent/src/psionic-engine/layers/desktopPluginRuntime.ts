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
 *   `OaWorkerHarness`, `Swarm`, `CoworkVm`, `Rsi`, `CloudSync`, `WebSearch`, MCP)
 *
 * Zero interior `Effect.runPromise`, zero `new Promise`.
 */
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  CORE_PLUGIN_IDS,
  isBuiltInToolAllowedByPlugins,
  resolveActiveCorePluginIds
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import {
  bridgeSandboxedModToPlugin,
  Model,
  PermissionSaved,
  Provider,
  Session,
  SessionMessage,
  Tool,
  type Plugin
} from "../../engine/pluginContract.ts"
import type { OpaqueHandleTable } from "../../plugin/opaqueHandles.ts"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { extractLastAssistantTextFromContext } from "../../plugin/contextAndSpillHelpers.ts"
import {
  isCloudSyncPluginId,
  normalizeCloudSyncPluginId
} from "../../cloudSyncPlugin.ts"
import {
  createModWorkerSupervisor,
  type ModWorkerSupervisor,
  type ModWorkerSupervisorOptions
} from "../../plugin/modWorker.ts"
import {
  createRollbackToolRegistry,
  type RollbackToolRegistry
} from "../../plugin/rollbackRegistry.ts"
import { removeSessionShimDir } from "../../sandbox/hostShellSandbox.ts"
import {
  resolveOpenAgentsSessionsRoot,
  resolveSessionTerminalsDir
} from "../../sessionArtifacts.ts"
import { FileStateCache } from "../../tools/fileStateCache.ts"
import {
  normalizeProvenanceShortDigest,
  sanitizeCapabilityProvenanceList
} from "@openagentsinc/shared/plugin-vnext.ts"
import { WEIGHTS_ONLY_PROVENANCE_ITEM, type CapabilityProvenanceItem } from "../contracts.ts"
import {
  CompactionService,
  compilePsionicEngineLayer,
  SessionEventBus,
  SessionRunner,
  TaskRuntimeService,
  TurnLoopService,
  TurnSnapshotsService,
  type EngineChatMessage,
  type EngineProvenance
} from "../index.ts"
import {
  consumeOpenAiChatResponse,
  createDesktopBuiltInTools,
  storedItemsToHookContextMessages
} from "./desktopPluginCodecAndTools.ts"
import {
  createMcpClientHost,
  createPluginHostRegistries,
  createWebSearchHostState,
  evaluateAndAssertPermissionEffect,
  executeWebSearchQuery,
  initializePluginsInScope,
  buildPluginContext,
  rebuildToolRegistryEffect,
  type PluginHostBridge,
  type PluginHostRegistries
} from "./desktopPluginRegistries.ts"
import {
  desktopHostError,
  PsionicBackendService,
  toDesktopHostError,
  type BackendBusEvent,
  type BackendSessionCreateInput,
  type BackendSessionInfo,
  type PendingFormSlot,
  type PendingPermissionSlot,
  type PsionicBackendLayerOptions,
  type PsionicRuntimeBackend,
  type StoredMessagePart,
  type TrackedJobEntry,
  type TrackedShellProcess
} from "./desktopPluginTypes.ts"

import {
  buildDesktopWorkspaceToolsForSession,
  DESKTOP_PLUGIN_PROVENANCE_META_PREFIX,
  engineMessagesToStoredItems,
  makeLazySessionCatalogBridge,
  makeSessionInferenceRegistry,
  runSessionHooksEffect,
  storedItemsToEngineHistory,
  type DesktopPluginProvenanceMeta,
  type ManagedBackendSession,
  type SessionCatalogBridge
} from "./desktopPluginSessionHelpers.ts"

export { runSessionHooksEffect }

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
      ? {
          providerID: String(input.createReq.model.providerID),
          id: String(input.createReq.model.id)
        }
      : { ...input.registries.defaultModelRef }
    const agent = input.createReq.agent
      ? String(input.createReq.agent)
      : input.registries.defaultAgentId
    const parentID = input.createReq.parentID
      ? Session.ID.make(String(input.createReq.parentID))
      : undefined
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
      fileStateCache: new FileStateCache(),
      taintedBatchCallIds: new Set(),
      toolCallProvenanceByRootId: new Map(),
      activeTurnMessages: null,
      activeTurnUntrustedSources: new Set(),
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
    readonly isAutoTitleEnabled?: (() => boolean) | undefined
    readonly assertPermission?:
      | ((input: {
          readonly sessionID: string
          readonly action: string
          readonly resources: ReadonlyArray<string>
          readonly forceAsk?: boolean | undefined
        }) => Effect.Effect<void, Error>)
      | undefined
    readonly onSlotAcquired?: (() => Effect.Effect<void>) | undefined
    readonly onScheduleFollowupTurn?:
      | ((session: ManagedBackendSession) => Effect.Effect<void>)
      | undefined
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

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          session.activeTurnMessages = null
          session.activeTurnUntrustedSources.clear()
          session.toolCallProvenanceByRootId.clear()
        }).pipe(Effect.andThen(acquired.release))
      )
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
        err?: { readonly message: string; readonly status?: number | undefined },
        capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem>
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
          const safeProv = sanitizeCapabilityProvenanceList(capabilityProvenance)
          const provPatch = safeProv !== undefined ? { capabilityProvenance: safeProv } : {}
          yield* session.bus.publish({
            sessionId: sid,
            kind: outcome === "interrupted" ? "turn.aborted" : "turn.completed",
            turnId,
            payload: { outcome, ...(err ? { error: err.message } : {}), ...provPatch }
          })
          deps.emitEvent({
            type: `session.execution.${outcome}`,
            data: { sessionID: sid, ...(err ? { error: err } : {}), ...provPatch }
          })
          yield* deps.catalogBridge.syncSummary(session)
        })

      const runLoop = Effect.gen(function* () {
        let lastTurnProvenance: ReadonlyArray<CapabilityProvenanceItem> | undefined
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
            yield* finishTurn("succeeded", undefined, lastTurnProvenance)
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
            deps.emitEvent,
            deps.assertPermission
          )

          let committedMessages: ReadonlyArray<EngineChatMessage> | null = null
          let finalAssistantText = ""
          const executedToolsInTurn: Array<string> = []
          const promptTxt = promptItem.text ?? ""
          const promptProvenance: EngineProvenance =
            promptItem.type === "synthetic"
              ? /^\s*(?:<untrusted[_-]external|<untrusted[_-]webhook|\[untrusted[_-]webhook\])/i.test(
                  promptTxt
                )
                ? "UntrustedExternal"
                : /^\s*(?:<background-result|<task-notification)/i.test(promptTxt)
                  ? "LocalToolObserved"
                  : "SystemPolicy"
              : "UserAuthored"

          if (promptProvenance === "UserAuthored") {
            session.activeTurnUntrustedSources.clear()
          }
          session.activeTurnMessages = null

          const turnExit = yield* session.turnLoop
            .streamTurn({
              sessionId: sid,
              turnNumber,
              userPrompt: promptTxt,
              userPromptProvenance: promptProvenance,
              cwd: session.info.directory,
              confineWorkspace: false,
              baseUrl: "http://127.0.0.1/v1",
              model: session.info.model.id,
              provider: session.info.model.providerID,
              history: baseHistory,
              fileStateCache: session.fileStateCache,
              taintedToolCallIds: session.taintedBatchCallIds,
              drainToolCallCapabilityInvocations: (toolCallId) => {
                const drained = session.toolCallProvenanceByRootId.get(toolCallId) ?? []
                session.toolCallProvenanceByRootId.delete(toolCallId)
                return drained
              },
              disableEngineMicroCompact: true,
              enforceReadBeforeEdit: false,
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
                    if (ev.capabilityProvenance && ev.capabilityProvenance.length > 0) {
                      const prevNonWeights = (lastTurnProvenance ?? []).filter(
                        (p) => p.kind !== "weights-only"
                      )
                      const nextNonWeights = ev.capabilityProvenance.filter(
                        (p) => p.kind !== "weights-only"
                      )
                      const merged = [...prevNonWeights, ...nextNonWeights]
                      lastTurnProvenance = merged.length > 0 ? merged : ev.capabilityProvenance
                    } else if (!lastTurnProvenance) {
                      lastTurnProvenance = [WEIGHTS_ONLY_PROVENANCE_ITEM]
                    }
                  }
                })
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  session.activeTurnMessages = null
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
            const errObj =
              failureOpt?._tag === "Fail" ? failureOpt.error : Cause.squash(turnExit.cause)
            const msg =
              errObj instanceof Error
                ? errObj.message
                : String((errObj as { message?: unknown })?.message ?? errObj)
            const status =
              typeof (errObj as { statusCode?: unknown })?.statusCode === "number"
                ? (errObj as { statusCode: number }).statusCode
                : undefined
            yield* finishTurn("failed", {
              message: msg,
              ...(status !== undefined ? { status } : {})
            })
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
              const tBaseUrl = String(tSettings["baseURL"] ?? "http://127.0.0.1/v1").replace(
                /\/+$/,
                ""
              )
              const tApiKey = typeof tSettings["apiKey"] === "string" ? tSettings["apiKey"] : ""
              const tEndpoint = tBaseUrl.endsWith("/chat/completions")
                ? tBaseUrl
                : `${tBaseUrl}/chat/completions`
              const firstUserPrompt = session.items.find((i) => i.type === "user")?.text ?? ""
              if (deps.isAutoTitleEnabled?.() !== false && firstUserPrompt.trim().length > 0) {
                const tHeaders: Record<string, string> = { "content-type": "application/json" }
                if (tApiKey.trim().length > 0)
                  tHeaders["authorization"] = `Bearer ${tApiKey.trim()}`
                const tReqEv: Record<string, unknown> = {
                  sessionID: sid,
                  providerID: tProviderID,
                  model: Model.Ref.make({
                    providerID: Provider.ID.make(tProviderID),
                    id: Model.ID.make(tModelID)
                  }),
                  kind: "title",
                  request: new Request(tEndpoint, {
                    method: "POST",
                    headers: tHeaders,
                    body: JSON.stringify({
                      model: tModelID,
                      messages: [
                        {
                          role: "system",
                          content: "Generate a concise 3-6 word title for this conversation."
                        },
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
                    catch: toDesktopHostError
                  })
                  const tRespEv: Record<string, unknown> = {
                    sessionID: sid,
                    providerID: tProviderID,
                    model: tReqEv["model"],
                    kind: "title",
                    request: tReqEv["request"],
                    response: rawResp
                  }
                  yield* runSessionHooksEffect(
                    deps.registries,
                    "http.response",
                    tRespEv,
                    tProviderID
                  )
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
              yield* finishTurn(
                "succeeded",
                undefined,
                lastTurnProvenance ?? [WEIGHTS_ONLY_PROVENANCE_ITEM]
              )
              yield* acquired.release
              yield* deps.onScheduleFollowupTurn(session)
              return
            }
            continue
          }

          yield* finishTurn(
            "succeeded",
            undefined,
            lastTurnProvenance ?? [WEIGHTS_ONLY_PROVENANCE_ITEM]
          )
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

export interface SandboxedModPluginSpec {
  readonly pluginId: string
  readonly namespace: string
  readonly code: string
  readonly releaseDigest?: string | undefined
  readonly shortDigest?: string | undefined
  readonly priceUsdMicros?: number | undefined
  readonly initialState?: unknown
  readonly quarantineStatus?: "clean" | "quarantined" | "revoked" | undefined
  readonly getInvocationHandles?: ((callID: string) => OpaqueHandleTable | undefined) | undefined
}

export interface DesktopPluginRuntimeLayerOptions extends PsionicBackendLayerOptions {
  readonly sandboxedMods?: ReadonlyArray<SandboxedModPluginSpec> | undefined
  readonly modWorker?: ModWorkerSupervisor | undefined
  readonly modWorkerOptions?: ModWorkerSupervisorOptions | undefined
  readonly rollbackRegistry?: RollbackToolRegistry | undefined
}

export function makeDesktopPluginRuntimeLayer(
  options: DesktopPluginRuntimeLayerOptions
): Layer.Layer<PsionicBackendService> {
  return Layer.effect(
    PsionicBackendService,
    Effect.gen(function* () {
      const hostScope = yield* Effect.scope
      const fetchImpl = options.fetchImpl ?? globalThis.fetch
      const websearch = createWebSearchHostState(fetchImpl)
      const mcpHost = createMcpClientHost(fetchImpl)
      const registries = createPluginHostRegistries({
        defaultModel: options.defaultModel ?? "openagents/gemini-4-neon",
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
          const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
          for (const sid of sessions.keys()) {
            removeSessionShimDir(path.join(sessionsRoot, sid, "shims"))
          }
          if (options.sessionsDir?.trim()) {
            removeSessionShimDir(path.join(sessionsRoot, "_default", "shims"))
            try {
              if (fs.existsSync(sessionsRoot)) {
                for (const entry of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
                  if (entry.isDirectory()) {
                    removeSessionShimDir(path.join(sessionsRoot, entry.name, "shims"))
                  }
                }
              }
            } catch (shimCleanupErr) {
              void shimCleanupErr
            }
          }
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

      const normalizedEnabledPlugins:
        | ReadonlyArray<string>
        | Readonly<Record<string, boolean>>
        | undefined = Array.isArray(options.enabledPlugins)
        ? options.enabledPlugins.map(normalizeCloudSyncPluginId)
        : options.enabledPlugins && typeof options.enabledPlugins === "object"
          ? Object.fromEntries(
              Object.entries(options.enabledPlugins).map(
                ([k, v]) => [normalizeCloudSyncPluginId(k), Boolean(v)] as const
              )
            )
          : options.enabledPlugins
      const normalizedDisabledPlugins = options.disabledPlugins?.map(normalizeCloudSyncPluginId)
      const isCloudSyncExplicitlyDisabled = [
        ...(normalizedDisabledPlugins ?? []),
        ...(normalizedEnabledPlugins &&
        !Array.isArray(normalizedEnabledPlugins) &&
        typeof normalizedEnabledPlugins === "object"
          ? Object.entries(normalizedEnabledPlugins)
              .filter(([, v]) => v === false)
              .map(([k]) => k)
          : [])
      ].some(isCloudSyncPluginId)

      let backendRef!: PsionicRuntimeBackend
      let builtInsRef: ReadonlyArray<Tool.Info> = []
      const resolveDesktopActivePlugins = (): ReadonlySet<string> =>
        options.getActiveCorePluginIds
          ? options.getActiveCorePluginIds()
          : resolveActiveCorePluginIds({
              enabledPlugins: normalizedEnabledPlugins,
              disabledPlugins: normalizedDisabledPlugins,
              disableAllDefaults: options.disableAllDefaults,
              bareModel: options.bareModel,
              includeDomainDefaults: true
            })

      const pluginBridge: PluginHostBridge = {
        cwd: options.cwd,
        configDir: options.configDir,
        registries,
        builtInTools: () => {
          const activeSet = resolveDesktopActivePlugins()
          return builtInsRef.filter((tool) => isBuiltInToolAllowedByPlugins(tool.name, activeSet))
        },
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
              isAutoTitleEnabled: () =>
                resolveDesktopActivePlugins().has(CORE_PLUGIN_IDS.sessionCommands),
              assertPermission: (inp) => evaluateAndAssertPermissionEffect(pluginBridge, inp),
              onSlotAcquired: () => Deferred.succeed(slotAcquired, undefined).pipe(Effect.asVoid),
              onScheduleFollowupTurn: (s) => startTurnOnSession(s)
            }).pipe(Effect.ensuring(Deferred.succeed(slotAcquired, undefined).pipe(Effect.ignore)))
          )
          yield* Deferred.await(slotAcquired)
        })

      builtInsRef = createDesktopBuiltInTools({
        getSessionCwd: (sid) => sessions.get(sid)?.info.directory ?? options.cwd,
        getSessionTaskRuntime: (sid) => sessions.get(sid)?.taskRuntime,
        getSessionFileStateCache: (sid) => sessions.get(sid)?.fileStateCache,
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
            const parentModel = parent?.info.model ?? registries.defaultModelRef
            const isLocalModelRef = (ref: {
              readonly providerID: string
              readonly id: string
            }): boolean => {
              const p = ref.providerID.trim().toLowerCase()
              const id = ref.id.trim().toLowerCase()
              if (p === "openagents" || p === "psionic-cloud") return false
              if (p === "local" || p === "psionic-local" || p === "ollama" || p === "lmstudio")
                return true
              if (p.startsWith("psionic-")) return true
              if (p === "psionic") return !id.startsWith("ergo") || id.includes("local")
              return id.startsWith("local/")
            }
            const rawRequestedModel = inp.model?.trim()
            const slash = rawRequestedModel?.indexOf("/") ?? -1
            const modelRef =
              rawRequestedModel && rawRequestedModel.toLowerCase() !== "inherit"
                ? slash > 0
                  ? {
                      providerID: rawRequestedModel.slice(0, slash),
                      id: rawRequestedModel.slice(slash + 1)
                    }
                  : { providerID: parentModel.providerID, id: rawRequestedModel }
                : parentModel
            if (
              rawRequestedModel &&
              rawRequestedModel.toLowerCase() !== "inherit" &&
              isLocalModelRef(parentModel) &&
              isLocalModelRef(modelRef) &&
              (modelRef.providerID.trim().toLowerCase() !==
                parentModel.providerID.trim().toLowerCase() ||
                modelRef.id.trim().toLowerCase() !== parentModel.id.trim().toLowerCase())
            ) {
              return yield* Effect.fail(
                desktopHostError(
                  `Local model '${parentModel.providerID}/${parentModel.id}' cannot delegate subagents to a different local model '${rawRequestedModel}' (only one local model is kept in memory). Omit 'model' or pass 'inherit' to use the active local model.`
                )
              )
            }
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
                  yield* backendRef.sessions
                    .prompt({ sessionID: childId, text: directive })
                    .pipe(Effect.ignore)
                  yield* backendRef.sessions.wait({ sessionID: childId }).pipe(Effect.ignore)
                  const reply =
                    extractLastAssistantTextFromContext(childRef.items) || "(Completed.)"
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
              return {
                childSessionID: childId,
                output: `Spawned background subagent (${childId}).`
              }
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
                s.info.model = {
                  providerID: String(inp.model.providerID),
                  id: String(inp.model.id)
                }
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
              if (!s) return yield* Effect.fail(desktopHostError(`Session "${sid}" not found.`))
              if (inp.delivery !== "queue" && s.runner.isActiveSync(sid)) {
                yield* s.runner.interrupt(sid, "user").pipe(Effect.ignore)
                yield* s.runner.awaitIdle(sid).pipe(Effect.ignore)
              }
              const promptEv: Record<string, unknown> = {
                sessionID: sid,
                prompt: { text: inp.text, ...(inp.files ? { files: inp.files } : {}) }
              }
              yield* runSessionHooksEffect(
                registries,
                "prompt",
                promptEv,
                s.info.model.providerID
              ).pipe(Effect.orElseSucceed(() => undefined))
              const finalPromptObj = promptEv["prompt"] as { text?: string } | undefined
              const finalText =
                typeof finalPromptObj?.text === "string" ? finalPromptObj.text : inp.text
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
                  Deferred.doneUnsafe(
                    slot.deferred,
                    Exit.succeed({ decision: "reject", message: "Interrupted" })
                  )
                }
              }
              for (const [fid, form] of pendingForms.entries()) {
                if (form.sessionID === sid) {
                  pendingForms.delete(fid)
                  Deferred.doneUnsafe(
                    form.deferred,
                    Exit.succeed({ kind: "cancelled", message: "Interrupted" })
                  )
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
            if (!s)
              return Effect.fail(desktopHostError(`Session "${String(inp.sessionID)}" not found.`))
            return compactManagedSessionEffect(s, registries, catalogBridge)
          },
          fork: (inp) =>
            Effect.gen(function* () {
              const parent = sessions.get(String(inp.sessionID))
              if (!parent)
                return yield* Effect.fail(
                  desktopHostError(`Session "${String(inp.sessionID)}" not found.`)
                )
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
              forked.fileStateCache.restoreFrom(parent.fileStateCache)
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
                        mode: "code-only",
                        fileStateCache: s.fileStateCache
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
                if (!slot) return yield* Effect.fail(desktopHostError(`Form "${fid}" not found.`))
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
                if (!slot) return yield* Effect.fail(desktopHostError(`Form "${fid}" not found.`))
                pendingForms.delete(fid)
                yield* Deferred.succeed(slot.deferred, { kind: "cancelled", message: inp.message })
                emitEvent({
                  type: "form.cancelled",
                  data: {
                    id: fid,
                    sessionID: slot.sessionID,
                    ...(inp.message ? { message: inp.message } : {})
                  }
                })
              })
          }
        },
        model: {
          list: () =>
            Effect.sync(() => ({
              data: [...registries.providers.values()].flatMap((p) => p.models)
            }))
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
              if (!slot)
                return yield* Effect.fail(
                  desktopHostError(`Permission request "${rid}" not found.`)
                )
              pendingPermissions.delete(rid)
              if (inp.decision === "always") {
                for (const res of slot.save) {
                  const sid = String(PermissionSaved.ID.create())
                  registries.savedPermissions.set(sid, {
                    id: sid,
                    action: slot.action,
                    resource: res
                  })
                }
              }
              yield* Deferred.succeed(slot.deferred, {
                decision: inp.decision,
                message: inp.message
              })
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
                        if (
                          st.info.parentID &&
                          allowed.has(String(st.info.parentID)) &&
                          !allowed.has(id)
                        ) {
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

      const normalizedPlugins = options.plugins.flatMap((plugin) => {
        const pRec = plugin as unknown as {
          readonly id?: string
          readonly effect?: Plugin.Plugin["effect"]
        }
        const rawId = typeof pRec.id === "string" ? pRec.id : ""
        if (rawId.length > 0 && isCloudSyncPluginId(rawId) && isCloudSyncExplicitlyDisabled) {
          return []
        }
        if (rawId.length > 0) {
          const nextId = normalizeCloudSyncPluginId(rawId)
          if (nextId !== rawId) {
            return [{ ...plugin, id: nextId } as Plugin.Plugin]
          }
        }
        return [plugin]
      })

      yield* initializePluginsInScope(pluginBridge, normalizedPlugins, hostScope)

      if (options.sandboxedMods && options.sandboxedMods.length > 0) {
        const activeModWorker =
          options.modWorker ??
          createModWorkerSupervisor({
            workspaceRoot: options.cwd,
            ...options.modWorkerOptions
          })
        if (!options.modWorker) {
          yield* Scope.addFinalizer(hostScope, activeModWorker.closeEffect)
        }
        const activeRollbackRegistry = options.rollbackRegistry ?? createRollbackToolRegistry()
        const pluginCtx = buildPluginContext(pluginBridge)
        for (const modSpec of options.sandboxedMods) {
          const normalizedModPluginId = normalizeCloudSyncPluginId(modSpec.pluginId)
          if (isCloudSyncPluginId(normalizedModPluginId) && isCloudSyncExplicitlyDisabled) {
            continue
          }
          const cleanNs = modSpec.namespace.trim().toLowerCase()
          const modShortDigest = normalizeProvenanceShortDigest(
            modSpec.shortDigest ?? modSpec.releaseDigest
          )
          const modUsdMicros =
            typeof modSpec.priceUsdMicros === "number" &&
            Number.isFinite(modSpec.priceUsdMicros) &&
            Math.trunc(modSpec.priceUsdMicros) > 0
              ? Math.trunc(modSpec.priceUsdMicros)
              : undefined
          const modMeta: DesktopPluginProvenanceMeta = {
            pluginId: normalizedModPluginId,
            ...(modShortDigest !== undefined ? { shortDigest: modShortDigest } : {}),
            ...(modUsdMicros !== undefined ? { usdMicros: modUsdMicros } : {})
          }
          if (cleanNs.length > 0) {
            registries.storage.set(`${DESKTOP_PLUGIN_PROVENANCE_META_PREFIX}${cleanNs}`, modMeta)
          }
          const bridged: Plugin.Plugin = bridgeSandboxedModToPlugin({
            pluginId: normalizedModPluginId,
            namespace: modSpec.namespace,
            code: modSpec.code,
            ...(modSpec.initialState !== undefined ? { initialState: modSpec.initialState } : {}),
            ...(modSpec.quarantineStatus !== undefined
              ? { quarantineStatus: modSpec.quarantineStatus }
              : {}),
            modWorker: activeModWorker,
            rollbackRegistry: activeRollbackRegistry,
            ...(modSpec.getInvocationHandles
              ? { getInvocationHandles: modSpec.getInvocationHandles }
              : {})
          })
          const bridgedExit = yield* bridged
            .effect(pluginCtx)
            .pipe(Scope.provide(hostScope), Effect.exit)
          registries.activePlugins.push({
            id: normalizedModPluginId,
            state: { status: Exit.isSuccess(bridgedExit) ? "active" : "failed" }
          })
        }
      }

      return backendRef
    })
  )
}
