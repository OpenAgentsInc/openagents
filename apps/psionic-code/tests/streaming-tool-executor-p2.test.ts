import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { makeToolCallId } from "../src/contracts/ids.ts"
import {
  ChatTurnEvent,
  streamChatTurn,
  type ChatEndpoint,
  type ChatToolCall
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { StreamingToolExecutor } from "../src/chat/streamingToolExecutor.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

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

interface ChunkStep {
  readonly lines: ReadonlyArray<string>
  readonly delayBeforeMs?: number | undefined
  readonly onBeforeEmit?: (() => void) | undefined
  readonly errorAfter?: Error | undefined
}

function createChunkedSseResponse(steps: ReadonlyArray<ChunkStep>): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const step of steps) {
          if (step.delayBeforeMs && step.delayBeforeMs > 0) {
            await sleepMs(step.delayBeforeMs)
          }
          step.onBeforeEmit?.()
          if (step.lines.length > 0) {
            controller.enqueue(encoder.encode(`${step.lines.join("\n")}\n`))
          }
          if (step.errorAfter) {
            controller.error(step.errorAfter)
            return
          }
        }
        controller.close()
      } catch (err) {
        controller.error(err)
      }
    }
  })
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeFakeWorkspaceTool(options: {
  readonly name: string
  readonly readOnly: boolean
  readonly concurrencySafe: boolean
  readonly onRun: (
    rawArgs: string,
    signal: AbortSignal | undefined
  ) => Promise<{
    readonly content: string
    readonly preview: string
    readonly ok: boolean
    readonly mutated?: boolean | undefined
  }>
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
    executeRaw: (rawArgs, ctx) =>
      Effect.promise(() => options.onRun(rawArgs, ctx.signal))
  }
}

