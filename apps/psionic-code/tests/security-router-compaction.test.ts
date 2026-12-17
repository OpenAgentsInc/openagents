import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { isCloudFeatureEnabled } from "../src/features.ts"
import {
  compactConversationWithDecision,
  compactForOverflowRecovery,
  isContextOverflowError,
  parseExplicitContextLimitFromError,
  repairToolPairInvariants,
  trimSystemPromptForOverflow
} from "../src/chat/compaction.ts"
import { probePsionicServerProps } from "../src/chat/localPsionic.ts"
import { DEFAULT_DECISION_GATE_SETTINGS, DecisionAuditStore } from "../src/chat/decisionGate.ts"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  resolveChatEndpoint,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { buildSubagentSystemPrompt } from "../src/chat/subagent.ts"
import { clearActiveCliSettingsContext } from "../src/runtime/settingsCascade.ts"
import { detectSecretsOrPii, routeTaskExecution } from "../src/systemone/router.ts"

const servers: Array<http.Server> = []
const tempDirs: Array<string> = []

function makeIsolatedDirs(): { readonly cwd: string; readonly homeDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "psi-sec-router-"))
  tempDirs.push(root)
  const cwd = path.join(root, "cwd")
  const homeDir = path.join(root, "home")
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })
  return { cwd, homeDir }
}

function startMockDecision(
  handler: (body: {
    readonly questions: Record<string, { readonly type: string; readonly instructions: string }>
    readonly state: Record<string, unknown>
  }) => Record<string, unknown>
): Promise<string> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, status: "ok", backend: "metal" }))
        return
      }
      if (req.url === "/props") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, decision: true }))
        return
      }
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          readonly questions: Record<string, { readonly type: string; readonly instructions: string }>
          readonly state: Record<string, unknown>
        }
        const answers = handler(body)
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
            answers,
            layout: "state_sees_no_questions",
            latency_ms: 21
          })
        )
      })
    })
    servers.push(srv)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      resolve(`http://127.0.0.1:${port}`)
    })
  })
}

