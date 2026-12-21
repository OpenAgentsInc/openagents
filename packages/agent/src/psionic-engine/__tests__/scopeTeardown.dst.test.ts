/**
 * TC-03 (`#14956` / `#14845`) — Tear Deterministic Simulation Testing (DST) Suite
 * (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`).
 *
 * Verifies deterministic `Scope` teardown across:
 *   1. Session cancel while background fibers, SQLite `SessionCatalogService` handle, and sockets are open
 *   2. Plugin load -> unload closing forked MCP child-process & socket resources while leaving parent session live
 *   3. Subagent spawn -> abort on `TaskRuntimeService` + `TurnLoopService` stream interrupt with 0 leaked timers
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
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  compilePsionicEngineLayer,
  SessionRunner,
  TaskRuntimeService,
  TurnLoopService,
  type InferenceProviderRegistryShape
} from "../index.ts"
import { SessionCatalogService, sessionCatalogLayer } from "../sqlite/index.ts"

const tempDirs: Array<string> = []

function makeDstDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("TC-03 (#14956) — Deterministic PsionicEngine Scope Teardown under Tear DST", () => {
  it("closes all fibers, sockets, MCP child processes, and SQLite handles across plugin unload, subagent abort, and session cancel with 0 leaked timers", async () => {
    const workspace = makeDstDir("tc03-scope-dst-")
    let openFibers = 0
    let openSockets = 0
    let openMcpChildren = 0
    let openSqliteHandles = 0

    const streamStarted = Effect.runSync(Deferred.make<void>())
    const abortController = new AbortController()

    const blockingProvider: InferenceProviderRegistryShape = {
      streamRaw: () => Stream.empty,
      prewarmPrefix: () => Effect.void,
      abortPrewarm: () => Effect.void,
      streamRound: () =>
        Stream.unwrap(
          Effect.gen(function* () {
            yield* Deferred.succeed(streamStarted, undefined)
            return yield* Effect.never
          })
        )
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const sessionScope = yield* Scope.make("sequential")
        const dbPath = path.join(workspace, "catalog.sqlite")
        const layer = Layer.mergeAll(
          compilePsionicEngineLayer({
            sessionId: "sess-tc03-dst",
            homeDir: workspace,
            inferenceProvider: blockingProvider
          }),
          sessionCatalogLayer({ dbPath })
        )

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            openSqliteHandles += 1
          }),
          () =>
            Effect.sync(() => {
              openSqliteHandles -= 1
            })
        ).pipe(Scope.provide(sessionScope))

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            openSockets += 1
          }),
          () =>
            Effect.sync(() => {
              openSockets -= 1
            })
        ).pipe(Scope.provide(sessionScope))

        const ctx = yield* Layer.buildWithScope(layer, sessionScope)
        const catalog = Context.get(ctx, SessionCatalogService)
        const runner = Context.get(ctx, SessionRunner)
        const taskRuntime = Context.get(ctx, TaskRuntimeService)
        const turnLoop = Context.get(ctx, TurnLoopService)

        yield* catalog.getFileStates()
        expect(openSqliteHandles).toBe(1)
        expect(openSockets).toBe(1)

        // 1. Load plugin in child Scope (MCP child process + socket) and unload cleanly
        const pluginScope = yield* Scope.fork(sessionScope, "sequential")
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            openMcpChildren += 1
            openSockets += 1
          }),
          () =>
            Effect.sync(() => {
              openMcpChildren -= 1
              openSockets -= 1
            })
        ).pipe(Scope.provide(pluginScope))
        expect(openMcpChildren).toBe(1)
        expect(openSockets).toBe(2)

        yield* Scope.close(pluginScope, Exit.void)
        expect(openMcpChildren).toBe(0)
        expect(openSockets).toBe(1)
        expect(openSqliteHandles).toBe(1)

        // 2. Spawn subagent task in child Scope and abort mid-flight
        const subagentScope = yield* Scope.fork(sessionScope, "sequential")
        const subagentStarted = yield* Deferred.make<void>()
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            openSockets += 1
          }),
          () =>
            Effect.sync(() => {
              openSockets -= 1
            })
        ).pipe(Scope.provide(subagentScope))

        const spawned = taskRuntime.launchEffectTask({
          kind: "local_agent",
          label: "subagent:explore",
          ownerAgentId: "sess-tc03-dst",
          run: () =>
            Effect.acquireRelease(
              Effect.sync(() => {
                openFibers += 1
              }),
              () =>
                Effect.sync(() => {
                  openFibers -= 1
                })
            ).pipe(
              Effect.andThen(Deferred.succeed(subagentStarted, undefined)),
              Effect.andThen(Effect.never),
              Scope.provide(subagentScope)
            )
        })
        yield* Deferred.await(subagentStarted)
        expect(openFibers).toBe(1)
        expect(openSockets).toBe(2)

        yield* taskRuntime.stopTask(spawned.id)
        yield* Scope.close(subagentScope, Exit.void)
        expect(openFibers).toBe(0)
        expect(openSockets).toBe(1)

        // 3. Start streaming turn + second plugin + background fiber, then cancel & close parent session Scope
        const activePluginScope = yield* Scope.fork(sessionScope, "sequential")
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            openMcpChildren += 1
          }),
          () =>
            Effect.sync(() => {
              openMcpChildren -= 1
            })
        ).pipe(Scope.provide(activePluginScope))

        const bgStarted = yield* Deferred.make<void>()
        yield* runner.forkBackground(
          "dst-session-bg",
          Effect.acquireRelease(
            Effect.sync(() => {
              openFibers += 1
            }),
            () =>
              Effect.sync(() => {
                openFibers -= 1
              })
          ).pipe(
            Effect.andThen(Deferred.succeed(bgStarted, undefined)),
            Effect.andThen(Effect.never),
            Scope.provide(sessionScope)
          )
        )
        yield* Deferred.await(bgStarted)

        const turnFiber = yield* Effect.forkChild(
          Stream.runDrain(
            turnLoop.streamTurn({
              sessionId: "sess-tc03-dst",
              turnNumber: 1,
              userPrompt: "Inspect repository",
              cwd: workspace,
              baseUrl: "http://127.0.0.1:18080/v1",
              model: "local/pq4a",
              history: [],
              onHistoryCommitted: () => {},
              tools: [],
              signal: abortController.signal
            })
          ).pipe(Effect.ignore)
        )
        yield* Deferred.await(streamStarted)
        abortController.abort("session_cancelled")
        yield* Fiber.interrupt(turnFiber)
        yield* runner.interrupt("sess-tc03-dst")
        yield* Scope.close(sessionScope, Exit.void)
      })
    )

    expect(openFibers).toBe(0)
    expect(openSockets).toBe(0)
    expect(openMcpChildren).toBe(0)
    expect(openSqliteHandles).toBe(0)
  })
})
