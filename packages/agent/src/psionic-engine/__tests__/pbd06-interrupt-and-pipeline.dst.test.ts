/**
 * PBD-06 (`OpenAgentsInc/openagents#14917`) — Tear Deterministic Simulation Testing (DST) Suite
 * (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`).
 *
 * Verifies deterministic `Interrupt` hook execution (`Escape`, `Ctrl+C`, mid-turn `steer` preemption)
 * and `ToolPipeline` dirty-file pre-overwrite snapshot recovery with `0` leaked timers.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { dst } from "@anomaly/tear/vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  computeFileContentHash,
  FileStateCache
} from "../../tools/fileStateCache.ts"
import {
  compilePsionicEngineLayer,
  HookRunnerService,
  ProviderRoundStreamEvent,
  TurnLoopService,
  TurnSnapshotStore,
  verifyFilePreconditionAndSnapshot,
  type InferenceProviderRegistryShape,
  type InterruptHookPayload
} from "../index.ts"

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

describe("PBD-06 — Interrupt Hooks & Dirty-File Pre-Overwrite Snapshots under Tear DST (#14917)", () => {
  it("fires Interrupt hooks deterministically on Escape and Ctrl+C mid-turn aborts with zero leaked timers", async () => {
    const workspace = makeDstDir("pbd06-dst-interrupt-")
    const receivedInterrupts: Array<InterruptHookPayload> = []

    for (const [idx, abortReason, expectedSource] of [
      [1, "Escape key pressed", "escape"],
      [2, "Ctrl+C SIGINT", "ctrl_c"]
    ] as const) {
      const startedGate = Effect.runSync(Deferred.make<void>())
      const controller = new AbortController()

      const slowRegistry: InferenceProviderRegistryShape = {
        streamRaw: () => Stream.empty,
        prewarmPrefix: () => Effect.void,
        abortPrewarm: () => Effect.void,
        streamRound: () =>
          Stream.unwrap(
            Effect.gen(function* () {
              yield* Deferred.succeed(startedGate, undefined)
              yield* Effect.never
              return Stream.empty
            })
          )
      }

      const layer = compilePsionicEngineLayer({
        sessionId: `sess-dst-${idx}`,
        homeDir: workspace,
        inferenceProvider: slowRegistry
      })

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const hooks = yield* HookRunnerService
            const turnLoop = yield* TurnLoopService

            hooks.register({
              id: `dst-interrupt-${idx}`,
              onInterrupt: (payload) =>
                Effect.sync(() => {
                  receivedInterrupts.push(payload)
                  return {}
                })
            })

            const turnFiber = yield* Effect.forkChild(
              Stream.runDrain(
                turnLoop.streamTurn({
                  sessionId: `sess-dst-${idx}`,
                  turnNumber: 1,
                  userPrompt: "Run long streaming analysis",
                  cwd: workspace,
                  baseUrl: "http://127.0.0.1:18080/v1",
                  model: "psionic-qwen4",
                  history: [],
                  onHistoryCommitted: () => {},
                  tools: [],
                  signal: controller.signal
                })
              ).pipe(Effect.ignore)
            )

            yield* Deferred.await(startedGate)
            controller.abort(abortReason)
            yield* Fiber.interrupt(turnFiber)
          }).pipe(Effect.provide(layer))
        )
      )

      expect(receivedInterrupts).toHaveLength(idx)
      expect(receivedInterrupts[idx - 1]?.source).toBe(expectedSource)
      expect(receivedInterrupts[idx - 1]?.reason).toContain(abortReason)
      expect(dst.pendingTimerCount()).toBe(0)
    }
  })

  it("fires Interrupt (source='steer') deterministically on mid-turn live steering preemption and leaves zero leaked timers", async () => {
    const workspace = makeDstDir("pbd06-dst-steer-")
    const receivedInterrupts: Array<InterruptHookPayload> = []
    let roundCount = 0
    let steerDelivered = false

    const steerRegistry: InferenceProviderRegistryShape = {
      streamRaw: () => Stream.empty,
      prewarmPrefix: () => Effect.void,
      abortPrewarm: () => Effect.void,
      streamRound: () =>
        Stream.unwrap(
          Effect.sync(() => {
            roundCount += 1
            return Stream.make(
              ProviderRoundStreamEvent.cases.Done.make({
                text: roundCount === 1 ? "Initial draft" : "Steered final answer",
                toolCalls: [],
                finishReason: "stop"
              })
            )
          })
        )
    }

    const layer = compilePsionicEngineLayer({
      sessionId: "sess-steer-dst",
      homeDir: workspace,
      inferenceProvider: steerRegistry
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const hooks = yield* HookRunnerService
          const turnLoop = yield* TurnLoopService

          hooks.register({
            id: "dst-steer-observer",
            onInterrupt: (payload) =>
              Effect.sync(() => {
                receivedInterrupts.push(payload)
                return {}
              })
          })

          const events = yield* Stream.runCollect(
            turnLoop.streamTurn({
              sessionId: "sess-steer-dst",
              turnNumber: 1,
              userPrompt: "Start working on feature A",
              cwd: workspace,
              baseUrl: "http://127.0.0.1:18080/v1",
              model: "psionic-qwen4",
              history: [],
              onHistoryCommitted: () => {},
              tools: [],
              drainLiveSteers: () =>
                Effect.sync(() => {
                  if (roundCount >= 1 && !steerDelivered) {
                    steerDelivered = true
                    return [{ prompt: "Pivot immediately to feature B" }]
                  }
                  return []
                })
            })
          )
          expect([...events].length).toBeGreaterThan(0)
        }).pipe(Effect.provide(layer))
      )
    )

    expect(roundCount).toBe(2)
    expect(receivedInterrupts).toHaveLength(1)
    expect(receivedInterrupts[0]?.source).toBe("steer")
    expect(dst.pendingTimerCount()).toBe(0)
  })

  it("recovers exact dirty-file bytes from pre-overwrite snapshots across deterministic simulated failures with zero leaked timers", async () => {
    const workspace = makeDstDir("pbd06-dst-snap-")
    const snapshotDir = path.join(workspace, ".snaps")
    const cache = new FileStateCache()
    const store = new TurnSnapshotStore({
      snapshotDir,
      sessionId: "sess-dst-snap"
    })

    const target = path.join(workspace, "stateful.json")
    const initialPayload = JSON.stringify({ step: 0, dirty: true }, null, 2)
    fs.writeFileSync(target, initialPayload, "utf8")
    const canonicalTarget = fs.realpathSync(target)
    const stat0 = fs.statSync(canonicalTarget)
    cache.recordRead({
      path: canonicalTarget,
      dev: stat0.dev,
      ino: stat0.ino,
      mtimeMs: stat0.mtimeMs,
      size: stat0.size,
      offset: 1,
      limit: 20,
      isPartialView: false,
      byteLength: stat0.size,
      contentHash: computeFileContentHash(Buffer.from(initialPayload, "utf8"))
    })

    const check = verifyFilePreconditionAndSnapshot({
      toolName: "edit",
      rawArgs: JSON.stringify({
        filePath: "stateful.json",
        oldString: '"step": 0',
        newString: '"step": 1'
      }),
      cwd: workspace,
      turnNumber: 1,
      fileStateCache: cache,
      turnSnapshots: store
    })
    expect(check.allowed).toBe(true)

    // Simulate interrupted partial write
    fs.writeFileSync(target, '{"step": ', "utf8")
    expect(store.restorePreOverwriteSnapshot(1, target, cache)).toBe(true)
    expect(fs.readFileSync(target, "utf8")).toBe(initialPayload)
    expect(dst.pendingTimerCount()).toBe(0)
  })
})
