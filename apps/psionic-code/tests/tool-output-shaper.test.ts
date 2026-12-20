import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { afterEach, describe, expect, it } from "vitest"
import { repairToolPairInvariants } from "../src/chat/compaction.ts"
import {
  isMicroCompactedMessage,
  MICROCOMPACT_OPEN_TAG,
  MicroCompactState,
  microCompactMessages
} from "../src/chat/microCompact.ts"
import { ChatTurnEvent, type ChatEndpoint, type ChatMessage } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { extractRichToolCallResultMetadata } from "../src/chat/sessionTypes.ts"
import {
  MAX_SHAPED_HEADER_CHARS,
  MAX_TSC_SHAPED_DIAGNOSTICS,
  shapeToolOutput,
  stripAnsiAndControlNoise
} from "../src/chat/toolOutputShaper.ts"
import {
  ContentReplacementState,
  DEFAULT_BASH_INLINE_OUTPUT_CHARS,
  spillToolOutputIfNeeded
} from "../src/chat/toolOutputSpill.ts"
import { createDefaultWorkspaceTools, type WorkspaceTool } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix = "psionic-omp01-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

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

function makeToolCallSse(
  calls: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly args: Record<string, unknown>
  }>
): Response {
  const chunks: Array<string> = []
  calls.forEach((call, index) => {
    chunks.push(
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index,
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: JSON.stringify(call.args) }
                }
              ]
            },
            finish_reason: null
          }
        ]
      })}`
    )
  })
  chunks.push(
    `data: ${JSON.stringify({
      choices: [{ delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 120, completion_tokens: 24 }
    })}`,
    "data: [DONE]"
  )
  return createMockSseResponse(chunks)
}

function makeAssistantTextSse(text: string): Response {
  return createMockSseResponse([
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: null }]
    })}`,
    `data: ${JSON.stringify({
      choices: [{ delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 140, completion_tokens: 16 }
    })}`,
    "data: [DONE]"
  ])
}

function buildToolRound(
  id: string,
  toolName: string,
  args: Record<string, unknown>,
  output: string
): ReadonlyArray<ChatMessage> {
  return [
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id, name: toolName, arguments: JSON.stringify(args) }]
    },
    {
      role: "tool",
      toolCallId: id,
      toolName,
      content: output
    }
  ]
}

