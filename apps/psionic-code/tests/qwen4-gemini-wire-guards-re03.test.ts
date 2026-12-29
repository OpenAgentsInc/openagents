import http from "node:http"
import type { AddressInfo } from "node:net"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  QWEN4_DEFAULT_ANSWER_ROOM_TOKENS,
  QWEN4_MIN_THINKING_BUDGET_TOKENS,
  QWEN4_NATIVE_EFFORT_TIERS,
  QWEN4_NON_THINKING_MAX_TOKENS,
  clampQwen4NativeReasoningEffort,
  clampQwen4ThinkingBudget,
  legalizeLocalOpenAiToolArgumentsJson,
  normalizeLocalQwen4WireRequest,
  sanitizeLocalOpenAiWireMessages,
  sanitizeQwen4ToolChoiceForThinking
} from "../src/chat/localPsionic.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_HELIUM_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  isVisionCapableEndpoint,
  serializeOpenAiMessages,
  streamChatTurn,
  type ChatEndpoint,
  type ChatMessage,
  type ChatTurnEvent
} from "../src/chat/provider.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"

describe("RE-03 (#14902) — localPsionic Qwen4-35B wire guards & malformed tool-JSON replay", () => {
  it("clamps Qwen4-35B effort onto ['low', 'high', 'xhigh'], mapping 'medium' -> 'high' and disabling on 'off'/'none'/'minimal'", () => {
    expect(QWEN4_NATIVE_EFFORT_TIERS).toEqual(["low", "high", "xhigh"])
    expect(clampQwen4NativeReasoningEffort("low")).toBe("low")
    expect(clampQwen4NativeReasoningEffort("medium")).toBe("high")
    expect(clampQwen4NativeReasoningEffort("high")).toBe("high")
    expect(clampQwen4NativeReasoningEffort("xhigh")).toBe("xhigh")
    expect(clampQwen4NativeReasoningEffort("max")).toBe("xhigh")
    expect(clampQwen4NativeReasoningEffort("auto")).toBe("high")
    expect(clampQwen4NativeReasoningEffort(undefined)).toBe("high")
    expect(clampQwen4NativeReasoningEffort("off")).toBe("off")
    expect(clampQwen4NativeReasoningEffort("none")).toBe("off")
    expect(clampQwen4NativeReasoningEffort("minimal")).toBe("off")
    expect(clampQwen4NativeReasoningEffort("disabled")).toBe("off")
    expect(clampQwen4NativeReasoningEffort(false)).toBe("off")
  })

  it("enforces chat_template_kwargs.enable_thinking=false on 'off', clamps thinking_budget <= max_tokens - answerRoom (>=1024), and omits tool_choice='required' under thinking", () => {
    expect(QWEN4_MIN_THINKING_BUDGET_TOKENS).toBe(1024)
    expect(QWEN4_DEFAULT_ANSWER_ROOM_TOKENS).toBe(1024)

    // 1. Active thinking (`medium` -> `high`): clamps thinking_budget and omits forced tool_choice
    const activeReq = normalizeLocalQwen4WireRequest({
      model: "local/pq4a",
      max_tokens: 8192,
      reasoning_effort: "medium",
      thinking_budget: 131_072,
      enable_thinking: true,
      tool_choice: "required",
      messages: [{ role: "user", content: "Inspect router" }]
    })
    expect(activeReq["reasoning_effort"]).toBe("high")
    expect(activeReq["thinking_budget"]).toBe(8192 - 1024)
    expect(activeReq["enable_thinking"]).toBeUndefined()
    expect(activeReq["tool_choice"]).toBeUndefined()

    // Forced function-object `tool_choice` is also omitted (or downgraded when requested) under active thinking
    const forcedObjReq = normalizeLocalQwen4WireRequest(
      {
        model: "local/pq4a",
        max_tokens: 16384,
        reasoning_effort: "xhigh",
        tool_choice: { type: "function", function: { name: "read" } },
        messages: [{ role: "user", content: "Read README.md" }]
      },
      { toolChoiceConflictMode: "downgrade-auto" }
    )
    expect(forcedObjReq["reasoning_effort"]).toBe("xhigh")
    expect(forcedObjReq["tool_choice"]).toBe("auto")

    // `tool_choice: "auto"` and `"none"` remain untouched when thinking is active
    expect(sanitizeQwen4ToolChoiceForThinking("auto", true)).toBe("auto")
    expect(sanitizeQwen4ToolChoiceForThinking("none", true)).toBe("none")
    expect(sanitizeQwen4ToolChoiceForThinking("required", true)).toBeUndefined()
    expect(sanitizeQwen4ToolChoiceForThinking("required", false)).toBe("required")

    // First-party `psionic-qwen4-serve` (`Q4_TC_NAMED_MODE`, #15165) preserves named tool_choice cleanly under thinking
    const namedChoice = { type: "function", function: { name: "read" } }
    expect(
      sanitizeQwen4ToolChoiceForThinking(namedChoice, true, { preserveNamed: true })
    ).toEqual(namedChoice)
    expect(
      sanitizeQwen4ToolChoiceForThinking(
        { type: "function", name: "edit" },
        true,
        { mode: "preserve-named" }
      )
    ).toEqual({ type: "function", function: { name: "edit" } })
    const preservedNamedReq = normalizeLocalQwen4WireRequest(
      {
        model: "local/pq4a",
        max_tokens: 8192,
        reasoning_effort: "high",
        tool_choice: namedChoice,
        messages: [{ role: "user", content: "Read AGENTS.md" }]
      },
      { preserveNamedToolChoice: true }
    )
    expect(preservedNamedReq["tool_choice"]).toEqual(namedChoice)

    // 2. Disabled thinking (`effort: "off"` / `"none"` / `"minimal"`): sends chat_template_kwargs.enable_thinking=false,
    // sets reasoning_effort="none", caps max_tokens <= 131072, and preserves explicit tool_choice="required"
    const disabledReq = normalizeLocalQwen4WireRequest({
      model: "local/pq4a",
      max_tokens: 262_144,
      reasoning_effort: "off",
      thinking_budget: 16_384,
      enable_thinking: true,
      tool_choice: "required",
      chat_template_kwargs: { custom_flag: "keep" },
      messages: [{ role: "user", content: "Classify quickly" }]
    })
    expect(disabledReq["reasoning_effort"]).toBe("none")
    expect(disabledReq["chat_template_kwargs"]).toEqual({
      custom_flag: "keep",
      enable_thinking: false
    })
    expect(disabledReq["enable_thinking"]).toBeUndefined()
    expect(disabledReq["thinking_budget"]).toBeUndefined()
    expect(disabledReq["max_tokens"]).toBe(QWEN4_NON_THINKING_MAX_TOKENS)
    expect(disabledReq["tool_choice"]).toBe("required")

    // Small `max_tokens` unable to fit >=1024 thinking + >=1024 answerRoom drops `thinking_budget` cleanly
    expect(clampQwen4ThinkingBudget(4096, 1536)).toBeUndefined()
    expect(clampQwen4ThinkingBudget(256, 4096)).toBe(1024)
    expect(clampQwen4ThinkingBudget(32768, 8192, { answerRoomTokens: 2048 })).toBe(6144)
  })

  it("legalizes malformed/non-object historical tool_calls[].function.arguments to '{}' while keeping valid JSON byte-exact and emitting reasoning_content='' on think-free turns", async () => {
    const exactJsonWithOrder = '{"z_key":1,"a_key":"keep-exact-order"}'
    expect(legalizeLocalOpenAiToolArgumentsJson(exactJsonWithOrder)).toBe(exactJsonWithOrder)
    expect(legalizeLocalOpenAiToolArgumentsJson("")).toBe("{}")
    expect(legalizeLocalOpenAiToolArgumentsJson("   ")).toBe("{}")
    expect(legalizeLocalOpenAiToolArgumentsJson('{"path":"truncated')).toBe("{}")
    expect(legalizeLocalOpenAiToolArgumentsJson("null")).toBe("{}")
    expect(legalizeLocalOpenAiToolArgumentsJson("[1,2,3]")).toBe("{}")
    expect(legalizeLocalOpenAiToolArgumentsJson("42")).toBe("{}")
    expect(legalizeLocalOpenAiToolArgumentsJson({ b: 2, a: 1 })).toBe('{"b":2,"a":1}')

    const rawHistory: ReadonlyArray<Record<string, unknown>> = [
      { role: "user", content: "Edit config" },
      {
        role: "assistant",
        content: null,
        reasoning_content: null,
        tool_calls: [
          {
            id: "call_bad_1",
            type: "function",
            function: { name: "edit", arguments: '{"filePath":"src/a.ts","oldString":"cut' }
          },
          {
            id: "call_good_2",
            type: "function",
            function: { name: "read", arguments: exactJsonWithOrder }
          },
          {
            id: "call_arr_3",
            type: "function",
            function: { name: "bash", arguments: '["not-an-object"]' }
          }
        ]
      },
      { role: "tool", tool_call_id: "call_bad_1", content: "Error: malformed JSON arguments" },
      { role: "tool", tool_call_id: "call_good_2", content: "ok" },
      { role: "tool", tool_call_id: "call_arr_3", content: "Error: expected object" },
      {
        role: "assistant",
        content: "Retrying cleanly.",
        reasoning_content: "Verified previous error."
      },
      {
        role: "assistant",
        content: "Think-free historical turn."
      }
    ]

    // Strict loopback sidecar simulation rejecting non-object `fromjson` arguments or missing/null `reasoning_content`
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>

      // Enforce strict Jinja `fromjson` + Qwen4 thinking wire rules on the simulated loopback sidecar
      if (!["low", "high", "xhigh", "none"].includes(String(body["reasoning_effort"]))) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "invalid reasoning_effort" }))
        return
      }
      if (body["reasoning_effort"] !== "none" && body["tool_choice"] === "required") {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "tool_choice required unsupported in thinking mode" }))
        return
      }
      const msgs = body["messages"] as Array<Record<string, unknown>>
      for (const m of msgs) {
        if (m["role"] === "assistant") {
          if (typeof m["reasoning_content"] !== "string") {
            res.writeHead(400, { "content-type": "application/json" })
            res.end(JSON.stringify({ error: "missing or null reasoning_content on assistant turn" }))
            return
          }
          const tcs = Array.isArray(m["tool_calls"]) ? (m["tool_calls"] as Array<Record<string, unknown>>) : []
          for (const tc of tcs) {
            const fn = tc["function"] as Record<string, unknown>
            const parsed = JSON.parse(String(fn["arguments"])) as unknown
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
              res.writeHead(400, { "content-type": "application/json" })
              res.end(JSON.stringify({ error: "tool_calls arguments must be JSON object" }))
              return
            }
          }
        }
      }

      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          id: "cmpl-pq4a-ok",
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "OK" } }]
        })
      )
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    try {
      const port = (server.address() as AddressInfo).port
      const normalizedPayload = normalizeLocalQwen4WireRequest({
        model: "local/pq4a",
        max_tokens: 8192,
        reasoning_effort: "medium",
        thinking_budget: 32768,
        tool_choice: "required",
        messages: rawHistory
      })

      const wireMsgs = normalizedPayload["messages"] as Array<Record<string, unknown>>
      const wireTcs = wireMsgs[1]!["tool_calls"] as Array<{ function: { arguments: string } }>
      expect(wireTcs[0]!.function.arguments).toBe("{}")
      expect(wireTcs[1]!.function.arguments).toBe(exactJsonWithOrder)
      expect(wireTcs[2]!.function.arguments).toBe("{}")
      expect(wireMsgs[1]!["reasoning_content"]).toBe("")
      expect(wireMsgs[5]!["reasoning_content"]).toBe("Verified previous error.")
      expect(wireMsgs[6]!["reasoning_content"]).toBe("")

      const resp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(normalizedPayload)
      })
      expect(resp.status).toBe(200)

      // Also verify `preserveThinking: false` omits `reasoning_content` completely (never `null`)
      const strippedMsgs = sanitizeLocalOpenAiWireMessages(rawHistory, { preserveThinking: false })
      expect("reasoning_content" in strippedMsgs[1]!).toBe(false)
      expect("reasoning_content" in strippedMsgs[5]!).toBe(false)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  propTest(
    "PBT: normalizeLocalQwen4WireRequest satisfies effort, thinking_budget, tool_choice, and JSON-object replay invariants",
    property(
      gen.constantFrom("off", "none", "minimal", "low", "medium", "high", "xhigh", "auto", "max"),
      gen.int({ min: 512, max: 300_000 }),
      gen.int({ min: 128, max: 300_000 }),
      gen.constantFrom<unknown>(
        undefined,
        "auto",
        "none",
        "required",
        { type: "function", function: { name: "read" } }
      ),
      gen.constantFrom(
        "",
        "{broken",
        "null",
        "[1,2]",
        '"scalar"',
        '{"ok":true,"nested":{"k":1}}'
      ),
      gen.constantFrom<unknown>(undefined, null, "", "Step 1 analysis"),
      (effort, maxTokens, requestedBudget, toolChoice, rawArgs, rawReasoning) => {
        const res = normalizeLocalQwen4WireRequest({
          model: "local/pq4a",
          max_tokens: maxTokens,
          reasoning_effort: effort,
          thinking_budget: requestedBudget,
          ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
          messages: [
            { role: "user", content: "go" },
            {
              role: "assistant",
              content: null,
              reasoning_content: rawReasoning,
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "read", arguments: rawArgs }
                }
              ]
            }
          ]
        })

        expect(res["enable_thinking"]).toBeUndefined()
        const isOff = effort === "off" || effort === "none" || effort === "minimal"
        if (isOff) {
          expect(res["reasoning_effort"]).toBe("none")
          expect(res["chat_template_kwargs"]).toEqual({ enable_thinking: false })
          expect(res["thinking_budget"]).toBeUndefined()
          expect(Number(res["max_tokens"])).toBeLessThanOrEqual(QWEN4_NON_THINKING_MAX_TOKENS)
        } else {
          expect(["low", "high", "xhigh"]).toContain(res["reasoning_effort"])
          if (res["thinking_budget"] !== undefined) {
            expect(Number(res["thinking_budget"])).toBeGreaterThanOrEqual(1024)
            expect(Number(res["thinking_budget"])).toBeLessThanOrEqual(maxTokens - 1024)
          }
          expect(res["tool_choice"]).not.toBe("required")
          expect(typeof res["tool_choice"] === "object").toBe(false)
        }

        const outAsst = (res["messages"] as Array<Record<string, unknown>>)[1]!
        if (isOff) {
          expect("reasoning_content" in outAsst).toBe(false)
        } else {
          expect(typeof outAsst["reasoning_content"]).toBe("string")
        }
        const outArgs = String(
          ((outAsst["tool_calls"] as Array<Record<string, unknown>>)[0]!["function"] as Record<
            string,
            unknown
          >)["arguments"]
        )
        const parsedArgs = JSON.parse(outArgs) as unknown
        expect(typeof parsedArgs === "object" && parsedArgs !== null && !Array.isArray(parsedArgs)).toBe(
          true
        )
      }
    )
  )
})

