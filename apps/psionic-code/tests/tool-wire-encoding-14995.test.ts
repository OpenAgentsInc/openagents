import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  formatProviderHttpErrorMessage,
  legalizeOpenAiToolCallArgumentsJson,
  normalizeWireToolParameters,
  serializeOpenAiMessages,
  serializeOpenAiWireTools,
  type ChatEndpoint,
  type ChatMessage,
  type ProviderToolWireDefinition
} from "@openagentsinc/agent/psionic-engine/providers/index.ts"
import { ChatSession } from "../src/chat/session.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"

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

describe("Issue #14995 — OpenAI wire tool spec normalization, replay legalization & actionable 400 errors", () => {
  it("legalizes malformed, scalar, truncated, and double-encoded tool_calls arguments while preserving valid JSON verbatim", () => {
    const validRaw = '{"filePath":"src/index.ts","limit":20}'
    expect(legalizeOpenAiToolCallArgumentsJson(validRaw)).toBe(validRaw)
    expect(legalizeOpenAiToolCallArgumentsJson("")).toBe("{}")
    expect(legalizeOpenAiToolCallArgumentsJson("   ")).toBe("{}")
    expect(legalizeOpenAiToolCallArgumentsJson("{truncated")).toBe("{}")
    expect(legalizeOpenAiToolCallArgumentsJson("null")).toBe("{}")
    expect(legalizeOpenAiToolCallArgumentsJson("123")).toBe("{}")
    expect(legalizeOpenAiToolCallArgumentsJson("true")).toBe("{}")
    expect(legalizeOpenAiToolCallArgumentsJson('{"a":1,}')).toBe("{}")
    expect(legalizeOpenAiToolCallArgumentsJson(JSON.stringify('{"path":"a.ts"}'))).toBe(
      '{"path":"a.ts"}'
    )
    expect(legalizeOpenAiToolCallArgumentsJson({ ok: true })).toBe('{"ok":true}')
  })

  it("legalizes replayed tool_calls arguments on text-only Cloud PQ4A endpoints in serializeOpenAiMessages", () => {
    const pq4aEndpoint: Pick<ChatEndpoint, "model" | "baseUrl" | "provider" | "protocol"> = {
      model: "openagents/pq4a",
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1"
    }
    const messages: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Inspect openagentsAuth.ts" },
      {
        role: "assistant",
        content: "Let me check the OpenAgentsAuthError definition...",
        toolCalls: [
          { id: "call_1", name: "read", arguments: "{invalid" },
          { id: "call_2", name: "grep", arguments: "null" },
          { id: "call_3", name: "glob", arguments: '{"pattern":"*.ts"}' }
        ]
      },
      { role: "tool", toolCallId: "call_1", content: "error" },
      { role: "tool", toolCallId: "call_2", content: "error" },
      { role: "tool", toolCallId: "call_3", content: "ok" }
    ]

    const serialized = serializeOpenAiMessages(messages, false, pq4aEndpoint) as Array<{
      readonly role: string
      readonly tool_calls?: ReadonlyArray<{ readonly function: { readonly arguments: string } }>
    }>
    const assistantMsg = serialized.find((m) => m.role === "assistant")
    expect(assistantMsg?.tool_calls?.map((tc) => tc.function.arguments)).toEqual([
      "{}",
      "{}",
      '{"pattern":"*.ts"}'
    ])
  })

  it("normalizes missing required/properties in serializeOpenAiWireTools and drops invalid entries", () => {
    const validParams = {
      type: "object" as const,
      properties: { path: { type: "string" as const } },
      required: ["path"]
    }
    expect(normalizeWireToolParameters(validParams)).toBe(validParams)

    const tools = [
      {
        name: "dave_discover",
        description: "Discover Dave",
        parameters: {
          type: "object",
          properties: { daveNpub: { type: "string" } },
          additionalProperties: false
        }
      },
      {
        name: "mcp__project__bare_tool",
        description: undefined,
        parameters: undefined
      },
      null,
      { name: "   ", description: "nameless", parameters: { type: "object", properties: {}, required: [] } }
    ] as unknown as ReadonlyArray<ProviderToolWireDefinition>

    const wire = serializeOpenAiWireTools(tools)
    expect(wire).toHaveLength(2)
    expect(wire[0]).toEqual({
      type: "function",
      function: {
        name: "dave_discover",
        description: "Discover Dave",
        parameters: {
          type: "object",
          properties: { daveNpub: { type: "string" } },
          required: [],
          additionalProperties: false
        }
      }
    })
    expect(wire[1]).toEqual({
      type: "function",
      function: {
        name: "mcp__project__bare_tool",
        description: "",
        parameters: {
          type: "object",
          properties: {},
          required: []
        }
      }
    })
  })

  it("formats gateway HTTP 400 'chat encode failed' errors with suspect tool names and --bare / --strict-mcp-config workarounds", () => {
    const malformedMsg = formatProviderHttpErrorMessage({
      provider: "openagents",
      status: 400,
      errorText: '{"error":{"message":"chat encode failed: unsupported tool specification"}}',
      tools: [
        {
          name: "read",
          description: "Read file",
          parameters: { type: "object", properties: { filePath: { type: "string" } }, required: [] }
        },
        {
          name: "mcp__effect_ui__bad_tool",
          description: "Broken tool",
          parameters: { type: "string" } as unknown as ProviderToolWireDefinition["parameters"]
        }
      ]
    })
    expect(malformedMsg).toContain("chat encode failed: unsupported tool specification")
    expect(malformedMsg).toContain("mcp__effect_ui__bad_tool")
    expect(malformedMsg).toContain("--bare")
    expect(malformedMsg).toContain("--strict-mcp-config")

    const mcpSuspectMsg = formatProviderHttpErrorMessage({
      provider: "openagents",
      status: 400,
      errorText: '{"error":{"message":"chat encode failed: unsupported tool specification"}}',
      tools: [
        {
          name: "read",
          description: "Read file",
          parameters: { type: "object", properties: {}, required: [] }
        },
        {
          name: "mcp__effect_ui__inspect_tree",
          description: "Inspect UI tree",
          parameters: { type: "object", properties: {}, required: [] }
        }
      ]
    })
    expect(mcpSuspectMsg).toContain("mcp__effect_ui__inspect_tree")
    expect(mcpSuspectMsg).toContain("--bare")
    expect(mcpSuspectMsg).toContain("--strict-mcp-config")

    const nonToolError = formatProviderHttpErrorMessage({
      provider: "openagents",
      status: 429,
      errorText: "rate limit exceeded"
    })
    expect(nonToolError).toBe("openagents returned HTTP 429: rate limit exceeded")
  })

  it("completes a multi-round headless turn in a fixture project even after Round 1 emits malformed tool_call JSON, and surfaces tool+workaround if gateway still rejects", async () => {
    const projectDir = makeTempDir("psionic-14995-proj-")
    const homeDir = makeTempDir("psionic-14995-home-")
    fs.writeFileSync(path.join(projectDir, "AGENTS.md"), "# Fixture repo instructions\n", "utf8")
    fs.writeFileSync(
      path.join(projectDir, ".mcp.json"),
      JSON.stringify({ mcpServers: { "effect-ui": { type: "http", url: "http://127.0.0.1:1/mcp" } } }),
      "utf8"
    )
    fs.writeFileSync(path.join(projectDir, "sample.txt"), "hello-14995\n", "utf8")

    const sentBodies: Array<Record<string, unknown>> = []
    let callIdx = 0

    const strictMockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      sentBodies.push(body)

      // Enforce the exact psionic-qwen4-serve chat-encode.coax invariants we verified live:
      if (body["tools"] !== undefined) {
        if (!Array.isArray(body["tools"])) {
          return new Response(
            JSON.stringify({ error: { message: "chat encode failed: unsupported tool specification" } }),
            { status: 400, headers: { "content-type": "application/json" } }
          )
        }
        for (const tool of body["tools"] as Array<unknown>) {
          if (typeof tool !== "object" || tool === null || Array.isArray(tool)) {
            return new Response(
              JSON.stringify({ error: { message: "chat encode failed: unsupported tool specification" } }),
              { status: 400, headers: { "content-type": "application/json" } }
            )
          }
        }
      }
      for (const msg of (body["messages"] as Array<Record<string, unknown>>) ?? []) {
        if (msg["tool_calls"] !== undefined) {
          for (const tc of msg["tool_calls"] as Array<Record<string, unknown>>) {
            const fn = tc["function"] as Record<string, unknown> | undefined
            const rawArgs = typeof fn?.["arguments"] === "string" ? fn["arguments"] : ""
            try {
              const parsed: unknown = JSON.parse(rawArgs)
              if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                throw new Error("not object")
              }
            } catch {
              return new Response(
                JSON.stringify({ error: { message: "chat encode failed: unsupported tool specification" } }),
                { status: 400, headers: { "content-type": "application/json" } }
              )
            }
          }
        }
      }

      callIdx += 1
      const sse =
        callIdx === 1
          ? [
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      content: "Let me check sample.txt...",
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_malformed_1",
                          type: "function",
                          function: { name: "read", arguments: "{truncated-json" }
                        }
                      ]
                    }
                  }
                ]
              })}\n\n`,
              `data: ${JSON.stringify({
                choices: [{ delta: {}, finish_reason: "tool_calls" }],
                usage: { prompt_tokens: 100, completion_tokens: 20 }
              })}\n\n`,
              "data: [DONE]\n\n"
            ].join("")
          : [
              `data: ${JSON.stringify({
                choices: [{ delta: { content: "Recovered cleanly on round 2." } }]
              })}\n\n`,
              `data: ${JSON.stringify({
                choices: [{ delta: {}, finish_reason: "stop" }],
                usage: { prompt_tokens: 140, completion_tokens: 12 }
              })}\n\n`,
              "data: [DONE]\n\n"
            ].join("")

      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }) as typeof fetch

    const endpoint: ChatEndpoint = {
      model: "local/pq4a",
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18093/v1"
    }
    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      projectDir,
      undefined,
      { headless: true, bare: false, homeDir, trustedWorkspace: true }
    )
    const events = await Effect.runPromise(
      Stream.runCollect(session.streamTurn("Inspect sample.txt", { fetchImpl: strictMockFetch }))
    )
    const collected = Array.from(events)
      .filter((ev) => ev._tag === "Delta")
      .map((ev) => ev.text)
    expect(callIdx).toBe(2)
    expect(collected.join("")).toContain("Recovered cleanly on round 2.")
    expect(sentBodies).toHaveLength(2)

    // Verify actionable error when a gateway still returns HTTP 400 chat encode failed
    const stdoutChunks: Array<string> = []
    const rejectingFetch = (async (url: string | URL | Request) => {
      const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url
      if (urlStr.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(
        JSON.stringify({ error: { message: "chat encode failed: unsupported tool specification" } }),
        { status: 400, headers: { "content-type": "application/json" } }
      )
    }) as typeof fetch

    const exitCode = await runHeadlessPrompt({
      prompt: "Say hello",
      cwd: projectDir,
      homeDir,
      outputFormat: "json",
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      fetchImpl: rejectingFetch,
      noSessionPersistence: true,
      writeStdout: (s) => {
        stdoutChunks.push(s)
      },
      writeStderr: () => {}
    })
    expect(exitCode).toBe(1)
    const parsedOut = JSON.parse(stdoutChunks.join("")) as { readonly ok: boolean; readonly error?: string }
    expect(parsedOut.ok).toBe(false)
    expect(parsedOut.error).toContain("chat encode failed: unsupported tool specification")
    expect(parsedOut.error).toContain("Suspect tool(s):")
    expect(parsedOut.error).toContain("--bare")
    expect(parsedOut.error).toContain("--strict-mcp-config")
  })
})
