/**
 * `makePsionicRuntimeBackendLayer` — Pure Effect v4 runtime backend (`Wave 4B` / `#14810`)
 * powering `OpenAgentsEngine` and Desktop directly on `PsionicEngine` (`< 5ms` boot,
 * `0` `40ms` polling loops, `0` legacy external SDK/client imports).
 */
import { PermissionSaved, SessionMessage } from "../pluginContract.ts"
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { extractLastAssistantTextFromContext } from "../../plugin/contextAndSpillHelpers.ts"
import { createBuiltInTools } from "./builtInTools.ts"
import { createMcpClientHost } from "./mcpClientHost.ts"
import {
  createPluginHostRegistries,
  rebuildToolRegistryEffect
} from "./pluginEditors.ts"
import {
  evaluateAndAssertPermissionEffect,
  initializePluginsInScope,
  type PluginHostBridge
} from "./pluginHost.ts"
import {
  compactManagedSessionEffect,
  createManagedSessionEffect,
  makeSessionCatalogBridgeEffect,
  runSessionHooksEffect,
  type ManagedBackendSession,
  type SessionCatalogBridge
} from "./sessionStore.ts"
import { executeSessionTurnEffect } from "./turnLoop.ts"
import {
  PsionicBackendService,
  type BackendBusEvent,
  type PendingFormSlot,
  type PendingPermissionSlot,
  type PsionicBackendLayerOptions,
  type PsionicRuntimeBackend,
  type StoredMessagePart,
  type TrackedJobEntry,
  type TrackedShellProcess
} from "./types.ts"
import { createWebSearchHostState, executeWebSearchQuery } from "./websearchHost.ts"

export * from "./types.ts"

export function makePsionicRuntimeBackendLayer(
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
      const catalogBridge = yield* makeSessionCatalogBridgeEffect(options.sessionsDir, hostScope)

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
      let builtInsRef: ReturnType<typeof createBuiltInTools> = []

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
            executeSessionTurnEffect(managed, {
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

      builtInsRef = createBuiltInTools({
        getSessionCwd: (sid) => sessions.get(sid)?.info.directory ?? options.cwd,
        sessionsDir: options.sessionsDir,
        assertPermission: (inp) => evaluateAndAssertPermissionEffect(pluginBridge, inp),
        makeShellEnv: (sid, signal) => ({
          sessionID: sid,
          cwd: sessions.get(sid)?.info.directory ?? options.cwd,
          sessionsDir: options.sessionsDir,
          runBeforeShellHooks: (inv) =>
            Effect.gen(function* () {
              for (const h of registries.shellHooksBefore) {
                yield* h(inv).pipe(Effect.orElseSucceed(() => undefined))
              }
            }),
          emitEvent,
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
          signal
        }),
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
                void Effect.runPromise(backendRef.sessions.interrupt({ sessionID: childId }))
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
                  const reply = extractLastAssistantTextFromContext(child!.items) || "(Completed.)"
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
            const reply = extractLastAssistantTextFromContext(child.items)
            job.status = "completed"
            job.time.completed = Date.now()
            emitEvent({ type: "experimental.job.updated", data: { info: job } })
            return { childSessionID: childId, output: reply || "(Subagent completed.)" }
          })
      })

      backendRef = buildBackendImplementation({
        options,
        hostScope,
        registries,
        catalogBridge,
        mcpHost,
        builtIns: () => builtInsRef,
        sessions,
        pendingPermissions,
        pendingForms,
        shells,
        jobs,
        emitEvent,
        subscribeEvents,
        startTurnOnSession
      })

      yield* initializePluginsInScope(pluginBridge, options.plugins, hostScope)
      return backendRef
    })
  )
}

