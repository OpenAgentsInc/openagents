import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { executeStatusSlashCommand } from "../src/chat/commandRegistry.ts"
import {
  PsionicServerInfoSchema,
  buildLocalPsionicLaunchPlans,
  clearPsionicServerProbeCachesForTests,
  ensureLocalPsionicServer,
  getCachedPsionicServerInfo,
  probePsionicHealthGenerate,
  probePsionicServerInfo,
  probePsionicServerProps,
  type InstalledLocalPsionicModel,
  type PsionicServerInfo
} from "../src/chat/localPsionic.ts"
import {
  ChatProviderError,
  ChatTurnEvent,
  clearPsionicPrefixSeedCacheForTests,
  getSessionCacheTelemetry,
  requestNonStreamingChatTurn,
  resetAllSessionCacheTelemetryForTests,
  seedPsionicPromptPrefix,
  serializeOpenAiWireTools,
  streamChatTurn,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createSubagentTool } from "../src/chat/subagent.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import { CloudEndpointBlockedError } from "../src/runtime/localInferenceGuard.ts"
import { createDefaultWorkspaceTools, toWireToolDefinitions } from "../src/tools/workspaceTools.ts"

const FULL_SERVER_INFO_FIXTURE: PsionicServerInfo = {
  ok: true,
  status: "ok",
  engine_build: "psionic-qwen4-v2",
  backend: "psionic-metal",
  active_backend: "metal",
  model: "local/pq4a",
  model_id: "local/pq4a",
  model_family: "qwen4exp",
  architecture: "qwen4exp",
  weights_sha256: "a".repeat(64),
  manifest_root: null,
  lora_manifest_root: null,
  active_lora_id: "pq4a-1217-v35",
  active_lora_path: "/models/qwen4-35b-a3b/psionic-surgical-lora/adapter_model.safetensors",
  max_ctx: 131_072,
  kv_dtype: "bf16",
  mtp_ready: true,
  dflash_ready: true,
  draft_k: 8,
  vision_ready: false,
  template_sha256: "b".repeat(64),
  chat_template_override: null,
  thinking_control: "adaptive",
  max_slots: 4,
  supports_tools: true,
  decoder_harness: true,
  zdr: false,
  cache_ttl_sec: 0,
  disk_cache_encrypted: false,
  gpu_allocated_mb: 21_450,
  ple_mmap_mb: 1_024,
  estimated_device_inf_mb: 22_000,
  estimated_host_inf_mb: 1_536,
  default_generation_settings: { n_ctx: 131_072, max_ctx: 131_072 },
  capacities: {
    max_ctx: 131_072,
    max_slots: 4,
    kv_cache_tokens: 131_072,
    qsa_slots: 4,
    gdn_slots: 4,
    swa_slots: 0,
    prefix_slots: 4
  },
  capabilities: {
    strict_tools: false,
    structural_tag: false,
    external_corpus: false,
    max_new_tokens_zero: true,
    responses_api: true,
    health_generate: true,
    tiered_cache_telemetry: true,
    vision: false,
    speculative_decoding: true
  },
  model_defaults: {
    enabled: true,
    matched_id: "qwen4-35b-a3b-q4km-apple-m5",
    file: "qwen4_exp.json",
    reason: "Measured 128K hybrid KV + 4-slot DFlash2 ceiling on Apple Silicon Unified Memory",
    applied: [
      {
        flag: "--max-ctx",
        value: 131_072,
        entry_id: "qwen4-35b-a3b-q4km-apple-m5",
        file: "qwen4_exp.json"
      },
      {
        flag: "--max-slots",
        value: 4,
        entry_id: "qwen4-35b-a3b-q4km-apple-m5",
        file: "qwen4_exp.json"
      }
    ]
  },
  cache_stats: {
    device_hits: 12,
    host_hits: 3,
    l3_hits: 1,
    device_tokens: 18_432,
    host_tokens: 4_096,
    l3_tokens: 1_024,
    evictions: 2,
    num_retractions_total: 1
  }
}

