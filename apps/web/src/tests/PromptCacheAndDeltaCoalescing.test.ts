import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { OpenAgentsEngine, type OpenAgentsEngineEvent } from "@openagentsinc/agent/OpenAgentsEngine.ts"
import { createStepUsageTracker } from "../sandbox/opencode-worker-cli.ts"
import {
  anthropicJsonToOpenAiChatCompletion,
  anthropicSseToOpenAiSse,
  geminiJsonToOpenAiChatCompletion,
  geminiSseToOpenAiSse,
  openaiToAnthropicRequest,
  openaiToGeminiRequest
} from "../sandbox/providers.ts"
import { createEffuseWebSyncRuntime, dispatchEffuseSyncRpc } from "../server/createServerLayer.ts"
import { normalizeInferenceRequestBody } from "../server/routes/inferenceRoutes.ts"
import {
  foldCloudEventsToSnapshot,
  workerEventToCloudEventInput,
  type CloudChatEvent
} from "@openagentsinc/shared/cloud-wire.ts"
import { parseWorkerLine } from "@openagentsinc/shared/wire.ts"

const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
    srv.on("error", reject)
  })

const streamFromText = (text: string): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    }
  })

const readStreamText = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let out = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    out += decoder.decode(value, { stream: true })
  }
  out += decoder.decode()
  return out
}

const waitForBridgeReady = async (
  url: string,
  headers: Record<string, string>,
  timeoutMs = 12_000
) => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live sandbox bridge subprocess startup readiness poll
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers })
      if (res.ok) return
    } catch {
      // bridge still starting
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`Timed out waiting for bridge at ${url}`)
}

const waitUntil = async (predicate: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live sandbox bridge async callback wait
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error("Timed out waiting for condition")
}

const countCacheControls = (value: unknown): number => {
  if (Array.isArray(value)) {
    return value.reduce((sum, item) => sum + countCacheControls(item), 0)
  }
  if (typeof value === "object" && value !== null) {
    const rec = value as Record<string, unknown>
    let count = rec["cache_control"] !== undefined ? 1 : 0
    for (const v of Object.values(rec)) {
      count += countCacheControls(v)
    }
    return count
  }
  return 0
}

