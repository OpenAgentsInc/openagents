import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { isCloudFeatureEnabled } from "../src/features.ts"
import { repairToolPairInvariants } from "../src/chat/compaction.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  INTERRUPTED_TOOL_RESULT_CONTENT,
  USER_INTERRUPTED_TURN_NOTE,
  buildAbortedTurnHistoryCommit,
  buildSessionRetryOptions,
  createBackgroundRetryOptions,
  isLocalPsionicProviderName,
  parseNonStreamingCompletionResponse,
  parseSseDataPayload,
  requestNonStreamingChatTurn,
  resolveLocalPsionicFallbackEndpoints,
  streamChatTurn,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type ChatTurnEvent,
  type ProviderRetryNotice
} from "../src/chat/provider.ts"

function createMockSseResponse(lines: ReadonlyArray<string>): Response {
  const payload = `${lines.join("\n\n")}\n\n`
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload))
        controller.close()
      }
    }),
    {
      status: 200,
      headers: { "content-type": "text/event-stream" }
    }
  )
}

const pq4aEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const inklingEndpoint: ChatEndpoint = {
  provider: "psionic-inkling",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:18794/v1",
  model: "local/psionic-inkling-2-mini"
}

describe("Wave 1A — Local Psionic Failover, SSE 529 Fallback, 0-Retry Cap & Aborted-Turn Commit (R2-01)", () => {
  it("resolves only live local Psionic loopback fallback endpoints (zero cloud/BYOK/Ollama/LM Studio)", () => {
    expect(isLocalPsionicProviderName("psionic-pq4a")).toBe(true)
    expect(isLocalPsionicProviderName("psionic-inkling")).toBe(true)
    expect(isLocalPsionicProviderName("local")).toBe(true)
    expect(isLocalPsionicProviderName("ollama")).toBe(false)
    expect(isLocalPsionicProviderName("lmstudio")).toBe(false)
    expect(isLocalPsionicProviderName("openagents")).toBe(false)
    expect(isLocalPsionicProviderName("openai")).toBe(false)

    const catalog: ReadonlyArray<AvailableModelOption> = [
      {
        id: "local/pq4a",
        label: "PQ4A",
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        status: "live"
      },
      {
        id: "llama3.3",
        label: "Ollama",
        provider: "ollama",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:11434/v1",
        status: "live"
      },
      {
        id: "lm-studio-qwen",
        label: "LM Studio",
        provider: "lmstudio",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:1234/v1",
        status: "live"
      },
      {
        id: "remote-hack",
        label: "Remote Fake Psionic",
        provider: "psionic-qwen4",
        protocol: "openai",
        baseUrl: "https://remote.example.com/v1",
        status: "live"
      },
      {
        id: "local/psionic-inkling-2-mini",
        label: "Inkling 2 Mini",
        provider: "psionic-inkling",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18794/v1",
        status: "live"
      },
      {
        id: "local/psionic-ergo",
        label: "Ergo",
        provider: "psionic-ergo",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8091/v1",
        status: "live"
      },
      {
        id: "local/psionic-unbooted",
        label: "Installed Only",
        provider: "psionic-qwen4",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8090/v1",
        status: "local-installed"
      }
    ]

    const fallbacks = resolveLocalPsionicFallbackEndpoints(pq4aEndpoint, catalog)
    expect(fallbacks.map((e) => `${e.provider}@${e.baseUrl}`)).toEqual([
      "psionic-inkling@http://127.0.0.1:18794/v1",
      "psionic-ergo@http://127.0.0.1:8091/v1"
    ])

    const explicitOrdered = resolveLocalPsionicFallbackEndpoints(pq4aEndpoint, catalog, {
      explicitFallbackModel: "ergo",
      maxFallbacks: 2
    })
    expect(explicitOrdered.map((e) => e.provider)).toEqual(["psionic-ergo", "psionic-inkling"])

    const sessionRetry = buildSessionRetryOptions({
      primaryEndpoint: pq4aEndpoint,
      catalog
    })
    expect(sessionRetry.fallbackEndpoints?.map((e) => e.model)).toEqual([
      "local/psionic-inkling-2-mini",
      "local/psionic-ergo"
    ])
    expect(sessionRetry.nonStreamingFallbackOnOverload).toBe(true)
  })

  it.skipIf(isCloudFeatureEnabled())(
    "blocks non-loopback fallbackEndpoints fail-closed with 0 network calls in local profile",
    async () => {
      let calls = 0
      const spyFetch: typeof fetch = async () => {
        calls += 1
        return new Response("", { status: 200 })
      }
      const badFallback: ChatEndpoint = {
        provider: "psionic-qwen4",
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o"
      }

      const exit = await Effect.runPromiseExit(
        Stream.runCollect(
          streamChatTurn(pq4aEndpoint, [{ role: "user", content: "hi" }], {
            fetchImpl: spyFetch,
            retry: { fallbackEndpoints: [badFallback] }
          })
        )
      )
      expect(exit._tag).toBe("Failure")
      expect(calls).toBe(0)
      expect(() =>
        buildSessionRetryOptions({
          primaryEndpoint: pq4aEndpoint,
          explicitFallbackEndpoints: [badFallback]
        })
      ).toThrow(/loopback/i)
    }
  )

  it("fails over across local Psionic endpoints on ECONNREFUSED network errors and consecutive 529s", async () => {
    const visitedUrls: Array<string> = []
    const notices: Array<ProviderRetryNotice> = []

    const networkFailoverFetch: typeof fetch = async (input) => {
      const url = String(input)
      visitedUrls.push(url)
      if (url.includes(":8093")) {
        throw new Error("connect ECONNREFUSED 127.0.0.1:8093")
      }
      return createMockSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Served by Inkling" }, finish_reason: "stop" }] })}`,
        "data: [DONE]"
      ])
    }

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(pq4aEndpoint, [{ role: "user", content: "hello" }], {
            fetchImpl: networkFailoverFetch,
            retry: {
              maxRetries: 3,
              baseDelayMs: 1,
              maxDelayMs: 5,
              fallbackEndpoints: [inklingEndpoint],
              onRetry: (n) => notices.push(n)
            }
          })
        )
      )
    ) as Array<ChatTurnEvent>

    expect(visitedUrls).toEqual([
      "http://127.0.0.1:8093/v1/chat/completions",
      "http://127.0.0.1:8093/v1/chat/completions",
      "http://127.0.0.1:18794/v1/chat/completions"
    ])
    expect(notices.some((n) => n.switchedEndpoint === true && n.model === inklingEndpoint.model)).toBe(true)
    expect(events.some((e) => e._tag === "Done" && e.text === "Served by Inkling")).toBe(true)
  })

  it("recovers from mid-stream SSE 529 overload via non-streaming JSON fallback", async () => {
    const parsedAnthropicErr = parseSseDataPayload(
      "anthropic",
      JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })
    )
    expect(parsedAnthropicErr?.streamError?.overloaded).toBe(true)
    expect(parsedAnthropicErr?.streamError?.status).toBe(529)

    const parsedOpenAiErr = parseSseDataPayload(
      "openai",
      JSON.stringify({ error: { message: "Server overloaded", code: 529 } })
    )
    expect(parsedOpenAiErr?.streamError?.overloaded).toBe(true)
    expect(parsedOpenAiErr?.streamError?.status).toBe(529)

    const seenStreamFlags: Array<boolean> = []
    const midStream529Fetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean }
      seenStreamFlags.push(Boolean(body.stream))
      if (body.stream) {
        return createMockSseResponse([
          `data: ${JSON.stringify({ error: { message: "Overloaded", type: "overloaded_error", code: 529 } })}`
        ])
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: "<think>checking</think>Non-stream recovery OK",
                tool_calls: [
                  {
                    id: "call_ns_1",
                    type: "function",
                    function: { name: "read", arguments: '{"filePath":"README.md"}' }
                  }
                ]
              }
            }
          ],
          usage: { prompt_tokens: 120, completion_tokens: 24, prompt_tokens_details: { cached_tokens: 80 } }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(pq4aEndpoint, [{ role: "user", content: "status" }], {
            fetchImpl: midStream529Fetch,
            retry: { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 5 }
          })
        )
      )
    ) as Array<ChatTurnEvent>

    expect(seenStreamFlags).toEqual([true, false])
    expect(
      events.some(
        (e) =>
          e._tag === "SystemOneNotice" &&
          e.component === "provider_retry" &&
          e.fallback === true
      )
    ).toBe(true)
    expect(events.some((e) => e._tag === "ReasoningDelta" && e.text === "checking")).toBe(true)
    expect(events.some((e) => e._tag === "Delta" && e.text === "Non-stream recovery OK")).toBe(true)
    expect(events.some((e) => e._tag === "ToolCallReady" && e.call.id === "call_ns_1")).toBe(true)
    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag === "Done" && done.usage?.cachedInputTokens).toBe(80)
  })

  it("supports direct requestNonStreamingChatTurn and terminal HTTP 529 non-streaming fallback", async () => {
    if (isCloudFeatureEnabled()) {
      const parsedAnthropic = parseNonStreamingCompletionResponse(
        "anthropic",
        {
          content: [
            { type: "thinking", thinking: "plan", signature: "sig_1" },
            { type: "text", text: "Answer" },
            { type: "tool_use", id: "tu_1", name: "glob", input: { pattern: "*.ts" } }
          ],
          stop_reason: "tool_use",
          usage: { input_tokens: 50, output_tokens: 15, cache_read_input_tokens: 20 }
        },
        "claude-sonnet"
      )
      expect(parsedAnthropic?.text).toBe("Answer")
      expect(parsedAnthropic?.reasoning).toBe("plan")
      expect(parsedAnthropic?.toolCalls).toHaveLength(1)
      expect(parsedAnthropic?.usage).toEqual({
        inputTokens: 70,
        outputTokens: 15,
        cachedInputTokens: 20
      })
    } else {
      expect(() =>
        parseNonStreamingCompletionResponse("anthropic", { content: [] }, "claude-sonnet")
      ).toThrow(/not included in Psionic Code v0\.2/)
    }

    const streamFlags: Array<boolean> = []
    const http529Fetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean }
      streamFlags.push(Boolean(body.stream))
      if (body.stream) {
        return new Response("overloaded", { status: 529 })
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "HTTP 529 recovered" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const direct = await Effect.runPromise(
      requestNonStreamingChatTurn(pq4aEndpoint, [{ role: "user", content: "ping" }], {
        fetchImpl: http529Fetch
      })
    )
    expect(direct.text).toBe("HTTP 529 recovered")

    streamFlags.length = 0
    const recoveredEvents = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(pq4aEndpoint, [{ role: "user", content: "ping" }], {
            fetchImpl: http529Fetch,
            retry: {
              maxRetries: 0,
              nonStreamingFallbackOnOverload: true
            }
          })
        )
      )
    ) as Array<ChatTurnEvent>
    expect(streamFlags).toEqual([true, false])
    expect(recoveredEvents.some((e) => e._tag === "Done" && e.text === "HTTP 529 recovered")).toBe(true)
  })

  it("caps background side-inference calls at 0 retries to eliminate 529 retry amplification", async () => {
    expect(BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS.maxRetries).toBe(0)
    expect(BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS.fallbackEndpoints).toEqual([])
    expect(BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS.nonStreamingFallbackOnOverload).toBe(false)

    const defaultBg = createBackgroundRetryOptions()
    expect(defaultBg.maxRetries).toBe(0)
    expect(createBackgroundRetryOptions({ allowSingleRetry: true }).maxRetries).toBe(1)

    let attempts = 0
    const exit = await Effect.runPromiseExit(
      Stream.runCollect(
        streamChatTurn(pq4aEndpoint, [{ role: "user", content: "summarize" }], {
          fetchImpl: async () => {
            attempts += 1
            return new Response("overloaded", { status: 529 })
          },
          retry: BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS
        })
      )
    )
    expect(exit._tag).toBe("Failure")
    expect(attempts).toBe(1)
  })

  it("commits partial aborted turns with synthetic interrupted tool_result blocks matching strict pairing invariants", () => {
    const turnEntries: ReadonlyArray<ChatMessage> = [
      { role: "system", content: "should be stripped" },
      { role: "user", content: "Inspect a.ts and b.ts" },
      {
        role: "assistant",
        content: "Reading a.ts first",
        toolCalls: [{ id: "tc_1", name: "read", arguments: '{"filePath":"a.ts"}' }]
      },
      { role: "tool", toolCallId: "tc_1", toolName: "read", content: "export const a = 1" },
      {
        role: "assistant",
        content: "Now reading b.ts and c.ts",
        toolCalls: [
          { id: "tc_2", name: "read", arguments: '{"filePath":"b.ts"}' },
          { id: "tc_3", name: "bash", arguments: '{"command":"sleep 60"}' }
        ]
      },
      // Suppose tc_2 finished before abort, tc_3 was cancelled mid-flight
      { role: "tool", toolCallId: "tc_2", toolName: "read", content: "export const b = 2" }
    ]

    const committed = buildAbortedTurnHistoryCommit({ turnEntries })
    expect(committed.preservedToolResultCount).toBe(2)
    expect(committed.synthesizedToolCallIds).toEqual(["tc_3"])
    expect(committed.committedMessages.some((m) => m.role === "system")).toBe(false)

    const synth = committed.committedMessages[committed.committedMessages.length - 1]
    expect(synth).toEqual({
      role: "tool",
      toolCallId: "tc_3",
      toolName: "bash",
      content: INTERRUPTED_TOOL_RESULT_CONTENT
    })

    // Must be a fixed point of strict API tool-pair repair (0 messages dropped)
    const repaired = repairToolPairInvariants(committed.committedMessages)
    expect(repaired).toEqual(committed.committedMessages)

    // Partial dangling tool calls passed separately (stream aborted before pushing assistant msg)
    const partialCommit = buildAbortedTurnHistoryCommit({
      turnEntries: [{ role: "user", content: "Run tests" }],
      partialAssistantText: "Starting test suite...",
      partialAssistantReasoning: "need to run vitest",
      partialToolCalls: [
        { id: "tc_abort_1", name: "bash", arguments: '{"command":"pnpm test"}' },
        { id: "tc_abort_2", name: "read", arguments: '{"filePath":"package.json"}' }
      ]
    })
    expect(partialCommit.preservedPartialAssistant).toBe(true)
    expect(partialCommit.synthesizedToolCallIds).toEqual(["tc_abort_1", "tc_abort_2"])
    expect(partialCommit.committedMessages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "tool"
    ])
    expect(repairToolPairInvariants(partialCommit.committedMessages)).toEqual(
      partialCommit.committedMessages
    )

    // Aborted before any assistant token with user interrupt note
    const earlyAbort = buildAbortedTurnHistoryCommit({
      turnEntries: [{ role: "user", content: "Hello" }],
      includeUserInterruptNote: true
    })
    expect(earlyAbort.committedMessages).toEqual([
      { role: "user", content: "Hello" },
      { role: "assistant", content: USER_INTERRUPTED_TURN_NOTE }
    ])
  })
})
