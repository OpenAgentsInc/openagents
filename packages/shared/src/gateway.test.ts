import { describe, expect, it } from "vitest"
import {
  admitTaskBudget,
  computeDiscountBps,
  computeEffectiveGatewayRateMicros,
  computeGatewayBillingReceipt,
  computeModelDiscountPercent,
  createAnthropicSseTranslator,
  createResponsesSseTranslator,
  estimateAnthropicInputTokens,
  evaluateGatewayPriceCeiling,
  filterAndRankGatewayCandidates,
  findGatewayCatalogModel,
  formatUsdMicrosFixed6,
  GATEWAY_MODEL_CATALOG,
  parseGatewayRoutingControls,
  selectStickyExperimentVariant,
  settleTaskBudget,
  stripGatewayRequestFields,
  translateAnthropicMessagesToChat,
  translateChatResponseToAnthropicMessage,
  translateChatResponseToOpenAiResponse,
  translateResponsesToChat,
  type GatewayRoutingCandidate
} from "./gateway.ts"

describe("shared/gateway pricing, rate-lock, and ceilings (GW-02 / GW-04)", () => {
  it("formats exact 6-decimal USD strings from integer micros", () => {
    expect(formatUsdMicrosFixed6(0)).toBe("0.000000")
    expect(formatUsdMicrosFixed6(12_345)).toBe("0.012345")
    expect(formatUsdMicrosFixed6(2_500_000)).toBe("2.500000")
    expect(formatUsdMicrosFixed6(-50)).toBe("0.000000")
  })

  it("enforces never-above-list and rate-lock across pre-first-byte failover", () => {
    expect(computeDiscountBps(2_000_000, 500_000)).toBe(7500)
    expect(computeDiscountBps(2_000_000, 2_000_001)).toBe(-1)
    expect(computeEffectiveGatewayRateMicros(500_000, 2_000_000, 1_800_000)).toBe(500_000)
    expect(computeEffectiveGatewayRateMicros(2_500_000, 2_000_000, 2_100_000)).toBe(2_000_000)
    expect(computeEffectiveGatewayRateMicros(800_000, 2_000_000, 400_000)).toBe(400_000)

    const receipt = computeGatewayBillingReceipt({
      model: "pq4a",
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      admittedInputPerMillionMicros: 21_600,
      admittedOutputPerMillionMicros: 129_600,
      fallbackInputPerMillionMicros: 55_000,
      fallbackOutputPerMillionMicros: 300_000
    })
    // Pricier fallback absorbed by rate-lock: 21.6k + 64.8k = 86.4k micros = $0.086400
    expect(receipt.billed_cost_usd).toBe("0.086400")
    // List: $0.06 + $0.18 = $0.240000 -> saved $0.153600
    expect(receipt.list_cost_usd).toBe("0.240000")
    expect(receipt.saved_usd).toBe("0.153600")

    // Canonical openagents/* IDs, unprefixed IDs, and legacy IDs all resolve cleanly
    expect(findGatewayCatalogModel("openagents/pq4a")?.id).toBe("openagents/pq4a")
    expect(findGatewayCatalogModel("pq4a")?.id).toBe("openagents/pq4a")
    expect(findGatewayCatalogModel("psionic-qwen4")?.id).toBe("openagents/pq4a")
    expect(findGatewayCatalogModel("openagents/pq4a-confidential")?.id).toBe(
      "openagents/pq4a-confidential"
    )
    expect(findGatewayCatalogModel("pq4a-confidential")?.id).toBe("openagents/pq4a-confidential")
    expect(findGatewayCatalogModel("confidential/pq4a")?.id).toBe("openagents/pq4a-confidential")
    expect(findGatewayCatalogModel("confidential/psionic-qwen4")?.id).toBe(
      "openagents/pq4a-confidential"
    )
    expect(findGatewayCatalogModel("openagents/inkling-2-mini-64k")?.id).toBe(
      "openagents/inkling-2-mini-64k"
    )
    expect(findGatewayCatalogModel("inkling-2-mini-64k")?.id).toBe("openagents/inkling-2-mini-64k")
    expect(findGatewayCatalogModel("openagents/psionic-deepseek-v41-1214")?.id).toBe(
      "openagents/psionic-deepseek-v41-1214"
    )
    expect(findGatewayCatalogModel("psionic-deepseek-v41-1214")?.id).toBe(
      "openagents/psionic-deepseek-v41-1214"
    )
    expect(findGatewayCatalogModel("openagents/psionic-deepseek-v41")?.id).toBe(
      "openagents/psionic-deepseek-v41-1214"
    )
    expect(findGatewayCatalogModel("psionic-deepseek-v41")?.id).toBe(
      "openagents/psionic-deepseek-v41-1214"
    )
    expect(findGatewayCatalogModel("deepseek-v4.1-flash-1214")?.id).toBe(
      "openagents/psionic-deepseek-v41-1214"
    )
    expect(findGatewayCatalogModel("deepseek-v4.1-flash-1017")?.id).toBe(
      "openagents/psionic-deepseek-v41-1214"
    )
    expect(findGatewayCatalogModel("openagents/psionic-deepseek-v41-1214")?.contextLength).toBe(
      1_048_576
    )
    expect(
      findGatewayCatalogModel("openagents/psionic-deepseek-v41-1214-confidential")?.contextLength
    ).toBe(131_072)
    const uncensored = findGatewayCatalogModel("openagents/psionic-deepseek-v41-1214-uncensored")
    expect(uncensored?.id).toBe("openagents/psionic-deepseek-v41-1214-uncensored")
    expect(uncensored?.upstreamModel).toBe("deepseek-v4.1-flash-1214")
    expect(uncensored?.contextLength).toBe(1_048_576)
    expect(uncensored?.planes).toEqual([2])
    expect(uncensored?.zdr).toBe(false)
    expect(uncensored?.inputPerMillionMicros).toBe(90_000)
    expect(uncensored?.outputPerMillionMicros).toBe(360_000)
    expect(findGatewayCatalogModel("psionic-deepseek-v41-1214-uncensored")?.id).toBe(
      "openagents/psionic-deepseek-v41-1214-uncensored"
    )
    expect(findGatewayCatalogModel("deepseek-v4.1-flash-1214-uncensored")?.id).toBe(
      "openagents/psionic-deepseek-v41-1214-uncensored"
    )
    expect(findGatewayCatalogModel("benthecarman/DeepSeek-V4.1-Flash-1214-uncensored")?.id).toBe(
      "openagents/psionic-deepseek-v41-1214-uncensored"
    )
  })

  it("enforces Plane-0 local / BYOK zero-charge receipts", () => {
    const receipt = computeGatewayBillingReceipt({
      model: "confidential/psionic-qwen4",
      inputTokens: 500_000,
      outputTokens: 250_000,
      zeroCharge: true
    })
    expect(receipt.billed_cost_usd).toBe("0.000000")
    expect(receipt.billed_cost_usd_micros).toBe(0)
    expect(receipt.saved_usd_micros).toBe(receipt.list_cost_usd_micros)
  })

  it("ensures every catalog entry satisfies never-above-list", () => {
    for (const m of GATEWAY_MODEL_CATALOG) {
      expect(m.inputPerMillionMicros).toBeLessThanOrEqual(m.referenceInputPerMillionMicros)
      expect(m.outputPerMillionMicros).toBeLessThanOrEqual(m.referenceOutputPerMillionMicros)
      expect(computeModelDiscountPercent(m)).toBeGreaterThanOrEqual(0)
    }
  })

  it("evaluates input and output price ceilings independently", () => {
    expect(
      evaluateGatewayPriceCeiling({
        listInputPerMillionMicros: 2_000_000,
        listOutputPerMillionMicros: 8_000_000,
        offerInputPerMillionMicros: 1_000_000,
        offerOutputPerMillionMicros: 4_000_000,
        ceiling: { minDiscountPercent: 50 }
      })
    ).toBe(true)

    expect(
      evaluateGatewayPriceCeiling({
        listInputPerMillionMicros: 2_000_000,
        listOutputPerMillionMicros: 8_000_000,
        offerInputPerMillionMicros: 1_000_000,
        offerOutputPerMillionMicros: 4_500_000,
        ceiling: { minDiscountPercent: 50 }
      })
    ).toBe(false)
  })
})

