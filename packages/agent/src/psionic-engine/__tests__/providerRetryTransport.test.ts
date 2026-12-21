import { describe, expect, it } from "vitest"
import {
  ChatProviderError,
  type ChatEndpoint,
  type ChatMessage,
  type ChatTurnEvent
} from "../providers/chatProviderTypesAndProbes.ts"
import {
  openProviderStreamingResponse,
  resolvePreHeaderTimeoutMs
} from "../providers/providerRetryTransport.ts"
import { LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER } from "../providers/providerRuntimeService.ts"

const CLOUD_CARBON_ENDPOINT: ChatEndpoint = {
  provider: "openagents",
  baseUrl: "https://openagents.com/api/v1",
  model: "google/gemini-4-carbon",
  apiKey: "oa_live_test_token",
  protocol: "openai"
}

const CLOUD_FALLBACK_ENDPOINT: ChatEndpoint = {
  provider: "openagents",
  baseUrl: "https://openagents.com/api/v1",
  model: "google/gemini-4-neon",
  apiKey: "oa_live_test_token",
  protocol: "openai"
}

const SAMPLE_MESSAGES: ReadonlyArray<ChatMessage> = [
  { role: "user", content: "Synthesize the Zealot training plan." }
]

const CLOUD_TEST_ADAPTER = {
  ...LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  cloud: {
    ...LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER.cloud,
    cloudEnabled: true,
    resolveCloudOpenAiReasoningEffort: (
      _baseUrl: string,
      _isDeepSeek: boolean,
      effort?: string | undefined
    ) => effort as any
  },
  isForbiddenCloudEndpointUrl: () => false
}

const makeHangingFetchUntilAbort = (): {
  readonly fetchImpl: typeof fetch
  readonly calls: Array<{ readonly url: string; readonly model: string; aborted: boolean }>
} => {
  const calls: Array<{ readonly url: string; readonly model: string; aborted: boolean }> = []
  const fetchImpl: typeof fetch = (async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const parsedBody = JSON.parse(String(init?.body ?? "{}")) as { model?: string }
    const rec = { url, model: parsedBody.model ?? "", aborted: false }
    calls.push(rec)
    return await new Promise<Response>((_resolve, reject) => {
      const sig = init?.signal
      if (sig?.aborted) {
        rec.aborted = true
        reject(new DOMException("The operation was aborted.", "AbortError"))
        return
      }
      sig?.addEventListener(
        "abort",
        () => {
          rec.aborted = true
          reject(new DOMException("The operation was aborted.", "AbortError"))
        },
        { once: true }
      )
    })
  }) as typeof fetch
  return { fetchImpl, calls }
}

