import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import type { ChatEndpoint, ChatTurnEvent } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  ContentReplacementState,
  MAX_TOOL_CONCURRENCY,
  partitionToolCalls,
  spillToolOutputIfNeeded
} from "../src/chat/toolOutputSpill.ts"
import { createDefaultWorkspaceTools, type WorkspaceTool } from "../src/tools/workspaceTools.ts"

function createMockSseResponse(lines: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const payload = `${lines.join("\n")}\n`
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    }
  })
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { readonly code?: unknown }).code)
        : ""
    return code === "EPERM"
  }
}

function makeTimedFakeTool(options: {
  readonly name: string
  readonly readOnly: boolean
  readonly concurrencySafe: boolean
  readonly delayMs: number
  readonly onRun: (args: string) => Promise<string>
}): WorkspaceTool {
  return {
    name: options.name,
    description: `Fake ${options.name} tool`,
    origin: "builtin",
    parameters: { type: "object", properties: {}, required: [] },
    readOnly: options.readOnly,
    concurrencySafe: options.concurrencySafe,
    destructive: !options.readOnly,
    isEnabled: () => true,
    isReadOnly: () => options.readOnly,
    isConcurrencySafe: () => options.concurrencySafe,
    isDestructive: () => !options.readOnly,
    summarizeArgs: (raw) => raw,
    executeRaw: (rawArgs) =>
      Effect.promise(async () => {
        const result = await options.onRun(rawArgs)
        return {
          content: result,
          preview: options.name,
          ok: true,
          mutated: !options.readOnly
        }
      })
  }
}

