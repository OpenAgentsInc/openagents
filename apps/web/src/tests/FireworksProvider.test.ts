import http from "node:http"
import type net from "node:net"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_FIREWORKS_CONTEXT_TOKENS,
  DEFAULT_FIREWORKS_OUTPUT_TOKENS,
  DEFAULT_FIREWORKS_TOP_K,
  FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
  FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL,
  FIREWORKS_PROVIDER_ID,
  OpenAgentsEngine,
  isFireworksModelId,
  normalizeFireworksRequestBody,
  parseModelRef,
  resolveFireworksChatCompletionsUrl,
  resolveFireworksModelsUrl,
  resolveFireworksWireModelId,
  resolveHarnessModelIdentity,
  type OpenAgentsEngineEvent
} from "@openagentsinc/agent"

describe("Fireworks AI provider plugin (DeepSeek V4.1 Flash Ultra-fast)", () => {
  it("parses Fireworks model references, resolves wire model IDs, and validates URLs", () => {
    expect(isFireworksModelId("fireworks/deepseek-v4p1-flash-1017-ultrafast")).toBe(true)
    expect(isFireworksModelId("deepseek-v4p1-flash-1017-ultrafast")).toBe(true)
    expect(
      isFireworksModelId("accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast")
    ).toBe(true)
    expect(isFireworksModelId("google/gemini-4-neon")).toBe(false)

    const ref1 = parseModelRef("fireworks/deepseek-v4p1-flash-1017-ultrafast")
    expect(ref1.providerID).toBe(FIREWORKS_PROVIDER_ID)
    expect(ref1.id).toBe(FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID)

    const ref2 = parseModelRef("accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast")
    expect(ref2.providerID).toBe(FIREWORKS_PROVIDER_ID)
    expect(ref2.id).toBe(FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID)

    expect(resolveFireworksWireModelId("deepseek-v4p1-flash-1017-ultrafast")).toBe(
      FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL
    )
    expect(resolveFireworksWireModelId("fireworks/deepseek-v4p1-flash-1017-ultrafast")).toBe(
      FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL
    )

    expect(resolveFireworksChatCompletionsUrl()).toBe(
      "https://api.fireworks.ai/inference/v1/chat/completions"
    )
    expect(resolveFireworksChatCompletionsUrl("http://127.0.0.1:9191/inference/v1")).toBe(
      "http://127.0.0.1:9191/inference/v1/chat/completions"
    )
    expect(resolveFireworksModelsUrl()).toBe("https://api.fireworks.ai/inference/v1/models")
    expect(() => resolveFireworksChatCompletionsUrl("http://api.fireworks.ai/inference/v1")).toThrow(
      /https:\/\//i
    )

    expect(
      resolveHarnessModelIdentity(
        FIREWORKS_PROVIDER_ID,
        FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID
      )
    ).toBe("DeepSeek V4.1 Flash Ultra-fast (Fireworks AI)")
  })

  it("normalizes Fireworks request body defaults, streaming usage, Google thought signatures, and preserves images", () => {
    const normalized = normalizeFireworksRequestBody({
      model: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
      stream: true,
      messages: [
        {
          role: "assistant",
          content: "Prior step",
          extra_content: { google: { thought_signature: "sig-from-gemini" } }
        },
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect this screenshot" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }
          ]
        }
      ]
    })

    expect(normalized["model"]).toBe(FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL)
    expect(normalized["max_tokens"]).toBe(DEFAULT_FIREWORKS_OUTPUT_TOKENS)
    expect(normalized["top_k"]).toBe(DEFAULT_FIREWORKS_TOP_K)
    expect(normalized["presence_penalty"]).toBe(0)
    expect(normalized["frequency_penalty"]).toBe(0)
    expect(normalized["stream_options"]).toEqual({ include_usage: true })

    const msgs = normalized["messages"] as Array<Record<string, unknown>>
    expect(msgs[0]?.["extra_content"]).toBeUndefined()
    const userContent = msgs[1]?.["content"] as Array<Record<string, unknown>>
    expect(userContent).toHaveLength(2)
    expect(userContent[1]?.["type"]).toBe("image_url")
  })

  it("streams reasoning_content, content, and usage telemetry end-to-end through OpenAgentsEngine without cloud auth", async () => {
    const capturedRequests: Array<{
      readonly url: string
      readonly auth: string
      readonly accept: string
      readonly body: Record<string, unknown>
    }> = []

    const server = http.createServer(async (req, res) => {
      if (req.method === "POST" && req.url === "/inference/v1/chat/completions") {
        const chunks: Array<Buffer> = []
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        }
        const rawBody = Buffer.concat(chunks).toString("utf8")
        const parsedBody = JSON.parse(rawBody) as Record<string, unknown>
        capturedRequests.push({
          url: req.url,
          auth: String(req.headers["authorization"] ?? ""),
          accept: String(req.headers["accept"] ?? ""),
          body: parsedBody
        })

        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache"
        })
        const emitChunk = (obj: Record<string, unknown>) => {
          res.write(`data: ${JSON.stringify(obj)}\n\n`)
        }
        emitChunk({
          id: "chatcmpl-fw-test",
          object: "chat.completion.chunk",
          created: 1796240000,
          model: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
          choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }]
        })
        emitChunk({
          id: "chatcmpl-fw-test",
          object: "chat.completion.chunk",
          created: 1796240000,
          model: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
          choices: [{ index: 0, delta: { reasoning_content: "Thinking quickly." }, finish_reason: null }]
        })
        emitChunk({
          id: "chatcmpl-fw-test",
          object: "chat.completion.chunk",
          created: 1796240000,
          model: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
          choices: [{ index: 0, delta: { content: "Hello from Fireworks DeepSeek!" }, finish_reason: null }]
        })
        emitChunk({
          id: "chatcmpl-fw-test",
          object: "chat.completion.chunk",
          created: 1796240000,
          model: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
        })
        emitChunk({
          id: "chatcmpl-fw-test",
          object: "chat.completion.chunk",
          created: 1796240000,
          model: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
          choices: [],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 48,
            total_tokens: 168,
            prompt_tokens_details: { cached_tokens: 64 },
            completion_tokens_details: { reasoning_tokens: 18 }
          }
        })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as net.AddressInfo
    const baseUrl = `http://127.0.0.1:${addr.port}/inference/v1`

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fireworks-engine-"))
    const events: Array<OpenAgentsEngineEvent> = []
    let telemetryCalls = 0
    const engine = new OpenAgentsEngine({
      cwd: tmp,
      databasePath: ":memory:",
      configDir: path.join(tmp, "cfg"),
      requireAuth: true,
      initialAuthHeader: null,
      fireworks: {
        getApiKey: () => "fw_test_dummy_key_123",
        getBaseUrl: () => baseUrl,
        onTelemetry: () => {
          telemetryCalls += 1
        }
      },
      onEvent: (ev) => events.push(ev)
    })

    try {
      const modelId = `${FIREWORKS_PROVIDER_ID}/${FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID}`
      engine.setModel(modelId)
      await engine.sendPrompt("Say hello!", { model: modelId })
      await engine.waitForIdle()

      expect(capturedRequests).toHaveLength(1)
      expect(capturedRequests[0]?.auth).toBe("Bearer fw_test_dummy_key_123")
      expect(capturedRequests[0]?.accept).toContain("text/event-stream")
      expect(capturedRequests[0]?.body["model"]).toBe(
        FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL
      )
      expect(capturedRequests[0]?.body["top_k"]).toBe(DEFAULT_FIREWORKS_TOP_K)
      expect(capturedRequests[0]?.body["stream_options"]).toEqual({ include_usage: true })

      const replyText = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replyText).toContain("Hello from Fireworks DeepSeek!")

      const thoughtText = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "thought" }> => e.kind === "thought")
        .map((e) => e.text)
        .join("")
      expect(thoughtText).toContain("Thinking quickly.")

      const ended = events.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended?.ending).toBe("finished")
      expect(telemetryCalls).toBeGreaterThanOrEqual(1)
      expect(ended?.stats?.outputTokens).toBe(48)
      expect(ended?.stats?.reasoningTokens).toBe(18)
      expect(ended?.stats?.promptTokens).toBe(120)
      expect(ended?.stats?.cachedTokens).toBe(64)
      expect(ended?.stats?.model).toBe(modelId)
      expect(DEFAULT_FIREWORKS_CONTEXT_TOKENS).toBe(1_048_576)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("fails fast without retrying when the Fireworks API key is missing or rejected with HTTP 401", async () => {
    let hitCount = 0
    const server = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/inference/v1/chat/completions") {
        hitCount += 1
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Unauthorized" } }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as net.AddressInfo
    const baseUrl = `http://127.0.0.1:${addr.port}/inference/v1`

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fireworks-401-"))
    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: tmp,
      databasePath: ":memory:",
      configDir: path.join(tmp, "cfg"),
      requireAuth: true,
      initialAuthHeader: null,
      fireworks: {
        getApiKey: () => "fw_bad_dummy_key",
        getBaseUrl: () => baseUrl
      },
      onEvent: (ev) => events.push(ev)
    })

    try {
      const modelId = `${FIREWORKS_PROVIDER_ID}/${FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID}`
      await engine.sendPrompt("Test 401", { model: modelId })
      await engine.waitForIdle()
      const ended = events.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended?.ending).toBe("error")
      expect(hitCount).toBe(1)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