function buildBackendImplementation(ctx: {
  readonly options: PsionicBackendLayerOptions
  readonly hostScope: Scope.Scope
  readonly registries: ReturnType<typeof createPluginHostRegistries>
  readonly catalogBridge: SessionCatalogBridge
  readonly mcpHost: ReturnType<typeof createMcpClientHost>
  readonly builtIns: () => ReadonlyArray<import("../pluginContract.ts").Tool.Info>
  readonly sessions: Map<string, ManagedBackendSession>
  readonly pendingPermissions: Map<string, PendingPermissionSlot>
  readonly pendingForms: Map<string, PendingFormSlot>
  readonly shells: Map<string, TrackedShellProcess>
  readonly jobs: Map<string, TrackedJobEntry>
  readonly emitEvent: (ev: BackendBusEvent) => void
  readonly subscribeEvents: (types?: ReadonlyArray<string>) => Stream.Stream<BackendBusEvent>
  readonly startTurnOnSession: (managed: ManagedBackendSession) => Effect.Effect<void>
}): PsionicRuntimeBackend {
  const reloadTools = () => rebuildToolRegistryEffect(ctx.registries, ctx.builtIns())

  return {
    sessions: {
      list: (inp) =>
        Effect.sync(() => {
          let list = [...ctx.sessions.values()].map((s) => s.info)
          if (inp?.directory) {
            list = list.filter((s) => s.directory === inp.directory)
          }
          if (inp?.parentID) {
            const pid = String(inp.parentID)
            list = list.filter((s) => String(s.parentID ?? "") === pid)
          }
          list.sort((a, b) => b.time.updated - a.time.updated)
          if (inp?.limit && inp.limit > 0) list = list.slice(0, inp.limit)
          return { data: list }
        }),
      get: (inp) => Effect.sync(() => ctx.sessions.get(String(inp.sessionID))?.info ?? null),
      active: () =>
        Effect.sync(() => {
          const out: Record<string, boolean> = {}
          for (const [sid, s] of ctx.sessions.entries()) {
            if (s.runner.isActiveSync(sid)) out[sid] = true
          }
          return out
        }),
      create: (inp) =>
        Effect.gen(function* () {
          const created = yield* createManagedSessionEffect({
            createReq: inp,
            fallbackCwd: ctx.options.cwd,
            registries: ctx.registries,
            hostScope: ctx.hostScope,
            catalogBridge: ctx.catalogBridge,
            emitEvent: ctx.emitEvent
          })
          ctx.sessions.set(String(created.info.id), created)
          return created.info
        }),
      switchAgent: (inp) =>
        Effect.sync(() => {
          const s = ctx.sessions.get(String(inp.sessionID))
          if (s) s.info.agent = String(inp.agent)
        }),
      switchModel: (inp) =>
        Effect.sync(() => {
          const s = ctx.sessions.get(String(inp.sessionID))
          if (s) {
            s.info.model = {
              providerID: String(inp.model.providerID),
              id: String(inp.model.id)
            }
          }
        }),
      context: (inp) =>
        Effect.sync(() => [...(ctx.sessions.get(String(inp.sessionID))?.items ?? [])]),
      synthetic: (inp) =>
        Effect.gen(function* () {
          const s = ctx.sessions.get(String(inp.sessionID))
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
            yield* ctx.startTurnOnSession(s)
          }
        }),
      prompt: (inp) =>
        Effect.gen(function* () {
          const sid = String(inp.sessionID)
          const s = ctx.sessions.get(sid)
          if (!s) return yield* Effect.fail(new Error(`Session "${sid}" not found.`))
          if (inp.delivery !== "queue" && s.runner.isActiveSync(sid)) {
            yield* s.runner.interrupt(sid, "user").pipe(Effect.ignore)
            yield* s.runner.awaitIdle(sid).pipe(Effect.ignore)
          }
          const promptEv: Record<string, unknown> = {
            sessionID: sid,
            prompt: { text: inp.text, ...(inp.files ? { files: inp.files } : {}) }
          }
          yield* runSessionHooksEffect(ctx.registries, "prompt", promptEv, s.info.model.providerID).pipe(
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
          ctx.catalogBridge.appendRecord(s, {
            type: "user_prompt",
            sessionId: sid,
            text: finalText,
            timestamp: new Date(now).toISOString()
          })
          yield* ctx.catalogBridge.syncSummary(s, { promptPreview: finalText })
          yield* ctx.startTurnOnSession(s)
        }),
      interrupt: (inp) =>
        Effect.gen(function* () {
          const sid = String(inp.sessionID)
          const s = ctx.sessions.get(sid)
          if (!s) return
          for (const [pid, slot] of ctx.pendingPermissions.entries()) {
            if (slot.sessionID === sid) {
              ctx.pendingPermissions.delete(pid)
              Deferred.doneUnsafe(slot.deferred, Exit.succeed({ decision: "reject", message: "Interrupted" }))
            }
          }
          for (const [fid, form] of ctx.pendingForms.entries()) {
            if (form.sessionID === sid) {
              ctx.pendingForms.delete(fid)
              Deferred.doneUnsafe(form.deferred, Exit.succeed({ kind: "cancelled", message: "Interrupted" }))
            }
          }
          yield* s.runner.interrupt(sid, "user").pipe(Effect.ignore)
        }),
      wait: (inp) =>
        Effect.gen(function* () {
          const sid = String(inp.sessionID)
          const s = ctx.sessions.get(sid)
          if (!s) return
          yield* s.runner.awaitIdle(sid)
        }),
      compact: (inp) => {
        const s = ctx.sessions.get(String(inp.sessionID))
        if (!s) return Effect.fail(new Error(`Session "${String(inp.sessionID)}" not found.`))
        return compactManagedSessionEffect(s, ctx.registries, ctx.catalogBridge)
      },
      fork: (inp) =>
        Effect.gen(function* () {
          const parent = ctx.sessions.get(String(inp.sessionID))
          if (!parent) return yield* Effect.fail(new Error(`Session "${String(inp.sessionID)}" not found.`))
          const forked = yield* createManagedSessionEffect({
            createReq: {
              location: { directory: parent.info.directory },
              title: `${parent.info.title} (fork)`,
              agent: parent.info.agent,
              model: parent.info.model
            },
            fallbackCwd: ctx.options.cwd,
            registries: ctx.registries,
            hostScope: ctx.hostScope,
            catalogBridge: ctx.catalogBridge,
            emitEvent: ctx.emitEvent
          })
          forked.items.push(...structuredClone(parent.items))
          ctx.sessions.set(String(forked.info.id), forked)
          yield* runSessionHooksEffect(
            ctx.registries,
            "fork",
            { sessionID: String(forked.info.id), parentID: String(parent.info.id) },
            forked.info.model.providerID
          ).pipe(Effect.orElseSucceed(() => undefined))
          return forked.info
        }),
      revert: {
        stage: (inp) =>
          Effect.sync(() => {
            const s = ctx.sessions.get(String(inp.sessionID))
            if (s) s.stagedRevertMessageId = String(inp.messageID)
          }),
        commit: (inp) =>
          Effect.sync(() => {
            const s = ctx.sessions.get(String(inp.sessionID))
            if (!s || !s.stagedRevertMessageId) return
            const idx = s.items.findIndex((item) => item.id === s.stagedRevertMessageId)
            if (idx >= 0) s.items.splice(idx)
            s.stagedRevertMessageId = null
          })
      },
      form: {
        reply: (inp) =>
          Effect.gen(function* () {
            const fid = String(inp.formID)
            const slot = ctx.pendingForms.get(fid)
            if (!slot) return yield* Effect.fail(new Error(`Form "${fid}" not found.`))
            ctx.pendingForms.delete(fid)
            yield* Deferred.succeed(slot.deferred, { kind: "replied", answer: inp.answer })
            ctx.emitEvent({
              type: "form.replied",
              data: { id: fid, sessionID: slot.sessionID, answer: inp.answer }
            })
          }),
        cancel: (inp) =>
          Effect.gen(function* () {
            const fid = String(inp.formID)
            const slot = ctx.pendingForms.get(fid)
            if (!slot) return yield* Effect.fail(new Error(`Form "${fid}" not found.`))
            ctx.pendingForms.delete(fid)
            yield* Deferred.succeed(slot.deferred, { kind: "cancelled", message: inp.message })
            ctx.emitEvent({
              type: "form.cancelled",
              data: { id: fid, sessionID: slot.sessionID, ...(inp.message ? { message: inp.message } : {}) }
            })
          })
      }
    },
    model: {
      list: () => Effect.sync(() => ({ data: [...ctx.registries.providers.values()].flatMap((p) => p.models) }))
    },
    provider: {
      list: () => Effect.sync(() => ({ data: [...ctx.registries.providers.values()].map((p) => p.info) }))
    },
    plugin: {
      list: () => Effect.sync(() => ({ data: [...ctx.registries.activePlugins] }))
    },
    websearch: {
      query: (inp) => executeWebSearchQuery(ctx.registries.websearch, inp.query)
    },
    permission: {
      reply: (inp) =>
        Effect.gen(function* () {
          const rid = String(inp.requestID)
          const slot = ctx.pendingPermissions.get(rid)
          if (!slot) return yield* Effect.fail(new Error(`Permission request "${rid}" not found.`))
          ctx.pendingPermissions.delete(rid)
          if (inp.decision === "always") {
            for (const res of slot.save) {
              const sid = String(PermissionSaved.ID.create())
              ctx.registries.savedPermissions.set(sid, { id: sid, action: slot.action, resource: res })
            }
          }
          yield* Deferred.succeed(slot.deferred, { decision: inp.decision, message: inp.message })
          ctx.emitEvent({
            type: "permission.replied",
            data: { sessionID: slot.sessionID, requestID: rid, reply: inp.decision }
          })
        }),
      saved: {
        list: () => Effect.sync(() => [...ctx.registries.savedPermissions.values()]),
        remove: (inp) =>
          Effect.sync(() => {
            ctx.registries.savedPermissions.delete(String(inp.id))
          })
      }
    },
    mcp: {
      list: () => Effect.sync(() => ({ data: ctx.mcpHost.listServerStatuses() })),
      connect: (inp) => ctx.mcpHost.connectServer(inp.server, reloadTools),
      disconnect: (inp) => ctx.mcpHost.disconnectServer(inp.server, reloadTools)
    },
    experimental: {
      mcp: {
        add: (inp) => ctx.mcpHost.addServer(inp.server, inp.config as any, reloadTools),
        remove: (inp) => ctx.mcpHost.removeServer(inp.server, reloadTools)
      },
      job: {
        list: (inp) =>
          Effect.sync(() => {
            let list = [...ctx.jobs.values()]
            if (inp?.sessionID) {
              const sid = String(inp.sessionID)
              list = list.filter((j) => j.sessionID === sid)
            }
            if (inp?.kind) {
              list = list.filter((j) => j.kind === inp.kind)
            }
            return list
          }),
        cancel: (inp) =>
          Effect.sync(() => {
            const j = ctx.jobs.get(inp.id)
            if (j) {
              j.status = "stopped"
              j.time.completed = Date.now()
              j.cancel?.()
              ctx.emitEvent({ type: "experimental.job.updated", data: { info: j } })
            }
          })
      }
    },
    shell: {
      get: (inp) => Effect.sync(() => ({ data: ctx.shells.get(String(inp.id)) ?? null })),
      list: () => Effect.sync(() => ({ data: [...ctx.shells.values()] })),
      output: (inp) =>
        Effect.sync(() => {
          const sh = ctx.shells.get(String(inp.id))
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
      subscribe: (inp) => ctx.subscribeEvents(inp?.types)
    },
    listTools: () =>
      Effect.sync(() => [...ctx.registries.tools.entries()].map(([id, t]) => ({ ...t, id })))
  }
}
