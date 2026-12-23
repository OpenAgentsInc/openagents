/**
 * `DesktopPsionicServerAttachment` — Shared `~/.openagents/psionic-code/service.json`
 * daemon continuity (`after=<seq>&follow=true` replay, `#sqlite` catalog sharing,
 * `409` idempotent approval settlement) and `611984b651`-style atomic per-server
 * `forgetServer` teardown (`Wave 4B` / `#14810`).
 */
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import {
  resolve as resolveServerConnection,
  type ResolvedServerConnection,
  type VersionMismatchPolicy
} from "../client/serverConnection.ts"
import { makeSharedEvents } from "../client/sharedEvents.ts"
import type { OpenAgentsEngine } from "../OpenAgentsEngine.ts"
import { InvalidRequestError } from "../protocol/errors.ts"
import type {
  ApprovalDecision,
  PsionicServerEvent,
  SessionLogEntry
} from "../protocol/events.ts"
import type { SessionSummaryInfo } from "../protocol/session.ts"
import {
  SessionCatalogService,
  sessionCatalogLayer
} from "../psionic-engine/sqlite/index.ts"
import { resolveDefaultPsionicServiceDir } from "../server/serverProcess.ts"
import {
  buildUnifiedLoopbackDaemonDescriptor,
  type UnifiedLoopbackDaemonDescriptor
} from "../server/unifiedDaemonDiscovery.ts"
import type {
  PsionicSessionDriver,
  PsionicSessionInstance
} from "../server/sessionTypes.ts"

export function resolveDefaultPsionicSessionsDir(homeDir: string = os.homedir()): string {
  return path.join(resolveDefaultPsionicServiceDir(homeDir), "sessions")
}

