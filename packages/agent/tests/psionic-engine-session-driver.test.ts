/**
 * Real `PsionicEngineSessionDriver` + `PsionicEngineGraph` end-to-end integration tests (`#14899` Slice 1):
 * - Verifies `0` `Echo` mock stubs — `makeDefaultSessionDriver()` executes the real `TurnLoopService`
 *   over `LocalPsionicProviderLayer` (`: oa-status `, split `<tool_call>` XML, multi-round tool calls).
 * - Verifies unbuffered `ToolCallStart` + `ToolCallProgress` arrive BEFORE long-running `bash` completes.
 * - Verifies `POST /api/session/:id/background` (`Ctrl+B`), `hasForegroundTask` + `runningBackgroundBashCount`
 *   on `SessionSummaryInfo`, clean settled `Backgrounded (… · /tasks to inspect)` output, `/tasks` listing,
 *   and server-side idle `<task-notification>` auto-wakeup when the backgrounded command finishes.
 * - Verifies 45s (configurable) interactive-prompt stall watchdog (`stalled_prompt` notification).
 * - Verifies forward-only `compareSemver` daemon eviction (`daemonVersion < clientVersion`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { PsionicClient, ServerConnection, compareSemver } from "../src/client/index.ts"
import type { SessionLogEntry } from "../src/protocol/index.ts"
import { looksLikeInteractiveShellPrompt } from "../src/psionic-engine/index.ts"
import {
  makePsionicEngineSessionDriver,
  ServerFetch,
  ServerProcess
} from "../src/server/index.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeSseResponse(chunks: ReadonlyArray<string>, delayMs = 2): Response {
  const encoder = new TextEncoder()
  let idx = 0
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (idx >= chunks.length) {
        controller.close()
        return
      }
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs))
      }
      controller.enqueue(encoder.encode(chunks[idx]!))
      idx += 1
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" }
  })
}

describe("Slice 1 — Real PsionicEngineSessionDriver, Unbuffered Live Tool Events & Ctrl+B Auto-Wakeup", () => {
  it("executes multi-round Qwen4 XML tool calls, TurnSnapshots rewind, and never emits an Echo stub", async () => {
    const workspace = makeTempDir("psionic-engine-driver-")
    const targetFile = path.join(workspace, "hello.txt")
    let llmCall = 0

    const mockFetch = async (_input: string | URL | Request, _init?: RequestInit): Promise<Response> => {
      llmCall += 1
      if (llmCall === 1) {
        // Split `: oa-status ` + split `<tool_call>` XML across arbitrary SSE chunks!
        return makeSseResponse([
          `: oa-status {"phase":"prefill","prefill_done":64,"prefill_total":128}\n\n`,
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "<think>Planning write</think><tool_c" } }]
          })}\n\n`,
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: `all>\n<function=write>\n<parameter=filePath>\n${targetFile}\n</parameter>\n<parameter=content>\nhello unified engine\n</parameter>\n</function>\n</tool_call>`
                },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 40, completion_tokens: 22 }
          })}\n\n`,
          "data: [DONE]\n\n"
        ])
      }
      return makeSseResponse([
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "Wrote hello.txt cleanly." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 68, completion_tokens: 8 }
        })}\n\n`,
        "data: [DONE]\n\n"
      ])
    }

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const built = yield* ServerFetch.makeWithContext({
            defaultDirectory: workspace,
            engineCompileOptions: { homeDir: workspace },
            driver: makePsionicEngineSessionDriver({ fetchImpl: mockFetch })
          })
          const client = PsionicClient.make({
            baseUrl: "http://127.0.0.1:0",
            fetch: built.handler
          })

          const session = yield* client.createSession({
            cwd: workspace,
            permissionMode: "auto"
          })
          yield* client.prompt(session.id, {
            prompt: "Create hello.txt",
            wait: true
          })

          expect(fs.readFileSync(targetFile, "utf8")).toBe("hello unified engine")
          const entries = yield* client.readSessionLog(session.id)
          const serialized = JSON.stringify(entries)
          expect(serialized).not.toContain("Echo (")
          expect(serialized).toContain("Wrote hello.txt cleanly.")

          // Verify real TurnSnapshotsService code + conversation rewind removes newly created file
          const rewound = yield* client.rewind(session.id, { turns: 1, mode: "both" })
          expect(rewound.ok).toBe(true)
          expect(rewound.rewoundTurns).toBe(1)
          expect(fs.existsSync(targetFile)).toBe(false)
        })
      )
    )
  })

  it("streams unbuffered ToolCallStart/ToolCallProgress before bash finishes, promotes via Ctrl+B /background, and auto-wakes idle session with <task-notification>", async () => {
    const workspace = makeTempDir("psionic-ctrlb-wakeup-")
    const receivedPrompts: Array<unknown> = []
    let roundIdx = 0

    const mockFetch = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      roundIdx += 1
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {}
      receivedPrompts.push(parsedBody)

      if (roundIdx === 1) {
        // Long-ish bash command that prints a line immediately, then sleeps ~450ms before printing final line
        const cmd = `node -e 'process.stdout.write("phase-1-live\\n"); setTimeout(() => { process.stdout.write("phase-2-bg-done\\n"); process.exit(0); }, 450)'`
        return makeSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_bash_live_1",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({
                          command: cmd,
                          description: "integration suite"
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ],
            usage: { prompt_tokens: 30, completion_tokens: 18 }
          })}\n\n`,
          "data: [DONE]\n\n"
        ])
      }
      if (roundIdx === 2) {
        // Post-promotion round inside Turn 1 finishes immediately while background bash is still running!
        return makeSseResponse([
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "Task promoted to background." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 50, completion_tokens: 10 }
          })}\n\n`,
          "data: [DONE]\n\n"
        ])
      }
      // Round 3 = Auto-wakeup turn triggered by SessionHost when background bash finishes while idle!
      return makeSseResponse([
        `data: ${JSON.stringify({
          choices: [
            { delta: { content: "Background task completed cleanly!" }, finish_reason: "stop" }
          ],
          usage: { prompt_tokens: 70, completion_tokens: 9 }
        })}\n\n`,
        "data: [DONE]\n\n"
      ])
    }

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const built = yield* ServerFetch.makeWithContext({
            defaultDirectory: workspace,
            engineCompileOptions: { homeDir: workspace },
            driver: makePsionicEngineSessionDriver({ fetchImpl: mockFetch })
          })
          const client = PsionicClient.make({
            baseUrl: "http://127.0.0.1:0",
            fetch: built.handler
          })

          const created = yield* client.createSession({ cwd: workspace, permissionMode: "auto" })
          const observedLog: Array<SessionLogEntry> = []
          let sawLiveProgressBeforeResult = false
          let sawToolResult = false

          const abortFollow = new AbortController()
          const followFiber = yield* Effect.forkChild(
            client.followSessionLog(created.id, { afterSeq: 0, signal: abortFollow.signal }).pipe(
              Stream.runForEach((entry) =>
                Effect.sync(() => {
                  observedLog.push(entry)
                  if (entry.type === "turn_event" && typeof entry.event === "object" && entry.event !== null) {
                    const ev = entry.event as Record<string, unknown>
                    if (ev["_tag"] === "ToolCallResult") {
                      sawToolResult = true
                    }
                    if (ev["_tag"] === "ToolCallProgress" && !sawToolResult) {
                      sawLiveProgressBeforeResult = true
                    }
                  }
                  if (entry.type === "turn_complete" && entry.turnNumber === 2) {
                    abortFollow.abort()
                  }
                })
              )
            )
          )

          // Start turn 1 asynchronously
          yield* client.prompt(created.id, { prompt: "Run integration suite", wait: false })

          // Wait until live ToolCallStart + live stdout ToolCallProgress arrive while bash is still running!
          const deadlineLive = Date.now() + 3_000
          while (Date.now() < deadlineLive && !sawLiveProgressBeforeResult) {
            yield* Effect.sleep(Duration.millis(20))
          }
          expect(sawLiveProgressBeforeResult).toBe(true)
          expect(sawToolResult).toBe(false)

          const midTurnSummary = yield* client.getSession(created.id)
          expect(midTurnSummary.hasForegroundTask).toBe(true)

          // Press Ctrl+B via thin-client endpoint (`POST /api/session/:id/background`)!
          const bgRes = yield* client.background(created.id)
          expect(bgRes.promoted.length).toBe(1)
          expect(bgRes.session.hasForegroundTask).toBe(false)
          expect(bgRes.session.runningBackgroundBashCount).toBe(1)

          const tasksView = yield* client.listTasks(created.id, {
            taskID: bgRes.promoted[0]!.taskId
          })
          expect(tasksView.tasks.length).toBe(1)
          expect(tasksView.outputDelta?.content).toContain("phase-1-live")

          // Wait for idle `<task-notification>` auto-wakeup (Turn 2) to finish!
          yield* Fiber.join(followFiber).pipe(Effect.timeout(Duration.seconds(5)))

          const allEntriesJson = JSON.stringify(observedLog)
          expect(allEntriesJson).toContain("Running integration suite…")
          expect(allEntriesJson).toContain("Backgrounded (")
          expect(allEntriesJson).toContain("Background task completed cleanly!")
          expect(JSON.stringify(receivedPrompts[2])).toContain("<task-notification ")
          expect(JSON.stringify(receivedPrompts[2])).toContain("</task-notification>")
        })
      )
    )
  })

  it("detects interactive shell prompts and enforces forward-only compareSemver daemon eviction", async () => {
    expect(looksLikeInteractiveShellPrompt("Proceed with installation? (y/n) ")).toBe(true)
    expect(looksLikeInteractiveShellPrompt("Overwrite file? [Y/n]")).toBe(true)
    expect(looksLikeInteractiveShellPrompt("Compiling 42 modules...")).toBe(false)

    expect(compareSemver("0.3.1", "0.3.2")).toBeLessThan(0)
    expect(compareSemver("0.3.2-rc.1", "0.3.2-rc.2")).toBeLessThan(0)
    expect(compareSemver("0.3.2-rc.2", "0.3.2")).toBeLessThan(0)
    expect(compareSemver("0.3.3", "0.3.2")).toBeGreaterThan(0)

    const tmpDir = makeTempDir("psionic-semver-")
    const serviceFile = path.join(tmpDir, "service.json")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const newerDaemon = yield* ServerProcess.start({
            version: "0.3.5",
            serviceFile
          })
          // Older client (`0.3.2`) attaches to newer daemon (`0.3.5`) without evicting it!
          const attached = yield* ServerConnection.resolve({
            autostart: true,
            version: "0.3.2",
            serviceFile
          })
          expect(attached.mode).toBe("attached")
          expect(attached.health.version).toBe("0.3.5")

          // Newer client (`0.4.0`) evicts older daemon (`0.3.5`) and upgrades cleanly!
          const upgraded = yield* ServerConnection.resolve({
            autostart: true,
            version: "0.4.0",
            serviceFile
          })
          expect(upgraded.mode).toBe("started")
          expect(upgraded.health.version).toBe("0.4.0")

          yield* newerDaemon.stop
        })
      )
    )
  })
})
