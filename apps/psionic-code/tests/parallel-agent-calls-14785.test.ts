import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  streamChatTurn,
  type ChatEndpoint,
  type ChatTurnEvent
} from "../src/chat/provider.ts"
import { mergeHarnessMetrics } from "../src/chat/session.ts"
import type { ToolWireDefinition } from "../src/tools/workspaceTools.ts"

const AGENT_TOOL: ToolWireDefinition = {
  name: "agent",
  description: "Delegate a focused subtask to an isolated Psionic Code subagent.",
  parameters: {
    type: "object",
    properties: {
      description: { type: "string" },
      prompt: { type: "string" },
      subagent_type: { type: "string" }
    },
    required: ["description", "prompt"]
  }
}

const LOCAL_PQ4A_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

function makeSseResponse(chunks: ReadonlyArray<object>): Response {
  const payload = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

async function collectTurnEvents(
  endpoint: ChatEndpoint,
  tools: ReadonlyArray<ToolWireDefinition>,
  fetchImpl: typeof fetch,
  toolChoice?: "auto" | "none"
): Promise<ReadonlyArray<ChatTurnEvent>> {
  const events: Array<ChatTurnEvent> = []
  await Effect.runPromise(
    Stream.runForEach(
      streamChatTurn(
        endpoint,
        [
          { role: "system", content: "You are Psionic Code." },
          { role: "user", content: "Spawn three demo read-only subagents to look around and summarize." }
        ],
        {
          tools,
          toolChoice,
          fetchImpl,
          decoderHarness: "auto",
          reasoningEffort: "low"
        }
      ),
      (ev) =>
        Effect.sync(() => {
          events.push(ev)
        })
    )
  )
  return events
}

describe("Issue #14785 — local PQ4A parallel agent tool calls & GDN harness merge", () => {
  it("sends parallel_tool_calls: true on local PQ4A when tools are active and omits when disabled", async () => {
    const capturedBodies: Array<Record<string, unknown>> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
      return makeSseResponse([
        { choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }
      ])
    }

    await collectTurnEvents(LOCAL_PQ4A_ENDPOINT, [AGENT_TOOL], mockFetch)
    await collectTurnEvents(LOCAL_PQ4A_ENDPOINT, [AGENT_TOOL], mockFetch, "none")
    await collectTurnEvents(LOCAL_PQ4A_ENDPOINT, [], mockFetch)

    expect(capturedBodies).toHaveLength(3)
    expect(capturedBodies[0]?.parallel_tool_calls).toBe(true)
    expect(capturedBodies[1]?.parallel_tool_calls).toBeUndefined()
    expect(capturedBodies[2]?.parallel_tool_calls).toBeUndefined()
  })

  it("streams and finalizes 3 and 4 parallel agent calls with multi-paragraph payloads without dropping any call", async () => {
    for (const expectedCount of [3, 4] as const) {
      const payloads = Array.from({ length: expectedCount }, (_, idx) => ({
        description: `Explore area ${idx + 1} summary`,
        subagent_type: "explore",
        prompt: [
          `You are a read-only explore subagent (#${idx + 1}). Do NOT edit any files or run any mutating commands.`,
          "",
          `Task: Explore area ${idx + 1} of the OpenAgents workspace (with \`code\` and <tag> examples).`,
          "",
          "Specifically:",
          `1. List entries under area ${idx + 1} (use \`list\`).`,
          `2. Inspect package.json, README.md, and INVARIANTS.md to verify architecture boundaries.`,
          `3. Summarize in 5-8 concise bullets covering purpose, exports, and constraints.`,
          "",
          "Return a concise markdown summary. Do not write any files."
        ].join("\n")
      }))

      const chunks: Array<object> = [
        {
          id: "chatcmpl-14785",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: {
                reasoning_content: `Planning ${expectedCount} parallel explore subagents.`
              },
              finish_reason: null
            }
          ]
        },
        {
          id: "chatcmpl-14785",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: {
                content: `Spawning ${expectedCount} read-only explore subagents in parallel.`
              },
              finish_reason: null
            }
          ]
        }
      ]

      for (let i = 0; i < payloads.length; i += 1) {
        chunks.push({
          id: "chatcmpl-14785",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: i,
                    id: `call_14785_${i}`,
                    type: "function",
                    function: {
                      name: "agent",
                      arguments: JSON.stringify(payloads[i])
                    }
                  }
                ]
              },
              finish_reason: null
            }
          ]
        })
      }

      chunks.push({
        id: "chatcmpl-14785",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 12000, completion_tokens: 550 },
        psionic_harness: {
          profile: "fast",
          steps: 550,
          loops_caught: 0,
          rewinds: 0,
          indent_masks: 0,
          close_nudges: 0,
          min_p_active: true,
          close_peak_prob: 0.1148,
          margin_ema: 3.9,
          gdn_min_rank: 1.75,
          gdn_osc_max: 0.0
        }
      })

      const mockFetch: typeof fetch = async () => makeSseResponse(chunks)
      const events = await collectTurnEvents(LOCAL_PQ4A_ENDPOINT, [AGENT_TOOL], mockFetch)

      const readyCalls = events
        .filter((ev): ev is Extract<ChatTurnEvent, { readonly _tag: "ToolCallReady" }> => ev._tag === "ToolCallReady")
        .map((ev) => ev.call)
      const doneEv = events.find(
        (ev): ev is Extract<ChatTurnEvent, { readonly _tag: "Done" }> => ev._tag === "Done"
      )

      expect(readyCalls).toHaveLength(expectedCount)
      expect(doneEv?.finishReason).toBe("tool_calls")
      expect(doneEv?.toolCalls).toHaveLength(expectedCount)
      for (let i = 0; i < expectedCount; i += 1) {
        expect(readyCalls[i]?.id).toBe(`call_14785_${i}`)
        expect(readyCalls[i]?.name).toBe("agent")
        const parsed = JSON.parse(readyCalls[i]!.arguments) as {
          readonly description: string
          readonly prompt: string
        }
        expect(parsed.description).toBe(payloads[i]!.description)
        expect(parsed.prompt).toBe(payloads[i]!.prompt)
      }
    }
  })

  it("does not let an unprobed 0 gdnMinRank sentinel from a short round clobber a measured rank", () => {
    const round1 = {
      profile: "fast",
      steps: 700,
      loopsCaught: 0,
      rewinds: 0,
      indentMasks: 0,
      closeNudges: 0,
      minPActive: true,
      closePeakProb: 0.6935,
      marginEma: 3.5,
      gdnMinRank: 2.18,
      gdnOscMax: 1.365
    }
    const round2ShortSynthesis = {
      profile: "fast",
      steps: 140,
      loopsCaught: 0,
      rewinds: 0,
      indentMasks: 0,
      closeNudges: 0,
      minPActive: true,
      closePeakProb: 0.01,
      marginEma: 4.1,
      gdnMinRank: 0,
      gdnOscMax: 0
    }
    const merged = mergeHarnessMetrics(round1, round2ShortSynthesis)
    expect(merged.gdnMinRank).toBe(2.18)
    expect(merged.gdnOscMax).toBe(1.365)
    expect(merged.steps).toBe(840)

    const mergedReversed = mergeHarnessMetrics(round2ShortSynthesis, round1)
    expect(mergedReversed.gdnMinRank).toBe(2.18)

    const mergedBothPositive = mergeHarnessMetrics(round1, { ...round1, gdnMinRank: 1.62 })
    expect(mergedBothPositive.gdnMinRank).toBe(1.62)

    const mergedBothZero = mergeHarnessMetrics(round2ShortSynthesis, round2ShortSynthesis)
    expect(mergedBothZero.gdnMinRank).toBe(0)
  })
})