afterEach(async () => {
  clearActiveCliSettingsContext()
  while (servers.length > 0) {
    const s = servers.pop()
    if (s) await new Promise<void>((r) => s.close(() => r()))
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("SO-05 Security-Aware Task Router, Meta-Attention Compaction & Scoped Subagents", () => {
  it("enforces fail-closed zero-cloud-egress security wall on raw secrets with 0 cloud requests", async () => {
    const secretPrompt = "Rotate this key: sk-proj-ABCDEF1234567890abcdefghij123456"
    expect(detectSecretsOrPii(secretPrompt)).toContain("openai_key")

    const cloudEp: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://api.openagents.com/v1",
      model: "openai/gpt-5.4"
    }

    let cloudFetchCalls = 0
    const mockFetch: typeof fetch = async () => {
      cloudFetchCalls += 1
      return new Response("", { status: 200 })
    }

    // No local model in catalog -> MUST fail closed with 0 bytes sent to cloud
    const iso1 = makeIsolatedDirs()
    const session = new ChatSession(cloudEp, undefined, [], "auto", undefined, [], iso1.cwd, undefined, {
      homeDir: iso1.homeDir,
      watchSkills: false,
      enableSubagents: false,
      decisionSettings: { enabled: false }
    })
    const exit = await Effect.runPromise(
      Stream.runDrain(session.streamTurn(secretPrompt, { fetchImpl: mockFetch })).pipe(
        Effect.match({
          onSuccess: () => ({ ok: true as const }),
          onFailure: (error) => ({ ok: false as const, error })
        })
      )
    )
    expect(exit.ok).toBe(false)
    if (!exit.ok) {
      expect(exit.error.provider).toBe("systemone-security-wall")
    }
    expect(cloudFetchCalls).toBe(0)
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "reroutes secrets_or_pii to local Psionic endpoint when available and routes by effective cost in auto mode",
    async () => {
    const decisionUrl = await startMockDecision((body) => {
      const req = String(body.state.user_request ?? "")
      const isSecret = req.includes("customer passport")
      const isDeep = req.includes("deadlock")
      return {
        complexity: {
          type: "choice",
          choice: isDeep ? "architecture_or_debug" : "trivial",
          confidence: 0.92,
          probabilities: { trivial: isDeep ? 0.04 : 0.92, architecture_or_debug: isDeep ? 0.92 : 0.04 }
        },
        domain: {
          type: "choice",
          choice: isSecret ? "security" : "coding",
          confidence: 0.9,
          probabilities: { security: isSecret ? 0.9 : 0.1, coding: isSecret ? 0.1 : 0.9 }
        },
        sensitivity: {
          type: "choice",
          choice: isSecret ? "secrets_or_pii" : "internal",
          confidence: 0.95,
          probabilities: { secrets_or_pii: isSecret ? 0.95 : 0.03, internal: isSecret ? 0.03 : 0.95 }
        },
        contains_secrets: {
          type: "noul",
          noul: isSecret ? 0.94 : 0.02,
          confidence: 0.94,
          probabilities: { false: isSecret ? 0.06 : 0.98, true: isSecret ? 0.94 : 0.02 }
        }
      }
    })

    const localOpt: AvailableModelOption = {
      id: "local/pq4a",
      label: "Local PQ4A",
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8090/v1",
      status: "live"
    }
    const cloudStdOpt: AvailableModelOption = {
      id: "openagents/neon",
      label: "Neon",
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://api.openagents.com/v1",
      status: "cloud"
    }
    const cloudEp: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://api.openagents.com/v1",
      model: "openagents/neon"
    }

    const decisionEp = {
      baseUrl: decisionUrl,
      model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
      source: "explicit" as const
    }
    const enabledDecisionSettings = { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: true }
    const store = new DecisionAuditStore()

    // 1. Model-classified PII reroutes cloud -> local!
    const secretRoute = await Effect.runPromise(
      routeTaskExecution(
        decisionEp,
        {
          userPrompt: "Mask these customer passport numbers safely",
          mode: "auto",
          currentEndpoint: cloudEp,
          catalog: [localOpt, cloudStdOpt]
        },
        enabledDecisionSettings,
        store
      )
    )
    expect(secretRoute.localOnlyWall).toBe(true)
    expect(secretRoute.blockedCloudEgress).toBe(false)
    expect(secretRoute.selectedEndpoint.baseUrl).toBe("http://127.0.0.1:8090/v1")

    // 2. Trivial non-secret prompt routes to local_fast; deep debug routes to cloud_standard
    const trivialRoute = await Effect.runPromise(
      routeTaskExecution(
        decisionEp,
        {
          userPrompt: "what port does psionic-serve use?",
          mode: "auto",
          currentEndpoint: cloudEp,
          catalog: [localOpt, cloudStdOpt]
        },
        enabledDecisionSettings,
        store
      )
    )
    expect(trivialRoute.selectedTier).toBe("local_fast")
    expect(trivialRoute.recommendedEffort).toBe("low")

    const deepRoute = await Effect.runPromise(
      routeTaskExecution(
        decisionEp,
        {
          userPrompt: "Analyze distributed deadlock across consensus fibers",
          mode: "auto",
          currentEndpoint: cloudEp,
          catalog: [localOpt, cloudStdOpt]
        },
        enabledDecisionSettings,
        store
      )
    )
    expect(deepRoute.selectedTier).toBe("cloud_standard")
    expect(store.getReceipts().filter((r) => r.kind === "task_route")).toHaveLength(3)
  })

  it("performs query-aware 4-level meta-attention compaction preserving immune gotchas and recent messages", async () => {
    const decisionUrl = await startMockDecision((body) => {
      const answers: Record<string, unknown> = {}
      for (const key of Object.keys(body.questions)) {
        // chunk_0 = noise (0.1), chunk_1 = immune gotcha (even if model scores 0.0 -> MUST stay verbatim!), chunk_2 = critical (2.9)
        const score = key === "chunk_2" ? 2.9 : 0.1
        answers[key] = {
          type: "score",
          score,
          confidence: 0.9,
          legend: { "0": "omit", "1": "one_line", "2": "key_facts", "3": "keep_verbatim" },
          probabilities: { "0": 0.1, "1": 0.1, "2": 0.1, "3": 0.7 }
        }
      }
      return answers
    })

    const history: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "random old weather chatter" },
      {
        role: "user",
        content: "<compaction_immune_gotchas>\nAlways keep USD cents integer.\n</compaction_immune_gotchas>"
      },
      { role: "assistant", content: "CRITICAL INVARIANT: authToken must start with oa_" },
      { role: "user", content: "Most recent user turn" },
      { role: "assistant", content: "Most recent assistant reply" }
    ]

    const store = new DecisionAuditStore()
    const ep: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a"
    }
    const res = await Effect.runPromise(
      compactConversationWithDecision(
        ep,
        { baseUrl: decisionUrl, model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16", source: "explicit" },
        history,
        {
          focus: "authToken validation",
          keepRecentCount: 2,
          decisionSettings: { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: true },
          store
        }
      )
    )

    expect(res.fallback).toBe(false)
    const combined = res.compactedMessages.map((m) => m.content).join("\n")
    expect(combined).not.toContain("random old weather chatter")
    expect(combined).toContain("Always keep USD cents integer.")
    expect(combined).toContain("CRITICAL INVARIANT: authToken must start with oa_")
    expect(combined).toContain("Most recent user turn")
    expect(store.getReceipts().some((r) => r.kind === "compaction")).toBe(true)
  })

  it("injects scoped parent evidence briefing into subagent system prompt after dynamic boundary", () => {
    const prompt = buildSubagentSystemPrompt({
      subagentType: "explore",
      description: "Inspect auth module",
      cwd: "/repo",
      endpoint: {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8090/v1",
        model: "local/pq4a"
      },
      mode: "local",
      tools: [],
      evidenceBriefing: "### Preloaded File: src/auth.ts\n1: export const ok = true"
    })
    const [staticPart, dynamicPart] = prompt.split(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(staticPart).not.toContain("<parent_evidence_briefing>")
    expect(dynamicPart).toContain("<parent_evidence_briefing>")
    expect(dynamicPart).toContain("src/auth.ts")
  })

  it("preserves tool_use/tool_result pairing invariants across Decision-8B compaction and runs proactive + reactive 413 compaction (#14747)", async () => {
    // 1. Direct invariant repair strips orphaned tool results and unmatched toolCalls
    const repaired = repairToolPairInvariants([
      { role: "tool", toolCallId: "orphan_1", toolName: "read", content: "orphan" },
      {
        role: "assistant",
        content: "Checking",
        toolCalls: [
          { id: "c1", name: "read", arguments: "{}" },
          { id: "c2", name: "read", arguments: "{}" }
        ]
      },
      { role: "tool", toolCallId: "c1", toolName: "read", content: "ok" },
      { role: "user", content: "next" }
    ])
    expect(repaired.map((m) => m.role)).toEqual(["assistant", "tool", "user"])
    expect(repaired[0]?.toolCalls?.map((t) => t.id)).toEqual(["c1"])

    // 2. Decision-8B scoring assistant=0 and tool=3 keeps the whole pair together (no orphaned tool!)
    const makeScore = (score: number) => ({
      type: "score",
      score,
      confidence: 0.9,
      legend: { "0": "omit", "1": "one_line", "2": "key_facts", "3": "keep_verbatim" },
      probabilities: { "0": 0.1, "1": 0.1, "2": 0.1, "3": 0.7 }
    })
    const decisionUrl = await startMockDecision(() => ({
      chunk_0: makeScore(0.1),
      chunk_1: makeScore(0.2), // assistant(toolCalls) scored omit
      chunk_2: makeScore(2.9) // tool result scored verbatim -> whole group kept!
    }))
    const ep: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4"
    }
    const pairHistory: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "old chatter" },
      {
        role: "assistant",
        content: "reading",
        toolCalls: [{ id: "tc_keep", name: "read", arguments: '{"filePath":"a.ts"}' }]
      },
      { role: "tool", toolCallId: "tc_keep", toolName: "read", content: "important result" },
      { role: "user", content: "recent ask" },
      { role: "assistant", content: "recent answer" }
    ]
    const compacted = await Effect.runPromise(
      compactConversationWithDecision(
        ep,
        { baseUrl: decisionUrl, model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16", source: "explicit" },
        pairHistory,
        {
          focus: "important",
          keepRecentCount: 2,
          decisionSettings: { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: true }
        }
      )
    )
    const toolIdx = compacted.compactedMessages.findIndex((m) => m.role === "tool")
    expect(toolIdx).toBeGreaterThan(0)
    expect(compacted.compactedMessages[toolIdx - 1]?.role).toBe("assistant")
    expect(compacted.compactedMessages[toolIdx - 1]?.toolCalls?.[0]?.id).toBe("tc_keep")

    // 3. Proactive pre-API auto-compaction triggers when history exceeds threshold
    expect(isContextOverflowError({ status: 413, message: "payload too large" })).toBe(true)
    expect(isContextOverflowError({ status: 400, message: "context_length_exceeded" })).toBe(true)
    expect(isContextOverflowError({ status: 400, message: "invalid json" })).toBe(false)

    const isoAuto = makeIsolatedDirs()
    const sessionAuto = new ChatSession(ep, "Static sys", [], "local", undefined, [], isoAuto.cwd, undefined, {
      homeDir: isoAuto.homeDir,
      watchSkills: false,
      enableSubagents: false,
      contextWindowTokens: 400,
      decisionSettings: { enabled: false, layout: "state_sees_no_questions" }
    })
    sessionAuto.applyCompaction({
      compactedMessages: [
        { role: "user", content: "A ".repeat(400) },
        { role: "assistant", content: "B ".repeat(400) },
        { role: "user", content: "C ".repeat(400) },
        { role: "assistant", content: "D ".repeat(400) }
      ],
      summary: "seed",
      beforeMessages: 4,
      afterMessages: 4,
      beforeTokens: 800,
      afterTokens: 800,
      usedModel: false
    })
    const sseOk = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Compacted & answered." }, finish_reason: "stop" }] })}`,
      "data: [DONE]"
    ].join("\n\n")
    const autoEvents = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          sessionAuto.streamTurn("Now summarize", {
            fetchImpl: async () =>
              new Response(`${sseOk}\n`, { status: 200, headers: { "content-type": "text/event-stream" } })
          })
        )
      )
    )
    expect(
      autoEvents.some((e) => e._tag === "SystemOneNotice" && e.component === "auto_compact")
    ).toBe(true)
    expect(autoEvents.some((e) => e._tag === "Done" && e.text === "Compacted & answered.")).toBe(true)

    // 4. Reactive 413 overflow recovery compacts and retries transparently
    const iso413 = makeIsolatedDirs()
    const session413 = new ChatSession(ep, "Static sys", [], "local", undefined, [], iso413.cwd, undefined, {
      homeDir: iso413.homeDir,
      watchSkills: false,
      enableSubagents: false,
      contextWindowTokens: 200_000,
      decisionSettings: { enabled: false, layout: "state_sees_no_questions" }
    })
    session413.applyCompaction({
      compactedMessages: [
        { role: "user", content: "Old huge prompt ".repeat(120) },
        { role: "assistant", content: "Old huge reply ".repeat(120) },
        { role: "user", content: "Another turn ".repeat(80) },
        { role: "assistant", content: "Another reply ".repeat(80) }
      ],
      summary: "seed",
      beforeMessages: 4,
      afterMessages: 4,
      beforeTokens: 1600,
      afterTokens: 1600,
      usedModel: false
    })
    let calls413 = 0
    const events413 = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          session413.streamTurn("Final question", {
            fetchImpl: async () => {
              calls413 += 1
              if (calls413 === 1) {
                return new Response("prompt is too long for context window", { status: 413 })
              }
              return new Response(`${sseOk}\n`, {
                status: 200,
                headers: { "content-type": "text/event-stream" }
              })
            }
          })
        )
      )
    )
    expect(calls413).toBe(2)
    expect(
      events413.some((e) => e._tag === "SystemOneNotice" && e.component === "reactive_compact")
    ).toBe(true)
    expect(events413.some((e) => e._tag === "Done" && e.text === "Compacted & answered.")).toBe(true)
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "never silently hijacks an explicitly chosen cloud model (e.g. Gemini 4 Neon) to local Pylon :18197 in auto mode",
    async () => {
    const pylonOpt: AvailableModelOption = {
      id: "Qwen3.5-0.8B-Q8_0.gguf",
      label: "Qwen3.5-0.8B-Q8_0.gguf",
      provider: "psionic-pylon",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18197/v1",
      status: "live"
    }
    const neonOpt: AvailableModelOption = {
      id: "google/gemini-4-neon",
      label: "Gemini 4 Neon",
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      status: "cloud"
    }
    const neonEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: "google/gemini-4-neon",
      apiKey: "tok_test_neon"
    }

    const calledUrls: Array<string> = []
    const calledModels: Array<string> = []
    const sseOk = [
      'data: {"choices":[{"delta":{"content":"Hi from Neon."}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      "data: [DONE]"
    ].join("\n\n")

    const isoNeon = makeIsolatedDirs()
    const session = new ChatSession(
      neonEndpoint,
      undefined,
      [pylonOpt, neonOpt],
      "auto",
      undefined,
      [],
      isoNeon.cwd,
      undefined,
      {
        homeDir: isoNeon.homeDir,
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: false }
      }
    )

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("go", {
            fetchImpl: async (input, init) => {
              const url =
                typeof input === "string"
                  ? input
                  : input instanceof URL
                    ? input.href
                    : input.url
              calledUrls.push(url)
              const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string }
              calledModels.push(body.model ?? "")
              return new Response(`${sseOk}\n`, {
                status: 200,
                headers: { "content-type": "text/event-stream" }
              })
            }
          })
        )
      )
    )

    expect(calledUrls).toEqual(["https://openagents.com/api/v1/chat/completions"])
    expect(calledModels).toEqual(["google/gemini-4-neon"])
    expect(events.some((e) => e._tag === "Done" && e.text === "Hi from Neon.")).toBe(true)
  })

  it("recognizes Psionic max_seq and related context-overflow errors while rejecting unrelated HTTP 400s", () => {
    expect(
      isContextOverflowError({
        status: 400,
        message: 'openagents returned HTTP 400: {"error":{"message":"Prompt exceeds max_seq"}}'
      })
    ).toBe(true)
    expect(
      isContextOverflowError({
        status: 400,
        message: "request exceeds max_model_len (8192)"
      })
    ).toBe(true)
    expect(
      isContextOverflowError({
        status: 400,
        message: "KV cache full for sequence length 16384"
      })
    ).toBe(true)
    expect(
      isContextOverflowError({
        status: undefined,
        message: 'openagents returned HTTP 400: {"error":{"message":"Prompt exceeds max_seq"}}'
      })
    ).toBe(true)
    expect(isContextOverflowError({ status: 413, message: "Payload Too Large" })).toBe(true)

    // Unrelated 400s MUST NOT trigger compaction
    expect(
      isContextOverflowError({
        status: 400,
        message: 'openagents returned HTTP 400: {"error":{"message":"invalid model id"}}'
      })
    ).toBe(false)
    expect(
      isContextOverflowError({
        status: 500,
        message: "Prompt exceeds max_seq"
      })
    ).toBe(false)
  })

  it("compactForOverflowRecovery preserves atomic tool pairs, strips stale reasoning, and trims workspace instructions on attempt 2", () => {
    const bigSystem = [
      "Core runtime system prompt.",
      "<workspace_instructions>",
      "AGENTS.md rule line. ".repeat(600),
      "</workspace_instructions>",
      "End of system prompt."
    ].join("\n")

    const history: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Clean up untracked directories and verify git status." },
      {
        role: "assistant",
        content: "",
        reasoningContent: "Long earlier reasoning trace ".repeat(200),
        toolCalls: [{ id: "call_1", name: "bash", arguments: '{"command":"git status"}' }]
      },
      { role: "tool", toolCallId: "call_1", toolName: "bash", content: "exit 0\n" + "M file.ts\n".repeat(150) },
      {
        role: "assistant",
        content: "",
        reasoningContent: "More earlier reasoning ".repeat(200),
        toolCalls: [{ id: "call_2", name: "bash", arguments: '{"command":"git log -3"}' }]
      },
      { role: "tool", toolCallId: "call_2", toolName: "bash", content: "exit 0\n" + "commit abc\n".repeat(250) }
    ]

    const pass1 = compactForOverflowRecovery(history, {
      systemContent: bigSystem,
      userPrompt: "Clean up untracked directories and verify git status.",
      attempt: 1
    })
    expect(pass1.afterTokens).toBeLessThan(pass1.beforeTokens)
    // Latest atomic pair (call_2 assistant + tool) MUST remain intact and paired!
    const lastAssistant = pass1.compactedMessages.find((m) => m.role === "assistant")
    const lastTool = pass1.compactedMessages.find((m) => m.role === "tool")
    expect(lastAssistant?.toolCalls?.[0]?.id).toBe("call_2")
    expect(lastAssistant?.reasoningContent).toBeUndefined()
    expect(lastTool?.toolCallId).toBe("call_2")
    expect(lastTool!.content.length).toBeLessThanOrEqual(1_250)

    const pass2 = compactForOverflowRecovery(history, {
      systemContent: bigSystem,
      userPrompt: "Clean up untracked directories and verify git status.",
      attempt: 2
    })
    expect(pass2.trimmedSystem).toBe(true)
    expect(pass2.systemContent.length).toBeLessThan(bigSystem.length)
    expect(pass2.systemContent).toContain("Core runtime system prompt.")
    expect(pass2.afterTokens).toBeLessThan(pass1.afterTokens)

    const trimDirect = trimSystemPromptForOverflow(bigSystem, 4_000)
    expect(trimDirect.trimmed).toBe(true)
    expect(trimDirect.content).not.toContain("AGENTS.md rule line. AGENTS.md rule line.")
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "recovers mid-turn from Psionic DeepSeek HTTP 400 'Prompt exceeds max_seq' without losing tool pairs or crashing",
    async () => {
    const deepseekEp: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: "openagents/psionic-deepseek-v41-1214",
      apiKey: "tok_test"
    }

    // Create a single deterministic tool that returns ~2.4 KB per call
    const fakeBashTool = {
      name: "bash",
      description: "Run shell command",
      origin: "builtin" as const,
      parameters: {
        type: "object" as const,
        properties: { command: { type: "string" as const, description: "cmd" } },
        required: ["command"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => false,
      summarizeArgs: (raw: string) => raw.slice(0, 40),
      executeRaw: (raw: string) =>
        Effect.succeed({
          ok: true,
          preview: "exit 0",
          content: `exit 0 (${raw})\n${"line output payload from git command ".repeat(65)}`
        })
    }

    const hugeSystem = [
      "You are Psionic Code.",
      "<workspace_instructions>",
      "Repository convention details. ".repeat(500),
      "</workspace_instructions>"
    ].join("\n")

    const isoDeepseek = makeIsolatedDirs()
    const session = new ChatSession(
      deepseekEp,
      hugeSystem,
      [],
      "cloud",
      undefined,
      [fakeBashTool],
      isoDeepseek.cwd,
      undefined,
      {
        homeDir: isoDeepseek.homeDir,
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: false }
      }
    )

    let requestCount = 0
    let maxSeqRejects = 0
    let toolStepsIssued = 0
    const MAX_ALLOWED_BODY_CHARS = 16_500

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Clean main branch and verify git status.", {
            fetchImpl: async (_input, init) => {
              requestCount += 1
              const rawBody = String(init?.body ?? "{}")
              const parsed = JSON.parse(rawBody) as {
                readonly messages: ReadonlyArray<{
                  readonly role: string
                  readonly tool_calls?: ReadonlyArray<{ readonly id: string }>
                  readonly tool_call_id?: string
                }>
              }

              // Enforce strict tool_use / tool_result pairing on EVERY request
              for (let i = 0; i < parsed.messages.length; i += 1) {
                const m = parsed.messages[i]!
                if (m.role === "tool") {
                  const prev = parsed.messages[i - 1]
                  const hasAssistantOwner =
                    (prev?.role === "assistant" &&
                      Boolean(prev.tool_calls?.some((tc) => tc.id === m.tool_call_id))) ||
                    prev?.role === "tool"
                  expect(hasAssistantOwner).toBe(true)
                }
              }

              // Simulate Psionic DeepSeek TPU server rejecting prompts exceeding max_seq
              if (rawBody.length > MAX_ALLOWED_BODY_CHARS) {
                maxSeqRejects += 1
                return new Response(
                  JSON.stringify({ error: { message: "Prompt exceeds max_seq" } }),
                  { status: 400, headers: { "content-type": "application/json" } }
                )
              }

              // Issue 5 tool calls before finalizing so history overflows mid-turn
              if (toolStepsIssued < 5) {
                toolStepsIssued += 1
                const sseTool = [
                  `data: {"choices":[{"delta":{"reasoning_content":"Thinking through step ${toolStepsIssued} ${"detail ".repeat(40)}","tool_calls":[{"index":0,"id":"call_ds_${toolStepsIssued}","type":"function","function":{"name":"bash","arguments":"{\\"command\\":\\"git status --step=${toolStepsIssued}\\"}"}}]}}]}`,
                  'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
                  "data: [DONE]"
                ].join("\n\n")
                return new Response(`${sseTool}\n`, {
                  status: 200,
                  headers: { "content-type": "text/event-stream" }
                })
              }

              const sseDone = [
                'data: {"choices":[{"delta":{"content":"Main branch is clean and verified after max_seq recovery."}}]}',
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
                "data: [DONE]"
              ].join("\n\n")
              return new Response(`${sseDone}\n`, {
                status: 200,
                headers: { "content-type": "text/event-stream" }
              })
            }
          })
        )
      )
    )

    expect(maxSeqRejects).toBeGreaterThanOrEqual(1)
    expect(toolStepsIssued).toBe(5)
    expect(requestCount).toBeGreaterThanOrEqual(7)
    expect(
      events.some((e) => e._tag === "SystemOneNotice" && e.component === "reactive_compact")
    ).toBe(true)
    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag === "Done" && done.text).toBe(
      "Main branch is clean and verified after max_seq recovery."
    )
  })

  it("reads max_ctx from psionic-pq4a /props and /health and propagates contextLimit on fast-path", async () => {
    // 1. /props advertises max_ctx directly
    const propsDirect = await probePsionicServerProps(
      8093,
      async (input) => {
        const url = String(input)
        if (url.endsWith("/props")) {
          return new Response(
            JSON.stringify({
              ok: true,
              model_id: "qwen4-35b-a3b",
              active_lora_path: "/models/pq4a/adapter_v24.gguf",
              max_ctx: 32_768
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      },
      500
    )
    expect(propsDirect?.contextWindowTokens).toBe(32_768)

    // 2. /props omits context size -> falls back to /health max_ctx
    const propsFromHealth = await probePsionicServerProps(
      8093,
      async (input) => {
        const url = String(input)
        if (url.endsWith("/props")) {
          return new Response(
            JSON.stringify({
              ok: true,
              model_id: "qwen4-35b-a3b",
              active_lora_path: "/models/pq4a/adapter_v24.gguf"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.endsWith("/health")) {
          return new Response(
            JSON.stringify({
              status: "ok",
              backend: "psionic-cuda",
              max_ctx: 16_384,
              model: "qwen4-35b-a3b"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      },
      500
    )
    expect(propsFromHealth?.contextWindowTokens).toBe(16_384)

    // 3. resolveChatEndpoint fast-path preserves contextLimit on psionic-pq4a
    const isoFast = makeIsolatedDirs()
    const fastEndpoint = await Effect.runPromise(
      resolveChatEndpoint({
        mode: "local",
        model: "local/pq4a",
        env: {},
        homeDir: isoFast.homeDir,
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.endsWith("/props")) {
            return new Response(
              JSON.stringify({
                ok: true,
                active_lora_path: "/models/pq4a/v24.gguf",
                max_ctx: 24_576
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("not found", { status: 404 })
        }
      })
    )
    expect(fastEndpoint.provider).toBe("psionic-pq4a")
    expect(fastEndpoint.contextLimit).toBe(24_576)
  })

  it("recovers psionic-pq4a HTTP 400 'prompt exceeds max_ctx' across >3 overflow rounds without re-bloating session.history", async () => {
    expect(
      isContextOverflowError({
        status: 400,
        message:
          'psionic-pq4a returned HTTP 400: {"error":{"message":"prompt exceeds max_ctx","type":"invalid_request_error"}}'
      })
    ).toBe(true)
    expect(
      isContextOverflowError({
        status: 400,
        message: 'psionic-pq4a returned HTTP 400: {"error":{"message":"max_ctx limit hit"}}'
      })
    ).toBe(true)
    expect(parseExplicitContextLimitFromError("prompt exceeds max_ctx=16384")).toBe(16_384)

    // Verify compactForOverflowRecovery truncates huge tool arguments, invoked_skills, and collapses tails on attempt 3
    const hugeArgs = JSON.stringify({ filePath: "big.ts", content: "x".repeat(25_000) })
    const overflowHistory: ReadonlyArray<ChatMessage> = [
      { role: "user", content: `<invoked_skills>${"skill ".repeat(2_000)}</invoked_skills>\nFix everything` },
      {
        role: "assistant",
        content: "Writing huge file",
        toolCalls: [
          { id: "c_big_1", name: "write", arguments: hugeArgs },
          { id: "c_big_2", name: "bash", arguments: '{"command":"ls -la"}' }
        ]
      },
      { role: "tool", toolCallId: "c_big_1", toolName: "write", content: "wrote ".repeat(1_000) },
      { role: "tool", toolCallId: "c_big_2", toolName: "bash", content: "output ".repeat(1_000) }
    ]
    const rec2 = compactForOverflowRecovery(overflowHistory, {
      systemContent: `Core sys\n<workspace_instructions>${"W".repeat(8_000)}</workspace_instructions>`,
      userPrompt: "Fix everything",
      attempt: 2
    })
    const rec3 = compactForOverflowRecovery(overflowHistory, {
      systemContent: rec2.systemContent,
      userPrompt: "Fix everything",
      attempt: 3
    })
    expect(rec2.afterTokens).toBeLessThan(rec2.beforeTokens)
    expect(rec3.afterTokens).toBeLessThan(rec2.afterTokens)
    expect(rec3.compactedMessages.length).toBe(1)
    expect(rec3.compactedMessages[0]?.role).toBe("user")

    // Live ChatSession multi-round test: force 5 separate rounds to hit HTTP 400 prompt exceeds max_ctx
    const pq4aEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const fakeBashTool = {
      name: "bash",
      description: "Run shell command",
      origin: "builtin" as const,
      parameters: {
        type: "object" as const,
        properties: { command: { type: "string" as const, description: "cmd" } },
        required: ["command"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => false,
      summarizeArgs: (raw: string) => raw,
      executeRaw: (raw: string) =>
        Effect.succeed({
          content: `cmd=${raw}\n${"log line with package metadata and paths ".repeat(160)}`,
          preview: "ok",
          ok: true
        })
    }
    const isoPq4a = makeIsolatedDirs()
    const session = new ChatSession(
      pq4aEndpoint,
      `System instructions\n<workspace_instructions>${"rule ".repeat(900)}</workspace_instructions>`,
      [],
      "local",
      undefined,
      [fakeBashTool],
      isoPq4a.cwd,
      undefined,
      {
        homeDir: isoPq4a.homeDir,
        watchSkills: false,
        enableSubagents: false,
        permissionMode: "bypassPermissions",
        contextWindowTokens: 65_536,
        midTurnCompaction: { enabled: false },
        decisionSettings: { enabled: false, layout: "state_sees_no_questions" }
      }
    )

    let maxCtxRejects = 0
    let toolStepsIssued = 0
    const MAX_PQ4A_BODY_CHARS = 7_500

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Inspect local packages and check version discrepancy.", {
            fetchImpl: async (_input, init) => {
              const rawBody = String(init?.body ?? "{}")
              if (rawBody.length > MAX_PQ4A_BODY_CHARS) {
                maxCtxRejects += 1
                return new Response(
                  JSON.stringify({
                    error: { message: "prompt exceeds max_ctx", type: "invalid_request_error" }
                  }),
                  { status: 400, headers: { "content-type": "application/json" } }
                )
              }

              if (toolStepsIssued < 6) {
                toolStepsIssued += 1
                const sseTool = [
                  `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_pq4a_${toolStepsIssued}","type":"function","function":{"name":"bash","arguments":"{\\"command\\":\\"ls -la /step/${toolStepsIssued}\\"}"}}]}}]}`,
                  'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
                  "data: [DONE]"
                ].join("\n\n")
                return new Response(`${sseTool}\n`, {
                  status: 200,
                  headers: { "content-type": "text/event-stream" }
                })
              }

              const sseDone = [
                'data: {"choices":[{"delta":{"content":"Recovered across all max_ctx overflows."}}]}',
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
                "data: [DONE]"
              ].join("\n\n")
              return new Response(`${sseDone}\n`, {
                status: 200,
                headers: { "content-type": "text/event-stream" }
              })
            }
          })
        )
      )
    )

    // Previously died on the 4th overflow in a single turn! Now recovers cleanly across >= 4 overflows.
    expect(maxCtxRejects).toBeGreaterThanOrEqual(4)
    expect(toolStepsIssued).toBe(6)
    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag === "Done" && done.text).toBe("Recovered across all max_ctx overflows.")
    // Committed history must NOT have re-appended stale pre-compaction newHistoryEntries!
    expect(session.getHistory().length).toBeLessThanOrEqual(6)
  })
})