export function makeEnginePsionicSessionDriver(
  engine: OpenAgentsEngine,
  options?: { readonly sessionsDir?: string | undefined }
): PsionicSessionDriver {
  const sessionsDir = options?.sessionsDir
  return {
    createSession: (ctx) =>
      Effect.sync((): PsionicSessionInstance => {
        let title = ctx.request.title?.trim() || "OpenAgents Session"
        let model = ctx.request.model?.trim() || engine.getModel()
        let permissionMode = ctx.request.permissionMode?.trim() || "default"
        let reasoningEffort = ctx.request.reasoningEffort?.trim()
        return {
          getTitle: () => title,
          setTitle: (next) => {
            title = next
          },
          getModel: () => model,
          setModel: (next) => {
            model = next
          },
          getProvider: () => (model.includes("/") ? model.split("/")[0]! : "openagents"),
          getBaseUrl: () => "http://127.0.0.1/v1",
          getPermissionMode: () => permissionMode,
          setPermissionMode: (next) => {
            permissionMode = next
          },
          getReasoningEffort: () => reasoningEffort,
          setReasoningEffort: (next) => {
            reasoningEffort = next
          },
          runTurn: (turnCtx) =>
            Effect.gen(function* () {
              const forkInTurn = Effect.runForkWith(yield* Effect.context<never>())
              let accumulated = ""
              const unsub = engine.addEventListener((ev) => {
                const evConvId = "conversationId" in ev ? ev.conversationId : undefined
                if (evConvId && evConvId !== turnCtx.sessionID) return
                if (ev.kind === "reply") {
                  accumulated += ev.text
                  forkInTurn(
                    turnCtx.emitTurnEvent({ type: "text_delta", delta: ev.text }).pipe(Effect.ignore)
                  )
                } else if (ev.kind === "thought") {
                  forkInTurn(
                    turnCtx.emitTurnEvent({ type: "thinking_delta", delta: ev.text }).pipe(Effect.ignore)
                  )
                } else if (ev.kind === "permission_asked") {
                  forkInTurn(
                    turnCtx
                      .requestApproval({
                        approvalID: ev.id,
                        toolName: ev.action,
                        summary: ev.message || ev.action,
                        rawArgs: JSON.stringify({ resources: ev.resources }),
                        kind: "permission"
                      })
                      .pipe(
                        Effect.tap((settled) =>
                          Effect.promise(() =>
                            engine.replyPermission(
                              ev.id,
                              settled.decision === "allow-session"
                                ? "always"
                                : settled.decision === "allow"
                                  ? "once"
                                  : "reject",
                              ev.sessionId,
                              settled.feedback
                            )
                          )
                        ),
                        Effect.ignore
                      )
                  )
                }
              })
              const onAbort = () => {
                void engine.interrupt(turnCtx.sessionID).catch(() => undefined)
              }
              turnCtx.signal.addEventListener("abort", onAbort, { once: true })
              try {
                yield* Effect.tryPromise({
                  try: async () => {
                    await engine.sendPrompt(turnCtx.prompt, {
                      conversationId: turnCtx.sessionID,
                      model,
                      cwd: ctx.cwd
                    })
                    await engine.waitForIdle(turnCtx.sessionID)
                  },
                  catch: (e) =>
                    new InvalidRequestError({
                      message: e instanceof Error ? e.message : String(e)
                    })
                })
                return { text: accumulated }
              } finally {
                turnCtx.signal.removeEventListener("abort", onAbort)
                unsub()
              }
            })
        }
      }),
    ...(sessionsDir
      ? {
          listPersistedSessions: (directory?: string) =>
            Effect.gen(function* () {
              const scope = yield* Scope.make()
              try {
                const ctx = yield* Layer.buildWithScope(
                  sessionCatalogLayer({ sessionsDir }),
                  scope
                )
                const catalog = Context.get(ctx, SessionCatalogService)
                const rows = yield* catalog.listSessions({
                  ...(directory ? { cwd: directory } : {}),
                  includeEmpty: true,
                  limit: 100
                })
                return rows.map(
                  (r): SessionSummaryInfo => ({
                    id: r.sessionId,
                    title: r.sessionName ?? (r.firstPrompt.slice(0, 64) || "Psionic Session"),
                    status: "idle",
                    cwd: r.cwd,
                    model: r.model,
                    provider: r.provider,
                    baseUrl: "http://127.0.0.1/v1",
                    permissionMode: "default",
                    createdAt: r.startedAt,
                    updatedAt: r.updatedAt,
                    turns: r.turns,
                    respawnCount: 0,
                    latestSeq: 0,
                    oldestBufferedSeq: 0,
                    bufferedEventCount: 0,
                    subscriberCount: 0,
                    totalInputTokens: r.totalTokens,
                    totalOutputTokens: 0,
                    pendingApprovals: []
                  })
                )
              } finally {
                yield* Scope.close(scope, Exit.void)
              }
            }).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<SessionSummaryInfo>))
        }
      : {})
  }
}

export interface DesktopServerAttachmentOptions {
  readonly directory: string
  readonly version?: string | undefined
  readonly mismatch?: VersionMismatchPolicy | undefined
  readonly serviceFile?: string | undefined
  readonly serviceDir?: string | undefined
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
  readonly autostart?: boolean | undefined
  readonly engine?: OpenAgentsEngine | undefined
  readonly driver?: PsionicSessionDriver | undefined
  readonly onServerEvent?: ((ev: PsionicServerEvent) => void) | undefined
  readonly onSessionLogEntry?: ((entry: SessionLogEntry) => void) | undefined
}

export interface DesktopServerAttachmentSnapshot {
  readonly connected: boolean
  readonly url: string
  readonly serverId: string
  readonly mode: string
  readonly activeSseFiberCount: number
  readonly activeLogStreamCount: number
  readonly activePollerCount: number
  readonly registeredMcpCount: number
  readonly pendingDialogCount: number
}

const runAttachmentBoundary = Effect.runPromiseWith(Context.empty())
const runAttachmentExitBoundary = Effect.runPromiseExitWith(Context.empty())

export class DesktopPsionicServerAttachment {
  private scope: Scope.Closeable | null = null
  private connection: ResolvedServerConnection | null = null
  private sharedEventsFiber: Fiber.Fiber<void, unknown> | null = null
  private readonly logStreams = new Map<
    string,
    {
      readonly fiberPromise: Promise<Fiber.Fiber<void, unknown> | null>
      readonly abort: AbortController
    }
  >()
  private readonly lastSeenSeqBySession = new Map<string, number>()
  private readonly mcpClosers = new Set<() => Promise<void> | void>()
  private readonly dialogClosers = new Set<() => void>()
  private readonly trackedPollers = new Set<ReturnType<typeof setInterval>>()
  private disposed = false

