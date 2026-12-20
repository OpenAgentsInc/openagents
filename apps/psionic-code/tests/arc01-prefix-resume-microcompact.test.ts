import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  ChatSession,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  createDefaultWorkspaceTools,
  createSessionTranscript,
  loadSavedSession,
  openExistingSessionTranscript,
  serializeOpenAiMessages,
  type ChatEndpoint,
  type WorkspaceTool
} from "../src/index.ts"
import { serializeAnthropicSystemBlocksImpl } from "../src/chat/providerCloud.ts"
import { serializeResponsesInput } from "../src/chat/responsesWire.ts"
import { makeChatSessionDriver } from "../src/server/sessionDriver.ts"
import { PromptCacheTracker } from "../src/telemetry/cacheForensics.ts"
import type { DiscoveredSkillEntry } from "../src/skills/discovery.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

const TEST_ENDPOINT: ChatEndpoint = {
  provider: "openagents",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:19999/v1",
  model: "openagents/neon"
}

function makeSseTextReply(text: string): Response {
  const sse = [
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 120, completion_tokens: 12 }
    })}`,
    "data: [DONE]",
    ""
  ].join("\n\n")
  return new Response(sse, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

function makeSseToolCallReply(callId: string, name: string, args: Record<string, unknown>): Response {
  const sse = [
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          },
          finish_reason: "tool_calls"
        }
      ],
      usage: { prompt_tokens: 140, completion_tokens: 20 }
    })}`,
    "data: [DONE]",
    ""
  ].join("\n\n")
  return new Response(sse, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

function makeMockMcpTool(name: string, description: string): WorkspaceTool {
  return {
    name,
    description,
    origin: "mcp",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "Lookup query" } },
      required: ["query"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => rawArgs,
    executeRaw: (rawArgs) =>
      Effect.succeed({
        ok: true,
        preview: `mcp:${rawArgs}`,
        content: `MCP result for ${rawArgs}`
      })
  }
}

interface CapturedChatRequest {
  readonly messages: ReadonlyArray<{
    readonly role: string
    readonly content: string
    readonly tool_call_id?: string
  }>
  readonly tools: ReadonlyArray<{
    readonly type: string
    readonly function: {
      readonly name: string
      readonly description: string
      readonly parameters: Record<string, unknown>
    }
  }>
}

