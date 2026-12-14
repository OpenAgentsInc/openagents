// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { OpenAgentsEngine } from "@openagentsinc/agent"
import {
  applyVertexThinkingConfig,
  createVertexThoughtSseTransformStream,
  filterReplayedThoughtSignatures,
  rewriteVertexThoughtJsonPayload,
  stripForeignGoogleThoughtSignatures,
  VERTEX_THOUGHT_SIG_FORMAT
} from "@openagentsinc/shared/vertex-thoughts.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

describe("Lineage-tagged Gemini thought signatures (#14253)", () => {
  it("preserves thought_signature + thoughtSignatureModelId on streaming and non-streaming tool-call and text-only responses", async () => {
    // 1. Non-streaming text-only response
    const nonStreamTextRaw = JSON.stringify({
      id: "chatcmpl-text-1",
      model: "publishers/google/models/gemini-4-neon",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "Final text explanation.",
            extra_content: {
              google: {
                thought_signature: "SIG_TEXT_NONSTREAM_01"
              }
            }
          },
          finish_reason: "stop"
        }
      ]
    })
    const nonStreamTextOut = JSON.parse(
      rewriteVertexThoughtJsonPayload(nonStreamTextRaw, { thinkingLevel: "HIGH" })
    ) as Record<string, unknown>
    const msgText = (nonStreamTextOut["choices"] as Array<Record<string, unknown>>)[0]!["message"] as Record<
      string,
      unknown
    >
    const googleText = (msgText["extra_content"] as Record<string, unknown>)["google"] as Record<string, unknown>
    expect(googleText["thought_signature"]).toBe("SIG_TEXT_NONSTREAM_01")
    expect(googleText["thoughtSignatureModelId"]).toBe("google/gemini-4-neon")
    expect(googleText["thoughtSignatureLevel"]).toBe("HIGH")
    expect(msgText["reasoning_details"]).toEqual([
      {
        type: "reasoning.encrypted",
        format: VERTEX_THOUGHT_SIG_FORMAT,
        data: "SIG_TEXT_NONSTREAM_01",
        thoughtSignatureModelId: "google/gemini-4-neon",
        thoughtSignatureLevel: "HIGH"
      }
    ])

    // 2. Non-streaming tool-call response
    const nonStreamToolRaw = JSON.stringify({
      id: "chatcmpl-tool-1",
      model: "gemini-4-neon",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "read", arguments: '{"path":"a.ts"}' },
                extra_content: {
                  google: { thought_signature: "SIG_TOOL_NONSTREAM_01" }
                }
              }
            ]
          },
          finish_reason: "tool_calls"
        }
      ]
    })
    const nonStreamToolOut = JSON.parse(
      rewriteVertexThoughtJsonPayload(nonStreamToolRaw, { thinkingLevel: "MEDIUM" })
    ) as Record<string, unknown>
    const msgTool = (nonStreamToolOut["choices"] as Array<Record<string, unknown>>)[0]!["message"] as Record<
      string,
      unknown
    >
    const tc0 = (msgTool["tool_calls"] as Array<Record<string, unknown>>)[0]!
    expect((tc0["extra_content"] as Record<string, unknown>)["google"]).toEqual({
      thought_signature: "SIG_TOOL_NONSTREAM_01",
      thoughtSignatureModelId: "google/gemini-4-neon",
      thoughtSignatureLevel: "MEDIUM"
    })

    // 3. Streaming SSE transform (thought delta + text delta carrying trailing thought_signature)
    const sseInput = [
      `data: ${JSON.stringify({
        id: "sse-1",
        model: "google/gemini-4-neon",
        choices: [
          {
            index: 0,
            delta: {
              content: "Analyzing invariant.",
              extra_content: { google: { thought: true } }
            },
            finish_reason: null
          }
        ]
      })}`,
      `data: ${JSON.stringify({
        id: "sse-1",
        model: "google/gemini-4-neon",
        choices: [
          {
            index: 0,
            delta: {
              content: "Verified.",
              extra_content: { google: { thought_signature: "SIG_SSE_TEXT_99" } }
            },
            finish_reason: "stop"
          }
        ]
      })}`,
      "data: [DONE]",
      ""
    ].join("\n")

    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sseInput))
        controller.close()
      }
    })
    const transformed = readable.pipeThrough(
      createVertexThoughtSseTransformStream({
        modelId: "google/gemini-4-neon",
        thinkingLevel: "HIGH"
      })
    )
    const outText = await new Response(transformed).text()
    const dataLines = outText
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
      .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>)

    const delta0 = (dataLines[0]!["choices"] as Array<Record<string, unknown>>)[0]!["delta"] as Record<
      string,
      unknown
    >
    expect(delta0["reasoning_content"]).toBe("Analyzing invariant.")
    expect(delta0["content"]).toBeUndefined()

    const delta1 = (dataLines[1]!["choices"] as Array<Record<string, unknown>>)[0]!["delta"] as Record<
      string,
      unknown
    >
    expect(delta1["content"]).toBe("Verified.")
    expect(delta1["reasoning_details"]).toEqual([
      {
        type: "reasoning.encrypted",
        format: VERTEX_THOUGHT_SIG_FORMAT,
        data: "SIG_SSE_TEXT_99",
        thoughtSignatureModelId: "google/gemini-4-neon",
        thoughtSignatureLevel: "HIGH"
      }
    ])
  })

  it("replays same-model tool + text signatures losslessly and strips mismatched signatures without mutating stored messages", () => {
    const storedHistory = [
      { role: "user", content: "Step 1" },
      {
        role: "assistant",
        content: null,
        reasoning_content: "Thinking on Neon",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: { name: "read", arguments: '{"path":"x.ts"}' },
            extra_content: {
              google: {
                thought_signature: "oa_tsig_v1|google/gemini-4-neon|HIGH|RAW_NEON_TOOL_SIG"
              }
            }
          }
        ]
      },
      { role: "tool", tool_call_id: "c1", content: "export const x = 1" },
      {
        role: "assistant",
        content: "x is 1.",
        reasoning_content: "Concluding on Neon",
        reasoning_details: [
          {
            type: "reasoning.encrypted",
            format: VERTEX_THOUGHT_SIG_FORMAT,
            data: "RAW_NEON_TEXT_SIG",
            thoughtSignatureModelId: "google/gemini-4-neon",
            thoughtSignatureLevel: "HIGH"
          }
        ]
      },
      { role: "user", content: "Follow up on Carbon" },
      {
        role: "assistant",
        content: "Carbon answer.",
        reasoning_details: [
          {
            type: "reasoning.encrypted",
            format: VERTEX_THOUGHT_SIG_FORMAT,
            data: "RAW_CARBON_TEXT_SIG",
            thoughtSignatureModelId: "google/gemini-4-carbon",
            thoughtSignatureLevel: "MEDIUM"
          }
        ]
      }
    ]
    const frozenSnapshot = JSON.stringify(storedHistory)

    // 1. Outbound for `google/gemini-4-carbon`: strips Neon signatures, replays Carbon signature
    const forCarbon = filterReplayedThoughtSignatures(storedHistory, {
      targetModelId: "google/gemini-4-carbon"
    })
    const carbonMsgs = forCarbon.messages as Array<Record<string, unknown>>
    const carbonTc = (carbonMsgs[1]!["tool_calls"] as Array<Record<string, unknown>>)[0]!
    expect(carbonTc["extra_content"]).toBeUndefined()
    expect(carbonMsgs[3]!["extra_content"]).toBeUndefined()
    expect(carbonMsgs[5]!["extra_content"]).toEqual({
      google: { thought_signature: "RAW_CARBON_TEXT_SIG" }
    })

    // 2. Outbound for `psionic`: strips ALL Google signatures & reasoning_details
    const forPsionic = stripForeignGoogleThoughtSignatures(storedHistory)
    expect(JSON.stringify(forPsionic.messages)).not.toContain("RAW_NEON_TOOL_SIG")
    expect(JSON.stringify(forPsionic.messages)).not.toContain("RAW_NEON_TEXT_SIG")
    expect(JSON.stringify(forPsionic.messages)).not.toContain("RAW_CARBON_TEXT_SIG")

    // 3. Outbound back on `google/gemini-4-neon` (via `applyVertexThinkingConfig`): stored Neon signatures survive intact!
    expect(JSON.stringify(storedHistory)).toBe(frozenSnapshot)
    const neonBody: Record<string, unknown> = {
      model: "google/gemini-4-neon",
      reasoning_effort: "high",
      messages: storedHistory
    }
    applyVertexThinkingConfig(neonBody, neonBody)
    const neonMsgs = neonBody["messages"] as Array<Record<string, unknown>>
    const neonTc = (neonMsgs[1]!["tool_calls"] as Array<Record<string, unknown>>)[0]!
    expect(neonTc["extra_content"]).toEqual({
      google: { thought_signature: "RAW_NEON_TOOL_SIG" }
    })
    expect(neonMsgs[3]!["extra_content"]).toEqual({
      google: { thought_signature: "RAW_NEON_TEXT_SIG" }
    })
    expect(neonMsgs[5]!["extra_content"]).toBeUndefined()
  })

  it("switches mid-session across google/gemini-4-neon -> google/gemini-4-carbon -> psionic -> google/gemini-4-neon with zero HTTP 400s and restores Neon signatures (#14253)", async () => {
    const ws = makeTempDir("oa-tsig-switch-ws-")
    const cfgDir = makeTempDir("oa-tsig-switch-cfg-")
    fs.writeFileSync(path.join(ws, "calc.ts"), "export const BASE = 42\n", "utf8")

    const cloudBodies: Array<Record<string, unknown>> = []
    const psionicBodies: Array<Record<string, unknown>> = []
    let neonTurn1Step = 0

    const cloudServer = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      const reqModel = String(body["model"] ?? "")

      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `cmpl-tsig-${cloudBodies.length + 1}`,
          object: "chat.completion.chunk",
          created: 1,
          model: reqModel,
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      if (tools.length === 0) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.write(frame({ role: "assistant", content: "Signature Switch Test" }))
        res.write(frame({}, "stop"))
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      const serializedMsgs = JSON.stringify(body["messages"] ?? [])
      // Strict Vertex signature verifier: reject HTTP 400 if a foreign model's signature or unstripped envelope leaks!
      if (serializedMsgs.includes("oa_tsig_v1|") || serializedMsgs.includes("thoughtSignatureModelId")) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Unwrapped lineage metadata leaked to upstream" } }))
        return
      }
      if (
        reqModel === "google/gemini-4-carbon" &&
        (serializedMsgs.includes("SIG_LIVE_NEON_TOOL_1") || serializedMsgs.includes("SIG_LIVE_NEON_TEXT_1"))
      ) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Invalid thought_signature for gemini-4-carbon" } }))
        return
      }
      if (reqModel === "google/gemini-4-neon" && serializedMsgs.includes("SIG_LIVE_CARBON_TEXT_2")) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Invalid Carbon thought_signature replayed to gemini-4-neon" } }))
        return
      }

      cloudBodies.push(body)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })

      if (reqModel === "google/gemini-4-neon" && cloudBodies.length <= 2) {
        neonTurn1Step += 1
        if (neonTurn1Step === 1) {
          res.write(
            frame({
              role: "assistant",
              content: "Inspecting calc.ts.",
              extra_content: { google: { thought: true } }
            })
          )
          res.write(
            frame({
              tool_calls: [
                {
                  index: 0,
                  id: "tsig_call_1",
                  type: "function",
                  function: { name: "read", arguments: JSON.stringify({ path: "calc.ts" }) },
                  extra_content: { google: { thought_signature: "SIG_LIVE_NEON_TOOL_1" } }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(
            frame({
              role: "assistant",
              content: "Confirmed BASE = 42.",
              extra_content: { google: { thought_signature: "SIG_LIVE_NEON_TEXT_1" } }
            })
          )
          res.write(frame({}, "stop"))
        }
      } else if (reqModel === "google/gemini-4-carbon") {
        res.write(
          frame({
            role: "assistant",
            content: "Carbon reviewed BASE = 42.",
            extra_content: { google: { thought_signature: "SIG_LIVE_CARBON_TEXT_2" } }
          })
        )
        res.write(frame({}, "stop"))
      } else {
        res.write(frame({ role: "assistant", content: "Back on Neon with restored signatures." }))
        res.write(frame({}, "stop"))
      }

      res.write("data: [DONE]\n\n")
      res.end()
    })

    const psionicServer = http.createServer(async (req, res) => {
      if (req.url?.endsWith("/health")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ status: "ok" }))
        return
      }
      const chunks: Array<Buffer> = []
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const serialized = JSON.stringify(body["messages"] ?? [])
      if (serialized.includes("thought_signature") || serialized.includes("extra_content")) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Foreign Google extra_content leaked to Psionic" } }))
        return
      }
      psionicBodies.push(body)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.write(
        `data: ${JSON.stringify({
          id: "psi-tsig-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "inkling-2-mini",
          choices: [{ index: 0, delta: { role: "assistant", content: "Local Psionic turn OK." }, finish_reason: "stop" }]
        })}\n\n`
      )
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => cloudServer.listen(0, "127.0.0.1", () => resolve()))
    await new Promise<void>((resolve) => psionicServer.listen(0, "127.0.0.1", () => resolve()))
    const cloudPort = (cloudServer.address() as AddressInfo).port
    const psionicPort = (psionicServer.address() as AddressInfo).port

    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${cloudPort}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: "Bearer oa_at_tsig_test",
      psionic: {
        ensureServerBaseUrl: async () => `http://127.0.0.1:${psionicPort}`,
        getContextLimit: () => 32_768
      },
      harness: { gitSnapshot: false }
    })

    try {
      const convId = "conv-tsig-4way"
      engine.setConversation(convId)

      // Turn 1: `google/gemini-4-neon` (tool call + text reply)
      await engine.sendPrompt("Read calc.ts on Neon", {
        conversationId: convId,
        model: "google/gemini-4-neon"
      })
      await engine.waitForIdle(convId)
      expect(cloudBodies.length).toBe(2)
      // Step 2 of Turn 1 on Neon replayed `SIG_LIVE_NEON_TOOL_1` cleanly!
      expect(JSON.stringify(cloudBodies[1])).toContain("SIG_LIVE_NEON_TOOL_1")

      // Turn 2: switch to `google/gemini-4-carbon` -> Neon signatures stripped, zero HTTP 400s!
      await engine.sendPrompt("Review on Carbon", {
        conversationId: convId,
        model: "google/gemini-4-carbon"
      })
      await engine.waitForIdle(convId)
      expect(cloudBodies.length).toBe(3)
      expect(JSON.stringify(cloudBodies[2])).not.toContain("SIG_LIVE_NEON_TOOL_1")
      expect(JSON.stringify(cloudBodies[2])).not.toContain("SIG_LIVE_NEON_TEXT_1")

      // Turn 3: switch to local `psionic/inkling-2-mini` -> all Google signatures stripped, zero HTTP 400s!
      await engine.sendPrompt("Continue on local Psionic", {
        conversationId: convId,
        model: "psionic/inkling-2-mini"
      })
      await engine.waitForIdle(convId)
      expect(psionicBodies.length).toBe(1)

      // Turn 4: switch BACK to `google/gemini-4-neon` -> BOTH stored Neon signatures (`SIG_LIVE_NEON_TOOL_1` & `SIG_LIVE_NEON_TEXT_1`) restored, Carbon signature stripped!
      await engine.sendPrompt("Return to Neon", {
        conversationId: convId,
        model: "google/gemini-4-neon"
      })
      await engine.waitForIdle(convId)
      expect(cloudBodies.length).toBe(4)
      const finalNeonJson = JSON.stringify(cloudBodies[3])
      expect(finalNeonJson).toContain("SIG_LIVE_NEON_TOOL_1")
      expect(finalNeonJson).toContain("SIG_LIVE_NEON_TEXT_1")
      expect(finalNeonJson).not.toContain("SIG_LIVE_CARBON_TEXT_2")
    } finally {
      await engine.close()
      cloudServer.close()
      psionicServer.close()
    }
  }, 30_000)

  it("splits inline <think> blocks from non-streaming Gemini 4 Neon replies so message.content is always populated", () => {
    const rawWithThoughtFlag = JSON.stringify({
      id: "chatcmpl-neon-1",
      model: "google/gemini-4-neon",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "<think>The user greeted me. Reply politely.</think>\nHello! How can I help you today?",
            extra_content: {
              google: {
                thought: true,
                thought_signature: "SIG_NEON_INLINE_THINK"
              }
            }
          },
          finish_reason: "stop"
        }
      ]
    })
    const out1 = JSON.parse(
      rewriteVertexThoughtJsonPayload(rawWithThoughtFlag, { modelId: "google/gemini-4-neon" })
    ) as { choices: Array<{ message: Record<string, unknown> }> }
    expect(out1.choices[0]!.message["content"]).toBe("Hello! How can I help you today?")
    expect(out1.choices[0]!.message["reasoning_content"]).toBe(
      "The user greeted me. Reply politely."
    )
    expect(
      ((out1.choices[0]!.message["extra_content"] as Record<string, unknown>)["google"] as Record<
        string,
        unknown
      >)["thought"]
    ).toBeUndefined()

    const rawOnlyReasoningField = JSON.stringify({
      id: "chatcmpl-neon-2",
      model: "google/gemini-4-neon",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            reasoning_content: "<think>Check greeting.</think>Hello! How can I help you today?"
          },
          finish_reason: "stop"
        }
      ]
    })
    const out2 = JSON.parse(
      rewriteVertexThoughtJsonPayload(rawOnlyReasoningField, { modelId: "google/gemini-4-neon" })
    ) as { choices: Array<{ message: Record<string, unknown> }> }
    expect(out2.choices[0]!.message["content"]).toBe("Hello! How can I help you today?")
    expect(out2.choices[0]!.message["reasoning_content"]).toBe("Check greeting.")

    const rawWithoutFlag = JSON.stringify({
      id: "chatcmpl-neon-3",
      model: "google/gemini-4-neon",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "<think>Internal reasoning</think>\n\nFinal answer."
          },
          finish_reason: "stop"
        }
      ]
    })
    const out3 = JSON.parse(
      rewriteVertexThoughtJsonPayload(rawWithoutFlag, { modelId: "google/gemini-4-neon" })
    ) as { choices: Array<{ message: Record<string, unknown> }> }
    expect(out3.choices[0]!.message["content"]).toBe("Final answer.")
    expect(out3.choices[0]!.message["reasoning_content"]).toBe("Internal reasoning")
  })
})
