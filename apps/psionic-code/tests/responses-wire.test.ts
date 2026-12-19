import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  ChatTurnEvent,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  buildProviderRequestSpec,
  buildResponsesRequestBody,
  createResponsesSseStateMachine,
  extractCustomToolInput,
  parseNonStreamingCompletionResponse,
  probeServerInfoEndpoints,
  requestNonStreamingChatTurn,
  streamChatTurn,
  type ChatEndpoint,
  type ChatMessage
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import {
  CloudEndpointBlockedError,
  isForbiddenCloudEndpointUrl
} from "../src/runtime/localInferenceGuard.ts"
import { createDefaultWorkspaceTools, type ToolWireDefinition } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function buildResponsesSseBody(events: ReadonlyArray<Record<string, unknown>>): string {
  return events
    .map((ev) => {
      const eventName = typeof ev["type"] === "string" ? ev["type"] : "message"
      return `event: ${eventName}\ndata: ${JSON.stringify(ev)}\n\n`
    })
    .join("")
}

const SAMPLE_READ_TOOL: ToolWireDefinition = {
  name: "read",
  description: "Read a workspace file",
  parameters: {
    type: "object",
    properties: {
      filePath: { type: "string", description: "Target path" }
    },
    required: ["filePath"]
  }
}

const SAMPLE_APPLY_PATCH_TOOL: ToolWireDefinition = {
  name: "apply_patch",
  description: "Apply a unified patch to the workspace",
  kind: "custom",
  format: {
    type: "grammar",
    syntax: "lark",
    definition: "start: /\\*\\*\\* Begin Patch[\\s\\S]+\\*\\*\\* End Patch/"
  },
  parameters: {
    type: "object",
    properties: {
      input: { type: "string", description: "Patch payload" }
    },
    required: ["input"]
  }
}

