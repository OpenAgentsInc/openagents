import http from "node:http"
import type { AddressInfo } from "node:net"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  computeNormalizedReasoningHash,
  DEFAULT_PSIONIC_MODEL_ID,
  detectConsecutiveReasoningRepeat,
  detectReasoningRepeatSeverity,
  isPsionicErgoModelId,
  normalizePsionicRequestBody,
  OpenAgentsEngine,
  parseModelRef,
  PSIONIC_ERGO_MODEL_ID,
  PSIONIC_PROVIDER_ID,
  PSIONIC_REPEAT_BUMP_FREQUENCY_PENALTY,
  PSIONIC_REPEAT_BUMP_PRESENCE_PENALTY,
  PSIONIC_REPEAT_BUMP_TEMPERATURE,
  PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY,
  PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY,
  PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE,
  resolvePsionicChatCompletionsUrl,
  resolvePsionicErgoChatCompletionsUrl,
  resolvePsionicErgoHealthUrl,
  wrapPsionicResponseForTelemetry,
  type EnginePipelineTelemetrySnapshot,
  type OaHarnessMetricsEvent,
  type OpenAgentsEngineEvent,
  type PsionicStreamTick,
  type PsionicTurnTelemetry
} from "../opencode/index.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

const ONE_BY_ONE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

async function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void
): Promise<{
  readonly server: http.Server
  readonly port: number
  readonly baseUrl: string
  readonly close: () => Promise<void>
}> {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain" })
      }
      res.end(err instanceof Error ? err.message : String(err))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Array<Buffer> = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
}