describe("OMP-01 (#14884) — Tool Output ANSI Stripping, Runner Shaping & Superseded-Read Elision", () => {
  it("strips CSI, OSC, DCS, standalone escapes, \\r spinner overwrites, repeated blank lines, and non-zero pnpm preambles", () => {
    const raw = [
      "exit 1",
      "> @openagentsinc/psionic-code@0.3.2-rc.2 test:local",
      "> vitest run --config vitest.local.config.ts",
      "",
      "\x1b]0;vitest-window-title\x07\x1bPignored-dcs\x1b\\",
      "\x1b[33m⠋ Compiling...\x1b[0m\r\x1b[33m⠙ Compiling...\x1b[0m\r\x1b[32m✓ Compiled in 120ms\x1b[0m",
      "\x1b[36m⠋ Transient spinner\x1b[0m\r                    ",
      "\x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m tests/auth.test.ts",
      "",
      "",
      "",
      "AssertionError: expected \x1b[32m200\x1b[39m to be \x1b[31m401\x1b[39m"
    ].join("\n")

    const cleaned = stripAnsiAndControlNoise(raw)
    expect(cleaned).not.toContain("\x1b")
    expect(cleaned).not.toContain("vitest-window-title")
    expect(cleaned).not.toContain("ignored-dcs")
    expect(cleaned).not.toContain("⠋ Compiling")
    expect(cleaned).not.toContain("Transient spinner")
    expect(cleaned).not.toContain("@openagentsinc/psionic-code@0.3.2-rc.2")
    expect(cleaned).toContain("exit 1\n✓ Compiled in 120ms\n FAIL  tests/auth.test.ts")
    expect(cleaned).not.toMatch(/\n{3,}/)
    // Strict idempotence
    expect(stripAnsiAndControlNoise(cleaned)).toBe(cleaned)
  })

  it("shapes a >50 KB ANSI-polluted Vitest failure into <= 6,000 chars with exact failing test, assertion diff, and file:line while persisting clean full log", () => {
    const tmpDir = makeTempDir()
    const passingNoiseLines: Array<string> = []
    for (let i = 1; i <= 520; i += 1) {
      passingNoiseLines.push(
        ` \x1b[32m✓\x1b[39m tests/suite-${String(i).padStart(3, "0")}.test.ts > verifies invariant #${i} with realistic verbose description padding \x1b[90m${(i % 17) + 1}ms\x1b[39m`
      )
    }

    const realisticVitest50Kb = [
      "exit 1",
      "> @openagentsinc/psionic-code@0.3.2-rc.2 test:local",
      "> vitest run --config vitest.local.config.ts",
      "",
      " \x1b[46m\x1b[1m RUN \x1b[22m\x1b[49m \x1b[36mv5.1.2\x1b[39m \x1b[90m/Users/dev/work/oa-omp-epic/apps/psionic-code\x1b[39m",
      " ❯ tests/auth.test.ts [queued]\r ❯ tests/auth.test.ts 0/4",
      ...passingNoiseLines,
      "",
      "\x1b[31m⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\x1b[39m",
      "",
      " \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m tests/auth.test.ts > AuthSession > rejects expired bearer token",
      "\x1b[31mAssertionError: expected { ok: true, status: 200 } to deeply equal { ok: false, status: 401 }\x1b[39m",
      "",
      "\x1b[32m- Expected\x1b[39m",
      "\x1b[31m+ Received\x1b[39m",
      "",
      "  Object {",
      "\x1b[32m-   \"ok\": false,\x1b[39m",
      "\x1b[32m-   \"status\": 401,\x1b[39m",
      "\x1b[31m+   \"ok\": true,\x1b[39m",
      "\x1b[31m+   \"status\": 200,\x1b[39m",
      "  }",
      "",
      " \x1b[90m❯\x1b[39m node_modules/.pnpm/vitest@5.1.2/node_modules/vitest/dist/index.js:112:9",
      " \x1b[36m❯\x1b[39m /Users/dev/work/oa-omp-epic/apps/psionic-code/tests/auth.test.ts:84:19",
      "",
      " \x1b[2mTest Files \x1b[22m \x1b[1m\x1b[31m1 failed\x1b[39m\x1b[22m | \x1b[1m\x1b[32m520 passed\x1b[39m\x1b[22m (521)",
      " \x1b[2m     Tests \x1b[22m \x1b[1m\x1b[31m1 failed\x1b[39m\x1b[22m | \x1b[1m\x1b[32m1840 passed\x1b[39m\x1b[22m (1841)"
    ].join("\n")

    expect(Buffer.byteLength(realisticVitest50Kb, "utf8")).toBeGreaterThan(50_000)

    const state = new ContentReplacementState()
    const spilled = spillToolOutputIfNeeded({
      toolCallId: "call_vitest_50kb",
      toolName: "bash",
      content: realisticVitest50Kb,
      command: "pnpm test:local",
      cwd: "/Users/dev/work/oa-omp-epic/apps/psionic-code",
      sessionId: "omp01-vitest-session",
      state,
      allowReplay: false,
      baseTmpDir: tmpDir
    })

    expect(spilled.spilled).toBe(true)
    expect(spilled.content.length).toBeLessThanOrEqual(DEFAULT_BASH_INLINE_OUTPUT_CHARS)
    expect(spilled.content).not.toContain("\x1b")
    expect(spilled.content).toContain("[Structured Test Failure Summary]")
    expect(spilled.content).toContain(
      "FAIL tests/auth.test.ts > AuthSession > rejects expired bearer token"
    )
    expect(spilled.content).toContain("AssertionError: expected { ok: true, status: 200 }")
    expect(spilled.content).toContain("tests/auth.test.ts:84:19")
    // Passing checkmark wall must be dropped from the inline preview
    expect(spilled.content).not.toContain("✓ tests/suite-001.test.ts")

    // Full cleaned log must exist on disk with 0 ANSI escape sequences
    expect(spilled.record).toBeDefined()
    const diskContent = fs.readFileSync(spilled.record!.path, "utf8")
    expect(diskContent).not.toContain("\x1b")
    expect(diskContent).toContain("tests/suite-001.test.ts")
    expect(diskContent).toContain("tests/suite-520.test.ts")
    expect(diskContent).toContain("tests/auth.test.ts:84:19")
  })

  it("surfaces up to 25 unique file(line,col): error TSxxxx diagnostics grouped by file at the top of tsc output", () => {
    const tmpDir = makeTempDir()
    const diagLines: Array<string> = []
    for (let i = 1; i <= 30; i += 1) {
      const fileIdx = ((i - 1) % 3) + 1
      const code = `TS${2300 + i}`
      if (i % 2 === 0) {
        // Pretty ANSI colon format (`src/mod.ts:10:5 - error TS2302: ...`)
        diagLines.push(
          `\x1b[96msrc/module${fileIdx}.ts\x1b[0m:\x1b[93m${i * 3}\x1b[0m:\x1b[93m5\x1b[0m - \x1b[91merror\x1b[0m \x1b[90m${code}:\x1b[0m Type 'number' is not assignable to parameter #${i}.`
        )
      } else {
        // Standard paren format (`src/mod.ts(10,5): error TS2301: ...`)
        diagLines.push(
          `src/module${fileIdx}.ts(${i * 3},5): error ${code}: Property 'prop${i}' does not exist on type 'Config'.`
        )
      }
    }
    // Duplicate diagnostic to verify deduplication
    diagLines.push(
      "src/module1.ts(3,5): error TS2301: Property 'prop1' does not exist on type 'Config'."
    )

    const rawTsc = ["exit 2", ...diagLines, "", "Found 31 errors in 3 files."].join("\n")
    const shaped = shapeToolOutput({
      toolName: "bash",
      content: rawTsc,
      command: "pnpm check",
      cwd: tmpDir
    })

    expect(shaped.kind).toBe("typescript")
    expect(shaped.header).toBeDefined()
    expect(shaped.header!.length).toBeLessThanOrEqual(MAX_SHAPED_HEADER_CHARS)
    expect(shaped.header).toContain(
      `[Structured TypeScript Diagnostics — 30 unique error(s) across 3 file(s); showing first ${MAX_TSC_SHAPED_DIAGNOSTICS}]`
    )
    for (let i = 1; i <= 25; i += 1) {
      const fileIdx = ((i - 1) % 3) + 1
      const code = `TS${2300 + i}`
      expect(shaped.header).toContain(`src/module${fileIdx}.ts(${i * 3},5): error ${code}:`)
    }
    expect(shaped.header).toContain("(+5 more TypeScript error(s) in full output)")

    const spilled = spillToolOutputIfNeeded({
      toolCallId: "call_tsc_errors",
      toolName: "bash",
      content: rawTsc,
      command: "tsc --noEmit",
      sessionId: "omp01-tsc-session",
      allowReplay: false,
      baseTmpDir: tmpDir
    })
    expect(spilled.content).not.toContain("\x1b")
    expect(spilled.content.indexOf("[Structured TypeScript Diagnostics")).toBeLessThan(20)
  })

  it("surfaces verify-local-bundle ok=false layer failures verbatim at top", () => {
    const rawVerifier = [
      "exit 1",
      "[verify-local-bundle] version=0.3.2-rc.2 profile=local-psionic ok=false",
      "  Layer 1 (metafile):  PASS (0 forbidden / 797 inputs)",
      "  Layer 2 (JS scan):   FAIL (1 forbidden strings in 21063945 bytes)",
      "  Layer 3 (bin scan):  PASS (1 binaries scanned)",
      "  Layer 4 (smoke):     FAIL (4/5 passed)",
      "    [PASS] version-exits-0: 0.3.2-rc.2",
      "    [FAIL] gated-cli-exits-2: login exited 0 instead of 2"
    ].join("\n")

    const shaped = shapeToolOutput({
      toolName: "bash",
      content: rawVerifier,
      command: "pnpm verify:purity"
    })
    expect(shaped.kind).toBe("bundle_verifier")
    expect(shaped.header).toContain("[Structured Bundle Purity Failure]")
    expect(shaped.header).toContain("ok=false")
    expect(shaped.header).toContain("Layer 2 (JS scan):   FAIL")
    expect(shaped.header).toContain("[FAIL] gated-cli-exits-2")
    expect(shaped.header).not.toContain("[PASS] version-exits-0")
  })

  it("runs real bash execution end-to-end: zero ANSI in LLM tool message while preserving rawDisplayOutput SGR for TUI", async () => {
    const tmpDir = makeTempDir()
    const tools = createDefaultWorkspaceTools()
    const bash = tools.find((t) => t.name === "bash")!

    const toolRes = await Effect.runPromise(
      bash.executeRaw(
        JSON.stringify({
          command:
            "printf '\\033[31;1mFAIL\\033[0m tests/live.test.ts\\nspinner 1\\rspinner 2\\nAssertionError: boom\\n'; exit 1"
        }),
        {
          cwd: tmpDir,
          sessionId: "omp01-live-bash",
          agentId: "main"
        }
      )
    )

    expect(toolRes.ok).toBe(false)
    expect(toolRes.content).not.toContain("\x1b")
    expect(toolRes.content).not.toContain("spinner 1")
    expect(toolRes.content).toContain("FAIL tests/live.test.ts")
    expect(toolRes.content).toContain("spinner 2")
    // Raw ANSI SGR preserved strictly on rawDisplayOutput for TUI rendering (#14861)
    expect(toolRes.rawDisplayOutput).toBeDefined()
    expect(toolRes.rawDisplayOutput).toContain("\x1b[31;1mFAIL\x1b[0m")

    // Also verify end-to-end through ChatSession.streamTurn:
    //   1) Outgoing Round-2 LLM messages have 0 ANSI escape sequences
    //   2) Emitted ToolCallResult TUI event richMeta preserves raw ANSI SGR for renderBashTool
    const capturedBodies: Array<{ readonly messages: ReadonlyArray<Record<string, unknown>> }> = []
    let roundIdx = 0
    const mockFetch: typeof fetch = async (reqInput, init) => {
      const reqUrl =
        typeof reqInput === "string"
          ? reqInput
          : reqInput instanceof URL
            ? reqInput.toString()
            : reqInput.url
      if (!reqUrl.endsWith("/chat/completions")) {
        return new Response("{}", { status: 200 })
      }
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages: ReadonlyArray<Record<string, unknown>>
      }
      capturedBodies.push(parsed)
      roundIdx += 1
      if (roundIdx === 1) {
        return makeToolCallSse([
          {
            id: "call_live_ansi_1",
            name: "bash",
            args: {
              command: "printf '\\033[32mCOLOR_OK\\033[0m\\n'"
            }
          }
        ])
      }
      return makeAssistantTextSse("Done checking.")
    }

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a"
    }
    const session = new ChatSession(
      endpoint,
      "System prompt",
      [],
      "local",
      undefined,
      tools,
      tmpDir,
      undefined,
      { permissionMode: "bypassPermissions" }
    )
    const eventsChunk = await Effect.runPromise(
      Stream.runCollect(session.streamTurn("Run ANSI check", { fetchImpl: mockFetch }))
    )
    const events = Array.from(eventsChunk)

    expect(capturedBodies.length).toBe(2)
    const round2ToolMsg = capturedBodies[1]!.messages.find((m) => m["role"] === "tool")
    expect(round2ToolMsg).toBeDefined()
    expect(String(round2ToolMsg!["content"])).not.toContain("\x1b")
    expect(String(round2ToolMsg!["content"])).toContain("COLOR_OK")

    const toolResultEvent = events.find(ChatTurnEvent.guards.ToolCallResult)
    expect(toolResultEvent).toBeDefined()
    const rich = extractRichToolCallResultMetadata(toolResultEvent!)
    expect(rich?.fullOutput).toContain("\x1b[32mCOLOR_OK\x1b[0m")
  })

  it("elides superseded reads in microCompact.ts (even in sticky_only before 55% pressure) and mid-turn in ChatSession without breaking tool-pair invariants", async () => {
    const tmpDir = makeTempDir()
    const targetFile = path.join(tmpDir, "target.ts")
    fs.writeFileSync(
      targetFile,
      Array.from({ length: 80 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join("\n") + "\n",
      "utf8"
    )

    const state = new MicroCompactState()
    const messages: Array<ChatMessage> = [
      { role: "system", content: "System" },
      { role: "user", content: "Edit target.ts and paginate large.ts" },
      // Read #1 of target.ts -> will be superseded by edit in call_4
      ...buildToolRound("call_1", "read", { filePath: "target.ts" }, "L\n".repeat(400)),
      // Paginated Read #2 (lines 1..100) and Read #3 (lines 101..200) of large.ts -> non-overlapping, MUST BOTH STAY
      ...buildToolRound(
        "call_2",
        "read",
        { filePath: "large.ts", offset: 1, limit: 100 },
        "P1\n".repeat(300)
      ),
      ...buildToolRound(
        "call_3",
        "read",
        { filePath: "large.ts", offset: 101, limit: 100 },
        "P2\n".repeat(300)
      ),
      // Edit of ./target.ts (relative `./` variant) supersedes call_1!
      ...buildToolRound(
        "call_4",
        "edit",
        { filePath: "./target.ts", oldString: "a", newString: "b" },
        "Updated target.ts"
      ),
      // Overlapping re-read of large.ts lines 50..150 supersedes call_2 AND call_3!
      ...buildToolRound(
        "call_5",
        "read",
        { filePath: "large.ts", offset: 50, limit: 100 },
        "P_OVERLAP\n".repeat(300)
      ),
      // Read of untouched.ts followed by a FAILED edit -> MUST NOT be elided!
      ...buildToolRound("call_6", "read", { filePath: "untouched.ts" }, "U\n".repeat(400)),
      ...buildToolRound(
        "call_7",
        "edit",
        { filePath: "untouched.ts", oldString: "missing", newString: "x" },
        "Error: oldString not found in untouched.ts"
      )
    ]

    // First verify non-overlapping pagination before call_5:
    const beforeOverlap = microCompactMessages(messages.slice(0, 10), {
      mode: "sticky_only",
      cwd: tmpDir
    })
    expect(beforeOverlap.supersededReadIds).toEqual(["call_1"])
    expect(isMicroCompactedMessage(beforeOverlap.messages.find((m) => m.toolCallId === "call_2")!)).toBe(
      false
    )
    expect(isMicroCompactedMessage(beforeOverlap.messages.find((m) => m.toolCallId === "call_3")!)).toBe(
      false
    )

    // Full pass in sticky_only mode (simulating < 55% context pressure):
    const pass1 = state.apply(messages, {
      mode: "sticky_only",
      cwd: tmpDir
    })
    expect(pass1.changed).toBe(true)
    expect(pass1.supersededReadIds).toEqual(["call_1", "call_2", "call_3"])
    expect(pass1.newlyCompactedIds).toEqual(["call_1", "call_2", "call_3"])
    const stub1 = pass1.messages.find((m) => m.toolCallId === "call_1")!
    expect(stub1.content).toContain(MICROCOMPACT_OPEN_TAG)
    expect(stub1.content).toContain('superseded_by="edit"')
    // Newer overlapping read (call_5) and failed-edit target read (call_6) stay verbatim!
    expect(isMicroCompactedMessage(pass1.messages.find((m) => m.toolCallId === "call_5")!)).toBe(
      false
    )
    expect(isMicroCompactedMessage(pass1.messages.find((m) => m.toolCallId === "call_6")!)).toBe(
      false
    )
    expect(repairToolPairInvariants(pass1.messages.slice(1))).toEqual(pass1.messages.slice(1))

    // Subsequent hot turn replays sticky stubs deterministically with mutatedPrefix === false
    const turn2 = [
      ...messages,
      ...buildToolRound("call_8", "read", { filePath: "other.ts" }, "O\n".repeat(300))
    ]
    const pass2 = state.apply(turn2, {
      mode: "sticky_only",
      cwd: tmpDir
    })
    expect(pass2.mutatedPrefix).toBe(false)
    expect(pass2.newlyCompactedIds).toEqual([])
    expect(pass2.replayedStickyIds).toEqual(["call_1", "call_2", "call_3"])
    expect(pass2.messages.find((m) => m.toolCallId === "call_1")!.content).toBe(stub1.content)

    // Live multi-turn ChatSession: Turn 1 reads + edits target.ts (keeping intra-turn KV prefix 100% hot)
    // -> Turn 2 (< 55% pressure, sticky_only) elides the superseded read via initializeTurnContext!
    const tools: ReadonlyArray<WorkspaceTool> = createDefaultWorkspaceTools()
    const capturedPayloads: Array<{ readonly messages: ReadonlyArray<Record<string, unknown>> }> = []
    let step = 0
    const mockFetch: typeof fetch = async (reqInput, init) => {
      const reqUrl =
        typeof reqInput === "string"
          ? reqInput
          : reqInput instanceof URL
            ? reqInput.toString()
            : reqInput.url
      if (!reqUrl.endsWith("/chat/completions")) {
        return new Response("{}", { status: 200 })
      }
      capturedPayloads.push(
        JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages: ReadonlyArray<Record<string, unknown>>
        }
      )
      step += 1
      if (step === 1) {
        return makeToolCallSse([
          { id: "call_r1_read", name: "read", args: { filePath: "target.ts" } }
        ])
      }
      if (step === 2) {
        return makeToolCallSse([
          {
            id: "call_r2_edit",
            name: "edit",
            args: {
              filePath: "target.ts",
              oldString: "export const line1 = 1;",
              newString: "export const line1 = 100;"
            }
          }
        ])
      }
      return makeAssistantTextSse("Updated target.ts cleanly.")
    }

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a"
    }
    const session = new ChatSession(
      endpoint,
      "System prompt",
      [],
      "local",
      undefined,
      tools,
      tmpDir,
      undefined,
      { permissionMode: "bypassPermissions" }
    )
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Update line1 in target.ts", { fetchImpl: mockFetch }))
    )
    // Immediate warm follow-up turn preserves KV prefix without mutating older read in history
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Confirm status", { fetchImpl: mockFetch }))
    )
    expect(session.getLastMicroCompactResult()?.disarmedByWarmCache).toBe(true)
    expect(session.getLastMicroCompactResult()?.mutatedPrefix).toBe(false)

    // Once cache TTL expires (cold turn), superseded read is elided cleanly
    session.getMicroCompactState().markTurnCompleted(Date.now() - 6 * 60_000)
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Confirm cold status", { fetchImpl: mockFetch }))
    )

    expect(capturedPayloads.length).toBe(5)
    const turn3ReadMsg = capturedPayloads[4]!.messages.find(
      (m) => m["role"] === "tool" && m["tool_call_id"] === "call_r1_read"
    )
    expect(turn3ReadMsg).toBeDefined()
    expect(String(turn3ReadMsg!["content"])).toContain(MICROCOMPACT_OPEN_TAG)
    expect(String(turn3ReadMsg!["content"])).toContain('superseded_by="edit"')
    expect(session.getLastMicroCompactResult()?.mutatedPrefix).toBe(true)
  })

  propTest(
    "PBT: stripAnsiAndControlNoise and shapeToolOutput leave zero ESC bytes and are strictly idempotent",
    property(
      gen.array(
        gen.oneOf([
          gen.constant("\x1b[31mFAIL\x1b[0m "),
          gen.constant("\x1b]0;title\x07"),
          gen.constant("\x1b[2K\rprogress 50%\rprogress 100%"),
          gen.constant("\n\n\n"),
          gen.constant("src/app.ts(14,3): error TS2322: Type mismatch\n"),
          gen.constant("AssertionError: expected 1 to equal 2\n"),
          gen.string({ minLength: 0, maxLength: 40 })
        ]),
        { minLength: 1, maxLength: 25 }
      ),
      (segments) => {
        const raw = segments.join("")
        const strippedOnce = stripAnsiAndControlNoise(raw)
        const strippedTwice = stripAnsiAndControlNoise(strippedOnce)
        expect(strippedOnce).not.toContain("\x1b")
        expect(strippedTwice).toBe(strippedOnce)

        const shapedOnce = shapeToolOutput({ toolName: "bash", content: raw })
        const inlineOnce = shapedOnce.header
          ? `${shapedOnce.header}\n\n${shapedOnce.filteredBody}`
          : shapedOnce.cleanedContent
        const shapedTwice = shapeToolOutput({ toolName: "bash", content: inlineOnce })
        expect(shapedOnce.cleanedContent).not.toContain("\x1b")
        expect(shapedTwice.cleanedContent).toBe(
          stripAnsiAndControlNoise(inlineOnce)
        )
        expect(shapedTwice.header).toBeUndefined()
      }
    )
  )

  propTest(
    "PBT: ContentReplacementState preserves byte-identical envelopes across arbitrary multi-turn spill & clone sequences",
    property(
      gen.array(
        gen.record({
          idSuffix: gen.int({ min: 1, max: 6 }),
          kind: gen.oneOf([
            gen.constant("vitest" as const),
            gen.constant("tsc" as const),
            gen.constant("plain" as const)
          ]),
          repeatCount: gen.int({ min: 80, max: 180 })
        }),
        { minLength: 2, maxLength: 10 }
      ),
      (ops) => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-pbt-spill-"))
        try {
          const state = new ContentReplacementState()
          const firstEnvelopeByCallId = new Map<string, string>()

          for (const op of ops) {
            const callId = `call_${op.idSuffix}`
            const bodyLine =
              op.kind === "vitest"
                ? `\x1b[31mFAIL\x1b[0m tests/f${op.idSuffix}.test.ts > case\nAssertionError: bad\n ❯ tests/f${op.idSuffix}.test.ts:12:3\n`
                : op.kind === "tsc"
                  ? `src/f${op.idSuffix}.ts(10,2): error TS2345: Argument mismatch ${"x".repeat(40)}\n`
                  : `\x1b[32mlog line\x1b[0m ${"y".repeat(60)}\n`
            const payload = `exit 1\n${bodyLine.repeat(op.repeatCount)}`

            if (!firstEnvelopeByCallId.has(callId)) {
              const initial = spillToolOutputIfNeeded({
                toolCallId: callId,
                toolName: "bash",
                content: payload,
                sessionId: "pbt-session",
                state,
                allowReplay: false,
                inlineBudgetChars: 1_800,
                baseTmpDir: tmpDir
              })
              expect(initial.spilled).toBe(true)
              expect(initial.content).not.toContain("\x1b")
              firstEnvelopeByCallId.set(callId, initial.content)
            } else {
              // Replay with a mutated payload must still return the cached byte-identical envelope!
              const replayed = spillToolOutputIfNeeded({
                toolCallId: callId,
                toolName: "bash",
                content: `${payload}\nextra-mutated-tail`,
                sessionId: "pbt-session",
                state,
                allowReplay: true,
                inlineBudgetChars: 1_800,
                baseTmpDir: tmpDir
              })
              expect(replayed.spilled).toBe(true)
              expect(replayed.content).toBe(firstEnvelopeByCallId.get(callId))
            }
          }

          // Cloned child state replays all parent envelopes byte-identically without mutating parent
          const child = state.clone()
          for (const [callId, expectedEnvelope] of firstEnvelopeByCallId) {
            const childReplay = spillToolOutputIfNeeded({
              toolCallId: callId,
              toolName: "bash",
              content: "ignored on replay",
              sessionId: "pbt-child",
              state: child,
              allowReplay: true,
              baseTmpDir: tmpDir
            })
            expect(childReplay.content).toBe(expectedEnvelope)
          }
          const parentSizeBefore = state.size()
          spillToolOutputIfNeeded({
            toolCallId: "child_only_call",
            toolName: "bash",
            content: "z".repeat(4_000),
            sessionId: "pbt-child",
            state: child,
            allowReplay: false,
            inlineBudgetChars: 1_000,
            baseTmpDir: tmpDir
          })
          expect(state.size()).toBe(parentSizeBefore)
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true })
        }
      }
    )
  )
})
