import http from "node:http"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  compactConversationWithDecision,
  isContextOverflowError,
  repairToolPairInvariants
} from "../src/chat/compaction.ts"
import { DecisionAuditStore } from "../src/chat/decisionGate.ts"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { buildSubagentSystemPrompt } from "../src/chat/subagent.ts"
import { detectSecretsOrPii, routeTaskExecution } from "../src/systemone/router.ts"

const servers: Array<http.Server> = []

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
  while (servers.length > 0) {
    const s = servers.pop()
    if (s) await new Promise<void>((r) => s.close(() => r()))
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
    const session = new ChatSession(cloudEp, undefined, [], "auto", undefined, [], process.cwd(), undefined, {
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

  it("reroutes secrets_or_pii to local Psionic endpoint when available and routes by effective cost in auto mode", async () => {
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
        undefined,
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
        undefined,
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
        undefined,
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
        { focus: "authToken validation", keepRecentCount: 2, store }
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
        { focus: "important", keepRecentCount: 2 }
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

    const sessionAuto = new ChatSession(ep, "Static sys", [], "local", undefined, [], "/tmp", undefined, {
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
    const session413 = new ChatSession(ep, "Static sys", [], "local", undefined, [], "/tmp", undefined, {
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

  it("never silently hijacks an explicitly chosen cloud model (e.g. Gemini 4 Neon) to local Pylon :18197 in auto mode", async () => {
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

    const session = new ChatSession(
      neonEndpoint,
      undefined,
      [pylonOpt, neonOpt],
      "auto",
      undefined,
      [],
      process.cwd(),
      undefined,
      { enableSubagents: false, decisionSettings: { enabled: false } }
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
})
