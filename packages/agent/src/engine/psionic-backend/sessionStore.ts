/**
 * Per-session state, `PsionicEngine` instance lifecycle, `#sqlite` `SessionCatalogService` +
 * `.jsonl` dual-projection, compaction, fork, and revert for `PsionicRuntimeBackend` (`Wave 4B` / `#14810`).
 */
import fs from "node:fs"
import path from "node:path"
import { Model, Provider } from "../pluginContract.ts"
import { Session, SessionMessage } from "../pluginContract.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import {
  compilePsionicEngineLayer,
  SessionEventBus,
  SessionRunner,
  ToolPipeline,
  type SessionEventBusShape,
  type SessionRunnerShape,
  type ToolPipelineShape
} from "../../psionic-engine/index.ts"
import {
  sessionCatalogLayer,
  SessionCatalogService,
  type SessionCatalogServiceShape
} from "../../psionic-engine/sqlite/index.ts"
import { storedItemsToHookContextMessages } from "./messageCodec.ts"
import type { PluginHostRegistries } from "./pluginEditors.ts"
import type {
  BackendBusEvent,
  BackendSessionCreateInput,
  BackendSessionInfo,
  StoredSessionItem
} from "./types.ts"

export interface ManagedBackendSession {
  readonly info: BackendSessionInfo
  readonly items: Array<StoredSessionItem>
  stagedRevertMessageId: string | null
  readonly pendingResumeSynthetics: Array<string>
  readonly engineScope: Scope.Closeable
  readonly runner: SessionRunnerShape
  readonly pipeline: ToolPipelineShape
  readonly bus: SessionEventBusShape
  transcriptPath: string | null
  turnCounter: number
}

export interface SessionCatalogBridge {
  readonly sessionsDir: string | undefined
  readonly catalog: SessionCatalogServiceShape | null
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

export function makeSessionCatalogBridgeEffect(
  sessionsDir: string | undefined,
  hostScope: Scope.Scope
): Effect.Effect<SessionCatalogBridge> {
  return Effect.gen(function* () {
    if (!sessionsDir || !sessionsDir.trim()) {
      return {
        sessionsDir: undefined,
        catalog: null,
        appendRecord: () => {},
        syncSummary: () => Effect.void
      }
    }
    const dir = path.resolve(sessionsDir.trim())
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const catLayer = sessionCatalogLayer({ sessionsDir: dir })
    const catCtxOpt = yield* Layer.buildWithScope(catLayer, hostScope).pipe(
      Effect.option
    )
    const catalog =
      catCtxOpt._tag === "Some" ? Context.get(catCtxOpt.value, SessionCatalogService) : null

    const ensureTranscriptPath = (session: ManagedBackendSession): string => {
      if (session.transcriptPath) return session.transcriptPath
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
      catalog,
      appendRecord: (session, record) => {
        try {
          const p = ensureTranscriptPath(session)
          fs.appendFileSync(p, `${JSON.stringify(record)}\n`, "utf8")
        } catch {
          // Best-effort transcript append
        }
      },
      syncSummary: (session, extra) => {
        if (!catalog) return Effect.void
        const filePath = ensureTranscriptPath(session)
        const firstUser = session.items.find((i) => i.type === "user")?.text ?? extra?.promptPreview ?? ""
        return catalog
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
            ...(session.info.parentID ? { parentSessionId: String(session.info.parentID), isSubagent: true } : {})
          })
          .pipe(Effect.ignore)
      }
    }
  })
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
        Effect.mapError((err) => (err instanceof Error ? err : new Error(String((err as { message?: unknown })?.message ?? err))))
      )
    }
  })
}

export function createManagedSessionEffect(input: {
  readonly createReq: BackendSessionCreateInput
  readonly fallbackCwd: string
  readonly registries: PluginHostRegistries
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
    const agent = input.createReq.agent ? String(input.createReq.agent) : input.registries.defaultAgentId
    const parentID = input.createReq.parentID ? Session.ID.make(String(input.createReq.parentID)) : undefined
    const title = input.createReq.title?.trim() || "New Session"

    const engineScope = yield* Scope.make()
    yield* Scope.addFinalizer(input.hostScope, Scope.close(engineScope, Exit.void))
    const engineCtx = yield* Layer.buildWithScope(
      compilePsionicEngineLayer({ sessionId: rawId }),
      engineScope
    )
    const runner = Context.get(engineCtx, SessionRunner)
    const pipeline = Context.get(engineCtx, ToolPipeline)
    const bus = Context.get(engineCtx, SessionEventBus)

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

    const managed: ManagedBackendSession = {
      info,
      items: [],
      stagedRevertMessageId: null,
      pendingResumeSynthetics: [],
      engineScope,
      runner,
      pipeline,
      bus,
      transcriptPath: null,
      turnCounter: 0
    }

    yield* input.catalogBridge.syncSummary(managed)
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
    return managed
  })
}

export function compactManagedSessionEffect(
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
    const summaryText =
      hookResult?.summary?.trim() ||
      `Compacted ${messages.length} messages in ${session.info.directory}.`
    const checkpoint = `<conversation-checkpoint>\n${summaryText}\n</conversation-checkpoint>`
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