describe("/v1/responses pure wire serializer & SSE state machine", () => {
  it("serializes stateless store=false /v1/responses requests with encrypted reasoning replay and custom tools", () => {
    const messages: ReadonlyArray<ChatMessage> = [
      {
        role: "system",
        content: `Static rules\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\nWorkspace: /repo`
      },
      {
        role: "user",
        content: "Inspect and patch foo.ts"
      },
      {
        role: "assistant",
        content: "Checking foo.ts first.",
        reasoningContent: "Need to read foo.ts before patching.",
        reasoningEncryptedContent: "sglang-reasoning-v1.enc_blob_round_1",
        reasoningItemId: "rs_turn_1",
        toolCalls: [
          {
            id: "call_read_1",
            name: "read",
            arguments: '{"filePath":"foo.ts"}',
            kind: "function"
          },
          {
            id: "call_patch_1",
            name: "apply_patch",
            arguments: JSON.stringify({
              input: "*** Begin Patch\n*** Update File: foo.ts\n*** End Patch"
            }),
            kind: "custom"
          }
        ]
      },
      {
        role: "tool",
        toolCallId: "call_read_1",
        toolName: "read",
        content: "export const x = 1\n"
      },
      {
        role: "tool",
        toolCallId: "call_patch_1",
        toolName: "apply_patch",
        content: "Applied patch cleanly."
      }
    ]

    const payload = buildResponsesRequestBody({
      model: "qvac/deepseek-v4.1-flash",
      messages,
      tools: [SAMPLE_READ_TOOL, SAMPLE_APPLY_PATCH_TOOL],
      toolChoice: "auto",
      reasoningEffort: "high",
      stream: true
    })

    expect(payload.model).toBe("qvac/deepseek-v4.1-flash")
    expect(payload.store).toBe(false)
    expect(payload.stream).toBe(true)
    expect(payload.include).toEqual(["reasoning.encrypted_content"])
    expect(payload.instructions).toBe("Static rules\n\nWorkspace: /repo")
    expect(payload.parallel_tool_calls).toBe(true)
    expect(payload.reasoning).toEqual({ effort: "high", summary: "auto" })
    expect(payload.tools).toEqual([
      {
        type: "function",
        name: "read",
        description: "Read a workspace file",
        parameters: SAMPLE_READ_TOOL.parameters
      },
      {
        type: "custom",
        name: "apply_patch",
        description: "Apply a unified patch to the workspace",
        format: SAMPLE_APPLY_PATCH_TOOL.format
      }
    ])

    expect(payload.input).toEqual([
      { type: "message", role: "user", content: "Inspect and patch foo.ts" },
      {
        type: "reasoning",
        id: "rs_turn_1",
        summary: [{ type: "summary_text", text: "Need to read foo.ts before patching." }],
        encrypted_content: "sglang-reasoning-v1.enc_blob_round_1"
      },
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Checking foo.ts first." }]
      },
      {
        type: "function_call",
        call_id: "call_read_1",
        name: "read",
        arguments: '{"filePath":"foo.ts"}'
      },
      {
        type: "custom_tool_call",
        call_id: "call_patch_1",
        name: "apply_patch",
        input: "*** Begin Patch\n*** Update File: foo.ts\n*** End Patch"
      },
      {
        type: "function_call_output",
        call_id: "call_read_1",
        output: "export const x = 1\n"
      },
      {
        type: "custom_tool_call_output",
        call_id: "call_patch_1",
        output: "Applied patch cleanly."
      }
    ])

    const offPayload = buildResponsesRequestBody({
      model: "qvac/qwen3.8",
      messages: [{ role: "user", content: "ping" }],
      reasoningEffort: "off"
    })
    expect(offPayload.reasoning).toEqual({ effort: "none", summary: "auto" })

    const autoPayload = buildResponsesRequestBody({
      model: "qvac/qwen3.8",
      messages: [{ role: "user", content: "ping" }],
      reasoningEffort: "auto"
    })
    expect(autoPayload.reasoning).toBeUndefined()
  })

  it("streams response.* SSE events without [DONE], extracting encrypted_content, custom tool calls, tiered cache details, and num_retractions", async () => {
    const patchBody = '*** Begin Patch\n*** Add File: hello.txt\n+"quoted" line\n*** End Patch\n'
    const sseStream = buildResponsesSseBody([
      {
        type: "response.created",
        response: { id: "resp_01", object: "response", status: "in_progress" }
      },
      {
        type: "response.in_progress",
        response: { id: "resp_01", object: "response", status: "in_progress" }
      },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: {
          id: "rs_99",
          type: "reasoning",
          summary: [],
          content: [],
          encrypted_content: null,
          status: "in_progress"
        }
      },
      {
        type: "response.reasoning_summary_text.delta",
        item_id: "rs_99",
        output_index: 0,
        summary_index: 0,
        delta: "Planning "
      },
      {
        type: "response.reasoning_text.delta",
        item_id: "rs_99",
        output_index: 0,
        content_index: 0,
        delta: "patch."
      },
      {
        type: "response.output_item.done",
        output_index: 0,
        item: {
          id: "rs_99",
          type: "reasoning",
          summary: [{ type: "summary_text", text: "Planning patch." }],
          encrypted_content: "sglang-reasoning-v1.opaque_state_xyz",
          status: "completed"
        }
      },
      {
        type: "response.output_item.added",
        output_index: 1,
        item: {
          id: "msg_01",
          type: "message",
          role: "assistant",
          content: [],
          status: "in_progress"
        }
      },
      {
        type: "response.output_text.delta",
        item_id: "msg_01",
        output_index: 1,
        content_index: 0,
        delta: "Applying patch now."
      },
      {
        type: "response.output_text.done",
        item_id: "msg_01",
        output_index: 1,
        content_index: 0,
        text: "Applying patch now."
      },
      {
        type: "response.output_item.added",
        output_index: 2,
        item: {
          id: "fc_01",
          call_id: "call_fn_01",
          name: "read",
          type: "function_call",
          arguments: "",
          status: "in_progress"
        }
      },
      {
        type: "response.function_call_arguments.delta",
        item_id: "fc_01",
        output_index: 2,
        delta: '{"filePath":'
      },
      {
        type: "response.function_call_arguments.delta",
        item_id: "fc_01",
        output_index: 2,
        delta: '"README.md"}'
      },
      {
        type: "response.function_call_arguments.done",
        item_id: "fc_01",
        output_index: 2,
        name: "read",
        arguments: '{"filePath":"README.md"}'
      },
      {
        type: "response.output_item.done",
        output_index: 2,
        item: {
          id: "fc_01",
          call_id: "call_fn_01",
          name: "read",
          type: "function_call",
          arguments: '{"filePath":"README.md"}',
          status: "completed"
        }
      },
      {
        type: "response.output_item.added",
        output_index: 3,
        item: {
          id: "ctc_01",
          call_id: "call_custom_01",
          name: "apply_patch",
          type: "custom_tool_call",
          input: ""
        }
      },
      {
        type: "response.custom_tool_call_input.delta",
        item_id: "ctc_01",
        output_index: 3,
        delta: patchBody.slice(0, 24)
      },
      {
        type: "response.custom_tool_call_input.delta",
        item_id: "ctc_01",
        output_index: 3,
        delta: patchBody.slice(24)
      },
      {
        type: "response.custom_tool_call_input.done",
        item_id: "ctc_01",
        output_index: 3,
        input: patchBody
      },
      {
        type: "response.output_item.done",
        output_index: 3,
        item: {
          id: "ctc_01",
          call_id: "call_custom_01",
          name: "apply_patch",
          type: "custom_tool_call",
          input: patchBody
        }
      },
      {
        type: "response.completed",
        response: {
          id: "resp_01",
          object: "response",
          status: "completed",
          model: "local/pq4a",
          usage: {
            input_tokens: 1024,
            output_tokens: 96,
            total_tokens: 1120,
            input_tokens_details: {
              cached_tokens: 896,
              cached_tokens_details: { device: 512, host: 256, l3: 128 }
            },
            output_tokens_details: { reasoning_tokens: 28 }
          },
          meta_info: {
            num_retractions: 2,
            cached_tokens: 896,
            cached_tokens_details: { device: 512, host: 256, l3: 128 }
          }
        }
      }
    ])

    const endpoint: ChatEndpoint = {
      provider: "local-grid",
      protocol: "openai-responses",
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a"
    }

    let capturedUrl = ""
    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(endpoint, [{ role: "user", content: "go" }], {
            tools: [SAMPLE_READ_TOOL, SAMPLE_APPLY_PATCH_TOOL],
            reasoningEffort: "medium",
            fetchImpl: async (input) => {
              capturedUrl = String(input)
              return new Response(sseStream, {
                status: 200,
                headers: { "content-type": "text/event-stream" }
              })
            }
          })
        )
      )
    )

    expect(capturedUrl).toBe("http://127.0.0.1:18093/v1/responses")
    const readyCalls = events.filter(ChatTurnEvent.guards.ToolCallReady).map((e) => e.call)
    expect(readyCalls).toHaveLength(2)
    expect(readyCalls[0]).toEqual({
      id: "call_fn_01",
      name: "read",
      arguments: '{"filePath":"README.md"}',
      kind: "function"
    })
    expect(readyCalls[1]?.id).toBe("call_custom_01")
    expect(readyCalls[1]?.name).toBe("apply_patch")
    expect(readyCalls[1]?.kind).toBe("custom")
    expect(extractCustomToolInput(readyCalls[1]!.arguments)).toBe(patchBody)
    expect(JSON.parse(readyCalls[1]!.arguments)).toEqual({ input: patchBody })

    const done = events.find(ChatTurnEvent.guards.Done)
    expect(done).toBeDefined()
    expect(done?.truncated).toBeUndefined()
    expect(done?.text).toBe("Applying patch now.")
    expect(done?.reasoning).toBe("Planning patch.")
    expect(done?.reasoningItemId).toBe("rs_99")
    expect(done?.reasoningEncryptedContent).toBe("sglang-reasoning-v1.opaque_state_xyz")
    expect(done?.finishReason).toBe("tool_calls")
    expect(done?.usage).toEqual({
      inputTokens: 1024,
      outputTokens: 96,
      cachedInputTokens: 896,
      cachedTokensDetails: { device: 512, host: 256, l3: 128 },
      numRetractions: 2
    })
  })

  it("handles psionic-qwen4-serve compact response.function_call_arguments.done SSE events and EOF termination", async () => {
    const compactQwen4Sse = buildResponsesSseBody([
      {
        type: "response.reasoning_summary_text.delta",
        delta: "Checking environment."
      },
      {
        type: "response.function_call_arguments.done",
        call_id: "call_42_0",
        name: "env_info",
        arguments: "{}"
      },
      {
        type: "response.completed",
        response: {
          id: "resp-42",
          object: "response",
          status: "completed",
          model: "local/pq4a",
          usage: {
            prompt_tokens: 310,
            completion_tokens: 19,
            prompt_tokens_details: { cached_tokens: 280 }
          },
          psionic_metrics: {
            decodeTokPerSec: 88.4,
            ttftMs: 41.2,
            avgAccept: 3.75
          }
        }
      }
    ])

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai-responses",
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a"
    }

    const spec = buildProviderRequestSpec(
      endpoint,
      [{ role: "user", content: "env" }],
      [SAMPLE_READ_TOOL],
      "auto",
      "low",
      undefined,
      true
    )
    expect(spec.url).toBe("http://127.0.0.1:18093/v1/responses")

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(endpoint, [{ role: "user", content: "env" }], {
            fetchImpl: async () =>
              new Response(compactQwen4Sse, {
                status: 200,
                headers: { "content-type": "text/event-stream" }
              })
          })
        )
      )
    )

    const done = events.find(ChatTurnEvent.guards.Done)
    expect(done?.reasoning).toBe("Checking environment.")
    expect(done?.toolCalls).toEqual([
      {
        id: "call_42_0",
        name: "env_info",
        arguments: "{}",
        kind: "function"
      }
    ])
    expect(done?.usage).toEqual({
      inputTokens: 310,
      outputTokens: 19,
      cachedInputTokens: 280
    })
    expect(done?.metrics?.tokensPerSecond).toBe(88.4)
    expect(done?.metrics?.avgAccept).toBe(3.75)

    // Verify clean EOF without response.completed after output_item.done
    const eofOnlySse = buildResponsesSseBody([
      {
        type: "response.output_item.done",
        output_index: 0,
        item: {
          id: "msg_eof",
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Clean EOF reply." }],
          status: "completed"
        }
      }
    ])
    const eofEvents = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(endpoint, [{ role: "user", content: "hi" }], {
            fetchImpl: async () =>
              new Response(eofOnlySse, {
                status: 200,
                headers: { "content-type": "text/event-stream" }
              })
          })
        )
      )
    )
    const eofDone = eofEvents.find(ChatTurnEvent.guards.Done)
    expect(eofDone?.text).toBe("Clean EOF reply.")
    expect(eofDone?.truncated).toBeUndefined()
  })

  it("round-trips reasoning.encrypted_content and tool outputs across a multi-turn ChatSession tool loop when store=false", async () => {
    const tmpWorkspace = makeTempDir("psi-resp-session-")
    fs.writeFileSync(path.join(tmpWorkspace, "target.txt"), "PSIONIC_MAGIC_42\n", "utf8")

    const endpoint: ChatEndpoint = {
      provider: "local-responses-test",
      protocol: "openai-responses",
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a"
    }

    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpWorkspace,
      undefined,
      { decisionSettings: { enabled: false }, loadSettingsPermissions: false }
    )

    const capturedRequestBodies: Array<Record<string, unknown>> = []
    let round = 0
    const fetchImpl: typeof fetch = async (_input, init) => {
      round += 1
      capturedRequestBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
      if (round === 1) {
        return new Response(
          buildResponsesSseBody([
            {
              type: "response.output_item.added",
              output_index: 0,
              item: { id: "rs_round1", type: "reasoning", status: "in_progress" }
            },
            {
              type: "response.reasoning_summary_text.delta",
              item_id: "rs_round1",
              delta: "Read target.txt to inspect magic token."
            },
            {
              type: "response.output_item.done",
              output_index: 0,
              item: {
                id: "rs_round1",
                type: "reasoning",
                summary: [{ type: "summary_text", text: "Read target.txt to inspect magic token." }],
                encrypted_content: "sglang-reasoning-v1.round1_encrypted_trace",
                status: "completed"
              }
            },
            {
              type: "response.output_item.added",
              output_index: 1,
              item: {
                id: "fc_read1",
                call_id: "call_read_target",
                name: "read",
                type: "function_call",
                arguments: ""
              }
            },
            {
              type: "response.function_call_arguments.done",
              item_id: "fc_read1",
              output_index: 1,
              name: "read",
              arguments: JSON.stringify({ filePath: "target.txt" })
            },
            {
              type: "response.completed",
              response: {
                id: "resp_r1",
                object: "response",
                status: "completed",
                usage: {
                  input_tokens: 400,
                  output_tokens: 32,
                  input_tokens_details: {
                    cached_tokens: 320,
                    cached_tokens_details: { device: 320, host: 0, l3: 0 }
                  }
                },
                meta_info: { num_retractions: 1 }
              }
            }
          ]),
          { status: 200, headers: { "content-type": "text/event-stream" } }
        )
      }

      return new Response(
        buildResponsesSseBody([
          {
            type: "response.output_item.done",
            output_index: 0,
            item: {
              id: "rs_round2",
              type: "reasoning",
              summary: [{ type: "summary_text", text: "Verified magic value." }],
              encrypted_content: "sglang-reasoning-v1.round2_encrypted_trace",
              status: "completed"
            }
          },
          {
            type: "response.output_text.delta",
            delta: "The file contains PSIONIC_MAGIC_42."
          },
          {
            type: "response.completed",
            response: {
              id: "resp_r2",
              object: "response",
              status: "completed",
              usage: {
                input_tokens: 480,
                output_tokens: 20,
                input_tokens_details: {
                  cached_tokens: 440,
                  cached_tokens_details: { device: 400, host: 40, l3: 0 }
                }
              },
              meta_info: { num_retractions: 0 }
            }
          }
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )
    }

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(session.streamTurn("What is in target.txt?", { fetchImpl }))
      )
    )

    expect(capturedRequestBodies).toHaveLength(2)
    expect(capturedRequestBodies[0]?.["store"]).toBe(false)
    expect(capturedRequestBodies[0]?.["include"]).toEqual(["reasoning.encrypted_content"])

    const round2Input = capturedRequestBodies[1]?.["input"] as ReadonlyArray<Record<string, unknown>>
    expect(Array.isArray(round2Input)).toBe(true)

    const replayedReasoning = round2Input.find((item) => item["type"] === "reasoning")
    expect(replayedReasoning).toEqual({
      type: "reasoning",
      id: "rs_round1",
      summary: [{ type: "summary_text", text: "Read target.txt to inspect magic token." }],
      encrypted_content: "sglang-reasoning-v1.round1_encrypted_trace"
    })

    const replayedCall = round2Input.find((item) => item["type"] === "function_call")
    expect(replayedCall).toMatchObject({
      type: "function_call",
      call_id: "call_read_target",
      name: "read"
    })

    const replayedOutput = round2Input.find((item) => item["type"] === "function_call_output")
    expect(replayedOutput?.["call_id"]).toBe("call_read_target")
    expect(String(replayedOutput?.["output"] ?? "")).toContain("PSIONIC_MAGIC_42")

    const finalDone = events.find(ChatTurnEvent.guards.Done)
    expect(finalDone?.text).toBe("The file contains PSIONIC_MAGIC_42.")
    expect(finalDone?.reasoningEncryptedContent).toBe("sglang-reasoning-v1.round2_encrypted_trace")
    expect(finalDone?.usage?.cachedTokensDetails).toEqual({ device: 720, host: 40, l3: 0 })
    expect(finalDone?.usage?.numRetractions).toBe(1)
  })

  it("parses non-streaming /v1/responses payloads and surfaces response.failed stream errors", async () => {
    const nonStreamPayload = {
      id: "resp_ns_1",
      object: "response",
      status: "completed",
      output: [
        {
          id: "rs_ns_1",
          type: "reasoning",
          summary: [{ type: "summary_text", text: "Quick check." }],
          encrypted_content: "sglang-reasoning-v1.ns_enc"
        },
        {
          id: "ctc_ns_1",
          call_id: "call_patch_ns",
          name: "apply_patch",
          type: "custom_tool_call",
          input: "*** Begin Patch\n*** End Patch"
        }
      ],
      usage: {
        input_tokens: 200,
        output_tokens: 25,
        input_tokens_details: {
          cached_tokens: 150,
          cached_tokens_details: { device: 100, host: 50, l3: 0 }
        }
      },
      meta_info: { num_retractions: 3 }
    }

    const parsed = parseNonStreamingCompletionResponse(
      "openai-responses",
      nonStreamPayload,
      "local/pq4a",
      50,
      [SAMPLE_APPLY_PATCH_TOOL]
    )
    expect(parsed).toBeDefined()
    expect(parsed?.reasoning).toBe("Quick check.")
    expect(parsed?.reasoningItemId).toBe("rs_ns_1")
    expect(parsed?.reasoningEncryptedContent).toBe("sglang-reasoning-v1.ns_enc")
    expect(parsed?.finishReason).toBe("tool_calls")
    expect(parsed?.toolCalls).toEqual([
      {
        id: "call_patch_ns",
        name: "apply_patch",
        arguments: JSON.stringify({ input: "*** Begin Patch\n*** End Patch" }),
        kind: "custom"
      }
    ])
    expect(parsed?.usage).toEqual({
      inputTokens: 200,
      outputTokens: 25,
      cachedInputTokens: 150,
      cachedTokensDetails: { device: 100, host: 50, l3: 0 },
      numRetractions: 3
    })

    const endpoint: ChatEndpoint = {
      provider: "local-ns",
      protocol: "openai-responses",
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a"
    }
    const viaHttp = await Effect.runPromise(
      requestNonStreamingChatTurn(endpoint, [{ role: "user", content: "patch" }], {
        tools: [SAMPLE_APPLY_PATCH_TOOL],
        fetchImpl: async () =>
          new Response(JSON.stringify(nonStreamPayload), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
      })
    )
    expect(viaHttp.reasoningEncryptedContent).toBe("sglang-reasoning-v1.ns_enc")

    const sm = createResponsesSseStateMachine()
    const failedChunk = sm.push(
      JSON.stringify({
        type: "response.failed",
        response: {
          id: "resp_fail",
          status: "failed",
          error: { code: "server_error", message: "KV pool exhausted" }
        }
      })
    )
    expect(failedChunk?.done).toBe(true)
    expect(failedChunk?.streamError?.message).toBe("KV pool exhausted")
  })

  it("discovers /server_info with /props fallback on loopback and blocks non-loopback probes when enforceLocalOnly=true", async () => {
    const seenUrls: Array<string> = []
    const summary = await probeServerInfoEndpoints("http://127.0.0.1:18093/v1", {
      enforceLocalOnly: true,
      fetchImpl: async (input) => {
        const url = String(input)
        seenUrls.push(url)
        if (url === "http://127.0.0.1:18093/server_info") {
          return new Response(
            JSON.stringify({
              ok: true,
              model_id: "local/pq4a",
              active_backend: "metal",
              max_ctx: 131072,
              max_slots: 4,
              capabilities: {
                responses_api: true,
                max_new_tokens_zero: true,
                tiered_cache_telemetry: true,
                strict_tools: false
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      }
    })

    expect(seenUrls).toEqual(["http://127.0.0.1:18093/server_info"])
    expect(summary).toEqual({
      modelId: "local/pq4a",
      activeBackend: "metal",
      contextLimit: 131072,
      maxSlots: 4,
      capabilities: {
        responsesApi: true,
        maxNewTokensZero: true,
        tieredCacheTelemetry: true,
        strictTools: false
      }
    })

    // Fallback to /props when /server_info returns 404
    const fallbackSummary = await probeServerInfoEndpoints("http://127.0.0.1:18093/v1", {
      enforceLocalOnly: true,
      fetchImpl: async (input) => {
        const url = String(input)
        if (url === "http://127.0.0.1:18093/props") {
          return new Response(
            JSON.stringify({
              model_id: "local/pq4a",
              max_ctx: 65536,
              max_slots: 2,
              dflash_ready: true
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      }
    })
    expect(fallbackSummary?.contextLimit).toBe(65536)
    expect(fallbackSummary?.maxSlots).toBe(2)
    expect(fallbackSummary?.capabilities?.speculativeDecoding).toBe(true)

    // Non-loopback URL MUST throw CloudEndpointBlockedError with zero fetch invocations when enforceLocalOnly=true
    let networkCalls = 0
    await expect(
      probeServerInfoEndpoints("https://grid-cluster.example.internal/v1", {
        enforceLocalOnly: true,
        fetchImpl: async () => {
          networkCalls += 1
          return new Response("{}", { status: 200 })
        }
      })
    ).rejects.toBeInstanceOf(CloudEndpointBlockedError)
    expect(networkCalls).toBe(0)

    // Trailing-dot & path-prefixed forbidden cloud endpoints are caught with zero network calls in both profiles
    const forbiddenCloudUrls = [
      `https://${["api", "openai", "com"].join(".")}/v1`,
      `https://${["api", "openai", "com"].join(".")}./v1`,
      `https://${["api", "anthropic", "com"].join(".")}/v1`,
      `https://${["openagents", "com"].join(".")}/api/v1`,
      `https://${["staging", "openagents", "com"].join(".")}/api/v1`,
      `https://${["openrouter", "ai"].join(".")}/api/v1`,
      `https://${["api", "fireworks", "ai"].join(".")}/inference/v1`,
      `https://${["opencode", "ai"].join(".")}/inference/v1`
    ]
    for (const cloudUrl of forbiddenCloudUrls) {
      expect(isForbiddenCloudEndpointUrl(cloudUrl)).toBe(true)
      let leakedCalls = 0
      if (!isCloudFeatureEnabled()) {
        await expect(
          probeServerInfoEndpoints(cloudUrl, {
            apiKey: "sk-secret-must-never-leak",
            fetchImpl: async () => {
              leakedCalls += 1
              return new Response("{}", { status: 200 })
            }
          })
        ).rejects.toBeInstanceOf(CloudEndpointBlockedError)
      } else {
        const res = await probeServerInfoEndpoints(cloudUrl, {
          apiKey: "sk-secret-must-never-leak",
          fetchImpl: async () => {
            leakedCalls += 1
            return new Response("{}", { status: 200 })
          }
        })
        expect(res).toBeUndefined()
      }
      expect(leakedCalls).toBe(0)
    }
  })
})