function writeSseFrame(
  res: http.ServerResponse,
  id: string,
  model: string,
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  usage?: Record<string, unknown>
): void {
  res.write(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {})
    })}\n\n`
  )
}

describe("Psionic Local Provider Plugin & OpenAgentsEngine routing", () => {
  it("maps Psionic/Inkling model aliases in parseModelRef() and validates loopback URLs", () => {
    const expected = {
      providerID: PSIONIC_PROVIDER_ID,
      id: DEFAULT_PSIONIC_MODEL_ID
    }
    for (const alias of [
      "local",
      "oa:local",
      "inkling",
      "inkling-2-mini",
      "inkling-2-mini-q4",
      "inkling-2-mini-fp16",
      "psionic/inkling-2-mini",
      "psionic/custom-quant"
    ]) {
      expect(parseModelRef(alias)).toEqual(expected)
    }

    expect(resolvePsionicChatCompletionsUrl("http://127.0.0.1:18794/v1")).toBe(
      "http://127.0.0.1:18794/v1/chat/completions"
    )
    expect(resolvePsionicChatCompletionsUrl("http://localhost:18794/v1/")).toBe(
      "http://localhost:18794/v1/chat/completions"
    )
    expect(() => resolvePsionicChatCompletionsUrl("https://127.0.0.1:18794/v1")).toThrow(
      /http:\/\//i
    )
    expect(() => resolvePsionicChatCompletionsUrl("http://192.168.1.42:18794/v1")).toThrow(
      /loopback/i
    )
    expect(() => resolvePsionicChatCompletionsUrl("https://openagents.com/v1")).toThrow()
  })

  it("normalizes sampling defaults, reasoning_effort, multimodal parts, reasoning_content, and tool is_error", () => {
    const normalized = normalizePsionicRequestBody(
      {
        model: DEFAULT_PSIONIC_MODEL_ID,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Inspect this screenshot" },
              { type: "image_url", image_url: { url: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}` } },
              { type: "audio", data: "abc" }
            ]
          },
          {
            role: "assistant",
            reasoning_content: "Keep this chain-of-thought intact for SWA cache.",
            content: "Checking file..."
          },
          {
            role: "tool",
            tool_call_id: "call_1",
            is_error: true,
            content: "ENOENT"
          }
        ]
      },
      { reasoningEffort: "high", deterministic: false }
    )

    expect(normalized["temperature"]).toBe(0.6)
    expect(normalized["top_p"]).toBe(0.95)
    expect(normalized["top_k"]).toBe(40)
    expect(normalized["reasoning_effort"]).toBe("high")

    const messages = normalized["messages"] as Array<Record<string, unknown>>
    expect(messages[0]?.["content"]).toEqual([
      { type: "text", text: "Inspect this screenshot" },
      { type: "text", text: "[Attachment omitted: local Inkling 2 Mini is text-only]" },
      { type: "text", text: "[Attachment omitted: local Inkling 2 Mini is text-only]" }
    ])
    expect(messages[1]?.["reasoning_content"]).toBe(
      "Keep this chain-of-thought intact for SWA cache."
    )
    expect(messages[2]?.["is_error"]).toBe(true)

    // Explicit positive temperature is respected.
    const explicitTemp = normalizePsionicRequestBody(
      { model: DEFAULT_PSIONIC_MODEL_ID, temperature: 0.25, messages: [] },
      { reasoningEffort: "medium", deterministic: false }
    )
    expect(explicitTemp["temperature"]).toBe(0.25)
    expect(explicitTemp["top_p"]).toBeUndefined()
    expect(explicitTemp["top_k"]).toBeUndefined()

    // Deterministic mode skips sampling defaults.
    const deterministicBody = normalizePsionicRequestBody(
      { model: DEFAULT_PSIONIC_MODEL_ID, messages: [] },
      { reasoningEffort: "low", deterministic: true }
    )
    expect(deterministicBody["temperature"]).toBeUndefined()
    expect(deterministicBody["top_p"]).toBeUndefined()
    expect(deterministicBody["top_k"]).toBeUndefined()
    expect(deterministicBody["reasoning_effort"]).toBe("low")
  })

  it("detects consecutive normalized reasoning repeats and auto-bumps sampling temperature + presence_penalty (#14226)", async () => {
    const repeatedReasoning1 = "I have repeated the same grep 3 times. Let me stop and check git diff carefully."
    const repeatedReasoning2 = "I have repeated the same grep 4 times.   Let me stop and check git diff carefully."
    const distinctReasoning = "Now I will edit BareApp.ts directly to add the model name and tok/s footer."

    expect(computeNormalizedReasoningHash(repeatedReasoning1)).toBe(
      computeNormalizedReasoningHash(repeatedReasoning2)
    )
    expect(computeNormalizedReasoningHash(repeatedReasoning1)).not.toBe(
      computeNormalizedReasoningHash(distinctReasoning)
    )
    expect(computeNormalizedReasoningHash("short")).toBe("")

    expect(
      detectConsecutiveReasoningRepeat([
        { role: "user", content: "hi" },
        { role: "assistant", reasoning_content: repeatedReasoning1, content: "" },
        { role: "tool", content: "(no output)" },
        { role: "assistant", reasoning_content: repeatedReasoning2, content: "" },
        { role: "tool", content: "(no output)" }
      ])
    ).toBe(true)

    expect(
      detectConsecutiveReasoningRepeat([
        { role: "assistant", reasoning_content: repeatedReasoning1, content: "" },
        { role: "assistant", reasoning_content: distinctReasoning, content: "" }
      ])
    ).toBe(false)

    // Shared continuation block detection (catches prepending "I'm stuck in a read loop..." onto identical memorized block)
    const copiedTail =
      "Options:\n1. Wait and retry us-central1-f (stockout may clear)\n2. Create a new instance in us-central1-a or us-central1-b with the same config\n\nActually, let me first check the instance's disks more carefully. The describe output didn't show disks. Let me check the disk."
    expect(
      detectReasoningRepeatSeverity([
        { role: "assistant", reasoning_content: `The zone is out of stock.\n\n${copiedTail}`, content: "" },
        { role: "assistant", reasoning_content: `I'm stuck in a read loop. Let me think.\n\n${copiedTail}`, content: "" }
      ])
    ).toBe(2)

    // Non-consecutive repeat within the 6-turn sliding window triggers severity 1
    expect(
      detectReasoningRepeatSeverity([
        { role: "assistant", reasoning_content: repeatedReasoning1, content: "" },
        { role: "assistant", reasoning_content: distinctReasoning, content: "" },
        { role: "assistant", reasoning_content: repeatedReasoning2, content: "" }
      ])
    ).toBe(1)

    // Auto-bump triggered by matching consecutive reasoning_content in messages -> hard bump (level 2)
    const bumpedByReasoning = normalizePsionicRequestBody(
      {
        model: DEFAULT_PSIONIC_MODEL_ID,
        messages: [
          { role: "assistant", reasoning_content: repeatedReasoning1, content: "" },
          { role: "assistant", reasoning_content: repeatedReasoning2, content: "" }
        ]
      },
      { reasoningEffort: "medium", deterministic: false }
    )
    expect(bumpedByReasoning["temperature"]).toBe(PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE)
    expect(bumpedByReasoning["presence_penalty"]).toBe(PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY)
    expect(bumpedByReasoning["frequency_penalty"]).toBe(PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY)

    // Auto-bump triggered by explicit repeatSamplingBump signal from harness (level 1 warn/carry-over)
    const bumpedBySignal = normalizePsionicRequestBody(
      { model: DEFAULT_PSIONIC_MODEL_ID, messages: [] },
      { reasoningEffort: "medium", deterministic: false, repeatSamplingBump: true }
    )
    expect(bumpedBySignal["temperature"]).toBe(PSIONIC_REPEAT_BUMP_TEMPERATURE)
    expect(bumpedBySignal["presence_penalty"]).toBe(PSIONIC_REPEAT_BUMP_PRESENCE_PENALTY)
    expect(bumpedBySignal["frequency_penalty"]).toBe(PSIONIC_REPEAT_BUMP_FREQUENCY_PENALTY)

    // Explicit level-2 signal triggers escalated hard bump
    const bumpedHardSignal = normalizePsionicRequestBody(
      { model: DEFAULT_PSIONIC_MODEL_ID, messages: [] },
      { reasoningEffort: "medium", deterministic: false, repeatSamplingBump: 2 }
    )
    expect(bumpedHardSignal["temperature"]).toBe(PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE)
    expect(bumpedHardSignal["presence_penalty"]).toBe(PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY)
    expect(bumpedHardSignal["frequency_penalty"]).toBe(PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY)

    // Deterministic mode must stay unbumped
    const detNoBump = normalizePsionicRequestBody(
      {
        model: DEFAULT_PSIONIC_MODEL_ID,
        messages: [
          { role: "assistant", reasoning_content: repeatedReasoning1, content: "" },
          { role: "assistant", reasoning_content: repeatedReasoning2, content: "" }
        ]
      },
      { reasoningEffort: "medium", deterministic: true, repeatSamplingBump: true }
    )
    expect(detNoBump["temperature"]).toBeUndefined()
    expect(detNoBump["presence_penalty"]).toBeUndefined()

    // Live OpenAgentsEngine integration: 2 consecutive identical reasoning + tool calls trigger sampling bump on step 3
    const ws = makeTempDir("oa-psionic-bump-ws-")
    const cfgDir = makeTempDir("oa-psionic-bump-cfg-")
    fs.writeFileSync(path.join(ws, "probe.txt"), "hello\n", "utf8")
    const receivedBodies: Array<Record<string, unknown>> = []
    let step = 0
    const mock = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (tools.length === 0) {
        writeSseFrame(res, "b-title", DEFAULT_PSIONIC_MODEL_ID, { role: "assistant", content: "Title" })
        writeSseFrame(res, "b-title", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      receivedBodies.push(body)
      step += 1
      if (step <= 2) {
        writeSseFrame(res, `b-${step}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          reasoning_content: repeatedReasoning1,
          tool_calls: [
            {
              index: 0,
              id: `call_bump_${step}`,
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: "probe.txt" }) }
            }
          ]
        })
        writeSseFrame(res, `b-${step}`, DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls")
      } else {
        writeSseFrame(res, `b-${step}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "Escaped repeat cleanly."
        })
        writeSseFrame(res, `b-${step}`, DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock.baseUrl,
        getContextLimit: () => 32_768
      },
      harness: { gitSnapshot: false }
    })

    try {
      await engine.sendPrompt("Inspect probe.txt", { model: "psionic/inkling-2-mini" })
      await engine.waitForIdle()
      expect(receivedBodies.length).toBe(3)
      // Step 1 uses default 0.6 temperature and no presence_penalty
      expect(receivedBodies[0]?.["temperature"]).toBe(0.6)
      expect(receivedBodies[0]?.["presence_penalty"]).toBeUndefined()
      // Step 3 (after 2 identical reasoning/tool steps) auto-bumps with escalated penalties!
      expect(receivedBodies[2]?.["temperature"]).toBe(PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE)
      expect(receivedBodies[2]?.["presence_penalty"]).toBe(PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY)
      expect(receivedBodies[2]?.["frequency_penalty"]).toBe(PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY)
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)

  it("allows unauthenticated local Psionic turns while refusing cloud Gemini 4 Neon with auth_required", async () => {
    const workspace = makeTempDir("oa-psionic-auth-ws-")
    const cfgDir = makeTempDir("oa-psionic-auth-cfg-")
    const receivedHeaders: Array<http.IncomingHttpHeaders> = []

    const mock = await startMockServer(async (req, res) => {
      receivedHeaders.push(req.headers)
      await readJsonBody(req)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      writeSseFrame(res, "ps-1", DEFAULT_PSIONIC_MODEL_ID, {
        role: "assistant",
        content: "Offline Psionic reply."
      })
      writeSseFrame(res, "ps-1", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: null,
      psionic: {
        ensureServerBaseUrl: async () => mock.baseUrl,
        getContextLimit: () => 16_384
      },
      onEvent: (ev) => events.push(ev)
    })

    try {
      // Cloud model is refused when signed out.
      await engine.sendPrompt("Hello cloud", { model: "google/gemini-4-neon" })
      expect(events).toContainEqual({
        kind: "ended",
        ending: "auth_required",
        text: "Sign in to OpenAgents to send messages."
      })

      const cloudBtw = await engine.askSideQuestion("Quick cloud question")
      expect(cloudBtw.ok).toBe(false)
      expect(cloudBtw.error).toContain("Sign in")

      // Local Psionic model succeeds with no auth header.
      engine.setModel("psionic/inkling-2-mini")
      await engine.sendPrompt("Hello local")
      await engine.waitForIdle()

      const replies = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replies).toContain("Offline Psionic reply.")
      expect(receivedHeaders.length).toBeGreaterThanOrEqual(1)
      expect(receivedHeaders[0]?.["authorization"]).toBeUndefined()
      expect(receivedHeaders[0]?.["x-openagents-client"]).toBe("opencode-v2-effect")

      // `/btw` side question also works unauthenticated on Psionic.
      const localBtw = await engine.askSideQuestion("Quick local question")
      expect(localBtw.ok).toBe(true)
      expect(localBtw.answer).toContain("Offline Psionic reply.")
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)

  it("streams reasoning_content, executes tool calls with round-trip, enforces sampling defaults, strips images, and reports costUsd === 0", async () => {
    const workspace = makeTempDir("oa-psionic-stream-ws-")
    const cfgDir = makeTempDir("oa-psionic-stream-cfg-")
    const targetFile = path.join(workspace, "hello.txt")
    fs.writeFileSync(targetFile, "psionic-file-secret-42\n", "utf8")

    const receivedBodies: Array<Record<string, unknown>> = []

    const mock = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      receivedBodies.push(body)

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (receivedBodies.length === 1) {
        // First response: stream reasoning_content and emit a read tool call.
        writeSseFrame(res, "ps-turn-1", DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          reasoning_content: "I should read hello.txt first."
        })
        writeSseFrame(res, "ps-turn-1", DEFAULT_PSIONIC_MODEL_ID, {
          tool_calls: [
            {
              index: 0,
              id: "call_read_hello",
              type: "function",
              function: {
                name: "read",
                arguments: JSON.stringify({ path: targetFile })
              }
            }
          ]
        })
        writeSseFrame(res, "ps-turn-1", DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls", {
          prompt_tokens: 120,
          completion_tokens: 24,
          total_tokens: 144
        })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      // Second response (after tool execution): stream final reply.
      writeSseFrame(res, "ps-turn-2", DEFAULT_PSIONIC_MODEL_ID, {
        role: "assistant",
        reasoning_content: "Now I have the file contents."
      })
      writeSseFrame(res, "ps-turn-2", DEFAULT_PSIONIC_MODEL_ID, {
        content: "The file contains psionic-file-secret-42."
      })
      writeSseFrame(res, "ps-turn-2", DEFAULT_PSIONIC_MODEL_ID, {}, "stop", {
        prompt_tokens: 220,
        completion_tokens: 18,
        total_tokens: 238
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: null,
      psionic: {
        ensureServerBaseUrl: async () => mock.baseUrl,
        getContextLimit: () => 32_768,
        getReasoningEffort: () => "medium"
      },
      onEvent: (ev) => events.push(ev)
    })

    try {
      await engine.sendPrompt("Read hello.txt and tell me its contents.", {
        model: "local",
        attachments: [
          {
            mimeType: "image/png",
            data: ONE_BY_ONE_PNG_BASE64,
            name: "sample.png"
          }
        ]
      })
      await engine.waitForIdle()

      expect(receivedBodies.length).toBe(2)

      // Verify sampling defaults & image stripping on request #1.
      const firstBody = receivedBodies[0]!
      expect(firstBody["temperature"]).toBe(0.6)
      expect(firstBody["top_p"]).toBe(0.95)
      expect(firstBody["top_k"]).toBe(40)
      expect(firstBody["reasoning_effort"]).toBe("medium")
      const firstMessagesStr = JSON.stringify(firstBody["messages"] ?? [])
      expect(firstMessagesStr).not.toContain("image_url")
      expect(firstMessagesStr).not.toContain(ONE_BY_ONE_PNG_BASE64)

      // Verify tool round-trip on request #2 includes file contents from `read`
      // and preserves `reasoning_content` on the prior assistant message for SWA caching.
      const secondMessagesStr = JSON.stringify(receivedBodies[1]?.["messages"] ?? [])
      expect(secondMessagesStr).toContain("psionic-file-secret-42")
      expect(secondMessagesStr).toContain("I should read hello.txt first.")

      const thoughts = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "thought" }> => e.kind === "thought")
        .map((e) => e.text)
        .join("")
      const replies = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")

      expect(thoughts).toContain("I should read hello.txt first.")
      expect(replies).toContain("psionic-file-secret-42")
      const usageEvents = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "usage" }> => e.kind === "usage"
      )
      expect(usageEvents.length).toBeGreaterThanOrEqual(1)
      for (const u of usageEvents) {
        expect(u.costUsd).toBe(0)
      }
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)

  it("never retries HTTP 400 and performs a single restart-and-retry on ECONNREFUSED", async () => {
    const workspace = makeTempDir("oa-psionic-retry-ws-")
    const cfgDir400 = makeTempDir("oa-psionic-retry-400-cfg-")
    const cfgDirRefused = makeTempDir("oa-psionic-retry-refused-cfg-")

    // 1. HTTP 400 must not retry and must not invoke restartServer.
    let count400 = 0
    let restartCalls400 = 0
    const mock400 = await startMockServer(async (req, res) => {
      count400 += 1
      await readJsonBody(req)
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: "bad local prompt payload" } }))
    })

    const events400: Array<OpenAgentsEngineEvent> = []
    const engine400 = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir400,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock400.baseUrl,
        restartServer: async () => {
          restartCalls400 += 1
          return mock400.baseUrl
        },
        getContextLimit: () => 16_384
      },
      onEvent: (ev) => events400.push(ev)
    })

    try {
      await engine400.sendPrompt("trigger 400", { model: "psionic/inkling-2-mini" })
      await engine400.waitForIdle()
      expect(count400).toBe(1)
      expect(restartCalls400).toBe(0)
      const ended400 = events400.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended400?.ending).toBe("error")
    } finally {
      await engine400.close()
      await mock400.close()
    }

    // 2. ECONNREFUSED invokes restartServer() once, retries after 250ms, and succeeds.
    // Acquire an ephemeral port and close it immediately to guarantee ECONNREFUSED.
    const deadServer = await startMockServer((_req, res) => {
      res.end()
    })
    const deadBaseUrl = deadServer.baseUrl
    await deadServer.close()

    const activeLiveMocks: Array<Awaited<ReturnType<typeof startMockServer>>> = []
    let currentBaseUrl = deadBaseUrl
    let restartCalls = 0
    let liveHits = 0

    const eventsRefused: Array<OpenAgentsEngineEvent> = []
    const engineRefused = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDirRefused,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => currentBaseUrl,
        restartServer: async () => {
          restartCalls += 1
          const started = await startMockServer(async (req, res) => {
            liveHits += 1
            await readJsonBody(req)
            res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
            writeSseFrame(res, "ps-recovered", DEFAULT_PSIONIC_MODEL_ID, {
              role: "assistant",
              content: "Recovered after single restart."
            })
            writeSseFrame(res, "ps-recovered", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
            res.write("data: [DONE]\n\n")
            res.end()
          })
          activeLiveMocks.push(started)
          currentBaseUrl = started.baseUrl
          return currentBaseUrl
        },
        getContextLimit: () => 16_384
      },
      onEvent: (ev) => eventsRefused.push(ev)
    })

    try {
      await engineRefused.sendPrompt("recover from dead port", { model: "psionic/inkling-2-mini" })
      await engineRefused.waitForIdle()

      expect(restartCalls).toBe(1)
      expect(liveHits).toBe(1)
      const replies = eventsRefused
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replies).toContain("Recovered after single restart.")
    } finally {
      await engineRefused.close()
      for (const m of activeLiveMocks) {
        await m.close()
      }
    }
  }, 30_000)

  it("switches mid-conversation from google/gemini-4-neon (with inline image) to psionic/inkling-2-mini and strips historical image parts", async () => {
    const workspace = makeTempDir("oa-psionic-switch-ws-")
    const cfgDir = makeTempDir("oa-psionic-switch-cfg-")

    const neonRequests: Array<Record<string, unknown>> = []
    const psionicRequests: Array<Record<string, unknown>> = []

    const neonServer = await startMockServer(async (req, res) => {
      neonRequests.push(await readJsonBody(req))
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      writeSseFrame(res, "neon-1", "google/gemini-4-neon", {
        role: "assistant",
        content: "I see your image in cloud Neon."
      })
      writeSseFrame(res, "neon-1", "google/gemini-4-neon", {}, "stop")
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const psionicServer = await startMockServer(async (req, res) => {
      psionicRequests.push(await readJsonBody(req))
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      writeSseFrame(res, "ps-2", DEFAULT_PSIONIC_MODEL_ID, {
        role: "assistant",
        content: "Continuing locally with Inkling 2 Mini."
      })
      writeSseFrame(res, "ps-2", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: `http://127.0.0.1:${neonServer.port}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: "Bearer oa_at_switch_test",
      psionic: {
        ensureServerBaseUrl: async () => psionicServer.baseUrl,
        getContextLimit: () => 16_384
      },
      onEvent: (ev) => events.push(ev)
    })

    try {
      const convId = "conv-switch-neon-to-psionic"
      engine.setConversation(convId)

      // Turn 1: Cloud Gemini 4 Neon with an inline PNG attachment.
      await engine.sendPrompt("Describe this image", {
        conversationId: convId,
        model: "google/gemini-4-neon",
        attachments: [
          {
            mimeType: "image/png",
            data: ONE_BY_ONE_PNG_BASE64,
            name: "diagram.png"
          }
        ]
      })
      await engine.waitForIdle()

      // Turn 2: Switch same conversation to local Psionic Inkling 2 Mini.
      await engine.sendPrompt("Now continue offline", {
        conversationId: convId,
        model: "psionic/inkling-2-mini"
      })
      await engine.waitForIdle()

      expect(neonRequests.length).toBe(1)
      expect(psionicRequests.length).toBe(1)

      const psionicHistoryJson = JSON.stringify(psionicRequests[0]?.["messages"] ?? [])
      expect(psionicHistoryJson).toContain("Describe this image")
      expect(psionicHistoryJson).toContain("I see your image in cloud Neon.")
      expect(psionicHistoryJson).toContain("Now continue offline")
      expect(psionicHistoryJson).not.toContain("image_url")
      expect(psionicHistoryJson).not.toContain(ONE_BY_ONE_PNG_BASE64)

      const replies = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replies).toContain("I see your image in cloud Neon.")
      expect(replies).toContain("Continuing locally with Inkling 2 Mini.")
    } finally {
      await engine.close()
      await neonServer.close()
      await psionicServer.close()
    }
  }, 30_000)

  it("captures live Psionic KV-cache hit rate, reasoning tokens, and decode tok/s telemetry across SSE and JSON responses", async () => {
    // 1. Direct non-streaming JSON telemetry extraction
    const jsonTelemetry: Array<PsionicTurnTelemetry> = []
    const jsonResp = new Response(
      JSON.stringify({
        id: "cmpl-json-1",
        object: "chat.completion",
        model: DEFAULT_PSIONIC_MODEL_ID,
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 120,
          total_tokens: 1120,
          prompt_tokens_details: { cached_tokens: 940 },
          completion_tokens_details: { reasoning_tokens: 48 }
        }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
    const wrappedJson = wrapPsionicResponseForTelemetry(jsonResp, {
      startPerfMs: performance.now() - 500,
      isDsparkActive: () => false,
      onTelemetry: (t) => jsonTelemetry.push(t)
    })
    const parsedJson = (await wrappedJson.json()) as Record<string, unknown>
    expect(parsedJson["id"]).toBe("cmpl-json-1")
    expect(jsonTelemetry).toHaveLength(1)
    expect(jsonTelemetry[0]?.promptTokens).toBe(1000)
    expect(jsonTelemetry[0]?.cachedTokens).toBe(940)
    expect(jsonTelemetry[0]?.cacheHitRate).toBeCloseTo(0.94, 4)
    expect(jsonTelemetry[0]?.completionTokens).toBe(120)
    expect(jsonTelemetry[0]?.reasoningTokens).toBe(48)
    expect(jsonTelemetry[0]?.decodeTokPerSec).toBeGreaterThan(0)
    expect(jsonTelemetry[0]?.dsparkActive).toBe(false)
    expect(jsonTelemetry[0]?.costUsd).toBe(0)

    // 2. Live OpenAgentsEngine SSE streaming turn -> surfaces in onTelemetry + getDiagnostics().localTelemetry
    const workspace = makeTempDir("oa-psionic-telemetry-ws-")
    const cfgDir = makeTempDir("oa-psionic-telemetry-cfg-")
    const liveTelemetry: Array<PsionicTurnTelemetry> = []

    const mock = await startMockServer(async (req, res) => {
      await readJsonBody(req)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      writeSseFrame(res, "ps-tel-1", DEFAULT_PSIONIC_MODEL_ID, {
        role: "assistant",
        reasoning_content: "Checking cached KV prefix."
      })
      writeSseFrame(res, "ps-tel-1", DEFAULT_PSIONIC_MODEL_ID, {
        content: "Telemetry verified cleanly."
      })
      writeSseFrame(res, "ps-tel-1", DEFAULT_PSIONIC_MODEL_ID, {}, "stop", {
        prompt_tokens: 2000,
        completion_tokens: 160,
        total_tokens: 2160,
        prompt_tokens_details: { cached_tokens: 1880 },
        completion_tokens_details: { reasoning_tokens: 64 }
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock.baseUrl,
        getContextLimit: () => 32_768,
        isDsparkActive: () => true,
        onTelemetry: (t) => liveTelemetry.push(t)
      }
    })

    try {
      await engine.sendPrompt("Measure telemetry", { model: "psionic/inkling-2-mini" })
      await engine.waitForIdle()

      expect(liveTelemetry.length).toBeGreaterThanOrEqual(1)
      const latest = liveTelemetry[liveTelemetry.length - 1]!
      expect(latest.promptTokens).toBe(2000)
      expect(latest.cachedTokens).toBe(1880)
      expect(latest.cacheHitRate).toBeCloseTo(0.94, 4)
      expect(latest.completionTokens).toBe(160)
      expect(latest.reasoningTokens).toBe(64)
      expect(latest.decodeTokPerSec).toBeGreaterThan(0)
      expect(latest.elapsedMs).toBeGreaterThanOrEqual(1)
      expect(latest.dsparkActive).toBe(true)
      expect(latest.costUsd).toBe(0)
      expect(latest.atMs).toBeGreaterThan(0)

      expect(engine.getLocalTelemetry()).toEqual(latest)
      expect(engine.getDiagnostics().localTelemetry).toEqual(latest)
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)

  it("emits onStreamTick across phase transitions with 30 Hz throttling, bounded previews, and non-throwing fault isolation", async () => {
    const encoder = new TextEncoder()
    const sseChunk = (delta: Record<string, unknown>, usage?: Record<string, unknown>): Uint8Array =>
      encoder.encode(
        `data: ${JSON.stringify({
          id: "tick-1",
          object: "chat.completion.chunk",
          created: 1,
          model: DEFAULT_PSIONIC_MODEL_ID,
          choices: [{ index: 0, delta, finish_reason: null }],
          ...(usage ? { usage } : {})
        })}\n\n`
      )

    // 1. Phase transitions (prefill -> reasoning -> tool_call -> streaming -> idle) + 33ms throttling
    let fakePerfMs = 1000
    const scriptSteps: Array<{ readonly advanceMs: number; readonly bytes: Uint8Array }> = [
      // Prefill took 120ms, then 5 rapid reasoning tokens 10ms apart (only 1st, 4th emitted at >=33ms)
      { advanceMs: 120, bytes: sseChunk({ reasoning_content: "Step1 " }) },
      { advanceMs: 10, bytes: sseChunk({ reasoning_content: "Step2 " }) },
      { advanceMs: 10, bytes: sseChunk({ reasoning_content: "Step3 " }) },
      { advanceMs: 10, bytes: sseChunk({ reasoning_content: "Step4 " }) },
      { advanceMs: 10, bytes: sseChunk({ reasoning_content: "Step5 " }) },
      // Phase transition -> tool_call (tool_text then tool_json) bypasses throttle immediately
      {
        advanceMs: 5,
        bytes: sseChunk({
          tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read" } }]
        })
      },
      {
        advanceMs: 5,
        bytes: sseChunk({
          tool_calls: [
            {
              index: 0,
              function: { arguments: "{\"path\":\"very/long/path/that/exceeds/sixteen/chars.ts\"}" }
            }
          ]
        })
      },
      // Phase transition -> streaming text, followed by burst within 33ms
      { advanceMs: 5, bytes: sseChunk({ content: "Final " }) },
      { advanceMs: 10, bytes: sseChunk({ content: "reply " }) },
      { advanceMs: 10, bytes: sseChunk({ content: "tokens " }) },
      { advanceMs: 25, bytes: sseChunk({ content: "done!" }) },
      {
        advanceMs: 10,
        bytes: sseChunk({}, {
          prompt_tokens: 800,
          completion_tokens: 11,
          prompt_tokens_details: { cached_tokens: 720 },
          completion_tokens_details: { reasoning_tokens: 5 }
        })
      },
      { advanceMs: 0, bytes: encoder.encode("data: [DONE]\n\n") }
    ]

    let idx = 0
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (idx >= scriptSteps.length) {
            controller.close()
            return
          }
          const step = scriptSteps[idx++]!
          fakePerfMs += step.advanceMs
          controller.enqueue(step.bytes)
        }
      },
      { highWaterMark: 0 }
    )

    const ticks: Array<PsionicStreamTick> = []
    const turns: Array<PsionicTurnTelemetry> = []
    const wrapped = wrapPsionicResponseForTelemetry(
      new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      }),
      {
        startPerfMs: 1000,
        isDsparkActive: () => true,
        nowPerfMs: () => fakePerfMs,
        tickThrottleMs: 33,
        onTelemetry: (t) => turns.push(t),
        onStreamTick: (tick) => ticks.push(tick)
      }
    )

    const consumed = await wrapped.text()
    expect(consumed).toContain("data: [DONE]")
    expect(turns).toHaveLength(1)
    expect(turns[0]?.costUsd).toBe(0)

    // Verify exact phase sequence and throttling:
    // prefill -> reasoning (1st @ 1120, throttled @ 1130/1140/1150, emitted @ 1160)
    // -> tool_call (tool_text @ 1165, tool_json @ 1170)
    // -> streaming (1st @ 1175, throttled @ 1185/1195, emitted @ 1220)
    // -> idle
    expect(ticks.map((t) => `${t.phase}:${t.activeChannel}`)).toEqual([
      "prefill:none",
      "reasoning:thinking",
      "reasoning:thinking",
      "tool_call:tool_text",
      "tool_call:tool_json",
      "streaming:text",
      "streaming:text",
      "idle:none"
    ])

    const toolJsonTick = ticks.find((t) => t.activeChannel === "tool_json")!
    expect(toolJsonTick.lastTokenPreview.length).toBeLessThanOrEqual(16)
    expect(toolJsonTick.dsparkActive).toBe(true)

    const finalStreamingTick = ticks[ticks.length - 2]!
    expect(finalStreamingTick.instantTokPerSec).toBeGreaterThan(0)
    expect(finalStreamingTick.lastItlMs).toBeGreaterThan(0)
    expect(finalStreamingTick.prefillMs).toBe(120)
    expect(finalStreamingTick.reasoningTokensSoFar).toBe(5)
    expect(finalStreamingTick.completionTokensSoFar).toBe(11)

    const idleTick = ticks[ticks.length - 1]!
    expect(idleTick.phase).toBe("idle")
    expect(idleTick.instantTokPerSec).toBe(0)
    expect(idleTick.completionTokensSoFar).toBe(11)
    expect(idleTick.reasoningTokensSoFar).toBe(5)

    // 2. Non-throwing listener fault isolation: throwing listeners never break streaming
    const faultyStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(sseChunk({ content: "Resilient " }))
        controller.enqueue(
          sseChunk({ content: "stream." }, { prompt_tokens: 50, completion_tokens: 2 })
        )
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
      }
    })

    let tickErrors = 0
    let telemetryErrors = 0
    const resilientResp = wrapPsionicResponseForTelemetry(
      new Response(faultyStream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      }),
      {
        startPerfMs: performance.now(),
        isDsparkActive: () => false,
        onStreamTick: () => {
          tickErrors += 1
          throw new Error("boom in stream tick listener")
        },
        onTelemetry: () => {
          telemetryErrors += 1
          throw new Error("boom in turn telemetry listener")
        }
      }
    )

    const resilientText = await resilientResp.text()
    expect(resilientText).toContain("Resilient ")
    expect(resilientText).toContain("stream.")
    expect(tickErrors).toBeGreaterThanOrEqual(2)
    expect(telemetryErrors).toBe(1)

    // 3. End-to-end OpenAgentsEngine forwarding of onStreamTick, onHarnessMetrics, onPipelineTelemetry & $0.00 accounting
    const workspace = makeTempDir("oa-psionic-pipe-ws-")
    const cfgDir = makeTempDir("oa-psionic-pipe-cfg-")
    const targetFile = path.join(workspace, "metric.txt")
    fs.writeFileSync(targetFile, "ok\n", "utf8")

    let reqCount = 0
    const mock = await startMockServer(async (req, res) => {
      reqCount += 1
      await readJsonBody(req)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (reqCount === 1) {
        writeSseFrame(res, "ps-pipe-1", DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          reasoning_content: "Reading metric.txt."
        })
        writeSseFrame(res, "ps-pipe-1", DEFAULT_PSIONIC_MODEL_ID, {
          tool_calls: [
            {
              index: 0,
              id: "call_read_metric",
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: targetFile }) }
            }
          ]
        })
        writeSseFrame(res, "ps-pipe-1", DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls", {
          prompt_tokens: 300,
          completion_tokens: 12,
          prompt_tokens_details: { cached_tokens: 240 },
          completion_tokens_details: { reasoning_tokens: 6 }
        })
      } else {
        writeSseFrame(res, "ps-pipe-2", DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "metric.txt says ok."
        })
        writeSseFrame(res, "ps-pipe-2", DEFAULT_PSIONIC_MODEL_ID, {}, "stop", {
          prompt_tokens: 400,
          completion_tokens: 8,
          prompt_tokens_details: { cached_tokens: 360 }
        })
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engineTicks: Array<PsionicStreamTick> = []
    const harnessMetrics: Array<OaHarnessMetricsEvent> = []
    const pipelineSnaps: Array<EnginePipelineTelemetrySnapshot> = []
    const engineEvents: Array<OpenAgentsEngineEvent> = []

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock.baseUrl,
        getContextLimit: () => 8_192,
        isDsparkActive: () => false,
        onStreamTick: (tick) => engineTicks.push(tick)
      },
      onHarnessMetrics: (m) => harnessMetrics.push(m),
      onPipelineTelemetry: (snap) => pipelineSnaps.push(snap),
      onEvent: (ev) => engineEvents.push(ev)
    })

    try {
      await engine.sendPrompt("Check metric.txt", { model: "psionic/inkling-2-mini" })
      await engine.waitForIdle()

      expect(engineTicks.some((t) => t.phase === "prefill")).toBe(true)
      expect(engineTicks.some((t) => t.phase === "reasoning")).toBe(true)
      expect(engineTicks.some((t) => t.phase === "tool_call")).toBe(true)
      expect(engineTicks.some((t) => t.phase === "streaming")).toBe(true)
      expect(engineTicks[engineTicks.length - 1]?.phase).toBe("idle")

      expect(harnessMetrics.length).toBeGreaterThanOrEqual(2)
      expect(harnessMetrics[0]?.providerId).toBe(PSIONIC_PROVIDER_ID)
      expect(harnessMetrics[0]?.contextTokens).toBe(8_192)
      expect(harnessMetrics[0]?.harnessCtxFraction).toBeGreaterThan(0)
      expect(harnessMetrics[0]?.harnessCtxFraction).toBeLessThan(0.65)
      expect(harnessMetrics[0]?.harnessObsMaskTriggered).toBe(false)

      expect(
        pipelineSnaps.some((s) => s.activeTools.some((t) => t.name === "read" && t.state === "done"))
      ).toBe(true)

      const usageEvents = engineEvents.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "usage" }> => e.kind === "usage"
      )
      expect(usageEvents.length).toBeGreaterThanOrEqual(1)
      for (const u of usageEvents) {
        expect(u.costUsd).toBe(0)
      }
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)

  it("routes psionic/ergo-1.1t to configured Psionic Ergo server with Bearer auth and emits exact TTFT + tok/s stats on ended", async () => {
    expect(isPsionicErgoModelId("psionic/ergo-1.1t")).toBe(true)
    expect(isPsionicErgoModelId("ergo-1.1t")).toBe(true)
    expect(isPsionicErgoModelId("psionic/inkling-2-mini")).toBe(false)
    expect(parseModelRef("psionic/ergo-1.1t")).toEqual({
      providerID: PSIONIC_PROVIDER_ID,
      id: PSIONIC_ERGO_MODEL_ID
    })
    expect(resolvePsionicErgoChatCompletionsUrl("http://127.0.0.1:8091")).toBe(
      "http://127.0.0.1:8091/v1/chat/completions"
    )
    expect(resolvePsionicErgoChatCompletionsUrl("http://127.0.0.1:8091/v1")).toBe(
      "http://127.0.0.1:8091/v1/chat/completions"
    )
    expect(resolvePsionicErgoChatCompletionsUrl("https://ergo.internal.example/v1/")).toBe(
      "https://ergo.internal.example/v1/chat/completions"
    )
    expect(resolvePsionicErgoHealthUrl("http://127.0.0.1:8091/v1")).toBe(
      "http://127.0.0.1:8091/health"
    )
    expect(() => resolvePsionicErgoChatCompletionsUrl("")).toThrow()
    expect(() => resolvePsionicErgoChatCompletionsUrl("file:///etc/passwd")).toThrow()

    const capturedAuthHeaders: Array<string> = []
    const capturedBodies: Array<Record<string, unknown>> = []
    const server = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        capturedAuthHeaders.push(String(req.headers["authorization"] ?? ""))
        const rawBody = Buffer.concat(chunks).toString("utf8")
        try {
          capturedBodies.push(JSON.parse(rawBody) as Record<string, unknown>)
        } catch {
          capturedBodies.push({})
        }
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive"
        })
        const frames = [
          {
            id: "chatcmpl-ergo-1",
            object: "chat.completion.chunk",
            model: "ergo-1.1t",
            choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Checking bounds." }, finish_reason: null }]
          },
          {
            id: "chatcmpl-ergo-1",
            object: "chat.completion.chunk",
            model: "ergo-1.1t",
            choices: [{ index: 0, delta: { content: "Ergo 1.1T " }, finish_reason: null }]
          },
          {
            id: "chatcmpl-ergo-1",
            object: "chat.completion.chunk",
            model: "ergo-1.1t",
            choices: [{ index: 0, delta: { content: "live reply." }, finish_reason: "stop" }]
          },
          {
            id: "chatcmpl-ergo-1",
            object: "chat.completion.chunk",
            model: "ergo-1.1t",
            choices: [],
            usage: {
              prompt_tokens: 4096,
              completion_tokens: 150,
              total_tokens: 4246,
              prompt_tokens_details: { cached_tokens: 3072 },
              completion_tokens_details: { reasoning_tokens: 32 }
            },
            psionic_metrics: {
              ttft_ms: 410,
              decode_ms: 1180,
              decode_tok_s: 125.9,
              avg_accept: 3.05,
              dspark_active: true
            }
          }
        ]
        for (const frame of frames) {
          res.write(`data: ${JSON.stringify(frame)}\n\n`)
        }
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as AddressInfo
    const ergoBaseUrl = `http://127.0.0.1:${addr.port}/v1`

    const tmpDir = makeTempDir("oa-ergo-engine-")
    const engineEvents: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: tmpDir,
      databasePath: path.join(tmpDir, "opencode.db"),
      configDir: path.join(tmpDir, "opencode"),
      requireAuth: true,
      initialAuthHeader: null,
      psionic: {
        ensureServerBaseUrl: async () => {
          throw new Error("Local Inkling server must NOT be started for Ergo 1.1T requests")
        },
        resolveErgoServerBaseUrl: () => ergoBaseUrl,
        getErgoApiKey: () => "ergo-secret-key",
        getContextLimit: () => 32_768,
        getErgoContextLimit: () => 131_072
      },
      onEvent: (ev) => engineEvents.push(ev)
    })

    try {
      await engine.sendPrompt("Reply from Ergo", { model: "psionic/ergo-1.1t" })
      await engine.waitForIdle()

      expect(capturedAuthHeaders[0]).toBe("Bearer ergo-secret-key")
      expect(capturedBodies[0]?.["model"]).toBe("ergo-1.1t")
      expect(
        (capturedBodies[0]?.["stream_options"] as Record<string, unknown> | undefined)?.[
          "include_usage"
        ]
      ).toBe(true)

      const ended = engineEvents.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended).toBeDefined()
      expect(ended?.ending).toBe("finished")
      expect(ended?.stats).toBeDefined()
      expect(ended?.stats?.model).toBe("psionic/ergo-1.1t")
      expect(ended?.stats?.outputTokens).toBe(150)
      expect(ended?.stats?.promptTokens).toBe(4096)
      expect(ended?.stats?.cachedTokens).toBe(3072)
      expect(ended?.stats?.dsparkActive).toBe(true)
      expect(ended?.stats?.avgAccept).toBeCloseTo(3.05, 2)
      expect(ended?.stats?.tokPerSec).toBeGreaterThan(0)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)
})
