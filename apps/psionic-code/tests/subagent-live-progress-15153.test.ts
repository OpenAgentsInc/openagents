import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  MAX_SUBAGENT_PROGRESS_DETAIL_CHARS,
  MAX_SUBAGENT_PROGRESS_FIELD_CHARS,
  SubagentProgressPayload,
  type SubagentSessionLike
} from "@openagentsinc/agent/psionic-engine/subagent/index.ts"
import { decodeSessionLogTurnEventOption } from "@openagentsinc/agent/protocol/events.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { makeToolCallId, makeTurnId } from "../src/contracts/ids.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import {
  ChatTurnEvent,
  createSubagentTool,
  type ChatEndpoint,
  type ChatMessage
} from "../src/index.ts"
import {
  HeadlessNdjsonEvent,
  createHeadlessEventEmitter,
  runHeadlessPrompt
} from "../src/modes/headless.ts"
import { PsionicDaemonClient } from "../src/server/client.ts"
import { PsionicDaemonServer } from "../src/server/server.ts"
import { maybeRunZeratulProactiveEscalationEffect } from "../src/systemone/zeratulEscalation.ts"

const tempDirs: Array<string> = []
const cleanupCallbacks: Array<() => Promise<void> | void> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of chunks) {
        controller.enqueue(encoder.encode(`data: ${line}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeToolCallSse(toolCallId: string, toolName: string, args: unknown): Response {
  const c1 = JSON.stringify({
    id: `chatcmpl_${toolCallId}`,
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: toolCallId,
              type: "function",
              function: { name: toolName, arguments: JSON.stringify(args) }
            }
          ]
        },
        finish_reason: null
      }
    ]
  })
  const c2 = JSON.stringify({
    id: `chatcmpl_${toolCallId}`,
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 48, completion_tokens: 18, total_tokens: 66 }
  })
  return makeSseResponse([c1, c2])
}

function makeTextSse(text: string): Response {
  const c1 = JSON.stringify({
    id: "chatcmpl_text",
    choices: [{ index: 0, delta: { content: text }, finish_reason: null }]
  })
  const c2 = JSON.stringify({
    id: "chatcmpl_text",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 64, completion_tokens: 20, total_tokens: 84 }
  })
  return makeSseResponse([c1, c2])
}

function parseNdjsonEvents(raw: string): Array<HeadlessNdjsonEvent> {
  return raw
    .trim()
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => Schema.decodeUnknownSync(HeadlessNdjsonEvent)(JSON.parse(line)))
}

const localEndpoint: ChatEndpoint = {
  provider: "psionic-qwen4",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "local/pq4a"
}

afterEach(async () => {
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop()
    if (fn) {
      await fn()
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("Issue #15153 — Live S2 subagent progress & tool-call streaming", () => {
  it("streams structured bounded 1-line tool_start/tool_progress/tool_result events across rounds with zero multi-KB stdout dumps", async () => {
    const cwd = makeTempDir("psionic-subagent-15153-unit-")
    const cloudEnabled = isCloudFeatureEnabled()
    const targetModel = cloudEnabled ? "google/gemini-4-neon" : "local/pq4a"
    const neonEndpoint: ChatEndpoint = cloudEnabled
      ? {
          provider: "openagents",
          protocol: "openai",
          baseUrl: "https://openagents.com/api/v1",
          model: targetModel
        }
      : {
          provider: "psionic-qwen4",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: targetModel
        }

    const hugeRawStdout = `${"RAW_STDOUT_DUMP_LINE_".repeat(500)}\nsecond line\nthird line`
    const hugePreview = `${"VERY_LONG_PREVIEW_".repeat(40)}\nwith\nnewlines\t\x07and control chars`
    const hugeSummary = `${"src/very/deep/path/".repeat(25)}file.ts\nwith newline`

    let finished = false
    const observedBeforeReturn: Array<SubagentProgressPayload> = []
    const observedLegacyStrings: Array<string> = []

    const childSession: SubagentSessionLike = {
      streamTurn: () =>
        Stream.fromIterable([
          ChatTurnEvent.cases.ReasoningDelta.make({ text: "Planning round 1..." }),
          ChatTurnEvent.cases.ToolCallDraft.make({
            index: 0,
            name: "bash",
            argChars: 12,
            deltaChars: 12
          }),
          ChatTurnEvent.cases.ToolCallDraft.make({
            index: 0,
            name: "bash",
            argChars: 24,
            deltaChars: 12
          }),
          ChatTurnEvent.cases.ToolCallStart.make({
            id: makeToolCallId("child_call_1"),
            name: "bash",
            summary: hugeSummary
          }),
          // Raw 10KB stdout chunk must NEVER leak into parent progress stream
          ChatTurnEvent.cases.ToolCallProgress.make({
            id: makeToolCallId("child_call_1"),
            name: "bash",
            detail: hugeRawStdout,
            chunk: hugeRawStdout,
            stream: "stdout",
            elapsedMs: 500
          }),
          // Concise heartbeat (no chunk) SHOULD emit bounded tool_progress
          ChatTurnEvent.cases.ToolCallProgress.make({
            id: makeToolCallId("child_call_1"),
            name: "bash",
            detail: "3s elapsed",
            elapsedMs: 3000
          }),
          ChatTurnEvent.cases.ToolCallResult.make({
            id: makeToolCallId("child_call_1"),
            name: "bash",
            summary: hugeSummary,
            preview: hugePreview,
            ok: true,
            durationMs: 342
          }),
          // Round 2 starts when the model begins streaming again after Round 1 tools complete
          ChatTurnEvent.cases.ReasoningDelta.make({ text: "Round 2 verification..." }),
          ChatTurnEvent.cases.ToolCallStart.make({
            id: makeToolCallId("child_call_2"),
            name: "edit",
            summary: "src/app.ts"
          }),
          ChatTurnEvent.cases.ToolCallResult.make({
            id: makeToolCallId("child_call_2"),
            name: "edit",
            summary: "src/app.ts",
            preview: "edited 3 lines",
            ok: false,
            durationMs: 19
          }),
          ChatTurnEvent.cases.Done.make({
            text: "S2 specialist completed investigation.",
            reasoning: "",
            usage: { inputTokens: 200, outputTokens: 50 }
          })
        ])
    }

    const agentTool = createSubagentTool({
      getEndpoint: () => neonEndpoint,
      getCatalog: () => [],
      getMode: () => (cloudEnabled ? "cloud" : "local"),
      getBaseTools: () => [],
      getCwd: () => cwd,
      getDepth: () => 0,
      createChildSession: () => childSession
    })

    const output = await Effect.runPromise(
      agentTool.executeWithHooks(
        JSON.stringify({
          description: "Inspect S2 progress",
          prompt: "Run checks and report back",
          subagent_type: "general"
        }),
        { cwd, sessionId: "sess_15153" as any, agentId: "main" as any },
        {
          onSubagentProgress: (ev) => {
            expect(finished).toBe(false)
            observedBeforeReturn.push(Schema.decodeUnknownSync(SubagentProgressPayload)(ev))
          },
          onProgress: (detail) => {
            observedLegacyStrings.push(detail)
          }
        }
      )
    )
    finished = true

    expect(output.ok).toBe(true)
    expect(observedLegacyStrings.length).toBe(observedBeforeReturn.length)

    // Verify bounded single-line invariant & zero raw stdout dumps across ALL emitted events
    for (const ev of observedBeforeReturn) {
      expect(ev.model).toBe(targetModel)
      expect(ev.subagentId).toMatch(/^subagent-\d+$/)
      expect(ev.detail.length).toBeLessThanOrEqual(MAX_SUBAGENT_PROGRESS_DETAIL_CHARS)
      expect(ev.detail).not.toMatch(/[\r\n]/)
      expect(ev.detail).not.toContain("RAW_STDOUT_DUMP_LINE_")
      if (ev.toolSummary !== undefined) {
        expect(ev.toolSummary.length).toBeLessThanOrEqual(MAX_SUBAGENT_PROGRESS_FIELD_CHARS)
        expect(ev.toolSummary).not.toMatch(/[\r\n]/)
      }
      if (ev.preview !== undefined) {
        expect(ev.preview.length).toBeLessThanOrEqual(MAX_SUBAGENT_PROGRESS_FIELD_CHARS)
        expect(ev.preview).not.toMatch(/[\r\n]/)
      }
    }

    // ToolCallDraft should emit only once per tool index (no per-token draft spam)
    const draftEvents = observedBeforeReturn.filter(
      (ev) => ev.phase === "status" && ev.detail.includes("preparing bash")
    )
    expect(draftEvents).toHaveLength(1)

    const r1Start = observedBeforeReturn.find(
      (ev) => ev.phase === "tool_start" && ev.toolName === "bash"
    )
    expect(r1Start).toBeDefined()
    expect(r1Start?.round).toBe(1)
    expect(r1Start?.toolCallId).toBe("child_call_1")

    const r1Heartbeat = observedBeforeReturn.find(
      (ev) => ev.phase === "tool_progress" && ev.toolName === "bash"
    )
    expect(r1Heartbeat).toBeDefined()
    expect(r1Heartbeat?.detail).toContain("3s elapsed")

    const r1Result = observedBeforeReturn.find(
      (ev) => ev.phase === "tool_result" && ev.toolName === "bash"
    )
    expect(r1Result).toBeDefined()
    expect(r1Result?.round).toBe(1)
    expect(r1Result?.ok).toBe(true)
    expect(r1Result?.durationMs).toBe(342)
    expect(r1Result?.toolCount).toBe(1)
    expect(r1Result?.detail).toContain("ok (342ms)")

    const r2Start = observedBeforeReturn.find(
      (ev) => ev.phase === "tool_start" && ev.toolName === "edit"
    )
    expect(r2Start).toBeDefined()
    expect(r2Start?.round).toBe(2)

    const r2Result = observedBeforeReturn.find(
      (ev) => ev.phase === "tool_result" && ev.toolName === "edit"
    )
    expect(r2Result).toBeDefined()
    expect(r2Result?.round).toBe(2)
    expect(r2Result?.ok).toBe(false)
    expect(r2Result?.durationMs).toBe(19)
    expect(r2Result?.toolCount).toBe(2)
    expect(r2Result?.detail).toContain("error (19ms)")
  })

  it("streams live tool_call_progress & subagent_progress NDJSON frames in headless --json BEFORE agent tool_call_result", async () => {
    const cwd = makeTempDir("psionic-subagent-15153-headless-")
    const homeDir = makeTempDir("psionic-subagent-15153-home-")
    fs.writeFileSync(path.join(cwd, "sample.txt"), "hello from issue 15153\n", "utf8")

    let parentCallCount = 0
    let childCallCount = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      const body = typeof init?.body === "string" ? init.body : ""
      const isChildRequest = body.includes("Read sample.txt and summarize")
      if (isChildRequest) {
        childCallCount += 1
        if (childCallCount === 1) {
          return makeToolCallSse("call_child_read_1", "read", { filePath: "sample.txt" })
        }
        return makeTextSse("sample.txt contains: hello from issue 15153")
      }

      parentCallCount += 1
      if (parentCallCount === 1) {
        return makeToolCallSse("call_parent_agent_1", "agent", {
          description: "Inspect sample file",
          prompt: "Read sample.txt and summarize",
          subagent_type: "explore"
        })
      }
      return makeTextSse("Parent completed after subagent report.")
    }

    const liveLines: Array<string> = []
    const exitCode = await runHeadlessPrompt({
      prompt: "Delegate reading sample.txt to a subagent",
      cwd,
      homeDir,
      standalone: true,
      outputFormat: "stream-json",
      enableStdoutGuard: false,
      baseUrl: localEndpoint.baseUrl,
      model: localEndpoint.model,
      mode: "local",
      permissionMode: "bypassPermissions",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      fetchImpl: mockFetch,
      writeStdout: (chunk) => {
        liveLines.push(chunk)
      },
      writeStderr: () => {}
    })

    expect(exitCode).toBe(0)
    const events = parseNdjsonEvents(liveLines.join(""))

    const agentStartIdx = events.findIndex(
      (e) => e.type === "tool_call_start" && e.name === "agent"
    )
    const agentResultIdx = events.findIndex(
      (e) => e.type === "tool_call_result" && e.name === "agent"
    )
    expect(agentStartIdx).toBeGreaterThanOrEqual(0)
    expect(agentResultIdx).toBeGreaterThan(agentStartIdx)

    const between = events.slice(agentStartIdx + 1, agentResultIdx)
    const subagentFrames = between.filter(
      (e): e is Extract<HeadlessNdjsonEvent, { readonly type: "subagent_progress" }> =>
        e.type === "subagent_progress"
    )
    const progressFrames = between.filter(
      (e): e is Extract<HeadlessNdjsonEvent, { readonly type: "tool_call_progress" }> =>
        e.type === "tool_call_progress" && e.name === "agent" && e.subagent !== undefined
    )

    expect(subagentFrames.length).toBeGreaterThanOrEqual(2)
    expect(progressFrames.length).toBe(subagentFrames.length)

    const childReadStart = subagentFrames.find(
      (e) => e.phase === "tool_start" && e.toolName === "read"
    )
    const childReadResult = subagentFrames.find(
      (e) => e.phase === "tool_result" && e.toolName === "read"
    )
    expect(childReadStart).toBeDefined()
    expect(childReadStart?.model).toBe("local/pq4a")
    expect(childReadStart?.round).toBe(1)
    expect(childReadStart?.subagentType).toBe("explore")

    expect(childReadResult).toBeDefined()
    expect(childReadResult?.ok).toBe(true)
    expect(typeof childReadResult?.durationMs).toBe("number")
    expect(childReadResult?.toolCount).toBe(1)
  })

  it("streams live S2 tool progress during Zeratul proactive escalation (maybeRunZeratulProactiveEscalationEffect)", async () => {
    const cwd = makeTempDir("psionic-subagent-15153-zeratul-")
    const emitted: Array<ChatTurnEvent> = []
    const cloudEnabled = isCloudFeatureEnabled()
    const specialistModel = cloudEnabled ? "google/gemini-4-neon" : "local/pq4a"

    const s2Endpoint: ChatEndpoint = cloudEnabled
      ? {
          provider: "openagents",
          protocol: "openai",
          baseUrl: "https://openagents.com/api/v1",
          model: specialistModel
        }
      : {
          provider: "psionic-qwen4",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: specialistModel
        }

    const s2ChildSession: SubagentSessionLike = {
      streamTurn: () =>
        Stream.fromIterable([
          ChatTurnEvent.cases.ToolCallStart.make({
            id: makeToolCallId("s2_grep_1"),
            name: "grep",
            summary: "pattern=handleEscalation"
          }),
          ChatTurnEvent.cases.ToolCallResult.make({
            id: makeToolCallId("s2_grep_1"),
            name: "grep",
            summary: "pattern=handleEscalation",
            preview: "2 matches in src/systemone/zeratulEscalation.ts",
            ok: true,
            durationMs: 42
          }),
          ChatTurnEvent.cases.Done.make({
            text: "Found escalation hook and confirmed live streaming.",
            reasoning: "",
            usage: { inputTokens: 120, outputTokens: 30 }
          })
        ])
    }

    const delegationHost: any = {
      store: {
        getEffective: () => ({
          policy: {
            defaults: {
              escalateHarness: {
                harness: "psionic-cloud",
                model: specialistModel,
                effort: "high"
              }
            },
            guardrails: {
              allowPaidCredits: true,
              allowExternalHarness: false,
              maxSessionSpendUsd: 5
            }
          }
        })
      },
      getSessionSpentUsd: () => 0.01,
      recordSubagentSpendUsd: () => {},
      lookupExternalSessionId: () => undefined,
      rememberExternalSessionId: () => {},
      dispatchSubagent: () =>
        Effect.succeed({
          ok: true as const,
          session: s2ChildSession,
          harness: "psionic-cloud",
          model: specialistModel,
          effort: "high" as const,
          billingSource: "openagents-credits"
        })
    }

    const agentTool = createSubagentTool({
      getEndpoint: () => s2Endpoint,
      getCatalog: () => [
        {
          id: specialistModel,
          label: cloudEnabled ? "Gemini 4 Neon" : "Local PQ4A",
          model: specialistModel,
          provider: s2Endpoint.provider,
          protocol: "openai",
          baseUrl: s2Endpoint.baseUrl,
          available: true
        } as any
      ],
      getCloudAuth: () =>
        cloudEnabled
          ? ({
              origin: "https://openagents.com",
              accessToken: "oa_test_15153",
              email: "test@openagents.com"
            } as any)
          : undefined,
      getMode: () => (cloudEnabled ? "cloud" : "local"),
      getBaseTools: () => [],
      getCwd: () => cwd,
      getDepth: () => 0,
      delegationHost,
      createChildSession: () => s2ChildSession
    })

    const mockHost: any = {
      depth: 0,
      getDelegationHost: () => delegationHost,
      contentReplacementState: { markSeenToolCallId: () => {} }
    }

    const mockController: any = {
      getSystem2Escalations: () => 0,
      evaluateProactiveSystem2EscalationEffect: () =>
        Effect.succeed({
          trigger: "complex_edit",
          reason: "Multi-file escalation test",
          scrubbedBrief: "Inspect escalation hook",
          recommendedTier: "neon",
          recommendedEffort: "high",
          latencyMs: 5
        }),
      recordAbortedSystem2SpendUsd: () => {},
      recordSystem2EscalationOutcomeEffect: () => Effect.void
    }

    const preparedRound: any = {
      prep: { routeDecision: { action: "escalate" }, statusSummary: "s2", s1LatencyMs: 2, fallback: false },
      selectedTools: [],
      chatMessages: [],
      recommendedEffort: "high"
    }

    const mockZeratulHooks: any = {
      prepareRoundEffect: () => Effect.succeed(preparedRound)
    }

    const turnMessages: Array<ChatMessage> = [{ role: "user", content: "Fix escalation" }]
    const newHistoryEntries: Array<ChatMessage> = []

    const nextRound = await Effect.runPromise(
      maybeRunZeratulProactiveEscalationEffect({
        host: mockHost,
        controller: mockController,
        zeratulHooks: mockZeratulHooks,
        zeratulRound: preparedRound,
        round: 0,
        turnNumber: 1,
        turnId: makeTurnId("turn_zeratul_15153"),
        wireTools: [],
        toolMap: new Map([["agent", agentTool]]),
        deferredCandidatePool: [],
        toolContext: { cwd, sessionId: "sess_z" as any, agentId: "main" as any } as any,
        turnMessages,
        newHistoryEntries,
        usedToolCallIds: new Set<string>(),
        turnStartedAtMs: Date.now(),
        emitChat: (ev) => {
          emitted.push(ev)
        }
      })
    )

    expect(nextRound).toBeDefined()

    const startIdx = emitted.findIndex(
      (ev) => ev._tag === "ToolCallStart" && ev.name === "agent"
    )
    const resultIdx = emitted.findIndex(
      (ev) => ev._tag === "ToolCallResult" && ev.name === "agent"
    )
    expect(startIdx).toBeGreaterThanOrEqual(0)
    expect(resultIdx).toBeGreaterThan(startIdx)

    const liveProgress = emitted
      .slice(startIdx + 1, resultIdx)
      .filter((ev) => ev._tag === "ToolCallProgress" && ev.name === "agent" && ev.subagent !== undefined)

    expect(liveProgress.length).toBeGreaterThanOrEqual(2)

    const grepStart = liveProgress.find(
      (ev) => ev._tag === "ToolCallProgress" && ev.subagent?.phase === "tool_start" && ev.subagent.toolName === "grep"
    )
    const grepResult = liveProgress.find(
      (ev) => ev._tag === "ToolCallProgress" && ev.subagent?.phase === "tool_result" && ev.subagent.toolName === "grep"
    )

    expect(grepStart).toBeDefined()
    if (grepStart && grepStart._tag === "ToolCallProgress") {
      expect(grepStart.subagent?.model).toBe(specialistModel)
      expect(grepStart.subagent?.round).toBe(1)
    }

    expect(grepResult).toBeDefined()
    if (grepResult && grepResult._tag === "ToolCallProgress") {
      expect(grepResult.subagent?.ok).toBe(true)
      expect(grepResult.subagent?.durationMs).toBe(42)
      expect(grepResult.subagent?.toolCount).toBe(1)
    }
  })

  it("streams live S2 subagent ToolCallProgress over Daemon SSE before parent agent ToolCallResult returns", async () => {
    const cwd = makeTempDir("psionic-subagent-15153-daemon-cwd-")
    const daemonDir = makeTempDir("psionic-subagent-15153-daemon-dir-")
    const homeDir = makeTempDir("psionic-subagent-15153-daemon-home-")
    fs.writeFileSync(path.join(cwd, "README.md"), "# Issue 15153 SSE test\n", "utf8")

    let parentReq = 0
    let childReq = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (!url.startsWith(localEndpoint.baseUrl) || !url.endsWith("/chat/completions")) {
        return new Response("not found", { status: 404 })
      }
      const body = typeof init?.body === "string" ? init.body : ""
      if (body.includes('"stream":false')) {
        return new Response(
          JSON.stringify({
            choices: [{ index: 0, message: { role: "assistant", content: "Subagent README Check" } }]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (body.includes("Inspect README.md via subagent")) {
        childReq += 1
        if (childReq === 1) {
          return makeToolCallSse("call_sse_child_read", "read", { filePath: "README.md" })
        }
        return makeTextSse("README.md has title Issue 15153 SSE test.")
      }
      parentReq += 1
      if (parentReq === 1) {
        return makeToolCallSse("call_sse_parent_agent", "agent", {
          description: "Read README in subagent",
          prompt: "Inspect README.md via subagent",
          subagent_type: "explore"
        })
      }
      return makeTextSse("Daemon turn completed with subagent summary.")
    }

    const server = new PsionicDaemonServer({
      daemonDir,
      homeDir,
      defaultCwd: cwd,
      port: 0,
      writeServiceFile: false,
      persistSession: false,
      stateDbPath: false,
      enableMemoryGuard: false,
      mode: "local",
      defaultEndpoint: localEndpoint,
      permissionMode: "bypassPermissions",
      fetchImpl: mockFetch
    })
    cleanupCallbacks.push(() => server.stop())

    const state = await server.start()
    const client = new PsionicDaemonClient({ url: state.url, token: state.token })

    const session = await client.createSession({
      cwd,
      model: localEndpoint.model,
      baseUrl: localEndpoint.baseUrl,
      permissionMode: "bypassPermissions"
    })

    const sseTurnEvents: Array<Record<string, unknown>> = []
    const ndjsonFromSse: Array<HeadlessNdjsonEvent> = []
    const emitter = createHeadlessEventEmitter({
      emit: (ev) => ndjsonFromSse.push(ev),
      includePartialMessages: true
    })

    const stream = client.attach(session.id, { sinceSeq: session.latestSeq })
    cleanupCallbacks.push(() => stream.disconnect())

    const followPromise = (async () => {
      for await (const entry of stream) {
        if (entry.type === "turn_event" && entry.event) {
          const evRec = entry.event as unknown as Record<string, unknown>
          if (evRec["_tag"] === "ToolCallProgress") {
            // Verify strict EngineTurnEvent AND ChatTurnEvent schema validity on SSE wire payload
            const decoded = decodeSessionLogTurnEventOption({
              seq: entry.seq,
              sessionID: entry.sessionId,
              timestamp: entry.timestamp,
              type: entry.type,
              turnNumber: entry.turnNumber,
              event: evRec
            })
            expect(Option.isSome(decoded)).toBe(true)
            expect(() => Schema.decodeUnknownSync(ChatTurnEvent)(evRec)).not.toThrow()
          }
          sseTurnEvents.push(evRec)
          emitter.emitTurnEvent(entry.event)
        }
        if (entry.type === "turn_complete" || entry.type === "turn_error" || entry.type === "turn_aborted") {
          stream.disconnect()
          break
        }
      }
    })()

    await client.sendPrompt(session.id, { prompt: "Run subagent on README.md" })
    await followPromise

    const sseStartIdx = sseTurnEvents.findIndex(
      (ev) => ev["_tag"] === "ToolCallStart" && ev["name"] === "agent"
    )
    const sseResultIdx = sseTurnEvents.findIndex(
      (ev) => ev["_tag"] === "ToolCallResult" && ev["name"] === "agent"
    )
    expect(sseStartIdx).toBeGreaterThanOrEqual(0)
    expect(sseResultIdx).toBeGreaterThan(sseStartIdx)

    const sseProgressBetween = sseTurnEvents
      .slice(sseStartIdx + 1, sseResultIdx)
      .filter((ev) => ev["_tag"] === "ToolCallProgress" && ev["name"] === "agent" && ev["subagent"] !== undefined)

    expect(sseProgressBetween.length).toBeGreaterThanOrEqual(2)
    expect(
      sseProgressBetween.some(
        (ev) =>
          (ev["subagent"] as SubagentProgressPayload).phase === "tool_start" &&
          (ev["subagent"] as SubagentProgressPayload).toolName === "read"
      )
    ).toBe(true)
    expect(
      sseProgressBetween.some(
        (ev) =>
          (ev["subagent"] as SubagentProgressPayload).phase === "tool_result" &&
          (ev["subagent"] as SubagentProgressPayload).toolName === "read" &&
          (ev["subagent"] as SubagentProgressPayload).ok === true
      )
    ).toBe(true)

    // Attached -p --json consumer decoding SSE turn_events gets live subagent_progress frames too!
    const ndjsonSubagentStart = ndjsonFromSse.find(
      (ev) => ev.type === "subagent_progress" && ev.phase === "tool_start" && ev.toolName === "read"
    )
    const ndjsonSubagentResult = ndjsonFromSse.find(
      (ev) => ev.type === "subagent_progress" && ev.phase === "tool_result" && ev.toolName === "read"
    )
    expect(ndjsonSubagentStart).toBeDefined()
    expect(ndjsonSubagentResult).toBeDefined()
  })
})
