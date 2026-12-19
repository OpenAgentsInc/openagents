import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { compactMidTurnMessages } from "../src/chat/compaction.ts"
import { microCompactMessages, MicroCompactState } from "../src/chat/microCompact.ts"
import type { ChatEndpoint, ChatMessage, ChatTurnEvent } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  ContentReplacementState,
  spillToolOutputIfNeeded
} from "../src/chat/toolOutputSpill.ts"
import { allocateSessionUniqueToolCallId } from "../src/chat/turnLoop.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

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

function makeFakeTool(options: {
  readonly name: string
  readonly readOnly: boolean
  readonly onRun: (args: string) => string
}): WorkspaceTool {
  return {
    name: options.name,
    description: `Fake ${options.name} tool`,
    origin: "builtin",
    parameters: { type: "object", properties: {}, required: [] },
    readOnly: options.readOnly,
    concurrencySafe: options.readOnly,
    destructive: !options.readOnly,
    isEnabled: () => true,
    isReadOnly: () => options.readOnly,
    isConcurrencySafe: () => options.readOnly,
    isDestructive: () => !options.readOnly,
    summarizeArgs: (raw) => raw,
    executeRaw: (rawArgs) =>
      Effect.sync(() => ({
        content: options.onRun(rawArgs),
        preview: options.name,
        ok: true,
        mutated: !options.readOnly
      }))
  }
}

function makeToolCallSse(
  calls: ReadonlyArray<{ readonly id: string; readonly name: string; readonly args: Record<string, unknown> }>
): Response {
  const chunks: Array<string> = []
  calls.forEach((call, index) => {
    chunks.push(
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index,
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: JSON.stringify(call.args) }
                }
              ]
            },
            finish_reason: null
          }
        ]
      })}`
    )
  })
  chunks.push(
    `data: ${JSON.stringify({
      choices: [{ delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 100, completion_tokens: 20 }
    })}`,
    "data: [DONE]"
  )
  return createMockSseResponse(chunks)
}

function makeFinalTextSse(text: string): Response {
  return createMockSseResponse([
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: null }]
    })}`,
    `data: ${JSON.stringify({
      choices: [{ delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 120, completion_tokens: 15 }
    })}`,
    "data: [DONE]"
  ])
}

