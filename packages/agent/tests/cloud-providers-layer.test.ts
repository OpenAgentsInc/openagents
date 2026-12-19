/**
 * Unit tests for `CloudProvidersLayer` vs `LocalPsionicProviderLayer` (`#14899` Slice 2):
 * - Enforces 100% OpenAgents API routing for Gemini models (fails closed with 403 on direct
 *   `generativelanguage.googleapis.com` or `aiplatform.googleapis.com` URLs).
 * - Preserves Vertex `thoughtSignature` across OpenAgents Cloud `/api/v1` SSE streams and
 *   refreshes expired `401` bearer tokens once via `refreshAccessToken`.
 * - Enforces `x-openagents-zdr: required` + `store: false` on `openagents/pq4a-confidential`.
 * - Streams Anthropic Messages API (`/v1/messages`) with ephemeral `cache_control` + `input_json_delta`.
 * - Verify 0 cloud substrings in `packages/agent/src/psionic-engine/index.ts` and `providers/LocalPsionicProviderLayer.ts`.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { PsionicProviderStreamError } from "../src/psionic-engine/index.ts"
import { makeCloudProvidersRegistry } from "../src/psionic-engine/layers/cloudProvidersLayer.ts"

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))

function sseResponse(frames: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  let idx = 0
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (idx >= frames.length) {
          ctrl.close()
          return
        }
        ctrl.enqueue(encoder.encode(frames[idx]!))
        idx += 1
      }
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  )
}

describe("Slice 2 — LocalPsionicProviderLayer & CloudProvidersLayer Split", () => {
  it("keeps 0 cloud host literals in psionic-engine/index.ts and LocalPsionicProviderLayer.ts", () => {
    const engineIndex = fs.readFileSync(
      path.resolve(THIS_DIR, "../src/psionic-engine/index.ts"),
      "utf8"
    )
    const localLayer = fs.readFileSync(
      path.resolve(THIS_DIR, "../src/psionic-engine/providers/LocalPsionicProviderLayer.ts"),
      "utf8"
    )
    for (const forbidden of [
      "openagents.com",
      "workos",
      "api.anthropic.com",
      "api.openai.com",
      "api.fireworks.ai",
      "generativelanguage.googleapis.com"
    ]) {
      expect(engineIndex.toLowerCase()).not.toContain(forbidden)
      expect(localLayer.toLowerCase()).not.toContain(forbidden)
    }
  })

  it("blocks direct Google / Vertex AI endpoints with 403 and routes Gemini via OpenAgents API with 401 refresh + thoughtSignature", async () => {
    let calls = 0
    const seenAuthHeaders: Array<string> = []
    const registry = makeCloudProvidersRegistry({
      enableZstdUplink: false,
      refreshAccessToken: async () => "oa_fresh_token_456",
      fetchImpl: async (_url, init) => {
        calls += 1
        const hdrs = new Headers(init?.headers)
        seenAuthHeaders.push(hdrs.get("authorization") ?? "")
        if (calls === 1) {
          return new Response("expired", { status: 401 })
        }
        return sseResponse([
          `data: ${JSON.stringify({
            model: "google/gemini-4-neon",
            choices: [
              {
                delta: {
                  content: "Thinking step...",
                  extra_content: { google: { thought: true } }
                }
              }
            ]
          })}\n\n`,
          `data: ${JSON.stringify({
            model: "google/gemini-4-neon",
            choices: [
              {
                delta: {
                  content: "Verified via OpenAgents Gateway!",
                  extra_content: { google: { thought_signature: "sig_abc_123" } }
                },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 20, completion_tokens: 9 }
          })}\n\n`,
          "data: [DONE]\n\n"
        ])
      }
    })

    // Direct generativelanguage.googleapis.com MUST fail closed with 403!
    const blocked = await Effect.runPromise(
      Effect.flip(
        Stream.runCollect(
          registry.streamRound!({
            sessionId: "ses_1",
            turnId: "turn_1",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hi" }]
          })
        )
      )
    )
    expect(blocked).toBeInstanceOf(PsionicProviderStreamError)
    expect(blocked.status).toBe(403)
    expect(calls).toBe(0)

    // OpenAgents Gateway succeeds after 401 refresh and preserves thoughtSignature + reasoning!
    const events = await Effect.runPromise(
      Stream.runCollect(
        registry.streamRound!({
          sessionId: "ses_1",
          turnId: "turn_1",
          baseUrl: "https://openagents.com/api/v1",
          model: "google/gemini-4-neon",
          apiKey: "oa_expired_123",
          reasoningEffort: "high",
          messages: [{ role: "user", content: "hi" }]
        })
      )
    )
    expect(seenAuthHeaders).toEqual(["Bearer oa_expired_123", "Bearer oa_fresh_token_456"])
    const doneEv = events.find((e) => e._tag === "Done")
    expect(doneEv?._tag).toBe("Done")
    if (doneEv?._tag === "Done") {
      expect(doneEv.text).toBe("Verified via OpenAgents Gateway!")
      expect(doneEv.reasoningText).toContain("Thinking step...")
      expect(doneEv.thoughtSignature).toContain("sig_abc_123")
    }
  })

  it("enforces x-openagents-zdr: required on confidential models and streams Anthropic Messages SSE", async () => {
    let seenZdrHeader: string | null = null
    let seenStoreFlag: unknown = undefined

    const registry = makeCloudProvidersRegistry({
      enableZstdUplink: false,
      fetchImpl: async (url, init) => {
        const u = String(url)
        const hdrs = new Headers(init?.headers)
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
        if (u.includes("openagents.com")) {
          seenZdrHeader = hdrs.get("x-openagents-zdr")
          seenStoreFlag = body["store"]
          return sseResponse([
            `data: ${JSON.stringify({
              choices: [{ delta: { content: "TEE reply" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 10, completion_tokens: 4 }
            })}\n\n`,
            "data: [DONE]\n\n"
          ])
        }
        // Anthropic `/v1/messages`
        return sseResponse([
          `event: message_start\ndata: ${JSON.stringify({
            type: "message_start",
            message: { usage: { input_tokens: 15, cache_read_input_tokens: 25 } }
          })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({
            type: "content_block_start",
            index: 0,
            content_block: { type: "tool_use", id: "toolu_01", name: "read" }
          })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "input_json_delta", partial_json: '{"filePath":"README.md"}' }
          })}\n\n`,
          `event: content_block_stop\ndata: ${JSON.stringify({
            type: "content_block_stop",
            index: 0
          })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({
            type: "message_delta",
            delta: { stop_reason: "tool_use" },
            usage: { output_tokens: 11 }
          })}\n\n`
        ])
      }
    })

    await Effect.runPromise(
      Stream.runCollect(
        registry.streamRound!({
          sessionId: "ses_zdr",
          turnId: "turn_1",
          baseUrl: "https://openagents.com/api/v1",
          model: "openagents/pq4a-confidential",
          apiKey: "oa_tok",
          messages: [{ role: "user", content: "confidential task" }]
        })
      )
    )
    expect(seenZdrHeader).toBe("required")
    expect(seenStoreFlag).toBe(false)

    const anthropicEvents = await Effect.runPromise(
      Stream.runCollect(
        registry.streamRound!({
          sessionId: "ses_anth",
          turnId: "turn_1",
          baseUrl: "https://api.anthropic.com/v1",
          provider: "anthropic",
          protocol: "anthropic",
          model: "claude-sonnet-4-5",
          apiKey: "sk-ant-test",
          systemPrompt: "Be concise.",
          messages: [{ role: "user", content: "Read README.md" }]
        })
      )
    )
    const readyEv = anthropicEvents.find((e) => e._tag === "ToolCallReady")
    expect(readyEv?._tag).toBe("ToolCallReady")
    if (readyEv?._tag === "ToolCallReady") {
      expect(readyEv.call.name).toBe("read")
      expect(JSON.parse(readyEv.call.arguments)).toEqual({ filePath: "README.md" })
    }
  })
})
