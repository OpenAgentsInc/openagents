import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { saveStoredOpenAgentsAuth } from "../src/auth/openagentsAuth.ts"
import { isCloudFeatureEnabled, isDevTbenchFeatureEnabled } from "../src/features.ts"
import {
  MID_TURN_COMPACT_COOLDOWN_ROUNDS,
  MID_TURN_COMPACT_HIGH_WATER_RATIO,
  MID_TURN_COMPACT_KEEP_RECENT_ROUNDS,
  SHRINK_STEPS,
  TRANSCRIPT_LEVELS,
  buildPostCompactionRestoration,
  buildProgressiveCompactionTranscript,
  compactConversationHistory,
  compactConversationWithDecision,
  compactForOverflowRecovery,
  compactMidTurnMessages,
  estimateMessageChars,
  estimateMessageTokens,
  estimateTurnPromptTokensConservative,
  formatMidTurnCompactionNoticeSummary,
  resolveMidTurnContextBudgetTokens,
  selectSubagentsForRestoration
} from "../src/chat/compaction.ts"
import { PsionicSpeculativeCompactionController } from "../src/chat/speculativeCompaction.ts"
import { probePsionicServerProps } from "../src/chat/localPsionic.ts"
import { readStoredPreferences, saveStoredPreferences } from "../src/chat/preferences.ts"
import {
  DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
  DEFAULT_MAX_ACTIVE_IMAGES,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  abortInFlightPsionicPrewarm,
  computeRetryDelayMs,
  createThinkTagSplitter,
  isChatCapableModel,
  isRetryableHttpStatus,
  isVisionCapableEndpoint,
  makeProviderRetrySchedule,
  markPsionicPrefixWarmed,
  parseRetryAfterMs,
  parseSseDataPayload,
  prewarmPsionicQwen4Prefix,
  resolveChatEndpoint,
  resolveChatSelection,
  serializeAnthropicMessages,
  serializeAnthropicSystemBlocks,
  serializeOpenAiMessages,
  splitSystemPromptAtDynamicBoundary,
  stripImagesOutsideActiveWindow,
  stripSystemPromptDynamicBoundary,
  streamChatTurn,
  summarizeStrippedImageAttachments,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatImageAttachment,
  type ChatMessage,
  type ChatTurnEvent
} from "../src/chat/provider.ts"
import { ChatSession, resolveRoundReasoningEffort } from "../src/chat/session.ts"
import { parseCliArgs } from "../src/cli.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"
import { formatTurnMetrics } from "../src/tui/metrics.ts"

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
        '{"choices":[{"delta":{"reasoning_content":"step 1"}}],"usage":{"prompt_tokens":10,"completion_tokens":4},"psionic_metrics":{"decodeTokPerSec":80.02,"ttftMs":208.8}}'
      )
    ).toEqual({
      delta: undefined,
      reasoningDelta: "step 1",
      usage: { inputTokens: 10, outputTokens: 4 },
      serverTokPerSec: 80.02,
      serverTtftMs: 208.8
    })

    expect(parseSseDataPayload("openai", "[DONE]")).toEqual({ done: true })

    if (isCloudFeatureEnabled()) {
      expect(
        parseSseDataPayload(
          "anthropic",
          '{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}'
        )
      ).toEqual({ delta: "hi" })
    } else {
      expect(() =>
        parseSseDataPayload(
          "anthropic",
          '{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}'
        )
      ).toThrow(/not included in Psionic Code v0\.2/)
    }
  })

  it("extracts inline <think>...</think> spans split across arbitrary SSE chunks", () => {
    const splitter = createThinkTagSplitter()
    const parts = [
      ...splitter.push("<th"),
      ...splitter.push("ink>First step. "),
      ...splitter.push("Second step.</thi"),
      ...splitter.push("nk>Final answer."),
      ...splitter.flush()
    ]
    const reasoning = parts
      .filter((p) => p.kind === "reasoning")
      .map((p) => p.text)
      .join("")
    const delta = parts
      .filter((p) => p.kind === "delta")
      .map((p) => p.text)
      .join("")

    expect(reasoning).toBe("First step. Second step.")
    expect(delta).toBe("Final answer.")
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

  it.skipIf(!isCloudFeatureEnabled())(
    "filters out non-chat models (clef, embeddings, ASR, completions-only) and prefers openagents/pq4a",
    async () => {
    expect(isChatCapableModel({ id: "clef:latest" })).toBe(false)
    expect(isChatCapableModel({ id: "clef-flash:latest" })).toBe(false)
    expect(isChatCapableModel({ id: "bge-small-en-v1.5" })).toBe(false)
    expect(isChatCapableModel({ id: "nomic-embed-text-v1.5" })).toBe(false)
    expect(
      isChatCapableModel({
        id: "openagents/inkling-2-mini-base",
        endpoint: "/api/v1/completions",
        supportedEndpoints: ["/api/v1/completions"]
      })
    ).toBe(false)
    expect(isChatCapableModel({ id: "openagents/pq4a" })).toBe(true)
    expect(isChatCapableModel({ id: "Qwen3.5-0.8B-Q8_0.gguf" })).toBe(true)

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "https://openagents.com/api/v1/models") {
        return new Response(
          JSON.stringify({
            data: [
              { id: "openagents/inkling-2-mini-base", endpoint: "/api/v1/completions" },
              { id: "openagents/pq4a", label: "PQ4A (TPU & Swarm)" },
              { id: "google/gemini-4-neon", label: "Gemini 4 Neon" }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "http://127.0.0.1:11434/v1/models") {
        return new Response(
          JSON.stringify({ data: [{ id: "clef:latest" }, { id: "clef-flash:latest" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      throw new Error("offline")
    }

    const adminHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-chat-admin-"))
    try {
      saveStoredOpenAgentsAuth(
        {
          origin: "https://openagents.com",
          accountId: "acct_admin",
          email: "chris@openagents.com",
          label: "Chris",
          accessToken: "test-token",
          authKind: "workos"
        },
        adminHome
      )
      const selection = await Effect.runPromise(
        resolveChatSelection({
          env: {},
          homeDir: adminHome,
          fetchImpl: mockFetch
        })
      )

      expect(selection.endpoint.provider).toBe("openagents")
      expect(selection.endpoint.model).toBe("openagents/pq4a")
      expect(selection.catalog.map((m) => m.id)).toEqual(["openagents/pq4a", "google/gemini-4-neon"])
    } finally {
      fs.rmSync(adminHome, { recursive: true, force: true })
    }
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
    const session = new ChatSession(
      endpoint,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { decisionSettings: { enabled: false } }
    )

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
    expect(session.getHistory()).toHaveLength(2)
    expect(session.getHistory()[0]?.role).toBe("user")
    expect(session.getHistory()[0]?.content).toContain("## Available skills")
    expect(session.getHistory()[0]?.content.endsWith("\n\nhi")).toBe(true)
    expect(session.getHistory()[1]).toEqual({ role: "assistant", content: "Hello Psionic!" })
    expect(session.getStats()).toEqual({
      turns: 1,
      totalInputTokens: 12,
      totalOutputTokens: 5
    })

    if (isCloudFeatureEnabled()) {
      expect(session.handleInput("/model clef-flash:latest")).toMatchObject({
        kind: "output",
        text: "Switched active model to clef-flash:latest (psionic).",
        switchedEndpoint: { model: "clef-flash:latest" }
      })
      expect(session.getEndpoint().model).toBe("clef-flash:latest")
    } else {
      const rejected = session.handleInput("/model clef-flash:latest")
      expect(rejected.kind).toBe("output")
      if (rejected.kind === "output") {
        expect(rejected.text).toContain("Supported local models: 'local/pq4a', 'local/mistral-5-nano'")
      }
      expect(session.handleInput("/model local/pq4a")).toMatchObject({
        kind: "output",
        switchedEndpoint: { model: "local/pq4a" }
      })
    }
    expect(session.handleInput("/clear").kind).toBe("clear")
    expect(session.getHistory()).toHaveLength(0)
    expect(session.handleInput("/exit")).toEqual({ kind: "exit" })
  })

  it("switches both model and endpoint across the discovered catalog via /model", () => {
    const catalog: ReadonlyArray<AvailableModelOption> = [
      {
        id: "openagents/pq4a",
        label: "PQ4A",
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        apiKey: "tok",
        status: "cloud"
      },
      {
        id: "Qwen3.5-0.8B-Q8_0.gguf",
        label: "Qwen3.5 0.8B (Local Psionic Metal)",
        provider: "psionic-pylon",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18197/v1",
        status: "live"
      }
    ]
    const session = new ChatSession(
      {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: "openagents/pq4a",
        apiKey: "tok"
      },
      undefined,
      catalog,
      "auto",
      {
        origin: "https://openagents.com",
        accountId: "acct_admin",
        email: "chris@openagents.com",
        label: "Chris",
        accessToken: "tok",
        authKind: "workos"
      }
    )

    const listRes = session.handleInput("/model")
    expect(listRes.kind).toBe("output")
    if (listRes.kind === "output") {
      expect(listRes.text).toContain("openagents/pq4a")
      expect(listRes.text).toContain("Qwen3.5-0.8B-Q8_0.gguf")
    }

    const switchRes = session.handleInput("/model 2")
    expect(switchRes.kind).toBe("output")
    if (isCloudFeatureEnabled()) {
      expect(session.getEndpoint().provider).toBe("psionic-pylon")
      expect(session.getEndpoint().baseUrl).toBe("http://127.0.0.1:18197/v1")
      expect(session.getEndpoint().model).toBe("Qwen3.5-0.8B-Q8_0.gguf")
    } else {
      // Unsupported models are rejected in v0.2 local-only build
      if (switchRes.kind === "output") {
        expect(switchRes.text).toContain("Supported local models: 'local/pq4a', 'local/mistral-5-nano'")
      }
    }
  })

  it("persists model & mode preferences and restores Qwen4 over tiny fallback models", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-prefs-test-"))
    try {
      saveStoredPreferences(
        { model: "local/psionic-qwen4-35b-a3b", provider: "psionic-qwen4" },
        tmpHome
      )
      saveStoredPreferences({ mode: "local" }, tmpHome)
      expect(readStoredPreferences(tmpHome)).toEqual({
        mode: "local",
        model: "local/psionic-qwen4-35b-a3b",
        modelDefaultEpoch: 3,
        provider: "psionic-qwen4"
      })

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input)
        if (url === "http://127.0.0.1:8093/v1/models") {
          return new Response(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url === "http://127.0.0.1:18197/v1/models") {
          return new Response(JSON.stringify({ data: [{ id: "Qwen3.5-0.8B-Q8_0.gguf" }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response("not found", { status: 404 })
      }

      const selected = await Effect.runPromise(
        resolveChatSelection({
          env: {},
          homeDir: tmpHome,
          fetchImpl: mockFetch
        })
      )
      expect(selected.mode).toBe("local")
      expect(selected.endpoint.provider).toBe("psionic-pq4a")
      expect(selected.endpoint.model).toBe("local/pq4a")
      expect(selected.endpoint.baseUrl).toBe("http://127.0.0.1:8093/v1")

      // When port 8093 /props reports PQ4A surgical LoRA active, discovery identifies it as local/pq4a
      const pq4aFetch: typeof fetch = async (input) => {
        const url = String(input)
        if (url === "http://127.0.0.1:8093/v1/models") {
          return new Response(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url === "http://127.0.0.1:8093/props") {
          return new Response(
            JSON.stringify({
              ok: true,
              model_id: "qwen4-35b-a3b",
              active_lora_path:
                "/Users/test/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/adapter_model.safetensors"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      }

      saveStoredPreferences({ model: "local/pq4a", provider: "psionic-pq4a" }, tmpHome)
      const pq4aSelected = await Effect.runPromise(
        resolveChatSelection({
          env: {},
          homeDir: tmpHome,
          fetchImpl: pq4aFetch
        })
      )
      expect(pq4aSelected.endpoint.provider).toBe("psionic-pq4a")
      expect(pq4aSelected.endpoint.model).toBe("local/pq4a")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})

describe("Layer 8 — CLI Parsing & Headless Mode", () => {
  it.skipIf(!isCloudFeatureEnabled())(
    "parses print, mode, auth, model, and base-url flags",
    () => {
    expect(
      parseCliArgs([
        "--",
        "-p",
        "say hi",
        "--json",
        "--cloud",
        "-m",
        "openagents/pq4a",
        "--base-url",
        "http://127.0.0.1:18197/v1"
      ])
    ).toEqual({
      mode: "print",
      executionMode: "cloud",
      explicitMode: true,
      prompt: "say hi",
      json: true,
      noBrowser: false,
      model: "openagents/pq4a",
      baseUrl: "http://127.0.0.1:18197/v1",
      systemPrompt: undefined
    })

    expect(parseCliArgs([])).toMatchObject({ mode: "tui", explicitMode: false })
    expect(parseCliArgs(["--fullscreen"]).mode).toBe("tui")
    expect(parseCliArgs(["--local"])).toMatchObject({
      executionMode: "local",
      explicitMode: true
    })
    expect(parseCliArgs(["login", "--email", "dev@example.com"])).toMatchObject({
      mode: "login",
      email: "dev@example.com"
    })
    expect(parseCliArgs(["logout"]).mode).toBe("logout")
    expect(parseCliArgs(["whoami"]).mode).toBe("whoami")
    expect(parseCliArgs(["-p"]).mode).toBe("error")
    expect(parseCliArgs(["--harness", "fast"]).mode).toBe("error")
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

describe("Phase 3 — PQ4A In-Decoder Harness Contract", () => {
  it("probes /props and parses model_id, LoRA, and DFlash fields", async () => {
    const withProps: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          model_id: "qwen4-35b-a3b",
          active_lora_id: "pq4a-v24",
          active_lora_path: "/models/psionic-surgical-lora/adapter_model.safetensors",
          dflash_ready: true,
          draft_k: 7
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    const props = await probePsionicServerProps(8093, withProps)
    expect(props).toEqual({
      modelId: "qwen4-35b-a3b",
      activeLoraId: "pq4a-v24",
      activeLoraPath: "/models/psionic-surgical-lora/adapter_model.safetensors",
      dflashReady: true,
      draftK: 7
    })

    const withoutDflash: typeof fetch = async () =>
      new Response(JSON.stringify({ ok: true, model_id: "qwen4-35b-a3b" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    const legacyProps = await probePsionicServerProps(8093, withoutDflash)
    expect(legacyProps?.dflashReady).toBe(false)
  })

  it("handles /effort slash command, --effort CLI flag, and persists reasoningEffort", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-effort-prefs-"))
    try {
      const parsed = parseCliArgs(["--effort", "medium", "-p", "hello"])
      expect(parsed.mode).toBe("print")
      expect(parsed.reasoningEffort).toBe("medium")

      const invalid = parseCliArgs(["--effort", "turbo"])
      expect(invalid.mode).toBe("error")

      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }
      const session = new ChatSession(
      endpoint,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { decisionSettings: { enabled: false } }
    )
      expect(session.getReasoningEffort()).toBe("auto")

      // Round-aware IR6 Stage 1/2 auto effort schedule (medium baseline/synthesis -> high on error)
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "auto",
          round: 0,
          synthesisMode: "normal",
          consecutiveToolErrors: 0,
          lastRoundHadReadOrSearch: false,
          lastRoundMutated: false,
          lastRoundBashFailed: false
        })
      ).toBe("medium")
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "auto",
          round: 1,
          synthesisMode: "normal",
          consecutiveToolErrors: 0,
          lastRoundHadReadOrSearch: true,
          lastRoundMutated: false,
          lastRoundBashFailed: false
        })
      ).toBe("medium")
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "auto",
          round: 2,
          synthesisMode: "normal",
          consecutiveToolErrors: 0,
          lastRoundHadReadOrSearch: false,
          lastRoundMutated: true,
          lastRoundBashFailed: false
        })
      ).toBe("medium")
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "auto",
          round: 3,
          synthesisMode: "normal",
          consecutiveToolErrors: 1,
          lastRoundHadReadOrSearch: false,
          lastRoundMutated: false,
          lastRoundBashFailed: true
        })
      ).toBe("high")
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "auto",
          round: 4,
          synthesisMode: "normal",
          consecutiveToolErrors: 2,
          lastRoundHadReadOrSearch: false,
          lastRoundMutated: false,
          lastRoundBashFailed: true
        })
      ).toBe("high")
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "auto",
          round: 2,
          synthesisMode: "notice",
          consecutiveToolErrors: 1,
          lastRoundHadReadOrSearch: true,
          lastRoundMutated: false,
          lastRoundBashFailed: true
        })
      ).toBe("medium")
      // Explicit user effort wins (except "low" escalating after an error)
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "low",
          round: 1,
          synthesisMode: "normal",
          consecutiveToolErrors: 0,
          lastRoundHadReadOrSearch: true,
          lastRoundMutated: false,
          lastRoundBashFailed: false
        })
      ).toBe("low")
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "low",
          round: 1,
          synthesisMode: "normal",
          consecutiveToolErrors: 1,
          lastRoundHadReadOrSearch: false,
          lastRoundMutated: false,
          lastRoundBashFailed: true
        })
      ).toBe("medium")
      // Budget-aware pacing: never escalate past 40% elapsed, step heavy effort to "low" past 65%,
      // step "high" -> "medium" on smooth post-mutation rounds, and keep explicit "off" strictly "off".
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "off",
          round: 2,
          synthesisMode: "normal",
          consecutiveToolErrors: 3,
          lastRoundHadReadOrSearch: false,
          lastRoundMutated: false,
          lastRoundBashFailed: true,
          elapsedFraction: 0.2
        })
      ).toBe("off")
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "high",
          round: 2,
          synthesisMode: "normal",
          consecutiveToolErrors: 0,
          lastRoundHadReadOrSearch: false,
          lastRoundMutated: true,
          lastRoundBashFailed: false,
          elapsedFraction: 0.3
        })
      ).toBe("medium")
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "high",
          round: 4,
          synthesisMode: "normal",
          consecutiveToolErrors: 1,
          lastRoundHadReadOrSearch: false,
          lastRoundMutated: false,
          lastRoundBashFailed: true,
          elapsedFraction: 0.72
        })
      ).toBe("low")
      expect(
        resolveRoundReasoningEffort({
          baseEffort: "low",
          round: 3,
          synthesisMode: "normal",
          consecutiveToolErrors: 1,
          lastRoundHadReadOrSearch: false,
          lastRoundMutated: false,
          lastRoundBashFailed: true,
          elapsedFraction: 0.5
        })
      ).toBe("low")

      const setRes = session.handleInput("/effort high")
      expect(setRes.kind).toBe("output")
      if (setRes.kind === "output") {
        expect(setRes.switchedEffort).toBe("high")
      }
      expect(session.getReasoningEffort()).toBe("high")

      saveStoredPreferences({ reasoningEffort: "high" }, tmpHome)
      expect(readStoredPreferences(tmpHome)?.reasoningEffort).toBe("high")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("parses psionic_harness SSE telemetry into metrics.harness and formats turn metrics", async () => {
    const rawChunk = JSON.stringify({
      choices: [{ delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 64 },
      psionic_metrics: { decodeTokPerSec: 44.2, ttftMs: 120 },
      psionic_harness: {
        profile: "fast",
        steps: 412,
        loops_caught: 1,
        rewinds: 1,
        indent_masks: 0,
        close_nudges: 3,
        min_p_active: true,
        close_peak_prob: 0.412,
        margin_ema: 3.84,
        gdn_min_rank: 1.42,
        gdn_osc_max: 0.61
      }
    })

    const parsed = parseSseDataPayload("openai", rawChunk)
    expect(parsed?.harness).toEqual({
      profile: "fast",
      steps: 412,
      loopsCaught: 1,
      rewinds: 1,
      indentMasks: 0,
      closeNudges: 3,
      minPActive: true,
      closePeakProb: 0.412,
      marginEma: 3.84,
      gdnMinRank: 1.42,
      gdnOscMax: 0.61
    })

    const mockFetch: typeof fetch = async () =>
      createMockSseResponse([
        'data: {"choices":[{"delta":{"content":"Done."}}]}',
        `data: ${rawChunk}`,
        "data: [DONE]"
      ])

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(endpoint, [{ role: "user", content: "test" }], {
            fetchImpl: mockFetch
          })
        )
      )
    ) as Array<ChatTurnEvent>

    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag).toBe("Done")
    if (done?._tag === "Done") {
      expect(done.metrics?.harness).toEqual(parsed?.harness)
      expect(formatTurnMetrics(done.metrics!)).toBe(
        `44.2 tok/s · 64 tok · ${Math.max(0.1, done.metrics!.elapsedMs / 1000).toFixed(1)}s`
      )
    }

    expect(
      formatTurnMetrics({
        tokensPerSecond: 44.2,
        outputTokens: 64,
        elapsedMs: 1500,
        estimated: false
      })
    ).toBe("44.2 tok/s · 64 tok · 1.5s")
  })

  it("debounces full-prefix PQ4A prewarm (system_only:false), cancels on turn start, and dedupes warmed prefixes", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a"
    }
    const prewarmCalls: Array<{ readonly system_only?: boolean; readonly tools?: ReadonlyArray<unknown> }> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      prewarmCalls.push(JSON.parse(String(init?.body ?? "{}")) as { readonly system_only?: boolean; readonly tools?: ReadonlyArray<unknown> })
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }
    const sampleTools = [
      { name: "read", description: "Read file", parameters: { type: "object" as const, properties: {}, required: [] } }
    ]

    // 1. Aborting during debounce cancels the HTTP call completely (zero single-slot Metal stall).
    const cancelledPrewarm = prewarmPsionicQwen4Prefix(endpoint, "sys-cancel", sampleTools, mockFetch, 80)
    abortInFlightPsionicPrewarm(endpoint.baseUrl)
    await cancelledPrewarm
    expect(prewarmCalls).toHaveLength(0)

    // 2. Completing debounce sends system_only:false with full tools and dedupes subsequent calls.
    await prewarmPsionicQwen4Prefix(endpoint, "sys-warm", sampleTools, mockFetch, 10)
    expect(prewarmCalls).toHaveLength(1)
    expect(prewarmCalls[0]?.system_only).toBe(false)
    expect(prewarmCalls[0]?.tools).toHaveLength(1)

    await prewarmPsionicQwen4Prefix(endpoint, "sys-warm", sampleTools, mockFetch, 10)
    expect(prewarmCalls).toHaveLength(1)

    // 3. markPsionicPrefixWarmed also suppresses redundant prewarms for the same key.
    markPsionicPrefixWarmed(endpoint.baseUrl, endpoint.model, "sys-turn-warmed", sampleTools)
    await prewarmPsionicQwen4Prefix(endpoint, "sys-turn-warmed", sampleTools, mockFetch, 10)
    expect(prewarmCalls).toHaveLength(1)
  })

  it("strips PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY in prewarmPsionicQwen4Prefix and deduplicates against markPsionicPrefixWarmed", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18098/v1",
      model: "local/pq4a"
    }
    const sentBodies: Array<{
      readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
    }> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      sentBodies.push(
        JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
      )
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }
    const sampleTools = [
      { name: "read", description: "Read file", parameters: { type: "object" as const, properties: {}, required: [] } }
    ]

    const rawSystemPrompt = `Static prefix\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\nDynamic suffix`
    const strippedSystemPrompt = stripSystemPromptDynamicBoundary(rawSystemPrompt)
    expect(strippedSystemPrompt).not.toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)

    // 1. Prewarm strips dynamic boundary from the wire body so it matches /v1/chat/completions byte-for-byte.
    await prewarmPsionicQwen4Prefix(endpoint, rawSystemPrompt, sampleTools, mockFetch, 5)
    expect(sentBodies).toHaveLength(1)
    expect(sentBodies[0]?.messages?.[0]?.content).toBe(strippedSystemPrompt)
    expect(sentBodies[0]?.messages?.[0]?.content).not.toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)

    // 2. Subsequent prewarm with the stripped prompt deduplicates cleanly against the cached key.
    await prewarmPsionicQwen4Prefix(endpoint, strippedSystemPrompt, sampleTools, mockFetch, 5)
    expect(sentBodies).toHaveLength(1)

    // 3. markPsionicPrefixWarmed with stripped prompt deduplicates prewarmPsionicQwen4Prefix with raw boundary prompt.
    const rawSystemPrompt2 = `Static prefix 2\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\nDynamic suffix 2`
    markPsionicPrefixWarmed(
      endpoint.baseUrl,
      endpoint.model,
      stripSystemPromptDynamicBoundary(rawSystemPrompt2),
      sampleTools
    )
    await prewarmPsionicQwen4Prefix(endpoint, rawSystemPrompt2, sampleTools, mockFetch, 5)
    expect(sentBodies).toHaveLength(1)
  })

  it("attaches Turn-1 briefing to user message on local PQ4A so turnMessages[0] stays byte-identical across turns", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18099/v1",
      model: "local/pq4a"
    }
    const capturedRequests: Array<ReadonlyArray<{ readonly role: string; readonly content: string }>> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
      }
      capturedRequests.push(body.messages ?? [])
      return createMockSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}`,
        "data: [DONE]"
      ])
    }

    const session = new ChatSession(endpoint, undefined, [], "local", undefined, undefined, process.cwd(), undefined, {
      persistGoal: false,
      decisionSettings: { enabled: true }
    })

    // Turn 1 references a real workspace file so Turn-1 briefing generates host evidence.
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Inspect package.json", { fetchImpl: mockFetch })))
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Follow-up question", { fetchImpl: mockFetch })))

    expect(capturedRequests).toHaveLength(2)
    const turn1Messages = capturedRequests[0]!
    const turn2Messages = capturedRequests[1]!

    // System message must NOT be mutated by Turn-1 briefing and must remain byte-identical across turns.
    expect(turn1Messages[0]?.role).toBe("system")
    expect(turn1Messages[0]?.content).not.toContain("System One Turn-1 Context Briefing")
    expect(turn2Messages[0]?.role).toBe("system")
    expect(turn2Messages[0]?.content).toBe(turn1Messages[0]?.content)

    // When Decision-8B briefing is active, it attaches to the Turn-1 user message instead of mutating system.
    expect(turn1Messages[1]?.role).toBe("user")
    if (isCloudFeatureEnabled()) {
      expect(turn1Messages[1]?.content).toContain("System One Turn-1 Context Briefing")
    } else {
      expect(turn1Messages[1]?.content).toContain("Inspect package.json")
    }
  })

  it("cancels pending PQ4A prewarm synchronously at the start of streamTurn before async briefing runs", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18100/v1",
      model: "local/pq4a"
    }
    let prewarmFetchCount = 0
    const mockPrewarmFetch: typeof fetch = async () => {
      prewarmFetchCount += 1
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }
    const mockChatFetch: typeof fetch = async () =>
      createMockSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}`,
        "data: [DONE]"
      ])

    const session = new ChatSession(endpoint, undefined, [], "local", undefined, undefined, process.cwd(), undefined, {
      persistGoal: false
    })
    const sampleTools = [
      { name: "read", description: "Read file", parameters: { type: "object" as const, properties: {}, required: [] } }
    ]

    // Schedule a short-debounce prewarm that would otherwise fire while async Turn-1 briefing runs.
    const pendingPrewarm = prewarmPsionicQwen4Prefix(
      endpoint,
      "sys-pending-cancel",
      sampleTools,
      mockPrewarmFetch,
      30
    )

    // Calling streamTurn() must synchronously cancel the pending prewarm before briefing/chat runs.
    const stream = session.streamTurn("Inspect package.json", { fetchImpl: mockChatFetch })
    await pendingPrewarm
    expect(prewarmFetchCount).toBe(0)

    await Effect.runPromise(Stream.runDrain(stream))
    expect(prewarmFetchCount).toBe(0)
  })

  it("filters inactive goal/RSI schemas out of wire tools while keeping getTools() complete", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18094/v1",
      model: "local/pq4a"
    }
    const seenToolNames: Array<ReadonlyArray<string>> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly tools?: ReadonlyArray<{ readonly function: { readonly name: string } }>
      }
      seenToolNames.push((body.tools ?? []).map((t) => t.function.name))
      return createMockSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}`,
        "data: [DONE]"
      ])
    }

    const session = new ChatSession(endpoint, undefined, [], "local", undefined, undefined, process.cwd(), undefined, {
      persistGoal: false
    })
    // Full tool registry remains intact for unit tests and dynamic activation
    expect(session.getTools().map((t) => t.name)).toContain("rsi_record_experiment")
    expect(session.getTools().map((t) => t.name)).toContain("create_goal")

    // Ordinary turn on local PQ4A defaults to stable lean <= 14-tool surface (12 core+stable
    // tools + `get_dynamic_tools` + `call_dynamic_tool`, omitting inactive goal/RSI &
    // heavy optional schemas so `# Tools` never mutates across turns).
    await Effect.runPromise(Stream.runDrain(session.streamTurn("hi", { fetchImpl: mockFetch })))
    expect(seenToolNames[0]).toContain("read")
    expect(seenToolNames[0]).toContain("bash")
    expect(seenToolNames[0]).toContain("list")
    expect(seenToolNames[0]).toContain("agent")
    expect(seenToolNames[0]).toContain("webfetch")
    expect(seenToolNames[0]).toContain("websearch")
    expect(seenToolNames[0]).toContain("get_dynamic_tools")
    expect(seenToolNames[0]).toContain("call_dynamic_tool")
    expect(seenToolNames[0]).not.toContain("rsi_record_experiment")
    expect(seenToolNames[0]).not.toContain("create_goal")
    expect(seenToolNames[0]?.length).toBeLessThanOrEqual(18)

    // Activating /rsi immediately exposes RSI tools on the wire, and /tools all exposes heavy tools (e.g. lsp)
    session.handleInput("/tools all")
    session.handleInput("/rsi Speed up parser")
    await Effect.runPromise(Stream.runDrain(session.streamTurn("go", { fetchImpl: mockFetch })))
    expect(seenToolNames[1]).toContain("agent")
    expect(seenToolNames[1]).toContain("lsp")
    expect(seenToolNames[1]).toContain("rsi_record_experiment")
    expect(seenToolNames[1]).toContain("rsi_loop_state")
  })

  it("flushes trailing prose before streaming ToolCallDraft events so text never stalls behind tool JSON", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18095/v1",
      model: "local/pq4a"
    }
    const sseLines = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "One surveying " } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "the workspace packages." } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_0", function: { name: "agent", arguments: '{"prompt":"map' } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ' layout"}' } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: "call_1", function: { name: "agent", arguments: '{"prompt":"hooks"}' } }] } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 50, completion_tokens: 40 } })}`,
      "data: [DONE]"
    ]
    const mockFetch: typeof fetch = async () => createMockSseResponse(sseLines)

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(streamChatTurn(endpoint, [{ role: "user", content: "delegate" }], { fetchImpl: mockFetch }))
      )
    ) as Array<ChatTurnEvent>

    const firstDraftIdx = events.findIndex((e) => e._tag === "ToolCallDraft")
    expect(firstDraftIdx).toBeGreaterThan(0)
    // Every single prose character ("packages.") must have been emitted BEFORE the first ToolCallDraft!
    const proseBeforeDraft = events
      .slice(0, firstDraftIdx)
      .filter((e): e is Extract<ChatTurnEvent, { readonly _tag: "Delta" }> => e._tag === "Delta")
      .map((e) => e.text)
      .join("")
    expect(proseBeforeDraft).toBe("One surveying the workspace packages.")

    const drafts = events.filter(
      (e): e is Extract<ChatTurnEvent, { readonly _tag: "ToolCallDraft" }> => e._tag === "ToolCallDraft"
    )
    expect(drafts.map((d) => `${d.index}:${d.name}`)).toEqual(["0:agent", "1:agent"])
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "splits prompt cache boundaries, merges Anthropic parallel tool_results, and parses message_start + message_delta usage (#14745)",
    async () => {
    const rawSystem = `Static core rules.\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\nDynamic cwd=/tmp`
    const split = splitSystemPromptAtDynamicBoundary(rawSystem)
    expect(split.staticPart).toBe("Static core rules.")
    expect(split.dynamicPart).toBe("Dynamic cwd=/tmp")

    // OpenAI wire strips literal sentinel
    const openAiWire = serializeOpenAiMessages(
      [{ role: "system", content: rawSystem }],
      false
    ) as ReadonlyArray<{ role: string; content: string }>
    expect(openAiWire[0]?.content).not.toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(openAiWire[0]?.content).toContain("Static core rules.")
    expect(openAiWire[0]?.content).toContain("Dynamic cwd=/tmp")

    // Anthropic system blocks put cache_control strictly on static prefix
    const sysBlocks = serializeAnthropicSystemBlocks(rawSystem)
    expect(sysBlocks).toEqual([
      { type: "text", text: "Static core rules.", cache_control: { type: "ephemeral" } },
      { type: "text", text: "Dynamic cwd=/tmp" }
    ])

    // Anthropic multi-tool results coalesce into ONE user message
    const mergedAnthropic = serializeAnthropicMessages(
      [
        { role: "user", content: "Inspect two files" },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "toolu_1", name: "read", arguments: '{"filePath":"a.ts"}' },
            { id: "toolu_2", name: "read", arguments: '{"filePath":"b.ts"}' }
          ]
        },
        { role: "tool", toolCallId: "toolu_1", toolName: "read", content: "contents of a" },
        { role: "tool", toolCallId: "toolu_2", toolName: "read", content: "contents of b" }
      ],
      "claude-sonnet-4-6"
    ) as ReadonlyArray<{ role: string; content: ReadonlyArray<Record<string, unknown>> }>
    expect(mergedAnthropic).toHaveLength(3)
    expect(mergedAnthropic[2]?.role).toBe("user")
    expect(mergedAnthropic[2]?.content).toHaveLength(2)
    expect(mergedAnthropic[2]?.content[0]?.type).toBe("tool_result")
    expect(mergedAnthropic[2]?.content[0]?.tool_use_id).toBe("toolu_1")
    expect(mergedAnthropic[2]?.content[1]?.type).toBe("tool_result")
    expect(mergedAnthropic[2]?.content[1]?.tool_use_id).toBe("toolu_2")
    expect(mergedAnthropic[2]?.content[1]?.cache_control).toEqual({ type: "ephemeral" })

    // End-to-end Anthropic stream: verifies max_tokens > 4096, thinking budget, system blocks, message_start + message_delta usage merge
    const anthropicEndpoint: ChatEndpoint = {
      provider: "anthropic",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-4-6",
      apiKey: "sk-ant-test"
    }
    let capturedBody: Record<string, unknown> = {}
    const sseLines = [
      `data: ${JSON.stringify({
        type: "message_start",
        message: {
          id: "msg_1",
          model: "claude-sonnet-4-6",
          usage: { input_tokens: 120, cache_read_input_tokens: 800, cache_creation_input_tokens: 80 }
        }
      })}`,
      `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Step 1." } })}`,
      `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig_abc" } })}`,
      `data: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Done." } })}`,
      `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 42 } })}`,
      `data: ${JSON.stringify({ type: "message_stop" })}`
    ]
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      return createMockSseResponse(sseLines)
    }

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(
            anthropicEndpoint,
            [
              { role: "system", content: rawSystem },
              { role: "user", content: "hello" }
            ],
            {
              fetchImpl: mockFetch,
              reasoningEffort: "medium",
              tools: [
                {
                  name: "read",
                  description: "Read file",
                  parameters: {
                    type: "object",
                    properties: { filePath: { type: "string", description: "path" } },
                    required: ["filePath"]
                  }
                }
              ]
            }
          )
        )
      )
    ) as Array<ChatTurnEvent>

    expect(Number(capturedBody.max_tokens)).toBeGreaterThanOrEqual(16384)
    expect(capturedBody.thinking).toEqual({ type: "enabled", budget_tokens: 10000 })
    expect(capturedBody.system).toEqual(sysBlocks)
    expect(JSON.stringify(capturedBody)).not.toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    const wireTools = capturedBody.tools as ReadonlyArray<Record<string, unknown>>
    expect(wireTools[0]?.cache_control).toEqual({ type: "ephemeral" })

    const doneEvent = events.find(
      (e): e is Extract<ChatTurnEvent, { readonly _tag: "Done" }> => e._tag === "Done"
    )
    expect(doneEvent?.text).toBe("Done.")
    expect(doneEvent?.reasoning).toBe("Step 1.")
    expect(doneEvent?.thoughtSignature).toBe("sig_abc")
    expect(doneEvent?.finishReason).toBe("end_turn")
    expect(doneEvent?.usage).toEqual({
      inputTokens: 1000,
      outputTokens: 42,
      cachedInputTokens: 800
    })
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "retries transient HTTP/network errors with Retry-After, refreshes 401 tokens, fails fast on 400/413, aborts during sleep, and fails over on 529 (#14746)",
    async () => {
    expect(isRetryableHttpStatus(429)).toBe(true)
    expect(isRetryableHttpStatus(529)).toBe(true)
    expect(isRetryableHttpStatus(400)).toBe(false)
    expect(isRetryableHttpStatus(413)).toBe(false)
    expect(parseRetryAfterMs("2")).toBe(2000)
    expect(parseRetryAfterMs("0")).toBe(0)
    expect(computeRetryDelayMs(0, { baseDelayMs: 100, maxDelayMs: 1000, jitterFactor: 1 })).toBe(100)
    expect(computeRetryDelayMs(0, { baseDelayMs: 100, retryAfterMs: 500, jitterFactor: 1 })).toBe(500)
    expect(makeProviderRetrySchedule(3, 10, 100)).toBeDefined()

    const primaryEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/v1",
      model: "google/gemini-4-neon",
      apiKey: "old-token"
    }
    const fallbackEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/v1",
      model: "google/gemini-4-carbon",
      apiKey: "old-token"
    }

    // 1. 429 + network error -> succeeds on attempt 3
    let retryAttempts = 0
    const retryMock: typeof fetch = async () => {
      retryAttempts += 1
      if (retryAttempts === 1) {
        return new Response("rate limited", { status: 429, headers: { "retry-after": "0" } })
      }
      if (retryAttempts === 2) {
        throw new Error("socket hang up ECONNRESET")
      }
      return createMockSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Recovered!" }, finish_reason: "stop" }] })}`,
        "data: [DONE]"
      ])
    }
    const recoveredEvents = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(primaryEndpoint, [{ role: "user", content: "hi" }], {
            fetchImpl: retryMock,
            retry: { baseDelayMs: 1, maxDelayMs: 5 }
          })
        )
      )
    ) as Array<ChatTurnEvent>
    expect(retryAttempts).toBe(3)
    expect(recoveredEvents.some((e) => e._tag === "Done" && e.text === "Recovered!")).toBe(true)

    // 2. Non-retryable 413 fails immediately on attempt 1
    let badAttempts = 0
    const failFastResult = await Effect.runPromiseExit(
      Stream.runCollect(
        streamChatTurn(primaryEndpoint, [{ role: "user", content: "too big" }], {
          fetchImpl: async () => {
            badAttempts += 1
            return new Response("prompt too long", { status: 413 })
          },
          retry: { baseDelayMs: 1, maxDelayMs: 5 }
        })
      )
    )
    expect(badAttempts).toBe(1)
    expect(failFastResult._tag).toBe("Failure")

    // 3. 401 triggers single token refresh and succeeds with refreshed Authorization header
    const seenAuthHeaders: Array<string | null> = []
    const authRefreshMock: typeof fetch = async (_input, init) => {
      const hdrs = new Headers(init?.headers)
      seenAuthHeaders.push(hdrs.get("authorization"))
      if (hdrs.get("authorization") === "Bearer old-token") {
        return new Response("unauthorized", { status: 401 })
      }
      return createMockSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Authed!" }, finish_reason: "stop" }] })}`,
        "data: [DONE]"
      ])
    }
    const authedEvents = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(primaryEndpoint, [{ role: "user", content: "hi" }], {
            fetchImpl: authRefreshMock,
            retry: {
              baseDelayMs: 1,
              refreshAuth: async () => "fresh-token"
            }
          })
        )
      )
    ) as Array<ChatTurnEvent>
    expect(seenAuthHeaders).toEqual(["Bearer old-token", "Bearer fresh-token"])
    expect(authedEvents.some((e) => e._tag === "Done" && e.text === "Authed!")).toBe(true)

    // 4. Consecutive 529 overloads fail over to fallbackEndpoint
    const seenModels: Array<string> = []
    const failoverMock: typeof fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { model?: string }
      seenModels.push(parsed.model ?? "")
      if (parsed.model === primaryEndpoint.model) {
        return new Response("overloaded", { status: 529 })
      }
      return createMockSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Fallback OK" }, finish_reason: "stop" }] })}`,
        "data: [DONE]"
      ])
    }
    const failoverEvents = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(primaryEndpoint, [{ role: "user", content: "hi" }], {
            fetchImpl: failoverMock,
            retry: {
              baseDelayMs: 1,
              maxDelayMs: 5,
              fallbackEndpoints: [fallbackEndpoint]
            }
          })
        )
      )
    ) as Array<ChatTurnEvent>
    expect(seenModels).toEqual([
      "google/gemini-4-neon",
      "google/gemini-4-neon",
      "google/gemini-4-carbon"
    ])
    expect(failoverEvents.some((e) => e._tag === "Done" && e.text === "Fallback OK")).toBe(true)

    // 5. Abort during retry sleep cancels immediately
    const abortCtrl = new AbortController()
    const started = Date.now()
    setTimeout(() => abortCtrl.abort(), 30)
    const aborted = await Effect.runPromiseExit(
      Stream.runCollect(
        streamChatTurn(primaryEndpoint, [{ role: "user", content: "hi" }], {
          signal: abortCtrl.signal,
          fetchImpl: async () => new Response("rate limited", { status: 429, headers: { "retry-after": "30" } }),
          retry: { baseDelayMs: 5000, maxDelayMs: 30000 }
        })
      )
    )
    expect(aborted._tag).toBe("Failure")
    expect(Date.now() - started).toBeLessThan(1500)
  })
})

