import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { parseSseDataPayload, type ChatEndpoint, type ChatTurnEvent } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript } from "../src/chat/transcript.ts"
import { createDefaultWorkspaceTools, resolveWorkspacePath } from "../src/tools/workspaceTools.ts"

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

describe("Layer 3 — Shared @openagentsinc/agent Workspace Tools & Agentic Loop", () => {
  it("assembles deterministic Desktop-synced read + write/shell tool pool with safety flags", () => {
    const tools = createDefaultWorkspaceTools()
    expect(tools.map((t) => t.name)).toEqual([
      "bash",
      "edit",
      "env_info",
      "exec_vm",
      "glob",
      "grep",
      "list",
      "read",
      "write"
    ])
    for (const tool of tools) {
      const isRead =
        tool.name === "env_info" ||
        tool.name === "exec_vm" ||
        tool.name === "glob" ||
        tool.name === "grep" ||
        tool.name === "list" ||
        tool.name === "read"
      expect(tool.isReadOnly()).toBe(isRead)
      expect(tool.isConcurrencySafe()).toBe(isRead)
      expect(tool.isDestructive()).toBe(!isRead)
    }

    const readOnlyPool = createDefaultWorkspaceTools({ readOnly: true })
    expect(readOnlyPool.map((t) => t.name)).toEqual([
      "env_info",
      "exec_vm",
      "glob",
      "grep",
      "list",
      "read"
    ])
  })

  it("enforces workspace/TCC confinement and executes read, list, glob, grep, write, edit, bash, and env_info", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-tools-test-"))
    try {
      fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      fs.writeFileSync(path.join(tmpDir, "README.md"), "# Psionic\nLine two\n", "utf8")
      fs.writeFileSync(path.join(tmpDir, "src", "hello.ts"), "export const magic = 42\n", "utf8")

      expect(() => resolveWorkspacePath(tmpDir, "../etc/passwd")).toThrow(/escapes workspace root/)

      const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
      const ctx = { cwd: tmpDir, sessionId: "s1", agentId: "a1" }

      // Read-only tools
      const listRes = await Effect.runPromise(tools.get("list")!.executeRaw("{}", ctx))
      expect(listRes.ok).toBe(true)
      expect(listRes.content).toContain("[dir]  src/")
      expect(listRes.content).toContain("[file] README.md")

      const readRes = await Effect.runPromise(
        tools
          .get("read")!
          .executeRaw(JSON.stringify({ filePath: "README.md", offset: 1, limit: 2 }), ctx)
      )
      expect(readRes.ok).toBe(true)
      expect(readRes.content).toMatch(/1#[0-9a-z]{2} \| # Psionic/)
      expect(readRes.content).toMatch(/2#[0-9a-z]{2} \| Line two/)

      const escapeRes = await Effect.runPromise(
        tools
          .get("read")!
          .executeRaw(JSON.stringify({ filePath: "../../etc/passwd" }), {
            ...ctx,
            confineWorkspace: true
          })
      )
      expect(escapeRes.ok).toBe(false)
      expect(escapeRes.content).toMatch(/escapes|Refused/)

      const globRes = await Effect.runPromise(
        tools.get("glob")!.executeRaw(JSON.stringify({ pattern: "**/*.ts" }), ctx)
      )
      expect(globRes.ok).toBe(true)
      expect(globRes.content).toContain("src/hello.ts")

      const grepRes = await Effect.runPromise(
        tools.get("grep")!.executeRaw(JSON.stringify({ pattern: "magic" }), ctx)
      )
      expect(grepRes.ok).toBe(true)
      expect(grepRes.content).toContain("src/hello.ts:1:export const magic = 42")

      const envRes = await Effect.runPromise(
        tools.get("env_info")!.executeRaw("{}", {
          ...ctx,
          model: "local/pq4a",
          modelLabel: "PQ4A — Psionic Qwen 4 Abliterated (Local Metal · v24_L11_24)",
          provider: "psionic-pq4a",
          mode: "local",
          endpointBaseUrl: "http://127.0.0.1:8093/v1"
        })
      )
      expect(envRes.ok).toBe(true)
      expect(envRes.content).toContain(tmpDir)
      expect(envRes.content).toContain("local/pq4a")
      expect(envRes.content).toContain("psionic-pq4a")

      // Write tool + Desktop checkEditIntegrity syntax grounding
      const writeRes = await Effect.runPromise(
        tools
          .get("write")!
          .executeRaw(
            JSON.stringify({ filePath: "src/created.ts", content: "export const ok = 1\n" }),
            ctx
          )
      )
      expect(writeRes.ok).toBe(true)
      expect(writeRes.mutated).toBe(true)
      expect(fs.readFileSync(path.join(tmpDir, "src", "created.ts"), "utf8")).toBe(
        "export const ok = 1\n"
      )

      const badJsonRes = await Effect.runPromise(
        tools
          .get("write")!
          .executeRaw(JSON.stringify({ filePath: "broken.json", content: "{bad json" }), ctx)
      )
      expect(badJsonRes.ok).toBe(true)
      expect(badJsonRes.content).toContain("Edit Integrity WARNING")

      // Edit tool (fail-closed missing target + clean unique replacement)
      const missingEdit = await Effect.runPromise(
        tools
          .get("edit")!
          .executeRaw(
            JSON.stringify({ filePath: "src/created.ts", oldString: "nope", newString: "yes" }),
            ctx
          )
      )
      expect(missingEdit.ok).toBe(false)

      const goodEdit = await Effect.runPromise(
        tools.get("edit")!.executeRaw(
          JSON.stringify({
            filePath: "src/created.ts",
            oldString: "export const ok = 1",
            newString: "export const ok = 2"
          }),
          ctx
        )
      )
      expect(goodEdit.ok).toBe(true)
      expect(goodEdit.mutated).toBe(true)
      expect(fs.readFileSync(path.join(tmpDir, "src", "created.ts"), "utf8")).toBe(
        "export const ok = 2\n"
      )

      // #14744: Literal preservation of JS String.prototype.replace special patterns ($&, $1, $$, $`, $')
      const specialFile = path.join(tmpDir, "src", "special.sh")
      fs.writeFileSync(specialFile, "alpha TOKEN beta\nalpha TOKEN beta\n", "utf8")
      const specialReplacement = "pid=$$ match=$& grp=$1 pre=$` post=$'"
      const singleSpecial = await Effect.runPromise(
        tools.get("edit")!.executeRaw(
          JSON.stringify({
            filePath: "src/special.sh",
            oldString: "alpha TOKEN beta\nalpha",
            newString: `${specialReplacement}\nalpha`
          }),
          ctx
        )
      )
      expect(singleSpecial.ok).toBe(true)
      expect(fs.readFileSync(specialFile, "utf8")).toBe(
        `${specialReplacement}\nalpha TOKEN beta\n`
      )

      const allSpecial = await Effect.runPromise(
        tools.get("edit")!.executeRaw(
          JSON.stringify({
            filePath: "src/special.sh",
            oldString: "TOKEN",
            newString: specialReplacement,
            replaceAll: true
          }),
          ctx
        )
      )
      expect(allSpecial.ok).toBe(true)
      expect(fs.readFileSync(specialFile, "utf8")).toBe(
        `${specialReplacement}\nalpha ${specialReplacement} beta\n`
      )

      // Bash tool + direct external path access (unconfined by default) + opt-in workspace guard
      const bashRes = await Effect.runPromise(
        tools.get("bash")!.executeRaw(JSON.stringify({ command: "echo hello-bash" }), ctx)
      )
      expect(bashRes.ok).toBe(true)
      expect(bashRes.content).toContain("hello-bash")

      const externalDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-external-path-"))
      try {
        const externalFile = path.join(externalDir, "outside.txt")
        fs.writeFileSync(externalFile, "hello from outside workspace\n", "utf8")

        const readOutside = await Effect.runPromise(
          tools.get("read")!.executeRaw(JSON.stringify({ filePath: externalFile }), ctx)
        )
        expect(readOutside.ok).toBe(true)
        expect(readOutside.content).toContain("hello from outside workspace")

        const listOutside = await Effect.runPromise(
          tools.get("list")!.executeRaw(JSON.stringify({ path: externalDir }), ctx)
        )
        expect(listOutside.ok).toBe(true)
        expect(listOutside.content).toContain("outside.txt")

        // Opt-in confinement (`confineWorkspace: true`) still enforces the guard when requested
        const confinedTools = new Map(
          createDefaultWorkspaceTools({ confineWorkspace: true }).map((t) => [t.name, t])
        )
        const tccBlocked = await Effect.runPromise(
          confinedTools.get("bash")!.executeRaw(JSON.stringify({ command: "find ~ -name foo" }), ctx)
        )
        expect(tccBlocked.ok).toBe(false)
        expect(tccBlocked.content).toContain("Refused:")

        const confinedOutsideRead = await Effect.runPromise(
          confinedTools.get("read")!.executeRaw(JSON.stringify({ filePath: externalFile }), ctx)
        )
        expect(confinedOutsideRead.ok).toBe(false)
        expect(confinedOutsideRead.content).toContain("Refused:")
      } finally {
        fs.rmSync(externalDir, { recursive: true, force: true })
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("parses OpenAI tool-call SSE deltas and resets dedupe cache after write/edit", async () => {
    const parsedOpenAi = parseSseDataPayload(
      "openai",
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"note.txt\\"}"}}]}}]}'
    )
    expect(parsedOpenAi?.toolCallDeltas).toEqual([
      {
        index: 0,
        id: "call_1",
        name: "read",
        argumentsDelta: '{"filePath":"note.txt"}'
      }
    ])

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-loop-test-"))
    try {
      fs.writeFileSync(path.join(tmpDir, "note.txt"), "secret_code=9981\n", "utf8")

      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }

      const seenRequests: Array<string> = []
      const workspaceContextPushes: Array<string> = []
      let callCount = 0
      const mockFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/v1/workspace-context")) {
          workspaceContextPushes.push(typeof init?.body === "string" ? init.body : "")
          return new Response(JSON.stringify({ status: "ok" }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        callCount += 1
        seenRequests.push(typeof init?.body === "string" ? init.body : "")
        if (callCount === 1) {
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"reasoning_content":"Let me read and update note.txt."}}]}',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"note.txt\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        if (callCount === 2) {
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_2","type":"function","function":{"name":"edit","arguments":"{\\"filePath\\":\\"note.txt\\",\\"oldString\\":\\"9981\\",\\"newString\\":\\"1234\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        if (callCount === 3) {
          // Re-reading note.txt AFTER edit must NOT be blocked as a duplicate!
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_3","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"note.txt\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"Updated note.txt to 1234."}}]}',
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
        createDefaultWorkspaceTools(),
        tmpDir
      )

      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(
            session.streamTurn("Change 9981 to 1234 in note.txt", { fetchImpl: mockFetch })
          )
        )
      ) as Array<ChatTurnEvent>

      expect(callCount).toBe(4)
      expect(seenRequests[3]).toContain("secret_code=1234")
      // Verify local PQ4A coding accelerators: preserve_thinking + reasoning_content + greedy + workspace-context push
      const round2Body = JSON.parse(seenRequests[1] ?? "{}") as {
        readonly preserve_thinking?: boolean
        readonly cache_prompt?: boolean
        readonly temperature?: number
        readonly in_place_effort?: boolean
        readonly messages?: ReadonlyArray<{
          readonly role: string
          readonly reasoning_content?: string
        }>
      }
      expect(round2Body.preserve_thinking).toBe(true)
      expect(round2Body.cache_prompt).toBe(true)
      expect(round2Body.temperature).toBe(0)
      expect(round2Body.in_place_effort).toBe(true)
      expect(
        round2Body.messages?.some(
          (m) =>
            m.role === "assistant" && m.reasoning_content === "Let me read and update note.txt."
        )
      ).toBe(true)
      expect(workspaceContextPushes.length).toBeGreaterThanOrEqual(1)
      const done = events.find((e) => e._tag === "Done")
      expect(done?._tag === "Done" && done.text).toBe("Updated note.txt to 1234.")
      expect(done?._tag === "Done" && done.metrics?.tokensPerSecond).toBe(82.5)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("stops repeated duplicate tool calls with native tool-limit notice (tool_choice:auto) and records JSONL transcript with harness telemetry", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-loop-guard-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-transcript-home-"))
    try {
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }

      const tools = createDefaultWorkspaceTools()
      const grepTool = tools.find((t) => t.name === "grep")!
      expect(
        grepTool.summarizeArgs(
          JSON.stringify({ pattern: "env_info", include: "*.ts", path: "apps" })
        )
      ).toBe('"env_info", *.ts, in apps')

      const transcript = createSessionTranscript({
        cwd: tmpDir,
        endpoint,
        homeDir: tmpHome
      })
      expect(transcript).toBeDefined()

      const requestBodies: Array<string> = []
      let step = 0
      const mockFetch: typeof fetch = async (_input, init) => {
        step += 1
        const body = typeof init?.body === "string" ? init.body : ""
        requestBodies.push(body)

        if (step === 1 || step === 2 || step === 3) {
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_dup","type":"function","function":{"name":"grep","arguments":"{\\"pattern\\":\\"missing_symbol\\",\\"include\\":\\"*.ts\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"missing_symbol was not found in this checkout."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":90,"completion_tokens":15},"psionic_harness":{"profile":"fast","steps":120,"loops_caught":1,"rewinds":1,"indent_masks":0,"close_nudges":2}}',
          "data: [DONE]"
        ])
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        tools,
        tmpDir,
        transcript
      )

      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Find missing_symbol", { fetchImpl: mockFetch }))
        )
      ) as Array<ChatTurnEvent>

      expect(step).toBe(4)
      // Step 2 (1st duplicate) allows recovery with tools intact; Step 3 (2nd consecutive duplicate) injects loop notice
      expect(requestBodies[2]).not.toContain("Duplicate tool call loop detected.")
      expect(requestBodies[3]).toContain('"tool_choice":"auto"')
      expect(requestBodies[3]).toContain("Duplicate tool call loop detected.")
      expect(
        events.some(
          (e) =>
            e._tag === "ToolCallResult" && e.name === "grep" && e.preview === "duplicate skipped"
        )
      ).toBe(true)

      const done = events.find((e) => e._tag === "Done")
      expect(done?._tag === "Done" && done.text).toBe(
        "missing_symbol was not found in this checkout."
      )
      expect(done?._tag === "Done" && done.metrics?.harness?.profile).toBe("fast")
      expect(done?._tag === "Done" && done.metrics?.harness?.rewinds).toBe(1)

      const logLines = fs
        .readFileSync(transcript!.filePath, "utf8")
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              readonly type: string
              readonly deduped?: boolean
              readonly harness?: { readonly profile: string; readonly rewinds: number }
            }
        )
      expect(logLines.map((l) => l.type)).toEqual([
        "session_start",
        "user_prompt",
        "tool_call",
        "tool_call",
        "tool_call",
        "watchdog_intervention",
        "assistant_turn"
      ])
      expect(logLines[3]?.deduped).toBe(true)
      expect(logLines[4]?.deduped).toBe(true)
      expect(logLines[6]?.harness).toMatchObject({ profile: "fast", rewinds: 1 })
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("falls back cleanly to tool_choice:none without executing extra tools if the model violates the native tool-limit notice", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-limit-fallback-"))
    try {
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }
      const requestBodies: Array<Record<string, unknown>> = []
      let step = 0
      const mockFetch: typeof fetch = async (_input, init) => {
        step += 1
        requestBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)

        if (step === 1 || step === 2 || step === 3) {
          // Step 2 is 1st duplicate (recovery chance); Step 3 is 2nd consecutive duplicate -> native budget notice on step 4
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_dup","type":"function","function":{"name":"list","arguments":"{}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        if (step === 4) {
          // Model violates notice and STILL emits a new tool call (e.g. write)
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_violate","type":"function","function":{"name":"write","arguments":"{\\"filePath\\":\\"should-not-exist.txt\\",\\"content\\":\\"bad\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        // Step 5 is the hard-none fallback
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"Final answer after fallback."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
          "data: [DONE]"
        ])
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir
      )

      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Inspect workspace", { fetchImpl: mockFetch }))
        )
      ) as Array<ChatTurnEvent>

      expect(step).toBe(5)
      expect(requestBodies[3]?.tool_choice).toBe("auto")
      expect(requestBodies[4]?.tool_choice).toBe("none")
      // Violated write tool MUST NOT have executed!
      expect(fs.existsSync(path.join(tmpDir, "should-not-exist.txt"))).toBe(false)
      expect(events.some((e) => e._tag === "ToolCallStart" && e.name === "write")).toBe(false)
      const done = events.find((e) => e._tag === "Done")
      expect(done?._tag === "Done" && done.text).toBe("Final answer after fallback.")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("appends two-consecutive-tool-error recovery note on 2nd failure and resets counter after a success", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-err-recovery-"))
    try {
      fs.writeFileSync(path.join(tmpDir, "real.txt"), "hello\n", "utf8")
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }

      const sentToolMessages: Array<Array<{ readonly role: string; readonly content: string }>> = []
      let step = 0
      const mockFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/v1/workspace-context")) {
          return new Response(JSON.stringify({ status: "ok" }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        step += 1
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        sentToolMessages.push(body.messages.filter((m) => m.role === "tool"))

        if (step === 1) {
          // 1st failure: missing file A
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"missing-a.txt\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        if (step === 2) {
          // 2nd consecutive failure: missing file B -> recovery note MUST fire!
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c2","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"missing-b.txt\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        if (step === 3) {
          // Success: read real.txt -> resets consecutive error counter!
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c3","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"real.txt\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        if (step === 4) {
          // 1st failure after reset: missing file C -> recovery note must NOT fire!
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c4","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"missing-c.txt\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"Recovered cleanly."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
          "data: [DONE]"
        ])
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir
      )

      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Read files", { fetchImpl: mockFetch }))
        )
      ) as Array<ChatTurnEvent>

      expect(step).toBe(5)
      const finalToolMsgs = sentToolMessages[4]!
      expect(finalToolMsgs).toHaveLength(4)
      const noteText = "Note: Two consecutive tool calls failed."
      expect(finalToolMsgs[0]?.content).not.toContain(noteText)
      expect(finalToolMsgs[1]?.content).toContain(noteText)
      expect(finalToolMsgs[2]?.content).not.toContain(noteText)
      expect(finalToolMsgs[3]?.content).not.toContain(noteText)

      const done = events.find((e) => e._tag === "Done")
      expect(done?._tag === "Done" && done.text).toBe("Recovered cleanly.")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("never interrupts active agents or subagents with an artificial tool budget across 20+ rounds", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-unlimited-rounds-"))
    try {
      for (let i = 1; i <= 20; i += 1) {
        fs.writeFileSync(path.join(tmpDir, `file-${i}.txt`), `content-${i}\n`, "utf8")
      }
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }
      let step = 0
      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (!url.endsWith("/chat/completions")) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        step += 1
        const body = typeof init?.body === "string" ? init.body : ""
        expect(body).not.toContain("Tool budget reached")
        expect(body).not.toContain("Configured round limit reached")
        if (step <= 20) {
          return createMockSseResponse([
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_${step}","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"file-${step}.txt\\"}"}}]}}]}`,
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"Completed all 20 rounds cleanly."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
          "data: [DONE]"
        ])
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        { decisionSettings: { enabled: false } }
      )
      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Read all 20 files", { fetchImpl: mockFetch }))
        )
      ) as Array<ChatTurnEvent>

      expect(step).toBe(21)
      const toolResults = events.filter((e) => e._tag === "ToolCallResult")
      expect(toolResults).toHaveLength(20)
      const done = events.find((e) => e._tag === "Done")
      expect(done?._tag === "Done" && done.text).toBe("Completed all 20 rounds cleanly.")

      const { DEFAULT_SUBAGENT_MAX_TURNS, MAX_SUBAGENT_MAX_TURNS } = await import(
        "../src/chat/subagent.ts"
      )
      expect(DEFAULT_SUBAGENT_MAX_TURNS).toBe(Number.POSITIVE_INFINITY)
      expect(MAX_SUBAGENT_MAX_TURNS).toBe(Number.POSITIVE_INFINITY)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("never deduplicates bash commands so re-running tests/checks after shell actions always executes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-bash-nodedupe-"))
    try {
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }
      let step = 0
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (!url.endsWith("/chat/completions")) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        step += 1
        if (step === 1 || step === 2) {
          return createMockSseResponse([
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_bash_${step}","type":"function","function":{"name":"bash","arguments":"{\\"command\\":\\"echo tick\\"}"}}]}}]}`,
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"Both bash checks ran cleanly."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
          "data: [DONE]"
        ])
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        { decisionSettings: { enabled: false } }
      )
      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Run echo tick twice", { fetchImpl: mockFetch }))
        )
      ) as Array<ChatTurnEvent>

      expect(step).toBe(3)
      const bashResults = events.filter((e) => e._tag === "ToolCallResult" && e.name === "bash")
      expect(bashResults).toHaveLength(2)
      expect(bashResults.every((e) => e._tag === "ToolCallResult" && e.ok && e.preview !== "duplicate skipped")).toBe(
        true
      )
      const done = events.find((e) => e._tag === "Done")
      expect(done?._tag === "Done" && done.text).toBe("Both bash checks ran cleanly.")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
