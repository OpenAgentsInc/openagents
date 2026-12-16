import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  ChatSession,
  extractRichToolCallResultMetadata,
  parseBashToolResultMetadata
} from "../src/chat/session.ts"
import { ChatTurnEvent, type ChatEndpoint, type ChatMessage } from "../src/chat/provider.ts"
import { makeTaskId } from "../src/contracts/ids.ts"
import { createSessionTranscript, parseSessionFile } from "../src/chat/transcript.ts"
import { createDefaultWorkspaceTools, type WorkspaceTool } from "../src/tools/workspaceTools.ts"

const localPq4aEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const localInklingEndpoint: ChatEndpoint = {
  provider: "psionic-inkling",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:18794/v1",
  model: "local/psionic-inkling-2-mini"
}

function makeSseResponse(chunks: ReadonlyArray<Record<string, unknown>>): Response {
  const payload = [
    ...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`),
    "data: [DONE]\n\n"
  ].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("Wave 2B — Post-Compaction Restoration, Failover, Aborted-Turn Commit, Microcompact & Attachments", () => {
  it("restores recently read files, active todos, and active plan on manual compaction and records boundary marker", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-compact-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-compact-home-"))
    try {
      const sampleFile = path.join(tmpDir, "important.ts")
      fs.writeFileSync(sampleFile, "export const MAGIC_TOKEN = 'restored-after-compact'\n", "utf8")

      const transcript = createSessionTranscript({
        cwd: tmpDir,
        endpoint: localPq4aEndpoint,
        homeDir: tmpHome
      })
      const session = new ChatSession(
        localPq4aEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        transcript,
        {
          homeDir: tmpHome,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      const stat = fs.statSync(sampleFile)
      session.getFileStateCache().recordRead({
        path: sampleFile,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        offset: undefined,
        limit: undefined,
        isPartialView: false,
        contentHash: "hash1",
        byteLength: stat.size,
        lineCount: 1
      })
      session.getTodoStore().replaceAll([
        { id: makeTaskId("todo-1"), content: "Verify post-compaction restoration", status: "in_progress", priority: "high" }
      ])
      session.getPlanStore().enterPlanMode({
        title: "Compaction Plan",
        initialContent: "# Compaction Plan\n\n1. Keep working state intact\n"
      })

      session.applyCompaction({
        compactedMessages: [
          { role: "user", content: "<compacted_context>\nSummary of prior work.\n</compacted_context>" },
          { role: "assistant", content: "Continuing." }
        ],
        summary: "Summary of prior work.",
        beforeMessages: 12,
        afterMessages: 2,
        beforeTokens: 4200,
        afterTokens: 320,
        usedModel: false
      })
      transcript?.flushSync()

      const historyText = session.getHistory().map((m) => m.content).join("\n")
      expect(historyText).toContain("<post_compaction_restoration mode=\"manual\">")
      expect(historyText).toContain("restored-after-compact")
      expect(historyText).toContain("Verify post-compaction restoration")
      expect(historyText).toContain("Keep working state intact")

      const loaded = parseSessionFile(transcript!.filePath)
      expect(loaded?.compactionBoundaries?.length).toBeGreaterThanOrEqual(1)
      expect(loaded?.compactionBoundaries?.[0]?.trigger).toBe("manual")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("restores working state and records reactive boundary marker on automatic HTTP 413 overflow compaction", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-reactive-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-reactive-home-"))
    try {
      const sampleFile = path.join(tmpDir, "state.ts")
      fs.writeFileSync(sampleFile, "export const SURVIVED_REACTIVE = 42\n", "utf8")

      const transcript = createSessionTranscript({
        cwd: tmpDir,
        endpoint: localPq4aEndpoint,
        homeDir: tmpHome
      })
      const initialHistory: Array<ChatMessage> = []
      for (let i = 0; i < 6; i += 1) {
        initialHistory.push(
          { role: "user", content: `Old turn ${i}: ${"x".repeat(900)}` },
          { role: "assistant", content: `Old reply ${i}: ${"y".repeat(900)}` }
        )
      }
      const session = new ChatSession(
        localPq4aEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        transcript,
        {
          homeDir: tmpHome,
          initialHistory,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          microCompactEnabled: false
        }
      )
      const stat = fs.statSync(sampleFile)
      session.getFileStateCache().recordRead({
        path: sampleFile,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        offset: undefined,
        limit: undefined,
        isPartialView: false,
        contentHash: "hash-reactive",
        byteLength: stat.size,
        lineCount: 1
      })
      session.getTodoStore().replaceAll([
        { id: makeTaskId("t-react"), content: "Finish overflow recovery", status: "in_progress", priority: "high" }
      ])

      let attempts = 0
      let secondRequestMessages = ""
      const fetchImpl: typeof fetch = async (_url, init) => {
        attempts += 1
        if (attempts === 1) {
          return new Response(
            JSON.stringify({ error: { message: "prompt exceeds max_seq=4096" } }),
            { status: 413, headers: { "content-type": "application/json" } }
          )
        }
        secondRequestMessages = String(init?.body ?? "")
        return makeSseResponse([
          { choices: [{ delta: { content: "Recovered cleanly after reactive compaction." }, finish_reason: "stop" }] }
        ])
      }

      const events = [
        ...(await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Continue working", { fetchImpl }))
        ))
      ]
      transcript?.flushSync()

      expect(attempts).toBe(2)
      expect(events.some((e) => ChatTurnEvent.guards.SystemOneNotice(e) && e.component === "reactive_compact")).toBe(true)
      expect(secondRequestMessages).toContain("Finish overflow recovery")
      expect(secondRequestMessages).toContain("SURVIVED_REACTIVE")

      const loaded = parseSessionFile(transcript!.filePath)
      expect(loaded?.compactionBoundaries?.some((b) => b.trigger === "reactive")).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("fails over to secondary local Psionic endpoint on HTTP 529 and keeps background /btw at 0 retries", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-failover-"))
    try {
      const session = new ChatSession(
        localPq4aEndpoint,
        undefined,
        [
          {
            id: localPq4aEndpoint.model,
            label: "PQ4A",
            provider: localPq4aEndpoint.provider,
            protocol: "openai",
            baseUrl: localPq4aEndpoint.baseUrl,
            status: "live"
          },
          {
            id: localInklingEndpoint.model,
            label: "Inkling",
            provider: localInklingEndpoint.provider,
            protocol: "openai",
            baseUrl: localInklingEndpoint.baseUrl,
            status: "live"
          }
        ],
        "local",
        undefined,
        [],
        tmpDir,
        undefined,
        {
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          retryOptions: { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 2 }
        }
      )

      const requestedUrls: Array<string> = []
      const fetchImpl: typeof fetch = async (url) => {
        const urlStr = String(url)
        requestedUrls.push(urlStr)
        if (urlStr.includes(":8093")) {
          return new Response(JSON.stringify({ error: { message: "overloaded" } }), {
            status: 529,
            headers: { "content-type": "application/json" }
          })
        }
        return makeSseResponse([
          { choices: [{ delta: { content: "Served by fallback local Inkling." }, finish_reason: "stop" }] }
        ])
      }

      const events = [
        ...(await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Ping local failover", { fetchImpl }))
        ))
      ]
      const doneEv = events.find((e) => ChatTurnEvent.guards.Done(e))
      expect(doneEv && ChatTurnEvent.guards.Done(doneEv) && doneEv.text).toContain(
        "Served by fallback local Inkling."
      )
      expect(requestedUrls.some((u) => u.includes(":8093"))).toBe(true)
      expect(requestedUrls.some((u) => u.includes(":18794"))).toBe(true)

      // Background side-inference (/btw) MUST use 0 retries and never mutate history
      expect(session.getBackgroundRetryOptions().maxRetries).toBe(0)
      const historyBeforeBtw = session.getHistory().length
      let btwAttempts = 0
      const btwFetchFail: typeof fetch = async () => {
        btwAttempts += 1
        return new Response("overloaded", { status: 529 })
      }
      await expect(
        Effect.runPromise(
          Stream.runCollect(session.runEphemeralSideQuery("Quick check?", { fetchImpl: btwFetchFail }))
        )
      ).rejects.toThrow()
      expect(btwAttempts).toBe(1)
      expect(session.getHistory().length).toBe(historyBeforeBtw)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("synthesizes interrupted tool_result blocks for dangling tool_use on aborted turns and supports direct commit", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-abort-"))
    try {
      let resolveStarted!: () => void
      const startedPromise = new Promise<void>((r) => {
        resolveStarted = r
      })
      const slowTool: WorkspaceTool = {
        name: "slow_probe",
        description: "Slow probe",
        origin: "builtin",
        parameters: { type: "object", properties: {}, required: [] },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "slow",
        executeRaw: (_raw, ctx) =>
          Effect.promise(async () => {
            resolveStarted()
            await new Promise<void>((resolve) => {
              if (ctx.signal?.aborted) return resolve()
              ctx.signal?.addEventListener("abort", () => resolve(), { once: true })
            })
            return { ok: false, preview: "aborted", content: "aborted" }
          })
      }

      const session = new ChatSession(
        localPq4aEndpoint,
        undefined,
        [],
        "local",
        undefined,
        [slowTool],
        tmpDir,
        undefined,
        {
          permissionMode: "bypassPermissions",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          commitAbortedTurns: true
        }
      )

      const ac = new AbortController()
      const fetchImpl: typeof fetch = async (_url, init) => {
        if (init?.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError")
        }
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const firstChunk = {
              choices: [
                {
                  delta: {
                    content: "Partial text before abort.",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_dangling_1",
                        type: "function",
                        function: { name: "slow_probe", arguments: "{}" }
                      }
                    ]
                  }
                }
              ]
            }
            const secondToolTrigger = {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 1,
                        id: "call_dangling_2",
                        type: "function",
                        function: { name: "slow_probe", arguments: "{}" }
                      }
                    ]
                  }
                }
              ]
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(firstChunk)}\n\n`))
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(secondToolTrigger)}\n\n`))
            init?.signal?.addEventListener(
              "abort",
              () => {
                try {
                  controller.error(new DOMException("Aborted", "AbortError"))
                } catch {
                  // Stream already closed
                }
              },
              { once: true }
            )
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }

      const turnPromise = Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Run slow probe", { fetchImpl, signal: ac.signal })
        )
      )
      await startedPromise
      ac.abort()
      await expect(turnPromise).rejects.toThrow()

      const commit = session.getLastAbortedTurnCommit()
      expect(commit).toBeDefined()
      expect(commit?.synthesizedToolCallIds).toContain("call_dangling_1")
      expect(
        session.getHistory().some(
          (m) =>
            m.role === "tool" &&
            m.toolCallId === "call_dangling_1" &&
            m.content.includes("interrupted by user")
        )
      ).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("applies MicroCompactState and TurnAttachmentTracker (external file modification + plan + todo idle nag)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-mc-att-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-mc-att-home-"))
    try {
      const trackedFile = path.join(tmpDir, "watched.ts")
      fs.writeFileSync(trackedFile, "export const v = 1\n", "utf8")
      const stat1 = fs.statSync(trackedFile)

      const bigToolOutput = "line of verbose historical output\n".repeat(120)
      const oldHistory: Array<ChatMessage> = []
      for (let i = 0; i < 8; i += 1) {
        oldHistory.push(
          { role: "user", content: `Turn ${i}` },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: `call_old_${i}`, name: "read", arguments: JSON.stringify({ filePath: `f${i}.ts` }) }]
          },
          { role: "tool", toolCallId: `call_old_${i}`, toolName: "read", content: bigToolOutput }
        )
      }

      const session = new ChatSession(
        localPq4aEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        {
          homeDir: tmpHome,
          initialHistory: oldHistory,
          contextWindowTokens: 12_000,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      // Seed file cache then externally modify file on disk
      session.getFileStateCache().recordRead({
        path: trackedFile,
        mtimeMs: stat1.mtimeMs - 5_000,
        size: stat1.size,
        offset: undefined,
        limit: undefined,
        isPartialView: false,
        contentHash: "old-hash",
        byteLength: stat1.size,
        lineCount: 1
      })
      fs.writeFileSync(trackedFile, "export const v = 2\nexport const extra = true\n", "utf8")
      session.getPlanStore().enterPlanMode({ title: "Plan Reminder Test" })

      let seenBody = ""
      const fetchImpl: typeof fetch = async (_url, init) => {
        seenBody = String(init?.body ?? "")
        return makeSseResponse([
          { choices: [{ delta: { content: "Acknowledged." }, finish_reason: "stop" }] }
        ])
      }

      await Effect.runPromise(
        Stream.runCollect(session.streamTurn("Check changes", { fetchImpl }))
      )

      // Microcompact aged out old verbose tool outputs under pressure
      const mcRes = session.getLastMicroCompactResult()
      expect(mcRes?.changed).toBe(true)
      expect(mcRes?.newlyCompactedIds.length).toBeGreaterThan(0)
      expect(seenBody).toContain("<microcompacted_output")

      // Turn attachments injected external file modification and plan-mode reminder
      const attRes = session.getLastTurnAttachments()
      expect(attRes?.attachments.some((a) => a.kind === "external_file_modified")).toBe(true)
      expect(attRes?.attachments.some((a) => a.kind === "plan_mode")).toBe(true)
      expect(seenBody).toContain("external_file_modified")
      expect(seenBody).toContain("plan_mode")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("emits streaming Bash ToolCallProgress chunks, rich ToolCallResult metadata, and persists edit diffs to transcript", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-bash-diff-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-bash-diff-home-"))
    try {
      const targetFile = path.join(tmpDir, "hello.ts")
      fs.writeFileSync(targetFile, "export const greeting = 'old'\n", "utf8")

      const transcript = createSessionTranscript({
        cwd: tmpDir,
        endpoint: localPq4aEndpoint,
        homeDir: tmpHome
      })
      const session = new ChatSession(
        localPq4aEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        transcript,
        {
          homeDir: tmpHome,
          permissionMode: "bypassPermissions",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      // Default hostShellSandboxEnabled MUST remain false (unsandboxed full-access bash)
      expect(session.isHostShellSandboxEnabled()).toBe(false)
      expect(session.getTools().some((t) => t.name === "webfetch")).toBe(true)
      expect(session.getTools().some((t) => t.name === "websearch")).toBe(true)

      let step = 0
      const fetchImpl: typeof fetch = async (url) => {
        if (String(url).includes("/workspace-context")) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        step += 1
        if (step === 1) {
          return makeSseResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_bash_stream",
                        type: "function",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({ command: "echo line_one && echo line_two" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }
          ])
        }
        if (step === 2) {
          return makeSseResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_read_hello",
                        type: "function",
                        function: { name: "read", arguments: JSON.stringify({ filePath: "hello.ts" }) }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }
          ])
        }
        if (step === 3) {
          return makeSseResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_edit_hello",
                        type: "function",
                        function: {
                          name: "edit",
                          arguments: JSON.stringify({
                            filePath: "hello.ts",
                            oldString: "export const greeting = 'old'",
                            newString: "export const greeting = 'new'"
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }
          ])
        }
        return makeSseResponse([
          { choices: [{ delta: { content: "All done." }, finish_reason: "stop" }] }
        ])
      }

      const events = [
        ...(await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Run bash and edit hello.ts", { fetchImpl }))
        ))
      ]
      transcript?.flushSync()

      const bashProgress = events.filter(
        (e) => ChatTurnEvent.guards.ToolCallProgress(e) && e.name === "bash"
      )
      expect(bashProgress.length).toBeGreaterThanOrEqual(1)

      const bashResultEv = events.find(
        (e) => ChatTurnEvent.guards.ToolCallResult(e) && e.id === "call_bash_stream"
      )
      expect(bashResultEv).toBeDefined()
      const bashRich = extractRichToolCallResultMetadata(bashResultEv!)
      expect(bashRich?.exitCode).toBe(0)
      expect(bashRich?.fullOutput).toContain("line_one")

      const editResultEv = events.find(
        (e) => ChatTurnEvent.guards.ToolCallResult(e) && e.id === "call_edit_hello"
      )
      expect(editResultEv).toBeDefined()
      const editRich = extractRichToolCallResultMetadata(editResultEv!)
      expect(editRich?.diff?.addedLines).toBeGreaterThanOrEqual(1)
      expect(editRich?.diff?.removedLines).toBeGreaterThanOrEqual(1)

      const loaded = parseSessionFile(transcript!.filePath)
      const editRestored = loaded?.restoredTurns
        .flatMap((t) => t.tools)
        .find((t) => t.id === "call_edit_hello")
      expect(editRestored?.diff?.addedLines).toBeGreaterThanOrEqual(1)

      // Helper parses non-zero stderr cleanly
      const errMeta = parseBashToolResultMetadata("exit 2\nfatal: bad flag", "exit 2", false)
      expect(errMeta.exitCode).toBe(2)
      expect(errMeta.stderr).toContain("fatal: bad flag")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("injects structured ToolApprovalDecision feedback into tool_result on BOTH Yes and No, plus switchToMode and permissionUpdates", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-approval-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-approval-home-"))
    try {
      const session = new ChatSession(
        localPq4aEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        {
          homeDir: tmpHome,
          permissionMode: "ask",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      let step = 0
      const seenToolMessages: Array<string> = []
      const fetchImpl: typeof fetch = async (_url, init) => {
        step += 1
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        for (const m of body.messages ?? []) {
          if (m.role === "tool" && !seenToolMessages.includes(m.content)) {
            seenToolMessages.push(m.content)
          }
        }
        if (step === 1) {
          return makeSseResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_deny_fb",
                        type: "function",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ filePath: "a.txt", content: "v1" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }
          ])
        }
        if (step === 2) {
          return makeSseResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_allow_fb",
                        type: "function",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ filePath: "b.txt", content: "v2" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }
          ])
        }
        return makeSseResponse([
          { choices: [{ delta: { content: "Followed both user feedback messages." }, finish_reason: "stop" }] }
        ])
      }

      let approvalCount = 0
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Write files", {
            fetchImpl,
            onApprovalRequest: async () => {
              approvalCount += 1
              if (approvalCount === 1) {
                return {
                  kind: "deny",
                  feedback: "Use b.txt instead of a.txt"
                }
              }
              return {
                kind: "allow",
                feedback: "Keep b.txt minimal and concise",
                switchToMode: "acceptEdits",
                permissionUpdates: [
                  {
                    action: "addRule",
                    scope: "session",
                    rule: { toolName: "bash", behavior: "allow", source: "session", pattern: "echo *" }
                  }
                ]
              }
            }
          })
        )
      )

      expect(approvalCount).toBe(2)
      expect(seenToolMessages.some((c) => c.includes("User denied write with feedback: Use b.txt instead of a.txt"))).toBe(true)
      expect(seenToolMessages.some((c) => c.includes("User approved write with guidance: Keep b.txt minimal and concise"))).toBe(true)
      expect(session.getPermissionMode()).toBe("acceptEdits")
      expect(
        session.getPermissionRules().some((r) => r.toolName === "bash" && r.pattern === "echo *")
      ).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