describe("Issue #14739 — Episodic Mid-Turn Auto-Compaction & Context Budget Tracking", () => {
  it("resolves local /props context windows and cloud soft budgets cleanly", async () => {
    const withCtx: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          model_id: "qwen4-35b-a3b",
          active_lora_id: "pq4a-v24",
          n_ctx: 98_304
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    const props = await probePsionicServerProps(8093, withCtx)
    expect(props?.contextWindowTokens).toBe(98_304)

    expect(
      resolveMidTurnContextBudgetTokens({
        provider: "psionic-pq4a",
        model: "local/pq4a",
        contextLimit: props?.contextWindowTokens
      })
    ).toBe(98_304)
    expect(
      resolveMidTurnContextBudgetTokens({
        provider: "psionic-pq4a",
        model: "local/pq4a"
      })
    ).toBe(65_536)
    expect(
      resolveMidTurnContextBudgetTokens({
        provider: "openagents",
        model: "google/gemini-4-neon"
      })
    ).toBe(200_000)
    expect(
      resolveMidTurnContextBudgetTokens({
        provider: "openagents",
        model: "google/gemini-4-neon",
        contextLimit: 1_000_000
      })
    ).toBe(1_000_000)
    expect(
      resolveMidTurnContextBudgetTokens(
        {
          provider: "openagents",
          model: "google/gemini-4-neon"
        },
        { softBudgetOverride: 128_000 }
      )
    ).toBe(128_000)
    expect(
      resolveMidTurnContextBudgetTokens(
        {
          provider: "openagents",
          model: "google/gemini-4-neon"
        },
        { contextWindowOverride: 16_000 }
      )
    ).toBe(16_000)
  })

  it("compactMidTurnMessages pins system + Turn-1 + last 6 rounds verbatim, preserves edited-file & spill-log ledgers, and cuts tokens >= 50%", () => {
    const systemMsg = {
      role: "system" as const,
      content: "STATIC_KV_SYSTEM_PREFIX: You are Psionic Code solving a large-repo task."
    }
    const turnOneUser = {
      role: "user" as const,
      content: "TURN_ONE_TASK_INSTRUCTION: Optimize /app/src/vf2.rs and fix all DiGraph tests."
    }

    const turnMessages: Array<import("../src/chat/provider.ts").ChatMessage> = [
      systemMsg,
      turnOneUser
    ]

    // Add 14 earlier rounds (rounds 1..14) with bulky read/bash outputs + real edits + spill log ref
    for (let r = 1; r <= 14; r += 1) {
      if (r === 3 || r === 6) {
        turnMessages.push(
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: `call_edit_${r}`,
                name: "edit",
                arguments: JSON.stringify({
                  path: "/app/src/vf2.rs",
                  oldString: `old_${r}`,
                  newString: `new_${r}`
                })
              }
            ]
          },
          {
            role: "tool",
            toolCallId: `call_edit_${r}`,
            toolName: "edit",
            content: `Updated /app/src/vf2.rs in container (1 replacement). ${"diff_context ".repeat(140)}`
          }
        )
      } else if (r === 5) {
        turnMessages.push(
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "call_bash_5",
                name: "bash",
                arguments: JSON.stringify({ command: "pytest tests/test_vf2.py -q" })
              }
            ]
          },
          {
            role: "tool",
            toolCallId: "call_bash_5",
            toolName: "bash",
            content: [
              "[container oa-tbench @ /app] exit 1",
              "FAILED tests/test_vf2.py::test_digraph_iso",
              "verbose trace ".repeat(220),
              "[output truncated: 94.2 KB / 1,840 lines saved to /tmp/oa-out-3.log — inspect with read or grep]"
            ].join("\n")
          }
        )
      } else {
        turnMessages.push(
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: `call_read_${r}`,
                name: "read",
                arguments: JSON.stringify({
                  path: `/app/src/mod_${r}.py`,
                  offset: 1,
                  limit: 250
                })
              }
            ]
          },
          {
            role: "tool",
            toolCallId: `call_read_${r}`,
            toolName: "read",
            content: `/app/src/mod_${r}.py (lines 1-250 of 1420)\n${`    def step_${r}_body(): return ${r}\n`.repeat(90)}`
          }
        )
      }
    }

    // Add last 6 recent rounds (rounds 15..20) that MUST stay 100% verbatim
    const expectedRecentToolIds: Array<string> = []
    for (let r = 15; r <= 20; r += 1) {
      const id = `call_recent_${r}`
      expectedRecentToolIds.push(id)
      turnMessages.push(
        {
          role: "assistant",
          content: `Recent reasoning round ${r}`,
          toolCalls: [
            {
              id,
              name: "bash",
              arguments: JSON.stringify({ command: `pytest -k test_case_${r}` })
            }
          ]
        },
        {
          role: "tool",
          toolCallId: id,
          toolName: "bash",
          content: `[container oa-tbench @ /app] exit 0\nRECENT_VERBATIM_ROUND_${r}_PASS`
        }
      )
    }

    // Compaction with <= 6 rounds is a clean no-op
    const shortTurn = [systemMsg, turnOneUser, ...turnMessages.slice(-12)]
    const shortRes = compactMidTurnMessages(shortTurn)
    expect(shortRes.compacted).toBe(false)
    expect(shortRes.reason).toBe("insufficient_rounds")

    // Full 20-round turn compacts cleanly
    const res = compactMidTurnMessages(turnMessages, {
      keepRecentRounds: MID_TURN_COMPACT_KEEP_RECENT_ROUNDS,
      editCountsByFile: { "/app/src/vf2.rs": 2 }
    })
    expect(res.compacted).toBe(true)
    expect(res.archivedRounds).toBe(14)
    expect(res.archivedToolOutputs).toBe(14)
    expect(res.keptRecentRounds).toBe(6)
    expect(res.afterTokens).toBeLessThanOrEqual(Math.floor(res.beforeTokens * 0.5))

    // Turn-1 prompt pinned verbatim at index 0 of compactedMessages
    expect(res.compactedMessages[0]).toEqual(turnOneUser)

    // Compact ledger preserves edited-file counts (without double-counting), read files, commands, and /tmp/oa-out-3.log
    expect(res.ledger).toContain("<mid_turn_compacted_ledger>")
    expect(res.ledger).toContain("/app/src/vf2.rs (2 edits)")
    expect(res.ledger).toContain("/app/src/mod_1.py (lines 1-250/1420)")
    expect(res.ledger).toContain("pytest tests/test_vf2.py -q")
    expect(res.ledger).toContain("exit 1")
    expect(res.ledger).toContain("/tmp/oa-out-3.log")

    // Last 6 rounds preserved 100% verbatim in order
    const retainedToolMsgs = res.compactedMessages.filter((m) => m.role === "tool")
    expect(retainedToolMsgs.map((m) => m.toolCallId)).toEqual(expectedRecentToolIds)
    for (let r = 15; r <= 20; r += 1) {
      expect(
        retainedToolMsgs.some((m) => m.content.includes(`RECENT_VERBATIM_ROUND_${r}_PASS`))
      ).toBe(true)
    }

    // Notice formatting matches exact spec format
    expect(
      formatMidTurnCompactionNoticeSummary({
        beforeTokens: 54_200,
        afterTokens: 18_600,
        archivedToolOutputs: 14
      })
    ).toBe("Compacted mid-turn context: 54.2K → 18.6K tok (14 stale tool outputs archived)")

    // Subsequent compaction carries forward prior edited-file ledger & /tmp/oa-out-3.log refs
    const secondTurnMsgs: Array<import("../src/chat/provider.ts").ChatMessage> = [
      systemMsg,
      ...res.compactedMessages
    ]
    for (let r = 21; r <= 24; r += 1) {
      secondTurnMsgs.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: `call_more_${r}`, name: "read", arguments: `{"path":"/app/more_${r}.py"}` }]
        },
        {
          role: "tool",
          toolCallId: `call_more_${r}`,
          toolName: "read",
          content: `/app/more_${r}.py (lines 1-250 of 500)\n${"more_payload_line\n".repeat(120)}`
        }
      )
    }
    const res2 = compactMidTurnMessages(secondTurnMsgs)
    expect(res2.compacted).toBe(true)
    expect(res2.ledger).toContain("/app/src/vf2.rs (2 edits)")
    expect(res2.ledger).toContain("/tmp/oa-out-3.log")
  })

  it("triggers mid-turn auto-compaction in ChatSession at >= 65% budget, preserves prefix + Turn-1 + last 6 rounds, cuts tokens >= 50%, and enforces 6-round cooldown", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }

    const fakeReadTool = {
      name: "read",
      description: "Read file",
      origin: "builtin" as const,
      parameters: {
        type: "object" as const,
        properties: { path: { type: "string" as const, description: "path" } },
        required: ["path"]
      },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: (raw: string) => raw.slice(0, 48),
      executeRaw: (raw: string) => {
        const parsed = JSON.parse(raw) as { path: string }
        const isRecent = parsed.path.includes("recent_")
        return Effect.succeed({
          ok: true,
          preview: "250 lines",
          content: isRecent
            ? `${parsed.path} (lines 1-5 of 5)\nRECENT_PAYLOAD_${parsed.path}`
            : `${parsed.path} (lines 1-250 of 1420)\n${`payload_for_${parsed.path}_`.repeat(160)}`
        })
      }
    }

    const fakeEditTool = {
      name: "edit",
      description: "Edit file",
      origin: "builtin" as const,
      parameters: {
        type: "object" as const,
        properties: {
          path: { type: "string" as const, description: "path" },
          oldString: { type: "string" as const, description: "old" },
          newString: { type: "string" as const, description: "new" }
        },
        required: ["path", "oldString", "newString"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => false,
      summarizeArgs: (raw: string) => {
        const parsed = JSON.parse(raw) as { path?: string }
        return parsed.path ?? raw.slice(0, 48)
      },
      executeRaw: (raw: string) => {
        const parsed = JSON.parse(raw) as { path: string }
        return Effect.succeed({
          ok: true,
          mutated: true,
          preview: "replaced 1",
          content: `Updated ${parsed.path} (1 replacement). Saved full log to /tmp/oa-out-1.log`
        })
      }
    }

    const STATIC_SYSTEM = "IMMUTABLE_SYSTEM_PREFIX_LAW_TB_002"
    const TURN_ONE_PROMPT = "TURN_1_SOLVE_LARGE_REPO_TASK"
    const CONTEXT_BUDGET = 12_000
    const HIGH_WATER_TOKENS = Math.floor(CONTEXT_BUDGET * MID_TURN_COMPACT_HIGH_WATER_RATIO)

    const session = new ChatSession(
      endpoint,
      STATIC_SYSTEM,
      [],
      "local",
      undefined,
      [fakeReadTool, fakeEditTool],
      "/tmp",
      undefined,
      {
        homeDir: fs.mkdtempSync(path.join(os.tmpdir(), "oa-chat-midturn-home-")),
        enableSubagents: false,
        enableMemory: false,
        contextWindowTokens: CONTEXT_BUDGET,
        decisionSettings: { enabled: false },
        speculativeCompaction: { enabled: false },
        midTurnCompaction: {
          enabled: true,
          highWaterRatio: MID_TURN_COMPACT_HIGH_WATER_RATIO,
          keepRecentRounds: MID_TURN_COMPACT_KEEP_RECENT_ROUNDS,
          cooldownRounds: MID_TURN_COMPACT_COOLDOWN_ROUNDS
        }
      }
    )

    interface CapturedReq {
      readonly reqNum: number
      readonly messages: ReadonlyArray<{
        readonly role: string
        readonly content?: string | null
        readonly tool_call_id?: string
      }>
      readonly approxTokens: number
    }
    const captured: Array<CapturedReq> = []
    let step = 0
    // Plan:
    // Steps 1..9: 1 edit (/app/target.py) + 8 bulky reads -> crosses 65% budget by round 10!
    // Steps 10..15: 6 light recent reads (recent_1..recent_6) -> during cooldown after 1st compaction!
    //   Simulate server reporting prompt_tokens >= 65% on steps 11..16 to verify cooldown strictly blocks
    //   re-compaction until round (firstCompactRound + 6)!
    // Steps 16..18: bulky reads after cooldown expires -> triggers 2nd compaction cleanly!
    const totalToolSteps = 18

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn(TURN_ONE_PROMPT, {
            fetchImpl: async (_input, init) => {
              const body = JSON.parse(String(init?.body ?? "{}")) as {
                readonly messages: ReadonlyArray<{
                  readonly role: string
                  readonly content?: string | null
                  readonly tool_call_id?: string
                }>
              }
              const reqNum = captured.length + 1
              const approxTokens = estimateTurnPromptTokensConservative(
                body.messages.map((m) => ({
                  role: m.role as "system" | "user" | "assistant" | "tool",
                  content: typeof m.content === "string" ? m.content : ""
                }))
              )
              captured.push({ reqNum, messages: body.messages, approxTokens })

              // LAW-TB-002 invariant: messages[0] MUST remain byte-identical on every single round
              expect(body.messages[0]?.role).toBe("system")
              expect(body.messages[0]?.content).toBe(STATIC_SYSTEM)
              // Turn-1 prompt MUST remain pinned verbatim at messages[1]
              expect(body.messages[1]?.role).toBe("user")
              expect(body.messages[1]?.content).toBe(TURN_ONE_PROMPT)

              if (step < totalToolSteps) {
                step += 1
                const call =
                  step === 2
                    ? {
                        id: `call_s_${step}`,
                        name: "edit",
                        arguments: JSON.stringify({
                          path: "/app/target.py",
                          oldString: "a",
                          newString: "b"
                        })
                      }
                    : {
                        id: `call_s_${step}`,
                        name: "read",
                        arguments: JSON.stringify({
                          path:
                            step >= 5 && step <= 10
                              ? `/app/recent_${step}.py`
                              : `/app/bulky_${step}.py`
                        })
                      }
                // After the first compaction, explicitly report prompt_tokens above 65% to prove
                // the 6-round cooldown blocks premature re-compaction even when usage is high.
                const reportedPromptTokens = step >= 11 ? HIGH_WATER_TOKENS + 400 : undefined
                const sseLines = [
                  `data: ${JSON.stringify({
                    choices: [
                      {
                        delta: {
                          tool_calls: [
                            {
                              index: 0,
                              id: call.id,
                              type: "function",
                              function: { name: call.name, arguments: call.arguments }
                            }
                          ]
                        }
                      }
                    ]
                  })}`,
                  `data: ${JSON.stringify({
                    choices: [{ delta: {}, finish_reason: "tool_calls" }],
                    ...(reportedPromptTokens !== undefined
                      ? { usage: { prompt_tokens: reportedPromptTokens, completion_tokens: 40 } }
                      : {})
                  })}`,
                  "data: [DONE]"
                ]
                return createMockSseResponse(sseLines)
              }

              return createMockSseResponse([
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: "All 18 rounds completed cleanly." }, finish_reason: "stop" }]
                })}`,
                "data: [DONE]"
              ])
            }
          })
        )
      )
    )

    const midTurnNotices = events.filter(
      (e): e is Extract<ChatTurnEvent, { readonly _tag: "SystemOneNotice" }> =>
        e._tag === "SystemOneNotice" && e.component === "mid_turn_compact"
    )
    expect(midTurnNotices.length).toBeGreaterThanOrEqual(2)
    expect(midTurnNotices[0]!.summary).toMatch(/^Compacted mid-turn context: .+ → .+ tok \(\d+ stale tool outputs? archived\)$/)

    // Find the exact request indices where compaction happened (message count drops sharply)
    const compactReqNums: Array<number> = []
    for (let i = 1; i < captured.length; i += 1) {
      if (captured[i]!.messages.length < captured[i - 1]!.messages.length) {
        compactReqNums.push(captured[i]!.reqNum)
        // Token reduction >= 50% on first compaction
        if (compactReqNums.length === 1) {
          expect(captured[i]!.approxTokens).toBeLessThanOrEqual(
            Math.floor(captured[i - 1]!.approxTokens * 0.5)
          )
          // Verify ledger carries edited file & spill log ref, AND last 6 tool rounds are kept verbatim
          const ledgerMsg = captured[i]!.messages[2]
          expect(ledgerMsg?.role).toBe("assistant")
          expect(ledgerMsg?.content).toContain("<mid_turn_compacted_ledger>")
          expect(ledgerMsg?.content).toContain("/app/target.py (1 edit)")
          expect(ledgerMsg?.content).toContain("/tmp/oa-out-1.log")
          const toolMsgsAfter = captured[i]!.messages.filter((m) => m.role === "tool")
          expect(toolMsgsAfter).toHaveLength(6)
        }
      }
    }

    // Cooldown invariant: at least 6 rounds elapsed between compaction #1 and compaction #2!
    expect(compactReqNums.length).toBeGreaterThanOrEqual(2)
    expect(compactReqNums[1]! - compactReqNums[0]!).toBeGreaterThanOrEqual(
      MID_TURN_COMPACT_COOLDOWN_ROUNDS
    )

    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag === "Done" && done.text).toBe("All 18 rounds completed cleanly.")
  })

  it("Issue #14866: compactMidTurnMessages pins the active turn's real user prompt (never obsolete Turn-1 or synthetic user notices) and archives prior turns in the ledger", () => {
    const systemMsg: import("../src/chat/provider.ts").ChatMessage = {
      role: "system",
      content: "STATIC_SYSTEM_PREFIX"
    }
    const turnOnePrompt = "tell me if Psionic Code has any support for plan components"
    const turnTwoPrompt = "implement #14856: add plan viewer modal and tests"

    const multiTurnMessages: Array<import("../src/chat/provider.ts").ChatMessage> = [
      systemMsg,
      { role: "user", content: turnOnePrompt },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "t1_c1", name: "read", arguments: '{"path":"src/tui/plan.ts"}' }]
      },
      {
        role: "tool",
        toolCallId: "t1_c1",
        toolName: "read",
        content: `src/tui/plan.ts (lines 1-80 of 80)\n${"turn1_payload\n".repeat(80)}`
      },
      { role: "assistant", content: "Yes, Psionic Code renders plans via PlanModal." },
      // Active Turn 2 user prompt wrapped with pre-turn system-reminder
      {
        role: "user",
        content: `<system-reminder>\nActive branch: main\n</system-reminder>\n\n${turnTwoPrompt}`
      }
    ]

    for (let r = 1; r <= 12; r += 1) {
      multiTurnMessages.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: `t2_c${r}`, name: "read", arguments: `{"path":"src/file_${r}.ts"}` }]
        },
        {
          role: "tool",
          toolCallId: `t2_c${r}`,
          toolName: "read",
          content: `src/file_${r}.ts (lines 1-200 of 400)\n${`turn2_round_${r}_data\n`.repeat(100)}`
        }
      )
      if (r === 3) {
        // Inject synthetic user messages mid-turn to ensure they are NEVER pinned as active prompt
        multiTurnMessages.push(
          {
            role: "user",
            content: "<post_compaction_restoration mode=\"auto\">Restored workspace files</post_compaction_restoration>"
          },
          {
            role: "user",
            content: "<task_notifications>\n<task id=\"bg1\">done</task>\n</task_notifications>"
          }
        )
      }
    }

    // 1. Both with explicit activeUserPrompt and without it, Turn 2's prompt is pinned at index 0
    for (const activeUserPrompt of [turnTwoPrompt, undefined]) {
      const res = compactMidTurnMessages(multiTurnMessages, {
        keepRecentRounds: 4,
        ...(activeUserPrompt !== undefined ? { activeUserPrompt } : {})
      })
      expect(res.compacted).toBe(true)
      expect(res.compactedMessages[0]?.role).toBe("user")
      expect(res.compactedMessages[0]?.content).toContain(turnTwoPrompt)
      expect(res.compactedMessages[0]?.content).not.toContain(turnOnePrompt)
      expect(res.ledger).toContain("Prior user turns:")
      expect(res.ledger).toContain(turnOnePrompt)
      expect(res.ledger).not.toContain("post_compaction_restoration")
      expect(res.ledger).not.toContain("task_notifications")
      expect(res.keptRecentRounds).toBe(4)

      // Subsequent mid-turn compaction preserves both the pinned Turn 2 prompt and Prior user turns
      const nextRoundMsgs: Array<import("../src/chat/provider.ts").ChatMessage> = [
        systemMsg,
        ...res.compactedMessages
      ]
      for (let r = 13; r <= 18; r += 1) {
        nextRoundMsgs.push(
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: `t2_c${r}`, name: "read", arguments: `{"path":"src/file_${r}.ts"}` }]
          },
          {
            role: "tool",
            toolCallId: `t2_c${r}`,
            toolName: "read",
            content: `src/file_${r}.ts (lines 1-200 of 400)\n${`turn2_round_${r}_data\n`.repeat(100)}`
          }
        )
      }
      const res2 = compactMidTurnMessages(nextRoundMsgs, {
        keepRecentRounds: 4,
        ...(activeUserPrompt !== undefined ? { activeUserPrompt } : {})
      })
      expect(res2.compacted).toBe(true)
      expect(res2.compactedMessages[0]?.role).toBe("user")
      expect(res2.compactedMessages[0]?.content).toContain(turnTwoPrompt)
      expect(res2.compactedMessages[0]?.content).not.toContain("Earlier rounds compacted")
      expect(res2.ledger).toContain("Prior user turns:")
      expect(res2.ledger).toContain(turnOnePrompt)
    }

    // 2. Active user prompt already inside the kept tail window: do not duplicate it, keep chronological order
    const tailActiveMessages: Array<import("../src/chat/provider.ts").ChatMessage> = [
      systemMsg,
      { role: "user", content: turnOnePrompt }
    ]
    for (let r = 1; r <= 10; r += 1) {
      tailActiveMessages.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: `t1_r${r}`, name: "read", arguments: `{"path":"src/old_${r}.ts"}` }]
        },
        {
          role: "tool",
          toolCallId: `t1_r${r}`,
          toolName: "read",
          content: `src/old_${r}.ts\n${`old_data_${r}\n`.repeat(100)}`
        }
      )
    }
    tailActiveMessages.push(
      { role: "assistant", content: "Done with turn 1." },
      { role: "user", content: turnTwoPrompt },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "t2_r1", name: "read", arguments: '{"path":"src/new_1.ts"}' }]
      },
      {
        role: "tool",
        toolCallId: "t2_r1",
        toolName: "read",
        content: "src/new_1.ts\nNEW_TAIL_CONTENT"
      }
    )
    const tailRes = compactMidTurnMessages(tailActiveMessages, {
      keepRecentRounds: 4,
      activeUserPrompt: turnTwoPrompt
    })
    expect(tailRes.compacted).toBe(true)
    const matchingActiveUsers = tailRes.compactedMessages.filter(
      (m) => m.role === "user" && m.content.includes(turnTwoPrompt)
    )
    expect(matchingActiveUsers).toHaveLength(1)
    expect(tailRes.compactedMessages[0]?.content).toBe(turnOnePrompt)
    expect(tailRes.compactedMessages.some((m) => m.content.includes("NEW_TAIL_CONTENT"))).toBe(true)

    // 3. Explicit activeUserPrompt fallback when prior compaction replaced history with <compacted_context>
    const postOverflowMessages: Array<import("../src/chat/provider.ts").ChatMessage> = [
      systemMsg,
      { role: "user", content: "<compacted_context>Earlier session summary</compacted_context>" }
    ]
    for (let r = 1; r <= 8; r += 1) {
      postOverflowMessages.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: `ov_r${r}`, name: "read", arguments: `{"path":"src/ov_${r}.ts"}` }]
        },
        {
          role: "tool",
          toolCallId: `ov_r${r}`,
          toolName: "read",
          content: `src/ov_${r}.ts\n${`ov_data_${r}\n`.repeat(100)}`
        }
      )
    }
    const ovRes = compactMidTurnMessages(postOverflowMessages, {
      keepRecentRounds: 3,
      activeUserPrompt: turnTwoPrompt
    })
    expect(ovRes.compacted).toBe(true)
    expect(ovRes.compactedMessages[0]?.role).toBe("user")
    expect(ovRes.compactedMessages[0]?.content).toBe(turnTwoPrompt)
  })

  it("Issue #14866: ChatSession multi-turn mid-turn compaction keeps Turn 2 prompt pinned instead of reviving Turn 1", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }

    const fakeReadTool = {
      name: "read",
      description: "Read file",
      origin: "builtin" as const,
      parameters: {
        type: "object" as const,
        properties: { path: { type: "string" as const, description: "path" } },
        required: ["path"]
      },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: (raw: string) => raw.slice(0, 48),
      executeRaw: (raw: string) => {
        const parsed = JSON.parse(raw) as { path: string }
        return Effect.succeed({
          ok: true,
          preview: "250 lines",
          content: `${parsed.path} (lines 1-250 of 1000)\n${`bulky_payload_${parsed.path}_`.repeat(170)}`
        })
      }
    }

    const TURN_1_PROMPT = "TURN_1_QUESTION_ABOUT_PLAN_COMPONENTS"
    const TURN_2_PROMPT = "TURN_2_IMPLEMENT_ISSUE_14866_FIX"
    const CONTEXT_BUDGET = 12_000
    const HIGH_WATER_TOKENS = Math.floor(CONTEXT_BUDGET * MID_TURN_COMPACT_HIGH_WATER_RATIO)

    const session = new ChatSession(
      endpoint,
      "IMMUTABLE_SYSTEM_PREFIX_14866",
      [],
      "local",
      undefined,
      [fakeReadTool],
      "/tmp",
      undefined,
      {
        homeDir: fs.mkdtempSync(path.join(os.tmpdir(), "oa-chat-midturn-home-")),
        enableSubagents: false,
        enableMemory: false,
        contextWindowTokens: CONTEXT_BUDGET,
        decisionSettings: { enabled: false },
        speculativeCompaction: { enabled: false },
        midTurnCompaction: {
          enabled: true,
          highWaterRatio: MID_TURN_COMPACT_HIGH_WATER_RATIO,
          keepRecentRounds: 3,
          cooldownRounds: 6
        }
      }
    )

    // Turn 1: one tool call + final answer
    let t1Step = 0
    await Effect.runPromise(
      Stream.runCollect(
        session.streamTurn(TURN_1_PROMPT, {
          fetchImpl: async () => {
            t1Step += 1
            if (t1Step === 1) {
              return createMockSseResponse([
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: "turn1_call_1",
                            type: "function",
                            function: { name: "read", arguments: '{"path":"/app/turn1_plan.ts"}' }
                          }
                        ]
                      },
                      finish_reason: "tool_calls"
                    }
                  ],
                  usage: { prompt_tokens: 900, completion_tokens: 30 }
                })}`,
                "data: [DONE]"
              ])
            }
            return createMockSseResponse([
              `data: ${JSON.stringify({
                choices: [{ delta: { content: "Turn 1 answer: plan components are in PlanModal." }, finish_reason: "stop" }],
                usage: { prompt_tokens: 1500, completion_tokens: 30 }
              })}`,
              "data: [DONE]"
            ])
          }
        })
      )
    )

    // Turn 2: multi-round work that crosses high-water mark and triggers mid-turn compaction
    const capturedTurn2Reqs: Array<
      ReadonlyArray<{ readonly role: string; readonly content?: string | null }>
    > = []
    let t2Step = 0
    const turn2Events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn(TURN_2_PROMPT, {
            fetchImpl: async (_input, init) => {
              const body = JSON.parse(String(init?.body ?? "{}")) as {
                readonly messages?: ReadonlyArray<{
                  readonly role: string
                  readonly content?: string | null
                }>
              }
              if (Array.isArray(body.messages)) {
                capturedTurn2Reqs.push(body.messages)
              }
              t2Step += 1
              if (t2Step <= 9) {
                return createMockSseResponse([
                  `data: ${JSON.stringify({
                    choices: [
                      {
                        delta: {
                          tool_calls: [
                            {
                              index: 0,
                              id: `turn2_call_${t2Step}`,
                              type: "function",
                              function: {
                                name: "read",
                                arguments: JSON.stringify({ path: `/app/turn2_file_${t2Step}.ts` })
                              }
                            }
                          ]
                        },
                        finish_reason: "tool_calls"
                      }
                    ],
                    usage: {
                      prompt_tokens: t2Step >= 7 ? HIGH_WATER_TOKENS + 500 : 2000 + t2Step * 600,
                      completion_tokens: 30
                    }
                  })}`,
                  "data: [DONE]"
                ])
              }
              return createMockSseResponse([
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: "Turn 2 complete." }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 3500, completion_tokens: 20 }
                })}`,
                "data: [DONE]"
              ])
            }
          })
        )
      )
    )

    const midTurnNotice = turn2Events.find(
      (e) => e._tag === "SystemOneNotice" && e.component === "mid_turn_compact"
    )
    expect(midTurnNotice).toBeDefined()

    // Find the first request right after mid-turn compaction (has <mid_turn_compacted_ledger>)
    const postCompactReq = capturedTurn2Reqs.find((msgs) =>
      msgs.some((m) => typeof m.content === "string" && m.content.includes("<mid_turn_compacted_ledger>"))
    )
    expect(postCompactReq).toBeDefined()
    expect(postCompactReq![0]?.role).toBe("system")
    // Critical #14866 invariant: pinned user prompt at index 1 MUST be Turn 2, NOT Turn 1!
    expect(postCompactReq![1]?.role).toBe("user")
    expect(postCompactReq![1]?.content).toContain(TURN_2_PROMPT)
    expect(postCompactReq![1]?.content).not.toContain(TURN_1_PROMPT)
    // And Turn 1 is preserved in the ledger's Prior user turns section
    expect(postCompactReq![2]?.role).toBe("assistant")
    expect(postCompactReq![2]?.content).toContain("<mid_turn_compacted_ledger>")
    expect(postCompactReq![2]?.content).toContain(TURN_1_PROMPT)
  })
})

describe("Issue #14741 — Multimodal Image Serialization & Compaction", () => {
  const sampleImage = (label: string, sizeBytes = 2048): ChatImageAttachment => ({
    mediaType: "image/png",
    dataBase64: "A".repeat(Math.ceil((sizeBytes * 4) / 3)),
    label
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "classifies vision-capable vs text-only endpoints accurately",
    () => {
    expect(
      isVisionCapableEndpoint({
        model: "google/gemini-4-neon",
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1"
      })
    ).toBe(true)
    expect(
      isVisionCapableEndpoint({
        model: "google/gemini-4-carbon",
        provider: "openagents",
        protocol: "openai"
      })
    ).toBe(true)
    expect(
      isVisionCapableEndpoint({
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        protocol: "anthropic"
      })
    ).toBe(true)
    expect(
      isVisionCapableEndpoint({
        model: "openai/gpt-4o",
        provider: "openai",
        protocol: "openai"
      })
    ).toBe(true)
    expect(
      isVisionCapableEndpoint({
        model: "gpt-5",
        provider: "openai",
        protocol: "openai"
      })
    ).toBe(true)
    expect(
      isVisionCapableEndpoint({
        model: "qwen2.5-vl-7b",
        provider: "local",
        protocol: "openai"
      })
    ).toBe(true)

    expect(
      isVisionCapableEndpoint({
        model: "openagents/pq4a",
        provider: "openagents",
        protocol: "openai"
      })
    ).toBe(false)
    expect(
      isVisionCapableEndpoint({
        model: "local/psionic-qwen4-35b-a3b",
        provider: "psionic-pq4a",
        protocol: "openai"
      })
    ).toBe(false)
    expect(
      isVisionCapableEndpoint({
        model: "local/psionic-inkling-2-mini",
        provider: "local",
        protocol: "openai"
      })
    ).toBe(false)
    expect(
      isVisionCapableEndpoint({
        model: "nvidia/nemotron-3-5-decision-8b",
        provider: "local",
        protocol: "openai"
      })
    ).toBe(false)
    expect(
      isVisionCapableEndpoint({
        model: "deepseek/deepseek-r1",
        provider: "openrouter",
        protocol: "openai"
      })
    ).toBe(false)
    expect(
      isVisionCapableEndpoint({
        model: "   ",
        provider: "openai",
        protocol: "openai"
      })
    ).toBe(false)
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "serializes OpenAI tool-result images as image_url parts while preserving thought_signature and contiguous tool results",
    () => {
    const drawing = sampleImage("/app/drawing.png", 3072)
    const diffImg = sampleImage("/app/diff.png", 2048)
    const geminiEndpoint = {
      model: "google/gemini-4-neon",
      baseUrl: "https://openagents.com/api/v1",
      provider: "openagents",
      protocol: "openai" as const
    }

    const messages: ReadonlyArray<ChatMessage> = [
      { role: "system", content: "You are a vision-enabled coding assistant." },
      { role: "user", content: "Inspect the engineering drawing and layout diff." },
      {
        role: "assistant",
        content: "",
        thoughtSignature: "sig_msg_1",
        thoughtSignatureModelId: "google/gemini-4-neon",
        toolCalls: [
          {
            id: "call_img_1",
            name: "read_image",
            arguments: '{"path":"/app/drawing.png"}',
            thoughtSignature: "sig_tc_1",
            thoughtSignatureModelId: "google/gemini-4-neon"
          },
          {
            id: "call_img_2",
            name: "read_image",
            arguments: '{"path":"/app/diff.png"}',
            thoughtSignature: "sig_tc_2",
            thoughtSignatureModelId: "google/gemini-4-neon"
          }
        ]
      },
      {
        role: "tool",
        toolCallId: "call_img_1",
        toolName: "read_image",
        content: "Loaded /app/drawing.png (800x600)",
        images: [drawing]
      },
      {
        role: "tool",
        toolCallId: "call_img_2",
        toolName: "read_image",
        content: "Loaded /app/diff.png (640x480)",
        images: [diffImg]
      }
    ]

    const wire = serializeOpenAiMessages(messages, false, geminiEndpoint) as ReadonlyArray<
      Record<string, unknown>
    >
    // system, user, assistant(tool_calls), tool#1, tool#2, trailing user(image_url parts)
    expect(wire).toHaveLength(6)
    expect(wire[2]?.role).toBe("assistant")
    expect(wire[2]?.extra_content).toEqual({ google: { thought_signature: "sig_msg_1" } })
    const wireToolCalls = wire[2]?.tool_calls as ReadonlyArray<Record<string, unknown>>
    expect(wireToolCalls[0]?.extra_content).toEqual({ google: { thought_signature: "sig_tc_1" } })
    expect(wireToolCalls[1]?.extra_content).toEqual({ google: { thought_signature: "sig_tc_2" } })

    // Parallel tool results stay contiguous right after assistant tool_calls
    expect(wire[3]).toEqual({
      role: "tool",
      tool_call_id: "call_img_1",
      content: "Loaded /app/drawing.png (800x600)"
    })
    expect(wire[4]).toEqual({
      role: "tool",
      tool_call_id: "call_img_2",
      content: "Loaded /app/diff.png (640x480)"
    })

    // Flushed trailing user message holds both attached images as image_url parts
    expect(wire[5]?.role).toBe("user")
    const parts = wire[5]?.content as ReadonlyArray<Record<string, unknown>>
    expect(parts).toHaveLength(4)
    expect(parts[0]).toEqual({
      type: "text",
      text: "[Attached image from read_image: /app/drawing.png]"
    })
    expect(parts[1]).toEqual({
      type: "image_url",
      image_url: { url: `data:image/png;base64,${drawing.dataBase64}` }
    })
    expect(parts[2]).toEqual({
      type: "text",
      text: "[Attached image from read_image: /app/diff.png]"
    })
    expect(parts[3]).toEqual({
      type: "image_url",
      image_url: { url: `data:image/png;base64,${diffImg.dataBase64}` }
    })

    // When a follow-up user turn immediately follows tool images, merge into one user message
    const withFollowUp = serializeOpenAiMessages(
      [...messages, { role: "user", content: "Measure the inner diameter." }],
      false,
      geminiEndpoint
    ) as ReadonlyArray<Record<string, unknown>>
    expect(withFollowUp).toHaveLength(6)
    expect(withFollowUp[5]?.role).toBe("user")
    const mergedParts = withFollowUp[5]?.content as ReadonlyArray<Record<string, unknown>>
    expect(mergedParts).toHaveLength(5)
    expect(mergedParts[4]).toEqual({ type: "text", text: "Measure the inner diameter." })

    // Text-only endpoint strips all image_url blobs and summarizes them in-place
    const textOnlyWire = serializeOpenAiMessages(messages, true, {
      model: "openagents/pq4a",
      baseUrl: "https://openagents.com/api/v1",
      provider: "openagents",
      protocol: "openai"
    }) as ReadonlyArray<Record<string, unknown>>
    expect(textOnlyWire).toHaveLength(5)
    expect(String(textOnlyWire[3]?.content)).toContain(
      "[image omitted for text-only model: /app/drawing.png (image/png, ~3 KB)]"
    )
    expect(JSON.stringify(textOnlyWire)).not.toContain(drawing.dataBase64)
    expect(JSON.stringify(textOnlyWire)).not.toContain("image_url")
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "serializes Anthropic tool_result image blocks and enforces active-window image limits",
    () => {
    const img1 = sampleImage("old.png", 1024)
    const img2 = sampleImage("recent.png", 2048)

    const wire = serializeAnthropicMessages(
      [
        { role: "user", content: "Check both frames." },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "toolu_1", name: "read_image", arguments: '{"path":"old.png"}' }]
        },
        {
          role: "tool",
          toolCallId: "toolu_1",
          toolName: "read_image",
          content: "First frame",
          images: [img1]
        },
        { role: "assistant", content: "Got frame 1" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "toolu_2", name: "read_image", arguments: '{"path":"recent.png"}' }]
        },
        {
          role: "tool",
          toolCallId: "toolu_2",
          toolName: "read_image",
          content: "Second frame",
          images: [img2]
        }
      ],
      "claude-sonnet-4-6",
      { maxActiveImageMessages: 2, maxActiveImages: 1 }
    ) as ReadonlyArray<{ role: string; content: ReadonlyArray<Record<string, unknown>> }>

    // Older frame is stripped to a text summary, newer frame keeps native Anthropic base64 image block
    const firstToolMsg = wire.find(
      (m) =>
        m.role === "user" &&
        m.content.some((b) => b.type === "tool_result" && b.tool_use_id === "toolu_1")
    )
    const firstToolBlock = firstToolMsg?.content.find((b) => b.tool_use_id === "toolu_1")
    expect(typeof firstToolBlock?.content).toBe("string")
    expect(String(firstToolBlock?.content)).toContain(
      "[image omitted outside active window: old.png (image/png, ~1 KB)]"
    )

    const secondToolMsg = wire.find(
      (m) =>
        m.role === "user" &&
        m.content.some((b) => b.type === "tool_result" && b.tool_use_id === "toolu_2")
    )
    const secondToolBlock = secondToolMsg?.content.find((b) => b.tool_use_id === "toolu_2")
    const resultBlocks = secondToolBlock?.content as ReadonlyArray<Record<string, unknown>>
    expect(Array.isArray(resultBlocks)).toBe(true)
    expect(resultBlocks[0]).toEqual({ type: "text", text: "Second frame" })
    expect(resultBlocks[1]).toEqual({
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        data: img2.dataBase64
      }
    })
  })

  it("strips stale images outside the active message and image count windows while preserving metadata", () => {
    expect(DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES).toBe(8)
    expect(DEFAULT_MAX_ACTIVE_IMAGES).toBe(4)

    const noImageMessages: ReadonlyArray<ChatMessage> = [
      { role: "system", content: "sys" },
      { role: "user", content: "hello" }
    ]
    expect(stripImagesOutsideActiveWindow(noImageMessages)).toBe(noImageMessages)

    const imgA = sampleImage("frame-a.png", 1024)
    const imgB = sampleImage("frame-b.png", 2048)
    const imgC = sampleImage("frame-c.png", 3072)
    const imgD = sampleImage("frame-d.png", 4096)

    const history: ReadonlyArray<ChatMessage> = [
      { role: "system", content: "System prompt" },
      {
        role: "tool",
        toolCallId: "c1",
        toolName: "read_image",
        content: "Frame A",
        thoughtSignature: "sig_keep",
        thoughtSignatureModelId: "google/gemini-4-neon",
        images: [imgA]
      },
      { role: "assistant", content: "Noted A" },
      { role: "user", content: "Continue" },
      {
        role: "tool",
        toolCallId: "c2",
        toolName: "read_image",
        content: "Frames B & C",
        images: [imgB, imgC]
      },
      {
        role: "tool",
        toolCallId: "c3",
        toolName: "read_image",
        content: "Frame D",
        images: [imgD]
      }
    ]

    // Active window = last 3 non-system messages, max 2 active images -> keeps D and C, strips B and A
    const stripped = stripImagesOutsideActiveWindow(history, {
      maxRecentMessages: 3,
      maxActiveImages: 2,
      reason: "stale_window"
    })
    expect(stripped[1]?.images).toBeUndefined()
    expect(stripped[1]?.thoughtSignature).toBe("sig_keep")
    expect(stripped[1]?.toolCallId).toBe("c1")
    expect(stripped[1]?.content).toContain(
      "[image omitted outside active window: frame-a.png (image/png, ~1 KB)]"
    )
    // Message with [imgB, imgC] strips older imgB and retains newer imgC
    expect(stripped[4]?.images).toEqual([imgC])
    expect(stripped[4]?.content).toContain(
      "[image omitted outside active window: frame-b.png (image/png, ~2 KB)]"
    )
    expect(stripped[5]?.images).toEqual([imgD])

    expect(summarizeStrippedImageAttachments([], "compacted")).toBe("")
    expect(summarizeStrippedImageAttachments([imgA], "compacted")).toBe(
      "[image compacted: frame-a.png (image/png, ~1 KB)]"
    )
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "embeds tool-result image_url parts in streamChatTurn for vision endpoints and strips them for text-only endpoints",
    async () => {
    const img = sampleImage("/app/spec.png", 1024)
    const turnMessages: ReadonlyArray<ChatMessage> = [
      { role: "system", content: "System" },
      { role: "user", content: "Read /app/spec.png" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_1",
            name: "read_image",
            arguments: '{"path":"/app/spec.png"}',
            thoughtSignature: "sig_neon_1",
            thoughtSignatureModelId: "google/gemini-4-neon"
          }
        ]
      },
      {
        role: "tool",
        toolCallId: "call_1",
        toolName: "read_image",
        content: "Loaded /app/spec.png",
        images: [img]
      }
    ]

    let neonBody: Record<string, unknown> = {}
    const neonEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: "google/gemini-4-neon",
      apiKey: "tok"
    }
    await Effect.runPromise(
      Stream.runCollect(
        streamChatTurn(neonEndpoint, turnMessages, {
          fetchImpl: async (_input, init) => {
            neonBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
            return createMockSseResponse([
              `data: ${JSON.stringify({ choices: [{ delta: { content: "Width is 42mm." }, finish_reason: "stop" }] })}`,
              "data: [DONE]"
            ])
          }
        })
      )
    )
    const neonWireMessages = neonBody.messages as ReadonlyArray<Record<string, unknown>>
    expect(JSON.stringify(neonWireMessages)).toContain(`data:image/png;base64,${img.dataBase64}`)
    expect(JSON.stringify(neonWireMessages)).toContain("sig_neon_1")

    let pq4aBody: Record<string, unknown> = {}
    const pq4aEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: "openagents/pq4a",
      apiKey: "tok"
    }
    await Effect.runPromise(
      Stream.runCollect(
        streamChatTurn(pq4aEndpoint, turnMessages, {
          fetchImpl: async (_input, init) => {
            pq4aBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
            return createMockSseResponse([
              `data: ${JSON.stringify({ choices: [{ delta: { content: "Need vision summary." }, finish_reason: "stop" }] })}`,
              "data: [DONE]"
            ])
          }
        })
      )
    )
    const pq4aJson = JSON.stringify(pq4aBody.messages)
    expect(pq4aJson).not.toContain("image_url")
    expect(pq4aJson).not.toContain(img.dataBase64)
    expect(pq4aJson).toContain("image omitted for text-only model: /app/spec.png")
  })

  it.skipIf(!isDevTbenchFeatureEnabled())(
    "accounts for image tokens (~1200 each) and strips raw base64 blobs with summaries across compaction paths",
    async () => {
    const img1 = sampleImage("/app/drawing.png", 4096)
    const img2 = sampleImage("/app/poster.png", 2048)

    const plainMsg: ChatMessage = { role: "tool", toolCallId: "t1", toolName: "read_image", content: "Loaded image" }
    const oneImgMsg: ChatMessage = { ...plainMsg, images: [img1] }
    const twoImgMsg: ChatMessage = { ...plainMsg, images: [img1, img2] }

    expect(estimateMessageTokens(oneImgMsg) - estimateMessageTokens(plainMsg)).toBe(1_200)
    expect(estimateMessageTokens(twoImgMsg) - estimateMessageTokens(plainMsg)).toBe(2_400)
    expect(estimateMessageChars(oneImgMsg) - estimateMessageChars(plainMsg)).toBe(4_200)
    expect(
      estimateTurnPromptTokensConservative([oneImgMsg]) -
        estimateTurnPromptTokensConservative([plainMsg])
    ).toBe(1_200)

    // 1. compactConversationHistory (extractive fallback + no raw base64 in compacted history)
    const historyEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const historyWithImages: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Inspect /app/drawing.png", images: [img1] },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "t1", name: "read_image", arguments: '{"path":"/app/poster.png"}' }]
      },
      { role: "tool", toolCallId: "t1", toolName: "read_image", content: "Loaded poster", images: [img2] },
      { role: "assistant", content: "Extracted dimensions." }
    ]
    let capturedCompactionPrompt = ""
    const histCompacted = await Effect.runPromise(
      compactConversationHistory(historyEndpoint, historyWithImages, {
        fetchImpl: async (_input, init) => {
          capturedCompactionPrompt = String(init?.body ?? "")
          return new Response("bad request", { status: 400 })
        }
      })
    )
    expect(capturedCompactionPrompt).toContain("[image compacted: /app/drawing.png (image/png, ~4 KB)]")
    expect(capturedCompactionPrompt).toContain("[image compacted: /app/poster.png (image/png, ~2 KB)]")
    expect(capturedCompactionPrompt).not.toContain(img1.dataBase64)
    expect(histCompacted.afterTokens).toBeLessThan(histCompacted.beforeTokens)
    expect(histCompacted.compactedMessages.every((m) => !m.images || m.images.length === 0)).toBe(true)
    expect(JSON.stringify(histCompacted.compactedMessages)).not.toContain(img1.dataBase64)
    expect(JSON.stringify(histCompacted.compactedMessages)).toContain("image compacted: /app/drawing.png")

    // 2. compactForOverflowRecovery strips raw blobs from tailGroup
    const overflow = compactForOverflowRecovery(historyWithImages, {
      systemContent: "System prompt",
      attempt: 1
    })
    expect(overflow.compactedMessages.every((m) => !m.images || m.images.length === 0)).toBe(true)
    expect(JSON.stringify(overflow.compactedMessages)).not.toContain(img1.dataBase64)
    expect(JSON.stringify(overflow.compactedMessages)).not.toContain(img2.dataBase64)

    // 3. compactConversationWithDecision strips raw blobs from retained older messages
    const decisionHistory: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "<invoked_skills>cad-helper</invoked_skills>", images: [img1] },
      { role: "assistant", content: "Loaded skill" },
      { role: "user", content: "Turn 2" },
      { role: "assistant", content: "Reply 2" },
      { role: "user", content: "Turn 3" },
      { role: "assistant", content: "Reply 3" },
      { role: "user", content: "Turn 4" },
      { role: "assistant", content: "Reply 4" }
    ]
    const decisionRes = await Effect.runPromise(
      compactConversationWithDecision(historyEndpoint, undefined, decisionHistory, {
        keepRecentCount: 2,
        fetchImpl: async () => new Response("bad request", { status: 400 })
      })
    )
    const retainedSkillMsg = decisionRes.compactedMessages.find((m) =>
      m.content.includes("<invoked_skills>")
    )
    expect(retainedSkillMsg).toBeDefined()
    expect(retainedSkillMsg?.images).toBeUndefined()
    expect(retainedSkillMsg?.content).toContain("[image compacted: /app/drawing.png (image/png, ~4 KB)]")
    expect(JSON.stringify(decisionRes.compactedMessages)).not.toContain(img1.dataBase64)

    // 4. compactMidTurnMessages strips Turn-1 user images and logs read_image & vnc tools in ledger
    const midTurnMessages: Array<ChatMessage> = [
      { role: "system", content: "System prompt" },
      { role: "user", content: "Solve visual task", images: [img1] }
    ]
    for (let r = 1; r <= 8; r += 1) {
      const toolName =
        r === 1 ? "read_image" : r === 2 ? "vnc_screenshot" : r === 3 ? "vnc_action" : "read"
      const args =
        r === 1
          ? '{"path":"/app/drawing.png"}'
          : r === 2
            ? '{"host":"legacy-workstation","port":5900}'
            : r === 3
              ? '{"kind":"click","x":120,"y":80}'
              : JSON.stringify({ path: `/app/file_${r}.py` })
      midTurnMessages.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: `c_${r}`, name: toolName, arguments: args }]
        },
        {
          role: "tool",
          toolCallId: `c_${r}`,
          toolName,
          content: `Output ${r} ${"x".repeat(400)}`,
          ...(r === 1 ? { images: [img2] } : {})
        }
      )
    }
    const midTurn = compactMidTurnMessages(midTurnMessages, { keepRecentRounds: 2 })
    expect(midTurn.compacted).toBe(true)
    expect(midTurn.compactedMessages[0]?.images).toBeUndefined()
    expect(midTurn.compactedMessages[0]?.content).toContain(
      "[image compacted: /app/drawing.png (image/png, ~4 KB)]"
    )
    expect(midTurn.ledger).toContain("/app/drawing.png")
    expect(midTurn.ledger).toContain("vnc_screenshot()")
    expect(midTurn.ledger).toContain("vnc_action(click)")
    expect(JSON.stringify(midTurn.compactedMessages)).not.toContain(img1.dataBase64)
    expect(JSON.stringify(midTurn.compactedMessages)).not.toContain(img2.dataBase64)
  })
})

describe("Issue #14801 — Effect Sse, partialJson ToolCallDraft, SHRINK_STEPS & Subagent Compaction", () => {
  it("frames : oa-status heartbeats + multi-line SSE via Effect Sse and populates ToolCallDraft.partialArgs", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const rawSse = [
      ': oa-status {"phase":"prefill","avg_accept":3.42,"decode_tps":148.6,"ttft_ms":92}',
      "",
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_p1","type":"function","function":{"name":"edit","arguments":"{\\"filePath\\":\\"src/app.ts\\",\\"oldString\\":\\"const x = "}}]}}]}',
      "",
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1\\",\\"newString\\":\\"const x = 2\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":40,"completion_tokens":18}}',
      "",
      "data: [DONE]",
      ""
    ].join("\n")

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(endpoint, [{ role: "user", content: "edit src/app.ts" }], {
            fetchImpl: async () =>
              new Response(rawSse, {
                status: 200,
                headers: { "content-type": "text/event-stream" }
              })
          })
        )
      )
    )

    const drafts = events.filter(
      (e): e is Extract<ChatTurnEvent, { readonly _tag: "ToolCallDraft" }> =>
        e._tag === "ToolCallDraft"
    )
    expect(drafts.length).toBeGreaterThanOrEqual(1)
    expect(drafts[0]?.partialArgs).toEqual({
      filePath: "src/app.ts",
      oldString: "const x = "
    })

    const done = events.find(
      (e): e is Extract<ChatTurnEvent, { readonly _tag: "Done" }> => e._tag === "Done"
    )
    expect(done?.metrics?.avgAccept).toBe(3.42)
    expect(done?.metrics?.tokensPerSecond).toBe(148.6)
    expect(done?.metrics?.ttftMs).toBe(92)
    expect(done?.toolCalls?.[0]?.arguments).toBe(
      '{"filePath":"src/app.ts","oldString":"const x = 1","newString":"const x = 2"}'
    )

    if (!isCloudFeatureEnabled()) {
      const anthropicLocal: ChatEndpoint = {
        provider: "anthropic",
        protocol: "anthropic",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }
      await expect(
        Effect.runPromise(
          Stream.runCollect(
            streamChatTurn(anthropicLocal, [{ role: "user", content: "hi" }], {
              fetchImpl: async () => createMockSseResponse(["data: [DONE]"]),
              retry: { maxRetries: 0 }
            })
          )
        )
      ).rejects.toThrow(/not included in Psionic Code v0\.2/)
    }
  })

  it("steps through SHRINK_STEPS + 5 TRANSCRIPT_LEVELS on ContextOverflow while keeping 0-retry cap on HTTP 529", async () => {
    expect(SHRINK_STEPS).toEqual([0.85, 0.7, 0.5, 0.35])
    expect(TRANSCRIPT_LEVELS).toEqual([0, 1, 2, 3, 4])

    const richHistory: Array<ChatMessage> = []
    for (let i = 1; i <= 5; i += 1) {
      richHistory.push(
        { role: "user", content: `Exchange ${i}: update module_${i}.ts with ${"detail ".repeat(80)}` },
        {
          role: "assistant",
          content: `Inspecting module_${i}.ts`,
          toolCalls: [{ id: `tc_${i}`, name: "read", arguments: `{"filePath":"module_${i}.ts"}` }]
        },
        {
          role: "tool",
          toolCallId: `tc_${i}`,
          toolName: "read",
          content: `// file_${i}\n${"export const line = 1;\n".repeat(160)}`
        }
      )
    }

    const full = buildProgressiveCompactionTranscript(richHistory, 100_000)
    const clipped = buildProgressiveCompactionTranscript(richHistory, 3_500)
    const tight = buildProgressiveCompactionTranscript(richHistory, 450)
    expect(full?.levels.every((l) => l === 0)).toBe(true)
    expect(clipped && clipped.text.length < (full?.text.length ?? 0)).toBe(true)
    expect(tight && tight.omittedExchanges > 0).toBe(true)
    // Newest exchange is never omitted even at tightest budget
    expect(tight?.text).toContain("Exchange 5")

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }

    const promptLengths: Array<number> = []
    let calls = 0
    const overflowThenSuccessFetch: typeof fetch = async (_url, init) => {
      calls += 1
      const bodyStr = String(init?.body ?? "")
      promptLengths.push(bodyStr.length)
      if (calls <= 2) {
        return new Response("prompt exceeds max_seq=2048 tokens", { status: 400 })
      }
      return createMockSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "- Goal: modules 1..5 updated cleanly" }, finish_reason: "stop" }], usage: { prompt_tokens: 300, completion_tokens: 12 } })}`,
        "data: [DONE]"
      ])
    }

    const recovered = await Effect.runPromise(
      compactConversationHistory(endpoint, richHistory, { fetchImpl: overflowThenSuccessFetch })
    )
    expect(recovered.usedModel).toBe(true)
    expect(recovered.shrinkAttempts).toBe(2)
    expect(calls).toBe(3)
    expect(promptLengths[1]!).toBeLessThan(promptLengths[0]!)
    expect(promptLengths[2]!).toBeLessThan(promptLengths[1]!)
    expect(recovered.summary).toContain("modules 1..5 updated cleanly")

    // Non-overflow HTTP 529 strictly obeys 0-retry cap on background compaction
    let overloadCalls = 0
    const overloadRes = await Effect.runPromise(
      compactConversationHistory(endpoint, richHistory, {
        fetchImpl: async () => {
          overloadCalls += 1
          return new Response("Server busy", { status: 529 })
        }
      })
    )
    expect(overloadCalls).toBe(1)
    expect(overloadRes.usedModel).toBe(false)
  })

  it("restores active subagents + running background tasks across compaction and suppresses single-slot Metal speculative LLM calls mid-turn", async () => {
    const selectedSubs = selectSubagentsForRestoration(
      [
        { id: "sub_idle_old", status: "completed", startTime: 10, description: "old" },
        { id: "sub_running_1", status: "running", subagentType: "explore", startTime: 5, description: "scan repo" },
        { id: "sub_task_backed", status: "completed", startTime: 1, description: "promoted agent" }
      ],
      new Set(["sub_task_backed"])
    )
    expect(selectedSubs.slice(0, 2).map((s) => `${s.id}:${s.status}`)).toEqual([
      "sub_running_1:running",
      "sub_task_backed:running"
    ])

    const restored = buildPostCompactionRestoration({
      mode: "auto",
      subagents: selectedSubs,
      backgroundTasks: [
        {
          id: "bash_1",
          kind: "local_bash",
          label: "pnpm test",
          status: "running",
          command: "pnpm test --watch",
          outputFile: "/tmp/task-bash-1.log"
        }
      ]
    })
    expect(restored.restoredSubagentCount).toBe(3)
    expect(restored.restoredTaskCount).toBe(1)
    const restoredText = restored.messages.map((m) => m.content).join("\n")
    expect(restoredText).toContain('<restored_subagents active="2" idle="1" total="3">')
    expect(restoredText).toContain("id=sub_running_1 [explore]")
    expect(restoredText).toContain('<restored_background_tasks running="1">')
    expect(restoredText).toContain("id=bash_1")
    expect(restoredText).toContain("output_file=/tmp/task-bash-1.log")

    // Single-slot Metal guard: mid-turn speculative compaction uses zero-LLM extractive summary
    let llmSummaryCalls = 0
    const controller = new PsionicSpeculativeCompactionController({
      startRatio: 0.7,
      persistRatio: 0.9,
      summarizeAsync: async () => {
        llmSummaryCalls += 1
        return "LLM async summary"
      }
    })
    const history: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Task 1 " + "a".repeat(400) },
      { role: "assistant", content: "Done 1 " + "b".repeat(400) },
      { role: "user", content: "Task 2 " + "c".repeat(400) },
      { role: "assistant", content: "Done 2 " + "d".repeat(400) }
    ]
    const midTurnStart = controller.evaluateStep({
      sessionId: "ses_single_slot",
      historyMessages: history,
      estimatedPromptTokens: 800,
      contextWindowTokens: 1_000,
      cwd: "/tmp",
      singleSlotLocal: true,
      foregroundTurnActive: true
    })
    expect(midTurnStart.action).toBe("started_background")
    await controller.waitForInFlight("ses_single_slot")
    expect(llmSummaryCalls).toBe(0)
    expect(controller.getSuppressedSingleSlotLlmCount()).toBe(1)

    // When slot is idle (foregroundTurnActive: false), async LLM summarizer is permitted
    controller.clearSession("ses_single_slot")
    controller.evaluateStep({
      sessionId: "ses_single_slot",
      historyMessages: history,
      estimatedPromptTokens: 800,
      contextWindowTokens: 1_000,
      cwd: "/tmp",
      singleSlotLocal: true,
      foregroundTurnActive: false
    })
    const snap = await controller.waitForInFlight("ses_single_slot")
    expect(llmSummaryCalls).toBe(1)
    expect(snap?.baseSummary).toContain("LLM async summary")
  })
})
