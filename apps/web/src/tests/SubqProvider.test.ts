// Firm reason: 6 (Vitest suite verifying SubQ Savant Effect provider plugin request normalization, model resolution, opaque reasoning token filtering, and OpenAgentsEngine streaming tool-call loop).
import fs from "node:fs"
import http from "node:http"
import type net from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_SUBQ_MODEL_ID,
  OpenAgentsEngine,
  SUBQ_CONTEXT_TOKENS,
  SUBQ_PROVIDER_ID,
  isOpaqueSubqReasoningToken,
  isSubqModelId,
  normalizeSubqRequestBody,
  parseModelRef,
  resolveSubqChatCompletionsUrl,
  resolveSubqModelId,
  type OpenAgentsEngineEvent
} from "@openagentsinc/agent"

describe("SubQ Savant provider plugin & OpenAgentsEngine integration", () => {
  it("normalizes model aliases, temperature, max_tokens, reasoning_effort, and foreign thought signatures", () => {
    expect(isSubqModelId("subq/subq-savant-latest")).toBe(true)
    expect(isSubqModelId("subq-savant-1.4")).toBe(true)
    expect(isSubqModelId("savant")).toBe(true)
    expect(isSubqModelId("google/gemini-4-neon")).toBe(false)

    expect(resolveSubqModelId("subq/subq-savant-latest")).toBe(DEFAULT_SUBQ_MODEL_ID)
    expect(resolveSubqModelId("subq/subq-savant-1.4")).toBe("subq-savant-1.4")
    expect(resolveSubqChatCompletionsUrl("https://api.subq.ai")).toBe(
      "https://api.subq.ai/v1/chat/completions"
    )
    expect(resolveSubqChatCompletionsUrl("https://api.subq.ai/v1/")).toBe(
      "https://api.subq.ai/v1/chat/completions"
    )

    const ref = parseModelRef("subq/subq-savant-latest")
    expect(String(ref.providerID)).toBe(SUBQ_PROVIDER_ID)
    expect(String(ref.id)).toBe(DEFAULT_SUBQ_MODEL_ID)

    const normalized = normalizeSubqRequestBody({
      model: "subq/subq-savant-latest",
      temperature: 0.2,
      max_completion_tokens: 4096,
      reasoning_effort: "none",
      store: false,
      logprobs: true,
      top_logprobs: 5,
      logit_bias: { "123": 1 },
      web_search_options: { search_context_size: "low" },
      messages: [
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: "hi",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "read", arguments: "{}" },
              extra_content: { google: { thought_signature: "sig-xyz" } }
            }
          ]
        }
      ]
    })

    expect(normalized["model"]).toBe("subq-savant-latest")
    expect("temperature" in normalized).toBe(false)
    expect(normalized["max_tokens"]).toBe(4096)
    expect("max_completion_tokens" in normalized).toBe(false)
    expect(normalized["reasoning_effort"]).toBe("low")
    expect("store" in normalized).toBe(false)
    expect("logprobs" in normalized).toBe(false)
    expect("top_logprobs" in normalized).toBe(false)
    expect("logit_bias" in normalized).toBe(false)
    expect("web_search_options" in normalized).toBe(false)
    const msgs = normalized["messages"] as Array<Record<string, unknown>>
    const tc = (msgs[1]?.["tool_calls"] as Array<Record<string, unknown>>)[0]
    expect(tc?.["extra_content"]).toBeUndefined()

    // temperature: 1 is preserved
    const tempOne = normalizeSubqRequestBody({ model: "subq-savant-latest", temperature: 1 })
    expect(tempOne["temperature"]).toBe(1)

    // Opaque SubQ rt1.0 reasoning tokens are recognized, while plain reasoning text is not
    expect(
      isOpaqueSubqReasoningToken(
        "rt1.0.vHPPuelp1/PByF5wmhWj4IPm4J2E1KXXq5O1GYzJJwoqNBHWCi/48xXgN3mBSb38OSF8N1b+saM9pze8EfEhqA=="
      )
    ).toBe(true)
    expect(isOpaqueSubqReasoningToken("Let me inspect the repository layout first.")).toBe(false)
  })

  it("streams responses through OpenAgentsEngine with subq/subq-savant-latest, enforces temperature & max_tokens, and hides opaque rt1.0 reasoning tokens from UI thought events", async () => {
    const capturedBodies: Array<Record<string, unknown>> = []
    let capturedAuth = ""

    const server = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        capturedAuth = String(req.headers.authorization ?? "")
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
          capturedBodies.push(body)
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache"
          })
          const evs = [
            {
              id: "chatcmpl-subq-1",
              object: "chat.completion.chunk",
              created: 1796240300,
              model: "subq-savant-latest",
              choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]
            },
            {
              id: "chatcmpl-subq-1",
              object: "chat.completion.chunk",
              created: 1796240300,
              model: "subq-savant-latest",
              choices: [
                {
                  index: 0,
                  delta: {
                    reasoning:
                      "rt1.0.vHPPuelp1/PByF5wmhWj4IPm4J2E1KXXq5O1GYzJJwoqNBHWCi/48xXgN3mBSb38OSF8N1b+saM9pze8EfEhqA=="
                  },
                  finish_reason: null
                }
              ]
            },
            {
              id: "chatcmpl-subq-1",
              object: "chat.completion.chunk",
              created: 1796240300,
              model: "subq-savant-latest",
              choices: [{ index: 0, delta: { content: "SubQ Savant online." }, finish_reason: "stop" }]
            },
            {
              id: "chatcmpl-subq-1",
              object: "chat.completion.chunk",
              created: 1796240300,
              model: "subq-savant-latest",
              choices: [],
              usage: {
                prompt_tokens: 120,
                completion_tokens: 18,
                total_tokens: 138,
                prompt_tokens_details: { cached_tokens: 0 },
                completion_tokens_details: { reasoning_tokens: 12 }
              }
            }
          ]
          for (const ev of evs) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`)
          }
          res.write("data: [DONE]\n\n")
          res.end()
        })
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as net.AddressInfo
    const baseUrl = `http://127.0.0.1:${addr.port}/v1`

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-subq-engine-"))
    const events: Array<OpenAgentsEngineEvent> = []
    let resolveEnded: (() => void) | null = null
    const endedPromise = new Promise<void>((resolve) => {
      resolveEnded = resolve
    })

    const engine = new OpenAgentsEngine({
      cwd: tmp,
      databasePath: ":memory:",
      configDir: path.join(tmp, "opencode"),
      requireAuth: true,
      initialAuthHeader: null,
      subq: {
        getApiKey: () => "sk-subq-unit-test",
        getBaseUrl: () => baseUrl
      },
      onEvent: (ev) => {
        events.push(ev)
        if (ev.kind === "ended") resolveEnded?.()
      }
    })

    try {
      engine.setModel("subq/subq-savant-latest")
      await engine.sendPrompt("Say hello", { model: "subq/subq-savant-latest" })
      await Promise.race([
        endedPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for SubQ turn end")), 15_000)
        )
      ])

      expect(capturedAuth).toBe("Bearer sk-subq-unit-test")
      expect(capturedBodies.length).toBeGreaterThanOrEqual(1)
      const firstBody = capturedBodies[0]!
      expect(firstBody["model"]).toBe("subq-savant-latest")
      expect(firstBody["temperature"] === undefined || firstBody["temperature"] === 1).toBe(true)
      expect("max_completion_tokens" in firstBody).toBe(false)

      const replies = events.filter((e) => e.kind === "reply").map((e) => e.text).join("")
      expect(replies).toContain("SubQ Savant online.")

      const thoughts = events.filter((e) => e.kind === "thought").map((e) => e.text).join("")
      expect(thoughts).not.toContain("rt1.0.")

      expect(SUBQ_CONTEXT_TOKENS).toBe(4_000_000)
    } finally {
      await engine.close().catch(() => undefined)
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 20_000)
})
