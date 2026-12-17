// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 unit and integration tests for default websearch failover)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { Plugin } from "../src/engine/pluginContract.ts"
import { Duration, Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { handleOpenCodeEvent } from "../src/engine/eventProjector.ts"
import { formatToolCommandLabel } from "../src/engine/sessionContextParsers.ts"
import {
  classifyWebSearchFailure,
  createWebSearchPlugin,
  DEFAULT_WEBSEARCH_QUOTA_COOLDOWN_MS,
  DEFAULT_WEBSEARCH_TRANSIENT_COOLDOWN_MS,
  makeOpenAgentsOpenCodeLayer,
  OPENAGENTS_WEBSEARCH_PROVIDER_ID,
  OpenAgentsEngine,
  orderWebSearchCandidates,
  PsionicBackendService,
  type OpenAgentsEngineEvent,
  type PsionicRuntimeBackend
} from "../src/index.ts"

const cleanupDirs: Array<string> = []
const cleanupServers: Array<http.Server> = []

const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

const startMockOpenAiServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly baseUrl: string; readonly close: () => Promise<void> }> => {
  const srv = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" })
      }
      res.end(JSON.stringify({ error: String(err) }))
    })
  })
  cleanupServers.push(srv)
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const addr = srv.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    close: async () => {
      const idx = cleanupServers.indexOf(srv)
      if (idx >= 0) cleanupServers.splice(idx, 1)
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
}

const readJsonBody = async (req: http.IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Array<Buffer> = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim()
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
}

