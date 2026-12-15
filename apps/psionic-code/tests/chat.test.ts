import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  parseSseDataPayload,
  resolveChatEndpoint,
  type ChatEndpoint,
  type ChatTurnEvent
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { parseCliArgs } from "../src/cli.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"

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

describe("Layer 2 — SSE Parser & Provider Resolution", () => {
  it("parses OpenAI-compatible and Anthropic SSE payloads", () => {
    expect(parseSseDataPayload("openai", '{"choices":[{"delta":{"content":"hello"}}]}')).toEqual({
      delta: "hello",
      reasoningDelta: undefined,
      usage: undefined
    })

    expect(
      parseSseDataPayload(
        "openai",
        '{"choices":[{"delta":{"reasoning_content":"step 1"}}],"usage":{"prompt_tokens":10,"completion_tokens":4}}'
      )
    ).toEqual({
      delta: undefined,
      reasoningDelta: "step 1",
      usage: { inputTokens: 10, outputTokens: 4 }
    })

    expect(parseSseDataPayload("openai", "[DONE]")).toEqual({ done: true })

    expect(
      parseSseDataPayload(
        "anthropic",
        '{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}'
      )
    ).toEqual({ delta: "hi" })
  })

  it("resolves explicit base-url and probes /v1/models", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith("/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "psionic-qwen4" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response("not found", { status: 404 })
    }

    const endpoint = await Effect.runPromise(
      resolveChatEndpoint({
        baseUrl: "http://127.0.0.1:8090",
        env: {},
        fetchImpl: mockFetch
      })
    )

    expect(endpoint).toEqual({
      provider: "psionic",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8090/v1",
      model: "psionic-qwen4"
    })
  })
})

describe("Layer 2 — ChatSession Streaming & Slash Commands", () => {
  it("streams a turn, updates history and usage, and handles slash commands", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8090/v1",
      model: "clef:latest"
    }
    const session = new ChatSession(endpoint)

    const mockFetch: typeof fetch = async () =>
      createMockSseResponse([
        'data: {"choices":[{"delta":{"content":"Hello "}}]}',
        'data: {"choices":[{"delta":{"content":"Psionic!"}}],"usage":{"prompt_tokens":12,"completion_tokens":5}}',
        "data: [DONE]"
      ])

    const events: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      session.streamTurn("hi", { fetchImpl: mockFetch }).pipe(
        Stream.runForEach((e) =>
          Effect.sync(() => {
            events.push(e)
          })
        )
      )
    )

    expect(events.map((e) => e._tag)).toEqual(["Delta", "Delta", "Done"])
    expect(session.getHistory()).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "Hello Psionic!" }
    ])
    expect(session.getStats()).toEqual({
      turns: 1,
      totalInputTokens: 12,
      totalOutputTokens: 5
    })

    expect(session.handleInput("/model clef-flash:latest")).toEqual({
      kind: "output",
      text: "Switched active model to clef-flash:latest."
    })
    expect(session.getEndpoint().model).toBe("clef-flash:latest")
    expect(session.handleInput("/clear").kind).toBe("clear")
    expect(session.getHistory()).toHaveLength(0)
    expect(session.handleInput("/exit")).toEqual({ kind: "exit" })
  })
})

describe("Layer 8 — CLI Parsing & Headless Mode", () => {
  it("parses print, fullscreen, model, and base-url flags", () => {
    expect(
      parseCliArgs([
        "--",
        "-p",
        "say hi",
        "--json",
        "-m",
        "clef:latest",
        "--base-url",
        "http://127.0.0.1:11434/v1"
      ])
    ).toEqual({
      mode: "print",
      prompt: "say hi",
      json: true,
      fullscreen: false,
      model: "clef:latest",
      baseUrl: "http://127.0.0.1:11434/v1",
      systemPrompt: undefined
    })

    expect(parseCliArgs(["--fullscreen"]).fullscreen).toBe(true)
    expect(parseCliArgs(["-p"]).mode).toBe("error")
  })

  it("streams plain and NDJSON output via runHeadlessPrompt()", async () => {
    const mockFetch: typeof fetch = async () =>
      createMockSseResponse(['data: {"choices":[{"delta":{"content":"OK"}}]}', "data: [DONE]"])

    let plain = ""
    const code = await runHeadlessPrompt({
      prompt: "ping",
      baseUrl: "http://127.0.0.1:8090/v1",
      model: "test-model",
      fetchImpl: mockFetch,
      writeStdout: (c) => {
        plain += c
      },
      writeStderr: () => {}
    })

    expect(code).toBe(0)
    expect(plain).toBe("OK\n")
  })
})