describe("Issue #14230 — Sandbox Prompt Caching (cacheRead > 0) & Durable text_delta Coalescing", () => {
  it("adds Anthropic ephemeral cache_control breakpoints (<= 4), sorts tools deterministically, and maps inclusive prompt_tokens + cached/cache_write tokens", async () => {
    const toolB = {
      type: "function",
      function: {
        name: "shell",
        description: "Run shell commands",
        parameters: { type: "object", properties: { command: { type: "string" } } }
      }
    }
    const toolA = {
      type: "function",
      function: {
        name: "read",
        description: "Read a file",
        parameters: { type: "object", properties: { path: { type: "string" } } }
      }
    }

    const req1 = openaiToAnthropicRequest({
      model: "anthropic/claude-sonnet-4-6",
      messages: [
        { role: "system", content: "You are OpenAgents coding assistant." },
        { role: "user", content: "Inspect package.json" },
        {
          role: "assistant",
          content: "Reading package.json now.",
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"package.json"}' } }
          ]
        },
        { role: "tool", tool_call_id: "call_1", content: '{"name":"demo"}' }
      ],
      tools: [toolB, toolA]
    })

    const req2 = openaiToAnthropicRequest({
      model: "anthropic/claude-sonnet-4-6",
      messages: [
        { role: "system", content: "You are OpenAgents coding assistant." },
        { role: "user", content: "Inspect package.json" },
        {
          role: "assistant",
          content: "Reading package.json now.",
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"package.json"}' } }
          ]
        },
        { role: "tool", tool_call_id: "call_1", content: '{"name":"demo"}' }
      ],
      tools: [toolA, toolB]
    })

    // System emitted as cacheable content block array
    const sysBlocks = req1["system"] as ReadonlyArray<Record<string, unknown>>
    expect(Array.isArray(sysBlocks)).toBe(true)
    expect(sysBlocks[0]?.["cache_control"]).toEqual({ type: "ephemeral" })

    // Tools sorted identically regardless of caller insertion order, with breakpoint on last tool
    const tools1 = req1["tools"] as ReadonlyArray<Record<string, unknown>>
    const tools2 = req2["tools"] as ReadonlyArray<Record<string, unknown>>
    expect(tools1.map((t) => t["name"])).toEqual(["read", "shell"])
    expect(JSON.stringify(tools1)).toBe(JSON.stringify(tools2))
    expect(tools1[0]?.["cache_control"]).toBeUndefined()
    expect(tools1[1]?.["cache_control"]).toEqual({ type: "ephemeral" })

    // Penultimate message carries cache breakpoint; total <= 4
    const msgs = req1["messages"] as ReadonlyArray<{ role: string; content: ReadonlyArray<Record<string, unknown>> }>
    const penultimate = msgs[msgs.length - 2]!
    expect(penultimate.content[penultimate.content.length - 1]?.["cache_control"]).toEqual({
      type: "ephemeral"
    })
    const totalBreakpoints = countCacheControls(req1)
    expect(totalBreakpoints).toBe(3)
    expect(totalBreakpoints).toBeLessThanOrEqual(4)

    // Non-streaming JSON translation preserves inclusive prompt_tokens + cached & cache_write tokens
    const jsonComp = anthropicJsonToOpenAiChatCompletion(
      {
        id: "msg_cache_1",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "Done." }],
        stop_reason: "end_turn",
        usage: {
          input_tokens: 1_200,
          cache_read_input_tokens: 6_800,
          cache_creation_input_tokens: 400,
          output_tokens: 95
        }
      },
      "claude-sonnet-4-6"
    )
    const jsonUsage = jsonComp["usage"] as Record<string, unknown>
    expect(jsonUsage["prompt_tokens"]).toBe(8_400)
    expect(jsonUsage["completion_tokens"]).toBe(95)
    expect(jsonUsage["total_tokens"]).toBe(8_495)
    expect(jsonUsage["prompt_tokens_details"]).toEqual({
      cached_tokens: 6_800,
      cache_write_tokens: 400
    })

    // Streaming SSE translation preserves inclusive prompt_tokens + cached & cache_write tokens
    const rawAnthSse = [
      'data: {"type":"message_start","message":{"id":"msg_s1","usage":{"input_tokens":900,"cache_read_input_tokens":7100,"cache_creation_input_tokens":200}}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Cached reply"}}\n\n',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}\n\n',
      'data: {"type":"message_stop"}\n\n'
    ].join("")
    const openAiSse = await readStreamText(
      anthropicSseToOpenAiSse(streamFromText(rawAnthSse), "claude-sonnet-4-6")
    )
    const usageLine = openAiSse
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l.includes('"usage"'))
      .pop()
    expect(usageLine).toBeDefined()
    const parsedUsageChunk = JSON.parse(usageLine!.slice(6)) as {
      usage: {
        prompt_tokens: number
        completion_tokens: number
        prompt_tokens_details: { cached_tokens: number; cache_write_tokens?: number }
      }
    }
    expect(parsedUsageChunk.usage.prompt_tokens).toBe(8_200)
    expect(parsedUsageChunk.usage.completion_tokens).toBe(42)
    expect(parsedUsageChunk.usage.prompt_tokens_details).toEqual({
      cached_tokens: 7_100,
      cache_write_tokens: 200
    })
  })

  it("maps Gemini cachedContentTokenCount -> cached_tokens, sorts Gemini/inference tools deterministically, and enforces include_usage", async () => {
    const g1 = openaiToGeminiRequest({
      model: "google/gemini-4-neon",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { type: "function", function: { name: "write", parameters: { type: "object" } } },
        { type: "function", function: { name: "edit", parameters: { type: "object" } } }
      ]
    })
    const decls = ((g1.payload["tools"] as Array<{ functionDeclarations: Array<{ name: string }> }>)[0]!)
      .functionDeclarations
    expect(decls.map((d) => d.name)).toEqual(["edit", "write"])

    const gemSse = [
      'data: {"candidates":[{"content":{"parts":[{"text":"hi"}]}}],"usageMetadata":{"promptTokenCount":9500,"candidatesTokenCount":50,"cachedContentTokenCount":7200}}\n\n',
      'data: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":9500,"candidatesTokenCount":60,"cachedContentTokenCount":7200}}\n\n'
    ].join("")
    const mappedSse = await readStreamText(
      geminiSseToOpenAiSse(streamFromText(gemSse), "gemini-4-neon")
    )
    const usageLine = mappedSse
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l.includes('"usage"'))
      .pop()
    expect(usageLine).toBeDefined()
    const parsed = JSON.parse(usageLine!.slice(6)) as {
      usage: { prompt_tokens: number; prompt_tokens_details: { cached_tokens: number } }
    }
    expect(parsed.usage.prompt_tokens).toBe(9_500)
    expect(parsed.usage.prompt_tokens_details.cached_tokens).toBe(7_200)

    const gemJson = geminiJsonToOpenAiChatCompletion(
      {
        candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
        usageMetadata: {
          promptTokenCount: 8_000,
          candidatesTokenCount: 25,
          cachedContentTokenCount: 6_400
        }
      },
      "gemini-4-neon"
    )
    expect(
      ((gemJson["usage"] as Record<string, unknown>)["prompt_tokens_details"] as Record<string, unknown>)[
        "cached_tokens"
      ]
    ).toBe(6_400)

    const norm = normalizeInferenceRequestBody({
      model: "google/gemini-4-neon",
      stream: true,
      messages: [{ role: "user", content: "hello" }],
      tools: [
        { type: "function", function: { name: "zeta", parameters: {} } },
        { type: "function", function: { name: "alpha", parameters: {} } }
      ]
    })
    expect(norm.ok).toBe(true)
    if (norm.ok) {
      expect(norm.value.upstreamBody["stream_options"]).toEqual({ include_usage: true })
      const normTools = norm.value.upstreamBody["tools"] as Array<{ function: { name: string } }>
      expect(normTools.map((t) => t.function.name)).toEqual(["alpha", "zeta"])
    }
  })

  it("propagates cacheRead > 0 and costMsat losslessly through parseWorkerLine and workerEventToCloudEventInput", () => {
    const rawLine = JSON.stringify({
      kind: "stats",
      input_tokens: 14_000,
      output_tokens: 320,
      cached_tokens: 11_000,
      cache_write_tokens: 500,
      reasoning_tokens: 80,
      ttft_ms: 190,
      decode_ms: 410,
      cost_usd_micros: 18_375
    })
    const parsed = parseWorkerLine(rawLine)
    expect(parsed).not.toBeNull()
    expect(parsed?.kind).toBe("stats")
    if (parsed?.kind === "stats") {
      expect(parsed.inputTokens).toBe(14_000)
      expect(parsed.cacheReadTokens).toBe(11_000)
      expect(parsed.cacheWriteTokens).toBe(500)
      expect(parsed.reasoningTokens).toBe(80)
      expect(parsed.costUsdMicros).toBe(18_375)
    }

    const cloudEv = workerEventToCloudEventInput(parsed!, 1_750_000_000_000)
    expect(cloudEv).not.toBeNull()
    expect(cloudEv?.kind).toBe("usage")
    expect(cloudEv?.usage).toMatchObject({
      input: 14_000,
      output: 320,
      cacheRead: 11_000,
      cacheWrite: 500,
      reasoning: 80,
      costUsdMicros: 18_375
    })
    expect(cloudEv?.costMsat).toBe(18_375)
  })

  it("keeps cloud OpenAgentsEngine system prefix & sorted tools byte-identical across turns and propagates provider cached_tokens > 0", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-prompt-cache-engine-"))
    const cfgDir = path.join(tmpDir, "cfg")
    await fs.mkdir(cfgDir, { recursive: true })
    const capturedBodies: Array<Record<string, unknown>> = []
    let callNum = 0

    const mockServer = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      capturedBodies.push(body)
      callNum += 1
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const usagePayload =
        callNum === 1
          ? {
              prompt_tokens: 7_300,
              completion_tokens: 20,
              prompt_tokens_details: { cached_tokens: 0 }
            }
          : {
              prompt_tokens: 7_450,
              completion_tokens: 25,
              prompt_tokens_details: { cached_tokens: 6_800 }
            }
      res.write(
        `data: ${JSON.stringify({
          id: `cmpl_${callNum}`,
          object: "chat.completion.chunk",
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta: { role: "assistant", content: `Reply ${callNum}` }, finish_reason: null }]
        })}\n\n`
      )
      res.write(
        `data: ${JSON.stringify({
          id: `cmpl_${callNum}`,
          object: "chat.completion.chunk",
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: usagePayload
        })}\n\n`
      )
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const port = await getFreePort()
    await new Promise<void>((r) => mockServer.listen(port, "127.0.0.1", r))

    const tracker = createStepUsageTracker()
    const statsEmitted: Array<ReturnType<typeof tracker>> = []

    const engine = new OpenAgentsEngine({
      cwd: tmpDir,
      configDir: cfgDir,
      databasePath: ":memory:",
      apiOrigin: `http://127.0.0.1:${port}`,
      inferenceUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
      requireAuth: false,
      harness: { enabled: true, gitSnapshot: false, multiRepoDiscovery: false },
      onEvent: (ev: OpenAgentsEngineEvent) => {
        if (ev.kind === "usage") {
          const delta = tracker({
            sessionId: ev.sessionId,
            model: ev.model,
            inputTokens: ev.inputTokens,
            outputTokens: ev.outputTokens,
            reasoningTokens: ev.reasoningTokens,
            cacheReadTokens: ev.cacheReadTokens,
            cacheWriteTokens: ev.cacheWriteTokens,
            costUsd: ev.costUsd
          })
          if (delta) statsEmitted.push(delta)
        }
      }
    })

    try {
      await engine.sendPrompt("Turn 1 prompt", { model: "google/gemini-4-neon" })
      await engine.waitForIdle()
      await engine.sendPrompt("Turn 2 follow-up", { model: "google/gemini-4-neon" })
      await engine.waitForIdle()

      // Filter out any title-gen helper calls without tools
      const mainBodies = capturedBodies.filter(
        (b) => Array.isArray(b["tools"]) && (b["tools"] as Array<unknown>).length > 0
      )
      expect(mainBodies.length).toBeGreaterThanOrEqual(2)

      const extractSys = (b: Record<string, unknown>) =>
        (b["messages"] as Array<Record<string, unknown>>)
          .filter((m) => m["role"] === "system" || m["role"] === "developer")
          .map((m) => String(m["content"] ?? ""))
          .join("\n")

      const sys1 = extractSys(mainBodies[0]!)
      const sys2 = extractSys(mainBodies[1]!)
      expect(sys1.length).toBeGreaterThan(0)
      expect(sys2).toBe(sys1)

      const toolNames1 = (mainBodies[0]!["tools"] as Array<{ function?: { name?: string } }>).map(
        (t) => t.function?.name ?? ""
      )
      const toolNames2 = (mainBodies[1]!["tools"] as Array<{ function?: { name?: string } }>).map(
        (t) => t.function?.name ?? ""
      )
      expect(toolNames1).toEqual([...toolNames1].sort((a, b) => a.localeCompare(b)))
      expect(toolNames2).toEqual(toolNames1)

      // Step 2 reported cached_tokens = 6_800 -> must propagate as cache_read_tokens > 0!
      const cachedStep = statsEmitted.find((s) => (s?.cache_read_tokens ?? 0) > 0)
      expect(cachedStep).toBeDefined()
      expect(cachedStep!.cache_read_tokens).toBe(6_800)
      expect(cachedStep!.cached_tokens).toBe(6_800)
      expect(cachedStep!.input_tokens).toBe(7_450)
    } finally {
      await engine.close()
      await new Promise<void>((r) => mockServer.close(() => r()))
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }, 20_000)

  it("coalesces 120 live-streamed text_delta tokens into O(segments) durable rows while keeping live SSE per-token and lossless replay on completion and cancel", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-delta-coalesce-"))
    const mockWorkerPath = path.join(tmpDir, "mock-worker.mjs")
    const wsDir = path.join(tmpDir, "ws")
    await fs.mkdir(wsDir, { recursive: true })

    // Mock worker streams 120 individual token chunks (60 before tool call, 60 after) for Turn 1
    // at 5ms cadence (600ms total > legacy 250ms debounce!), and 50 chunks then cancel for Turn 2.
    await fs.writeFile(
      mockWorkerPath,
      `#!/usr/bin/env node
import readline from "node:readline"
process.stdout.write(JSON.stringify({ kind: "ready", model: "google/gemini-4-neon" }) + "\\n")
const rl = readline.createInterface({ input: process.stdin })
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\\n")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

rl.on("line", async (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (typeof msg.task !== "string") return
  if (msg.task.includes("ESSAY_WITH_TOOL")) {
    for (let i = 0; i < 60; i += 1) {
      emit({ kind: "reply", text: "A" + i + " " })
      await sleep(5)
    }
    emit({ kind: "command", command: "echo hi", exit: 0, timed_out: false, output: "hi\\n" })
    for (let i = 0; i < 60; i += 1) {
      emit({ kind: "reply", text: "B" + i + " " })
      await sleep(5)
    }
    emit({
      kind: "stats",
      input_tokens: 14500,
      output_tokens: 240,
      cached_tokens: 11200,
      cache_read_tokens: 11200
    })
    emit({ kind: "ended", ending: "finished", text: "" })
  } else if (msg.task.includes("CANCEL_MID_STREAM")) {
    for (let i = 0; i < 50; i += 1) {
      emit({ kind: "reply", text: "C" + i + " " })
      await sleep(5)
    }
    emit({ kind: "ended", ending: "stopped", text: "" })
  }
})
`,
      { mode: 0o755 }
    )

    const recordedCallbacks: Array<{
      readonly turn: string
      readonly events: ReadonlyArray<Record<string, unknown>>
    }> = []
    const cbPort = await getFreePort()
    let eventSeq = 0
    const cbServer = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const raw = Buffer.concat(chunks).toString("utf8")
      let parsed: Record<string, unknown> = {}
      if (raw.trim().length > 0) {
        try {
          parsed = JSON.parse(raw) as Record<string, unknown>
        } catch {
          parsed = {}
        }
      }
      if (req.url === "/api/internal/sandbox/events" && Array.isArray(parsed["events"])) {
        const events = parsed["events"] as ReadonlyArray<Record<string, unknown>>
        recordedCallbacks.push({
          turn: typeof parsed["turn"] === "string" ? parsed["turn"] : "",
          events
        })
        eventSeq += events.length
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true, lastEventId: eventSeq }))
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((r) => cbServer.listen(cbPort, "127.0.0.1", r))

    const bridgePort = await getFreePort()
    const bridgeToken = "coalesce-test-token"
    const bridgePath = path.resolve(process.cwd(), "src/sandbox/bridge-server.ts")
    let bridge: ChildProcess | null = null
    const sseAbort = new AbortController()
    const liveReplyFrames: Array<string> = []

    try {
      bridge = spawn(process.execPath, ["--experimental-strip-types", bridgePath], {
        env: {
          ...process.env,
          PORT: String(bridgePort),
          OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
          OA_SANDBOX_BRIDGE_TOKEN: bridgeToken,
          OA_WORKER_BIN: mockWorkerPath,
          OA_SANDBOX_WORKSPACE: wsDir,
          OA_PERSIST_DELTA_CHECKPOINT_MS: "4000",
          OA_PERSIST_DELTA_CHECKPOINT_BYTES: "8192",
          OA_CONTROL_PLANE_EVENTS_URL: `http://127.0.0.1:${cbPort}/api/internal/sandbox/events`,
          CONVEX_URL: "",
          OA_CONVEX_URL: "",
          CONVEX_DEPLOY_KEY: ""
        },
        stdio: ["ignore", "pipe", "pipe"]
      })

      await waitForBridgeReady(`http://127.0.0.1:${bridgePort}/health`, {
        "x-oa-sandbox-token": bridgeToken
      })

      // Connect live NDJSON stream reader BEFORE starting turns to verify fine-grained per-token delivery
      const sseRes = await fetch(
        `http://127.0.0.1:${bridgePort}/sessions/sess_coalesce_1/stream`,
        {
          headers: { "x-oa-sandbox-token": bridgeToken },
          signal: sseAbort.signal
        }
      )
      expect(sseRes.ok).toBe(true)
      const sseReader = sseRes.body!.getReader()
      const ssePump = (async () => {
        const decoder = new TextDecoder()
        let buf = ""
        try {
          while (true) {
            const { done, value } = await sseReader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            let nl = buf.indexOf("\n")
            while (nl !== -1) {
              const line = buf.slice(0, nl).trim()
              buf = buf.slice(nl + 1)
              if (line.length > 0) {
                try {
                  const frame = JSON.parse(line) as Record<string, unknown>
                  if (frame["kind"] === "reply" && typeof frame["text"] === "string") {
                    liveReplyFrames.push(frame["text"])
                  }
                } catch {
                  // ignore
                }
              }
              nl = buf.indexOf("\n")
            }
          }
        } catch {
          // aborted during teardown
        }
      })()

      // Turn 1: 120 streamed chunks split around a tool call
      const res1 = await fetch(`http://127.0.0.1:${bridgePort}/sessions/sess_coalesce_1/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          accountId: "wos_coalesce_test",
          turnId: "trn_coalesce_1",
          task: "ESSAY_WITH_TOOL",
          model: "google/gemini-4-neon",
          repos: []
        })
      })
      expect(res1.status).toBe(202)
      await waitUntil(() =>
        recordedCallbacks.some(
          (c) => c.turn === "trn_coalesce_1" && c.events.some((e) => e["kind"] === "completed")
        )
      )

      const expectedPreTool = Array.from({ length: 60 }, (_, i) => `A${i} `).join("")
      const expectedPostTool = Array.from({ length: 60 }, (_, i) => `B${i} `).join("")
      const expectedTurn1Full = expectedPreTool + expectedPostTool

      // 1. Live SSE received all 120 fine-grained per-token reply frames
      await waitUntil(() => liveReplyFrames.length >= 120)
      expect(liveReplyFrames.slice(0, 120).join("")).toBe(expectedTurn1Full)

      // 2. Durable persistence coalesced 120 tokens into ONLY 2 segments (pre-tool + post-tool)!
      const t1Events = recordedCallbacks
        .filter((c) => c.turn === "trn_coalesce_1")
        .flatMap((c) => c.events)
      const t1TextDeltas = t1Events.filter((e) => e["kind"] === "text_delta")
      expect(t1TextDeltas.length).toBe(2)
      expect(t1TextDeltas[0]!["text"]).toBe(expectedPreTool)
      expect(t1TextDeltas[1]!["text"]).toBe(expectedPostTool)

      // 3. Usage event carries cacheRead = 11_200 > 0 end-to-end
      const t1Usage = t1Events.find((e) => e["kind"] === "usage")
      expect(t1Usage).toBeDefined()
      expect((t1Usage!["usage"] as Record<string, unknown>)["cacheRead"]).toBe(11_200)

      // 4. Replaying coalesced events reconstructs the EXACT same snapshot as replaying all 120 raw per-token chunks!
      const toCloudEvent = (ev: Record<string, unknown>, idx: number, turnId: string): CloudChatEvent => ({
        eventId: idx + 1,
        conversation: "sess_coalesce_1",
        turn: turnId,
        sequence: idx + 1,
        kind: ev["kind"] as CloudChatEvent["kind"],
        text: typeof ev["text"] === "string" ? ev["text"] : "",
        toolId: typeof ev["toolId"] === "string" ? ev["toolId"] : "",
        toolName: typeof ev["toolName"] === "string" ? ev["toolName"] : "",
        toolArgs: typeof ev["toolArgs"] === "string" ? ev["toolArgs"] : "",
        diff: typeof ev["diff"] === "string" ? ev["diff"] : "",
        failed: ev["failed"] === true,
        approvalStatus: "",
        compute: "sandbox",
        model: "google/gemini-4-neon",
        costMsat: typeof ev["costMsat"] === "number" ? ev["costMsat"] : 0,
        sourceDevice: "cloud-sandbox",
        workspace: wsDir,
        usage: null,
        stopReason: typeof ev["stopReason"] === "string" ? ev["stopReason"] : "",
        createdAtMs: Number(ev["createdAtMs"] ?? 1_750_000_000_000)
      })
      const replayedCoalesced = foldCloudEventsToSnapshot(
        "sess_coalesce_1",
        { title: "Test", workspace: wsDir, lastEventId: t1Events.length },
        t1Events.map((ev, idx) => toCloudEvent(ev, idx, "trn_coalesce_1"))
      )
      const expandedRawT1Events: Array<Record<string, unknown>> = []
      for (const ev of t1Events) {
        if (ev["kind"] === "text_delta" && typeof ev["text"] === "string") {
          for (const piece of ev["text"].match(/\S+\s*/g) ?? [ev["text"]]) {
            expandedRawT1Events.push({ ...ev, text: piece })
          }
        } else {
          expandedRawT1Events.push(ev)
        }
      }
      const replayedUncoalesced = foldCloudEventsToSnapshot(
        "sess_coalesce_1",
        { title: "Test", workspace: wsDir, lastEventId: expandedRawT1Events.length },
        expandedRawT1Events.map((ev, idx) => toCloudEvent(ev, idx, "trn_coalesce_1"))
      )
      expect(
        replayedCoalesced.messages.map((m) => ({
          role: m.role,
          text: m.text,
          thinking: m.thinking,
          tools: m.tools.map((t) => ({ name: t.command ?? t.path, output: t.output }))
        }))
      ).toEqual(
        replayedUncoalesced.messages.map((m) => ({
          role: m.role,
          text: m.text,
          thinking: m.thinking,
          tools: m.tools.map((t) => ({ name: t.command ?? t.path, output: t.output }))
        }))
      )
      expect(t1TextDeltas.map((e) => String(e["text"])).join("")).toBe(expectedTurn1Full)

      // Turn 2: 50 chunks then mid-stream cancel -> 1 durable text_delta segment, zero lost text!
      const beforeT2LiveCount = liveReplyFrames.length
      const res2 = await fetch(`http://127.0.0.1:${bridgePort}/sessions/sess_coalesce_1/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          accountId: "wos_coalesce_test",
          turnId: "trn_coalesce_cancel_2",
          task: "CANCEL_MID_STREAM",
          model: "google/gemini-4-neon",
          repos: []
        })
      })
      expect(res2.status).toBe(202)
      await waitUntil(() =>
        recordedCallbacks.some(
          (c) =>
            c.turn === "trn_coalesce_cancel_2" && c.events.some((e) => e["kind"] === "cancelled")
        )
      )

      const expectedCancelText = Array.from({ length: 50 }, (_, i) => `C${i} `).join("")
      await waitUntil(() => liveReplyFrames.length >= beforeT2LiveCount + 50)
      expect(liveReplyFrames.slice(beforeT2LiveCount, beforeT2LiveCount + 50).join("")).toBe(
        expectedCancelText
      )

      const t2Events = recordedCallbacks
        .filter((c) => c.turn === "trn_coalesce_cancel_2")
        .flatMap((c) => c.events)
      const t2TextDeltas = t2Events.filter((e) => e["kind"] === "text_delta")
      expect(t2TextDeltas.length).toBe(1)
      expect(t2TextDeltas[0]!["text"]).toBe(expectedCancelText)
      const replayedCancel = foldCloudEventsToSnapshot(
        "sess_coalesce_1",
        { title: "Test", workspace: wsDir, lastEventId: t2Events.length },
        t2Events.map((ev, idx) => toCloudEvent(ev, idx, "trn_coalesce_cancel_2"))
      )
      expect(
        replayedCancel.messages
          .filter((m) => m.role === "assistant")
          .map((m) => m.text)
          .join("")
      ).toBe(expectedCancelText)
      const cancelUsageIdx = t2Events.findIndex((e) => e["kind"] === "usage")
      const cancelTermIdx = t2Events.findIndex((e) => e["kind"] === "cancelled")
      expect(cancelUsageIdx).toBeGreaterThanOrEqual(0)
      expect(cancelTermIdx).toBeGreaterThan(cancelUsageIdx)

      sseAbort.abort()
      await ssePump
    } finally {
      sseAbort.abort()
      if (bridge && bridge.exitCode === null) bridge.kill("SIGKILL")
      await new Promise<void>((r) => cbServer.close(() => r()))
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }, 25_000)

  it.effect(
    "defense-in-depth: sync:applySync coalesces adjacent text_delta events into O(segments) Effuse SQL rows losslessly",
    () =>
      Effect.gen(function* () {
        const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } })
        try {
          const booted = yield* syncRuntime.ensureBooted
          const accountId = "wos_sync_coalesce_1"
          const conversation = "conv_sync_coalesce_1"
          const turn = "trn_sync_coalesce_1"
          const actor = {
            id: accountId,
            accountId,
            isInternalAdmin: true,
            authMethod: "internal_secret" as const
          }

          const preEvents = Array.from({ length: 25 }, (_, i) => ({
            kind: "text_delta" as const,
            text: `P${i} `
          }))
          const postEvents = Array.from({ length: 25 }, (_, i) => ({
            kind: "text_delta" as const,
            text: `Q${i} `
          }))

          const syncRes = (yield* dispatchEffuseSyncRpc({
            kind: "mutate",
            path: "sync:applySync",
            args: {
              accountId,
              operation: "op_coalesce_batch_1",
              conversation,
              turn,
              compute: "sandbox",
              model: "google/gemini-4-neon",
              events: [
                ...preEvents,
                { kind: "tool_call", toolId: "tc1", toolName: "Read", toolArgs: "README.md" },
                { kind: "tool_result", toolId: "tc1", toolName: "Read", text: "ok" },
                ...postEvents,
                { kind: "completed", text: "", stopReason: "finished" }
              ]
            },
            actor,
            booted,
            requestOrigin: "http://localhost"
          })) as { readonly replayed: boolean; readonly lastEventId: number }

          expect(syncRes.replayed).toBe(false)
          const allEvents = (yield* dispatchEffuseSyncRpc({
            kind: "query",
            path: "events:listEvents",
            args: { conversationId: conversation, limit: 100 },
            actor,
            booted,
            requestOrigin: "http://localhost"
          })) as ReadonlyArray<{ readonly kind: string; readonly text: string }>
          const storedTextDeltas = allEvents.filter((e) => e.kind === "text_delta")
          expect(storedTextDeltas.length).toBe(2)
          expect(storedTextDeltas[0]!.text).toBe(preEvents.map((e) => e.text).join(""))
          expect(storedTextDeltas[1]!.text).toBe(postEvents.map((e) => e.text).join(""))
        } finally {
          yield* Effect.promise(() => syncRuntime.close())
        }
      })
  )
})