describe("shared/gateway declarative routing controls & filtering (GW-04)", () => {
  const qwen = findGatewayCatalogModel("psionic-qwen4")!
  const candidates: ReadonlyArray<GatewayRoutingCandidate> = [
    {
      id: "plane0-local",
      plane: 0,
      atLevel: 4,
      zdrCapable: true,
      inputPerMillionMicros: 0,
      outputPerMillionMicros: 0,
      estimatedTtftMs: 45,
      estimatedTps: 60,
      reliabilityScore: 0.99,
      quantizations: ["q4_k_m"],
      promptCacheVerified: true
    },
    {
      id: "plane1-tee",
      plane: 1,
      atLevel: 4,
      zdrCapable: true,
      inputPerMillionMicros: 500_000,
      outputPerMillionMicros: 2_000_000,
      estimatedTtftMs: 120,
      estimatedTps: 180,
      reliabilityScore: 0.98,
      quantizations: ["bf16", "fp8"],
      promptCacheVerified: true
    },
    {
      id: "plane2-tpu",
      plane: 2,
      atLevel: 1,
      zdrCapable: false,
      inputPerMillionMicros: 350_000,
      outputPerMillionMicros: 1_400_000,
      estimatedTtftMs: 35,
      estimatedTps: 310,
      reliabilityScore: 0.99,
      quantizations: ["bf16"],
      promptCacheVerified: true
    }
  ]

  it("parses, validates, and strips gateway-only fields", () => {
    const parsed = parseGatewayRoutingControls({
      body: {
        model: "psionic-qwen4",
        messages: [],
        ranking: "tps",
        zdr: true,
        min_discount_percent: 60,
        provider: { quantizations: ["bfloat16", "fp8"] }
      },
      headers: {
        "x-oa-prompt-cache-session": "sess_123",
        "x-oa-stream-receipt": "1",
        "x-oa-task-budget": "tb_1"
      },
      keyPromptCacheMode: "require",
      keyWhiteLabel: true
    })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.ranking).toBe("throughput")
      expect(parsed.value.zdr).toBe(true)
      expect(parsed.value.quantizations).toEqual(["bf16", "fp8"])
      expect(parsed.value.promptCacheMode).toBe("require")
      expect(parsed.value.promptCacheSession).toBe("sess_123")
      expect(parsed.value.whiteLabel).toBe(true)
    }

    const stripped = stripGatewayRequestFields({
      model: "psionic-qwen4",
      messages: [],
      ranking: "speed",
      zdr: true,
      min_discount_percent: 40,
      provider: { quantizations: ["bf16"] }
    })
    expect(Object.keys(stripped)).toEqual(["model", "messages"])
  })

  it("enforces ZDR (AtLevel 4), verified quantizations, price ceilings, and ranking", () => {
    const zdrControls = parseGatewayRoutingControls({
      body: { zdr: true, ranking: "throughput", provider: { quantizations: ["bf16"] } },
      headers: {}
    })
    expect(zdrControls.ok).toBe(true)
    if (!zdrControls.ok) return
    const res = filterAndRankGatewayCandidates({
      model: qwen,
      candidates,
      controls: zdrControls.value
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.ranked.map((c) => c.id)).toEqual(["plane1-tee"])
    }

    const badQuant = parseGatewayRoutingControls({
      body: { provider: { quantizations: ["int4"] } },
      headers: {}
    })
    expect(badQuant.ok).toBe(true)
    if (!badQuant.ok) return
    const qRes = filterAndRankGatewayCandidates({
      model: qwen,
      candidates,
      controls: badQuant.value
    })
    expect(qRes.ok).toBe(false)
    if (!qRes.ok) {
      expect(qRes.status).toBe(400)
      expect(qRes.code).toBe("no_capable_providers_available")
    }

    const localFirst = parseGatewayRoutingControls({
      body: { ranking: "local_first" },
      headers: {}
    })
    expect(localFirst.ok).toBe(true)
    if (!localFirst.ok) return
    const lfRes = filterAndRankGatewayCandidates({
      model: qwen,
      candidates,
      controls: localFirst.value
    })
    expect(lfRes.ok).toBe(true)
    if (lfRes.ok) {
      expect(lfRes.ranked[0]?.id).toBe("plane0-local")
    }
  })
})