  async attach(options: DesktopServerAttachmentOptions): Promise<ResolvedServerConnection> {
    if (this.connection && !this.disposed) return this.connection
    this.disposed = false

    const sessionsDir =
      options.sessionsDir ?? resolveDefaultPsionicSessionsDir(options.homeDir)
    const driver =
      options.driver ??
      (options.engine
        ? makeEnginePsionicSessionDriver(options.engine, { sessionsDir })
        : undefined)

    const attached = await runAttachmentBoundary(
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        const conn = yield* resolveServerConnection({
          autostart: options.autostart !== false,
          mismatch: options.mismatch ?? "evict-older",
          directory: options.directory,
          version: options.version ?? "1.0.0",
          serviceFile: options.serviceFile,
          serviceDir: options.serviceDir,
          homeDir: options.homeDir,
          serverOptions: {
            version: options.version ?? "1.0.0",
            defaultDirectory: options.directory,
            ...(driver ? { driver } : {})
          }
        }).pipe(Scope.provide(scope))

        const shared = yield* makeSharedEvents(conn.client, {
          reconnectDelayMs: 250,
          maxAttempts: 8
        }).pipe(Scope.provide(scope))

        const fiber = yield* Effect.forkIn(
          shared.events.pipe(
            Stream.runForEach((ev) =>
              Effect.sync(() => {
                options.onServerEvent?.(ev)
              })
            ),
            Effect.ignore
          ),
          scope
        )
        return { scope, conn, fiber }
      })
    )
    this.scope = attached.scope
    this.connection = attached.conn
    this.sharedEventsFiber = attached.fiber

    return attached.conn
  }

  getConnection(): ResolvedServerConnection | null {
    return this.connection
  }

  getUnifiedDaemonDescriptor(directory?: string): UnifiedLoopbackDaemonDescriptor | null {
    const conn = this.connection
    if (!conn || this.disposed || !conn.registration) return null
    return buildUnifiedLoopbackDaemonDescriptor(conn.registration, {
      directory: directory ?? conn.client.directory,
      health: conn.health
    })
  }

  getLastSeenSeq(sessionID: string): number {
    return this.lastSeenSeqBySession.get(sessionID) ?? 0
  }

  registerMcpCloser(closer: () => Promise<void> | void): () => void {
    this.mcpClosers.add(closer)
    return () => {
      this.mcpClosers.delete(closer)
    }
  }

  registerDialogCloser(closer: () => void): () => void {
    this.dialogClosers.add(closer)
    return () => {
      this.dialogClosers.delete(closer)
    }
  }

  registerPoller(timer: ReturnType<typeof setInterval>): () => void {
    this.trackedPollers.add(timer)
    return () => {
      clearInterval(timer)
      this.trackedPollers.delete(timer)
    }
  }

  async listSessions(opts?: {
    readonly directory?: string | undefined
    readonly includeCatalog?: boolean | undefined
  }): Promise<ReadonlyArray<SessionSummaryInfo>> {
    if (!this.connection) return []
    return runAttachmentBoundary(
      this.connection.client.listSessions({
        directory: opts?.directory,
        includeCatalog: opts?.includeCatalog ?? true
      })
    )
  }

  async ensureSession(input: {
    readonly sessionID?: string | undefined
    readonly cwd?: string | undefined
    readonly title?: string | undefined
    readonly model?: string | undefined
    readonly provider?: string | undefined
    readonly baseUrl?: string | undefined
    readonly permissionMode?: string | undefined
  }): Promise<SessionSummaryInfo | null> {
    if (!this.connection) return null
    const cleanId = input.sessionID?.trim()
    if (cleanId) {
      const existingExit = await runAttachmentExitBoundary(
        this.connection.client.getSession(cleanId)
      )
      if (Exit.isSuccess(existingExit)) {
        return existingExit.value
      }
    }
    const createdExit = await runAttachmentExitBoundary(
      this.connection.client.createSession({
        ...(cleanId ? { sessionID: cleanId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.title ? { title: input.title } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {})
      })
    )
    if (Exit.isSuccess(createdExit)) {
      return createdExit.value
    }
    if (cleanId) {
      const fallbackExit = await runAttachmentExitBoundary(
        this.connection.client.getSession(cleanId)
      )
      if (Exit.isSuccess(fallbackExit)) return fallbackExit.value
    }
    return null
  }

  async steerSession(
    sessionID: string,
    prompt: string,
    opts?: {
      readonly delivery?: "steer" | "prompt" | "queue" | "turn" | undefined
      readonly wait?: boolean | undefined
    }
  ): Promise<{ readonly accepted: boolean; readonly status?: string | undefined }> {
    if (!this.connection) return { accepted: false }
    const mappedDelivery: "prompt" | "steer" =
      opts?.delivery === "prompt" || opts?.delivery === "turn" ? "prompt" : "steer"
    const res = await runAttachmentBoundary(
      this.connection.client.prompt(sessionID, {
        prompt,
        delivery: mappedDelivery,
        wait: opts?.wait ?? false
      })
    )
    return { accepted: true, status: res.status }
  }

  followSession(
    sessionID: string,
    opts?: {
      readonly afterSeq?: number | undefined
      readonly follow?: boolean | undefined
      readonly onEntry?: ((entry: SessionLogEntry) => void) | undefined
    }
  ): () => Promise<void> {
    if (!this.connection || !this.scope || this.disposed) {
      return async () => {}
    }
    const existing = this.logStreams.get(sessionID)
    if (existing) {
      existing.abort.abort()
      this.logStreams.delete(sessionID)
    }
    const abort = new AbortController()
    const startAfter = opts?.afterSeq ?? this.getLastSeenSeq(sessionID)
    const conn = this.connection
    const scope = this.scope
    const fiberPromise = runAttachmentBoundary(
      Effect.forkIn(
        conn.client
          .followSessionLog(sessionID, {
            afterSeq: startAfter,
            follow: opts?.follow ?? true,
            reconnect: opts?.follow !== false,
            signal: abort.signal
          })
          .pipe(
            Stream.runForEach((entry) =>
              Effect.sync(() => {
                const prev = this.lastSeenSeqBySession.get(sessionID) ?? 0
                if (entry.seq > prev) {
                  this.lastSeenSeqBySession.set(sessionID, entry.seq)
                }
                opts?.onEntry?.(entry)
              })
            ),
            Effect.ignore,
            Effect.ensuring(
              Effect.sync(() => {
                const cur = this.logStreams.get(sessionID)
                if (cur?.abort === abort) {
                  this.logStreams.delete(sessionID)
                }
              })
            )
          ),
        scope
      )
    )
      .then((fiber) => {
        if (abort.signal.aborted || this.disposed) {
          void runAttachmentBoundary(Fiber.interrupt(fiber).pipe(Effect.ignore))
          return null
        }
        return fiber
      })
      .catch((err) => {
        void err
        return null
      })
    this.logStreams.set(sessionID, { fiberPromise, abort })
    return async () => {
      abort.abort()
      this.logStreams.delete(sessionID)
      const fiber = await fiberPromise
      if (fiber) {
        await runAttachmentBoundary(Fiber.interrupt(fiber).pipe(Effect.ignore))
      }
    }
  }

  async replaySessionAfter(
    sessionID: string,
    afterSeq?: number
  ): Promise<ReadonlyArray<SessionLogEntry>> {
    if (!this.connection) return []
    const cursor = afterSeq ?? this.getLastSeenSeq(sessionID)
    const entries: Array<SessionLogEntry> = []
    await runAttachmentBoundary(
      this.connection.client
        .followSessionLog(sessionID, {
          afterSeq: cursor,
          follow: false,
          reconnect: false
        })
        .pipe(
          Stream.runForEach((entry) =>
            Effect.sync(() => {
              if (entry.seq > (this.lastSeenSeqBySession.get(sessionID) ?? 0)) {
                this.lastSeenSeqBySession.set(sessionID, entry.seq)
              }
              entries.push(entry)
            })
          )
        )
    )
    return entries
  }

  async settleApproval(
    sessionID: string,
    approvalID: string,
    decision: ApprovalDecision,
    opts?: { readonly source?: string | undefined; readonly feedback?: string | undefined }
  ): Promise<{ readonly settled: boolean; readonly alreadySettled: boolean }> {
    if (!this.connection) return { settled: false, alreadySettled: false }
    const exit = await runAttachmentExitBoundary(
      this.connection.client.settleApproval(sessionID, approvalID, {
        decision,
        source: opts?.source ?? "desktop",
        ...(opts?.feedback ? { feedback: opts.feedback } : {})
      })
    )
    if (Exit.isSuccess(exit)) {
      return { settled: true, alreadySettled: false }
    }
    const err = exit.cause
    const errStr = JSON.stringify(err)
    if (errStr.includes("ApprovalAlreadySettledError")) {
      return { settled: false, alreadySettled: true }
    }
    throw new Error(`Failed to settle approval ${approvalID}: ${errStr}`)
  }

  getSnapshot(): DesktopServerAttachmentSnapshot {
    return {
      connected: Boolean(this.connection && !this.disposed),
      url: this.connection?.url ?? "",
      serverId: this.connection?.health.id ?? "",
      mode: this.connection?.mode ?? "disconnected",
      activeSseFiberCount: (this.sharedEventsFiber ? 1 : 0) + this.logStreams.size,
      activeLogStreamCount: this.logStreams.size,
      activePollerCount: this.trackedPollers.size,
      registeredMcpCount: this.mcpClosers.size,
      pendingDialogCount: this.dialogClosers.size
    }
  }

  /**
   * Upstream `611984b651`-style atomic per-server disconnect & teardown:
   * cancels all active SSE fibers (`subscribeEvents` + `followSessionLog`), clears all
   * tracked pollers, closes per-server MCP OAuth/relay hosts, dismisses pending approval
   * & question dialogs, and optionally stops an owned `ServerProcess`.
   */
  async forgetServer(opts?: { readonly stopOwnedDaemon?: boolean | undefined }): Promise<void> {
    if (this.disposed && !this.scope && !this.connection) return
    this.disposed = true

    for (const timer of this.trackedPollers) {
      clearInterval(timer)
    }
    this.trackedPollers.clear()

    for (const closeDialog of [...this.dialogClosers]) {
      try {
        closeDialog()
      } catch {
        // Best-effort UI cleanup
      }
    }
    this.dialogClosers.clear()

    const logEntries = [...this.logStreams.values()]
    this.logStreams.clear()
    for (const item of logEntries) {
      item.abort.abort()
    }
    if (logEntries.length > 0) {
      const fibers = (await Promise.all(logEntries.map((i) => i.fiberPromise))).filter(
        (f): f is Fiber.Fiber<void, unknown> => f !== null
      )
      if (fibers.length > 0) {
        await runAttachmentBoundary(Fiber.interruptAll(fibers).pipe(Effect.ignore))
      }
    }

    const evFiber = this.sharedEventsFiber
    this.sharedEventsFiber = null
    if (evFiber) {
      await runAttachmentBoundary(Fiber.interrupt(evFiber).pipe(Effect.ignore))
    }

    const mcpList = [...this.mcpClosers]
    this.mcpClosers.clear()
    if (mcpList.length > 0) {
      await Promise.allSettled(mcpList.map((fn) => Promise.resolve(fn())))
    }

    const conn = this.connection
    this.connection = null
    if (opts?.stopOwnedDaemon === true && conn?.startedProcess) {
      await runAttachmentBoundary(conn.startedProcess.stop.pipe(Effect.ignore))
    }

    const scope = this.scope
    this.scope = null
    if (scope) {
      await runAttachmentBoundary(Scope.close(scope, Exit.void).pipe(Effect.ignore))
    }
  }
}

export const disposeDesktopServerAttachment = (
  attachment: DesktopPsionicServerAttachment | null | undefined,
  opts?: { readonly stopOwnedDaemon?: boolean | undefined }
): Promise<void> => (attachment ? attachment.forgetServer(opts) : Promise.resolve())
