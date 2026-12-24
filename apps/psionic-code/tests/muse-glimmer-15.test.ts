import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  MUSE_GLIMMER_1_5_COMPANIONS,
  MUSE_GLIMMER_1_5_DFLASH2_COMPANION,
  MUSE_GLIMMER_1_5_INT4_DFLASH2_COMPANION,
  MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT,
  MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME,
  MUSE_GLIMMER_1_5_MMPROJ_COMPANION,
  MUSE_GLIMMER_1_5_MODEL_DIR_NAME,
  MUSE_GLIMMER_1_5_Q4K_COMPANIONS,
  MUSE_GLIMMER_1_5_Q4K_VARIANT
} from "@openagentsinc/agent/sidecars/catalog.ts"
import { extractTemplateSignals } from "@openagentsinc/agent/sidecars/ggufInspector.ts"
import {
  MUSE_GLIMMER_1_5_MODEL_PACK,
  getLocalModelPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import {
  buildLocalPsionicLaunchPlans,
  discoverInstalledLocalPsionicModels,
  localPsionicProviderName
} from "../src/chat/localPsionic.ts"
import { inspectLocalModelsCatalog } from "../src/chat/modelManager.ts"
import {
  buildProviderRequestSpec,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicMetalEndpoint,
  isLocalPsionicPortVerifiedForTest,
  isSupportedLocalModel,
  isSupportedLocalMuseGlimmerModel,
  isVisionCapableEndpoint,
  prewarmPsionicQwen4Prefix,
  resetVerifiedLocalPsionicPortsForTest,
  resolveChatEndpoint,
  resolveChatSelection,
  resolveLocalEndpointSlotLimit,
  streamChatTurn,
  supportsMaxNewTokensZeroPrefixSeed,
  type ChatEndpoint,
  type ChatTurnEvent
} from "../src/chat/provider.ts"
import { WorkspaceCorpusManager } from "../src/chat/workspaceCorpusManager.ts"
import { LOCAL_PSIONIC_SERVING_PORTS } from "../src/modes/doctorCli.ts"
import { isLocalPricingProvider } from "../src/telemetry/costLedger.ts"
import { formatEndpointBackend, formatModelDisplayName } from "../src/tui/layout.ts"

describe("Meta Muse Glimmer 1.5 (30B + DFlash-2 B=16) local Psionic integration", () => {
  it("recognizes Muse Glimmer 1.5 aliases, provider classification, $0 pricing, and TUI display labels", () => {
    expect(isSupportedLocalMuseGlimmerModel("local/muse-glimmer-1.5")).toBe(true)
    expect(isSupportedLocalMuseGlimmerModel("muse-glimmer-1.5")).toBe(true)
    expect(isSupportedLocalMuseGlimmerModel("muse-glimmer")).toBe(true)
    expect(isSupportedLocalMuseGlimmerModel("glimmer-1.5")).toBe(true)
    expect(isSupportedLocalMuseGlimmerModel("glimmer")).toBe(true)
    expect(isSupportedLocalModel("local/muse-glimmer-1.5")).toBe(true)

    expect(localPsionicProviderName("glimmer")).toBe("psionic-glimmer")
    expect(isLocalPsionicGlimmerEndpoint({ provider: "psionic-glimmer" })).toBe(true)
    expect(isLocalPsionicMetalEndpoint({ provider: "psionic-glimmer" })).toBe(true)
    expect(resolveLocalEndpointSlotLimit({ provider: "psionic-glimmer" })).toBe(1)
    expect(isLocalPricingProvider("psionic-glimmer")).toBe(true)
    expect(
      isVisionCapableEndpoint({ provider: "psionic-glimmer", model: "local/muse-glimmer-1.5" })
    ).toBe(true)
    expect(
      isVisionCapableEndpoint({ provider: "openagents", model: "openagents/muse-glimmer-1.5" })
    ).toBe(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && Boolean(__PSIONIC_FEATURE_CLOUD__))

    expect(
      formatModelDisplayName({ model: "local/muse-glimmer-1.5", provider: "psionic-glimmer" })
    ).toBe("Muse Glimmer 1.5")
    expect(
      formatEndpointBackend({ model: "local/muse-glimmer-1.5", provider: "psionic-glimmer" })
    ).toBe(
      process.platform === "linux"
        ? "Local CUDA"
        : process.platform === "win32"
          ? "Local GPU"
          : "Local Metal"
    )
    expect(getLocalModelPack("glimmer")?.id).toBe("muse-glimmer-1.5")
    expect(getLocalModelPack("local/muse-glimmer-1.5")?.engineBinary).toBe("psionic-glimmer-serve")
    expect(MUSE_GLIMMER_1_5_Q4K_COMPANIONS).toHaveLength(2)
    expect(MUSE_GLIMMER_1_5_COMPANIONS.length).toBeGreaterThanOrEqual(7)
    expect(MUSE_GLIMMER_1_5_DFLASH2_COMPANION.expectedBytes).toBe(1_883_980_192)
    expect(MUSE_GLIMMER_1_5_MMPROJ_COMPANION.expectedBytes).toBe(1_664_293_760)
    expect(MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT.expectedBytes).toBe(16_020_236_592)
    expect(MUSE_GLIMMER_1_5_INT4_DFLASH2_COMPANION.expectedBytes).toBe(1_750_416_504)
  })

  it("detects ATEM <atem:function_calls> and Reasoning strength signals in GGUF chat_template", () => {
    const sampleAtemTemplate =
      "{%- set eff = reasoning_effort | default('medium') -%}" +
      "<|start|>system<|message|>Reasoning strength: {{ eff }}.<|eot|>" +
      "<|start|>assistant to=self<|message|>plan<|eot|>" +
      "<|start|>assistant to=read_file<|message|><atem:function_calls>{\"path\":\"a.ts\"}</atem:function_calls><|eot|>"
    const signals = extractTemplateSignals(sampleAtemTemplate)
    expect(signals.supportsTools).toBe(true)
    expect(signals.thinkingMode).toBe("enable_thinking")

    const fixedStrengthSignals = extractTemplateSignals(
      "<|start|>system<|message|>Reasoning strength: 32.<|eot|>"
    )
    expect(fixedStrengthSignals.thinkingMode).toBe("always")
  })

  it("validates hardware pack gating (>= 24 GB Apple Silicon RAM or >= 20 GB Linux CUDA VRAM)", () => {
    const mac32 = MUSE_GLIMMER_1_5_MODEL_PACK.selectBaseVariant({
      platform: "darwin",
      arch: "arm64",
      backend: "metal",
      systemRamGB: 32,
      systemRamMB: 32_768,
      workingSetMB: 24_576,
      gpuVramTotalGB: 0,
      gpuVramTotalMB: 0,
      gpuVramFreeMB: 0,
      freeDiskBytes: 80 * 1024 ** 3,
      unifiedMemory: true
    })
    expect(mac32?.id).toBe(MUSE_GLIMMER_1_5_Q4K_VARIANT.id)

    const mac16 = MUSE_GLIMMER_1_5_MODEL_PACK.selectBaseVariant({
      platform: "darwin",
      arch: "arm64",
      backend: "metal",
      systemRamGB: 16,
      systemRamMB: 16_384,
      workingSetMB: 12_288,
      gpuVramTotalGB: 0,
      gpuVramTotalMB: 0,
      gpuVramFreeMB: 0,
      freeDiskBytes: 80 * 1024 ** 3,
      unifiedMemory: true
    })
    expect(mac16).toBeNull()
  })

  it("discovers installed psionic-glimmer-serve + Muse Glimmer 1.5 GGUF + DFlash-2 and builds launch plan", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-glimmer-test-"))
    try {
      const modelDir = path.join(tmpHome, ".openagents", "models", MUSE_GLIMMER_1_5_MODEL_DIR_NAME)
      const binDir = path.join(tmpHome, ".openagents", "bin")
      fs.mkdirSync(modelDir, { recursive: true })
      fs.mkdirSync(binDir, { recursive: true })

      const basePath = path.join(modelDir, MUSE_GLIMMER_1_5_Q4K_VARIANT.fileName)
      const dflashPath = path.join(modelDir, MUSE_GLIMMER_1_5_DFLASH2_COMPANION.fileName)
      const mmprojPath = path.join(modelDir, MUSE_GLIMMER_1_5_MMPROJ_COMPANION.fileName)
      fs.writeFileSync(basePath, "gguf-base")
      fs.writeFileSync(dflashPath, "gguf-dflash")
      fs.writeFileSync(mmprojPath, "gguf-mmproj")

      const binPath = path.join(
        binDir,
        process.platform === "win32" ? "psionic-glimmer-serve.exe" : "psionic-glimmer-serve"
      )
      const kernelsPath = path.join(binDir, "glimmer-kernels.metal")
      fs.writeFileSync(binPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      fs.writeFileSync(kernelsPath, "// metal kernels\n")

      expect(
        discoverInstalledLocalPsionicModels(tmpHome, {
          PSIONIC_EXPERIMENTAL_MUSE_GLIMMER: "0"
        }).some((m) => m.id === "local/muse-glimmer-1.5")
      ).toBe(false)

      const discovered = discoverInstalledLocalPsionicModels(tmpHome, {})
      const glimmer = discovered.find((m) => m.id === "local/muse-glimmer-1.5")
      expect(glimmer).toBeDefined()
      expect(glimmer?.kind).toBe("glimmer")
      expect(glimmer?.port).toBe(8096)
      expect(glimmer?.dflashDir).toBe(dflashPath)
      expect(glimmer?.mmprojPath).toBe(mmprojPath)

      const plans = buildLocalPsionicLaunchPlans(glimmer!, undefined)
      expect(plans).toHaveLength(1)
      expect(plans[0]?.args).toEqual([
        "--model",
        basePath,
        "--host",
        "127.0.0.1",
        "--port",
        "8096",
        "--kernels",
        kernelsPath,
        "--dflash2",
        dflashPath,
        "--mmproj",
        mmprojPath,
        "--max-slots",
        "1",
        "--auto-prefix-cache",
        "--model-id",
        "local/muse-glimmer-1.5"
      ])

      const snap = await inspectLocalModelsCatalog({
        homeDir: tmpHome,
        env: {},
        fetchImpl: async () => new Response("offline", { status: 503 })
      })
      expect(snap.models.find((m) => m.id === "local/muse-glimmer-1.5")?.port).toBe(8096)
      expect(LOCAL_PSIONIC_SERVING_PORTS.some((p) => p.port === 8096 && p.provider === "psionic-glimmer")).toBe(
        true
      )

      // Also verify fractional_q4 4-shard Safetensors + DFlash-2 discovery when GGUF is absent
      fs.rmSync(modelDir, { recursive: true, force: true })
      const int4Dir = path.join(tmpHome, ".openagents", "models", MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME)
      const int4DflashDir = path.join(int4Dir, "dflash2")
      fs.mkdirSync(int4DflashDir, { recursive: true })
      fs.writeFileSync(path.join(int4Dir, "model.safetensors.index.json"), "{}")
      fs.writeFileSync(path.join(int4Dir, "tokenizer.json"), "{}")
      for (let i = 1; i <= 4; i++) {
        fs.writeFileSync(path.join(int4Dir, `model-0000${i}-of-00004.safetensors`), "st")
      }
      fs.writeFileSync(path.join(int4DflashDir, "model.safetensors"), "st-dflash")
      const discoveredInt4 = discoverInstalledLocalPsionicModels(tmpHome, {})
      const glimmerInt4 = discoveredInt4.find((m) => m.id === "local/muse-glimmer-1.5")
      expect(glimmerInt4?.modelPath).toBe(int4Dir)
      expect(glimmerInt4?.dflashDir).toBe(int4DflashDir)
      expect(glimmerInt4?.label).toContain("fractional_q4 W4A8")
      expect(glimmerInt4?.loraInstalled).toBe(false)

      // Verify PG15A surgical LoRA discovery + --lora launch plan wiring (#14850)
      const pg15aDir = path.join(int4Dir, "psionic-glimmer-1.5-surgical-lora")
      fs.mkdirSync(pg15aDir, { recursive: true })
      const pg15aLoraFile = path.join(pg15aDir, "adapter_model.safetensors")
      fs.writeFileSync(pg15aLoraFile, "st-pg15a-lora")
      const discoveredPg15a = discoverInstalledLocalPsionicModels(tmpHome, {}).find(
        (m) => m.id === "local/muse-glimmer-1.5"
      )
      expect(discoveredPg15a?.loraPath).toBe(pg15aLoraFile)
      expect(discoveredPg15a?.loraInstalled).toBe(true)
      expect(discoveredPg15a?.label).toContain("+ PG15A")
      const pg15aPlans = buildLocalPsionicLaunchPlans(discoveredPg15a!, pg15aLoraFile)
      expect(pg15aPlans[0]?.args).toContain("--lora")
      expect(pg15aPlans[0]?.args).toContain(pg15aLoraFile)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("sets greedy temp=0, cache_prompt=true, and deterministic reasoning_effort while preserving reasoning_content", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-glimmer",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8096/v1",
      model: "local/muse-glimmer-1.5"
    }
    const spec = buildProviderRequestSpec(
      endpoint,
      [
        { role: "system", content: "You are Psionic Code." },
        { role: "user", content: "Inspect package.json" },
        {
          role: "assistant",
          content: "Reading package.json.",
          reasoningContent: "Call read tool on package.json",
          toolCalls: [{ id: "call_1", name: "read", arguments: '{"filePath":"package.json"}' }]
        },
        {
          role: "tool",
          toolCallId: "call_1",
          toolName: "read",
          content: '{"name":"openagents"}'
        }
      ],
      [],
      undefined,
      "auto",
      undefined,
      true
    )
    const body = JSON.parse(spec.body) as Record<string, unknown>
    expect(body["temperature"]).toBe(0)
    expect(body["top_p"]).toBe(0.95)
    expect(body["cache_prompt"]).toBe(true)
    expect(body["reasoning_effort"]).toBe("medium")
    const msgs = body["messages"] as Array<Record<string, unknown>>
    const assistantMsg = msgs.find((m) => m["role"] === "assistant")
    expect(assistantMsg?.["reasoning_content"]).toBe("Call read tool on package.json")

    // Verify PQ4A stays #1 default even if :8096 is live alongside :8093
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-glimmer-order-"))
    try {
      const resolved = await Effect.runPromise(
        resolveChatSelection({
          mode: "local",
          homeDir: tmpHome,
          env: {},
          fetchImpl: async (input) => {
            const u = String(input)
            if (u === "http://127.0.0.1:8096/v1/models") {
              return new Response(
                JSON.stringify({ data: [{ id: "local/muse-glimmer-1.5", name: "Muse Glimmer 1.5" }] }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (u === "http://127.0.0.1:8093/v1/models") {
              return new Response(
                JSON.stringify({ data: [{ id: "local/pq4a", name: "PQ4A" }] }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            return new Response("offline", { status: 503 })
          }
        })
      )
      expect(resolved.endpoint.model).toBe("psionic/zeratul")
      expect(resolved.catalog.map((m) => m.id)).toEqual(["psionic/zeratul", "local/pq4a", "local/muse-glimmer-1.5"])
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("prewarms Muse Glimmer 1.5 system+tools prefix on :8096 with system_only=true and aligned reasoning_effort, and syncs WorkspaceCorpusManager /v1/corpus", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-glimmer",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8096/v1",
      model: "local/muse-glimmer-1.5"
    }
    expect(supportsMaxNewTokensZeroPrefixSeed(endpoint)).toBe(true)

    const requests: Array<{ url: string; body: Record<string, unknown> }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      requests.push({ url, body })
      if (url === "http://127.0.0.1:8096/v1/prefix-prewarm") {
        return new Response(
          JSON.stringify({ ok: true, warmed: true, prompt_tokens: 512, cached_tokens: 0, prefix_slots: 1 }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "http://127.0.0.1:8096/v1/corpus/add") {
        const docs = Array.isArray(body["documents"]) ? body["documents"] : []
        return new Response(
          JSON.stringify({
            ok: true,
            status: "loaded",
            corpus_id: String(body["corpus_id"] ?? "default"),
            loaded_token_count: 128,
            documents_loaded: docs.length,
            documents_total: docs.length,
            truncated: false
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "http://127.0.0.1:8096/v1/corpus/list") {
        return new Response(
          JSON.stringify({
            ok: true,
            corpora: [{ corpus_id: "test", token_count: 128, documents: 1 }],
            total_tokens: 128
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    await prewarmPsionicQwen4Prefix(
      endpoint,
      "You are Psionic Code.",
      [
        {
          name: "read",
          description: "Read file",
          parameters: { type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] }
        }
      ],
      mockFetch,
      0,
      { reasoningEffort: "low", env: {} }
    )
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe("http://127.0.0.1:8096/v1/prefix-prewarm")
    expect(requests[0]?.body["system_only"]).toBe(true)
    expect(requests[0]?.body["reasoning_effort"]).toBe("low")

    // Deduplicates identical effort within TTL, but re-warms when effort changes to high
    await prewarmPsionicQwen4Prefix(endpoint, "You are Psionic Code.", [
      {
        name: "read",
        description: "Read file",
        parameters: { type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] }
      }
    ], mockFetch, 0, { reasoningEffort: "low", env: {} })
    expect(requests).toHaveLength(1)

    await prewarmPsionicQwen4Prefix(endpoint, "You are Psionic Code.", [
      {
        name: "read",
        description: "Read file",
        parameters: { type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] }
      }
    ], mockFetch, 0, { reasoningEffort: "high", env: {} })
    expect(requests).toHaveLength(2)
    expect(requests[1]?.body["reasoning_effort"]).toBe("high")

    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), "oa-glimmer-corpus-"))
    try {
      const mgr = new WorkspaceCorpusManager({
        sessionId: "ses_glimmer_perf5",
        worktreePath: tmpWs,
        debounceMs: 0,
        gitDiffProvider: () => undefined
      })
      mgr.recordRead("rateLimiter.ts", "export const makeLimiter = () => 42;\n")
      const syncRes = await mgr.sync(endpoint.baseUrl, { fetchImpl: mockFetch })
      expect(syncRes.status).toBe("synced")
      if (syncRes.status === "synced") {
        expect(syncRes.loadedTokenCount).toBe(128)
      }
      const listRes = await mgr.list(endpoint.baseUrl, { fetchImpl: mockFetch })
      expect(listRes?.total_tokens).toBe(128)
      await mgr.dispose()
    } finally {
      fs.rmSync(tmpWs, { recursive: true, force: true })
    }
  })

  it("emits live engine_status prefill and decode progress events from : oa-status SSE heartbeats before first token", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-glimmer",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8096/v1",
      model: "local/muse-glimmer-1.5"
    }
    const encoder = new TextEncoder()
    const sseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(': oa-status {"phase":"prefill","done":0,"total":14993,"cached":0}\n\n')
        )
        controller.enqueue(
          encoder.encode(': oa-status {"phase":"prefill","done":4096,"total":14993,"cached":0}\n\n')
        )
        controller.enqueue(
          encoder.encode(': oa-status {"phase":"prefill","done":14993,"total":14993,"cached":0}\n\n')
        )
        controller.enqueue(
          encoder.encode(': oa-status {"phase":"decode"}\n\n')
        )
        controller.enqueue(
          encoder.encode(
            'data: {"id":"chatcmpl-gl-1","choices":[{"index":0,"delta":{"content":"Ready."},"finish_reason":null}]}\n\n'
          )
        )
        controller.enqueue(
          encoder.encode(
            ': oa-status {"phase":"done","decode_tps":138.4,"ttft_ms":310,"avg_accept":9.2}\n\n'
          )
        )
        controller.enqueue(
          encoder.encode(
            'data: {"id":"chatcmpl-gl-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":14993,"completion_tokens":256,"total_tokens":15249}}\n\n'
          )
        )
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
      }
    })

    const events: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      streamChatTurn(
        endpoint,
        [{ role: "user", content: "who are you" }],
        {
          fetchImpl: async () =>
            new Response(sseStream, {
              status: 200,
              headers: { "content-type": "text/event-stream" }
            })
        }
      ).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            events.push(ev)
          })
        )
      )
    )

    const engineNotices = events.flatMap((ev) =>
      ev._tag === "SystemOneNotice" && ev.component === "engine_status" ? [ev.summary] : []
    )
    expect(engineNotices[0]).toBe("Preparing Muse Glimmer 1.5…")
    expect(engineNotices).toContain("Loading prompt · 15.0k tokens…")
    expect(engineNotices).toContain("Reading prompt · 27% (4.1k / 15.0k tokens)")
    expect(engineNotices).toContain("Thinking…")
    expect(engineNotices.some((s) => s.includes("(99%)") && s.includes("15.0k / 15.0k"))).toBe(false)
    const doneEv = events.find((ev) => ev._tag === "Done")
    expect(doneEv?._tag === "Done" ? doneEv.text : "").toBe("Ready.")
    expect(doneEv?._tag === "Done" ? doneEv.metrics?.tokensPerSecond : undefined).toBe(138.4)
  })

  it("streams live system-prompt warmup progress while waiting on an in-flight :8096 prewarm and never dumps busy /health_generate text into transcript", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-glimmer",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8096/v1",
      model: "local/muse-glimmer-1.5"
    }
    let releasePrewarm!: () => void
    const prewarmGate = new Promise<void>((resolve) => {
      releasePrewarm = resolve
    })
    let prewarmCalls = 0
    const systemText = "You are Psionic Code. ".repeat(400)
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "http://127.0.0.1:8096/v1/prefix-prewarm") {
        prewarmCalls += 1
        await prewarmGate
        return new Response(
          JSON.stringify({ ok: true, warmed: true, prompt_tokens: 2400, cached_tokens: 0, prefix_slots: 1 }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.includes("/health_generate")) {
        return new Response(
          JSON.stringify({
            ok: true,
            status: "busy",
            queue_state: "advancing",
            elapsed_ms: 14
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "http://127.0.0.1:8096/v1/chat/completions") {
        // Simulate single-slot :8096 waiting on srv_mu until prewarm finishes
        await prewarmGate
        const encoder = new TextEncoder()
        const sse = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(': oa-status {"phase":"prefill","done":1115,"total":1115,"cached":13878}\n\n')
            )
            controller.enqueue(
              encoder.encode(
                'data: {"id":"chatcmpl-gl-2","choices":[{"index":0,"delta":{"content":"Hi!"},"finish_reason":null}]}\n\n'
              )
            )
            controller.enqueue(
              encoder.encode(
                'data: {"id":"chatcmpl-gl-2","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'
              )
            )
            controller.enqueue(encoder.encode("data: [DONE]\n\n"))
            controller.close()
          }
        })
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      return new Response("not found", { status: 404 })
    }

    // Start two concurrent prewarms (like sessionDriver + chatApp) and verify deduplication
    const p1 = prewarmPsionicQwen4Prefix(endpoint, systemText, [], mockFetch, 0, {
      reasoningEffort: "high",
      env: {}
    })
    const p2 = prewarmPsionicQwen4Prefix(endpoint, systemText, [], mockFetch, 0, {
      reasoningEffort: "high",
      env: {}
    })
    expect(prewarmCalls).toBe(1)

    const releaseTimer = setTimeout(() => {
      releasePrewarm()
    }, 1_100)

    const events: Array<ChatTurnEvent> = []
    try {
      await Effect.runPromise(
        streamChatTurn(endpoint, [{ role: "user", content: "who the fuck r u" }], {
          fetchImpl: mockFetch,
          retry: { maxRetries: 0, ttftWatchdogMs: 40 }
        }).pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              events.push(ev)
            })
          )
        )
      )
      await Promise.all([p1, p2])
    } finally {
      clearTimeout(releaseTimer)
    }

    const engineNotices = events.flatMap((ev) =>
      ev._tag === "SystemOneNotice" && ev.component === "engine_status" ? [ev.summary] : []
    )
    expect(engineNotices[0]).toContain("Warming Muse Glimmer 1.5 system prompt")
    expect(engineNotices.some((s) => s.includes("Warming Muse Glimmer 1.5 system prompt ·"))).toBe(
      true
    )
    expect(engineNotices).toContain("Thinking…")
    expect(engineNotices.some((s) => s.includes("1,115 / 1,115"))).toBe(false)
    // Healthy/busy TTFT watchdog must NEVER dump "heartbeat unstuck" into transcript notices
    const transcriptHealthNotices = events.filter(
      (ev) => ev._tag === "SystemOneNotice" && ev.component === "health_generate"
    )
    expect(transcriptHealthNotices).toHaveLength(0)
  })

  it("verifies local sidecar binary before enabling the fast :8096 /props endpoint shortcut", async () => {
    resetVerifiedLocalPsionicPortsForTest()
    expect(isLocalPsionicPortVerifiedForTest(8096)).toBe(false)
    const ep = await Effect.runPromise(
      resolveChatEndpoint({
        mode: "local",
        model: "local/muse-glimmer-1.5",
        env: {},
        fetchImpl: async (input) => {
          const url = String(input)
          if (url === "http://127.0.0.1:8096/props") {
            return new Response(
              JSON.stringify({
                default_generation_settings: { n_ctx: 32768 },
                total_slots: 1
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("offline", { status: 503 })
        }
      })
    )
    expect(ep.provider).toBe("psionic-glimmer")
    expect(ep.baseUrl).toBe("http://127.0.0.1:8096/v1")
    expect(ep.model).toBe("local/muse-glimmer-1.5")
  })
})
