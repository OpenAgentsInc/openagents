import { describe, expect, it } from "vitest"
import { hookContextToOpenAiPayload } from "@openagentsinc/agent/psionic-engine/layers/desktopPluginCodecAndTools.ts"
import { serializeLocalChatMessages } from "@openagentsinc/agent/psionic-engine/providers/localPsionicWireHelpers.ts"
import { stripEmptyWireToolsAndSystemInBody } from "@openagentsinc/agent/providers/wireToolSanitizer.ts"
import {
  buildProviderRequestSpec,
  prewarmPsionicQwen4Prefix,
  seedPsionicPromptPrefix,
  type ChatEndpoint,
  type ChatMessage
} from "../src/chat/provider.ts"
import { compactMidTurnMessages } from "../src/chat/compaction.ts"
import {
  hasMutatingWorkspaceTools,
  splitOptionalLeadingSystemMessage,
  upsertOrPrependLeadingSystemBlock
} from "../src/chat/zeroCoreWireHelpers.ts"

describe("ZC-01 (#14968) — Wire-Empty Serializers, Role-Aware Turn Indexing & Empty Prewarm Guards", () => {
  it("1. omits empty system messages, tools, tool_choice, and parallel_tool_calls across wire protocols", () => {
    const endpoint: ChatEndpoint = {
      provider: "local",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "psionic-qwen4"
    }
    const spec = buildProviderRequestSpec(
      endpoint,
      [
        { role: "system", content: "   " },
        { role: "user", content: "hello" }
      ],
      [],
      undefined,
      undefined,
      undefined
    )
    const parsed = JSON.parse(spec.body) as Record<string, unknown>
    expect(parsed["messages"]).toEqual([{ role: "user", content: "hello" }])
    expect("tools" in parsed).toBe(false)
    expect("tool_choice" in parsed).toBe(false)
    expect("parallel_tool_calls" in parsed).toBe(false)

    expect(
      serializeLocalChatMessages(
        [
          { role: "system", content: "" },
          { role: "user", content: "hi" }
        ],
        "   "
      )
    ).toEqual([{ role: "user", content: "hi" }])
  })

  it("2. strips orphan tool_choice and empty tools/system in Desktop & provider http.request sanitizers", () => {
    const desktopPayload = hookContextToOpenAiPayload({
      modelId: "psionic-qwen4",
      system: [{ type: "text", text: "   " }],
      messages: [
        { role: "system", content: "   " },
        { role: "user", content: "ping" }
      ],
      tools: {},
      toolChoice: "required"
    })
    expect(desktopPayload.messages).toEqual([{ role: "user", content: "ping" }])
    expect("tools" in desktopPayload).toBe(false)
    expect("tool_choice" in desktopPayload).toBe(false)

    const rawBody: Record<string, unknown> = {
      model: "demo",
      messages: [
        { role: "system", content: " \n " },
        { role: "user", content: "hello" }
      ],
      tools: [],
      tool_choice: "auto",
      parallel_tool_calls: true
    }
    expect(stripEmptyWireToolsAndSystemInBody(rawBody)).toBe(true)
    expect(rawBody["messages"]).toEqual([{ role: "user", content: "hello" }])
    expect("tools" in rawBody).toBe(false)
    expect("tool_choice" in rawBody).toBe(false)
    expect("parallel_tool_calls" in rawBody).toBe(false)
  })

  it("3. short-circuits seedPsionicPromptPrefix and prewarmPsionicQwen4Prefix when system and tools are empty", async () => {
    const endpoint: ChatEndpoint = {
      provider: "local",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "psionic-qwen4"
    }
    let fetchCount = 0
    const fakeFetch: typeof fetch = async () => {
      fetchCount += 1
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
    }

    const seedRes = await seedPsionicPromptPrefix(endpoint, {
      systemPrompt: "   ",
      tools: [],
      fetchImpl: fakeFetch
    })
    expect(seedRes.ok).toBe(true)
    expect(seedRes.skipped).toBe(true)

    await prewarmPsionicQwen4Prefix(endpoint, "", [], fakeFetch, 0)
    expect(fetchCount).toBe(0)
  })

  it("4. preserves user turnMessages[0] across role-aware helpers and compacts systemless multi-round turns", () => {
    const turnMessages: Array<ChatMessage> = [{ role: "user", content: "first user message" }]
    expect(splitOptionalLeadingSystemMessage(turnMessages)).toEqual({
      systemMsg: undefined,
      nonSystem: [{ role: "user", content: "first user message" }]
    })

    upsertOrPrependLeadingSystemBlock(turnMessages, "<session_start>ok</session_start>", "---BOUNDARY---")
    expect(turnMessages[0]).toEqual({ role: "system", content: "<session_start>ok</session_start>" })
    expect(turnMessages[1]).toEqual({ role: "user", content: "first user message" })

    expect(hasMutatingWorkspaceTools([])).toBe(false)
    expect(hasMutatingWorkspaceTools([{ name: "read" }])).toBe(false)
    expect(hasMutatingWorkspaceTools([{ name: "edit" }])).toBe(true)

    // Systemless multi-round compaction must not return "missing_system" or drop user prompt
    const systemlessRounds: Array<ChatMessage> = [{ role: "user", content: "analyze logs" }]
    for (let i = 0; i < 6; i += 1) {
      systemlessRounds.push({
        role: "assistant",
        content: "",
        toolCalls: [{ id: `c_${i}`, name: "read", arguments: `{"file_path":"log_${i}.txt"}` }]
      })
      systemlessRounds.push({
        role: "tool",
        toolCallId: `c_${i}`,
        toolName: "read",
        content: `line_${i}_`.repeat(400)
      })
    }
    const midRes = compactMidTurnMessages(systemlessRounds, { keepRecentRounds: 2 })
    expect(midRes.reason).not.toBe("missing_system")
    expect(midRes.compacted).toBe(true)
    expect(midRes.compactedMessages[0]?.content).toContain("analyze logs")
  })
})