describe("ARC-01 (#14944) — Frozen Turn-0 Wire Prefix, Transcript Prefix Replay & Warm microCompact", () => {
  it("1. freezes Turn-0 turnMessages[0] across all wire serializers and emits append-only <context-delta> user-turn suffixes only when changed", async () => {
    const cwd = makeTempDir("arc01-freeze-cwd-")
    const homeDir = makeTempDir("arc01-freeze-home-")
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "Initial workspace convention.\n", "utf8")
    const subDir = path.join(cwd, "packages", "ledger")
    fs.mkdirSync(subDir, { recursive: true })
    fs.writeFileSync(path.join(subDir, "entry.ts"), "export const cents = 100;\n", "utf8")
    fs.writeFileSync(
      path.join(subDir, "gotchas.md"),
      "Always store currency amounts as integer minor units.\n",
      "utf8"
    )

    const captured: Array<CapturedChatRequest> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes("/decide")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          questions?: Record<string, unknown>
        }
        const answers: Record<string, unknown> = {}
        for (const key of Object.keys(body.questions ?? {})) {
          answers[key] = {
            type: "noul",
            noul: 0.95,
            confidence: 0.95,
            probabilities: { false: 0.05, true: 0.95 }
          }
        }
        return new Response(JSON.stringify({ answers }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      }
      const parsed = JSON.parse(String(init?.body ?? "{}")) as CapturedChatRequest
      captured.push(parsed)
      return makeSseTextReply(`Reply #${captured.length}`)
    }

    const session = new ChatSession(
      TEST_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir,
        persistGoal: false,
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: true, explicitBaseUrl: "http://127.0.0.1:19998" }
      }
    )

    // Turn 1: establishes and freezes Turn-0 system prompt
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Say hello to start session", { fetchImpl }))
    )
    expect(captured).toHaveLength(1)
    const turn1System = captured[0]!.messages[0]!.content
    const rawFrozenTurn0 = session.getFrozenSystemPrompt()
    expect(rawFrozenTurn0).toBeDefined()
    expect(turn1System.length).toBeGreaterThan(100)

    // Mutate every dynamic mid-session section before Turn 2:
    const mockSkill: DiscoveredSkillEntry = {
      name: "schema-migration",
      description: "Safe schema migration checklist",
      skillPath: path.join(cwd, "SKILL.md"),
      scope: "workspace",
      sourceDir: cwd
    }
    session.recordInvokedSkill(mockSkill, "Always run additive migrations first.", "tool")
    session.setDynamicTools([makeMockMcpTool("mcp__warehouse__query", "Query warehouse tables")])
    const styleOut = session.handleInput("/output-style concise")
    expect(styleOut.kind).toBe("output")
    const goalOut = session.handleInput('/goal "Complete zero-downtime migration"')
    expect(goalOut.kind).toBe("goal-run")
    session.handleInput("/rsi Reduce p99 latency")
    session.handleInput('/delegation set "Escalate complex schema audits to Neon"')
    session.handleInput("/memory remember project ledger_unit=integer_cents")

    // Turn 2: also touches `@packages/ledger/entry.ts` so subdirectory `gotchas.md` is discovered!
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Inspect @packages/ledger/entry.ts and plan next step", { fetchImpl })
      )
    )
    expect(captured).toHaveLength(2)
    const turn2System = captured[1]!.messages[0]!.content
    expect(turn2System).toBe(turn1System)
    expect(session.getFrozenSystemPrompt()).toBe(rawFrozenTurn0)

    // Verify all wire serializers keep Turn-0 system payload byte-identical!
    const chatWire1 = serializeOpenAiMessages(
      [{ role: "system", content: rawFrozenTurn0! }],
      false
    ) as ReadonlyArray<{ role: string; content: string }>
    const chatWire2 = serializeOpenAiMessages(
      [{ role: "system", content: session.getFrozenSystemPrompt()! }],
      false
    ) as ReadonlyArray<{ role: string; content: string }>
    expect(chatWire2[0]!.content).toBe(chatWire1[0]!.content)
    expect(
      serializeResponsesInput([{ role: "system", content: session.getFrozenSystemPrompt()! }])
        .instructions
    ).toBe(
      serializeResponsesInput([{ role: "system", content: rawFrozenTurn0! }]).instructions
    )
    expect(serializeAnthropicSystemBlocksImpl(session.getFrozenSystemPrompt()!)).toEqual(
      serializeAnthropicSystemBlocksImpl(rawFrozenTurn0!)
    )

    // Verify append-only `<context-delta>` user-turn suffix on Turn 2:
    const turn2UserMsgs = captured[1]!.messages.filter((m) => m.role === "user")
    const turn2UserText = turn2UserMsgs[turn2UserMsgs.length - 1]!.content
    expect(turn2UserText).toContain("<system-reminder>")
    expect(turn2UserText).toContain("<context-delta sections=")
    expect(turn2UserText).toContain("invoked_skills")
    expect(turn2UserText).toContain("Always run additive migrations first.")
    expect(turn2UserText).toContain("dynamic_tool_catalog")
    expect(turn2UserText).toContain("mcp__warehouse__query")
    expect(turn2UserText).toContain("output_style")
    expect(turn2UserText).toContain('<output_style name="concise"')
    expect(turn2UserText).toContain("goal_status")
    expect(turn2UserText).toContain("Complete zero-downtime migration")
    expect(turn2UserText).toContain("rsi_status")
    expect(turn2UserText).toContain("Reduce p99 latency")
    expect(turn2UserText).toContain("verified_memory")
    expect(turn2UserText).toContain("ledger_unit (v1): integer_cents")
    if (session.getDelegationHost() !== undefined) {
      expect(turn2UserText).toContain("delegation_policy")
      expect(turn2UserText).toContain("Escalate complex schema audits to Neon")
    }
    expect(turn2UserText).toContain("gotchas")
    expect(turn2UserText).toContain("Always store currency amounts as integer minor units.")

    // PromptCacheTracker sees Turn 2 as a warm cache_hit!
    const forensicsAfterTurn2 = session.getPromptCacheTracker().getHistory()
    expect(forensicsAfterTurn2).toHaveLength(2)
    expect(forensicsAfterTurn2[1]!.reason).toBe("cache_hit")
    expect(forensicsAfterTurn2[1]!.cacheHit).toBe(true)

    // Turn 3 with NO new dynamic section changes emits ZERO duplicate <context-delta>
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Proceed with step one", { fetchImpl }))
    )
    expect(captured).toHaveLength(3)
    expect(captured[2]!.messages[0]!.content).toBe(turn1System)
    const turn3UserMsgs = captured[2]!.messages.filter((m) => m.role === "user")
    const turn3LatestUserText = turn3UserMsgs[turn3UserMsgs.length - 1]!.content
    expect(turn3LatestUserText).toContain("Proceed with step one")
    expect(turn3LatestUserText).not.toContain("<context-delta")
    expect(session.getPromptCacheTracker().getHistory()[2]!.cacheHit).toBe(true)
  })

  it("2. hashes full wire system prompt (static + dynamic) and canonicalized tools[] in PromptCacheTracker", () => {
    const tracker = new PromptCacheTracker()
    const sysV1 = `Core static instructions\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\nDynamic section v1`
    const sysV2 = `Core static instructions\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\nDynamic section v2`

    const t1 = tracker.recordTurn({
      model: "openagents/neon",
      systemPrompt: sysV1,
      tools: [
        {
          name: "read",
          description: "Read file",
          parameters: { required: ["filePath"], type: "object", properties: { filePath: { type: "string" } } }
        }
      ],
      messages: [{ role: "user", content: "first" }]
    })
    expect(t1.reason).toBe("cold_start")

    // Reordered keys inside tool JSON schema canonicalizes to identical tools hash -> cache_hit
    const t2 = tracker.recordTurn({
      model: "openagents/neon",
      systemPrompt: sysV1,
      tools: [
        {
          description: "Read file",
          name: "read",
          parameters: { properties: { filePath: { type: "string" } }, required: ["filePath"], type: "object" }
        }
      ],
      messages: [
        { role: "user", content: "first" },
        { role: "assistant", content: "done" },
        { role: "user", content: "second" }
      ]
    })
    expect(t2.reason).toBe("cache_hit")
    expect(t2.cacheHit).toBe(true)

    // Mutating dynamic segment after PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY is NEVER masked as cache_hit
    const t3 = tracker.recordTurn({
      model: "openagents/neon",
      systemPrompt: sysV2,
      tools: [
        {
          name: "read",
          description: "Read file",
          parameters: { type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] }
        }
      ],
      messages: [
        { role: "user", content: "first" },
        { role: "assistant", content: "done" },
        { role: "user", content: "second" },
        { role: "assistant", content: "done 2" },
        { role: "user", content: "third" }
      ]
    })
    expect(t3.reason).toBe("system_prompt_changed")
    expect(t3.cacheHit).toBe(false)
    expect(t3.hashes.staticSystemPrompt).toBe(t2.hashes.staticSystemPrompt)
    expect(t3.hashes.systemPrompt).not.toBe(t2.hashes.systemPrompt)
  })

  it("3. persists sentSystemPrompt and sentInlineToolsJson in transcript and replays exact Turn-0 prefix on resume unless refreshSystemPrompt is set", async () => {
    const cwd = makeTempDir("arc01-resume-cwd-")
    const homeDir = makeTempDir("arc01-resume-home-")
    const sessionsDir = path.join(homeDir, "sessions")
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "Original Turn-0 rule v1.\n", "utf8")

    const captured: Array<CapturedChatRequest> = []
    const fetchImpl: typeof fetch = async (_input, init) => {
      captured.push(JSON.parse(String(init?.body ?? "{}")) as CapturedChatRequest)
      return makeSseTextReply(`Resume test reply #${captured.length}`)
    }

    const writer1 = createSessionTranscript({
      cwd,
      endpoint: TEST_ENDPOINT,
      homeDir,
      sessionsDir,
      sessionId: "arc01-resume-session"
    })
    expect(writer1).toBeDefined()

    const session1 = new ChatSession(
      TEST_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      writer1,
      {
        homeDir,
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: false }
      }
    )

    await Effect.runPromise(
      Stream.runDrain(session1.streamTurn("Initial turn before restart", { fetchImpl }))
    )
    writer1!.flushSync()
    session1.close()

    expect(captured).toHaveLength(1)
    const turn1WireSystem = captured[0]!.messages[0]!.content
    const turn1WireToolsJson = JSON.stringify(captured[0]!.tools)

    // Verify transcript persisted sentSystemPrompt and sentInlineToolsJson
    const loaded = loadSavedSession("arc01-resume-session", { cwd, homeDir, sessionsDir })
    expect(loaded).toBeDefined()
    expect(loaded!.sentSystemPrompt).toBe(session1.getFrozenSystemPrompt())
    expect(loaded!.sentInlineToolsJson).toBeDefined()

    // Modify AGENTS.md on disk while session is closed
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "Updated offline rule v2.\n", "utf8")

    // Resume WITHOUT refreshSystemPrompt -> replays exact Turn-0 wire system prompt & tools!
    const writer2 = openExistingSessionTranscript(loaded!.summary.filePath, loaded!.summary.sessionId)
    const session2 = new ChatSession(
      TEST_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      writer2,
      {
        homeDir,
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: false }
      }
    )
    session2.restoreLoadedSession(loaded!, writer2)

    await Effect.runPromise(
      Stream.runDrain(session2.streamTurn("Continue after resume", { fetchImpl }))
    )
    writer2.flushSync()
    session2.close()

    expect(captured).toHaveLength(2)
    expect(captured[1]!.messages[0]!.content).toBe(turn1WireSystem)
    expect(JSON.stringify(captured[1]!.tools)).toBe(turn1WireToolsJson)
    // Updated workspace instructions delivered via append-only <context-delta> suffix on resumed turn
    const resumedUserMsgs = captured[1]!.messages.filter((m) => m.role === "user")
    const resumedLatestUser = resumedUserMsgs[resumedUserMsgs.length - 1]!.content
    expect(resumedLatestUser).toContain("<context-delta")
    expect(resumedLatestUser).toContain("workspace_instructions")
    expect(resumedLatestUser).toContain("Updated offline rule v2.")

    // Resume via sessionDriver WITH refreshSystemPrompt: true -> rebuilds fresh system prompt!
    const driver = makeChatSessionDriver({
      homeDir,
      sessionsDir,
      defaultEndpoint: TEST_ENDPOINT,
      refreshSystemPrompt: true,
      enforceWorkspaceTrust: false,
      decisionSettings: { enabled: false },
      fetchImpl
    })
    const instance = await Effect.runPromise(
      driver.createSession({
        sessionID: "arc01-driver-refresh",
        cwd,
        respawnCount: 0,
        engineContext: Context.empty() as never,
        request: { resumeSessionID: "arc01-resume-session", headless: true }
      })
    )
    const rawDriverSession = instance.raw as ChatSession
    await Effect.runPromise(
      Stream.runDrain(rawDriverSession.streamTurn("Turn with explicit refreshSystemPrompt", { fetchImpl }))
    )
    if (instance.dispose) {
      await Effect.runPromise(instance.dispose())
    }

    expect(captured).toHaveLength(3)
    expect(captured[2]!.messages[0]!.content).not.toBe(turn1WireSystem)
    expect(captured[2]!.messages[0]!.content).toContain("Updated offline rule v2.")
  })

  it("4. preserves Snapshot A epoch stability across addPermissionRule/removePermissionRule and mid-session MCP attachments", async () => {
    const cwd = makeTempDir("arc01-epoch-cwd-")
    const homeDir = makeTempDir("arc01-epoch-home-")

    const captured: Array<CapturedChatRequest> = []
    const fetchImpl: typeof fetch = async (_input, init) => {
      captured.push(JSON.parse(String(init?.body ?? "{}")) as CapturedChatRequest)
      return makeSseTextReply(`Epoch reply #${captured.length}`)
    }

    const session = new ChatSession(
      TEST_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir,
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: false }
      }
    )

    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Pin Snapshot A tools", { fetchImpl }))
    )
    expect(captured).toHaveLength(1)
    const turn1ToolsJson = JSON.stringify(captured[0]!.tools)
    const turn1ToolNames = captured[0]!.tools.map((t) => t.function.name)

    // Add and remove permission rules + hot-attach MCP tools mid-session
    session.addPermissionRule({ toolName: "bash", behavior: "deny", source: "userSettings" })
    expect(
      session.evaluateToolPermission("bash", {
        isReadOnly: false,
        rawArgs: '{"command":"echo hi"}',
        parsedInput: { command: "echo hi" }
      }).behavior
    ).toBe("deny")
    session.setDynamicTools([
      makeMockMcpTool("mcp__alpha__z_first", "Alpha search"),
      makeMockMcpTool("mcp__beta__a_second", "Beta lookup")
    ])
    session.removePermissionRule({ toolName: "bash", behavior: "deny" })

    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Turn after permission rules and MCP attach", { fetchImpl }))
    )
    expect(captured).toHaveLength(2)
    expect(captured[1]!.tools.map((t) => t.function.name)).toEqual(turn1ToolNames)
    expect(JSON.stringify(captured[1]!.tools)).toBe(turn1ToolsJson)
    expect(session.getPromptCacheTracker().getHistory()[1]!.reason).toBe("cache_hit")
  })

  it("5. disarms elideSupersededReads on warm-cache turns so historical reads stay unmutated, and invalidates fileStateCache on cold elision", async () => {
    const cwd = makeTempDir("arc01-mc-cwd-")
    const homeDir = makeTempDir("arc01-mc-home-")
    const targetFile = path.join(cwd, "module.ts")
    const initialFileLines = Array.from(
      { length: 40 },
      (_, idx) => `export const value_${idx} = ${idx * 10};`
    ).join("\n")
    fs.writeFileSync(targetFile, `${initialFileLines}\n`, "utf8")

    const captured: Array<CapturedChatRequest> = []
    let step = 0
    const fetchImpl: typeof fetch = async (_input, init) => {
      step += 1
      captured.push(JSON.parse(String(init?.body ?? "{}")) as CapturedChatRequest)
      if (step === 1) {
        return makeSseToolCallReply("call_read_1", "read", { filePath: "module.ts" })
      }
      if (step === 2) {
        return makeSseToolCallReply("call_edit_1", "edit", {
          filePath: "module.ts",
          oldString: "export const value_0 = 0;",
          newString: "export const value_0 = 999;"
        })
      }
      return makeSseTextReply(`Completed step ${step}`)
    }

    const session = new ChatSession(
      TEST_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir,
        contextWindowTokens: 128_000,
        watchSkills: false,
        enableSubagents: false,
        decisionSettings: { enabled: false }
      }
    )

    // Turn 1: reads module.ts (> 320 chars) then edits module.ts -> supersedes read!
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Read and update value_0 in module.ts", { fetchImpl }))
    )
    expect(session.getFileStateCache().has(targetFile)).toBe(true)

    // Turn 2 (immediate warm turn < 5 min TTL, < 75% window):
    // `elideSupersededReads` MUST be disarmed — older `read` result in history stays unmutated!
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Quick follow-up question while warm", { fetchImpl }))
    )
    const warmMc = session.getLastMicroCompactResult()
    expect(warmMc).toBeDefined()
    expect(warmMc!.disarmedByWarmCache).toBe(true)
    expect(warmMc!.mutatedPrefix).toBe(false)
    expect(warmMc!.supersededReadIds).toEqual([])
    expect(session.getFileStateCache().has(targetFile)).toBe(true)

    const turn2Req = captured[captured.length - 1]!
    const turn2ReadResult = turn2Req.messages.find(
      (m) => m.role === "tool" && m.content.includes("export const value_1 = 10;")
    )
    expect(turn2ReadResult).toBeDefined()
    expect(turn2ReadResult!.content).not.toContain("<microcompacted_output")
    expect(session.getPromptCacheTracker().getHistory()[1]!.reason).toBe("cache_hit")

    // Turn 3 (cold turn after 6 min idle > 5 min cache TTL):
    // Cold elision runs, stubs superseded read, and invalidates module.ts in FileStateCache!
    session.getMicroCompactState().markTurnCompleted(Date.now() - 6 * 60_000)
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Follow-up after idle TTL expired", { fetchImpl }))
    )
    const coldMc = session.getLastMicroCompactResult()
    expect(coldMc).toBeDefined()
    expect(coldMc!.mode).toBe("idle_ttl")
    expect(coldMc!.disarmedByWarmCache).toBe(false)
    expect(coldMc!.supersededReadIds.length).toBe(1)
    expect(session.getFileStateCache().has(targetFile)).toBe(false)

    const turn3Req = captured[captured.length - 1]!
    const turn3ToolMsgs = turn3Req.messages.filter((m) => m.role === "tool")
    expect(
      turn3ToolMsgs.some((m) => m.content.includes('<microcompacted_output') && m.content.includes('superseded_by="edit"'))
    ).toBe(true)
  })
})