describe("providerRetryTransport (#14996)", () => {
  it("scales pre-response-header timeout by reasoningEffort and prompt byte size while honoring explicit overrides", () => {
    expect(
      resolvePreHeaderTimeoutMs({ reasoningEffort: "off", serializedBodyBytes: 1_000 })
    ).toBe(15_000)
    expect(
      resolvePreHeaderTimeoutMs({ reasoningEffort: "low", serializedBodyBytes: 1_000 })
    ).toBe(15_000)
    expect(
      resolvePreHeaderTimeoutMs({ reasoningEffort: "medium", serializedBodyBytes: 1_000 })
    ).toBe(45_000)
    expect(
      resolvePreHeaderTimeoutMs({ reasoningEffort: "high", serializedBodyBytes: 1_000 })
    ).toBe(90_000)
    expect(
      resolvePreHeaderTimeoutMs({ reasoningEffort: "xhigh", serializedBodyBytes: 1_000 })
    ).toBe(120_000)

    // ~409k tokens (~1.64 MB JSON payload, matching ses_13da365565e5) at xhigh -> 120s + 60s = 180s
    expect(
      resolvePreHeaderTimeoutMs({
        reasoningEffort: "xhigh",
        serializedBodyBytes: 1_640_000
      })
    ).toBe(180_000)

    // Explicit headerTimeoutMs override (e.g. PSIONIC_API_TIMEOUT_MS) wins
    expect(
      resolvePreHeaderTimeoutMs({
        reasoningEffort: "xhigh",
        serializedBodyBytes: 1_640_000,
        configuredHeaderTimeoutMs: 240_000
      })
    ).toBe(240_000)
  })

  it("surfaces explicit 504 response-header timeout diagnostic instead of raw 'The operation was aborted.' when pre-header retries exhaust", async () => {
    const { fetchImpl, calls } = makeHangingFetchUntilAbort()
    const events: Array<ChatTurnEvent> = []
    const outerAbort = new AbortController()

    const gen = openProviderStreamingResponse({
      initialEndpoint: CLOUD_CARBON_ENDPOINT,
      messages: SAMPLE_MESSAGES,
      tools: [],
      toolChoice: undefined,
      reasoningEffort: "xhigh",
      workspaceSnippets: undefined,
      signal: outerAbort.signal,
      fetchImpl,
      retryOptions: {
        headerTimeoutMs: 25,
        baseDelayMs: 5,
        maxDelayMs: 20,
        forceHeaderGuard: true
      },
      extraSpecOptions: { runtimeAdapter: CLOUD_TEST_ADAPTER }
    })

    let caught: unknown
    try {
      while (true) {
        const step = await gen.next()
        if (step.done) break
        events.push(step.value)
      }
    } catch (err) {
      caught = err
    }

    expect(calls).toHaveLength(3)
    expect(calls.every((c) => c.aborted)).toBe(true)
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      _tag: "SystemOneNotice",
      component: "provider_retry",
      summary: "Upstream connection stalled before response headers; reconnecting (1/2)…",
      latencyMs: 5
    })
    expect(events[1]).toMatchObject({
      _tag: "SystemOneNotice",
      component: "provider_retry",
      summary: "Upstream connection stalled before response headers; reconnecting (2/2)…",
      latencyMs: 10
    })

    expect(caught).toBeInstanceOf(ChatProviderError)
    const providerErr = caught as ChatProviderError
    expect(providerErr.status).toBe(504)
    expect(providerErr.message).toContain(
      "Timed out waiting for response headers after 3 attempts (25ms/attempt, 75ms total)"
    )
    expect(providerErr.message).toContain(
      "(google/gemini-4-carbon @ https://openagents.com/api/v1/chat/completions)"
    )
    expect(providerErr.message).not.toContain("The operation was aborted.")
  })

  it("fails over to fallbackEndpoints when primary stalls before response headers across all attempts", async () => {
    const modelsCalled: Array<string> = []
    const fetchImpl: typeof fetch = (async (_input, init) => {
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as { model?: string }
      const model = parsedBody.model ?? ""
      modelsCalled.push(model)
      if (model === "google/gemini-4-carbon") {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("The operation was aborted.", "AbortError")),
            { once: true }
          )
        })
      }
      return new Response("data: [DONE]\n\n", {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }) as typeof fetch

    const notices: Array<string> = []
    const gen = openProviderStreamingResponse({
      initialEndpoint: CLOUD_CARBON_ENDPOINT,
      messages: SAMPLE_MESSAGES,
      tools: [],
      toolChoice: undefined,
      reasoningEffort: "xhigh",
      workspaceSnippets: undefined,
      signal: new AbortController().signal,
      fetchImpl,
      retryOptions: {
        headerTimeoutMs: 20,
        baseDelayMs: 2,
        maxDelayMs: 10,
        forceHeaderGuard: true,
        fallbackEndpoints: [CLOUD_FALLBACK_ENDPOINT]
      },
      extraSpecOptions: { runtimeAdapter: CLOUD_TEST_ADAPTER }
    })

    let outcome: Awaited<ReturnType<typeof gen.next>>
    while (true) {
      outcome = await gen.next()
      if (outcome.done) break
      if (outcome.value._tag === "SystemOneNotice") {
        notices.push(outcome.value.summary)
      }
    }

    expect(modelsCalled).toEqual([
      "google/gemini-4-carbon",
      "google/gemini-4-carbon",
      "google/gemini-4-carbon",
      "google/gemini-4-neon"
    ])
    expect(notices).toContain(
      "Timed out waiting for response headers; failing over to fallback model google/gemini-4-neon"
    )
    expect(outcome.value.completedEarly).toBe(false)
    if (!outcome.value.completedEarly) {
      expect(outcome.value.endpoint.model).toBe("google/gemini-4-neon")
      outcome.value.clearIdleTimer()
      await outcome.value.response.body?.cancel()
    }
  })

  it("propagates caller cancellation immediately without pre-header stall retries", async () => {
    const { fetchImpl, calls } = makeHangingFetchUntilAbort()
    const callerAbort = new AbortController()
    setTimeout(() => callerAbort.abort(), 15)

    const gen = openProviderStreamingResponse({
      initialEndpoint: CLOUD_CARBON_ENDPOINT,
      messages: SAMPLE_MESSAGES,
      tools: [],
      toolChoice: undefined,
      reasoningEffort: "xhigh",
      workspaceSnippets: undefined,
      signal: callerAbort.signal,
      fetchImpl,
      retryOptions: {
        headerTimeoutMs: 5_000,
        forceHeaderGuard: true
      },
      extraSpecOptions: { runtimeAdapter: CLOUD_TEST_ADAPTER }
    })

    await expect(gen.next()).rejects.toThrow(/The operation was aborted\./)
    expect(calls).toHaveLength(1)
  })
})
