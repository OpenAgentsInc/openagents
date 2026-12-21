/**
 * TC-03 (`#14956` / `#14845`) — Tear Effect v4 Model-Based `Scope` Teardown Suite
 * (`@anomaly/tear/mbt` + `EffectHostScheduler`, `concurrency: 2`).
 *
 * Drives real `PsionicEngine` `Scope` trees (`compilePsionicEngineLayer`, `SessionRunner`,
 * `TaskRuntimeService`, `sessionCatalogLayer` SQLite `DatabaseSync`, forked plugin MCP
 * child-process scopes, socket handles, and subagent fibers) across concurrent interleavings of:
 *   1. Session open (allocating SQLite catalog handle + session socket + background fiber)
 *   2. Plugin load & unload (forking child `Scope` with MCP child-process + transport socket)
 *   3. Subagent spawn & abort (launching scoped subagent fiber + tool socket on `TaskRuntimeService`)
 *   4. Session cancel / close (closing parent `Scope` while plugin/subagent work is still active)
 *
 * Proves zero leaked fibers, sockets, MCP child processes, or SQLite handles after every
 * `unloadPlugin`, `abortSubagent`, and `cancelSession`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  compilePsionicEngineLayer,
  SessionRunner,
  TaskRuntimeService,
  type SessionRunnerShape,
  type TaskRuntime
} from "../index.ts"
import { SessionCatalogService, sessionCatalogLayer } from "../sqlite/index.ts"

export type ScopeAction =
  | { readonly op: "openSession"; readonly sessionId: string }
  | { readonly op: "loadPlugin"; readonly sessionId: string; readonly pluginId: string }
  | { readonly op: "unloadPlugin"; readonly sessionId: string; readonly pluginId: string }
  | { readonly op: "spawnSubagent"; readonly sessionId: string; readonly subagentId: string }
  | { readonly op: "abortSubagent"; readonly sessionId: string; readonly subagentId: string }
  | { readonly op: "cancelSession"; readonly sessionId: string }

export interface ScopeReply {
  readonly op: ScopeAction["op"]
  readonly ok: boolean
}

export interface ScopeSnapshot {
  readonly liveSessionCount: number
  readonly livePluginKeys: readonly string[]
  readonly liveSubagentKeys: readonly string[]
  readonly openFibers: number
  readonly openSockets: number
  readonly openMcpChildren: number
  readonly openSqliteHandles: number
  readonly expectedMaxFibers: number
  readonly expectedOpenSockets: number
  readonly expectedOpenMcpChildren: number
  readonly expectedOpenSqliteHandles: number
  readonly leakedResourceCount: number
}

interface RefState {
  seq: number
  knownSessions: string[]
}

interface LivePluginEntry {
  readonly pluginId: string
  readonly scope: Scope.Closeable
}

interface LiveSubagentEntry {
  readonly subagentId: string
  readonly taskId: string
  readonly scope: Scope.Closeable
}

interface LiveSessionEntry {
  readonly sessionId: string
  readonly scope: Scope.Closeable
  readonly runner: SessionRunnerShape
  readonly taskRuntime: TaskRuntime
  readonly plugins: Map<string, LivePluginEntry>
  readonly subagents: Map<string, LiveSubagentEntry>
}

class ScopeTeardownHarness {
  readonly sched: EffectHostScheduler
  private readonly plantLeakBug: boolean
  private readonly tempDir: string
  private readonly sessions = new Map<string, LiveSessionEntry>()
  private readonly pendingKeys = new Set<string>()

  private openFibers = 0
  private openSockets = 0
  private openMcpChildren = 0
  private openSqliteHandles = 0

  constructor(seed: bigint, plantLeakBug: boolean) {
    this.plantLeakBug = plantLeakBug
    this.tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-scope-tear-"))
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 5,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_700_000_000_000
      }
    })
  }

  private acquireSocket(label: string, scope: Scope.Scope): Effect.Effect<void> {
    return Effect.acquireRelease(
      Effect.sync(() => {
        this.openSockets += 1
        void label
      }),
      () =>
        Effect.sync(() => {
          this.openSockets -= 1
        })
    ).pipe(Scope.provide(scope))
  }

  private acquireMcpChild(label: string, scope: Scope.Scope): Effect.Effect<void> {
    return Effect.acquireRelease(
      Effect.sync(() => {
        this.openMcpChildren += 1
        void label
      }),
      () =>
        Effect.sync(() => {
          this.openMcpChildren -= 1
        })
    ).pipe(Scope.provide(scope))
  }

  private spawnSupervisedFiber(
    label: string,
    scope: Scope.Scope
  ): Effect.Effect<Fiber.Fiber<void, never>> {
    const self = this
    return Effect.gen(function* () {
      const started = yield* Deferred.make<void>()
      yield* Scope.addFinalizer(scope, Deferred.succeed(started, undefined).pipe(Effect.asVoid))
      const fiber = yield* Effect.acquireRelease(
        Effect.sync(() => {
          self.openFibers += 1
          void label
        }),
        () =>
          Effect.sync(() => {
            self.openFibers -= 1
          })
      ).pipe(
        Effect.andThen(Deferred.succeed(started, undefined)),
        Effect.andThen(Effect.never),
        Scope.provide(scope),
        Effect.ensuring(Deferred.succeed(started, undefined)),
        Effect.forkIn(scope)
      )
      yield* Deferred.await(started)
      return fiber
    })
  }

  async act(action: ScopeAction): Promise<ScopeReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `${action.op}:${action.sessionId}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow

          if (action.op === "openSession") {
            const openKey = `open:${action.sessionId}`
            if (self.sessions.has(action.sessionId) || self.pendingKeys.has(openKey)) {
              return { op: action.op, ok: false }
            }
            self.pendingKeys.add(openKey)
            try {
              const sessionScope = yield* Scope.make("sequential")
              const dbPath = path.join(self.tempDir, `${action.sessionId}-catalog.sqlite`)
              const engineLayer = Layer.mergeAll(
                compilePsionicEngineLayer({
                  sessionId: action.sessionId,
                  homeDir: self.tempDir
                }),
                sessionCatalogLayer({ dbPath })
              )
              yield* Effect.acquireRelease(
                Effect.sync(() => {
                  self.openSqliteHandles += 1
                }),
                () =>
                  Effect.sync(() => {
                    self.openSqliteHandles -= 1
                  })
              ).pipe(Scope.provide(sessionScope))

              const ctx = yield* Layer.buildWithScope(engineLayer, sessionScope)
              const catalog = Context.get(ctx, SessionCatalogService)
              yield* catalog.getFileStates()

              yield* self.acquireSocket(`session:${action.sessionId}`, sessionScope)
              yield* self.spawnSupervisedFiber(`session-bg:${action.sessionId}`, sessionScope)

              self.sessions.set(action.sessionId, {
                sessionId: action.sessionId,
                scope: sessionScope,
                runner: Context.get(ctx, SessionRunner),
                taskRuntime: Context.get(ctx, TaskRuntimeService),
                plugins: new Map(),
                subagents: new Map()
              })
              return { op: action.op, ok: true }
            } finally {
              self.pendingKeys.delete(openKey)
            }
          }

          const cancelKey = `cancel:${action.sessionId}`
          const session = self.sessions.get(action.sessionId)
          if (!session || self.pendingKeys.has(cancelKey)) {
            return { op: action.op, ok: false }
          }

          if (action.op === "loadPlugin") {
            const plugKey = `plug:${action.sessionId}:${action.pluginId}`
            if (session.plugins.has(action.pluginId) || self.pendingKeys.has(plugKey)) {
              return { op: action.op, ok: false }
            }
            self.pendingKeys.add(plugKey)
            try {
              const pluginScope = self.plantLeakBug
                ? yield* Scope.make("sequential")
                : yield* Scope.fork(session.scope, "sequential")
              yield* self.acquireMcpChild(`mcp:${action.pluginId}`, pluginScope)
              yield* self.acquireSocket(`mcp-sock:${action.pluginId}`, pluginScope)
              yield* self.spawnSupervisedFiber(`plugin-watch:${action.pluginId}`, pluginScope)
              if (!self.sessions.has(action.sessionId) || self.pendingKeys.has(cancelKey)) {
                yield* Scope.close(pluginScope, Exit.void)
                return { op: action.op, ok: false }
              }
              session.plugins.set(action.pluginId, {
                pluginId: action.pluginId,
                scope: pluginScope
              })
              return { op: action.op, ok: true }
            } finally {
              self.pendingKeys.delete(plugKey)
            }
          }

          if (action.op === "unloadPlugin") {
            const plug = session.plugins.get(action.pluginId)
            if (!plug) {
              return { op: action.op, ok: false }
            }
            session.plugins.delete(action.pluginId)
            if (!self.plantLeakBug) {
              yield* Scope.close(plug.scope, Exit.void)
            }
            return { op: action.op, ok: true }
          }

          if (action.op === "spawnSubagent") {
            const subKey = `sub:${action.sessionId}:${action.subagentId}`
            if (session.subagents.has(action.subagentId) || self.pendingKeys.has(subKey)) {
              return { op: action.op, ok: false }
            }
            self.pendingKeys.add(subKey)
            try {
              const subScope = self.plantLeakBug
                ? yield* Scope.make("sequential")
                : yield* Scope.fork(session.scope, "sequential")
              yield* self.acquireSocket(`subagent-sock:${action.subagentId}`, subScope)
              const started = yield* Deferred.make<void>()
              yield* Scope.addFinalizer(
                session.scope,
                Deferred.succeed(started, undefined).pipe(Effect.asVoid)
              )
              yield* Scope.addFinalizer(
                subScope,
                Deferred.succeed(started, undefined).pipe(Effect.asVoid)
              )
              const task = session.taskRuntime.launchEffectTask({
                kind: "local_agent",
                label: `subagent:${action.subagentId}`,
                ownerAgentId: action.sessionId,
                run: () =>
                  Effect.acquireRelease(
                    Effect.sync(() => {
                      self.openFibers += 1
                    }),
                    () =>
                      Effect.sync(() => {
                        self.openFibers -= 1
                      })
                  ).pipe(
                    Effect.andThen(Deferred.succeed(started, undefined)),
                    Effect.andThen(Effect.never),
                    Scope.provide(subScope),
                    Effect.ensuring(Deferred.succeed(started, undefined))
                  )
              })
              yield* Deferred.await(started)
              if (!self.sessions.has(action.sessionId) || self.pendingKeys.has(cancelKey)) {
                yield* session.taskRuntime.stopTask(task.id)
                yield* Scope.close(subScope, Exit.void)
                return { op: action.op, ok: false }
              }
              session.subagents.set(action.subagentId, {
                subagentId: action.subagentId,
                taskId: task.id,
                scope: subScope
              })
              return { op: action.op, ok: true }
            } finally {
              self.pendingKeys.delete(subKey)
            }
          }

          if (action.op === "abortSubagent") {
            const sub = session.subagents.get(action.subagentId)
            if (!sub) {
              return { op: action.op, ok: false }
            }
            session.subagents.delete(action.subagentId)
            if (!self.plantLeakBug) {
              yield* session.taskRuntime.stopTask(sub.taskId)
              yield* Scope.close(sub.scope, Exit.void)
            }
            return { op: action.op, ok: true }
          }

          self.pendingKeys.add(cancelKey)
          try {
            self.sessions.delete(action.sessionId)
            for (const sub of session.subagents.values()) {
              yield* session.taskRuntime.stopTask(sub.taskId)
            }
            session.plugins.clear()
            session.subagents.clear()
            yield* session.runner.interrupt(action.sessionId)
            yield* session.runner.awaitBackgroundIdle()
            yield* Scope.close(session.scope, Exit.void)
            return { op: action.op, ok: true }
          } finally {
            self.pendingKeys.delete(cancelKey)
          }
        })
      )
    )
  }

  observe(): ScopeSnapshot {
    let pluginCount = 0
    let subagentCount = 0
    const livePluginKeys: string[] = []
    const liveSubagentKeys: string[] = []

    for (const s of this.sessions.values()) {
      for (const pid of s.plugins.keys()) {
        pluginCount += 1
        livePluginKeys.push(`${s.sessionId}:${pid}`)
      }
      for (const sid of s.subagents.keys()) {
        subagentCount += 1
        liveSubagentKeys.push(`${s.sessionId}:${sid}`)
      }
    }

    const sessionCount = this.sessions.size
    const expectedOpenSqliteHandles = sessionCount
    const expectedOpenMcpChildren = pluginCount
    const expectedOpenSockets = sessionCount + pluginCount + subagentCount
    const expectedMaxFibers = sessionCount + pluginCount + subagentCount

    const leakedResourceCount =
      Math.max(0, this.openSqliteHandles - expectedOpenSqliteHandles) +
      Math.max(0, this.openMcpChildren - expectedOpenMcpChildren) +
      Math.max(0, this.openSockets - expectedOpenSockets) +
      Math.max(0, this.openFibers - expectedMaxFibers)

    return {
      liveSessionCount: sessionCount,
      livePluginKeys,
      liveSubagentKeys,
      openFibers: this.openFibers,
      openSockets: this.openSockets,
      openMcpChildren: this.openMcpChildren,
      openSqliteHandles: this.openSqliteHandles,
      expectedMaxFibers,
      expectedOpenSockets,
      expectedOpenMcpChildren,
      expectedOpenSqliteHandles,
      leakedResourceCount
    }
  }

  async close(): Promise<void> {
    const remaining = [...this.sessions.values()]
    this.sessions.clear()
    for (const s of remaining) {
      await this.sched.run(Scope.close(s.scope, Exit.void))
    }
    try {
      fs.rmSync(this.tempDir, { recursive: true, force: true })
    } catch {
      // Best-effort temp cleanup
    }
  }
}

const scopeHost = host<ScopeTeardownHarness, ScopeAction, ScopeReply, ScopeSnapshot>({
  open: async (ctx) => new ScopeTeardownHarness(ctx.seed, ctx.bug === "leaked-scope-resource"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<ScopeAction, RefState, { engine: typeof scopeHost }>({
  id: "psionic-engine-scope-teardown",
  description:
    "Deterministic Scope resource teardown across session cancel, plugin unload, and subagent abort (0 leaked fibers, sockets, MCP children, or SQLite handles)",
  bug: "leaked-scope-resource",
  maxSteps: 14,
  concurrency: 2,
  hosts: { engine: scopeHost },

  state: () => ({ seq: 1, knownSessions: [] }),

  choices(w): Choice<ScopeAction>[] {
    const seq = w.state.seq
    const snap = w.snapshots.engine
    const out: Choice<ScopeAction>[] = []

    if (snap.liveSessionCount < 2) {
      out.push(choice({ op: "openSession", sessionId: `ses_${seq}` }, 6))
    }

    for (const sid of w.state.knownSessions.slice(-2)) {
      out.push(choice({ op: "loadPlugin", sessionId: sid, pluginId: `plug_${seq}` }, 5))
      out.push(choice({ op: "spawnSubagent", sessionId: sid, subagentId: `sub_${seq}` }, 5))
      out.push(choice({ op: "cancelSession", sessionId: sid }, 3))
    }

    for (const key of snap.livePluginKeys) {
      const [sessionId, pluginId] = key.split(":")
      if (sessionId && pluginId) {
        out.push(choice({ op: "unloadPlugin", sessionId, pluginId }, 6))
      }
    }

    for (const key of snap.liveSubagentKeys) {
      const [sessionId, subagentId] = key.split(":")
      if (sessionId && subagentId) {
        out.push(choice({ op: "abortSubagent", sessionId, subagentId }, 6))
      }
    }

    return out
  },

  act(w, action) {
    w.state.seq += 1
    if (action.op === "openSession" && !w.state.knownSessions.includes(action.sessionId)) {
      w.state.knownSessions.push(action.sessionId)
    }
    w.hosts.engine.send(action)
  },

  check(w) {
    const snap = w.snapshots.engine
    assert(
      snap.leakedResourceCount === 0,
      "zero-leaked-scope-resources",
      `leaked resources detected: fibers=${snap.openFibers}/${snap.expectedMaxFibers}, sockets=${snap.openSockets}/${snap.expectedOpenSockets}, mcp=${snap.openMcpChildren}/${snap.expectedOpenMcpChildren}, sqlite=${snap.openSqliteHandles}/${snap.expectedOpenSqliteHandles}`
    )
    expect(snap.openSqliteHandles, "exact-sqlite-handle-count").toEqual(
      snap.expectedOpenSqliteHandles
    )
    expect(snap.openMcpChildren, "exact-mcp-child-count").toEqual(snap.expectedOpenMcpChildren)
    expect(snap.openSockets, "exact-socket-count").toEqual(snap.expectedOpenSockets)
  }
})