describe("Issue #14759 — Mid-Stream StreamingToolExecutor", () => {
  describe("1. Mid-stream ToolCallReady emission in provider SSE parsers", () => {
    it("emits ToolCallReady on Anthropic content_block_stop BEFORE subsequent chunks & Done arrive, keeping Done.toolCalls intact", async () => {
      const endpoint: ChatEndpoint = {
        provider: "anthropic",
        protocol: "anthropic",
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-4-5",
        apiKey: "test-key"
      }

      let chunk2EmittedAt = 0
      let ready1At = 0
      let ready2At = 0
      let doneAt = 0

      const mockFetch: typeof fetch = async () =>
        createChunkedSseResponse([
          {
            lines: [
              `data: ${JSON.stringify({ type: "message_start", message: { id: "msg_1", model: endpoint.model, usage: { input_tokens: 10, output_tokens: 0 } } })}`,
              `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "read" } })}`,
              `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"tag":"first"}' } })}`,
              `data: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`
            ]
          },
          {
            delayBeforeMs: 80,
            onBeforeEmit: () => {
              chunk2EmittedAt = performance.now()
            },
            lines: [
              `data: ${JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_2", name: "read" } })}`,
              `data: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"tag":"second"}' } })}`,
              `data: ${JSON.stringify({ type: "content_block_stop", index: 1 })}`,
              `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 20 } })}`,
              `data: ${JSON.stringify({ type: "message_stop" })}`
            ]
          }
        ])

      const readyCalls: Array<ChatToolCall> = []
      let doneToolCalls: ReadonlyArray<ChatToolCall> | undefined

      await Effect.runPromise(
        streamChatTurn(endpoint, [{ role: "user", content: "read two files" }], {
          fetchImpl: mockFetch
        }).pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              if (ChatTurnEvent.guards.ToolCallReady(ev)) {
                readyCalls.push(ev.call)
                if (ev.call.id === "toolu_1") ready1At = performance.now()
                if (ev.call.id === "toolu_2") ready2At = performance.now()
              } else if (ChatTurnEvent.guards.Done(ev)) {
                doneAt = performance.now()
                doneToolCalls = ev.toolCalls
              }
            })
          )
        )
      )

      expect(readyCalls.map((c) => c.id)).toEqual(["toolu_1", "toolu_2"])
      expect(doneToolCalls?.map((c) => c.id)).toEqual(["toolu_1", "toolu_2"])
      expect(ready1At).toBeGreaterThan(0)
      expect(chunk2EmittedAt).toBeGreaterThan(0)
      expect(ready1At).toBeLessThan(chunk2EmittedAt)
      expect(ready2At).toBeGreaterThanOrEqual(chunk2EmittedAt)
      expect(doneAt).toBeGreaterThanOrEqual(ready2At)
    })

    it("emits ToolCallReady on OpenAI SSE when next tool index starts (with valid JSON) and on finish_reason: tool_calls", async () => {
      const endpoint: ChatEndpoint = {
        provider: "openai",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "test-model"
      }

      let chunk2EmittedAt = 0
      let ready0At = 0
      let ready1At = 0

      const mockFetch: typeof fetch = async () =>
        createChunkedSseResponse([
          {
            lines: [
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_0", type: "function", function: { name: "read", arguments: '{"tag":"zero"}' } }] } }] })}`,
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: "call_1", type: "function", function: { name: "read", arguments: '{"tag":' } }] } }] })}`
            ]
          },
          {
            delayBeforeMs: 80,
            onBeforeEmit: () => {
              chunk2EmittedAt = performance.now()
            },
            lines: [
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '"one"}' } }] } }] })}`,
              `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}`,
              "data: [DONE]"
            ]
          }
        ])

      const readyCalls: Array<ChatToolCall> = []
      let doneToolCalls: ReadonlyArray<ChatToolCall> | undefined

      await Effect.runPromise(
        streamChatTurn(endpoint, [{ role: "user", content: "read two" }], {
          fetchImpl: mockFetch
        }).pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              if (ChatTurnEvent.guards.ToolCallReady(ev)) {
                readyCalls.push(ev.call)
                if (ev.call.id === "call_0") ready0At = performance.now()
                if (ev.call.id === "call_1") ready1At = performance.now()
              } else if (ChatTurnEvent.guards.Done(ev)) {
                doneToolCalls = ev.toolCalls
              }
            })
          )
        )
      )

      expect(readyCalls.map((c) => c.id)).toEqual(["call_0", "call_1"])
      expect(doneToolCalls?.map((c) => c.id)).toEqual(["call_0", "call_1"])
      expect(ready0At).toBeGreaterThan(0)
      expect(ready0At).toBeLessThan(chunk2EmittedAt)
      expect(ready1At).toBeGreaterThanOrEqual(chunk2EmittedAt)
    })

    it("guards OpenAI SSE against emitting incomplete JSON prematurely when indices interleave, flushing in order on finish_reason", async () => {
      const endpoint: ChatEndpoint = {
        provider: "openai",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "test-model"
      }

      let chunk2EmittedAt = 0
      const readyEvents: Array<{ readonly id: string; readonly at: number; readonly args: string }> = []

      const mockFetch: typeof fetch = async () =>
        createChunkedSseResponse([
          {
            lines: [
              // index 0 has incomplete JSON when index 1 begins
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_i0", type: "function", function: { name: "read", arguments: '{"path":' } }] } }] })}`,
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: "call_i1", type: "function", function: { name: "read", arguments: '{"path":"b.txt"}' } }] } }] })}`
            ]
          },
          {
            delayBeforeMs: 40,
            onBeforeEmit: () => {
              chunk2EmittedAt = performance.now()
            },
            lines: [
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a.txt"}' } }] } }] })}`,
              `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}`,
              "data: [DONE]"
            ]
          }
        ])

      await Effect.runPromise(
        streamChatTurn(endpoint, [{ role: "user", content: "interleaved" }], {
          fetchImpl: mockFetch
        }).pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              if (ChatTurnEvent.guards.ToolCallReady(ev)) {
                readyEvents.push({ id: ev.call.id, at: performance.now(), args: ev.call.arguments })
              }
            })
          )
        )
      )

      expect(readyEvents.map((e) => e.id)).toEqual(["call_i0", "call_i1"])
      expect(readyEvents[0]?.args).toBe('{"path":"a.txt"}')
      expect(readyEvents[0]?.at).toBeGreaterThanOrEqual(chunk2EmittedAt)
      expect(readyEvents[1]?.at).toBeGreaterThanOrEqual(chunk2EmittedAt)
    })
  })

  describe("2. Real mid-stream overlap end-to-end in ChatSession", () => {
    it("starts AND completes read-only tool #1 BEFORE chunk 2 (tool #2 + message_stop) arrives", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p2-overlap-"))
      try {
        const endpoint: ChatEndpoint = {
          provider: "anthropic",
          protocol: "anthropic",
          baseUrl: "https://api.anthropic.com",
          model: "claude-sonnet-4-5",
          apiKey: "test-key"
        }

        let tool1StartedAt = 0
        let tool1CompletedAt = 0
        let tool2StartedAt = 0
        let chunk2EmittedAt = 0
        let step = 0

        const readTool = makeFakeWorkspaceTool({
          name: "read",
          readOnly: true,
          concurrencySafe: true,
          onRun: async (rawArgs) => {
            const parsed = JSON.parse(rawArgs || "{}") as { readonly tag?: string }
            if (parsed.tag === "t1") {
              tool1StartedAt = performance.now()
              await sleepMs(10)
              tool1CompletedAt = performance.now()
              return { content: "content-t1", preview: "t1", ok: true }
            }
            tool2StartedAt = performance.now()
            await sleepMs(10)
            return { content: "content-t2", preview: "t2", ok: true }
          }
        })

        const mockFetch: typeof fetch = async () => {
          step += 1
          if (step === 1) {
            return createChunkedSseResponse([
              {
                lines: [
                  `data: ${JSON.stringify({ type: "message_start", message: { id: "m1", model: endpoint.model, usage: { input_tokens: 15, output_tokens: 0 } } })}`,
                  `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_overlap_1", name: "read" } })}`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"tag":"t1"}' } })}`,
                  `data: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`
                ]
              },
              {
                delayBeforeMs: 80,
                onBeforeEmit: () => {
                  chunk2EmittedAt = performance.now()
                },
                lines: [
                  `data: ${JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_overlap_2", name: "read" } })}`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"tag":"t2"}' } })}`,
                  `data: ${JSON.stringify({ type: "content_block_stop", index: 1 })}`,
                  `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 30 } })}`,
                  `data: ${JSON.stringify({ type: "message_stop" })}`
                ]
              }
            ])
          }
          return createMockSseResponse([
            `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Both reads overlapped!" } })}`,
            `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 10 } })}`,
            `data: ${JSON.stringify({ type: "message_stop" })}`
          ])
        }

        const session = new ChatSession(
          endpoint,
          undefined,
          [],
          "cloud",
          undefined,
          [readTool],
          tmpDir,
          undefined,
          { enableSubagents: false, decisionSettings: { enabled: false }, loadSettingsPermissions: false }
        )

        const events = [
          ...(await Effect.runPromise(
            Stream.runCollect(session.streamTurn("Overlap test", { fetchImpl: mockFetch }))
          ))
        ] as Array<ChatTurnEvent>

        expect(tool1StartedAt).toBeGreaterThan(0)
        expect(tool1CompletedAt).toBeGreaterThan(0)
        expect(chunk2EmittedAt).toBeGreaterThan(0)
        // Core proof: tool #1 BOTH started AND completed BEFORE chunk 2 / Done even arrived!
        expect(tool1StartedAt).toBeLessThan(chunk2EmittedAt)
        expect(tool1CompletedAt).toBeLessThan(chunk2EmittedAt)
        expect(tool2StartedAt).toBeGreaterThanOrEqual(chunk2EmittedAt)

        const resultIds = events
          .filter((e): e is Extract<ChatTurnEvent, { readonly _tag: "ToolCallResult" }> =>
            ChatTurnEvent.guards.ToolCallResult(e)
          )
          .map((e) => e.id)
        expect(resultIds).toEqual(["toolu_overlap_1", "toolu_overlap_2"])

        const toolMsgs = session.getHistory().filter((m) => m.role === "tool")
        expect(toolMsgs.map((m) => m.toolCallId)).toEqual(["toolu_overlap_1", "toolu_overlap_2"])
        expect(toolMsgs.map((m) => m.content)).toEqual(["content-t1", "content-t2"])
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe("3. Strict serial barrier & deterministic block-order emission", () => {
    it("enforces strict serial barrier on [read1, read2, write3, read4, read5] and preserves arrival order [1, 2, 3, 4, 5]", async () => {
      let active = 0
      let seq = 0
      const startSeq = new Map<string, number>()
      const endSeq = new Map<string, number>()
      const activeDuringWrite = { max: 0 }
      let maxReadGroup1 = 0
      let maxReadGroup2 = 0

      const executor = new StreamingToolExecutor<{ readonly id: string; readonly ok: boolean }>({
        maxConcurrency: 10,
        makeStartEvent: ({ call, metadata }) =>
          ChatTurnEvent.cases.ToolCallStart.make({
            id: metadata.callId ?? makeToolCallId(call.id),
            name: call.name,
            summary: call.id
          }),
        makeCancelledOutcome: ({ call }) => ({
          result: { id: call.id, ok: false }
        }),
        execute: async ({ call, metadata }) => {
          active += 1
          startSeq.set(call.id, ++seq)
          if (call.id === "1" || call.id === "2") {
            maxReadGroup1 = Math.max(maxReadGroup1, active)
          } else if (call.id === "3") {
            activeDuringWrite.max = Math.max(activeDuringWrite.max, active)
          } else if (call.id === "4" || call.id === "5") {
            maxReadGroup2 = Math.max(maxReadGroup2, active)
          }
          const delayMs = call.id === "1" ? 45 : call.id === "2" ? 15 : call.id === "3" ? 25 : call.id === "4" ? 40 : 10
          await sleepMs(delayMs)
          if (call.id === "3") {
            activeDuringWrite.max = Math.max(activeDuringWrite.max, active)
          }
          endSeq.set(call.id, ++seq)
          active -= 1
          return {
            result: { id: call.id, ok: true },
            events: [
              ChatTurnEvent.cases.ToolCallResult.make({
                id: metadata.callId ?? makeToolCallId(call.id),
                name: call.name,
                summary: call.id,
                preview: `ok:${call.id}`,
                ok: true,
                durationMs: delayMs
              })
            ]
          }
        }
      })

      executor.addTool({ id: "1", name: "read", arguments: "{}" }, { concurrencySafe: true })
      executor.addTool({ id: "2", name: "read", arguments: "{}" }, { concurrencySafe: true })
      executor.addTool({ id: "3", name: "write", arguments: "{}" }, { concurrencySafe: false })
      executor.addTool({ id: "4", name: "read", arguments: "{}" }, { concurrencySafe: true })
      executor.addTool({ id: "5", name: "read", arguments: "{}" }, { concurrencySafe: true })

      const emittedOrder: Array<string> = []
      const emittedEventIds: Array<string> = []
      for await (const finished of executor.getRemainingResults()) {
        emittedOrder.push(finished.result.id)
        for (const ev of finished.events) {
          if (ChatTurnEvent.guards.ToolCallResult(ev)) {
            emittedEventIds.push(ev.id)
          }
        }
      }

      // read1 and read2 overlapped
      expect(maxReadGroup1).toBe(2)
      // write3 started strictly after BOTH read1 and read2 ended, and ran alone
      expect(startSeq.get("3")!).toBeGreaterThan(endSeq.get("1")!)
      expect(startSeq.get("3")!).toBeGreaterThan(endSeq.get("2")!)
      expect(activeDuringWrite.max).toBe(1)
      // read4 and read5 started strictly after write3 ended, and overlapped
      expect(startSeq.get("4")!).toBeGreaterThan(endSeq.get("3")!)
      expect(startSeq.get("5")!).toBeGreaterThan(endSeq.get("3")!)
      expect(maxReadGroup2).toBe(2)
      // Final emitted order is strictly [1, 2, 3, 4, 5]
      expect(emittedOrder).toEqual(["1", "2", "3", "4", "5"])
      expect(emittedEventIds).toEqual(["1", "2", "3", "4", "5"])
    })

    it("buffers out-of-order completions when read2 finishes 50ms before read1 and emits strictly [read1, read2]", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p2-order-"))
      try {
        const completionOrder: Array<string> = []
        const readTool = makeFakeWorkspaceTool({
          name: "read",
          readOnly: true,
          concurrencySafe: true,
          onRun: async (rawArgs) => {
            const parsed = JSON.parse(rawArgs || "{}") as { readonly id?: string; readonly delayMs?: number }
            await sleepMs(parsed.delayMs ?? 0)
            completionOrder.push(parsed.id ?? "?")
            return {
              content: `result-${parsed.id}`,
              preview: `ok-${parsed.id}`,
              ok: true
            }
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
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_slow_1", type: "function", function: { name: "read", arguments: JSON.stringify({ id: "read1", delayMs: 65 }) } }] } }] })}`,
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: "call_fast_2", type: "function", function: { name: "read", arguments: JSON.stringify({ id: "read2", delayMs: 10 }) } }] } }] })}`,
              `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}`,
              "data: [DONE]"
            ])
          }
          return createMockSseResponse([
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Ordered!" }, finish_reason: "stop" }] })}`,
            "data: [DONE]"
          ])
        }

        const session = new ChatSession(
          endpoint,
          undefined,
          [],
          "local",
          undefined,
          [readTool],
          tmpDir,
          undefined,
          { enableSubagents: false, decisionSettings: { enabled: false }, loadSettingsPermissions: false }
        )

        const events = [
          ...(await Effect.runPromise(
            Stream.runCollect(session.streamTurn("Order check", { fetchImpl: mockFetch }))
          ))
        ] as Array<ChatTurnEvent>

        // read2 actually finished ~55ms before read1
        expect(completionOrder).toEqual(["read2", "read1"])

        // Yet emitted ToolCallStart/ToolCallResult events and history are strictly [read1, read2]
        const startIds = events
          .filter((e): e is Extract<ChatTurnEvent, { readonly _tag: "ToolCallStart" }> =>
            ChatTurnEvent.guards.ToolCallStart(e)
          )
          .map((e) => e.id)
        const resultIds = events
          .filter((e): e is Extract<ChatTurnEvent, { readonly _tag: "ToolCallResult" }> =>
            ChatTurnEvent.guards.ToolCallResult(e)
          )
          .map((e) => e.id)
        expect(startIds).toEqual(["call_slow_1", "call_fast_2"])
        expect(resultIds).toEqual(["call_slow_1", "call_fast_2"])

        const toolMsgs = session.getHistory().filter((m) => m.role === "tool")
        expect(toolMsgs.map((m) => m.toolCallId)).toEqual(["call_slow_1", "call_fast_2"])
        expect(toolMsgs.map((m) => m.content)).toEqual(["result-read1", "result-read2"])
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("enforces strict serial barrier for [read1, read2, write3, read4, read5] end-to-end in ChatSession without speculative mutation", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p2-session-barrier-"))
      try {
        let active = 0
        let seq = 0
        let chunk2EmittedAt = 0
        let write3StartedAt = 0
        let activeDuringWrite3 = 0
        const startSeq = new Map<string, number>()
        const endSeq = new Map<string, number>()

        const makeTracked = (name: string, readOnly: boolean, concurrencySafe: boolean) =>
          makeFakeWorkspaceTool({
            name,
            readOnly,
            concurrencySafe,
            onRun: async (rawArgs) => {
              const parsed = JSON.parse(rawArgs || "{}") as { readonly tag: string; readonly delayMs: number }
              active += 1
              startSeq.set(parsed.tag, ++seq)
              if (parsed.tag === "3") {
                write3StartedAt = performance.now()
                activeDuringWrite3 = Math.max(activeDuringWrite3, active)
              }
              await sleepMs(parsed.delayMs)
              if (parsed.tag === "3") {
                activeDuringWrite3 = Math.max(activeDuringWrite3, active)
              }
              endSeq.set(parsed.tag, ++seq)
              active -= 1
              return { content: `out:${parsed.tag}`, preview: parsed.tag, ok: true, mutated: !readOnly }
            }
          })

        const endpoint: ChatEndpoint = {
          provider: "anthropic",
          protocol: "anthropic",
          baseUrl: "https://api.anthropic.com",
          model: "claude-sonnet-4-5",
          apiKey: "test-key"
        }

        let step = 0
        const mockFetch: typeof fetch = async () => {
          step += 1
          if (step === 1) {
            return createChunkedSseResponse([
              {
                lines: [
                  `data: ${JSON.stringify({ type: "message_start", message: { id: "m1", model: endpoint.model, usage: { input_tokens: 10, output_tokens: 0 } } })}`,
                  `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "c1", name: "read" } })}`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"tag":"1","delayMs":35}' } })}`,
                  `data: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`,
                  `data: ${JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "c2", name: "read" } })}`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"tag":"2","delayMs":10}' } })}`,
                  `data: ${JSON.stringify({ type: "content_block_stop", index: 1 })}`,
                  `data: ${JSON.stringify({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "c3", name: "write" } })}`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"tag":"3","delayMs":20}' } })}`,
                  `data: ${JSON.stringify({ type: "content_block_stop", index: 2 })}`
                ]
              },
              {
                delayBeforeMs: 55,
                onBeforeEmit: () => {
                  chunk2EmittedAt = performance.now()
                },
                lines: [
                  `data: ${JSON.stringify({ type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "c4", name: "read" } })}`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: '{"tag":"4","delayMs":30}' } })}`,
                  `data: ${JSON.stringify({ type: "content_block_stop", index: 3 })}`,
                  `data: ${JSON.stringify({ type: "content_block_start", index: 4, content_block: { type: "tool_use", id: "c5", name: "read" } })}`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 4, delta: { type: "input_json_delta", partial_json: '{"tag":"5","delayMs":10}' } })}`,
                  `data: ${JSON.stringify({ type: "content_block_stop", index: 4 })}`,
                  `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 40 } })}`,
                  `data: ${JSON.stringify({ type: "message_stop" })}`
                ]
              }
            ])
          }
          return createMockSseResponse([
            `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Barrier verified." } })}`,
            `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 8 } })}`,
            `data: ${JSON.stringify({ type: "message_stop" })}`
          ])
        }

        const session = new ChatSession(
          endpoint,
          undefined,
          [],
          "cloud",
          undefined,
          [makeTracked("read", true, true), makeTracked("write", false, false)],
          tmpDir,
          undefined,
          {
            enableSubagents: false,
            decisionSettings: { enabled: false },
            loadSettingsPermissions: false
          }
        )

        const events = [
          ...(await Effect.runPromise(
            Stream.runCollect(
              session.streamTurn("Barrier E2E", {
                fetchImpl: mockFetch,
                onApprovalRequest: async () => "allow"
              })
            )
          ))
        ] as Array<ChatTurnEvent>

        // write3 must NEVER run speculatively before chunk 2 / Done arrives
        expect(write3StartedAt).toBeGreaterThanOrEqual(chunk2EmittedAt)
        expect(activeDuringWrite3).toBe(1)
        // Strict causal ordering around write3 barrier
        expect(startSeq.get("3")!).toBeGreaterThan(endSeq.get("1")!)
        expect(startSeq.get("3")!).toBeGreaterThan(endSeq.get("2")!)
        expect(startSeq.get("4")!).toBeGreaterThan(endSeq.get("3")!)
        expect(startSeq.get("5")!).toBeGreaterThan(endSeq.get("3")!)

        const resultIds = events
          .filter((e): e is Extract<ChatTurnEvent, { readonly _tag: "ToolCallResult" }> =>
            ChatTurnEvent.guards.ToolCallResult(e)
          )
          .map((e) => e.id)
        expect(resultIds).toEqual(["c1", "c2", "c3", "c4", "c5"])

        const toolMsgs = session.getHistory().filter((m) => m.role === "tool")
        expect(toolMsgs.map((m) => m.toolCallId)).toEqual(["c1", "c2", "c3", "c4", "c5"])
        expect(toolMsgs.map((m) => m.content)).toEqual(["out:1", "out:2", "out:3", "out:4", "out:5"])
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe("4. 3-level abort hierarchy, sibling non-cancellation & discard() recovery", () => {
    it("never cancels healthy parallel read-only siblings when one sibling returns ok:false or throws", async () => {
      const siblingAborted = new Map<string, boolean>()

      const executor = new StreamingToolExecutor<{ readonly id: string; readonly ok: boolean }>({
        maxConcurrency: 10,
        makeCancelledOutcome: ({ call }) => ({
          result: { id: call.id, ok: false }
        }),
        execute: async ({ call, signal }) => {
          if (call.id === "fail_ok_false") {
            await sleepMs(5)
            return { result: { id: call.id, ok: false } }
          }
          if (call.id === "fail_throw") {
            await sleepMs(5)
            throw new Error("boom")
          }
          await sleepMs(35)
          siblingAborted.set(call.id, signal.aborted)
          return { result: { id: call.id, ok: !signal.aborted } }
        }
      })

      executor.addTool({ id: "ok_1", name: "read", arguments: "{}" }, { concurrencySafe: true })
      executor.addTool({ id: "fail_ok_false", name: "read", arguments: "{}" }, { concurrencySafe: true })
      executor.addTool({ id: "fail_throw", name: "read", arguments: "{}" }, { concurrencySafe: true })
      executor.addTool({ id: "ok_2", name: "read", arguments: "{}" }, { concurrencySafe: true })

      const results: Array<{ readonly id: string; readonly ok: boolean }> = []
      for await (const entry of executor.getRemainingResults()) {
        results.push(entry.result)
      }

      expect(results).toEqual([
        { id: "ok_1", ok: true },
        { id: "fail_ok_false", ok: false },
        { id: "fail_throw", ok: false },
        { id: "ok_2", ok: true }
      ])
      expect(siblingAborted.get("ok_1")).toBe(false)
      expect(siblingAborted.get("ok_2")).toBe(false)
      expect(executor.isBatchAborted()).toBe(false)
    })

    it("enforces turnAbort -> batchAbort -> toolAbort hierarchy and cancels pending tools on permission denial / batchAbort", async () => {
      // 4a. Level-3 abortTool only aborts the targeted tool, leaving siblings untouched
      const seenAborted = new Map<string, boolean>()
      const level3Exec = new StreamingToolExecutor<{ readonly id: string; readonly aborted: boolean }>({
        maxConcurrency: 4,
        makeCancelledOutcome: ({ call }) => ({ result: { id: call.id, aborted: true } }),
        execute: async ({ call, signal }) => {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 40)
            signal.addEventListener("abort", () => {
              clearTimeout(timer)
              resolve()
            })
          })
          seenAborted.set(call.id, signal.aborted)
          return { result: { id: call.id, aborted: signal.aborted } }
        }
      })
      level3Exec.addTool({ id: "t_a", name: "read", arguments: "{}" }, { concurrencySafe: true })
      level3Exec.addTool({ id: "t_b", name: "read", arguments: "{}" }, { concurrencySafe: true })
      expect(level3Exec.abortTool("t_a", "single_cancel")).toBe(true)
      const level3Out: Array<{ readonly id: string; readonly aborted: boolean }> = []
      for await (const item of level3Exec.getRemainingResults()) {
        level3Out.push(item.result)
      }
      expect(level3Out).toEqual([
        { id: "t_a", aborted: true },
        { id: "t_b", aborted: false }
      ])
      expect(level3Exec.isBatchAborted()).toBe(false)

      // 4b. Level-2 cancelPending / abortBatch on user permission denial cancels remaining unstarted tools
      const startedTools: Array<string> = []
      const denyExec = new StreamingToolExecutor<{ readonly id: string; readonly status: string }>({
        maxConcurrency: 4,
        makeCancelledOutcome: ({ call, reason }) => ({
          result: { id: call.id, status: `cancelled:${reason}` }
        }),
        execute: async ({ call, abortBatch }) => {
          startedTools.push(call.id)
          if (call.id === "denied_write") {
            abortBatch("user_permission_denied")
            return { result: { id: call.id, status: "denied" } }
          }
          return { result: { id: call.id, status: "ok" } }
        }
      })
      denyExec.addTool({ id: "denied_write", name: "write", arguments: "{}" }, { concurrencySafe: false })
      denyExec.addTool({ id: "pending_read_1", name: "read", arguments: "{}" }, { concurrencySafe: true })
      denyExec.addTool({ id: "pending_write_2", name: "write", arguments: "{}" }, { concurrencySafe: false })

      const denyOut: Array<{ readonly id: string; readonly status: string }> = []
      for await (const item of denyExec.getRemainingResults()) {
        denyOut.push(item.result)
      }
      expect(startedTools).toEqual(["denied_write"])
      expect(denyOut).toEqual([
        { id: "denied_write", status: "denied" },
        { id: "pending_read_1", status: "cancelled:user_permission_denied" },
        { id: "pending_write_2", status: "cancelled:user_permission_denied" }
      ])

      // 4c. Level-1 turnAbort cascades into batchAbort and active toolAbort
      const turnCtrl = new AbortController()
      let toolSignalRef: AbortSignal | undefined
      const turnExec = new StreamingToolExecutor<{ readonly id: string; readonly aborted: boolean }>({
        maxConcurrency: 4,
        turnSignal: turnCtrl.signal,
        makeCancelledOutcome: ({ call }) => ({ result: { id: call.id, aborted: true } }),
        execute: async ({ call, signal }) => {
          toolSignalRef = signal
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 200)
            signal.addEventListener("abort", () => {
              clearTimeout(timer)
              resolve()
            })
          })
          return { result: { id: call.id, aborted: signal.aborted } }
        }
      })
      turnExec.addTool({ id: "t_turn", name: "read", arguments: "{}" }, { concurrencySafe: true })
      await sleepMs(10)
      turnCtrl.abort("user_interrupt")
      const turnOut: Array<{ readonly id: string; readonly aborted: boolean }> = []
      for await (const item of turnExec.getRemainingResults()) {
        turnOut.push(item.result)
      }
      expect(turnExec.getBatchSignal().aborted).toBe(true)
      expect(toolSignalRef?.aborted).toBe(true)
      expect(turnOut).toEqual([{ id: "t_turn", aborted: true }])
    })

    it("aborts in-flight speculative tool AbortSignal via discard() on mid-stream SSE failure and leaves session.history uncorrupted on retry", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p2-discard-"))
      try {
        const endpoint: ChatEndpoint = {
          provider: "anthropic",
          protocol: "anthropic",
          baseUrl: "https://api.anthropic.com",
          model: "claude-sonnet-4-5",
          apiKey: "test-key"
        }

        let slowToolStarted = false
        let slowToolAborted = false
        let slowToolSettledAt = 0
        let retryFetchStartedAt = 0
        let fetchAttempt = 0

        const readTool = makeFakeWorkspaceTool({
          name: "read",
          readOnly: true,
          concurrencySafe: true,
          onRun: async (rawArgs, signal) => {
            const parsed = JSON.parse(rawArgs || "{}") as { readonly tag?: string }
            if (parsed.tag === "aborted_attempt_1") {
              slowToolStarted = true
              await new Promise<void>((resolve) => {
                if (signal?.aborted) {
                  slowToolAborted = true
                  resolve()
                  return
                }
                const timer = setTimeout(resolve, 2_000)
                signal?.addEventListener(
                  "abort",
                  () => {
                    clearTimeout(timer)
                    slowToolAborted = true
                    resolve()
                  },
                  { once: true }
                )
              })
              // Simulate brief cleanup after abort before resolving so discard() must await us
              await sleepMs(10)
              slowToolSettledAt = performance.now()
              return { content: "aborted", preview: "aborted", ok: false }
            }
            return { content: "clean-retry-content", preview: "retry-ok", ok: true }
          }
        })

        const mockFetch: typeof fetch = async () => {
          fetchAttempt += 1
          if (fetchAttempt === 1) {
            return createChunkedSseResponse([
              {
                lines: [
                  `data: ${JSON.stringify({ type: "message_start", message: { id: "m_fail", model: endpoint.model, usage: { input_tokens: 10, output_tokens: 0 } } })}`,
                  `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_doomed_1", name: "read" } })}`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"tag":"aborted_attempt_1"}' } })}`,
                  `data: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`
                ]
              },
              {
                delayBeforeMs: 30,
                lines: [],
                errorAfter: new Error("ECONNRESET mid-stream")
              }
            ])
          }
          if (fetchAttempt === 2) {
            retryFetchStartedAt = performance.now()
            return createMockSseResponse([
              `data: ${JSON.stringify({ type: "message_start", message: { id: "m_ok", model: endpoint.model, usage: { input_tokens: 10, output_tokens: 0 } } })}`,
              `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_retry_1", name: "read" } })}`,
              `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"tag":"clean_attempt_2"}' } })}`,
              `data: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`,
              `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 15 } })}`,
              `data: ${JSON.stringify({ type: "message_stop" })}`
            ])
          }
          return createMockSseResponse([
            `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Recovered cleanly." } })}`,
            `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 8 } })}`,
            `data: ${JSON.stringify({ type: "message_stop" })}`
          ])
        }

        const session = new ChatSession(
          endpoint,
          undefined,
          [],
          "cloud",
          undefined,
          [readTool],
          tmpDir,
          undefined,
          { enableSubagents: false, decisionSettings: { enabled: false }, loadSettingsPermissions: false }
        )

        const events = [
          ...(await Effect.runPromise(
            Stream.runCollect(session.streamTurn("Retry after mid-stream SSE error", { fetchImpl: mockFetch }))
          ))
        ] as Array<ChatTurnEvent>

        expect(fetchAttempt).toBe(3)
        expect(slowToolStarted).toBe(true)
        expect(slowToolAborted).toBe(true)
        expect(slowToolSettledAt).toBeGreaterThan(0)
        expect(retryFetchStartedAt).toBeGreaterThanOrEqual(slowToolSettledAt)

        const doneEv = events.find((e): e is Extract<ChatTurnEvent, { readonly _tag: "Done" }> =>
          ChatTurnEvent.guards.Done(e)
        )
        expect(doneEv?.text).toBe("Recovered cleanly.")

        // History must contain ZERO traces of doomed attempt 1 (`toolu_doomed_1`)
        const history = session.getHistory()
        const serializedHistory = JSON.stringify(history)
        expect(serializedHistory).not.toContain("toolu_doomed_1")
        expect(serializedHistory).not.toContain("aborted_attempt_1")
        expect(history.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"])
        expect(history[1]?.toolCalls?.map((tc) => tc.id)).toEqual(["toolu_retry_1"])
        expect(history[2]?.toolCallId).toBe("toolu_retry_1")
        expect(history[2]?.content).toBe("clean-retry-content")
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe("5. @anomaly/tear property-based concurrency & barrier invariants", () => {
    const toolSpecGen = gen.record({
      kind: gen.constantFrom("readOnly" as const, "mutating" as const, "failing" as const),
      delayMs: gen.int({ min: 0, max: 12 })
    })

    propTest(
      "preserves exact arrival order, strict mutating barriers, maxConcurrency cap, and sibling failure isolation for every generated schedule",
      property(
        gen.array(toolSpecGen, { minLength: 1, maxLength: 10 }),
        gen.int({ min: 1, max: 4 }),
        async (specs, maxConcurrency, cx) => {
          const hasMutating = specs.some((s) => s.kind === "mutating")
          const hasFailing = specs.some((s) => s.kind === "failing")
          cx.collect(
            hasMutating && hasFailing
              ? "mixed-mutating-and-failing"
              : hasMutating
                ? "mutating-only"
                : hasFailing
                  ? "failing-only"
                  : "read-only"
          )

          let active = 0
          let peakActive = 0
          let seq = 0
          const startSeq = new Array<number>(specs.length).fill(-1)
          const endSeq = new Array<number>(specs.length).fill(-1)
          const mutatingSawExclusive = new Array<boolean>(specs.length).fill(true)
          const observedAborted = new Array<boolean>(specs.length).fill(false)

          const executor = new StreamingToolExecutor<{
            readonly idx: number
            readonly ok: boolean
          }>({
            maxConcurrency,
            makeCancelledOutcome: ({ index }) => ({
              result: { idx: index, ok: false }
            }),
            execute: async ({ index, signal }) => {
              const spec = specs[index]!
              active += 1
              if (active > peakActive) peakActive = active
              startSeq[index] = ++seq
              if (spec.kind === "mutating" && active !== 1) {
                mutatingSawExclusive[index] = false
              }
              if (spec.delayMs > 0) {
                await sleepMs(spec.delayMs)
              } else {
                await Promise.resolve()
              }
              if (spec.kind === "mutating" && active !== 1) {
                mutatingSawExclusive[index] = false
              }
              observedAborted[index] = signal.aborted
              endSeq[index] = ++seq
              active -= 1
              return {
                result: {
                  idx: index,
                  ok: spec.kind !== "failing" && !signal.aborted
                }
              }
            }
          })

          for (let i = 0; i < specs.length; i += 1) {
            const spec = specs[i]!
            executor.addTool(
              { id: `call_${i}`, name: spec.kind === "mutating" ? "write" : "read", arguments: "{}" },
              { concurrencySafe: spec.kind !== "mutating" }
            )
          }

          const emittedIndices: Array<number> = []
          const emittedOk: Array<boolean> = []
          for await (const finished of executor.getRemainingResults()) {
            emittedIndices.push(finished.result.idx)
            emittedOk.push(finished.result.ok)
          }

          // (a) Exact arrival-order output preservation
          expect(emittedIndices).toEqual(specs.map((_, i) => i))

          // (b) Zero overlap across any mutating barrier
          for (let m = 0; m < specs.length; m += 1) {
            if (specs[m]!.kind !== "mutating") continue
            expect(mutatingSawExclusive[m]).toBe(true)
            for (let prior = 0; prior < m; prior += 1) {
              expect(endSeq[prior]!).toBeLessThan(startSeq[m]!)
            }
            for (let after = m + 1; after < specs.length; after += 1) {
              expect(startSeq[after]!).toBeGreaterThan(endSeq[m]!)
            }
          }

          // (c) Concurrency never exceeds maxConcurrency
          expect(peakActive).toBeLessThanOrEqual(maxConcurrency)
          expect(executor.maxObservedConcurrency()).toBeLessThanOrEqual(maxConcurrency)

          // (d) Sibling failures never cancel healthy siblings
          expect(executor.isBatchAborted()).toBe(false)
          for (let i = 0; i < specs.length; i += 1) {
            expect(observedAborted[i]).toBe(false)
            expect(emittedOk[i]).toBe(specs[i]!.kind !== "failing")
          }
        }
      )
    )
  })
})