describe("shared/gateway Anthropic Messages & OpenAI Responses bridges (GW-01)", () => {
  it("translates Anthropic Messages requests, buffered replies, and SSE streams", () => {
    const chatReq = translateAnthropicMessagesToChat({
      model: "psionic-qwen4",
      system: [{ type: "text", text: "Be concise." }],
      max_tokens: 256,
      stream: true,
      tools: [
        {
          name: "read_file",
          description: "Read a file",
          input_schema: { type: "object", properties: { path: { type: "string" } } }
        }
      ],
      messages: [
        { role: "user", content: [{ type: "text", text: "Check README" }] },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "README.md" } }]
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }]
        }
      ]
    })
    expect(chatReq["stream_options"]).toEqual({ include_usage: true })
    expect((chatReq["messages"] as Array<Record<string, unknown>>).map((m) => m["role"])).toEqual([
      "system",
      "user",
      "assistant",
      "tool"
    ])
    expect(estimateAnthropicInputTokens({ messages: [{ role: "user", content: "Hello world" }] })).toBeGreaterThan(0)

    const billing = computeGatewayBillingReceipt({
      model: "psionic-qwen4",
      inputTokens: 1000,
      outputTokens: 200
    })
    const msg = translateChatResponseToAnthropicMessage({
      chatJson: {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              reasoning_content: "Let me check",
              content: "Reading file.",
              tool_calls: [
                { id: "call_1", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.ts\"}" } }
              ]
            }
          }
        ],
        usage: { prompt_tokens: 1000, completion_tokens: 200 }
      },
      requestedModel: "psionic-qwen4",
      requestId: "req_abc",
      billing
    })
    expect(msg["type"]).toBe("message")
    expect(msg["stop_reason"]).toBe("tool_use")
    expect((msg["content"] as Array<Record<string, unknown>>).map((b) => b["type"])).toEqual([
      "thinking",
      "text",
      "tool_use"
    ])
    expect(msg["billing"]).toEqual(billing)

    // White-label strips billing
    const wlMsg = translateChatResponseToAnthropicMessage({
      chatJson: { choices: [{ finish_reason: "stop", message: { content: "Hi" } }], usage: {} },
      requestedModel: "psionic-qwen4",
      requestId: "req_wl",
      billing,
      whiteLabel: true
    })
    expect(wlMsg["billing"]).toBeUndefined()
    expect(wlMsg["request_id"]).toBe("req_wl")

    // SSE stream translation
    const sse = createAnthropicSseTranslator({ requestedModel: "psionic-qwen4", requestId: "req_s1" })
    const f1 = sse.pushChatSseLine(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello" }, finish_reason: null }] })}`
    )
    const f2 = sse.pushChatSseLine(
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}`
    )
    const end = sse.finish(billing)
    expect(f1.some((s) => s.includes("event: message_start"))).toBe(true)
    expect(f1.some((s) => s.includes("text_delta"))).toBe(true)
    expect(f2).toEqual([])
    expect(end.some((s) => s.includes("event: message_delta") && s.includes("billed_cost_usd"))).toBe(true)
    expect(end.some((s) => s.includes("event: message_stop"))).toBe(true)
  })

  it("translates Claude Code streaming tool_use (single, incremental, parallel, zero-arg), thinking blocks, system hoisting, and tool_reference results", () => {
    // 1. Pre-assistant role:"system" message inside messages[] is hoisted into leading system prompt
    const req = translateAnthropicMessagesToChat({
      model: "openagents/pq4a-confidential",
      system: [{ type: "text", text: "Base system prompt." }],
      max_tokens: 4096,
      stream: true,
      tools: [
        {
          name: "Bash",
          description: "Run shell commands",
          input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] }
        },
        {
          // Anthropic server-only built-in declaration without input_schema must be skipped
          type: "advisor_20260301",
          name: "advisor"
        }
      ],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "<system-reminder>Repo rules</system-reminder>" },
            { type: "text", text: "Run echo hi" }
          ]
        },
        {
          role: "system",
          content: [{ type: "text", text: "# Environment\nPlatform: darwin" }]
        },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Need to run Bash" },
            { type: "tool_use", id: "call_1", name: "Bash", input: { command: "echo hi" } }
          ]
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_1",
              content: [{ type: "tool_reference", tool_name: "Bash" }]
            },
            {
              type: "tool_result",
              tool_use_id: "call_2",
              is_error: true,
              content: "command not found"
            }
          ]
        },
        {
          role: "system",
          content: "Late reminder"
        }
      ]
    })
    const msgs = req["messages"] as Array<Record<string, unknown>>
    expect(msgs.map((m) => m["role"])).toEqual(["system", "user", "assistant", "tool", "tool", "user"])
    expect(String(msgs[0]?.["content"])).toContain("Base system prompt.")
    expect(String(msgs[0]?.["content"])).toContain("# Environment")
    expect(msgs[1]?.["content"]).toBe("<system-reminder>Repo rules</system-reminder>\n\nRun echo hi")
    expect(msgs[3]?.["content"]).toBe("[Loaded tool: Bash]")
    expect(msgs[4]?.["content"]).toBe("Error: command not found")
    expect(String(msgs[5]?.["content"])).toContain("Late reminder")
    const translatedTools = req["tools"] as Array<Record<string, unknown>>
    expect(translatedTools.length).toBe(1)
    expect((translatedTools[0]?.["function"] as Record<string, unknown>)["name"]).toBe("Bash")

    // 2. Streaming SSE: thinking -> text -> incremental tool_use + parallel zero-arg tool_use
    const sse = createAnthropicSseTranslator({
      requestedModel: "openagents/pq4a-confidential",
      requestId: "req_cc_1"
    })
    const events: Array<string> = []
    events.push(
      ...sse.pushChatSseLine(
        `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", reasoning_content: "Planning..." }, finish_reason: null }] })}`
      )
    )
    events.push(
      ...sse.pushChatSseLine(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Running command." }, finish_reason: null }] })}`
      )
    )
    events.push(
      ...sse.pushChatSseLine(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "call_100_0", type: "function", function: { name: "Bash", arguments: "{\"command\":" } }
                ]
              },
              finish_reason: null
            }
          ]
        })}`
      )
    )
    events.push(
      ...sse.pushChatSseLine(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, function: { arguments: " \"echo hi\"}" } },
                  { index: 1, id: "call_100_1", type: "function", function: { name: "ListAgents", arguments: "" } }
                ]
              },
              finish_reason: null
            }
          ]
        })}`
      )
    )
    events.push(
      ...sse.pushChatSseLine(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 500,
            completion_tokens: 40,
            prompt_tokens_details: { cached_tokens: 450 }
          }
        })}`
      )
    )
    events.push(...sse.finish())

    const parsedEvents = events.map((raw) => {
      const dataLine = raw
        .split("\n")
        .find((l) => l.startsWith("data: "))
      return JSON.parse((dataLine ?? "data: {}").slice(6)) as Record<string, unknown>
    })

    // Strict sequential blocks: 0=thinking, 1=text, 2=Bash tool_use, 3=ListAgents tool_use
    const starts = parsedEvents.filter((e) => e["type"] === "content_block_start")
    expect(starts.map((e) => [e["index"], (e["content_block"] as Record<string, unknown>)["type"]])).toEqual([
      [0, "thinking"],
      [1, "text"],
      [2, "tool_use"],
      [3, "tool_use"]
    ])
    const stops = parsedEvents.filter((e) => e["type"] === "content_block_stop")
    expect(stops.map((e) => e["index"])).toEqual([0, 1, 2, 3])

    // Bash tool_use streamed incremental input_json_delta chunks
    const bashDeltas = parsedEvents
      .filter(
        (e) =>
          e["type"] === "content_block_delta" &&
          e["index"] === 2 &&
          (e["delta"] as Record<string, unknown>)["type"] === "input_json_delta"
      )
      .map((e) => String((e["delta"] as Record<string, unknown>)["partial_json"]))
      .join("")
    expect(JSON.parse(bashDeltas)).toEqual({ command: "echo hi" })

    // Zero-arg parallel tool_use emits valid "{}" input_json_delta
    const listDeltas = parsedEvents
      .filter(
        (e) =>
          e["type"] === "content_block_delta" &&
          e["index"] === 3 &&
          (e["delta"] as Record<string, unknown>)["type"] === "input_json_delta"
      )
      .map((e) => String((e["delta"] as Record<string, unknown>)["partial_json"]))
      .join("")
    expect(JSON.parse(listDeltas)).toEqual({})

    // Even when upstream sent finish_reason="stop", stop_reason is forced to "tool_use"
    const msgDelta = parsedEvents.find((e) => e["type"] === "message_delta")
    expect((msgDelta?.["delta"] as Record<string, unknown>)?.["stop_reason"]).toBe("tool_use")
    expect((msgDelta?.["usage"] as Record<string, unknown>)?.["cache_read_input_tokens"]).toBe(450)
  })

  it("translates OpenAI Responses requests, buffered replies, and SSE streams", () => {
    const chatReq = translateResponsesToChat({
      model: "psionic-qwen4",
      instructions: "System prompt",
      input: "Say hi",
      max_output_tokens: 128,
      stream: true
    })
    expect((chatReq["messages"] as Array<Record<string, unknown>>).length).toBe(2)
    expect(chatReq["max_tokens"]).toBe(128)

    const billing = computeGatewayBillingReceipt({
      model: "psionic-qwen4",
      inputTokens: 20,
      outputTokens: 10
    })
    const resp = translateChatResponseToOpenAiResponse({
      chatJson: {
        choices: [{ finish_reason: "stop", message: { content: "Hi!" } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 }
      },
      requestedModel: "psionic-qwen4",
      requestId: "req_r1",
      billing
    })
    expect(resp["object"]).toBe("response")
    expect(resp["output_text"]).toBe("Hi!")
    expect(resp["billing"]).toEqual(billing)

    const sse = createResponsesSseTranslator({ requestedModel: "psionic-qwen4", requestId: "req_r2" })
    const f1 = sse.pushChatSseLine(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi!" }, finish_reason: null }] })}`
    )
    const end = sse.finish(billing)
    expect(f1.some((s) => s.includes("event: response.output_text.delta"))).toBe(true)
    expect(end.some((s) => s.includes("event: response.completed") && s.includes("billed_cost_usd"))).toBe(true)
  })
})