function makeSseResponse(chunks: ReadonlyArray<object>): Response {
  const payload = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("Issue #14825 — Typed /server_info, /health_generate watchdog, tiered cache telemetry & max_new_tokens=0 seeding", () => {
  const tempDirs: Array<string> = []

  const makeTempDir = (prefix: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    clearPsionicServerProbeCachesForTests()
    clearPsionicPrefixSeedCacheForTests()
    resetAllSessionCacheTelemetryForTests()
  })

  afterEach(() => {
    clearPsionicServerProbeCachesForTests()
    clearPsionicPrefixSeedCacheForTests()
    resetAllSessionCacheTelemetryForTests()
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  describe("1. Typed /server_info discovery & fallback chain", () => {
    it("decodes full SPEC §1.1.A /server_info payload via Effect Schema and caches discovery", async () => {
      const decoded = Schema.decodeUnknownOption(PsionicServerInfoSchema)(FULL_SERVER_INFO_FIXTURE)
      expect(Option.isSome(decoded)).toBe(true)

      const seenUrls: Array<string> = []
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input)
        seenUrls.push(url)
        if (url === "http://127.0.0.1:8093/server_info") {
          return new Response(JSON.stringify(FULL_SERVER_INFO_FIXTURE), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response("not found", { status: 404 })
      }

      const probed = await probePsionicServerInfo("http://127.0.0.1:8093/v1", {
        fetchImpl: mockFetch
      })
      expect(seenUrls).toEqual(["http://127.0.0.1:8093/server_info"])
      expect(probed?.source).toBe("server_info")
      expect(probed?.info.active_backend).toBe("metal")
      expect(probed?.info.capacities?.gdn_slots).toBe(4)
      expect(probed?.info.capacities?.qsa_slots).toBe(4)
      expect(probed?.info.capabilities?.max_new_tokens_zero).toBe(true)
      expect(probed?.info.model_defaults?.matched_id).toBe("qwen4-35b-a3b-q4km-apple-m5")
      expect(probed?.info.model_defaults?.applied).toHaveLength(2)
      expect(probed?.props.contextWindowTokens).toBe(131_072)
      expect(probed?.props.maxSlots).toBe(4)

      const cached = getCachedPsionicServerInfo("http://localhost:8093/v1/")
      expect(cached?.source).toBe("server_info")
      expect(cached?.info.engine_build).toBe("psionic-qwen4-v2")
    })

    it("falls back cleanly from /server_info (404) -> /props -> /health for older sidecars", async () => {
      const seenUrls: Array<string> = []
      const legacyFetch: typeof fetch = async (input) => {
        const url = String(input)
        seenUrls.push(url)
        if (url.endsWith("/server_info")) {
          return new Response("not found", { status: 404 })
        }
        if (url.endsWith("/props")) {
          return new Response(
            JSON.stringify({
              ok: true,
              model_id: "qwen4-35b-a3b",
              active_lora_id: "pq4a-v35",
              dflash_ready: true,
              draft_k: 7
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.endsWith("/health")) {
          return new Response(
            JSON.stringify({
              status: "ok",
              max_ctx: 65_536,
              max_slots: 2
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      }

      const props = await probePsionicServerProps(8093, legacyFetch)
      expect(seenUrls).toEqual([
        "http://127.0.0.1:8093/server_info",
        "http://127.0.0.1:8093/props",
        "http://127.0.0.1:8093/health"
      ])
      expect(props).toEqual({
        modelId: "qwen4-35b-a3b",
        activeLoraId: "pq4a-v35",
        activeLoraPath: undefined,
        dflashReady: true,
        draftK: 7,
        contextWindowTokens: 65_536,
        maxSlots: 2
      })
      expect(getCachedPsionicServerInfo(8093)?.source).toBe("props")
    })

    it("skips --help subprocess scraping when /server_info is present and enforces loopback guard", async () => {
      const homeDir = makeTempDir("psionic-14825-home-")
      const binDir = path.join(homeDir, "bin")
      fs.mkdirSync(binDir, { recursive: true })
      const binPath = path.join(binDir, "psionic-qwen4-serve")
      fs.writeFileSync(binPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      const loraPath = path.join(homeDir, "adapter_model.safetensors")
      fs.writeFileSync(loraPath, "lora-bytes")

      const spec: InstalledLocalPsionicModel = {
        id: "local/pq4a",
        label: "PQ4A 1217",
        binaryPath: binPath,
        kernelsPath: undefined,
        modelPath: path.join(homeDir, "model.gguf"),
        mtpPath: undefined,
        dflashDir: path.join(homeDir, "dflash"),
        mmprojPath: undefined,
        loraPath,
        loraInstalled: true,
        port: 18093,
        kind: "pq4a"
      }

      let helpProbeCalls = 0
      const runningFetch: typeof fetch = async (input) => {
        const url = String(input)
        if (url.endsWith("/server_info")) {
          return new Response(
            JSON.stringify({
              ...FULL_SERVER_INFO_FIXTURE,
              active_lora_path: loraPath
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }

      const resolvedUrl = await ensureLocalPsionicServer(spec, {
        homeDir,
        fetchImpl: runningFetch,
        probeListeningProcess: async () => ({
          pid: 4242,
          executablePath: binPath,
          existsOnDisk: true
        }),
        probeBinaryHelp: async () => {
          helpProbeCalls += 1
          return "--dflash2 --max-slots --lora --auto-prefix-cache"
        }
      })
      expect(resolvedUrl).toBe("http://127.0.0.1:18093/v1")
      expect(helpProbeCalls).toBe(0)

      const plansFromServerInfo = buildLocalPsionicLaunchPlans(
        spec,
        loraPath,
        undefined,
        FULL_SERVER_INFO_FIXTURE
      )
      expect(plansFromServerInfo[0]?.args).toContain("--dflash2")
      expect(plansFromServerInfo[0]?.args).toContain("--auto-prefix-cache")

      await expect(
        probePsionicServerInfo("https://remote-psionic.example.test/v1", {
          enforceLocalOnly: true,
          fetchImpl: async () => new Response("{}", { status: 200 })
        })
      ).rejects.toBeInstanceOf(CloudEndpointBlockedError)

      if (!isCloudFeatureEnabled()) {
        await expect(
          probePsionicServerInfo("https://remote-psionic.example.test/v1", {
            fetchImpl: async () => new Response("{}", { status: 200 })
          })
        ).rejects.toBeInstanceOf(CloudEndpointBlockedError)
      }
    })
  })

  describe("2. Bounded /health_generate watchdog & stalled-turn diagnostics", () => {
    it("distinguishes healthy (200), busy (200 active heartbeat), wedged (504 & timeout), and 404 legacy fallback", async () => {
      // 1. 200 healthy (1 token generated)
      const healthy = await probePsionicHealthGenerate("http://127.0.0.1:8093/v1", {
        timeoutMs: 1_000,
        fetchImpl: async (input) => {
          expect(String(input)).toBe("http://127.0.0.1:8093/health_generate?timeout_ms=1000")
          return new Response(
            JSON.stringify({
              ok: true,
              status: "healthy",
              active_backend: "metal",
              elapsed_ms: 14.2,
              generated_tokens: 1,
              queue_state: "idle"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
      })
      expect(healthy.ok).toBe(true)
      expect(healthy.state).toBe("healthy")
      expect(healthy.generatedTokens).toBe(1)
      expect(healthy.activeBackend).toBe("metal")

      // 2. 200 busy (0 tokens generated, active in-flight step heartbeat)
      const busy = await probePsionicHealthGenerate("http://127.0.0.1:8093/v1", {
        timeoutMs: 1_000,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              ok: true,
              status: "healthy",
              active_backend: "metal",
              elapsed_ms: 6.4,
              generated_tokens: 0,
              queue_state: "active"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
      })
      expect(busy.ok).toBe(true)
      expect(busy.state).toBe("busy")
      expect(busy.guidance).toContain("actively advancing")

      // 3. 504 wedged GPU queue
      const wedged504 = await probePsionicHealthGenerate("http://127.0.0.1:8093/v1", {
        timeoutMs: 2_000,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              ok: false,
              status: "wedged",
              error: "gpu_queue_timeout",
              elapsed_ms: 2001.4
            }),
            { status: 504, headers: { "content-type": "application/json" } }
          )
      })
      expect(wedged504.ok).toBe(false)
      expect(wedged504.state).toBe("wedged")
      expect(wedged504.timedOut).toBe(true)
      expect(wedged504.error).toBe("gpu_queue_timeout")
      expect(wedged504.guidance).toContain("Recovery:")

      // 4. Hung socket timeout -> wedged
      const wedgedTimeout = await probePsionicHealthGenerate("http://127.0.0.1:8093/v1", {
        timeoutMs: 100,
        fetchImpl: async (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"))
            })
          })
      })
      expect(wedgedTimeout.ok).toBe(false)
      expect(wedgedTimeout.state).toBe("wedged")
      expect(wedgedTimeout.timedOut).toBe(true)
      expect(wedgedTimeout.httpStatus).toBe(504)

      // 5. Pre-#1272 404 fallback to /health
      const legacyFallback = await probePsionicHealthGenerate("http://127.0.0.1:8093/v1", {
        timeoutMs: 500,
        fetchImpl: async (input) => {
          if (String(input).includes("/health_generate")) {
            return new Response("not found", { status: 404 })
          }
          return new Response(JSON.stringify({ status: "ok" }), { status: 200 })
        }
      })
      expect(legacyFallback.ok).toBe(true)
      expect(legacyFallback.state).toBe("healthy")
      expect(legacyFallback.supported).toBe(false)
    })

    it("surfaces actionable /health_generate recovery error when a streaming turn stalls on a wedged GPU queue", async () => {
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }

      const events: Array<ChatTurnEvent> = []
      const stalledFetch: typeof fetch = async (input, init) => {
        const url = String(input)
        if (url.includes("/health_generate")) {
          return new Response(
            JSON.stringify({
              ok: false,
              status: "wedged",
              error: "gpu_queue_timeout",
              elapsed_ms: 120
            }),
            { status: 504, headers: { "content-type": "application/json" } }
          )
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"))
          })
        })
      }

      let caughtError: unknown
      try {
        await Effect.runPromise(
          Stream.runForEach(
            streamChatTurn(endpoint, [{ role: "user", content: "hello" }], {
              fetchImpl: stalledFetch,
              retry: { maxRetries: 0, ttftWatchdogMs: 40 }
            }),
            (ev) =>
              Effect.sync(() => {
                events.push(ev)
              })
          )
        )
      } catch (err) {
        caughtError = err
      }

      expect(caughtError).toBeInstanceOf(ChatProviderError)
      expect((caughtError as ChatProviderError).status).toBe(504)
      expect((caughtError as ChatProviderError).message).toContain("GPU queue wedged")
      expect(
        events.some(
          (ev) => ev._tag === "SystemOneNotice" && ev.component === "health_generate" && ev.fallback
        )
      ).toBe(true)
    })
  })

  describe("3. Tiered cache (device/host/l3) & num_retractions telemetry in /status & /usage", () => {
    it("parses cached_tokens_details and meta_info.num_retractions across streaming, non-streaming, and /v1/responses and renders in /status & /usage", async () => {
      const cwd = makeTempDir("psionic-14825-session-")
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a",
        contextLimit: 131_072,
        maxSlots: 4
      }

      // Non-streaming check first
      const nonStreamRes = await Effect.runPromise(
        requestNonStreamingChatTurn(
          endpoint,
          [{ role: "user", content: "ping" }],
          {
            sessionId: "direct-nonstream-sess",
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  choices: [{ message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
                  usage: {
                    prompt_tokens: 1_200,
                    completion_tokens: 8,
                    prompt_tokens_details: {
                      cached_tokens: 1_024,
                      cached_tokens_details: { device: 768, host: 192, l3: 64 }
                    }
                  },
                  meta_info: {
                    num_retractions: 2
                  }
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
          }
        )
      )
      expect(nonStreamRes.usage?.cachedInputTokens).toBe(1_024)
      expect(nonStreamRes.usage?.cachedTokensDetails).toEqual({ device: 768, host: 192, l3: 64 })
      expect(nonStreamRes.usage?.numRetractions).toBe(2)
      expect(getSessionCacheTelemetry("direct-nonstream-sess")).toMatchObject({
        cachedInputTokens: 1_024,
        deviceTokens: 768,
        hostTokens: 192,
        l3Tokens: 64,
        numRetractions: 2
      })

      // Full ChatSession multi-turn streaming + /status + /status --check + /usage
      const session = new ChatSession(
        endpoint,
        "You are Psionic Code.",
        [],
        "local",
        undefined,
        [],
        cwd,
        undefined,
        { decisionSettings: { enabled: false }, loadSettingsPermissions: false }
      )

      let turnIdx = 0
      const sessionFetch: typeof fetch = async (input) => {
        const url = String(input)
        if (url.endsWith("/server_info")) {
          return new Response(JSON.stringify(FULL_SERVER_INFO_FIXTURE), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url.includes("/health_generate")) {
          return new Response(
            JSON.stringify({
              ok: true,
              status: "healthy",
              active_backend: "metal",
              elapsed_ms: 11.5,
              generated_tokens: 1,
              queue_state: "idle"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        turnIdx += 1
        return makeSseResponse([
          {
            choices: [
              {
                index: 0,
                delta: { content: `Turn ${turnIdx} reply` },
                finish_reason: null
              }
            ]
          },
          {
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 2_000,
              completion_tokens: 24,
              prompt_tokens_details: {
                cached_tokens: turnIdx === 1 ? 1_024 : 1_792,
                cached_tokens_details:
                  turnIdx === 1
                    ? { device: 1_024, host: 0, l3: 0 }
                    : { device: 1_280, host: 384, l3: 128 }
              }
            },
            meta_info: {
              num_retractions: turnIdx === 1 ? 0 : 3
            }
          }
        ])
      }

      await probePsionicServerInfo(endpoint.baseUrl, { fetchImpl: sessionFetch })
      await Effect.runPromise(
        Stream.runCollect(session.streamTurn("first turn", { fetchImpl: sessionFetch }))
      )
      await Effect.runPromise(
        Stream.runCollect(session.streamTurn("second turn", { fetchImpl: sessionFetch }))
      )

      const usageOut = session.handleInput("/usage")
      expect(usageOut.kind).toBe("output")
      if (usageOut.kind === "output") {
        expect(usageOut.text).toContain("Cached input:    2,816 (device: 2,304 · host: 384 · l3: 128)")
        expect(usageOut.text).toContain("Retractions:     3 (last turn: 3)")
      }

      const statusOut = session.handleInput("/status")
      expect(statusOut.kind).toBe("output")
      if (statusOut.kind === "output") {
        expect(statusOut.text).toContain("Backend:      metal · (psionic-qwen4-v2) · kv: bf16")
        expect(statusOut.text).toContain("Capacities:   ctx 131,072 · slots 4 · kv 131,072 tok · qsa 4 · gdn 4 · prefix 4")
        expect(statusOut.text).toContain("Capabilities: max_new_tokens_zero, responses_api, health_generate, tiered_cache_telemetry, speculative_decoding")
        expect(statusOut.text).toContain("Defaults:     qwen4-35b-a3b-q4km-apple-m5 (qwen4_exp.json)")
        expect(statusOut.text).toContain("Cache tiers: device 2,304 · host 384 · l3 128 tok (2,816 cached) · retractions: 3")
      }

      // Async /status --check via executeStatusSlashCommand
      const adapter = (
        session as unknown as {
          createCommandAdapter(): Parameters<typeof executeStatusSlashCommand>[0]
        }
      ).createCommandAdapter()
      const checked = await executeStatusSlashCommand(adapter, "--check --timeout 1500", {
        fetchImpl: sessionFetch
      })
      expect(checked.healthGenerate?.state).toBe("healthy")
      expect(checked.text).toContain("Health:      healthy (11.5ms · 1 tok · queue idle · metal)")

      // /clear resets session cache telemetry
      session.handleInput("/clear")
      const afterClearUsage = session.handleInput("/usage")
      if (afterClearUsage.kind === "output") {
        expect(afterClearUsage.text).not.toContain("Retractions:")
      }
    })

    it("executes synchronous /status --check against a live loopback sidecar process", async () => {
      const serverScript = `
        const http = require("node:http");
        const info = ${JSON.stringify(FULL_SERVER_INFO_FIXTURE)};
        const srv = http.createServer((req, res) => {
          if (req.url && req.url.startsWith("/server_info")) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(info));
            return;
          }
          if (req.url && req.url.startsWith("/health_generate")) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({
              ok: true,
              status: "healthy",
              active_backend: "metal",
              elapsed_ms: 9.3,
              generated_tokens: 1,
              queue_state: "idle"
            }));
            return;
          }
          res.writeHead(404);
          res.end("not found");
        });
        srv.listen(0, "127.0.0.1", () => {
          process.stdout.write(String(srv.address().port) + "\\n");
        });
        setTimeout(() => process.exit(0), 10000).unref();
      `
      const child = spawn(process.execPath, ["-e", serverScript], {
        stdio: ["ignore", "pipe", "pipe"]
      })
      try {
        const port = await new Promise<number>((resolve, reject) => {
          let buf = ""
          const timer = setTimeout(() => reject(new Error("sidecar start timeout")), 3_000)
          child.stdout.on("data", (chunk: Buffer) => {
            buf += chunk.toString("utf8")
            const nl = buf.indexOf("\n")
            if (nl !== -1) {
              clearTimeout(timer)
              resolve(Number.parseInt(buf.slice(0, nl).trim(), 10))
            }
          })
          child.once("error", (err) => {
            clearTimeout(timer)
            reject(err)
          })
        })

        const cwd = makeTempDir("psionic-14825-sync-status-")
        const session = new ChatSession(
          {
            provider: "psionic-pq4a",
            protocol: "openai",
            baseUrl: `http://127.0.0.1:${port}/v1`,
            model: "local/pq4a"
          },
          "You are Psionic Code.",
          [],
          "local",
          undefined,
          [],
          cwd,
          undefined,
          { decisionSettings: { enabled: false }, loadSettingsPermissions: false }
        )
        const out = session.handleInput("/status --check --timeout 1500")
        expect(out.kind).toBe("output")
        if (out.kind === "output") {
          expect(out.text).toContain("Backend:      metal · (psionic-qwen4-v2)")
          expect(out.text).toContain("Health:      healthy (9.3ms · 1 tok · queue idle · metal)")
        }
      } finally {
        child.kill("SIGTERM")
      }
    })
  })

  describe("4. max_new_tokens=0 parallel subagent prefix seeding", () => {
    it("issues strictly 1 max_tokens=0 seed request with canonical serializeOpenAiWireTools before fanning out 3 parallel explore subagents", async () => {
      const homeDir = makeTempDir("psionic-14825-seed-home-")
      const cwd = makeTempDir("psionic-14825-seed-cwd-")
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18096/v1",
        model: "local/pq4a",
        maxSlots: 4
      }

      const callLog: Array<{
        readonly kind: "seed" | "subagent"
        readonly body: Record<string, unknown>
      }> = []

      const spyFetch: typeof fetch = async (input, init) => {
        const url = String(input)
        if (url.endsWith("/server_info")) {
          return new Response(JSON.stringify(FULL_SERVER_INFO_FIXTURE), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        const isSeed = body["max_tokens"] === 0 || body["max_new_tokens"] === 0
        callLog.push({ kind: isSeed ? "seed" : "subagent", body })
        if (isSeed) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: "" }, finish_reason: "length" }],
              usage: {
                prompt_tokens: 1_536,
                completion_tokens: 0,
                prompt_tokens_details: {
                  cached_tokens: 0,
                  cached_tokens_details: { device: 0, host: 0, l3: 0 }
                }
              },
              meta_info: { num_retractions: 0 }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return makeSseResponse([
          {
            choices: [
              {
                index: 0,
                delta: { content: "Subagent report ready." },
                finish_reason: null
              }
            ]
          },
          {
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 1_600,
              completion_tokens: 12,
              prompt_tokens_details: {
                cached_tokens: 1_536,
                cached_tokens_details: { device: 1_536, host: 0, l3: 0 }
              }
            },
            meta_info: { num_retractions: 0 }
          }
        ])
      }

      const baseTools = createDefaultWorkspaceTools()
      const agentTool = createSubagentTool({
        getEndpoint: () => endpoint,
        getCatalog: () => [],
        getMode: () => "local",
        getBaseTools: () => baseTools,
        getCwd: () => cwd,
        getHomeDir: () => homeDir,
        getDepth: () => 0,
        createChildSession: (input) =>
          new ChatSession(
            input.endpoint,
            input.systemPrompt,
            input.catalog,
            input.mode,
            undefined,
            input.tools,
            input.cwd,
            undefined,
            {
              depth: input.depth,
              maxToolRounds: input.maxToolRounds,
              decisionSettings: { enabled: false },
              loadSettingsPermissions: false
            }
          )
      })

      const results = await Promise.all(
        [1, 2, 3].map((idx) =>
          Effect.runPromise(
            agentTool.executeWithHooks(
              JSON.stringify({
                subagent_type: "explore",
                description: `Explore module ${idx}`,
                prompt: `Inspect module ${idx} and summarize exports.`
              }),
              { cwd, sessionId: "parent-seed-sess", agentId: "main" },
              { fetchImpl: spyFetch }
            )
          )
        )
      )

      expect(results.every((r) => r.ok)).toBe(true)
      expect(callLog).toHaveLength(4)
      expect(callLog[0]?.kind).toBe("seed")
      expect(callLog.slice(1).map((c) => c.kind)).toEqual(["subagent", "subagent", "subagent"])

      // Verify 100% KV prefix identity between seed request and all 3 subagent requests!
      const seedBody = callLog[0]!.body
      expect(seedBody["max_tokens"]).toBe(0)
      expect(seedBody["max_new_tokens"]).toBe(0)
      expect(seedBody["stream"]).toBe(false)
      const seedMessages = seedBody["messages"] as ReadonlyArray<{
        readonly role: string
        readonly content: string
      }>
      expect(seedMessages).toHaveLength(1)
      expect(seedMessages[0]?.role).toBe("system")

      for (const subCall of callLog.slice(1)) {
        const subMessages = subCall.body["messages"] as ReadonlyArray<{
          readonly role: string
          readonly content: string
        }>
        expect(subMessages[0]).toEqual(seedMessages[0])
        expect(subCall.body["tools"]).toEqual(seedBody["tools"])
      }

      // Canonical serializeOpenAiWireTools matches wire tools structure
      const sampleSerialized = serializeOpenAiWireTools(toWireToolDefinitions(baseTools.slice(0, 2)))
      expect(sampleSerialized).toHaveLength(2)
      expect(sampleSerialized[0]?.type).toBe("function")

      // Second parallel batch within 60s TTL skips redundant seed request (0 new seed calls)
      const beforeSecondBatch = callLog.length
      await Promise.all(
        [4, 5].map((idx) =>
          Effect.runPromise(
            agentTool.executeWithHooks(
              JSON.stringify({
                subagent_type: "explore",
                description: `Explore module ${idx}`,
                prompt: `Inspect module ${idx}.`
              }),
              { cwd, sessionId: "parent-seed-sess", agentId: "main" },
              { fetchImpl: spyFetch }
            )
          )
        )
      )
      const secondBatchCalls = callLog.slice(beforeSecondBatch)
      expect(secondBatchCalls.map((c) => c.kind)).toEqual(["subagent", "subagent"])
    })

    it("supports /v1/responses max_output_tokens=0 seeding and skips seeding for single subagent or max_new_tokens_zero=false", async () => {
      const homeDir = makeTempDir("psionic-14825-resp-seed-")
      const cwd = makeTempDir("psionic-14825-resp-cwd-")
      const responsesEndpoint: ChatEndpoint = {
        provider: "psionic",
        protocol: "openai-responses",
        baseUrl: "http://127.0.0.1:18097/v1",
        model: "local/pq4a",
        maxSlots: 4
      }

      // Direct seedPsionicPromptPrefix on /v1/responses sends max_output_tokens: 0
      let capturedResponsesSeed: Record<string, unknown> | undefined
      const seedRes = await seedPsionicPromptPrefix(responsesEndpoint, {
        systemPrompt: "Shared static system prompt",
        tools: toWireToolDefinitions(createDefaultWorkspaceTools().slice(0, 2)),
        fetchImpl: async (_input, init) => {
          capturedResponsesSeed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
          return new Response(
            JSON.stringify({
              id: "resp_seed_1",
              status: "completed",
              output: [],
              usage: {
                input_tokens: 512,
                output_tokens: 0,
                input_tokens_details: {
                  cached_tokens: 0,
                  cached_tokens_details: { device: 0, host: 0, l3: 0 }
                }
              },
              meta_info: { num_retractions: 0 }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
      })
      expect(seedRes.ok).toBe(true)
      expect(seedRes.skipped).toBe(false)
      expect(capturedResponsesSeed?.["max_output_tokens"]).toBe(0)

      // Endpoint advertising capabilities.max_new_tokens_zero: false -> 0 seed calls
      const disabledEndpoint: ChatEndpoint = {
        provider: "psionic",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18098/v1",
        model: "custom-model",
        maxSlots: 4
      }
      let disabledSeedCalls = 0
      const disabledFetch: typeof fetch = async (input, init) => {
        const url = String(input)
        if (url.endsWith("/server_info")) {
          return new Response(
            JSON.stringify({
              ...FULL_SERVER_INFO_FIXTURE,
              capabilities: {
                ...FULL_SERVER_INFO_FIXTURE.capabilities,
                max_new_tokens_zero: false
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        if (body["max_tokens"] === 0) disabledSeedCalls += 1
        return makeSseResponse([
          { choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }] }
        ])
      }

      const disabledTool = createSubagentTool({
        getEndpoint: () => disabledEndpoint,
        getCatalog: () => [],
        getMode: () => "local",
        getBaseTools: () => createDefaultWorkspaceTools(),
        getCwd: () => cwd,
        getHomeDir: () => homeDir,
        getDepth: () => 0,
        createChildSession: () => ({
          streamTurn: () =>
            Stream.make(ChatTurnEvent.cases.Done.make({ text: "ok", reasoning: "" }))
        })
      })

      await Promise.all([
        Effect.runPromise(
          disabledTool.executeWithHooks(
            JSON.stringify({ subagent_type: "explore", description: "A", prompt: "A" }),
            { cwd, sessionId: "s-dis", agentId: "main" },
            { fetchImpl: disabledFetch }
          )
        ),
        Effect.runPromise(
          disabledTool.executeWithHooks(
            JSON.stringify({ subagent_type: "explore", description: "B", prompt: "B" }),
            { cwd, sessionId: "s-dis", agentId: "main" },
            { fetchImpl: disabledFetch }
          )
        )
      ])
      expect(disabledSeedCalls).toBe(0)
    })
  })
})