describe("Issue #14756 — AbortSignal, Contiguous Tool Batching & Disk Spill", () => {
  describe("1. AbortSignal plumbing & POSIX process-group termination", () => {
    it("aborts a real bash subprocess (`sleep 30`) via AbortSignal in <500ms and kills its child process group", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-abort-bash-"))
      try {
        const pidFile = path.join(tmpDir, "child.pid")
        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const bash = tools.get("bash")!
        const controller = new AbortController()

        const runPromise = Effect.runPromise(
          bash.executeRaw(
            JSON.stringify({
              command: `sleep 30 & echo $! > "${pidFile}"; wait`,
              timeoutMs: 30_000
            }),
            {
              cwd: tmpDir,
              sessionId: "abort-s1",
              agentId: "a1",
              signal: controller.signal
            }
          )
        )

        // Wait until the background `sleep 30` child has written its PID (up to 1s)
        let childPid = 0
        const waitDeadline = Date.now() + 1_000
        while (Date.now() < waitDeadline) {
          if (fs.existsSync(pidFile)) {
            const parsed = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10)
            if (Number.isFinite(parsed) && parsed > 0) {
              childPid = parsed
              break
            }
          }
          await sleepMs(15)
        }
        expect(childPid).toBeGreaterThan(0)
        expect(isPidAlive(childPid)).toBe(true)

        const abortStartedAt = Date.now()
        controller.abort()
        const res = await runPromise
        const elapsedMs = Date.now() - abortStartedAt

        expect(res.ok).toBe(false)
        expect(res.preview).toBe("aborted")
        expect(elapsedMs).toBeLessThan(500)

        // Give kernel a brief moment to reap killed child PID
        await sleepMs(30)
        expect(isPidAlive(childPid)).toBe(false)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("escalates to SIGKILL within <500ms when a subprocess traps SIGTERM", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-abort-sigkill-"))
      try {
        const readyFile = path.join(tmpDir, "ready")
        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const bash = tools.get("bash")!
        const controller = new AbortController()

        const runPromise = Effect.runPromise(
          bash.executeRaw(
            JSON.stringify({
              command: `trap '' TERM; touch "${readyFile}"; sleep 30 & wait`,
              timeoutMs: 30_000
            }),
            {
              cwd: tmpDir,
              sessionId: "abort-s2",
              agentId: "a1",
              signal: controller.signal
            }
          )
        )

        const waitDeadline = Date.now() + 1_000
        while (Date.now() < waitDeadline && !fs.existsSync(readyFile)) {
          await sleepMs(15)
        }
        expect(fs.existsSync(readyFile)).toBe(true)

        const abortStartedAt = Date.now()
        controller.abort()
        const res = await runPromise
        const elapsedMs = Date.now() - abortStartedAt

        expect(res.ok).toBe(false)
        expect(res.preview).toBe("aborted")
        expect(elapsedMs).toBeLessThan(500)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("returns aborted immediately when AbortSignal is already aborted for bash and grep", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-preaborted-"))
      try {
        fs.writeFileSync(path.join(tmpDir, "a.txt"), "hello\n", "utf8")
        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const controller = new AbortController()
        controller.abort()
        const ctx = { cwd: tmpDir, sessionId: "s3", agentId: "a1", signal: controller.signal }

        const bashRes = await Effect.runPromise(
          tools.get("bash")!.executeRaw(JSON.stringify({ command: "echo hi" }), ctx)
        )
        expect(bashRes.ok).toBe(false)
        expect(bashRes.preview).toBe("aborted")

        const grepRes = await Effect.runPromise(
          tools.get("grep")!.executeRaw(JSON.stringify({ pattern: "hello" }), ctx)
        )
        expect(grepRes.ok).toBe(false)
        expect(grepRes.preview).toBe("aborted")
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("plumbs options.signal from ChatSession.streamTurn into bash execution and aborts cleanly", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-session-abort-"))
      try {
        const pidFile = path.join(tmpDir, "sleep.pid")
        const endpoint: ChatEndpoint = {
          provider: "openai",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "test-model"
        }
        const controller = new AbortController()
        let step = 0
        const mockFetch: typeof fetch = async () => {
          step += 1
          if (step === 1) {
            return createMockSseResponse([
              `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_sleep","type":"function","function":{"name":"bash","arguments":${JSON.stringify(JSON.stringify({ command: `sleep 30 & echo $! > "${pidFile}"; wait` }))}}}]}}]}`,
              'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
              "data: [DONE]"
            ])
          }
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"content":"Stopped."}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
            "data: [DONE]"
          ])
        }

        const session = new ChatSession(
          endpoint,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          tmpDir,
          undefined,
          { decisionSettings: { enabled: false } }
        )

        const events: Array<ChatTurnEvent> = []
        let abortStartedAt = 0

        const streamPromise = Effect.runPromise(
          session
            .streamTurn("Run sleep", {
              signal: controller.signal,
              fetchImpl: mockFetch,
              onApprovalRequest: async () => "allow"
            })
            .pipe(
              Stream.runForEach((ev) =>
                Effect.sync(() => {
                  events.push(ev)
                })
              ),
              Effect.catch(() => Effect.void)
            )
        )

        // Wait for the child sleep process to spawn inside ChatSession's tool execution
        let childPid = 0
        const deadline = Date.now() + 2_000
        while (Date.now() < deadline) {
          if (fs.existsSync(pidFile)) {
            const parsed = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10)
            if (Number.isFinite(parsed) && parsed > 0) {
              childPid = parsed
              break
            }
          }
          await sleepMs(15)
        }
        expect(childPid).toBeGreaterThan(0)
        expect(isPidAlive(childPid)).toBe(true)

        abortStartedAt = Date.now()
        controller.abort()
        await streamPromise
        const elapsedMs = Date.now() - abortStartedAt

        expect(elapsedMs).toBeLessThan(500)
        const abortedResult = events.find(
          (e) => e._tag === "ToolCallResult" && e.id === "call_sleep"
        )
        expect(abortedResult?._tag === "ToolCallResult" && abortedResult.ok).toBe(false)
        expect(abortedResult?._tag === "ToolCallResult" && abortedResult.preview).toBe("aborted")

        await sleepMs(30)
        expect(isPidAlive(childPid)).toBe(false)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe("2. Contiguous concurrency-safe batch partitioning", () => {
    it("partitions [read, read, grep, edit, read, read] into [parallel(3), serial(1), parallel(2)] and enforces MAX_TOOL_CONCURRENCY", () => {
      const safeSet = new Set(["read", "grep", "glob", "list"])
      const calls = [
        { id: "1", name: "read" },
        { id: "2", name: "read" },
        { id: "3", name: "grep" },
        { id: "4", name: "edit" },
        { id: "5", name: "read" },
        { id: "6", name: "read" }
      ]
      const batches = partitionToolCalls(calls, (c) => safeSet.has(c.name))
      expect(batches.map((b) => ({ mode: b.mode, count: b.calls.length, concurrency: b.concurrency }))).toEqual([
        { mode: "parallel", count: 3, concurrency: 3 },
        { mode: "serial", count: 1, concurrency: 1 },
        { mode: "parallel", count: 2, concurrency: 2 }
      ])
      expect(batches.flatMap((b) => b.calls.map((c) => c.id))).toEqual(["1", "2", "3", "4", "5", "6"])

      // Consecutive mutating calls stay isolated in single-item serial batches
      const mutatingBatches = partitionToolCalls(
        [
          { id: "m1", name: "edit" },
          { id: "m2", name: "bash" }
        ],
        (c) => safeSet.has(c.name)
      )
      expect(mutatingBatches.map((b) => ({ mode: b.mode, count: b.calls.length }))).toEqual([
        { mode: "serial", count: 1 },
        { mode: "serial", count: 1 }
      ])

      // Concurrency cap at MAX_TOOL_CONCURRENCY = 10
      expect(MAX_TOOL_CONCURRENCY).toBe(10)
      const fifteenReads = Array.from({ length: 15 }, (_, idx) => ({ id: `r${idx}`, name: "read" }))
      const cappedBatches = partitionToolCalls(fifteenReads, () => true)
      expect(cappedBatches).toHaveLength(1)
      expect(cappedBatches[0]?.mode).toBe("parallel")
      expect(cappedBatches[0]?.calls).toHaveLength(15)
      expect(cappedBatches[0]?.concurrency).toBe(10)
    })

    it("executes [read, read, grep, edit, read, read] as [parallel(3), serial(1), parallel(2)] preserving history order", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-batch-exec-"))
      try {
        let activeNow = 0
        let batch0MaxActive = 0
        let editActiveDuringRun = 0
        let batch2MaxActive = 0
        let batch2SawEditFinished = true
        const timeline: Array<string> = []
        let editFinished = false

        const makeTrackerTool = (
          name: string,
          readOnly: boolean,
          concurrencySafe: boolean
        ): WorkspaceTool =>
          makeTimedFakeTool({
            name,
            readOnly,
            concurrencySafe,
            delayMs: 40,
            onRun: async (rawArgs) => {
              const parsed = JSON.parse(rawArgs || "{}") as { readonly tag?: string }
              const tag = parsed.tag ?? name
              activeNow += 1
              timeline.push(`start:${tag}`)
              if (tag.startsWith("b0_")) {
                batch0MaxActive = Math.max(batch0MaxActive, activeNow)
              } else if (tag === "edit_mid") {
                editActiveDuringRun = Math.max(editActiveDuringRun, activeNow)
              } else if (tag.startsWith("b2_")) {
                if (!editFinished) batch2SawEditFinished = false
                batch2MaxActive = Math.max(batch2MaxActive, activeNow)
              }
              await sleepMs(45)
              timeline.push(`end:${tag}`)
              if (tag === "edit_mid") {
                editFinished = true
              }
              activeNow -= 1
              return `ok:${tag}`
            }
          })

        const customTools: ReadonlyArray<WorkspaceTool> = [
          makeTrackerTool("read", true, true),
          makeTrackerTool("grep", true, true),
          makeTrackerTool("edit", false, false)
        ]

        const endpoint: ChatEndpoint = {
          provider: "openai",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "test-model"
        }

        let step = 0
        const capturedRequests: Array<Record<string, unknown>> = []
        const mockFetch: typeof fetch = async (_input, init) => {
          step += 1
          capturedRequests.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
          if (step === 1) {
            const toolCalls = [
              { id: "c1", name: "read", arguments: JSON.stringify({ tag: "b0_read1" }) },
              { id: "c2", name: "read", arguments: JSON.stringify({ tag: "b0_read2" }) },
              { id: "c3", name: "grep", arguments: JSON.stringify({ tag: "b0_grep3" }) },
              { id: "c4", name: "edit", arguments: JSON.stringify({ tag: "edit_mid" }) },
              { id: "c5", name: "read", arguments: JSON.stringify({ tag: "b2_read4" }) },
              { id: "c6", name: "read", arguments: JSON.stringify({ tag: "b2_read5" }) }
            ]
            const deltaPayload = toolCalls.map((tc, index) => ({
              index,
              id: tc.id,
              type: "function",
              function: { name: tc.name, arguments: tc.arguments }
            }))
            return createMockSseResponse([
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: deltaPayload } }] })}`,
              'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
              "data: [DONE]"
            ])
          }
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"content":"All batches done."}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
            "data: [DONE]"
          ])
        }

        const session = new ChatSession(
          endpoint,
          undefined,
          [],
          "local",
          undefined,
          customTools,
          tmpDir,
          undefined,
          { decisionSettings: { enabled: false } }
        )

        await Effect.runPromise(
          Stream.runDrain(
            session.streamTurn("Run mixed batch", {
              fetchImpl: mockFetch,
              onApprovalRequest: async () => "allow"
            })
          )
        )

        expect(editFinished).toBe(true)
        expect(batch2SawEditFinished).toBe(true)
        expect(batch0MaxActive).toBe(3)
        expect(editActiveDuringRun).toBe(1)
        expect(batch2MaxActive).toBe(2)

        // All batch 0 calls finish before edit_mid starts
        const editStartIdx = timeline.indexOf("start:edit_mid")
        expect(timeline.indexOf("end:b0_read1")).toBeLessThan(editStartIdx)
        expect(timeline.indexOf("end:b0_read2")).toBeLessThan(editStartIdx)
        expect(timeline.indexOf("end:b0_grep3")).toBeLessThan(editStartIdx)

        // edit_mid finishes before any batch 2 call starts
        const editEndIdx = timeline.indexOf("end:edit_mid")
        expect(editEndIdx).toBeLessThan(timeline.indexOf("start:b2_read4"))
        expect(editEndIdx).toBeLessThan(timeline.indexOf("start:b2_read5"))

        // Tool history preserves exact original tool-call order
        const toolMsgs = session.getHistory().filter((m) => m.role === "tool")
        expect(toolMsgs.map((m) => m.toolCallId)).toEqual(["c1", "c2", "c3", "c4", "c5", "c6"])
        expect(toolMsgs.map((m) => m.content)).toEqual([
          "ok:b0_read1",
          "ok:b0_read2",
          "ok:b0_grep3",
          "ok:edit_mid",
          "ok:b2_read4",
          "ok:b2_read5"
        ])
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("does NOT serialize pure read-only batches solely because permissionMode === 'ask'", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-ask-parallel-"))
      try {
        let activeNow = 0
        let peakActive = 0
        const makeReadTool = (name: string): WorkspaceTool =>
          makeTimedFakeTool({
            name,
            readOnly: true,
            concurrencySafe: true,
            delayMs: 45,
            onRun: async (rawArgs) => {
              activeNow += 1
              peakActive = Math.max(peakActive, activeNow)
              await sleepMs(45)
              activeNow -= 1
              return `read:${rawArgs}`
            }
          })

        const endpoint: ChatEndpoint = {
          provider: "openai",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "test-model"
        }

        let step = 0
        const mockFetch: typeof fetch = async () => {
          step += 1
          if (step === 1) {
            return createMockSseResponse([
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        { index: 0, id: "r1", type: "function", function: { name: "read", arguments: '{"id":1}' } },
                        { index: 1, id: "r2", type: "function", function: { name: "read", arguments: '{"id":2}' } },
                        { index: 2, id: "r3", type: "function", function: { name: "grep", arguments: '{"id":3}' } }
                      ]
                    }
                  }
                ]
              })}`,
              'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
              "data: [DONE]"
            ])
          }
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"content":"Done."}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
            "data: [DONE]"
          ])
        }

        const session = new ChatSession(
          endpoint,
          undefined,
          [],
          "local",
          undefined,
          [makeReadTool("read"), makeReadTool("grep")],
          tmpDir,
          undefined,
          { decisionSettings: { enabled: false } }
        )
        session.setPermissionMode("ask")

        await Effect.runPromise(
          Stream.runDrain(session.streamTurn("Read 3 files in ask mode", { fetchImpl: mockFetch }))
        )

        expect(peakActive).toBe(3)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe("3. Spill-to-disk `<persisted-output>` & ContentReplacementState", () => {
    it("spills oversized non-read outputs atomically with 0o600 permissions, skips read, and keeps ContentReplacementState stable and cloneable", () => {
      const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-spill-unit-"))
      try {
        const state = new ContentReplacementState()
        const lines = Array.from(
          { length: 300 },
          (_, i) => `line-${String(i + 1).padStart(4, "0")}: payload-0123456789-abcdef`
        )
        const bigText = lines.join("\n")
        expect(bigText.length).toBeGreaterThan(6_000)

        // `read` tool is never spilled
        const readRes = spillToolOutputIfNeeded({
          toolCallId: "call_read_1",
          toolName: "read",
          content: bigText,
          sessionId: "sess-1",
          state,
          baseTmpDir: tmpBase
        })
        expect(readRes.spilled).toBe(false)
        expect(readRes.content).toBe(bigText)
        expect(state.size()).toBe(0)

        // Oversized `bash` output spills to 0o600 file with <persisted-output> envelope
        const bashRes = spillToolOutputIfNeeded({
          toolCallId: "call_bash_1",
          toolName: "bash",
          content: bigText,
          sessionId: "sess-1",
          state,
          baseTmpDir: tmpBase
        })
        expect(bashRes.spilled).toBe(true)
        expect(bashRes.record).toBeDefined()
        const record = bashRes.record!
        expect(record.bytes).toBe(Buffer.byteLength(bigText, "utf8"))
        expect(record.path).toContain("psionic-code-spill-sess-1")
        expect(fs.existsSync(record.path)).toBe(true)
        expect(fs.readFileSync(record.path, "utf8")).toBe(bigText)

        if (process.platform !== "win32") {
          const mode = fs.statSync(record.path).mode & 0o777
          expect(mode).toBe(0o600)
        }

        expect(bashRes.content).toContain(`<persisted-output path="${record.path}" bytes="${record.bytes}">`)
        expect(bashRes.content).toContain("</persisted-output>")
        expect(bashRes.content).toContain("line-0001:")
        expect(bashRes.content).toContain("line-0300:")
        expect(bashRes.content.length).toBeLessThan(bigText.length)

        // Stability: repeating the same toolCallId returns the exact byte-identical envelope without rewriting
        const replayRes = spillToolOutputIfNeeded({
          toolCallId: "call_bash_1",
          toolName: "bash",
          content: "mutated-different-content-should-not-replace",
          sessionId: "sess-1",
          state,
          baseTmpDir: tmpBase
        })
        expect(replayRes.spilled).toBe(true)
        expect(replayRes.content).toBe(bashRes.content)
        expect(replayRes.record?.path).toBe(record.path)

        // Clone independence for subagents
        const cloned = state.clone()
        expect(cloned.get("call_bash_1")?.envelope).toBe(record.envelope)
        const grepRes = spillToolOutputIfNeeded({
          toolCallId: "call_grep_2",
          toolName: "grep",
          content: "x".repeat(5_000),
          sessionId: "sess-1",
          state: cloned,
          baseTmpDir: tmpBase
        })
        expect(grepRes.spilled).toBe(true)
        expect(cloned.has("call_grep_2")).toBe(true)
        expect(state.has("call_grep_2")).toBe(false)

        // Aggregate per-round cap forces spill even when below per-tool cap
        const roundCapRes = spillToolOutputIfNeeded({
          toolCallId: "call_mcp_3",
          toolName: "mcp__docs__search",
          content: "y".repeat(2_000),
          sessionId: "sess-1",
          state,
          roundRemainingChars: 500,
          baseTmpDir: tmpBase
        })
        expect(roundCapRes.spilled).toBe(true)
        expect(roundCapRes.record?.bytes).toBe(2_000)
      } finally {
        fs.rmSync(tmpBase, { recursive: true, force: true })
      }
    })

    it("spills oversized real bash output inside ChatSession into a 0o600 <persisted-output> file while preserving full output on disk", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-session-spill-"))
      const spillTmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-session-spill-tmp-"))
      try {
        const endpoint: ChatEndpoint = {
          provider: "openai",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "test-model"
        }

        const cmd = `node -e 'for (let i = 1; i <= 400; i++) console.log("row-" + String(i).padStart(4, "0") + ": " + "a".repeat(32))'`
        let step = 0
        let secondRequestBody = ""
        const mockFetch: typeof fetch = async (_input, init) => {
          step += 1
          if (step === 1) {
            return createMockSseResponse([
              `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_big_bash","type":"function","function":{"name":"bash","arguments":${JSON.stringify(JSON.stringify({ command: cmd }))}}}]}}]}`,
              'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
              "data: [DONE]"
            ])
          }
          secondRequestBody = String(init?.body ?? "")
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"content":"Spilled output inspected."}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
            "data: [DONE]"
          ])
        }

        const session = new ChatSession(
          endpoint,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          tmpDir,
          undefined,
          { decisionSettings: { enabled: false }, spillBaseTmpDir: spillTmpBase }
        )

        await Effect.runPromise(
          Stream.runDrain(
            session.streamTurn("Generate big output", {
              fetchImpl: mockFetch,
              onApprovalRequest: async () => "allow"
            })
          )
        )

        const toolMsg = session.getHistory().find((m) => m.role === "tool" && m.toolCallId === "call_big_bash")
        expect(toolMsg).toBeDefined()
        expect(toolMsg!.content).toContain("<persisted-output path=")
        expect(toolMsg!.content).toContain("</persisted-output>")
        expect(toolMsg!.content).toContain("row-0001:")
        expect(toolMsg!.content).toContain("row-0400:")
        expect(secondRequestBody).toContain("<persisted-output path=")

        const rec = session.getContentReplacementState().get("call_big_bash")
        expect(rec).toBeDefined()
        expect(fs.existsSync(rec!.path)).toBe(true)
        if (process.platform !== "win32") {
          expect(fs.statSync(rec!.path).mode & 0o777).toBe(0o600)
        }
        const persisted = fs.readFileSync(rec!.path, "utf8")
        expect(persisted).toContain("exit 0")
        expect(persisted).toContain("row-0001:")
        expect(persisted).toContain("row-0200:")
        expect(persisted).toContain("row-0400:")
        expect(Buffer.byteLength(persisted, "utf8")).toBe(rec!.bytes)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
        fs.rmSync(spillTmpBase, { recursive: true, force: true })
      }
    })
  })
})
