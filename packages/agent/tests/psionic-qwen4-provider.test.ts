// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14338)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import {
  buildPsionicQwen4ModelDescriptor,
  PSIONIC_QWEN4_MODEL_DESCRIPTOR
} from "@openagentsinc/shared/provider-descriptors.ts"
import { estimateSessionContextPct } from "@openagentsinc/shared/usage.ts"
import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildPsionicQwen4WorkspaceContextPayload,
  DEFAULT_QWEN4_REPEAT_PENALTY,
  extractPsionicServerMetricsFromPayload,
  extractPsionicUsageFromPayload,
  forwardPsionicQwen4WorkspaceContext,
  MAX_QWEN4_GPU_TOP_K,
  MAX_QWEN4_WORKSPACE_CONTEXT_BYTES,
  pushQwen4WorkspaceContext,
  resolvePsionicQwen4PrefixPrewarmUrl,
  resolvePsionicQwen4WorkspaceContextUrl,
  wrapPsionicResponseForTelemetry
} from "../src/psionicProviderPlugin.ts"
import {
  buildPsionicQwen4ModelCapabilities,
  DEFAULT_QWEN4_BASE_URL,
  DEFAULT_QWEN4_CONTEXT_TOKENS,
  DEFAULT_QWEN4_OUTPUT_TOKENS,
  DEFAULT_QWEN4_TEMPERATURE,
  DEFAULT_QWEN4_TOP_K,
  DEFAULT_QWEN4_TOP_P,
  deriveLocalPsionicSessionTitle,
  extractQwen4ToolParamTypes,
  isLocalModelSelection,
  isPsionicErgoLocalModelId,
  isPsionicErgoModelId,
  isPsionicQwen4ModelId,
  isQwen4LocalModelSelection,
  isTextOnlyModelSelection,
  mapPsionicQwen4ReasoningEffort,
  MAX_QWEN4_CONTEXT_TOKENS,
  normalizePsionicQwen4ChatCompletionPayload,
  normalizePsionicQwen4RequestBody,
  OpenAgentsEngine,
  parseModelRef,
  parsePsionicQwen4XmlToolCalls,
  PSIONIC_PROVIDER_ID,
  PSIONIC_QWEN4_MODEL_ID,
  PSIONIC_QWEN4_VISION_OMITTED_TEXT,
  PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY,
  PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY,
  QWEN4_LOCAL_MODEL_OPTION_ID,
  resolveHarnessModelIdentity,
  resolvePsionicQwen4ChatCompletionsUrl,
  shouldBypassCloudAuthForSubmit,
  shouldEnterOfflineLocalOnlyMode,
  wrapPsionicQwen4ResponseForToolCalls,
  type OpenAgentsEngineEvent,
  type PsionicTurnTelemetry
} from "../src/index.ts"

const cleanupDirs: Array<string> = []
const cleanupServers: Array<http.Server> = []