describe("shared/gateway task budgets & sticky A/B experiments (GW-07)", () => {
  it("conserves per-task budgets and buckets experiments deterministically", () => {
    expect(
      admitTaskBudget({ capMicros: 1000, spentMicros: 400, reservedMicros: 300, estMicros: 300, isClosed: false })
    ).toBe("allow")
    expect(
      admitTaskBudget({ capMicros: 1000, spentMicros: 400, reservedMicros: 300, estMicros: 301, isClosed: false })
    ).toBe("deny_cap")
    expect(
      admitTaskBudget({ capMicros: 1000, spentMicros: 0, reservedMicros: 0, estMicros: 1, isClosed: true })
    ).toBe("deny_cap")

    const settled = settleTaskBudget({
      capMicros: 1000,
      spentMicros: 200,
      reservedMicros: 300,
      holdMicros: 300,
      actualMicros: 250
    })
    expect(settled).toEqual({
      ok: true,
      newSpentMicros: 450,
      newReservedMicros: 0,
      remainingMicros: 550
    })

    const variants = [
      { name: "control", weight: 50, model: "google/gemini-4-neon" },
      { name: "qwen4_cartridge", weight: 50, model: "psionic-qwen4", cartridgeId: "terse-coding-v1" }
    ]
    const v1 = selectStickyExperimentVariant("exp_coding_v1", "user_42", variants)
    const v2 = selectStickyExperimentVariant("exp_coding_v1", "user_42", variants)
    expect(v1).not.toBeNull()
    expect(v1?.name).toBe(v2?.name)
  })

  it("locks Gemini Helium, Neon, and Carbon at Google GA Standard Paid Tier rates and handles Vertex vs OpenAI reasoning_tokens across translators", () => {
    const helium = findGatewayCatalogModel("google/gemini-helium")
    expect(helium?.id).toBe("google/gemini-helium")
    expect(helium?.inputPerMillionMicros).toBe(1_500_000)
    expect(helium?.outputPerMillionMicros).toBe(7_500_000)
    expect(helium?.cacheReadPerMillionMicros).toBe(75_000)
    expect(helium?.referenceInputPerMillionMicros).toBe(1_500_000)
    expect(helium?.referenceOutputPerMillionMicros).toBe(7_500_000)
    expect(computeModelDiscountPercent(helium!)).toBe(0)

    const neon = findGatewayCatalogModel("google/gemini-4-neon")
    expect(neon?.inputPerMillionMicros).toBe(3_000_000)
    expect(neon?.outputPerMillionMicros).toBe(15_000_000)
    expect(neon?.cacheReadPerMillionMicros).toBe(150_000)

    const carbon = findGatewayCatalogModel("google/gemini-4-carbon")
    expect(carbon?.inputPerMillionMicros).toBe(4_000_000)
    expect(carbon?.outputPerMillionMicros).toBe(20_000_000)
    expect(carbon?.cacheReadPerMillionMicros).toBe(200_000)

    expect(findGatewayCatalogModel("google/gemini-3.8-flash")).toBeNull()
    expect(findGatewayCatalogModel("google/gemini-4-hydrogen")).toBeNull()

    // Vertex OpenAPI excluded-reasoning: completion_tokens=5, reasoning_tokens=127, total_tokens=181 -> output=132
    const vertexAnthropic = translateChatResponseToAnthropicMessage({
      chatJson: {
        choices: [{ finish_reason: "stop", message: { content: "1591" } }],
        usage: {
          prompt_tokens: 49,
          completion_tokens: 5,
          completion_tokens_details: { reasoning_tokens: 127 },
          total_tokens: 181
        }
      },
      requestedModel: "google/gemini-helium",
      requestId: "req_vertex_anth"
    })
    expect(vertexAnthropic["usage"]).toEqual({ input_tokens: 49, output_tokens: 132 })

    // OpenAI included-reasoning: completion_tokens=150, reasoning_tokens=120, total_tokens=250 -> output=150
    const openaiResponses = translateChatResponseToOpenAiResponse({
      chatJson: {
        choices: [{ finish_reason: "stop", message: { content: "ok" } }],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 150,
          completion_tokens_details: { reasoning_tokens: 120 },
          total_tokens: 250
        }
      },
      requestedModel: "openai/gpt-5.4",
      requestId: "req_openai_resp"
    })
    expect(openaiResponses["usage"]).toEqual({
      input_tokens: 100,
      output_tokens: 150,
      total_tokens: 250
    })

    const sse = createResponsesSseTranslator({
      requestedModel: "google/gemini-helium",
      requestId: "req_vertex_sse"
    })
    sse.pushChatSseLine(
      `data: ${JSON.stringify({
        choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 50,
          completion_tokens: 8,
          completion_tokens_details: { reasoning_tokens: 31 },
          total_tokens: 89
        }
      })}`
    )
    expect(sse.getUsage()).toEqual({
      inputTokens: 50,
      outputTokens: 39,
      cachedInputTokens: 0
    })
  })
})