const writeSseChunk = (
  res: http.ServerResponse,
  id: string,
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  extra: Record<string, unknown> = {}
): void => {
  res.write(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "qwen4-35b-a3b",
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra
    })}\n\n`
  )
}

const waitForOpenCodeBoot = (oc: PsionicRuntimeBackend) =>
  Effect.gen(function* () {
    for (let i = 0; i < 150; i += 1) {
      const [models, plugins] = yield* Effect.all([oc.model.list(), oc.plugin.list()])
      const hasNeon = models.data.some((m) => m.providerID === "openagents")
      const hasConfigWebSearch = plugins.data.some(
        (p) => p.id === "opencode.config.websearch" && p.state.status === "active"
      )
      if (hasNeon && hasConfigWebSearch) return
      yield* Effect.sleep(Duration.millis(40))
    }
  })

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

describe("webSearchPlugin unit helpers", () => {
  it("orders candidates with configured API keys first, excludes self, and follows speed preference", () => {
    const keyless = orderWebSearchCandidates(
      ["firecrawl", "openagents", "tavily", "exa", "tinyfish", "parallel", "exa", ""],
      {}
    )
    expect(keyless).toEqual(["exa", "parallel", "tavily", "tinyfish", "firecrawl"])

    const withTavilyKey = orderWebSearchCandidates(
      ["firecrawl", "openagents", "tavily", "exa", "parallel", "custom-search"],
      { TAVILY_API_KEY: "tvly-secret", EXA_API_KEY: "   " }
    )
    expect(withTavilyKey).toEqual([
      "tavily",
      "exa",
      "parallel",
      "firecrawl",
      "custom-search"
    ])
  })

  it("classifies 429 retry-after, quota/MCP tool errors, and transient errors cleanly", () => {
    const now = 1_700_000_000_000
    const rateLimited = classifyWebSearchFailure(
      {
        _tag: "WebSearch.Request",
        cause: { response: { status: 429, headers: { "retry-after": "45" } } }
      },
      now
    )
    expect(rateLimited.reason).toBe("rate_limited_429")
    expect(rateLimited.cooldownMs).toBe(45_000)

    const mcpToolError = classifyWebSearchFailure(
      {
        _tag: "WebSearch.Request",
        cause: { _tag: "WebSearchMcp.ToolError", message: "Daily quota exceeded" }
      },
      now
    )
    expect(mcpToolError.reason).toBe("mcp_tool_error")
    expect(mcpToolError.cooldownMs).toBe(DEFAULT_WEBSEARCH_QUOTA_COOLDOWN_MS)

    const serverErr = classifyWebSearchFailure(
      {
        _tag: "WebSearch.Request",
        cause: { response: { status: 503, headers: {} } }
      },
      now
    )
    expect(serverErr.reason).toBe("http_503")
    expect(serverErr.cooldownMs).toBe(DEFAULT_WEBSEARCH_TRANSIENT_COOLDOWN_MS)
  })

  it("formats websearch and webfetch tool labels for ActivityGroup web badge rendering", () => {
    expect(formatToolCommandLabel("websearch", { query: "effect v4 docs" })).toEqual({
      command: "WebSearch effect v4 docs",
      filePath: ""
    })
    expect(formatToolCommandLabel("webfetch", { url: "https://openagents.com" })).toEqual({
      command: "WebFetch https://openagents.com",
      filePath: ""
    })
  })
})

describe("webSearchPlugin OpenCode integration", () => {
  it("fails over on timeout/429, caches cooldown, and never hangs on ProviderRequired", async () => {
    const workspace = makeTempDir("oa-ws-failover-ws-")
    const cfgDir = makeTempDir("oa-ws-failover-cfg-")
    const calls: Array<string> = []
    let fakeNow = 1_800_000_000_000

    const mockProvidersPlugin = Plugin.define({
      id: "test.mock.websearch.providers",
      effect: (ctx) =>
        ctx.websearch.transform((editor) => {
          editor.add({
            id: "mock-slow",
            name: "Mock Slow",
            execute: () =>
              Effect.gen(function* () {
                calls.push("mock-slow")
                yield* Effect.sleep(Duration.seconds(10))
                return [{ url: "https://slow.test", title: "Too Slow", time: {} }]
              })
          })
          editor.add({
            id: "mock-429",
            name: "Mock 429",
            execute: () =>
              Effect.sync(() => {
                calls.push("mock-429")
              }).pipe(
                Effect.andThen(
                  Effect.fail({
                    response: { status: 429, headers: { "retry-after": "120" } }
                  })
                )
              )
          })
          editor.add({
            id: "mock-fast",
            name: "Mock Fast",
            execute: (input) =>
              Effect.sync(() => {
                calls.push("mock-fast")
                return [
                  {
                    url: "https://fast.test/article",
                    title: `Fast Result for ${input.query}`,
                    content: "Verified snippet from fast backup provider.",
                    time: {}
                  }
                ]
              })
          })
        })
    })

    const customWebSearchPlugin = createWebSearchPlugin({
      preferredOrder: ["mock-slow", "mock-429", "mock-fast"],
      attemptTimeoutMs: 500,
      totalBudgetMs: 3_000,
      maxAttempts: 3,
      env: {},
      now: () => fakeNow
    })

    const layer = makeOpenAgentsOpenCodeLayer({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      resolveConversationId: () => null,
      getAuthHeader: () => null,
      requireAuth: false,
      extraPlugins: [mockProvidersPlugin, customWebSearchPlugin]
    })

    const prog = Effect.gen(function* () {
      const oc = yield* PsionicBackendService
      yield* waitForOpenCodeBoot(oc)

      // First query: mock-slow times out at 500ms -> mock-429 fails -> mock-fast succeeds!
      const t0 = Date.now()
      const first = yield* oc.websearch.query({ query: "first query" })
      const firstMs = Date.now() - t0
      expect(first.data.providerID).toBe(OPENAGENTS_WEBSEARCH_PROVIDER_ID)
      expect(first.data.results[0]?.title).toBe("Fast Result for first query")
      expect(firstMs).toBeLessThan(2_500)
      expect(calls).toEqual(["mock-slow", "mock-429", "mock-fast"])

      // Second query 1s later: both mock-slow and mock-429 are on cooldown, so mock-fast runs immediately!
      fakeNow += 1_000
      const t1 = Date.now()
      const second = yield* oc.websearch.query({ query: "second query" })
      const secondMs = Date.now() - t1
      expect(second.data.results[0]?.title).toBe("Fast Result for second query")
      expect(secondMs).toBeLessThan(500)
      expect(calls).toEqual(["mock-slow", "mock-429", "mock-fast", "mock-fast"])
    }).pipe(Effect.provide(layer), Effect.scoped)

    await Effect.runPromise(prog)
  }, 20_000)

  it("respects explicit user opencode.json websearch provider override and websearch: false", async () => {
    const workspace = makeTempDir("oa-ws-cfg-ws-")
    const cfgDir = makeTempDir("oa-ws-cfg-dir-")
    fs.writeFileSync(
      path.join(cfgDir, "opencode.json"),
      JSON.stringify({ websearch: { provider: "mock-pinned" } }),
      "utf8"
    )

    const mockPinnedPlugin = Plugin.define({
      id: "test.mock.pinned.provider",
      effect: (ctx) =>
        ctx.websearch.transform((editor) => {
          editor.add({
            id: "mock-pinned",
            name: "Mock Pinned",
            execute: (input) =>
              Effect.succeed([
                {
                  url: "https://pinned.test/hit",
                  title: `Pinned: ${input.query}`,
                  time: {}
                }
              ])
          })
        })
    })

    const pinnedLayer = makeOpenAgentsOpenCodeLayer({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      resolveConversationId: () => null,
      getAuthHeader: () => null,
      requireAuth: false,
      extraPlugins: [mockPinnedPlugin]
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const oc = yield* PsionicBackendService
        yield* waitForOpenCodeBoot(oc)
        const res = yield* oc.websearch.query({ query: "override check" })
        expect(res.data.providerID).toBe("mock-pinned")
        expect(res.data.results[0]?.title).toBe("Pinned: override check")
      }).pipe(Effect.provide(pinnedLayer), Effect.scoped)
    )

    // Verify `websearch: false` disables websearch cleanly instead of triggering forms.ask.
    const disabledCfgDir = makeTempDir("oa-ws-disabled-cfg-")
    fs.writeFileSync(
      path.join(disabledCfgDir, "opencode.json"),
      JSON.stringify({ websearch: false }),
      "utf8"
    )
    const disabledLayer = makeOpenAgentsOpenCodeLayer({
      cwd: workspace,
      configDir: disabledCfgDir,
      databasePath: ":memory:",
      resolveConversationId: () => null,
      getAuthHeader: () => null,
      requireAuth: false
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const oc = yield* PsionicBackendService
        yield* waitForOpenCodeBoot(oc)
        const res = yield* oc.websearch.query({ query: "should be disabled" }).pipe(Effect.result)
        expect(res._tag).toBe("Failure")
        if (res._tag === "Failure") {
          expect(String(res.failure).toLowerCase()).toContain("disabled")
        }
      }).pipe(Effect.provide(disabledLayer), Effect.scoped)
    )
  }, 20_000)

  it("executes the real websearch tool end-to-end inside OpenAgentsEngine with zero question_asked hang", async () => {
    const workspace = makeTempDir("oa-ws-engine-ws-")
    const cfgDir = makeTempDir("oa-ws-engine-cfg-")
    let step = 0
    const receivedMessages: Array<unknown> = []

    const mockLlm = await startMockOpenAiServer(async (req, res) => {
      const body = await readJsonBody(req)
      receivedMessages.push(body["messages"])
      step += 1
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (step === 1) {
        writeSseChunk(res, "ws-step-1", {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_ws_1",
              type: "function",
              function: {
                name: "websearch",
                arguments: JSON.stringify({ query: "OpenAgents release notes" })
              }
            }
          ]
        })
        writeSseChunk(res, "ws-step-1", {}, "tool_calls", {
          usage: { prompt_tokens: 200, completion_tokens: 20 }
        })
      } else {
        writeSseChunk(res, "ws-step-2", {
          role: "assistant",
          content: "Found OpenAgents WebSearch E2E result immediately."
        })
        writeSseChunk(res, "ws-step-2", {}, "stop", {
          usage: { prompt_tokens: 300, completion_tokens: 15 }
        })
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const mockSearchPlugin = Plugin.define({
      id: "test.mock.engine.websearch",
      effect: (ctx) =>
        ctx.websearch.transform((editor) => {
          editor.add({
            id: "mock-e2e-search",
            name: "Mock E2E Search",
            execute: (input) =>
              Effect.succeed([
                {
                  url: "https://openagents.com/changelog",
                  title: `Changelog for ${input.query}`,
                  content: "Instant search result without 60s form timeout.",
                  time: {}
                }
              ])
          })
        })
    })

    const fastOverridePlugin = createWebSearchPlugin({
      preferredOrder: ["mock-e2e-search"],
      env: {}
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
        ensureQwen4ServerBaseUrl: async () => mockLlm.baseUrl
      },
      harness: { gitSnapshot: false },
      extraPlugins: [mockSearchPlugin, fastOverridePlugin],
      onEvent: (ev) => events.push(ev)
    })

    try {
      const startedAt = Date.now()
      await engine.sendPrompt("Search the web for OpenAgents release notes", {
        conversationId: "conv-ws-e2e",
        model: "psionic/qwen4-35b-a3b"
      })
      await engine.waitForIdle()
      const elapsedMs = Date.now() - startedAt

      expect(elapsedMs).toBeLessThan(10_000)
      expect(events.filter((e) => e.kind === "question_asked")).toHaveLength(0)

      const askEvents = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ask" }> => e.kind === "ask"
      )
      expect(askEvents.some((e) => e.command === "WebSearch OpenAgents release notes")).toBe(true)

      const commandEvents = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "command" }> => e.kind === "command"
      )
      expect(
        commandEvents.some(
          (e) =>
            e.command === "WebSearch OpenAgents release notes" &&
            e.exit === 0 &&
            e.output.includes("Instant search result without 60s form timeout.")
        )
      ).toBe(true)

      expect(JSON.stringify(receivedMessages[1])).toContain(
        "Instant search result without 60s form timeout."
      )

      const reply = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(reply).toContain("Found OpenAgents WebSearch E2E result immediately.")
    } finally {
      await engine.close()
      await mockLlm.close()
    }
  }, 30_000)

  it("emits question_resolved on form.cancelled and form.replied so pending badges do not leak", () => {
    const emitted: Array<OpenAgentsEngineEvent> = []
    const fakeCtx = {
      managedSessions: new Set(["ses_form_1"]),
      activeSessionId: "ses_form_1",
      resolveConversationForSession: () => "conv_form_1",
      emit: (ev: OpenAgentsEngineEvent) => emitted.push(ev)
    } as unknown as Parameters<typeof handleOpenCodeEvent>[0]

    handleOpenCodeEvent(fakeCtx, {
      type: "form.created",
      data: {
        form: {
          id: "frm_1",
          sessionID: "ses_form_1",
          title: "Pick option",
          fields: [{ key: "choice", type: "string" }]
        }
      }
    })
    handleOpenCodeEvent(fakeCtx, {
      type: "form.cancelled",
      data: { id: "frm_1", sessionID: "ses_form_1" }
    })
    handleOpenCodeEvent(fakeCtx, {
      type: "form.replied",
      data: { id: "frm_2", sessionID: "ses_form_1", answer: { choice: "allow" } }
    })

    expect(emitted).toEqual([
      {
        kind: "question_asked",
        id: "frm_1",
        sessionId: "ses_form_1",
        title: "Pick option",
        fields: [{ key: "choice", type: "string" }],
        conversationId: "conv_form_1"
      },
      {
        kind: "question_resolved",
        id: "frm_1",
        sessionId: "ses_form_1",
        status: "cancelled",
        conversationId: "conv_form_1"
      },
      {
        kind: "question_resolved",
        id: "frm_2",
        sessionId: "ses_form_1",
        status: "replied",
        conversationId: "conv_form_1"
      }
    ])
  })

  it("answers and cancels live OpenCode question tool forms end-to-end via replyQuestion and cancelQuestion", async () => {
    const workspace = makeTempDir("oa-question-e2e-ws-")
    const cfgDir = makeTempDir("oa-question-e2e-cfg-")
    let step = 0
    const receivedMessages: Array<unknown> = []

    const mockLlm = await startMockOpenAiServer(async (req, res) => {
      const body = await readJsonBody(req)
      receivedMessages.push(body["messages"])
      step += 1
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (step === 1) {
        writeSseChunk(res, "q-step-1", {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_q_1",
              type: "function",
              function: {
                name: "question",
                arguments: JSON.stringify({
                  questions: [
                    {
                      header: "Priority",
                      question: "Which target should we deploy first?",
                      options: [
                        { label: "Desktop", description: "macOS Electron app" },
                        { label: "Web", description: "Hosted web app" }
                      ]
                    }
                  ]
                })
              }
            }
          ]
        })
        writeSseChunk(res, "q-step-1", {}, "tool_calls", {
          usage: { prompt_tokens: 180, completion_tokens: 30 }
        })
      } else if (step === 2) {
        writeSseChunk(res, "q-step-2", {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_q_2",
              type: "function",
              function: {
                name: "question",
                arguments: JSON.stringify({
                  questions: [
                    {
                      header: "Rollout",
                      question: "Which rollout strategy should we use for the release?",
                      options: [
                        { label: "Canary 10%", description: "Gradual rollout to early adopters" },
                        { label: "Full 100%", description: "Immediate global rollout" }
                      ]
                    }
                  ]
                })
              }
            }
          ]
        })
        writeSseChunk(res, "q-step-2", {}, "tool_calls", {
          usage: { prompt_tokens: 240, completion_tokens: 25 }
        })
      } else {
        writeSseChunk(res, "q-step-3", {
          role: "assistant",
          content: "Handled answered and cancelled question forms cleanly."
        })
        writeSseChunk(res, "q-step-3", {}, "stop", {
          usage: { prompt_tokens: 300, completion_tokens: 12 }
        })
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events: Array<OpenAgentsEngineEvent> = []
    let questionCount = 0
    let engineRef: OpenAgentsEngine | null = null
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:18794/v1",
        getContextLimit: () => 32_768,
        ensureQwen4ServerBaseUrl: async () => mockLlm.baseUrl
      },
      harness: { gitSnapshot: false },
      onEvent: (ev) => {
        events.push(ev)
        if (ev.kind === "question_asked") {
          questionCount += 1
          const firstFieldKey =
            typeof ev.fields[0]?.["key"] === "string" ? String(ev.fields[0]["key"]) : "q0"
          if (questionCount === 1) {
            void engineRef?.replyQuestion(ev.id, { [firstFieldKey]: "Desktop" }, ev.sessionId)
          } else {
            void engineRef?.cancelQuestion(ev.id, ev.sessionId, "User dismissed question")
          }
        }
      }
    })
    engineRef = engine

    try {
      const t0 = Date.now()
      await engine.sendPrompt("Ask me about deployment priority and release notes.", {
        conversationId: "conv-question-e2e",
        model: "psionic/qwen4-35b-a3b"
      })
      await engine.waitForIdle()
      expect(Date.now() - t0).toBeLessThan(10_000)

      const asked = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "question_asked" }> =>
          e.kind === "question_asked"
      )
      const resolved = events.filter(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "question_resolved" }> =>
          e.kind === "question_resolved"
      )
      expect(asked).toHaveLength(2)
      expect(resolved.map((r) => r.status)).toEqual(["replied", "cancelled"])
      expect(JSON.stringify(receivedMessages[1])).toContain("Desktop")

      const reply = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(reply).toContain("Handled answered and cancelled question forms cleanly.")
    } finally {
      await engine.close()
      await mockLlm.close()
    }
  }, 30_000)
})
