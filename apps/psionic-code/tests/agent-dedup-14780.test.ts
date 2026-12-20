import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  BATCH_DISALLOWED_TOOL_NAMES as AGENT_BATCH_DISALLOWED,
  createExecuteBatchWorkspaceTool as agentCreateExecuteBatchWorkspaceTool
} from "@openagentsinc/agent/tools/executeBatch.ts"
import {
  createReadPdfWorkspaceTool as agentCreateReadPdfWorkspaceTool,
  DEFAULT_PDF_INFO_MAX_PAGES,
  DEFAULT_PDF_TEXT_MAX_PAGES,
  EXPLICIT_PDF_TEXT_MAX_PAGES,
  isNonPdfProviderId
} from "@openagentsinc/agent/tools/readPdf.ts"
import {
  isReadOnlyShellCommand,
  toWireToolDefinitions
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import {
  parseNonStreamingCompletionResponse,
  parsePsionicQwen4SseStatusLine,
  streamChatTurn,
  type ChatEndpoint,
  type ChatTurnEvent
} from "../src/chat/provider.ts"
import {
  convertMcpInputSchema,
  refreshMcpOAuthGrant,
  type StoredMcpOAuthGrant
} from "../src/mcp/client.ts"
import {
  BATCH_DISALLOWED_TOOL_NAMES,
  createExecuteBatchWorkspaceTool
} from "../src/tools/executeBatchTool.ts"
import { createReadPdfWorkspaceTool } from "@openagentsinc/agent/tools/readPdf.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "..", "..", "..")

describe("#14780 — @openagentsinc/agent & psionic-code tool/parser/MCP consolidation", () => {
  it("keeps workspaceTools.ts under 400 lines as a clean facade over cohesive workspace/* submodules", () => {
    const facadePath = path.join(REPO_ROOT, "packages/agent/src/tools/workspaceTools.ts")
    const facadeLines = fs.readFileSync(facadePath, "utf8").split(/\r?\n/).length
    expect(facadeLines).toBeLessThan(400)

    for (const sub of [
      "types.ts",
      "pathConfinement.ts",
      "shellReadOnly.ts",
      "osSandbox.ts",
      "fileTools.ts",
      "searchTools.ts",
      "bashTool.ts"
    ]) {
      const subPath = path.join(REPO_ROOT, "packages/agent/src/tools/workspace", sub)
      expect(fs.existsSync(subPath), `missing workspace/${sub}`).toBe(true)
    }

    // RC-01 bare-only env / printenv read-only invariants preserved
    expect(isReadOnlyShellCommand("env")).toBe(true)
    expect(isReadOnlyShellCommand("printenv")).toBe(true)
    expect(isReadOnlyShellCommand("env FOO=1 sh -c id")).toBe(false)
    expect(isReadOnlyShellCommand("printenv SECRET_KEY")).toBe(false)
  })

  it("shares identical executeBatch and readPdf implementations & constants with @openagentsinc/agent", () => {
    expect(BATCH_DISALLOWED_TOOL_NAMES).toBe(AGENT_BATCH_DISALLOWED)
    expect(createExecuteBatchWorkspaceTool).toBe(agentCreateExecuteBatchWorkspaceTool)
    expect(createReadPdfWorkspaceTool).toBe(agentCreateReadPdfWorkspaceTool)

    expect(DEFAULT_PDF_TEXT_MAX_PAGES).toBe(20)
    expect(EXPLICIT_PDF_TEXT_MAX_PAGES).toBe(100)
    expect(DEFAULT_PDF_INFO_MAX_PAGES).toBe(25)

    expect(isNonPdfProviderId("psionic")).toBe(true)
    expect(isNonPdfProviderId("psionic-pq4a")).toBe(true)
    expect(isNonPdfProviderId("psionic-qwen4")).toBe(true)
    expect(isNonPdfProviderId("openagents")).toBe(false)
  })

  it("recovers chunk-split Qwen4 <tool_call> XML in streamChatTurn with schema-typed args while ignoring <think> examples", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const wireTools = toWireToolDefinitions(createDefaultWorkspaceTools({ readOnly: true }))

    const sseFrames = [
      ': oa-status {"phase":"prefill","prompt_tokens":512,"cached_tokens":384}',
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content:
                "<think>I will not emit <tool_call><function=bash><parameter=command>rm -rf /</parameter></function></tool_call> here.</think>Checking file now.\n<tool_"
            },
            finish_reason: null
          }
        ]
      })}`,
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content:
                "call>\n<function=read>\n<parameter=filePath>\nsrc/index.ts\n</parameter>\n<parameter=offset>\n15\n</parameter>\n</function>\n</tool_call>"
            },
            finish_reason: null
          }
        ]
      })}`,
      `data: ${JSON.stringify({
        choices: [{ delta: {}, finish_reason: "stop" }]
      })}`,
      "data: [DONE]"
    ]

    expect(parsePsionicQwen4SseStatusLine(sseFrames[0]!)).toEqual({
      phase: "prefill",
      promptTokens: 512,
      cachedTokens: 384
    })

    const mockFetch: typeof fetch = async () => {
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const frame of sseFrames) {
            controller.enqueue(encoder.encode(`${frame}\n\n`))
          }
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    const events: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      streamChatTurn(endpoint, [{ role: "user", content: "read src/index.ts" }], {
        tools: wireTools,
        fetchImpl: mockFetch
      }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            events.push(ev)
          })
        )
      )
    )

    const readyEvents = events.filter(
      (e): e is Extract<ChatTurnEvent, { readonly _tag: "ToolCallReady" }> =>
        e._tag === "ToolCallReady"
    )
    expect(readyEvents).toHaveLength(1)
    expect(readyEvents[0]!.call.name).toBe("read")
    expect(JSON.parse(readyEvents[0]!.call.arguments)).toEqual({
      filePath: "src/index.ts",
      offset: 15
    })

    const doneEvent = events.find(
      (e): e is Extract<ChatTurnEvent, { readonly _tag: "Done" }> => e._tag === "Done"
    )
    expect(doneEvent).toBeDefined()
    expect(doneEvent!.text).toBe("Checking file now.")
    expect(doneEvent!.reasoning).toContain("I will not emit")
    expect(doneEvent!.finishReason).toBe("tool_calls")
    expect(doneEvent!.toolCalls).toHaveLength(1)
    expect(doneEvent!.toolCalls?.[0]?.name).toBe("read")
  })

  it("recovers Qwen4 <tool_call> XML in parseNonStreamingCompletionResponse with schema-typed args", () => {
    const wireTools = toWireToolDefinitions(createDefaultWorkspaceTools({ readOnly: true }))
    const parsed = parseNonStreamingCompletionResponse(
      "openai",
      {
        choices: [
          {
            message: {
              role: "assistant",
              content:
                "<think>Need line 5</think>Reading lines.\n<tool_call>\n<function=read>\n<parameter=filePath>\nREADME.md\n</parameter>\n<parameter=limit>\n25\n</parameter>\n</function>\n</tool_call>"
            },
            finish_reason: "stop"
          }
        ],
        usage: { prompt_tokens: 100, completion_tokens: 40 }
      },
      "local/pq4a",
      50,
      wireTools
    )

    expect(parsed).toBeDefined()
    expect(parsed!.reasoning).toBe("Need line 5")
    expect(parsed!.text).toBe("Reading lines.")
    expect(parsed!.finishReason).toBe("tool_calls")
    expect(parsed!.toolCalls).toHaveLength(1)
    expect(parsed!.toolCalls[0]!.name).toBe("read")
    expect(JSON.parse(parsed!.toolCalls[0]!.arguments)).toEqual({
      filePath: "README.md",
      limit: 25
    })
  })

  it("shares MCP schema conversion and OAuth refresh token exchange cleanly", async () => {
    const schema = convertMcpInputSchema({
      properties: {
        limit: { type: "integer", description: "Max items" },
        tags: { items: { type: "string" } }
      },
      required: ["limit"]
    })
    expect(schema.required).toEqual(["limit"])
    expect(schema.properties["limit"]?.type).toBe("integer")
    expect(schema.properties["tags"]?.type).toBe("array")

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "dedup-mcp-oauth-"))
    try {
      const initialGrant: StoredMcpOAuthGrant = {
        serverKey: "local-mcp",
        resourceUrl: "http://127.0.0.1:19999/mcp",
        issuer: "http://127.0.0.1:19999",
        authorizationEndpoint: "http://127.0.0.1:19999/authorize",
        tokenEndpoint: "http://127.0.0.1:19999/token",
        clientId: "client-1",
        redirectUri: "http://127.0.0.1:4302/oauth/callback",
        scopes: ["mcp:read"],
        resourceUri: "http://127.0.0.1:19999/mcp",
        accessToken: "old-access",
        refreshToken: "refresh-1",
        tokenType: "Bearer",
        updatedAtMs: 1_000
      }

      const refreshed = await refreshMcpOAuthGrant(initialGrant, {
        homeDir: tmpHome,
        nowMs: 5_000,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              access_token: "new-access-token",
              refresh_token: "refresh-2",
              token_type: "Bearer",
              expires_in: 3600
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
      })
      expect(refreshed.accessToken).toBe("new-access-token")
      expect(refreshed.refreshToken).toBe("refresh-2")
      expect(refreshed.expiresAtMs).toBe(3_605_000)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