afterEach(async () => {
  while (cleanupServers.length > 0) {
    const srv = cleanupServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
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

async function startMockQwen4Server(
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
  cleanupServers.push(server)
  const port = (server.address() as AddressInfo).port
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: async () => {
      const idx = cleanupServers.indexOf(server)
      if (idx >= 0) cleanupServers.splice(idx, 1)
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Array<Buffer> = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
}

function writeQwen4SseFrame(
  res: http.ServerResponse,
  id: string,
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  extras?: {
    readonly usage?: Record<string, unknown>
    readonly psionic_metrics?: Record<string, unknown>
  }
): void {
  res.write(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: 1,
      model: PSIONIC_QWEN4_MODEL_ID,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(extras?.usage ? { usage: extras.usage } : {}),
      ...(extras?.psionic_metrics ? { psionic_metrics: extras.psionic_metrics } : {})
    })}\n\n`
  )
}

describe("Psionic Qwen4-35B-A3B Provider Plugin & OpenAgentsEngine E2E (#14338)", () => {
  it("exports Qwen4 constants, matches aliases, preserves Inkling/Ergo isolation, and registers dynamic vision + 1M context capabilities with $0 cost", async () => {
    expect(PSIONIC_QWEN4_MODEL_ID).toBe("qwen4-35b-a3b")
    expect(DEFAULT_QWEN4_CONTEXT_TOKENS).toBe(262_144)
    expect(MAX_QWEN4_CONTEXT_TOKENS).toBe(1_048_576)
    expect(DEFAULT_QWEN4_OUTPUT_TOKENS).toBe(16_384)
    expect(DEFAULT_QWEN4_BASE_URL).toBe("http://127.0.0.1:8093/v1")
    expect(QWEN4_LOCAL_MODEL_OPTION_ID).toBe("psionic/qwen4-35b-a3b")

    for (const alias of [
      "qwen4-35b-a3b",
      "psionic/qwen4-35b-a3b",
      "qwen/qwen4-35b-a3b",
      "qwen4-35b",
      "psionic/qwen4-35b",
      "qwen4",
      "oa:qwen4",
      "psionic/qwen4-35b-a3b-q4"
    ]) {
      expect(isPsionicQwen4ModelId(alias)).toBe(true)
      expect(parseModelRef(alias)).toEqual({
        providerID: PSIONIC_PROVIDER_ID,
        id: PSIONIC_QWEN4_MODEL_ID
      })
    }

    expect(isPsionicQwen4ModelId("inkling-2-mini")).toBe(false)
    expect(isPsionicQwen4ModelId("psionic/ergo-e32-maya-s")).toBe(false)
    expect(isPsionicQwen4ModelId("openrouter/qwen/qwen3-coder")).toBe(false)
    expect(isPsionicErgoModelId("psionic/qwen4-35b-a3b")).toBe(false)
    expect(isPsionicErgoLocalModelId("psionic/qwen4-35b-a3b")).toBe(false)

    // Desktop & BYOK selection predicates: bypass cloud auth without triggering Inkling local sidecar prewarm
    expect(isQwen4LocalModelSelection(QWEN4_LOCAL_MODEL_OPTION_ID)).toBe(true)
    expect(isLocalModelSelection(QWEN4_LOCAL_MODEL_OPTION_ID)).toBe(false)
    expect(isTextOnlyModelSelection(QWEN4_LOCAL_MODEL_OPTION_ID)).toBe(false)
    expect(
      isTextOnlyModelSelection(QWEN4_LOCAL_MODEL_OPTION_ID, { qwen4VisionReady: false })
    ).toBe(true)
    expect(
      isTextOnlyModelSelection(QWEN4_LOCAL_MODEL_OPTION_ID, { qwen4VisionReady: true })
    ).toBe(false)
    expect(shouldBypassCloudAuthForSubmit(QWEN4_LOCAL_MODEL_OPTION_ID)).toBe(true)
    expect(
      shouldEnterOfflineLocalOnlyMode({
        offline: true,
        selectedModel: QWEN4_LOCAL_MODEL_OPTION_ID,
        hasInstalledLocalWeights: false
      })
    ).toBe(true)
    expect(resolveHarnessModelIdentity("psionic", PSIONIC_QWEN4_MODEL_ID)).toBe(
      "Qwen4 35B-A3B (Local · Psionic)"
    )

    // Shared descriptor & usage context estimation
    expect(PSIONIC_QWEN4_MODEL_DESCRIPTOR.inputModalities).toEqual(["text"])
    expect(buildPsionicQwen4ModelDescriptor({ visionReady: false }).inputModalities).toEqual([
      "text"
    ])
    expect(
      buildPsionicQwen4ModelDescriptor({ visionReady: true, contextWindow: 1_048_576 })
    ).toMatchObject({
      contextWindow: 1_048_576,
      maxOutputTokens: 16_384,
      inputModalities: ["text", "image"]
    })
    expect(
      estimateSessionContextPct(
        [
          {
            id: "m1",
            turn: 1,
            role: "user",
            text: "hello world",
            thinking: "",
            ending: null,
            streaming: false,
            tools: []
          }
        ],
        QWEN4_LOCAL_MODEL_OPTION_ID
      )
    ).toBe(1)

    // Loopback URL enforcement
    expect(resolvePsionicQwen4ChatCompletionsUrl(DEFAULT_QWEN4_BASE_URL)).toBe(
      "http://127.0.0.1:8093/v1/chat/completions"
    )
    expect(resolvePsionicQwen4ChatCompletionsUrl("http://localhost:8093")).toBe(
      "http://localhost:8093/v1/chat/completions"
    )
    expect(() => resolvePsionicQwen4ChatCompletionsUrl("https://127.0.0.1:8093/v1")).toThrow(
      /http:\/\//i
    )
    expect(() => resolvePsionicQwen4ChatCompletionsUrl("http://10.0.0.8:8093/v1")).toThrow(
      /loopback/i
    )

    // Capability helper & live OpenCode model catalog registration (vision off vs vision on + 1M context)
    const capsOff = buildPsionicQwen4ModelCapabilities({
      isQwen4VisionReady: () => false
    })
    expect(capsOff).toEqual({
      reasoning: true,
      toolcall: true,
      attachment: false,
      inputModalities: ["text"],
      contextLimit: 262_144,
      outputLimit: 16_384,
      costUsd: 0
    })

    const capsOn1M = buildPsionicQwen4ModelCapabilities({
      getQwen4ContextLimit: () => 1_048_576,
      isQwen4VisionReady: () => true
    })
    expect(capsOn1M).toEqual({
      reasoning: true,
      toolcall: true,
      attachment: true,
      inputModalities: ["text", "image"],
      contextLimit: 1_048_576,
      outputLimit: 16_384,
      costUsd: 0
    })

    // Verify live OpenCode `oc.model.list()` registration in both states
    const ws = makeTempDir("oa-qwen4-reg-ws-")
    const cfgOff = makeTempDir("oa-qwen4-reg-off-")
    const cfgOn = makeTempDir("oa-qwen4-reg-on-")

    const engineOff = new OpenAgentsEngine({
      cwd: ws,
      configDir: cfgOff,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        getContextLimit: () => 32_768,
        isQwen4VisionReady: () => false
      }
    })
    try {
      const ocOff = await engineOff.start()
      const listedOff = await Effect.runPromise(ocOff.model.list())
      const qwen4Off = listedOff.data.find(
        (m) => m.providerID === PSIONIC_PROVIDER_ID && m.id === PSIONIC_QWEN4_MODEL_ID
      )
      expect(qwen4Off).toBeDefined()
      expect(qwen4Off?.limit.context).toBe(262_144)
      expect(qwen4Off?.limit.output).toBe(16_384)
      expect(qwen4Off?.capabilities.tools).toBe(true)
      expect(qwen4Off?.capabilities.input).toEqual(["text"])
      expect(qwen4Off?.compatibility?.reasoningField).toBe("reasoning_content")
      expect(qwen4Off?.cost[0]?.input).toBe(0)
      expect(qwen4Off?.cost[0]?.output).toBe(0)
    } finally {
      await engineOff.close()
    }

    const engineOn = new OpenAgentsEngine({
      cwd: ws,
      configDir: cfgOn,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        getContextLimit: () => 32_768,
        getQwen4ContextLimit: () => 1_048_576,
        getQwen4ModelDisplayName: () => "Qwen4 35B-A3B (1M · Vision)",
        isQwen4VisionReady: () => true
      }
    })
    try {
      const ocOn = await engineOn.start()
      const listedOn = await Effect.runPromise(ocOn.model.list())
      const qwen4On = listedOn.data.find(
        (m) => m.providerID === PSIONIC_PROVIDER_ID && m.id === PSIONIC_QWEN4_MODEL_ID
      )
      expect(qwen4On).toBeDefined()
      expect(qwen4On?.name).toBe("Qwen4 35B-A3B (1M · Vision)")
      expect(qwen4On?.limit.context).toBe(1_048_576)
      expect(qwen4On?.limit.output).toBe(16_384)
      expect(qwen4On?.capabilities.tools).toBe(true)
      expect(qwen4On?.capabilities.input).toEqual(["text", "image"])
      expect(qwen4On?.cost[0]?.input).toBe(0)
      expect(qwen4On?.cost[0]?.output).toBe(0)
    } finally {
      await engineOn.close()
    }
  }, 30_000)

  it("maps reasoning_effort, injects preserve_thinking + Qwen4 sampling defaults, and conditionally preserves or omits vision parts", () => {
    expect(mapPsionicQwen4ReasoningEffort("low")).toBe("low")
    expect(mapPsionicQwen4ReasoningEffort("medium")).toBe("high")
    expect(mapPsionicQwen4ReasoningEffort("high")).toBe("high")
    expect(mapPsionicQwen4ReasoningEffort("xhigh")).toBe("xhigh")
    expect(mapPsionicQwen4ReasoningEffort("off")).toBe("off")
    expect(mapPsionicQwen4ReasoningEffort("none")).toBe("off")
    expect(mapPsionicQwen4ReasoningEffort(undefined, "low")).toBe("low")
    expect(mapPsionicQwen4ReasoningEffort(undefined, "medium")).toBe("high")

    const multimodalMessages = [
      {
        role: "user",
        content: [
          { type: "text", text: "Compare these UI mocks" },
          { type: "image_url", image_url: { url: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}` } },
          { type: "input_image", image_url: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}` },
          { type: "image", data: ONE_BY_ONE_PNG_BASE64 },
          { type: "audio", data: "UklGRg==" }
        ]
      }
    ]

    // 1. Vision NOT ready -> replaces all media parts with Qwen4 Vision companion install prompt
    const withoutVision = normalizePsionicQwen4RequestBody(
      {
        model: "psionic/qwen4-35b-a3b",
        stream: true,
        messages: multimodalMessages
      },
      {
        reasoningEffort: "medium",
        visionReady: false
      }
    )
    expect(withoutVision["model"]).toBe(PSIONIC_QWEN4_MODEL_ID)
    expect(withoutVision["temperature"]).toBe(0)
    expect(withoutVision["temperature"]).toBe(DEFAULT_QWEN4_TEMPERATURE)
    expect(withoutVision["repeat_penalty"]).toBe(DEFAULT_QWEN4_REPEAT_PENALTY)
    expect(withoutVision["presence_penalty"]).toBe(0)
    expect(withoutVision["frequency_penalty"]).toBe(0)
    expect(withoutVision["top_p"]).toBe(DEFAULT_QWEN4_TOP_P)
    expect(withoutVision["top_k"]).toBe(DEFAULT_QWEN4_TOP_K)
    expect(withoutVision["top_k"]).toBeLessThanOrEqual(MAX_QWEN4_GPU_TOP_K)
    expect(withoutVision["reasoning_effort"]).toBe("high")
    expect(withoutVision["preserve_thinking"]).toBe(true)
    expect(withoutVision["stream_options"]).toEqual({ include_usage: true })
    expect(
      ((withoutVision["messages"] as Array<Record<string, unknown>>)[0]?.["content"] as Array<unknown>)
    ).toEqual([
      { type: "text", text: "Compare these UI mocks" },
      { type: "text", text: PSIONIC_QWEN4_VISION_OMITTED_TEXT },
      { type: "text", text: PSIONIC_QWEN4_VISION_OMITTED_TEXT },
      { type: "text", text: PSIONIC_QWEN4_VISION_OMITTED_TEXT },
      { type: "text", text: PSIONIC_QWEN4_VISION_OMITTED_TEXT }
    ])

    // 2. Vision READY -> preserves image_url, input_image, and image untouched while omitting unsupported audio!
    const withVision = normalizePsionicQwen4RequestBody(
      {
        model: "qwen/qwen4-35b-a3b",
        reasoning_effort: "xhigh",
        messages: multimodalMessages
      },
      {
        reasoningEffort: "low",
        visionReady: true
      }
    )
    expect(withVision["reasoning_effort"]).toBe("xhigh")
    expect(withVision["preserve_thinking"]).toBe(true)
    const visionParts = (withVision["messages"] as Array<Record<string, unknown>>)[0]?.[
      "content"
    ] as Array<Record<string, unknown>>
    expect(visionParts[0]).toEqual({ type: "text", text: "Compare these UI mocks" })
    expect(visionParts[1]).toEqual({
      type: "image_url",
      image_url: { url: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}` }
    })
    expect(visionParts[2]).toEqual({
      type: "input_image",
      image_url: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}`
    })
    expect(visionParts[3]).toEqual({
      type: "image",
      data: ONE_BY_ONE_PNG_BASE64
    })
    expect(visionParts[4]?.["type"]).toBe("text")
    expect(String(visionParts[4]?.["text"])).toContain("does not support audio/video")

    // 3. Mild repeat signal (`repeatSamplingBump: 1`) keeps greedy `temperature: 0` & zero penalties so `dvocab` stays active!
    const mildRepeat = normalizePsionicQwen4RequestBody(
      {
        model: PSIONIC_QWEN4_MODEL_ID,
        messages: [{ role: "user", content: "continue coding" }]
      },
      {
        reasoningEffort: "medium",
        repeatSamplingBump: 1
      }
    )
    expect(mildRepeat["temperature"]).toBe(0)
    expect(mildRepeat["repeat_penalty"]).toBe(1.0)
    expect(mildRepeat["presence_penalty"]).toBe(0)
    expect(mildRepeat["frequency_penalty"]).toBe(0)

    // 4. Explicit creative turn (`temperature > 0`) caps `top_k` to <= 40 (<= 64 GPU fast-path)!
    const explicitCreative = normalizePsionicQwen4RequestBody({
      model: PSIONIC_QWEN4_MODEL_ID,
      temperature: 0.7,
      top_k: 250,
      messages: [{ role: "user", content: "brainstorm names" }]
    })
    expect(explicitCreative["temperature"]).toBe(0.7)
    expect(explicitCreative["top_k"]).toBe(40)
    expect(Number(explicitCreative["top_k"])).toBeLessThanOrEqual(MAX_QWEN4_GPU_TOP_K)
    expect(explicitCreative["repeat_penalty"]).toBe(1.0)
    expect(explicitCreative["presence_penalty"]).toBe(0)
    expect(explicitCreative["frequency_penalty"]).toBe(0)

    // 5. Disabled thinking (`enable_thinking: false`) + severe degeneration loop (`repeatSamplingBump: 2`)
    const disabledThinkingBumped = normalizePsionicQwen4RequestBody(
      {
        model: PSIONIC_QWEN4_MODEL_ID,
        enable_thinking: false,
        top_k: 128,
        messages: [{ role: "user", content: "hi" }]
      },
      {
        reasoningEffort: "high",
        repeatSamplingBump: 2
      }
    )
    expect(disabledThinkingBumped["reasoning_effort"]).toBe("off")
    expect(disabledThinkingBumped["temperature"]).toBe(1.0)
    expect(disabledThinkingBumped["top_k"]).toBe(40)
    expect(Number(disabledThinkingBumped["top_k"])).toBeLessThanOrEqual(MAX_QWEN4_GPU_TOP_K)
    expect(disabledThinkingBumped["repeat_penalty"]).toBe(1.0)
    expect(disabledThinkingBumped["presence_penalty"]).toBe(PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY)
    expect(disabledThinkingBumped["frequency_penalty"]).toBe(
      PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY
    )
  })

  it("normalizes raw Qwen4 XML <tool_call> blocks across JSON and arbitrary chunk-split SSE streams with schema-aware types", async () => {
    const schemaMap = extractQwen4ToolParamTypes([
      {
        type: "function",
        function: {
          name: "read",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string" },
              offset: { type: "integer" },
              rawId: { type: "string" }
            }
          }
        }
      }
    ])

    const xmlSample = [
      "Let me read the target file first.",
      "<tool_call>",
      "<function=read>",
      "<parameter=path>",
      "/tmp/example.ts",
      "</parameter>",
      "<parameter=offset>",
      "42",
      "</parameter>",
      "<parameter=rawId>",
      "007",
      "</parameter>",
      "</function>",
      "</tool_call>"
    ].join("\n")

    const parsed = parsePsionicQwen4XmlToolCalls(xmlSample, schemaMap)
    expect(parsed.mutated).toBe(true)
    expect(parsed.cleanedContent).toBe("Let me read the target file first.")
    expect(parsed.toolCalls).toHaveLength(1)
    expect(parsed.toolCalls[0]?.name).toBe("read")
    expect(JSON.parse(parsed.toolCalls[0]!.argumentsJson)).toEqual({
      path: "/tmp/example.ts",
      offset: 42,
      rawId: "007"
    })

    // Non-streaming JSON payload normalization
    const jsonNorm = normalizePsionicQwen4ChatCompletionPayload(
      {
        id: "cmpl-qwen4-json",
        object: "chat.completion",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              role: "assistant",
              reasoning_content: "Thinking...",
              content: xmlSample
            }
          }
        ]
      },
      schemaMap
    )
    expect(jsonNorm.mutated).toBe(true)
    const choice0 = (jsonNorm.payload["choices"] as Array<Record<string, unknown>>)[0]!
    expect(choice0["finish_reason"]).toBe("tool_calls")
    const msg0 = choice0["message"] as Record<string, unknown>
    expect(msg0["content"]).toBe("Let me read the target file first.")
    expect(msg0["tool_calls"]).toEqual([
      {
        id: "call_qwen4_1",
        type: "function",
        function: {
          name: "read",
          arguments: JSON.stringify({ path: "/tmp/example.ts", offset: 42, rawId: "007" })
        }
      }
    ])

    // Token-split SSE stream (including `<div` false-positive prefix check + split `<tool_call>`)
    const sseChunks = [
      `data: ${JSON.stringify({
        id: "cmpl-sse-1",
        object: "chat.completion.chunk",
        created: 1,
        model: PSIONIC_QWEN4_MODEL_ID,
        choices: [{ index: 0, delta: { role: "assistant", content: "Checking <" }, finish_reason: null }]
      })}\n\n`,
      `data: ${JSON.stringify({
        id: "cmpl-sse-1",
        object: "chat.completion.chunk",
        created: 1,
        model: PSIONIC_QWEN4_MODEL_ID,
        choices: [{ index: 0, delta: { content: "div> tag.\n<tool_" }, finish_reason: null }]
      })}\n\n`,
      `data: ${JSON.stringify({
        id: "cmpl-sse-1",
        object: "chat.completion.chunk",
        created: 1,
        model: PSIONIC_QWEN4_MODEL_ID,
        choices: [
          {
            index: 0,
            delta: {
              content: "call>\n<function=read>\n<parameter=path>\n/tmp/split.ts\n</parameter>\n</function>\n</tool_call>"
            },
            finish_reason: null
          }
        ]
      })}\n\n`,
      `data: ${JSON.stringify({
        id: "cmpl-sse-1",
        object: "chat.completion.chunk",
        created: 1,
        model: PSIONIC_QWEN4_MODEL_ID,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 20 }
      })}\n\n`,
      "data: [DONE]\n\n"
    ]

    const encoder = new TextEncoder()
    const rawSseResp = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of sseChunks) {
            controller.enqueue(encoder.encode(part))
          }
          controller.close()
        }
      }),
      { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } }
    )

    const wrappedResp = wrapPsionicQwen4ResponseForToolCalls(rawSseResp, {
      toolParamTypes: schemaMap
    })
    const outSseText = await wrappedResp.text()
    const frames = outSseText
      .split("\n\n")
      .map((b) => b.trim())
      .filter((b) => b.startsWith("data:") && b !== "data: [DONE]")
      .map((b) => JSON.parse(b.slice(5).trim()) as Record<string, unknown>)

    const combinedVisibleContent = frames
      .map((f) => {
        const c = (f["choices"] as Array<Record<string, unknown>>)[0]
        const d = c?.["delta"] as Record<string, unknown> | undefined
        return typeof d?.["content"] === "string" ? d["content"] : ""
      })
      .join("")
    expect(combinedVisibleContent.trim()).toBe("Checking <div> tag.")
    expect(combinedVisibleContent).not.toContain("<tool_call>")

    const toolCallFrames = frames.filter((f) => {
      const c = (f["choices"] as Array<Record<string, unknown>>)[0]
      const d = c?.["delta"] as Record<string, unknown> | undefined
      return Array.isArray(d?.["tool_calls"]) && d["tool_calls"].length > 0
    })
    expect(toolCallFrames).toHaveLength(1)
    const emittedTc = (
      ((toolCallFrames[0]!["choices"] as Array<Record<string, unknown>>)[0]!["delta"] as Record<
        string,
        unknown
      >)["tool_calls"] as Array<Record<string, unknown>>
    )[0]!
    expect(emittedTc["function"]).toEqual({
      name: "read",
      arguments: JSON.stringify({ path: "/tmp/split.ts" })
    })

    const finishFrame = frames[frames.length - 1]!
    expect((finishFrame["choices"] as Array<Record<string, unknown>>)[0]?.["finish_reason"]).toBe(
      "tool_calls"
    )
    expect(finishFrame["usage"]).toEqual({ prompt_tokens: 100, completion_tokens: 20 })
  })

  it("runs live loopback HTTP/SSE turns with vision pass-through toggle, XML + native tool calls, and MTP telemetry", async () => {
    const workspace = makeTempDir("oa-qwen4-live-ws-")
    const cfgDirOff = makeTempDir("oa-qwen4-live-cfg-off-")
    const cfgDirOn = makeTempDir("oa-qwen4-live-cfg-on-")
    const secretFile = path.join(workspace, "qwen4-note.txt")
    fs.writeFileSync(secretFile, "qwen4-loopback-verified-99\n", "utf8")

    const receivedBodies: Array<Record<string, unknown>> = []
    const receivedWorkspaceContexts: Array<Record<string, unknown>> = []
    const telemetryEvents: Array<PsionicTurnTelemetry> = []
    let turnStep = 0

    const mock = await startMockQwen4Server(async (req, res) => {
      if (req.url === "/v1/workspace-context") {
        const ctxBody = await readJsonBody(req)
        receivedWorkspaceContexts.push(ctxBody)
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      expect(req.url).toBe("/v1/chat/completions")
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })

      // Auxiliary title requests have no tools
      if (tools.length === 0) {
        writeQwen4SseFrame(res, "q4-title", { role: "assistant", content: "Qwen4 Test" })
        writeQwen4SseFrame(res, "q4-title", {}, "stop")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      receivedBodies.push(body)
      turnStep += 1

      if (turnStep === 1) {
        // Turn 1 (visionReady === false): emit reasoning_content + fallback XML <tool_call> split across chunks!
        writeQwen4SseFrame(res, "q4-step-1", {
          role: "assistant",
          reasoning_content: "Vision is off; let me read qwen4-note.txt using a tool call."
        })
        writeQwen4SseFrame(res, "q4-step-1", {
          content: "<tool_"
        })
        writeQwen4SseFrame(res, "q4-step-1", {
          content: `call>\n<function=read>\n<parameter=path>\n${secretFile}\n</parameter>\n</function>\n</tool_call>`
        })
        writeQwen4SseFrame(res, "q4-step-1", {}, "stop", {
          usage: {
            prompt_tokens: 400,
            completion_tokens: 30,
            total_tokens: 430,
            prompt_tokens_details: { cached_tokens: 256 },
            completion_tokens_details: { reasoning_tokens: 14 }
          },
          psionic_metrics: {
            mtpActive: true,
            avgAccept: 2.5,
            decode_tok_s: 91.2,
            ttft_ms: 45
          }
        })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      if (turnStep === 2) {
        // Turn 1 continuation after tool result
        writeQwen4SseFrame(res, "q4-step-2", {
          role: "assistant",
          reasoning_content: "Read tool succeeded."
        })
        writeQwen4SseFrame(res, "q4-step-2", {
          content: "Read result: qwen4-loopback-verified-99."
        })
        writeQwen4SseFrame(res, "q4-step-2", {}, "stop", {
          usage: {
            prompt_tokens: 520,
            cached_tokens: 440,
            completion_tokens: 22,
            reasoning_tokens: 9
          },
          psionic_metrics: {
            mtp_active: true,
            avg_accept: 2.75,
            decode_tok_s: 95.4
          }
        })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      // Turn 2 (visionReady === true): verify native vision attachment pass-through
      writeQwen4SseFrame(res, "q4-step-3", {
        role: "assistant",
        reasoning_content: "Inspecting the inline PNG via Qwen4-VL mmproj."
      })
      writeQwen4SseFrame(res, "q4-step-3", {
        content: "Received inline image attachment cleanly."
      })
      writeQwen4SseFrame(res, "q4-step-3", {}, "stop", {
        usage: {
          prompt_tokens: 680,
          completion_tokens: 16,
          prompt_tokens_details: { cached_tokens: 500 },
          completion_tokens_details: { reasoning_tokens: 8 }
        },
        psionic_metrics: {
          mtpActive: false,
          avgAccept: 1.0,
          decodeTokPerSec: 64.0
        }
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events: Array<OpenAgentsEngineEvent> = []
    let inklingEnsureCalls = 0
    const engineVisionOff = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDirOff,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: null,
      psionic: {
        ensureServerBaseUrl: async () => {
          inklingEnsureCalls += 1
          return "http://127.0.0.1:18794/v1"
        },
        getContextLimit: () => 32_768,
        getReasoningEffort: () => "medium",
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl,
        getQwen4ContextLimit: () => 1_048_576,
        isQwen4MtpActive: () => false,
        isQwen4VisionReady: () => false,
        onTelemetry: (t) => telemetryEvents.push(t)
      },
      harness: { gitSnapshot: false },
      onEvent: (ev) => events.push(ev)
    })

    const engineVisionOn = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDirOn,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: null,
      psionic: {
        ensureServerBaseUrl: async () => {
          inklingEnsureCalls += 1
          return "http://127.0.0.1:18794/v1"
        },
        getContextLimit: () => 32_768,
        getReasoningEffort: () => "xhigh",
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl,
        getQwen4ContextLimit: () => 1_048_576,
        isQwen4MtpActive: () => true,
        isQwen4VisionReady: () => true,
        onTelemetry: (t) => telemetryEvents.push(t)
      },
      harness: { gitSnapshot: false },
      onEvent: (ev) => events.push(ev)
    })

    try {
      // Turn 1: visionReady === false -> image attachment replaced with Qwen4 Vision companion prompt,
      // XML <tool_call> executes `read` against disk and completes turn!
      await engineVisionOff.sendPrompt("Read qwen4-note.txt and check this image", {
        conversationId: "conv-qwen4-e2e-off",
        model: "psionic/qwen4-35b-a3b",
        attachments: [
          {
            mimeType: "image/png",
            data: ONE_BY_ONE_PNG_BASE64,
            name: "ui.png"
          }
        ]
      })
      await engineVisionOff.waitForIdle()

      expect(inklingEnsureCalls).toBe(0)
      expect(receivedBodies.length).toBe(2)

      const step1Body = receivedBodies[0]!
      expect(step1Body["model"]).toBe(PSIONIC_QWEN4_MODEL_ID)
      expect(step1Body["temperature"]).toBe(0)
      expect(step1Body["repeat_penalty"]).toBe(1.0)
      expect(step1Body["presence_penalty"]).toBe(0)
      expect(step1Body["frequency_penalty"]).toBe(0)
      expect(step1Body["top_p"]).toBe(0.95)
      expect(step1Body["top_k"]).toBe(40)
      expect(step1Body["reasoning_effort"]).toBe("high")
      expect(step1Body["preserve_thinking"]).toBe(true)
      const step1Json = JSON.stringify(step1Body["messages"] ?? [])
      expect(step1Json).toContain(PSIONIC_QWEN4_VISION_OMITTED_TEXT)
      expect(step1Json).not.toContain(ONE_BY_ONE_PNG_BASE64)

      // Step 2 includes real `read` tool output + `preserve_thinking: true` + prior `reasoning_content`
      const step2Body = receivedBodies[1]!
      expect(step2Body["preserve_thinking"]).toBe(true)
      const step2Json = JSON.stringify(step2Body["messages"] ?? [])
      expect(step2Json).toContain("qwen4-loopback-verified-99")
      expect(step2Json).toContain("Vision is off; let me read qwen4-note.txt using a tool call.")

      // Wait briefly if async fire-and-forget workspace-context POST is settling
      for (let i = 0; i < 10 && receivedWorkspaceContexts.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(receivedWorkspaceContexts.length).toBeGreaterThanOrEqual(1)
      expect(JSON.stringify(receivedWorkspaceContexts[0])).toContain("qwen4-loopback-verified-99")

      // Turn 2: visionReady === true -> image_url data URI passes straight through!
      await engineVisionOn.sendPrompt("Now inspect this screenshot with vision enabled", {
        conversationId: "conv-qwen4-e2e-vision",
        model: "qwen/qwen4-35b-a3b",
        attachments: [
          {
            mimeType: "image/png",
            data: ONE_BY_ONE_PNG_BASE64,
            name: "enabled.png"
          }
        ]
      })
      await engineVisionOn.waitForIdle()

      expect(receivedBodies.length).toBe(3)
      const step3Body = receivedBodies[2]!
      expect(step3Body["reasoning_effort"]).toBe("xhigh")
      expect(step3Body["preserve_thinking"]).toBe(true)
      const step3Json = JSON.stringify(step3Body["messages"] ?? [])
      expect(step3Json).toContain("image_url")
      expect(step3Json).toContain(ONE_BY_ONE_PNG_BASE64)
      expect(step3Json).not.toContain(PSIONIC_QWEN4_VISION_OMITTED_TEXT)

      const replies = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("\n")
      expect(replies).toContain("qwen4-loopback-verified-99")
      expect(replies).toContain("Received inline image attachment cleanly.")

      // Verify telemetry callback emitted modelId === "qwen4-35b-a3b", mtpActive -> dsparkActive, avgAccept, cachedTokens, reasoningTokens
      expect(telemetryEvents.length).toBeGreaterThanOrEqual(3)
      expect(telemetryEvents[0]).toMatchObject({
        modelId: "qwen4-35b-a3b",
        dsparkActive: true,
        avgAccept: 2.5,
        cachedTokens: 256,
        reasoningTokens: 14,
        costUsd: 0
      })
      expect(telemetryEvents[0]!.decodeTokPerSec).toBeGreaterThan(0)
      expect(telemetryEvents[1]).toMatchObject({
        modelId: "qwen4-35b-a3b",
        dsparkActive: true,
        avgAccept: 2.75,
        cachedTokens: 440,
        reasoningTokens: 9,
        costUsd: 0
      })
      expect(telemetryEvents[2]).toMatchObject({
        modelId: "qwen4-35b-a3b",
        dsparkActive: false,
        avgAccept: 1.0,
        cachedTokens: 500,
        reasoningTokens: 8,
        costUsd: 0
      })
    } finally {
      await engineVisionOff.close()
      await engineVisionOn.close()
      await mock.close()
    }
  }, 35_000)

  it("performs a single loopback restart via restartQwen4Server on connection reset/refused and never retries HTTP 400", async () => {
    const workspace = makeTempDir("oa-qwen4-retry-ws-")
    const cfg400 = makeTempDir("oa-qwen4-retry-400-")
    const cfgReset = makeTempDir("oa-qwen4-retry-reset-")

    // 1. HTTP 400 fails fast without calling restartQwen4Server or Inkling restartServer
    let hits400 = 0
    let qwen4Restarts400 = 0
    let inklingRestarts400 = 0
    const mock400 = await startMockQwen4Server(async (req, res) => {
      hits400 += 1
      await readJsonBody(req)
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: "invalid qwen4 schema" } }))
    })

    const events400: Array<OpenAgentsEngineEvent> = []
    const engine400 = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfg400,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        restartServer: async () => {
          inklingRestarts400 += 1
          return "http://127.0.0.1:18794/v1"
        },
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => mock400.baseUrl,
        restartQwen4Server: async () => {
          qwen4Restarts400 += 1
          return mock400.baseUrl
        }
      },
      onEvent: (ev) => events400.push(ev)
    })

    try {
      await engine400.sendPrompt("trigger 400", { model: "psionic/qwen4-35b-a3b" })
      await engine400.waitForIdle()
      expect(hits400).toBe(1)
      expect(qwen4Restarts400).toBe(0)
      expect(inklingRestarts400).toBe(0)
      const ended = events400.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended?.ending).toBe("error")
    } finally {
      await engine400.close()
      await mock400.close()
    }

    // 2. Connection reset on socket -> invokes restartQwen4Server() once (never Inkling restartServer) and recovers
    let resetHits = 0
    const resetServer = http.createServer((req) => {
      resetHits += 1
      req.socket.destroy()
    })
    await new Promise<void>((resolve) => resetServer.listen(0, "127.0.0.1", () => resolve()))
    cleanupServers.push(resetServer)
    const resetPort = (resetServer.address() as AddressInfo).port
    let currentQwen4Url = `http://127.0.0.1:${resetPort}/v1`

    let qwen4RestartCalls = 0
    let inklingRestartCalls = 0
    let recoveredHits = 0

    const eventsReset: Array<OpenAgentsEngineEvent> = []
    const engineReset = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgReset,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        restartServer: async () => {
          inklingRestartCalls += 1
          return "http://127.0.0.1:18794/v1"
        },
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => currentQwen4Url,
        restartQwen4Server: async () => {
          qwen4RestartCalls += 1
          const started = await startMockQwen4Server(async (req, res) => {
            recoveredHits += 1
            await readJsonBody(req)
            res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
            writeQwen4SseFrame(res, "q4-recovered", {
              role: "assistant",
              content: "Qwen4 recovered after single loopback restart."
            })
            writeQwen4SseFrame(res, "q4-recovered", {}, "stop", {
              usage: { prompt_tokens: 64, completion_tokens: 10 }
            })
            res.write("data: [DONE]\n\n")
            res.end()
          })
          currentQwen4Url = started.baseUrl
          return currentQwen4Url
        }
      },
      onEvent: (ev) => eventsReset.push(ev)
    })

    try {
      await engineReset.sendPrompt("recover qwen4 after socket reset", {
        model: "psionic/qwen4-35b-a3b"
      })
      await engineReset.waitForIdle()

      expect(resetHits).toBe(1)
      expect(qwen4RestartCalls).toBe(1)
      expect(inklingRestartCalls).toBe(0)
      expect(recoveredHits).toBe(1)
      const replyText = eventsReset
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replyText).toContain("Qwen4 recovered after single loopback restart.")
    } finally {
      await engineReset.close()
    }
  }, 35_000)

  it("synthesizes instant local session titles under autoTitle=true without cross-spawning Inkling or evicting Qwen4 prefix cache", async () => {
    expect(
      deriveLocalPsionicSessionTitle([
        {
          role: "user",
          content:
            "Here is the first message of the conversation:\n\n<message>\nCompute 17 * 23 step by step\n</message>\n\nReply with only the title."
        }
      ])
    ).toBe("Compute 17 * 23 step by step")

    expect(
      deriveLocalPsionicSessionTitle([
        {
          role: "user",
          content:
            "Here is the conversation so far:\n\n<conversation>\nOriginal request:\nCompute 17 * 23\n</conversation>\n\nCurrent title: Compute 17 * 23\nReply with only a different title."
        }
      ])
    ).toBe("")

    const workspace = makeTempDir("oa-qwen4-title-ws-")
    const cfgDir = makeTempDir("oa-qwen4-title-cfg-")
    let inklingEnsureCalls = 0
    let qwen4Requests = 0

    const mock = await startMockQwen4Server(async (req, res) => {
      qwen4Requests += 1
      await readJsonBody(req)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      writeQwen4SseFrame(res, "q4-notitle-race", {
        role: "assistant",
        content: "391 verified without Inkling title cross-spawn."
      })
      writeQwen4SseFrame(res, "q4-notitle-race", {}, "stop", {
        usage: { prompt_tokens: 120, completion_tokens: 12 }
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      autoTitle: true,
      psionic: {
        ensureServerBaseUrl: async () => {
          inklingEnsureCalls += 1
          throw new Error("Inkling sidecar must NOT be spawned during a Qwen4 session!")
        },
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl
      },
      harness: { gitSnapshot: false }
    })

    try {
      await engine.sendPrompt("Compute 17 * 23 step by step", {
        conversationId: "conv-qwen4-native-titles",
        model: "psionic/qwen4-35b-a3b"
      })
      await engine.waitForIdle()
      // Give background SessionTitle fiber a brief moment to settle
      await new Promise((r) => setTimeout(r, 250))

      expect(inklingEnsureCalls).toBe(0)
      expect(qwen4Requests).toBe(1)
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)

  it("streams live : oa-status SSE prefill progress as turn_status engine events without disrupting OpenAI SSE deltas", async () => {
    const workspace = makeTempDir("oa-qwen4-sse-status-ws-")
    const cfgDir = makeTempDir("oa-qwen4-sse-status-cfg-")
    const mock = await startMockQwen4Server(async (req, res) => {
      await readJsonBody(req)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.write(
        ': oa-status {"phase":"Prefilling prompt…","detail":"512 / 1500 tokens · 680 tok/s","prompt_tokens":1500,"cached_tokens":0,"prefill_done":512,"prefill_total":1500,"prefill_tps":680.0}\n\n'
      )
      res.write(
        ': oa-status {"phase":"Generating first token…","detail":"Prefilled 1500 tokens (690 tok/s) · MTP K=2","prompt_tokens":1500,"cached_tokens":0,"prefill_done":1500,"prefill_total":1500,"prefill_tps":690.0}\n\n'
      )
      writeQwen4SseFrame(res, "q4-status-1", {
        role: "assistant",
        content: "Live SSE status verified."
      })
      writeQwen4SseFrame(res, "q4-status-1", {}, "stop", {
        usage: { prompt_tokens: 1500, completion_tokens: 5 }
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl
      },
      harness: { gitSnapshot: false },
      onEvent: (ev) => events.push(ev)
    })

    try {
      await engine.sendPrompt("verify live status", {
        conversationId: "conv-qwen4-sse-status",
        model: "psionic/qwen4-35b-a3b"
      })
      await engine.waitForIdle()

      const statuses = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "turn_status" }> => e.kind === "turn_status"
      )
      expect(
        statuses.some(
          (s) =>
            s.phase === "Prefilling prompt…" &&
            s.detail === "512 / 1500 tokens · 680 tok/s" &&
            s.conversationId === "conv-qwen4-sse-status"
        )
      ).toBe(true)
      expect(
        statuses.some(
          (s) =>
            s.phase === "Generating first token…" &&
            s.detail?.includes("MTP K=2")
        )
      ).toBe(true)
      const reply = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(reply).toContain("Live SSE status verified.")
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)

  it("preempts an active streaming Qwen4 response via engine.steer() without restarting the sidecar and immediately pivots to the steer prompt", async () => {
    const workspace = makeTempDir("oa-qwen4-steer-ws-")
    const cfgDir = makeTempDir("oa-qwen4-steer-cfg-")
    let reqNum = 0
    let firstReqAborted = false
    let restartCalls = 0
    let secondReqSawSteerText = false
    let releaseFirstChunk!: () => void
    const firstChunkSent = new Promise<void>((resolve) => {
      releaseFirstChunk = resolve
    })

    const mock = await startMockQwen4Server(async (req, res) => {
      reqNum += 1
      const currentReq = reqNum
      const body = await readJsonBody(req)
      const serialized = JSON.stringify(body)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (currentReq === 1) {
        writeQwen4SseFrame(res, "q4-steer-1", {
          role: "assistant",
          content: "Starting a long initial response..."
        })
        releaseFirstChunk()
        res.on("close", () => {
          firstReqAborted = true
        })
        // Keep streaming slowly until client aborts on steer
        const iv = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(iv)
            return
          }
          writeQwen4SseFrame(res, "q4-steer-1", { content: " rambling" })
        }, 40)
        res.on("close", () => clearInterval(iv))
        return
      }
      secondReqSawSteerText = serialized.includes("Fix this first")
      writeQwen4SseFrame(res, "q4-steer-2", {
        role: "assistant",
        content: "Pivoted immediately to Fix this first."
      })
      writeQwen4SseFrame(res, "q4-steer-2", {}, "stop", {
        usage: { prompt_tokens: 120, completion_tokens: 8 }
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl,
        restartQwen4Server: async () => {
          restartCalls += 1
          return mock.baseUrl
        }
      },
      harness: { gitSnapshot: false },
      onEvent: (ev) => events.push(ev)
    })

    try {
      const firstTurnPromise = engine.sendPrompt("Write a long essay", {
        conversationId: "conv-qwen4-steer-live",
        model: "psionic/qwen4-35b-a3b"
      })
      await firstChunkSent
      // Wait briefly for the first delta to reach the stream reader so phase === "streaming"
      await new Promise((r) => setTimeout(r, 80))

      await engine.steer("Fix this first", {
        conversationId: "conv-qwen4-steer-live",
        model: "psionic/qwen4-35b-a3b"
      })
      await firstTurnPromise
      await engine.waitForIdle()

      expect(firstReqAborted).toBe(true)
      expect(restartCalls).toBe(0)
      expect(reqNum).toBeGreaterThanOrEqual(2)
      expect(secondReqSawSteerText).toBe(true)

      const endedEvents = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(endedEvents.some((e) => e.ending === "finished")).toBe(true)
      expect(endedEvents.some((e) => e.ending === "error")).toBe(false)

      const reply = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(reply).toContain("Pivoted immediately to Fix this first.")
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)

  it("bounds active workspace file context payloads to <= 64 KB, strips read line-number gutters, and silently ignores 404/timeouts on older binaries (#14357)", async () => {
    expect(resolvePsionicQwen4WorkspaceContextUrl("http://127.0.0.1:8093/v1")).toBe(
      "http://127.0.0.1:8093/v1/workspace-context"
    )
    expect(resolvePsionicQwen4PrefixPrewarmUrl("http://127.0.0.1:8093/v1")).toBe(
      "http://127.0.0.1:8093/v1/prefix-prewarm"
    )
    expect(() => resolvePsionicQwen4WorkspaceContextUrl("https://example.com/v1")).toThrow()

    const numberedRead = [
      "   1|\texport function computeAlpha(input: number): number {",
      "   2|\t  return input * 42",
      "   3|\t}",
      "[Psionic Read Window: Call read({ path: \"a.ts\", offset: 4, limit: 120 }) for next lines.]"
    ].join("\n")

    const oversized = `export const HUGE = "${"x".repeat(90_000)}"\n`
    const payload = buildPsionicQwen4WorkspaceContextPayload([
      { path: "src/alpha.ts", action: "read", content: numberedRead, updatedAtMs: 200 },
      { path: "src/huge.ts", action: "edit", content: oversized, updatedAtMs: 100 }
    ])
    expect(payload).not.toBeNull()
    expect(Buffer.byteLength(payload!, "utf8")).toBeLessThanOrEqual(
      MAX_QWEN4_WORKSPACE_CONTEXT_BYTES
    )
    const parsed = JSON.parse(payload!) as {
      files: Array<{ path: string; action: string; content: string }>
    }
    expect(parsed.files[0]?.path).toBe("src/alpha.ts")
    expect(parsed.files[0]?.content).toContain("export function computeAlpha")
    expect(parsed.files[0]?.content).not.toContain("1|")
    expect(parsed.files[0]?.content).not.toContain("Psionic Read Window")

    // Older binary returning 404 is ignored cleanly without throwing
    const legacy404 = await startMockQwen4Server((_req, res) => {
      res.writeHead(404)
      res.end("Not Found")
    })
    const res404 = await forwardPsionicQwen4WorkspaceContext(legacy404.baseUrl, payload!)
    expect(res404).toEqual({ sent: false, status: 404 })

    // Timeout on unresponsive endpoint resolves { sent: false } without throwing
    const stalled = await startMockQwen4Server(() => {
      // Intentionally never respond
    })
    const resTimeout = await forwardPsionicQwen4WorkspaceContext(stalled.baseUrl, payload!, {
      timeoutMs: 80
    })
    expect(resTimeout).toEqual({ sent: false })

    // Real qwen4-serve.c /v1/workspace-context JSON ack + raw string snippet + xmlSkippedTokens + /v1/responses SSE
    const liveWs = await startMockQwen4Server(async (_req, res) => {
      const rx = await readJsonBody(_req)
      const files = Array.isArray(rx["files"]) ? rx["files"] : []
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          status: "ok",
          ingested_files: files.length,
          ingested_tokens: 128,
          total_files: files.length,
          workspace_tokens: 128,
          session_tokens: 64
        })
      )
    })
    const pushedRaw = await pushQwen4WorkspaceContext(
      liveWs.baseUrl,
      "export function fastAdd(a: number, b: number): number { return a + b }"
    )
    expect(pushedRaw).toEqual({
      sent: true,
      status: 200,
      ingestedFiles: 1,
      ingestedTokens: 128,
      totalFiles: 1,
      workspaceTokens: 128,
      sessionTokens: 64
    })

    // Verify xmlSkippedTokens & /v1/responses nested response.completed extraction
    const respCompletedFrame = {
      type: "response.completed",
      response: {
        id: "resp-1",
        object: "response",
        status: "completed",
        model: "qwen4-35b-a3b",
        usage: {
          prompt_tokens: 512,
          completion_tokens: 48,
          total_tokens: 560,
          prompt_tokens_details: { cached_tokens: 480 },
          completion_tokens_details: { reasoning_tokens: 18 }
        },
        psionic_metrics: {
          ttftMs: 19.4,
          prefillMs: 18.2,
          decodeMs: 280.0,
          decodeTokPerSec: 171.4,
          mtpActive: true,
          draftK: 2,
          avgAccept: 1.65,
          xmlSkippedTokens: 14,
          visionTokens: 0
        }
      }
    }
    expect(extractPsionicUsageFromPayload(respCompletedFrame)).toEqual({
      promptTokens: 512,
      cachedTokens: 480,
      completionTokens: 48,
      reasoningTokens: 18
    })
    expect(extractPsionicServerMetricsFromPayload(respCompletedFrame)).toMatchObject({
      mtpActive: true,
      draftK: 2,
      avgAccept: 1.65,
      xmlSkippedTokens: 14
    })
    const sseRespBody = [
      `event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"Checking"}\n\n`,
      `event: response.function_call_arguments.done\ndata: {"type":"response.function_call_arguments.done","call_id":"call_1","name":"read_file","arguments":"{\\"path\\":\\"a.ts\\"}"}\n\n`,
      `event: response.completed\ndata: ${JSON.stringify(respCompletedFrame)}\n\n`,
      `data: [DONE]\n\n`
    ].join("")
    let capturedRespTel: PsionicTurnTelemetry | null = null
    const wrappedResp = wrapPsionicResponseForTelemetry(
      new Response(sseRespBody, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      }),
      {
        startPerfMs: performance.now() - 50,
        modelId: "qwen4-35b-a3b",
        onTelemetry: (t) => {
          capturedRespTel = t
        }
      }
    )
    await wrappedResp.text()
    expect(capturedRespTel).toMatchObject({
      modelId: "qwen4-35b-a3b",
      promptTokens: 512,
      cachedTokens: 480,
      completionTokens: 48,
      reasoningTokens: 18,
      dsparkActive: true,
      avgAccept: 1.65,
      draftK: 2,
      xmlSkippedTokens: 14,
      costUsd: 0
    })
  })

  it("prewarms local Qwen4 prefix via /v1/prefix/prewarm with 404 fallback to max_tokens=1 and aborts immediately when a real user turn starts (#14357)", async () => {
    const workspace = makeTempDir("oa-qwen4-prewarm-ws-")
    const cfg1 = makeTempDir("oa-qwen4-prewarm-cfg1-")
    const cfg2 = makeTempDir("oa-qwen4-prewarm-cfg2-")

    // 1. Direct /v1/prefix/prewarm 200 OK + 404 fallback to max_tokens=1 /v1/chat/completions
    let supportPrefixEndpoint = true
    const seenUrls: Array<string> = []
    const seenChatBodies: Array<Record<string, unknown>> = []
    const mockFallback = await startMockQwen4Server(async (req, res) => {
      seenUrls.push(req.url ?? "")
      const body = await readJsonBody(req)
      if (req.url === "/v1/prefix/prewarm") {
        if (supportPrefixEndpoint) {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true, cached_tokens: 1024 }))
          return
        }
        res.writeHead(404)
        res.end("Not Found")
        return
      }
      if (req.url === "/v1/chat/completions") {
        seenChatBodies.push(body)
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        writeQwen4SseFrame(res, "q4-warm-1", { role: "assistant", content: "ok" }, "length")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      res.writeHead(404)
      res.end()
    })

    const engine1 = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfg1,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => mockFallback.baseUrl
      },
      harness: { gitSnapshot: false }
    })

    try {
      engine1.setModel("psionic/qwen4-35b-a3b")
      const directWarm = await engine1.prewarmInferenceConnection()
      expect(directWarm.warmed).toBe(true)
      expect(directWarm.status).toBe(200)
      expect(seenUrls).toEqual(["/v1/prefix/prewarm"])

      // Force a second prewarm with /v1/prefix/prewarm returning 404 -> falls back to max_tokens=1 chat completion!
      supportPrefixEndpoint = false
      const fallbackWarm = await engine1.prewarmInferenceConnection({ force: true })
      expect(fallbackWarm.warmed).toBe(true)
      expect(seenUrls).toEqual([
        "/v1/prefix/prewarm",
        "/v1/prefix/prewarm",
        "/v1/chat/completions"
      ])
      expect(seenChatBodies[0]?.["max_tokens"]).toBe(1)
      expect(seenChatBodies[0]?.["temperature"]).toBe(0)
      expect(seenChatBodies[0]?.["repeat_penalty"]).toBe(1.0)
    } finally {
      await engine1.close()
      await mockFallback.close()
    }

    // 2. Slow in-flight prewarm aborts immediately when a real user turn starts!
    let prewarmSocketClosed = false
    let releasePrewarmEntered!: () => void
    const prewarmEntered = new Promise<void>((r) => {
      releasePrewarmEntered = r
    })

    const mockAbort = await startMockQwen4Server(async (req, res) => {
      await readJsonBody(req)
      if (req.url === "/v1/prefix/prewarm") {
        res.on("close", () => {
          prewarmSocketClosed = true
        })
        releasePrewarmEntered()
        // Hold prewarm open until client aborts
        return
      }
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      writeQwen4SseFrame(res, "q4-real-turn", {
        role: "assistant",
        content: "User turn preempted idle prewarm cleanly."
      })
      writeQwen4SseFrame(res, "q4-real-turn", {}, "stop", {
        usage: { prompt_tokens: 80, completion_tokens: 8 }
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events2: Array<OpenAgentsEngineEvent> = []
    const engine2 = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfg2,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => mockAbort.baseUrl
      },
      harness: { gitSnapshot: false },
      onEvent: (ev) => events2.push(ev)
    })

    try {
      await engine2.start()
      engine2.setModel("psionic/qwen4-35b-a3b")
      const inFlightWarm = engine2.prewarmInferenceConnection({ force: true, timeoutMs: 10_000 })
      await prewarmEntered

      await engine2.sendPrompt("Real user turn now", {
        conversationId: "conv-qwen4-preempt-warm",
        model: "psionic/qwen4-35b-a3b"
      })
      await engine2.waitForIdle()
      const warmOutcome = await inFlightWarm
      expect(warmOutcome.warmed).toBe(false)
      expect(warmOutcome.skippedReason).toBe("in_flight")
      expect(prewarmSocketClosed).toBe(true)

      const reply = events2
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(reply).toContain("User turn preempted idle prewarm cleanly.")
    } finally {
      await engine2.close()
      await mockAbort.close()
    }
  }, 30_000)
})