describe("PQ4A sequential/colliding tool call IDs (call_0, call_1 across rounds)", () => {
  it("disambiguates repeated call_0/call_1 across rounds so stale spilled outputs NEVER overwrite fresh tool results", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-pq4a-id-collision-"))
    try {
      const endpoint: ChatEndpoint = {
        provider: "psionic-local",
        model: "openagents/pq4a",
        baseUrl: "http://127.0.0.1:18080/v1",
        protocol: "openai",
        contextLimit: 65536
      }

      const hugeBashOutput = Array.from(
        { length: 2400 },
        (_, i) => `OLD_ROUND1_LINE_${i}: ${"x".repeat(60)}`
      ).join("\n")

      const tools: ReadonlyArray<WorkspaceTool> = [
        makeFakeTool({
          name: "bash",
          readOnly: false,
          onRun: (raw) => {
            const parsed = JSON.parse(raw) as { command?: string }
            if (parsed.command === "dump-huge") return hugeBashOutput
            if (parsed.command === "check-r2") return "ROUND2_REAL_BASH_OUTPUT"
            if (parsed.command === "run-tests") return "ROUND3_TESTS_PASSED"
            return `unknown:${parsed.command}`
          }
        }),
        makeFakeTool({
          name: "edit",
          readOnly: false,
          onRun: () => "ROUND3_EDIT_APPLIED_CLEANLY"
        }),
        makeFakeTool({
          name: "grep",
          readOnly: true,
          onRun: () => "ROUND2_GREP_REAL_MATCH"
        })
      ]

      const capturedRequests: Array<{
        readonly messages: ReadonlyArray<{
          readonly role: string
          readonly content?: string
          readonly tool_call_id?: string
          readonly tool_calls?: ReadonlyArray<{ readonly id: string; readonly function?: { readonly name?: string } }>
        }>
      }> = []

      let requestIdx = 0
      const fetchImpl: typeof fetch = async (_input, init) => {
        if (typeof init?.body === "string") {
          capturedRequests.push(JSON.parse(init.body))
        }
        requestIdx += 1
        // Every single round intentionally reuses sequential call_0 / call_1 just like PQ4A/psionic-serve!
        if (requestIdx === 1) {
          return makeToolCallSse([{ id: "call_0", name: "bash", args: { command: "dump-huge" } }])
        }
        if (requestIdx === 2) {
          return makeToolCallSse([
            { id: "call_0", name: "bash", args: { command: "check-r2" } },
            { id: "call_1", name: "grep", args: { pattern: "foo" } }
          ])
        }
        if (requestIdx === 3) {
          return makeToolCallSse([
            { id: "call_0", name: "edit", args: { filePath: "a.ts" } },
            { id: "call_1", name: "bash", args: { command: "run-tests" } }
          ])
        }
        return makeFinalTextSse("All rounds completed with accurate tool outputs.")
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        tools,
        tmpDir,
        undefined,
        {
          decisionSettings: { enabled: false },
          permissionMode: "bypassPermissions",
          spillBaseTmpDir: tmpDir
        }
      )

      const events: Array<ChatTurnEvent> = []
      await Effect.runPromise(
        Stream.runForEach(
          session.streamTurn("Investigate and fix the issue", { fetchImpl }),
          (ev) =>
            Effect.sync(() => {
              events.push(ev)
            })
        )
      )

      expect(requestIdx).toBe(4)

      // Inspect the final request sent to the model (contains all 3 rounds of assistant + tool messages)
      const finalReq = capturedRequests[3]!
      const toolMsgs = finalReq.messages.filter((m) => m.role === "tool")
      expect(toolMsgs.length).toBe(5)

      // Round 1 bash spilled to <persisted-output>
      expect(toolMsgs[0]!.content).toContain("<persisted-output")
      // Round 2 bash MUST have its REAL output (NOT Round 1's spilled envelope!)
      expect(toolMsgs[1]!.content).toContain("ROUND2_REAL_BASH_OUTPUT")
      expect(toolMsgs[1]!.content).not.toContain("<persisted-output")
      // Round 2 grep MUST have its REAL output
      expect(toolMsgs[2]!.content).toContain("ROUND2_GREP_REAL_MATCH")
      // Round 3 edit MUST have its REAL output (NOT Round 1's spilled bash envelope!)
      expect(toolMsgs[3]!.content).toContain("ROUND3_EDIT_APPLIED_CLEANLY")
      expect(toolMsgs[3]!.content).not.toContain("<persisted-output")
      // Round 3 bash MUST have its REAL output
      expect(toolMsgs[4]!.content).toContain("ROUND3_TESTS_PASSED")

      // Every tool_call_id across the entire session MUST be unique and 1:1 paired with assistant tool_calls
      const allToolResultIds = toolMsgs.map((m) => m.tool_call_id)
      expect(new Set(allToolResultIds).size).toBe(allToolResultIds.length)

      const assistantCallIds = finalReq.messages
        .filter((m) => m.role === "assistant" && Array.isArray(m.tool_calls))
        .flatMap((m) => (m.tool_calls ?? []).map((tc) => tc.id))
      expect(assistantCallIds).toEqual(allToolResultIds)

      // Next turn also disambiguates call_0 so cross-turn collisions cannot happen either
      let turn2ReqIdx = 0
      const turn2Captured: typeof capturedRequests = []
      const turn2Fetch: typeof fetch = async (_input, init) => {
        if (typeof init?.body === "string") {
          turn2Captured.push(JSON.parse(init.body))
        }
        turn2ReqIdx += 1
        if (turn2ReqIdx === 1) {
          return makeToolCallSse([{ id: "call_0", name: "bash", args: { command: "run-tests" } }])
        }
        return makeFinalTextSse("Turn 2 done.")
      }

      await Effect.runPromise(
        Stream.runForEach(
          session.streamTurn("Re-verify tests", { fetchImpl: turn2Fetch }),
          () => Effect.void
        )
      )

      const turn2ToolMsgs = turn2Captured[1]!.messages.filter((m) => m.role === "tool")
      const lastTurn2Tool = turn2ToolMsgs[turn2ToolMsgs.length - 1]!
      expect(lastTurn2Tool.content).toContain("ROUND3_TESTS_PASSED")
      expect(lastTurn2Tool.content).not.toContain("<persisted-output")
      expect(new Set(turn2ToolMsgs.map((m) => m.tool_call_id)).size).toBe(turn2ToolMsgs.length)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("executes BOTH tools when a provider emits duplicate IDs within the SAME round", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-same-round-dup-id-"))
    try {
      const endpoint: ChatEndpoint = {
        provider: "psionic-local",
        model: "openagents/pq4a",
        baseUrl: "http://127.0.0.1:18080/v1",
        protocol: "openai",
        contextLimit: 65536
      }

      const ranArgs: Array<string> = []
      const tools: ReadonlyArray<WorkspaceTool> = [
        makeFakeTool({
          name: "grep",
          readOnly: true,
          onRun: (raw) => {
            ranArgs.push(raw)
            const parsed = JSON.parse(raw) as { pattern?: string }
            return `MATCH:${parsed.pattern}`
          }
        })
      ]

      let reqIdx = 0
      const capturedToolMsgs: Array<ReadonlyArray<{ readonly tool_call_id?: string; readonly content?: string }>> = []
      const fetchImpl: typeof fetch = async (_input, init) => {
        if (typeof init?.body === "string") {
          const parsed = JSON.parse(init.body) as {
            messages: ReadonlyArray<{ role: string; tool_call_id?: string; content?: string }>
          }
          capturedToolMsgs.push(parsed.messages.filter((m) => m.role === "tool"))
        }
        reqIdx += 1
        if (reqIdx === 1) {
          // Two calls in the SAME round both carrying id: "call_0"
          return makeToolCallSse([
            { id: "call_0", name: "grep", args: { pattern: "alpha" } },
            { id: "call_0", name: "grep", args: { pattern: "beta" } }
          ])
        }
        return makeFinalTextSse("Both greps finished.")
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        tools,
        tmpDir,
        undefined,
        {
          decisionSettings: { enabled: false },
          permissionMode: "bypassPermissions",
          spillBaseTmpDir: tmpDir
        }
      )

      await Effect.runPromise(
        Stream.runForEach(session.streamTurn("Search alpha and beta", { fetchImpl }), () => Effect.void)
      )

      expect(ranArgs.length).toBe(2)
      const round2Tools = capturedToolMsgs[1]!
      expect(round2Tools.length).toBe(2)
      expect(round2Tools[0]!.content).toContain("MATCH:alpha")
      expect(round2Tools[1]!.content).toContain("MATCH:beta")
      expect(round2Tools[0]!.tool_call_id).not.toBe(round2Tools[1]!.tool_call_id)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("spillToolOutputIfNeeded never replays stale envelopes when allowReplay is false or toolName mismatches", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-spill-noreplay-"))
    try {
      const state = new ContentReplacementState()
      const huge = "x".repeat(60_000)

      const first = spillToolOutputIfNeeded({
        toolCallId: "call_0",
        toolName: "bash",
        content: huge,
        sessionId: "sess-1",
        state,
        baseTmpDir: tmpDir
      })
      expect(first.spilled).toBe(true)

      // Fresh live execution with allowReplay: false MUST return fresh small content verbatim
      const freshLive = spillToolOutputIfNeeded({
        toolCallId: "call_0",
        toolName: "bash",
        content: "SMALL_FRESH_OUTPUT",
        sessionId: "sess-1",
        state,
        allowReplay: false,
        baseTmpDir: tmpDir
      })
      expect(freshLive.spilled).toBe(false)
      expect(freshLive.content).toBe("SMALL_FRESH_OUTPUT")

      // Different toolName even with default allowReplay MUST NOT replay bash's cached envelope
      const differentTool = spillToolOutputIfNeeded({
        toolCallId: "call_0",
        toolName: "edit",
        content: "Edited file ok",
        sessionId: "sess-1",
        state,
        baseTmpDir: tmpDir
      })
      expect(differentTool.spilled).toBe(false)
      expect(differentTool.content).toBe("Edited file ok")

      // Exact replay with same toolName & default allowReplay still returns byte-identical cached envelope
      const exactReplay = spillToolOutputIfNeeded({
        toolCallId: "call_0",
        toolName: "bash",
        content: huge,
        sessionId: "sess-1",
        state,
        baseTmpDir: tmpDir
      })
      expect(exactReplay.spilled).toBe(true)
      expect(exactReplay.content).toBe(first.content)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("applyMicroCompact does not clobber protected recent outputs when legacy transcripts contain duplicate call_0 IDs", () => {
    const state = new MicroCompactState()
    const bigOld = "OLD_CONTENT\n".repeat(400)
    const freshRecent = "FRESH_RECENT_TOOL_OUTPUT_MUST_SURVIVE"

    const messages: ReadonlyArray<ChatMessage> = [
      { role: "system", content: "sys" },
      { role: "user", content: "do work" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_0", name: "bash", arguments: '{"command":"old"}' }]
      },
      { role: "tool", toolCallId: "call_0", toolName: "bash", content: bigOld },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "read", arguments: '{"filePath":"a.ts"}' }]
      },
      { role: "tool", toolCallId: "call_1", toolName: "read", content: "a".repeat(2500) },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_0", name: "bash", arguments: '{"command":"fresh"}' }]
      },
      { role: "tool", toolCallId: "call_0", toolName: "bash", content: freshRecent }
    ]

    // Pre-seed a sticky stub for call_0 as if an earlier turn had compacted call_0
    state.recordStub({
      toolCallId: "call_0",
      toolName: "bash",
      originalChars: bigOld.length,
      stubChars: 40,
      savedTokens: 1000,
      stubContent: "[Old bash output cleared]",
      clearedAtMs: Date.now()
    })

    const res = microCompactMessages(messages, {
      mode: "sticky_only",
      keepRecentToolResults: 1,
      keepRecentRounds: 1,
      state
    })

    const lastTool = res.messages[res.messages.length - 1]!
    expect(lastTool.content).toBe(freshRecent)
  })

  it("allocateSessionUniqueToolCallId keeps unique IDs verbatim and disambiguates collisions deterministically", () => {
    const used = new Set<string>(["call_0"])
    expect(allocateSessionUniqueToolCallId("call_12345", used, "t1_r1_0")).toBe("call_12345")
    expect(allocateSessionUniqueToolCallId("call_0", used, "t1_r2_0")).toBe("call_0_t1_r2_0")
    expect(allocateSessionUniqueToolCallId("call_0", used, "t1_r2_0")).toBe("call_0_t1_r2_0_1")
    expect(allocateSessionUniqueToolCallId("", used, "t1_r2_1")).toBe("call_t1_r2_1")
  })

  it("compactMidTurnMessages ignores malformed spill log fragments when merging prior ledgers", () => {
    const messages: Array<ChatMessage> = [
      { role: "system", content: "sys" },
      { role: "user", content: "fix bug" },
      {
        role: "assistant",
        content: [
          "<mid_turn_compacted_ledger>",
          "Archived 2 earlier tool rounds.",
          "Spilled output logs:",
          "- /tmp/psionic-code-spill-abc/bash-call_0.txt",
          "- /var/folders/v2/truncated-without-extension",
          "- bash({\"command\":\"ls\"})",
          "</mid_turn_compacted_ledger>"
        ].join("\n")
      },
      { role: "user", content: "Continue directly from the preserved state and recent rounds." }
    ]
    for (let r = 0; r < 8; r += 1) {
      messages.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: `call_u_${r}`, name: "read", arguments: `{"filePath":"f${r}.ts"}` }]
        },
        { role: "tool", toolCallId: `call_u_${r}`, toolName: "read", content: `line ${r}\n`.repeat(80) }
      )
    }

    const res = compactMidTurnMessages(messages, { keepRecentRounds: 3 })
    expect(res.compacted).toBe(true)
    const ledgerMsg = res.compactedMessages.find(
      (m) => m.role === "assistant" && m.content.includes("<mid_turn_compacted_ledger>")
    )
    expect(ledgerMsg?.content).toContain("/tmp/psionic-code-spill-abc/bash-call_0.txt")
    expect(ledgerMsg?.content).not.toContain("truncated-without-extension")
    expect(ledgerMsg?.content).not.toContain('bash({"command":"ls"})')
  })
})
