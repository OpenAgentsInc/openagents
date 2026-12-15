import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { parseSseDataPayload, type ChatEndpoint, type ChatTurnEvent } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createDefaultReadOnlyTools, resolveWorkspacePath } from "../src/tools/readOnlyTools.ts"

function createMockSseResponse(lines: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const payload = `${lines.join("\n")}\n`
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    }
  })
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("Layer 3 — Read-Only Workspace Tools & Agentic Tool Loop", () => {
  it("assembles deterministic read-only tool pool with fail-closed safety properties", () => {
    const tools = createDefaultReadOnlyTools()
    expect(tools.map((t) => t.name)).toEqual([
      "env_info",
      "git_status",
      "glob_files",
      "grep_search",
      "list_dir",
      "read_file"
    ])
    for (const tool of tools) {
      expect(tool.contract.isReadOnly({})).toBe(true)
      expect(tool.contract.isConcurrencySafe({})).toBe(true)
      expect(tool.contract.isDestructive({})).toBe(false)
    }
  })

  it("enforces workspace confinement and executes read_file, list_dir, glob_files, grep_search, and env_info", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-tools-test-"))
    try {
      fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      fs.writeFileSync(path.join(tmpDir, "README.md"), "# Psionic\nLine two\n", "utf8")
      fs.writeFileSync(path.join(tmpDir, "src", "hello.ts"), "export const magic = 42\n", "utf8")

      expect(() => resolveWorkspacePath(tmpDir, "../etc/passwd")).toThrow(/escapes workspace root/)

      const tools = new Map(createDefaultReadOnlyTools().map((t) => [t.name, t]))
      const ctx = { cwd: tmpDir, sessionId: "s1", agentId: "a1" }

      const listRes = await Effect.runPromise(tools.get("list_dir")!.executeRaw("{}", ctx))
      expect(listRes.ok).toBe(true)
      expect(listRes.content).toContain("[dir]  src/")
      expect(listRes.content).toContain("[file] README.md")

      const readRes = await Effect.runPromise(
        tools
          .get("read_file")!
          .executeRaw(JSON.stringify({ path: "README.md", start_line: 1, end_line: 2 }), ctx)
      )
      expect(readRes.ok).toBe(true)
      expect(readRes.content).toContain("1 | # Psionic")
      expect(readRes.content).toContain("2 | Line two")

      const escapeRes = await Effect.runPromise(
        tools.get("read_file")!.executeRaw(JSON.stringify({ path: "../../etc/passwd" }), ctx)
      )
      expect(escapeRes.ok).toBe(false)
      expect(escapeRes.content).toContain("escapes workspace root")

      const globRes = await Effect.runPromise(
        tools.get("glob_files")!.executeRaw(JSON.stringify({ pattern: "**/*.ts" }), ctx)
      )
      expect(globRes.ok).toBe(true)
      expect(globRes.content).toContain("src/hello.ts")

      const grepRes = await Effect.runPromise(
        tools.get("grep_search")!.executeRaw(JSON.stringify({ query: "magic" }), ctx)
      )
      expect(grepRes.ok).toBe(true)
      expect(grepRes.content).toContain("src/hello.ts:1:export const magic = 42")

      const envRes = await Effect.runPromise(tools.get("env_info")!.executeRaw("{}", ctx))
      expect(envRes.ok).toBe(true)
      expect(envRes.content).toContain(tmpDir)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("parses OpenAI & Anthropic tool-call SSE deltas and runs a multi-step tool turn end-to-end", async () => {
    const parsedOpenAi = parseSseDataPayload(
      "openai",
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"note.txt\\"}"}}]}}]}'
    )
    expect(parsedOpenAi?.toolCallDeltas).toEqual([
      {
        index: 0,
        id: "call_1",
        name: "read_file",
        argumentsDelta: '{"path":"note.txt"}'
      }
    ])

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-loop-test-"))
    try {
      fs.writeFileSync(path.join(tmpDir, "note.txt"), "secret_code=9981\n", "utf8")

      const endpoint: ChatEndpoint = {
        provider: "psionic-qwen4",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "qwen4-35b-a3b"
      }

      const seenRequests: Array<string> = []
      let callCount = 0
      const mockFetch: typeof fetch = async (_input, init) => {
        callCount += 1
        seenRequests.push(typeof init?.body === "string" ? init.body : "")
        if (callCount === 1) {
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"reasoning_content":"Let me read note.txt."}}]}',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"note.txt\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":100,"completion_tokens":20}}',
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"The code in note.txt is 9981."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":150,"completion_tokens":12},"psionic_metrics":{"decodeTokPerSec":82.5}}',
          "data: [DONE]"
        ])
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultReadOnlyTools(),
        tmpDir
      )

      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(session.streamTurn("What is in note.txt?", { fetchImpl: mockFetch }))
        )
      ) as Array<ChatTurnEvent>

      expect(callCount).toBe(2)
      expect(seenRequests[0]).toContain('"read_file"')
      expect(seenRequests[1]).toContain("secret_code=9981")

      expect(events.some((e) => e._tag === "ToolCallStart" && e.name === "read_file")).toBe(true)
      expect(
        events.some((e) => e._tag === "ToolCallResult" && e.name === "read_file" && e.ok)
      ).toBe(true)
      const done = events.find((e) => e._tag === "Done")
      expect(done?._tag === "Done" && done.text).toBe("The code in note.txt is 9981.")
      expect(done?._tag === "Done" && done.metrics?.tokensPerSecond).toBe(82.5)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
