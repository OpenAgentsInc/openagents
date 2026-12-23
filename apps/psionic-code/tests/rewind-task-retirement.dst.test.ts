/**
 * Tear DST (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`)
 * Verification Suite for `#15043`:
 *   1. Deterministic `TaskRuntime` + `SubagentService.retireAfterTurn` fiber retirement on
 *      `/rewind` (`turnNumber > targetTurn` drained before restoring files, `<= targetTurn` preserved)
 *      with `0` leaked timers.
 *   2. Cross-session `SessionCatalogService` `session_claims` + persisted snapshot manifest
 *      detection raises `DirtyCheckoutConflictError` (`conflictingFiles`), while allowing
 *      `conversation-only` and `force: true`.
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
  DirtyCheckoutConflictError,
  TurnSnapshotStore
} from "../src/chat/turnSnapshots.ts"
import { TaskRuntime } from "../src/runtime/taskRuntime.ts"
import {
  compilePsionicEngineLayer,
  SubagentService,
  TaskRuntimeService,
  TurnSnapshotsService,
  type InferenceProviderRegistryShape
} from "@openagentsinc/agent/psionic-engine/index.ts"
import {
  SessionCatalogService,
  sessionCatalogLayer
} from "@openagentsinc/agent/psionic-engine/sqlite/index.ts"
import {
  FileStateCache,
  computeFileContentHash
} from "@openagentsinc/agent/tools/fileStateCache.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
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

describe("#15043 Rewind Task/Subagent Drain & Shared-Checkout Safety under Tear DST (failOnLeakedTimers: true)", () => {
  it("interrupts and awaits post-target SubagentService & TaskRuntime fibers before restoring files with 0 leaked timers", async () => {
    const root = makeTempDir("oa-rewind-subagent-dst-")
    const workspace = path.join(root, "repo")
    fs.mkdirSync(workspace, { recursive: true })
    const targetFile = path.join(workspace, "index.ts")
    fs.writeFileSync(targetFile, "export const step = 0\n", "utf8")

    const events: Array<string> = []

    const noopProvider: InferenceProviderRegistryShape = {
      streamRaw: () => Stream.empty,
      prewarmPrefix: () => Effect.void,
      abortPrewarm: () => Effect.void,
      streamRound: () => Stream.empty
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const sessionScope = yield* Scope.make("sequential")
        const engineLayer = compilePsionicEngineLayer({
          sessionId: "ses-dst-subagent",
          homeDir: root,
          interactivePromptStallMs: 0,
          inferenceProvider: noopProvider
        })
        const ctx = yield* Layer.buildWithScope(engineLayer, sessionScope)
        const taskRuntime = Context.get(ctx, TaskRuntimeService)
        const snapshots = Context.get(ctx, TurnSnapshotsService)
        const subagents = Context.get(ctx, SubagentService)
        const cache = new FileStateCache()

        // Turn 1: edit index.ts (0 -> 1) and launch a turn-1 background task that must survive rewind to turn 1
        taskRuntime.setCurrentTurnNumber(1)
        snapshots.beginTurn({
          turn: 1,
          historyLengthBefore: 0,
          turnsBefore: 0,
          transcriptHeadUuid: null,
          promptPreview: "turn 1"
        })
        const p1 = snapshots.preparePreEditSnapshot(1, targetFile)
        if (p1) snapshots.commitPreEditSnapshot(1, p1)
        fs.writeFileSync(targetFile, "export const step = 1\n", "utf8")
        snapshots.finishTurn(1)

        const turn1Gate = yield* Deferred.make<void>()
        const turn1Task = taskRuntime.launchEffectTask({
          kind: "local_workflow",
          label: "turn-1-survivor",
          turnNumber: 1,
          run: () => Deferred.await(turn1Gate).pipe(Effect.as({ ok: true }))
        })

        // Turn 2: edit index.ts (1 -> 2) and spawn a foreground/custom subagent
        taskRuntime.setCurrentTurnNumber(2)
        snapshots.beginTurn({
          turn: 2,
          historyLengthBefore: 2,
          turnsBefore: 1,
          transcriptHeadUuid: null,
          promptPreview: "turn 2"
        })
        const p2 = snapshots.preparePreEditSnapshot(2, targetFile)
        if (p2) snapshots.commitPreEditSnapshot(2, p2)
        fs.writeFileSync(targetFile, "export const step = 2\n", "utf8")
        snapshots.finishTurn(2)

        const subStarted = yield* Deferred.make<void>()

        const subFiber = yield* Effect.forkChild(
          Effect.provide(
            subagents.runSubagent({
              parentSessionId: "ses-dst-subagent",
              turnNumber: 2,
              agent: "general",
              prompt: "work in turn 2",
              cwd: workspace,
              baseUrl: "http://127.0.0.1:11434/v1",
              model: "psionic-local",
              tools: [],
              manageForegroundDirectly: true,
              customChildExecution: ({ signal }) =>
                Effect.gen(function* () {
                  yield* Effect.callback<void>((resume) => {
                    const onAbort = () => {
                      events.push("subagent-aborted")
                      resume(Effect.void)
                    }
                    if (signal?.aborted) {
                      onAbort()
                      return Effect.void
                    }
                    signal?.addEventListener("abort", onAbort, { once: true })
                    Deferred.doneUnsafe(subStarted, Exit.void)
                    return Effect.sync(() => {
                      signal?.removeEventListener("abort", onAbort)
                    })
                  })
                  events.push("subagent-drained")
                  return { text: "aborted", ok: false, toolsExecuted: 0 }
                })
            }),
            ctx
          )
        )

        yield* Deferred.await(subStarted)
        expect(subagents.listActiveSubagents?.("ses-dst-subagent").length).toBe(1)

        const rewindRes = yield* snapshots.rewindEffect({
          selector: { kind: "steps", steps: 1 },
          mode: "both",
          fileStateCache: cache,
          cwd: workspace,
          drainAfterTurn: (targetTurn) =>
            Effect.gen(function* () {
              yield* taskRuntime.retireTasksAfterTurnEffect(targetTurn)
              if (subagents.retireAfterTurn) {
                yield* subagents.retireAfterTurn("ses-dst-subagent", targetTurn)
              }
              events.push("drain-finished")
            })
        })
        events.push(`file-restored:${fs.readFileSync(targetFile, "utf8").trim()}`)

        expect(rewindRes.ok).toBe(true)
        expect(rewindRes.targetTurn).toBe(1)
        expect(events).toEqual([
          "subagent-aborted",
          "subagent-drained",
          "drain-finished",
          "file-restored:export const step = 1"
        ])

        expect(taskRuntime.getTask(turn1Task.id)?.status).toBe("running")

        yield* Deferred.succeed(turn1Gate, undefined)
        yield* taskRuntime.stopTask(turn1Task.id)
        yield* Fiber.join(subFiber)
        yield* Scope.close(sessionScope, Exit.void)
      })
    )
  })

  it("enforces SessionCatalogService session_claims DirtyCheckoutConflictError across sibling sessions with 0 leaked timers", async () => {
    const root = makeTempDir("oa-rewind-claims-dst-")
    const homeDir = path.join(root, "home")
    const workspace = path.join(root, "shared-checkout")
    fs.mkdirSync(workspace, { recursive: true })
    const sharedFile = path.join(workspace, "shared.ts")
    fs.writeFileSync(sharedFile, "export const state = 'base'\n", "utf8")

    const dbPath = path.join(root, "catalog.sqlite")

    await Effect.runPromise(
      Effect.gen(function* () {
        const testScope = yield* Scope.make("sequential")
        const catCtx = yield* Layer.buildWithScope(sessionCatalogLayer({ dbPath }), testScope)
        const catalog = Context.get(catCtx, SessionCatalogService)
        const runtimeA = yield* TaskRuntime.makeScoped({
          sessionId: "ses-claim-A",
          tasksDir: path.join(root, "tasks-A"),
          interactivePromptStallMs: 0
        }).pipe(Scope.provide(testScope))

        yield* catalog.upsertSession({
          sessionId: "ses-claim-A",
          filePath: path.join(root, "ses-claim-A.jsonl"),
          cwd: workspace,
          provider: "psionic",
          model: "local",
          startedAt: "2026-12-23T00:00:00.000Z",
          updatedAt: "2026-12-23T00:00:01.000Z",
          turns: 1,
          firstPrompt: "edit shared",
          totalTokens: 10
        })
        yield* catalog.upsertSession({
          sessionId: "ses-claim-B",
          filePath: path.join(root, "ses-claim-B.jsonl"),
          cwd: workspace,
          provider: "psionic",
          model: "local",
          startedAt: "2026-12-23T00:00:00.000Z",
          updatedAt: "2026-12-23T00:00:02.000Z",
          turns: 1,
          firstPrompt: "concurrent edit",
          totalTokens: 10
        })
        yield* catalog.acquireClaim({ sessionId: "ses-claim-A", holderId: "holder-A" })
        yield* catalog.acquireClaim({ sessionId: "ses-claim-B", holderId: "holder-B" })

        const storeA = new TurnSnapshotStore({ sessionId: "ses-claim-A", homeDir })
        const cacheA = new FileStateCache()
        storeA.beginTurn({
          turn: 1,
          historyLengthBefore: 0,
          turnsBefore: 0,
          transcriptHeadUuid: null,
          promptPreview: "A turn 1"
        })
        const pA = storeA.preparePreEditSnapshot(1, sharedFile)
        if (pA) storeA.commitPreEditSnapshot(1, pA)
        const bufA = Buffer.from("export const state = 'from-A'\n", "utf8")
        fs.writeFileSync(sharedFile, bufA)
        const stA = fs.statSync(sharedFile)
        cacheA.recordWrite({
          path: sharedFile,
          mtimeMs: stA.mtimeMs,
          size: stA.size,
          contentHash: computeFileContentHash(bufA),
          byteLength: bufA.byteLength
        })
        storeA.finishTurn(1)

        const storeB = new TurnSnapshotStore({ sessionId: "ses-claim-B", homeDir })
        storeB.beginTurn({
          turn: 1,
          historyLengthBefore: 0,
          turnsBefore: 0,
          transcriptHeadUuid: null,
          promptPreview: "B turn 1"
        })
        const pB = storeB.preparePreEditSnapshot(1, sharedFile)
        if (pB) storeB.commitPreEditSnapshot(1, pB)
        fs.writeFileSync(sharedFile, "export const state = 'from-B'\n", "utf8")
        storeB.finishTurn(1)

        const conflictExit = yield* Effect.exit(
          storeA.rewindEffect({
            selector: { kind: "steps", steps: 1 },
            mode: "both",
            fileStateCache: cacheA,
            cwd: workspace,
            catalog,
            drainAfterTurn: (t) => runtimeA.retireTasksAfterTurnEffect(t).pipe(Effect.asVoid)
          })
        )
        expect(Exit.isFailure(conflictExit)).toBe(true)
        if (Exit.isFailure(conflictExit)) {
          const errOpt = Exit.findErrorOption(conflictExit)
          expect(errOpt._tag).toBe("Some")
          if (errOpt._tag === "Some") {
            expect(errOpt.value).toBeInstanceOf(DirtyCheckoutConflictError)
            expect(errOpt.value.conflictingFiles).toEqual(["shared.ts"])
          }
        }
        expect(fs.readFileSync(sharedFile, "utf8")).toBe("export const state = 'from-B'\n")

        const forcedRes = yield* storeA.rewindEffect({
          selector: { kind: "steps", steps: 1 },
          mode: "code-only",
          force: true,
          fileStateCache: cacheA,
          cwd: workspace,
          catalog
        })
        expect(forcedRes.ok).toBe(true)
        expect(fs.readFileSync(sharedFile, "utf8")).toBe("export const state = 'base'\n")

        fs.writeFileSync(sharedFile, "export const state = 'from-B-again'\n", "utf8")
        const convRes = yield* storeA.rewindEffect({
          selector: { kind: "steps", steps: 1 },
          mode: "conversation-only",
          fileStateCache: cacheA,
          cwd: workspace,
          catalog
        })
        expect(convRes.ok).toBe(true)
        expect(fs.readFileSync(sharedFile, "utf8")).toBe("export const state = 'from-B-again'\n")

        yield* catalog.releaseClaim({ sessionId: "ses-claim-A", holderId: "holder-A" })
        yield* catalog.releaseClaim({ sessionId: "ses-claim-B", holderId: "holder-B" })
        yield* Scope.close(testScope, Exit.void)
      })
    )
  })
})
