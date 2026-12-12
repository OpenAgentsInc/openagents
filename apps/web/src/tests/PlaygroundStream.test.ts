import { describe, expect, it } from "vitest"
import { Effect, Stream } from "effect"
import {
  parsePlaygroundSseLine,
  streamLivePlaygroundCompletion,
  type LivePlaygroundStreamEvent
} from "../client/lib/playgroundStream.ts"

describe("playgroundStream", () => {
  it("parses Psionic Qwen 4 reasoning_content, content, usage, and [DONE] SSE lines", () => {
    expect(parsePlaygroundSseLine("")).toBeNull()
    expect(parsePlaygroundSseLine(": keepalive")).toBeNull()
    expect(parsePlaygroundSseLine("data: [DONE]")).toEqual({ done: true })

    const think = parsePlaygroundSseLine(
      'data: {"id":"c1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"reasoning_content":"Step 1."}}]}'
    )
    expect(think).toEqual({ model: "qwen4-35b-a3b", reasoning: "Step 1." })

    const answer = parsePlaygroundSseLine(
      'data: {"id":"c1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"content":"Hello!"}}],"usage":{"prompt_tokens":12,"completion_tokens":4}}'
    )
    expect(answer).toEqual({
      model: "qwen4-35b-a3b",
      content: "Hello!",
      promptTokens: 12,
      completionTokens: 4
    })
  })

  it("streams live SSE deltas and Confidential TEE headers from /api/v1/chat/completions", async () => {
    const encoder = new TextEncoder()
    const sseChunks = [
      'data: {"id":"1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"reasoning_content":"Think"}}]}\n\n',
      'data: {"id":"1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"content":"Hello "}}]}\n\n',
      'data: {"id":"1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"content":"world"}}],"usage":{"prompt_tokens":8,"completion_tokens":6}}\n\n',
      "data: [DONE]\n\n"
    ]

    let capturedBody: Record<string, unknown> | null = null
    let capturedHeaders: Record<string, string> = {}
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of sseChunks) {
            controller.enqueue(encoder.encode(chunk))
          }
          controller.close()
        }
      })
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "x-oa-backend": "oa-conf-h100-us-1",
          "x-openagents-tee": "tdx+h100-cc",
          "x-openagents-served-tier": "tee",
          "x-oa-playground-zdr": "1"
        }
      })
    }

    const events = await Effect.runPromise(
      Stream.runCollect(
        streamLivePlaygroundCompletion({
          model: "confidential/psionic-qwen4",
          reasoningEffort: "high",
          maxTokens: 4096,
          messages: [
            { role: "system", content: "Be concise." },
            { role: "user", content: "Say hello." }
          ],
          fetchImpl: mockFetch
        })
      )
    )

    expect(capturedHeaders["x-oa-playground-zdr"]).toBe("1")
    expect(capturedHeaders["x-openagents-zdr"]).toBe("1")
    expect(capturedBody).toMatchObject({
      model: "confidential/psionic-qwen4",
      reasoning_effort: "high",
      max_tokens: 4096,
      stream: true,
      store: false,
      zdr: true,
      cache_prompt: false
    })

    const arr = Array.from(events) as ReadonlyArray<LivePlaygroundStreamEvent>
    expect(arr[0]).toEqual({
      _tag: "Headers",
      backendId: "oa-conf-h100-us-1",
      tee: true
    })
    const reasoning = arr
      .filter((e): e is Extract<LivePlaygroundStreamEvent, { _tag: "Delta" }> => e._tag === "Delta")
      .map((e) => e.reasoning ?? "")
      .join("")
    const content = arr
      .filter((e): e is Extract<LivePlaygroundStreamEvent, { _tag: "Delta" }> => e._tag === "Delta")
      .map((e) => e.content ?? "")
      .join("")
    expect(reasoning).toBe("Think")
    expect(content).toBe("Hello world")

    const done = arr.find((e) => e._tag === "Done")
    expect(done?._tag).toBe("Done")
    if (done?._tag === "Done") {
      expect(done.tee).toBe(true)
      expect(done.backendId).toBe("oa-conf-h100-us-1")
      expect(done.completionTokens).toBe(6)
    }
  })

  it("maps HTTP 401 and 402 responses to structured error events with action links", async () => {
    const runWithStatus = async (status: number, body: object) => {
      const mockFetch: typeof fetch = async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" }
        })
      const events = await Effect.runPromise(
        Stream.runCollect(
          streamLivePlaygroundCompletion({
            model: "confidential/psionic-qwen4",
            messages: [{ role: "user", content: "hi" }],
            fetchImpl: mockFetch
          })
        )
      )
      return Array.from(events)
    }

    const unauth = await runWithStatus(401, { error: "Unauthorized", code: "unauthenticated" })
    expect(unauth).toEqual([
      {
        _tag: "Failed",
        status: 401,
        code: "unauthenticated",
        message: "Log in to run live model inference.",
        actionLabel: "Log in",
        actionHref: "/login"
      }
    ])

    const depleted = await runWithStatus(402, {
      error: "Your OpenAgents credit balance is $0.00.",
      code: "credits_exhausted_or_expired"
    })
    expect(depleted).toEqual([
      {
        _tag: "Failed",
        status: 402,
        code: "credits_exhausted_or_expired",
        message: "Your OpenAgents credit balance is $0.00.",
        actionLabel: "Add credits",
        actionHref: "/settings/billing"
      }
    ])
  })
})