describe.skipIf(!isCloudFeatureEnabled())(
  "RE-03 (#14902) — Cloud Gemini skip_thought_signature_validator fallback & foreign reasoning strip via OpenAgents Gateway",
  () => {
    const neonEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_NEON_MODEL_ID,
      apiKey: "oa_test_token"
    }
    const carbonEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_CARBON_MODEL_ID,
      apiKey: "oa_test_token"
    }
    const heliumEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_HELIUM_MODEL_ID,
      apiKey: "oa_test_token"
    }

    it("recognizes Helium/Neon/Carbon vision endpoints and injects 'skip_thought_signature_validator' strictly on tool_calls[0] of unsigned/cross-model turns", () => {
      expect(isVisionCapableEndpoint(heliumEndpoint)).toBe(true)
      expect(isVisionCapableEndpoint({ ...heliumEndpoint, model: "openagents/helium" })).toBe(true)

      const mixedHistory: ReadonlyArray<ChatMessage> = [
        { role: "user", content: "Inspect a.ts and b.ts, then summarize." },
        // Turn 1: Historical unsigned/compacted parallel tool batch (e.g. from Claude / PQ4A / compacted resume)
        {
          role: "assistant",
          content: "",
          reasoningContent: "Foreign PQ4A reasoning that must never hit Gemini.",
          toolCalls: [
            { id: "call_u1", name: "read", arguments: '{"filePath":"a.ts"}' },
            { id: "call_u2", name: "read", arguments: '{"filePath":"b.ts"}' },
            { id: "call_u3", name: "glob", arguments: '{"pattern":"*.ts"}' }
          ]
        },
        { role: "tool", toolCallId: "call_u1", content: "export const a = 1" },
        { role: "tool", toolCallId: "call_u2", content: "export const b = 2" },
        { role: "tool", toolCallId: "call_u3", content: "a.ts\nb.ts" },
        // Turn 2: Active-loop Neon signed parallel tool batch
        {
          role: "assistant",
          content: "",
          reasoningContent: "Neon thought summary",
          thoughtSignature: "sig_neon_msg_real==",
          thoughtSignatureModelId: OPENAGENTS_NEON_MODEL_ID,
          toolCalls: [
            {
              id: "call_n1",
              name: "read",
              arguments: '{"filePath":"README.md"}',
              thoughtSignature: "sig_neon_tc0_real==",
              thoughtSignatureModelId: OPENAGENTS_NEON_MODEL_ID
            },
            {
              id: "call_n2",
              name: "read",
              arguments: '{"filePath":"CHANGELOG.md"}'
            }
          ]
        },
        { role: "tool", toolCallId: "call_n1", content: "# Repo" },
        { role: "tool", toolCallId: "call_n2", content: "## 0.3.2" }
      ]

      // A. Target = Neon: Turn 1 gets `skip_thought_signature_validator` ONLY on `tool_calls[0]`;
      // Turn 2 preserves real Neon `thoughtSignature` verbatim! Both strip `reasoning_content`.
      const neonWire = serializeOpenAiMessages(mixedHistory, true, neonEndpoint) as Array<
        Record<string, unknown>
      >
      const turn1Neon = neonWire[1]!
      expect(turn1Neon["reasoning_content"]).toBeUndefined()
      const turn1NeonCalls = turn1Neon["tool_calls"] as Array<Record<string, unknown>>
      expect(turn1NeonCalls).toHaveLength(3)
      expect(turn1NeonCalls[0]!["extra_content"]).toEqual({
        google: { thought_signature: "skip_thought_signature_validator" }
      })
      expect(turn1NeonCalls[1]!["extra_content"]).toBeUndefined()
      expect(turn1NeonCalls[2]!["extra_content"]).toBeUndefined()

      const turn2Neon = neonWire[5]!
      expect(turn2Neon["reasoning_content"]).toBeUndefined()
      expect(turn2Neon["extra_content"]).toEqual({
        google: { thought_signature: "sig_neon_msg_real==" }
      })
      const turn2NeonCalls = turn2Neon["tool_calls"] as Array<Record<string, unknown>>
      expect(turn2NeonCalls[0]!["extra_content"]).toEqual({
        google: { thought_signature: "sig_neon_tc0_real==" }
      })
      expect(turn2NeonCalls[1]!["extra_content"]).toBeUndefined()

      // B. Switch session to Gemini Helium (`google/gemini-helium`): Turn 2's Neon signatures are
      // foreign, so message-level Neon signature is stripped and ONLY `tool_calls[0]` receives
      // `skip_thought_signature_validator`!
      const heliumWire = serializeOpenAiMessages(mixedHistory, true, heliumEndpoint) as Array<
        Record<string, unknown>
      >
      const turn2Helium = heliumWire[5]!
      expect(turn2Helium["reasoning_content"]).toBeUndefined()
      expect(turn2Helium["extra_content"]).toBeUndefined()
      const turn2HeliumCalls = turn2Helium["tool_calls"] as Array<Record<string, unknown>>
      expect(turn2HeliumCalls[0]!["extra_content"]).toEqual({
        google: { thought_signature: "skip_thought_signature_validator" }
      })
      expect(turn2HeliumCalls[1]!["extra_content"]).toBeUndefined()

      // C. Foreign-route reasoning strip on non-Gemini vision endpoints (`ChatReplay` invariant):
      // Neon-tagged assistant message replayed to GPT-4o strips foreign `reasoning_content` while
      // same-model / untagged reasoning is preserved when `preserveReasoning === true`.
      const gptEndpoint: ChatEndpoint = {
        provider: "openai",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: "openai/gpt-4o"
      }
      const gptWire = serializeOpenAiMessages(
        [
          {
            role: "assistant",
            content: "From Neon.",
            reasoningContent: "Foreign Neon CoT",
            thoughtSignatureModelId: OPENAGENTS_NEON_MODEL_ID
          },
          {
            role: "assistant",
            content: "Same route.",
            reasoningContent: "Native CoT",
            thoughtSignatureModelId: "openai/gpt-4o"
          }
        ],
        true,
        gptEndpoint
      ) as Array<Record<string, unknown>>
      expect(gptWire[0]!["reasoning_content"]).toBeUndefined()
      expect(gptWire[1]!["reasoning_content"]).toBe("Native CoT")
    })

    it("streams an E2E cross-model handoff turn through https://openagents.com/api/v1 enforcing Gemini 4 thought_signature validation", async () => {
      const seenUrls: Array<string> = []
      const handoffMessages: ReadonlyArray<ChatMessage> = [
        { role: "system", content: "You are Psionic Code." },
        { role: "user", content: "Read package.json and check scripts" },
        {
          role: "assistant",
          content: "",
          reasoningContent: "Local PQ4A thought trace before /model switch to Carbon",
          thoughtSignatureModelId: "local/pq4a",
          toolCalls: [
            { id: "call_pq_1", name: "read", arguments: '{"filePath":"package.json"}' },
            { id: "call_pq_2", name: "read", arguments: '{"truncated' }
          ]
        },
        { role: "tool", toolCallId: "call_pq_1", content: '{"name":"demo"}' },
        { role: "tool", toolCallId: "call_pq_2", content: "Error: malformed JSON" }
      ]

      const mockGatewayFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        seenUrls.push(url)
        // Strict OpenAgents Gateway validator: 100% of Gemini traffic hits openagents.com/api/v1
        // and requires a non-empty `thought_signature` on `tool_calls[0]` of every assistant tool turn!
        expect(url).toBe("https://openagents.com/api/v1/chat/completions")
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        const msgs = body["messages"] as Array<Record<string, unknown>>
        for (const msg of msgs) {
          if (msg["role"] === "assistant") {
            expect(msg["reasoning_content"]).toBeUndefined()
            const calls = msg["tool_calls"] as Array<Record<string, unknown>> | undefined
            if (calls && calls.length > 0) {
              const firstExtra = calls[0]!["extra_content"] as
                | { google?: { thought_signature?: string } }
                | undefined
              if (!firstExtra?.google?.thought_signature) {
                return new Response(
                  JSON.stringify({ error: { message: "missing thought_signature on functionCall[0]" } }),
                  { status: 400, headers: { "content-type": "application/json" } }
                )
              }
              for (let i = 1; i < calls.length; i += 1) {
                const extraI = calls[i]!["extra_content"] as
                  | { google?: { thought_signature?: string } }
                  | undefined
                expect(extraI?.google?.thought_signature).not.toBe(
                  "skip_thought_signature_validator"
                )
              }
              for (const tc of calls) {
                const fn = tc["function"] as { arguments: string }
                expect(() => JSON.parse(fn.arguments)).not.toThrow()
              }
            }
          }
        }

        const encoder = new TextEncoder()
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    choices: [{ index: 0, delta: { content: "Handoff verified on Carbon." }, finish_reason: "stop" }]
                  })}\n\ndata: [DONE]\n\n`
                )
              )
              controller.close()
            }
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } }
        )
      }

      const events: Array<ChatTurnEvent> = []
      await Effect.runPromise(
        streamChatTurn(carbonEndpoint, handoffMessages, {
          fetchImpl: mockGatewayFetch
        }).pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              events.push(ev)
            })
          )
        )
      )

      expect(seenUrls).toEqual(["https://openagents.com/api/v1/chat/completions"])
      const done = events.find(
        (e): e is Extract<ChatTurnEvent, { readonly _tag: "Done" }> => e._tag === "Done"
      )
      expect(done?.text).toBe("Handoff verified on Carbon.")
    })

    propTest(
      "PBT: Gemini serialization always signs tool_calls[0], never injects sentinel on tool_calls[1..N], and preserves matching signatures verbatim",
      property(
        gen.constantFrom(
          OPENAGENTS_NEON_MODEL_ID,
          OPENAGENTS_CARBON_MODEL_ID,
          OPENAGENTS_HELIUM_MODEL_ID
        ),
        gen.constantFrom<string | undefined>(
          undefined,
          OPENAGENTS_NEON_MODEL_ID,
          OPENAGENTS_CARBON_MODEL_ID,
          OPENAGENTS_HELIUM_MODEL_ID,
          "anthropic/claude-sonnet-4-5",
          "local/pq4a"
        ),
        gen.bool(),
        gen.int({ min: 1, max: 4 }),
        (targetModel, sourceModel, hasSourceSig, callCount) => {
          const endpoint: ChatEndpoint = {
            provider: "openagents",
            protocol: "openai",
            baseUrl: "https://openagents.com/api/v1",
            model: targetModel
          }
          const realSig = "sig_real_cryptographic_token=="
          const toolCalls = Array.from({ length: callCount }, (_, idx) => ({
            id: `call_${idx}`,
            name: "read",
            arguments: idx === 1 ? "{broken_json" : `{"idx":${idx}}`,
            ...(idx === 0 && hasSourceSig
              ? {
                  thoughtSignature: realSig,
                  ...(sourceModel !== undefined ? { thoughtSignatureModelId: sourceModel } : {})
                }
              : {})
          }))

          const wire = serializeOpenAiMessages(
            [
              { role: "user", content: "test" },
              {
                role: "assistant",
                content: "",
                reasoningContent: "some thought",
                ...(sourceModel !== undefined ? { thoughtSignatureModelId: sourceModel } : {}),
                toolCalls
              }
            ],
            true,
            endpoint
          ) as Array<Record<string, unknown>>

          const asst = wire[1]!
          expect(asst["reasoning_content"]).toBeUndefined()
          const wireCalls = asst["tool_calls"] as Array<{
            function: { arguments: string }
            extra_content?: { google?: { thought_signature?: string } }
          }>
          expect(wireCalls).toHaveLength(callCount)

          const shouldMatchReal =
            hasSourceSig && (sourceModel === undefined || sourceModel === targetModel)
          expect(wireCalls[0]!.extra_content?.google?.thought_signature).toBe(
            shouldMatchReal ? realSig : "skip_thought_signature_validator"
          )
          for (let i = 1; i < wireCalls.length; i += 1) {
            expect(wireCalls[i]!.extra_content).toBeUndefined()
            expect(() => JSON.parse(wireCalls[i]!.function.arguments)).not.toThrow()
          }
        }
      )
    )
  }
)
