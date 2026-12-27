import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { saveStoredOpenAgentsAuth } from "../src/auth/openagentsAuth.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import { parseCliArgs } from "../src/cli.ts"
import { makeAgentId } from "../src/contracts/ids.ts"
import {
  AGENT_TOOL_NAME,
  ChatSession,
  FORK_CHILD_LINEAGE_TAG,
  FORK_PLACEHOLDER_TOOL_RESULT,
  MAX_SUBAGENT_MEMORY_ENTRIES,
  SUBAGENT_FADE_DURATION_MS,
  SubagentFadeTracker,
  SubagentLiveSummarizer,
  appendBoundedSubagentEntry,
  blendHexOpacity,
  buildPsionicForkContext,
  buildSubagentSystemPrompt,
  checkWorktreeToolConfinement,
  condensePurposeSummary,
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  createDefaultWorkspaceTools,
  createSessionTranscript,
  createSubagentTool,
  enforcePermissionFloor,
  formatFooterRight,
  formatInstantToolActivity,
  formatMainPanelLine,
  formatPanelDuration,
  formatSubagentModelBadge,
  formatSubagentPanelLine,
  isGeminiThoughtSignatureEndpoint,
  parseSseDataPayload,
  parseSubagentSummaryOutput,
  readStoredPreferences,
  resolveChatSelection,
  resolveSubagentEndpoint,
  resolveSubagentReasoningEffort,
  resolveSubagentSidechainPaths,
  sanitizeActivitySummary,
  saveStoredPreferences,
  selectSubagentSummaryEndpoint,
  selectSubagentTools,
  serializeOpenAiMessages,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatTurnEvent,
  type SubagentRecord,
  type SubagentTranscriptEntry,
  type WorkspaceTool
} from "../src/index.ts"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "mock-local",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "local/pq4a"
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of chunks) {
        controller.enqueue(encoder.encode(`data: ${line}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const tempHomes: Array<string> = []

function makeTempHome(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempHomes.push(dir)
  return dir
}

afterEach(() => {
  while (tempHomes.length > 0) {
    const dir = tempHomes.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("Psionic Code subagent delegation", () => {
  it("exposes `agent` on root ChatSession and enforces least-privilege + depth-1 guard on child pools", () => {
    const session = new ChatSession(mockEndpoint, undefined, [], "local", undefined, undefined, process.cwd(), undefined, {
      homeDir: makeTempHome("psionic-subagent-root-home-")
    })
    try {
    const names = session.getTools().map((t) => t.name)
    expect(names).toContain(AGENT_TOOL_NAME)
    expect(names).toContain("read")
    expect(names).toContain("write")
    expect(names).toContain("bash")

    const slash = session.handleInput("/agents")
    expect(slash.kind).toBe("output")
    if (slash.kind === "output") {
      expect(slash.text).toContain("explore")
      expect(slash.text).toContain("plan")
      expect(slash.text).toContain("general")
    }

    const base = createDefaultWorkspaceTools()
    const exploreTools = selectSubagentTools(base, "explore").map((t) => t.name)
    expect(exploreTools).toEqual(["env_info", "exec_vm", "glob", "grep", "list", "read"])
    expect(exploreTools).not.toContain(AGENT_TOOL_NAME)
    expect(exploreTools).not.toContain("write")
    expect(exploreTools).not.toContain("bash")

    const planTools = selectSubagentTools(base, "plan").map((t) => t.name)
    expect(planTools).toEqual(["env_info", "exec_vm", "glob", "grep", "list", "read"])

    const generalTools = selectSubagentTools(base, "general").map((t) => t.name)
    expect(generalTools).toContain("write")
    expect(generalTools).toContain("edit")
    expect(generalTools).toContain("bash")
    expect(generalTools).not.toContain(AGENT_TOOL_NAME)
    } finally {
      session.disposeLsp()
    }
  })

  it("blocks nested delegation when invoked at depth >= 1", async () => {
    const tool = createSubagentTool({
      getEndpoint: () => mockEndpoint,
      getCatalog: () => [],
      getMode: () => "auto",
      getBaseTools: () => createDefaultWorkspaceTools(),
      getCwd: () => process.cwd(),
      getDepth: () => 1,
      createChildSession: () => {
        throw new Error("should not spawn nested child")
      }
    })

    const out = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ description: "nested", prompt: "do something" }), {
        cwd: process.cwd(),
        sessionId: "s1",
        agentId: "subagent-1"
      })
    )
    expect(out.ok).toBe(false)
    expect(out.preview).toBe("nested delegation blocked")
  })

  it("delegates parallel explore + general subagents with live progress, workspace tools, and mutation propagation", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-subagent-test-"))
    fs.writeFileSync(path.join(tmpDir, "notes.txt"), "secret-token-42\n", "utf8")

    const observedChildToolSets: Array<ReadonlyArray<string>> = []

    const fetchImpl: typeof fetch = async (_input, init) => {
      const bodyText = typeof init?.body === "string" ? init.body : "{}"
      const payload = JSON.parse(bodyText) as {
        messages?: Array<{ role: string; content: string; tool_call_id?: string }>
        tools?: Array<{ function?: { name?: string } }>
      }
      const messages = payload.messages ?? []
      const sys = messages[0]?.content ?? ""
      const toolNames = (payload.tools ?? []).map((t) => t.function?.name ?? "").filter(Boolean)

      // Explore subagent flow
      if (sys.includes("Explore subagent")) {
        observedChildToolSets.push(toolNames)
        const hasToolMsg = messages.some((m) => m.role === "tool")
        if (!hasToolMsg) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "child-read-1",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ filePath: "notes.txt" })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "Found secret-token-42 in notes.txt:1." } }],
            usage: { prompt_tokens: 40, completion_tokens: 12 }
          })
        ])
      }

      // General worker subagent flow
      if (sys.includes("General-Purpose worker subagent")) {
        observedChildToolSets.push(toolNames)
        const hasToolMsg = messages.some((m) => m.role === "tool")
        if (!hasToolMsg) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "child-write-1",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({
                            filePath: "out.txt",
                            content: "created by subagent\n"
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "Created out.txt successfully." } }],
            usage: { prompt_tokens: 45, completion_tokens: 10 }
          })
        ])
      }

      // Parent session flow
      const toolResults = messages.filter((m) => m.role === "tool")
      if (toolResults.length === 0) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "parent-agent-1",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          subagent_type: "explore",
                          description: "Read notes.txt",
                          prompt: "Read notes.txt and report its contents."
                        })
                      }
                    },
                    {
                      index: 1,
                      id: "parent-agent-2",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          subagent_type: "general",
                          description: "Create out.txt",
                          prompt: "Write out.txt with a confirmation message."
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }

      const combined = toolResults.map((m) => m.content).join("\n")
      expect(combined).toContain("<subagent_result")
      expect(combined).toContain("secret-token-42")
      expect(combined).toContain("Created out.txt")

      return makeSseResponse([
        JSON.stringify({
          choices: [
            {
              delta: {
                content:
                  "Both subagents finished: notes.txt has secret-token-42 and out.txt was written."
              }
            }
          ],
          usage: { prompt_tokens: 120, completion_tokens: 20 }
        })
      ])
    }

    const tmpHome = makeTempHome("psionic-subagent-test-home-")
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "auto",
      undefined,
      createDefaultWorkspaceTools(),
      tmpDir,
      undefined,
      { homeDir: tmpHome }
    )
    try {

      const events: ReadonlyArray<ChatTurnEvent> = await Effect.runPromise(
        Stream.runCollect(session.streamTurn("Delegate both tasks in parallel.", { fetchImpl }))
      )

      const progressEvents = events.filter((e) => e._tag === "ToolCallProgress")
      const resultEvents = events.filter((e) => e._tag === "ToolCallResult")
      const doneEvent = events.find((e) => e._tag === "Done")

      expect(progressEvents.length).toBeGreaterThanOrEqual(2)
      expect(resultEvents).toHaveLength(2)
      expect(resultEvents.every((e) => e._tag === "ToolCallResult" && e.ok)).toBe(true)
      expect(
        resultEvents.some(
          (e) => e._tag === "ToolCallResult" && e.id === "parent-agent-2" && e.mutated === true
        )
      ).toBe(true)
      expect(doneEvent?._tag).toBe("Done")
      if (doneEvent?._tag === "Done") {
        expect(doneEvent.text).toContain("secret-token-42")
        expect(doneEvent.text).toContain("out.txt")
      }
      expect(fs.readFileSync(path.join(tmpDir, "out.txt"), "utf8")).toBe("created by subagent\n")

      // No child subagent ever received the `agent` tool
      expect(observedChildToolSets.length).toBeGreaterThanOrEqual(2)
      for (const toolSet of observedChildToolSets) {
        expect(toolSet).not.toContain(AGENT_TOOL_NAME)
      }

      // Live SubagentRegistry recorded both subagents and their full transcripts
      const visible = session.getSubagentRegistry().listVisible()
      expect(visible).toHaveLength(2)
      expect(visible[0]?.subagentType).toBe("explore")
      expect(visible[0]?.status).toBe("completed")
      expect(visible[0]?.entries.some((e) => e.kind === "prompt")).toBe(true)
      expect(visible[0]?.entries.some((e) => e.kind === "tool" && e.name === "read")).toBe(true)
      expect(visible[0]?.entries.some((e) => e.kind === "reply")).toBe(true)

      // Dismissing a completed subagent hides it from the under-input panel
      expect(session.getSubagentRegistry().stopOrDismiss(visible[0]!.id)).toBe("dismissed")
      expect(session.getSubagentRegistry().listVisible()).toHaveLength(1)
    } finally {
      session.disposeLsp()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("formats Claude Code-style under-input panel rows and footer navigation hints", () => {
    expect(formatMainPanelLine({ isSelected: false, isViewed: true })).toBe("  ● main")
    expect(formatMainPanelLine({ isSelected: true, isViewed: false })).toBe("❯ ○ main")

    const runningRow = formatSubagentPanelLine({
      subagentType: "explore",
      description: "Read package.json name/version",
      model: "google/gemini-4-neon",
      reasoningEffort: "high",
      isRunning: true,
      elapsedMs: 2500,
      tokenCount: 1420,
      isSelected: true,
      isViewed: false,
      maxWidth: 120
    })
    expect(runningRow.prefix).toBe("❯ ")
    expect(runningRow.bullet).toBe("○")
    expect(runningRow.namePart).toBe("explore: ")
    expect(runningRow.rightModel).toBe("Gemini 4 Neon (high)")
    expect(runningRow.rightMetrics).toBe("▶ 2.5s · ↓ 1,420 tokens")
    expect(runningRow.suffix).toBe(" Gemini 4 Neon (high) · ▶ 2.5s · ↓ 1,420 tokens")
    expect(runningRow.hint).toBe(" · x to stop")

    expect(formatSubagentModelBadge("local/pq4a", "medium")).toBe("PQ4A (medium)")
    expect(formatSubagentModelBadge("google/gemini-4-carbon", "xhigh")).toBe(
      "Gemini 4 Carbon (xhigh)"
    )
    expect(formatSubagentModelBadge("openagents/psionic-deepseek-v41-1214", "auto")).toBe(
      "DeepSeek V4.1 Flash (auto)"
    )
    expect(formatSubagentModelBadge("local/pq4a")).toBe("PQ4A")
    expect(formatSubagentModelBadge(undefined, "low")).toBe("low")
    expect(formatSubagentModelBadge()).toBe("")

    const doneRow = formatSubagentPanelLine({
      subagentType: "general",
      description: "Write unit tests",
      isRunning: false,
      elapsedMs: 64_000,
      tokenCount: 0,
      isSelected: true,
      isViewed: false,
      maxWidth: 100
    })
    expect(doneRow.rightModel).toBe("")
    expect(doneRow.suffix).toBe(" || 1m 4s")
    expect(doneRow.hint).toBe(" · x to clear")
    expect(formatPanelDuration(500)).toBe("0.5s")
    expect(formatPanelDuration(15_000)).toBe("15s")
    expect(formatFooterRight(false, { hasSubagents: true })).toContain("↓ agents")
    expect(formatFooterRight(false, { panelSelected: true })).toContain("enter view")
    expect(formatFooterRight(false, { viewingSubagent: true })).toContain("↓ main")
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "supports Neon and Carbon via OpenAgents Cloud for both main and subagents (per-call, default /agents model, fallback, and auth guard)",
    async () => {
    const cloudAuth: OpenAgentsStoredAuth = {
      origin: "https://openagents.com",
      accountId: "acct_1",
      email: "user@openagents.com",
      label: "User",
      accessToken: "oa_live_cloud_token",
      authKind: "api-key"
    }

    // 1. Live /api/v1/models enriches short aliases `neon` and `carbon` for exact matching
    const liveModelsFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "https://openagents.com/api/v1/models") {
        return new Response(
          JSON.stringify({
            data: [
              { id: OPENAGENTS_NEON_MODEL_ID, label: "Gemini 4 Neon", aliases: ["gemini-4-neon"] },
              {
                id: OPENAGENTS_CARBON_MODEL_ID,
                label: "Gemini 4 Carbon",
                aliases: ["gemini-4-carbon"]
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      throw new Error("offline")
    }

    const neonMain = await Effect.runPromise(
      resolveChatSelection({
        mode: "cloud",
        model: "neon",
        env: { OPENAGENTS_TOKEN: "oa_live_cloud_token" },
        homeDir: "/nonexistent-home-for-test",
        fetchImpl: liveModelsFetch
      })
    )
    expect(neonMain.endpoint).toEqual({
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_NEON_MODEL_ID,
      apiKey: "oa_live_cloud_token"
    })

    const carbonMain = await Effect.runPromise(
      resolveChatSelection({
        mode: "cloud",
        model: "carbon",
        env: { OPENAGENTS_TOKEN: "oa_live_cloud_token" },
        homeDir: "/nonexistent-home-for-test",
        fetchImpl: liveModelsFetch
      })
    )
    expect(carbonMain.endpoint.model).toBe(OPENAGENTS_CARBON_MODEL_ID)
    expect(carbonMain.endpoint.provider).toBe("openagents")
    expect(carbonMain.endpoint.baseUrl).toBe("https://openagents.com/api/v1")

    // 2. Transient /api/v1/models failure while authenticated still falls back to core Neon & Carbon catalog (admin)
    const offlineModelsFetch: typeof fetch = async () => {
      throw new Error("network timeout")
    }
    const adminHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-subagent-admin-"))
    try {
      saveStoredOpenAgentsAuth(
        {
          origin: "https://openagents.com",
          accountId: "acct_admin",
          email: "chris@openagents.com",
          label: "Chris",
          accessToken: "oa_live_cloud_token",
          authKind: "workos"
        },
        adminHome
      )
      const fallbackCarbon = await Effect.runPromise(
        resolveChatSelection({
          mode: "cloud",
          model: "carbon",
          env: {},
          homeDir: adminHome,
          fetchImpl: offlineModelsFetch
        })
      )
      expect(fallbackCarbon.endpoint.model).toBe(OPENAGENTS_CARBON_MODEL_ID)
      expect(fallbackCarbon.catalog.map((m) => m.id)).toContain(OPENAGENTS_NEON_MODEL_ID)
      expect(fallbackCarbon.catalog.map((m) => m.id)).toContain(OPENAGENTS_CARBON_MODEL_ID)
    } finally {
      fs.rmSync(adminHome, { recursive: true, force: true })
    }

    // 3. Unauthenticated request for Neon/Carbon returns actionable login error instead of routing to local
    const noAuthFail = await Effect.runPromise(
      resolveChatSelection({
        model: "carbon",
        env: {},
        homeDir: "/nonexistent-home-for-test",
        fetchImpl: offlineModelsFetch
      }).pipe(Effect.flip)
    )
    expect(noAuthFail.message).toContain(OPENAGENTS_CARBON_MODEL_ID)
    expect(noAuthFail.message).toContain("psi login")

    // 4. Hybrid delegation: local main model -> cloud Neon & Carbon subagents (both explicit and default /agents model)
    const cloudCatalog: ReadonlyArray<AvailableModelOption> = [
      {
        id: OPENAGENTS_NEON_MODEL_ID,
        label: "Gemini 4 Neon",
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        apiKey: cloudAuth.accessToken,
        status: "cloud",
        aliases: ["neon", "gemini-4-neon"]
      },
      {
        id: OPENAGENTS_CARBON_MODEL_ID,
        label: "Gemini 4 Carbon",
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        apiKey: cloudAuth.accessToken,
        status: "cloud",
        aliases: ["carbon", "gemini-4-carbon"]
      }
    ]

    const resolvedNeonSub = resolveSubagentEndpoint("neon", mockEndpoint, cloudCatalog, {
      cloudAuth,
      mode: "auto"
    })
    expect(resolvedNeonSub).toEqual({
      ok: true,
      endpoint: {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: OPENAGENTS_NEON_MODEL_ID,
        apiKey: cloudAuth.accessToken
      }
    })

    const resolvedDefaultCarbon = resolveSubagentEndpoint(undefined, mockEndpoint, cloudCatalog, {
      defaultSubagentModel: "carbon",
      cloudAuth,
      mode: "auto"
    })
    expect(resolvedDefaultCarbon).toEqual({
      ok: true,
      endpoint: {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: OPENAGENTS_CARBON_MODEL_ID,
        apiKey: cloudAuth.accessToken
      }
    })

    const resolvedInheritOverride = resolveSubagentEndpoint("inherit", mockEndpoint, cloudCatalog, {
      defaultSubagentModel: "carbon",
      cloudAuth,
      mode: "auto"
    })
    expect(resolvedInheritOverride).toEqual({ ok: true, endpoint: mockEndpoint })

    const blockedNoAuthSub = resolveSubagentEndpoint("neon", mockEndpoint, [], { mode: "auto" })
    expect(blockedNoAuthSub.ok).toBe(false)
    if (!blockedNoAuthSub.ok) {
      expect(blockedNoAuthSub.error).toContain("OpenAgents Cloud login")
    }

    // 5. End-to-end ChatSession with `/agents model carbon` + explicit `model: "neon"` routes real HTTP requests to OpenAgents Cloud
    const observedSubagentRequests: Array<{
      readonly url: string
      readonly auth: string | null
      readonly model: string
    }> = []

    const hybridFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        model?: string
        messages?: Array<{ role: string; content: string }>
      }
      const messages = body.messages ?? []
      if (url.startsWith("https://openagents.com/api/v1/")) {
        observedSubagentRequests.push({
          url,
          auth: headers.get("authorization"),
          model: body.model ?? ""
        })
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: `Answered from ${body.model ?? "unknown"}` } }],
            usage: { prompt_tokens: 20, completion_tokens: 8 }
          })
        ])
      }
      const toolResults = messages.filter((m) => m.role === "tool")
      if (toolResults.length === 0) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call-default-carbon",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          subagent_type: "explore",
                          description: "Check with default Carbon",
                          prompt: "Inspect repo layout."
                        })
                      }
                    },
                    {
                      index: 1,
                      id: "call-explicit-neon",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          subagent_type: "plan",
                          description: "Plan with Neon",
                          prompt: "Outline architecture.",
                          model: "neon"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      return makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "Both cloud subagents finished." } }],
          usage: { prompt_tokens: 50, completion_tokens: 10 }
        })
      ])
    }

    const sessionHome = makeTempHome("psionic-subagent-cloud-home-")
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      cloudCatalog,
      "auto",
      cloudAuth,
      undefined,
      process.cwd(),
      undefined,
      { homeDir: sessionHome }
    )
    try {
      const setSub = session.handleInput("/agents model carbon")
      expect(setSub.kind).toBe("output")
      if (setSub.kind === "output") {
        expect(setSub.switchedSubagentModel).toBe(OPENAGENTS_CARBON_MODEL_ID)
      }

      await Effect.runPromise(
        session
          .streamTurn("Delegate to Carbon and Neon", { fetchImpl: hybridFetch })
          .pipe(Stream.runDrain)
      )

      expect(observedSubagentRequests).toHaveLength(2)
      expect(observedSubagentRequests.map((r) => r.model).sort()).toEqual([
        OPENAGENTS_CARBON_MODEL_ID,
        OPENAGENTS_NEON_MODEL_ID
      ])
    } finally {
      session.disposeLsp()
    }
    for (const req of observedSubagentRequests) {
      expect(req.url).toBe("https://openagents.com/api/v1/chat/completions")
      expect(req.auth).toBe("Bearer oa_live_cloud_token")
    }

    // 6. CLI `--subagent-model` + preferences persistence round-trip
    const parsedCli = parseCliArgs(["--cloud", "-m", "neon", "--subagent-model", "carbon"])
    expect(parsedCli.model).toBe("neon")
    expect(parsedCli.subagentModel).toBe("carbon")

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-prefs-subagent-"))
    try {
      saveStoredPreferences({ subagentModel: OPENAGENTS_CARBON_MODEL_ID }, tmpHome)
      expect(readStoredPreferences(tmpHome)?.subagentModel).toBe(OPENAGENTS_CARBON_MODEL_ID)
      saveStoredPreferences({ subagentModel: "" }, tmpHome)
      expect(readStoredPreferences(tmpHome)?.subagentModel).toBeUndefined()
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "forwards explicit reasoning levels for Cloud Neon/Carbon main and subagents and delegates a real workspace task",
    async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-reasoning-delegate-"))
    fs.writeFileSync(path.join(tmpDir, "spec.txt"), "TARGET_VALUE=98765\n", "utf8")

    const cloudAuth: OpenAgentsStoredAuth = {
      origin: "https://openagents.com",
      accountId: "acct_r1",
      email: "dev@openagents.com",
      label: "Dev",
      accessToken: "oa_live_reasoning_token",
      authKind: "api-key"
    }

    const neonEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_NEON_MODEL_ID,
      apiKey: cloudAuth.accessToken
    }

    const cloudCatalog: ReadonlyArray<AvailableModelOption> = [
      {
        id: OPENAGENTS_NEON_MODEL_ID,
        label: "Gemini 4 Neon",
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        apiKey: cloudAuth.accessToken,
        status: "cloud",
        aliases: ["neon", "gemini-4-neon"]
      },
      {
        id: OPENAGENTS_CARBON_MODEL_ID,
        label: "Gemini 4 Carbon",
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        apiKey: cloudAuth.accessToken,
        status: "cloud",
        aliases: ["carbon", "gemini-4-carbon"]
      }
    ]

    expect(resolveSubagentReasoningEffort(undefined, "high", "low")).toBe("low")
    expect(resolveSubagentReasoningEffort("xhigh", "high", "low")).toBe("xhigh")
    expect(resolveSubagentReasoningEffort("inherit", "high", "low")).toBe("high")

    const recordedCalls: Array<{
      readonly role: "main" | "explore" | "general"
      readonly model: string
      readonly reasoningEffort: string | undefined
    }> = []

    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        model?: string
        reasoning_effort?: string
        messages?: Array<{ role: string; content: string }>
      }
      const messages = body.messages ?? []
      const sys = messages[0]?.content ?? ""

      if (sys.includes("Explore subagent")) {
        recordedCalls.push({
          role: "explore",
          model: body.model ?? "",
          reasoningEffort: body.reasoning_effort
        })
        if (!messages.some((m) => m.role === "tool")) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "sub-read-spec",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ filePath: "spec.txt" })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "Read spec.txt: TARGET_VALUE=98765." } }],
            usage: { prompt_tokens: 30, completion_tokens: 10 }
          })
        ])
      }

      if (sys.includes("General-Purpose worker subagent")) {
        recordedCalls.push({
          role: "general",
          model: body.model ?? "",
          reasoningEffort: body.reasoning_effort
        })
        if (!messages.some((m) => m.role === "tool")) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "sub-write-report",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({
                            filePath: "summary.txt",
                            content: "delegated-ok:98765\n"
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "Wrote summary.txt cleanly." } }],
            usage: { prompt_tokens: 35, completion_tokens: 9 }
          })
        ])
      }

      recordedCalls.push({
        role: "main",
        model: body.model ?? "",
        reasoningEffort: body.reasoning_effort
      })
      const toolResults = messages.filter((m) => m.role === "tool")
      if (toolResults.length === 0) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "main-delegate-carbon-low",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          subagent_type: "explore",
                          description: "Inspect spec.txt with Carbon low effort",
                          prompt: "Read spec.txt and report TARGET_VALUE.",
                          model: "carbon",
                          reasoning_effort: "low"
                        })
                      }
                    },
                    {
                      index: 1,
                      id: "main-delegate-default-xhigh",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          subagent_type: "general",
                          description: "Write summary.txt with default Neon xhigh",
                          prompt: "Write summary.txt containing delegated-ok:98765."
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }

      const joined = toolResults.map((m) => m.content).join("\n")
      expect(joined).toContain('model="google/gemini-4-carbon" reasoning_effort="low"')
      expect(joined).toContain('model="google/gemini-4-neon" reasoning_effort="xhigh"')

      return makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "Delegated task complete: TARGET_VALUE=98765." } }],
          usage: { prompt_tokens: 80, completion_tokens: 14 }
        })
      ])
    }

    const delegateHome = makeTempHome("psionic-reasoning-delegate-home-")
    let session: ChatSession | undefined
    let autoSession: ChatSession | undefined
    try {
      session = new ChatSession(
        neonEndpoint,
        undefined,
        cloudCatalog,
        "cloud",
        cloudAuth,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        { reasoningEffort: "high", homeDir: delegateHome }
      )

      const setSubModel = session.handleInput("/agents model neon")
      expect(setSubModel.kind).toBe("output")
      const setSubEffort = session.handleInput("/agents effort xhigh")
      expect(setSubEffort.kind).toBe("output")
      if (setSubEffort.kind === "output") {
        expect(setSubEffort.switchedSubagentEffort).toBe("xhigh")
      }

      const events: Array<ChatTurnEvent> = []
      await Effect.runPromise(
        session
          .streamTurn("Inspect spec.txt and write summary.txt via subagents", { fetchImpl })
          .pipe(
            Stream.runForEach((e) =>
              Effect.sync(() => {
                events.push(e)
              })
            )
          )
      )

      // Verify actual disk mutation performed by delegated subagent
      expect(fs.readFileSync(path.join(tmpDir, "summary.txt"), "utf8")).toBe("delegated-ok:98765\n")

      // Verify exact wire `model` and `reasoning_effort` values across main + both subagents
      expect(
        recordedCalls
          .filter((c) => c.role === "main")
          .every((c) => c.model === OPENAGENTS_NEON_MODEL_ID && c.reasoningEffort === "high")
      ).toBe(true)
      expect(
        recordedCalls
          .filter((c) => c.role === "explore")
          .every((c) => c.model === OPENAGENTS_CARBON_MODEL_ID && c.reasoningEffort === "low")
      ).toBe(true)
      expect(
        recordedCalls
          .filter((c) => c.role === "general")
          .every((c) => c.model === OPENAGENTS_NEON_MODEL_ID && c.reasoningEffort === "xhigh")
      ).toBe(true)

      // Verify `auto` effort on Cloud omits `reasoning_effort` (server default)
      const autoCalls: Array<string | undefined> = []
      autoSession = new ChatSession(
        neonEndpoint,
        undefined,
        cloudCatalog,
        "cloud",
        cloudAuth,
        undefined,
        tmpDir,
        undefined,
        { homeDir: delegateHome, decisionSettings: { enabled: false } }
      )
      await Effect.runPromise(
        autoSession
          .streamTurn("ping", {
            fetchImpl: async (_input, init) => {
              const b = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
                reasoning_effort?: string
              }
              autoCalls.push(b.reasoning_effort)
              return makeSseResponse([
                JSON.stringify({ choices: [{ delta: { content: "pong" } }] })
              ])
            }
          })
          .pipe(Stream.runDrain)
      )
      expect(autoCalls).toEqual([undefined])

      // Verify CLI `--effort` & `--subagent-effort` + preferences persistence
      const parsed = parseCliArgs([
        "--cloud",
        "-m",
        "neon",
        "--effort",
        "high",
        "--subagent-model",
        "carbon",
        "--subagent-effort",
        "low"
      ])
      expect(parsed.reasoningEffort).toBe("high")
      expect(parsed.subagentEffort).toBe("low")

      const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-prefs-effort-"))
      try {
        saveStoredPreferences({ subagentEffort: "medium" }, tmpHome)
        expect(readStoredPreferences(tmpHome)?.subagentEffort).toBe("medium")
        saveStoredPreferences({ subagentEffort: "" }, tmpHome)
        expect(readStoredPreferences(tmpHome)?.subagentEffort).toBeUndefined()
      } finally {
        fs.rmSync(tmpHome, { recursive: true, force: true })
      }
    } finally {
      session?.disposeLsp()
      autoSession?.disposeLsp()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("fades completed subagents 10%/s over 10s, holds at 100% while selected/viewed, and restarts fade on blur", () => {
    expect(SUBAGENT_FADE_DURATION_MS).toBe(10_000)
    expect(blendHexOpacity("#ffffff", "#000000", 1)).toBe("#ffffff")
    expect(blendHexOpacity("#ffffff", "#000000", 0.5)).toBe("#808080")
    expect(blendHexOpacity("#ffffff", "#000000", 0)).toBe("#000000")

    const tracker = new SubagentFadeTracker()
    const t0 = 100_000
    const records = [
      { id: "sub-run", status: "running" as const, endTime: undefined },
      { id: "sub-done", status: "completed" as const, endTime: t0 }
    ]

    // Immediately on completion: running=1.0, completed=1.0 (starts fading)
    let state = tracker.evaluate(records, { viewingSubagentId: undefined, selectedIndex: undefined }, t0)
    expect(state.opacities.get("sub-run")).toBe(1)
    expect(state.opacities.get("sub-done")).toBe(1)
    expect(state.expiredIds).toEqual([])
    expect(state.hasFading).toBe(true)

    // After 1s -> 90%, after 6s -> 40%
    state = tracker.evaluate(records, { viewingSubagentId: undefined, selectedIndex: undefined }, t0 + 1_000)
    expect(state.opacities.get("sub-done")).toBeCloseTo(0.9, 5)
    state = tracker.evaluate(records, { viewingSubagentId: undefined, selectedIndex: undefined }, t0 + 6_000)
    expect(state.opacities.get("sub-done")).toBeCloseTo(0.4, 5)
    expect(state.expiredIds).toEqual([])

    // User selects sub-done at t0+6s -> snaps back to 100% and never expires even past t0+20s
    state = tracker.evaluate(records, { viewingSubagentId: "sub-done", selectedIndex: 2 }, t0 + 6_000)
    expect(state.opacities.get("sub-done")).toBe(1)
    expect(state.hasFading).toBe(false)
    state = tracker.evaluate(records, { viewingSubagentId: "sub-done", selectedIndex: undefined }, t0 + 20_000)
    expect(state.opacities.get("sub-done")).toBe(1)
    expect(state.expiredIds).toEqual([])

    // User clicks away at t0+20s -> restarts a fresh 10-second fade from 100%
    state = tracker.evaluate(records, { viewingSubagentId: undefined, selectedIndex: 0 }, t0 + 20_000)
    expect(state.opacities.get("sub-done")).toBe(1)
    expect(state.hasFading).toBe(true)
    expect(state.expiredIds).toEqual([])

    // 5s later (t0+25s) -> 50% opacity
    state = tracker.evaluate(records, { viewingSubagentId: undefined, selectedIndex: 0 }, t0 + 25_000)
    expect(state.opacities.get("sub-done")).toBeCloseTo(0.5, 5)
    expect(state.expiredIds).toEqual([])

    // 10s after clicking away (t0+30s) -> 0% opacity and auto-dismisses
    state = tracker.evaluate(records, { viewingSubagentId: undefined, selectedIndex: 0 }, t0 + 30_000)
    expect(state.opacities.get("sub-done")).toBe(0)
    expect(state.expiredIds).toEqual(["sub-done"])
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "condenses persistent <=5-word purpose, splits right-aligned metrics, and drives side-inference live summaries",
    async () => {
    // Persistent <= 5-word purpose condensation
    expect(condensePurposeSummary("Delegation smoke test")).toBe("Delegation smoke test")
    expect(
      condensePurposeSummary(
        "Please audit the Convex deployment scripts and verify production schema lockstep"
      )
    ).toBe("audit the Convex deployment scripts")
    expect(condensePurposeSummary("Inspect all files in the repo")).toBe("Inspect all files")
    expect(condensePurposeSummary("", "Check git hooks in vendor/coax. Return findings.")).toBe(
      "Check git hooks in vendor/coax"
    )
    expect(formatInstantToolActivity("read", "package.json")).toBe("Reading package.json")
    expect(sanitizeActivitySummary('<think>hmm</think> "Reading package.json and apps/."')).toBe(
      "Reading package.json and apps/"
    )
    expect(
      parseSubagentSummaryOutput(
        "PURPOSE: Audit Convex deploy pipeline\nNOW: Reading schema.ts and deploy scripts.",
        true
      )
    ).toEqual({
      purpose: "Audit Convex deploy pipeline",
      activity: "Reading schema.ts and deploy scripts"
    })

    // Right-aligned layout parts separate persistent purpose + live activity (left) from model/effort + metrics + hint (right)
    const row = formatSubagentPanelLine({
      subagentType: "explore",
      description: "Map repo layout",
      activity: "Reading package.json and apps/",
      model: "local/pq4a",
      reasoningEffort: "high",
      isRunning: true,
      elapsedMs: 8400,
      tokenCount: 12480,
      isSelected: true,
      isViewed: false,
      maxWidth: 120
    })
    expect(row.purpose).toBe("Map repo layout")
    expect(row.activitySeparator).toBe(" — ")
    expect(row.activity).toBe("Reading package.json and apps/")
    expect(row.rightModel).toBe("PQ4A (high)")
    expect(row.rightMetrics).toBe("▶ 8.4s · ↓ 12,480 tokens")
    expect(row.hint).toBe(" · x to stop")

    // Smart side-inference endpoint selection avoids single-slot PQ4A contention when possible
    const pq4aEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const inklingOption: AvailableModelOption = {
      id: "local/psionic-inkling-2-mini",
      label: "Inkling 2 Mini",
      provider: "psionic-inkling",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18794/v1",
      status: "live"
    }
    const cloudAuth: OpenAgentsStoredAuth = {
      origin: "https://openagents.com",
      accountId: "acct_1",
      email: "user@openagents.com",
      label: "User",
      accessToken: "oa_tok",
      authKind: "api-key"
    }
    const withInkling = selectSubagentSummaryEndpoint({
      subagentEndpoint: pq4aEndpoint,
      catalog: [inklingOption],
      mode: "local"
    })
    expect(withInkling).toBeDefined()
    expect(withInkling?.singleSlotLocal).toBe(false)
    expect(withInkling?.endpoint.baseUrl).toBe("http://127.0.0.1:18794/v1")

    const withCloud = selectSubagentSummaryEndpoint({
      subagentEndpoint: pq4aEndpoint,
      catalog: [],
      mode: "auto",
      cloudAuth
    })
    expect(withCloud).toBeDefined()
    expect(withCloud?.singleSlotLocal).toBe(false)
    expect(withCloud?.endpoint.model).toBe(OPENAGENTS_CARBON_MODEL_ID)

    const pureLocal = selectSubagentSummaryEndpoint({
      subagentEndpoint: pq4aEndpoint,
      catalog: [],
      mode: "local"
    })
    expect(pureLocal).toBeUndefined()

    // Live side-inference summarizer refines >5-word purpose once and refreshes activity on thinking/tool boundaries
    const abortController = new AbortController()
    const record: SubagentRecord = {
      id: makeAgentId("sub-sum-1"),
      subagentType: "explore",
      description: "Inspect every single workspace package and report dependency graph issues",
      purposeSummary: condensePurposeSummary(
        "Inspect every single workspace package and report dependency graph issues"
      ),
      activitySummary: "Starting up",
      prompt: "List packages/ and read each package.json to inspect workspace deps.",
      model: "local/pq4a",
      startTime: Date.now(),
      status: "running",
      progressSummary: "Working…",
      toolCount: 0,
      tokenCount: 0,
      dismissed: false,
      entries: [
        {
          kind: "thinking",
          text: "Let me list packages/ and inspect @openagentsinc/ui and @openagentsinc/agent.",
          startedAt: Date.now(),
          finalized: true
        },
        {
          kind: "tool",
          id: "t1",
          name: "list",
          summary: "packages",
          status: "ok",
          preview: "9 entries"
        }
      ],
      abortController,
      session: {
        streamTurn: () => Stream.empty
      }
    }

    let summaryCallCount = 0
    const receivedPayloads: Array<Record<string, unknown>> = []
    const summaryFetch: typeof fetch = async (_input, init) => {
      summaryCallCount += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      receivedPayloads.push(body)
      const content =
        summaryCallCount === 1
          ? "PURPOSE: Audit workspace package deps\nNOW: Listing packages/ and reading manifests"
          : "Checking @openagentsinc/ui peer dependencies"
      return new Response(
        JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const updates: Array<{ purpose?: string | undefined; activity?: string | undefined }> = []
    const summarizer = new SubagentLiveSummarizer({
      record,
      endpoint: pq4aEndpoint,
      singleSlotLocal: true,
      signal: abortController.signal,
      fetchImpl: summaryFetch,
      initialDelayMs: 0,
      minIntervalMs: 0,
      intervalMs: 60_000,
      onUpdate: (update) => {
        updates.push(update)
        if (update.purpose) record.purposeSummary = update.purpose
        if (update.activity) record.activitySummary = update.activity
      }
    })

    summarizer.onThinkingFinalized()
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(updates).toHaveLength(1)
    expect(updates[0]).toEqual({
      purpose: "Audit workspace package deps",
      activity: "Listing packages/ and reading manifests"
    })
    expect(receivedPayloads[0]?.cache_prompt).toBe(false)
    expect(receivedPayloads[0]?.reasoning_effort).toBe("off")

    // Second trigger on tool completion passes previous summary and only updates activity (purpose stays persistent)
    record.entries.push({
      kind: "tool",
      id: "t2",
      name: "read",
      summary: "packages/ui/package.json",
      status: "ok",
      preview: "60 lines"
    })
    summarizer.onToolCompleted()
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(updates).toHaveLength(2)
    expect(updates[1]).toEqual({
      activity: "Checking @openagentsinc/ui peer dependencies"
    })
    expect(record.purposeSummary).toBe("Audit workspace package deps")
    summarizer.stop()
  })

  it("parses and round-trips Gemini 4 Neon/Carbon thought_signature on tool calls without leaking across models", () => {
    // 1. Parse live OpenAgents Cloud / Vertex AI SSE chunk with tool_calls[*].extra_content.google.thought_signature
    const neonChunk = parseSseDataPayload(
      "openai",
      JSON.stringify({
        choices: [
          {
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_neon_1",
                  type: "function",
                  extra_content: {
                    google: {
                      thought_signature: "sig_neon_abc123==",
                      thoughtSignatureModelId: "google/gemini-4-neon"
                    }
                  },
                  function: { name: "read", arguments: '{"path":"README.md"}' }
                }
              ]
            }
          }
        ]
      })
    )
    expect(neonChunk?.toolCallDeltas?.[0]).toMatchObject({
      index: 0,
      id: "call_neon_1",
      name: "read",
      thoughtSignature: "sig_neon_abc123==",
      thoughtSignatureModelId: "google/gemini-4-neon"
    })

    // 2. Parse Google thought-tagged content delta into reasoningDelta
    const thoughtChunk = parseSseDataPayload(
      "openai",
      JSON.stringify({
        choices: [
          {
            delta: {
              content: "Let me inspect README.md first.",
              extra_content: { google: { thought: true } }
            }
          }
        ]
      })
    )
    expect(thoughtChunk?.delta).toBeUndefined()
    expect(thoughtChunk?.reasoningDelta).toBe("Let me inspect README.md first.")

    // 3. Serialize messages: replay thought_signature ONLY on matching Gemini model lineage
    const messages = [
      { role: "user" as const, content: "Read README.md" },
      {
        role: "assistant" as const,
        content: "",
        toolCalls: [
          {
            id: "call_neon_1",
            name: "read",
            arguments: '{"path":"README.md"}',
            thoughtSignature: "sig_neon_abc123==",
            thoughtSignatureModelId: "google/gemini-4-neon"
          }
        ]
      },
      { role: "tool" as const, toolCallId: "call_neon_1", content: "# OpenAgents" }
    ]

    const neonEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_NEON_MODEL_ID
    }
    const carbonEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_CARBON_MODEL_ID
    }
    const pq4aEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }

    expect(isGeminiThoughtSignatureEndpoint(neonEndpoint)).toBe(true)
    expect(isGeminiThoughtSignatureEndpoint(carbonEndpoint)).toBe(true)
    expect(isGeminiThoughtSignatureEndpoint(pq4aEndpoint)).toBe(false)

    // Matching Neon -> preserves extra_content.google.thought_signature
    const neonWire = serializeOpenAiMessages(messages, false, neonEndpoint) as Array<{
      tool_calls?: Array<{ extra_content?: { google?: { thought_signature?: string } } }>
    }>
    expect(neonWire[1]?.tool_calls?.[0]?.extra_content?.google?.thought_signature).toBe(
      "sig_neon_abc123=="
    )

    // Switched to Carbon -> strips foreign Neon signature; in cloud builds, providerCloud injects skip_thought_signature_validator (#14902)
    const carbonWire = serializeOpenAiMessages(messages, false, carbonEndpoint) as Array<{
      tool_calls?: Array<{ extra_content?: { google?: { thought_signature?: string } } }>
    }>
    if (isCloudFeatureEnabled()) {
      expect(carbonWire[1]?.tool_calls?.[0]?.extra_content).toEqual({
        google: { thought_signature: "skip_thought_signature_validator" }
      })
    } else {
      expect(carbonWire[1]?.tool_calls?.[0]?.extra_content).toBeUndefined()
    }

    // Switched to Local PQ4A -> strips Google extra_content completely
    const pq4aWire = serializeOpenAiMessages(messages, true, pq4aEndpoint) as Array<{
      tool_calls?: Array<{ extra_content?: unknown }>
    }>
    expect(pq4aWire[1]?.tool_calls?.[0]?.extra_content).toBeUndefined()
  })

  it("inherits MCP dynamic tools, discovered skills, strict permission floor (plan & ask), and bubbles onApprovalRequest into children", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-subagent-inherit-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-subagent-inherit-home-"))
    const skillDir = path.join(tmpDir, ".agents", "skills", "demo-skill")
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo workspace skill\n---\nAlways cite line numbers.\n",
      "utf8"
    )

    const mcpReadTool: WorkspaceTool = {
      name: "mcp__demo__read_item",
      description: "Read-only MCP tool",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "Item ID" } },
        required: []
      },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isConcurrencySafe: () => true,
      isReadOnly: () => true,
      isDestructive: () => false,
      summarizeArgs: () => "id",
      executeRaw: () => Effect.succeed({ ok: true, preview: "ok", content: "mcp-read-ok" })
    }
    const mcpWriteTool: WorkspaceTool = {
      name: "mcp__demo__mutate_item",
      description: "Mutating MCP tool",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "Item ID" } },
        required: []
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: false,
      isEnabled: () => true,
      isConcurrencySafe: () => false,
      isReadOnly: () => false,
      isDestructive: () => false,
      summarizeArgs: () => "id",
      executeRaw: () =>
        Effect.succeed({ ok: true, mutated: true, preview: "ok", content: "mcp-write-ok" })
    }

    try {
      // 1. Tool pool filtering across all 6 subagent archetypes with MCP dynamic tools
      const base = createDefaultWorkspaceTools()
      const dyn = [mcpReadTool, mcpWriteTool]
      expect(selectSubagentTools(base, "explore", dyn).map((t) => t.name)).toContain(
        "mcp__demo__read_item"
      )
      expect(selectSubagentTools(base, "explore", dyn).map((t) => t.name)).not.toContain(
        "mcp__demo__mutate_item"
      )
      expect(selectSubagentTools(base, "plan", dyn).map((t) => t.name)).not.toContain(
        "mcp__demo__mutate_item"
      )
      expect(selectSubagentTools(base, "past_chat", dyn).map((t) => t.name)).toContain(
        "mcp__demo__read_item"
      )
      expect(selectSubagentTools(base, "past_chat", dyn).map((t) => t.name)).not.toContain(
        "mcp__demo__mutate_item"
      )

      const verifyNames = selectSubagentTools(base, "verify", dyn).map((t) => t.name)
      expect([...verifyNames].sort()).toEqual(["bash", "glob", "grep", "list", "read"])
      expect(verifyNames).not.toContain("mcp__demo__read_item")
      expect(verifyNames).not.toContain("mcp__demo__mutate_item")
      expect(verifyNames).not.toContain("write")
      expect(verifyNames).not.toContain("edit")

      const generalNames = selectSubagentTools(base, "general", dyn).map((t) => t.name)
      expect(generalNames).toContain("mcp__demo__read_item")
      expect(generalNames).toContain("mcp__demo__mutate_item")

      // 2. Permission floor never escalates toward auto
      expect(enforcePermissionFloor("dontAsk", "auto")).toBe("dontAsk")
      expect(enforcePermissionFloor("dontAsk", "ask")).toBe("dontAsk")
      expect(enforcePermissionFloor("ask", "auto")).toBe("ask")
      expect(enforcePermissionFloor("ask", "dontAsk")).toBe("dontAsk")
      expect(enforcePermissionFloor("auto", "ask")).toBe("ask")

      // Direct depth-1 ChatSession also discovers workspace skills and cannot escalate floor
      const directChild = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        base,
        tmpDir,
        undefined,
        {
          depth: 1,
          homeDir: tmpHome,
          permissionMode: "ask",
          permissionModeFloor: "ask"
        }
      )
      expect(directChild.getSkills().map((s) => s.name)).toContain("demo-skill")
      expect(directChild.getTools().map((t) => t.name)).toContain("skill")
      directChild.setPermissionMode("auto")
      expect(directChild.getPermissionMode()).toBe("ask")

      // 3. End-to-end: parent in `plan` mode spawns general subagent -> child inherits plan floor,
      //    receives read-only MCP tool + inherited skill tool, and cannot write files.
      let planChildWireTools: ReadonlyArray<string> = []
      const planFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content: string }>
          tools?: Array<{ function?: { name?: string } }>
        }
        const msgs = body.messages ?? []
        const sys = msgs[0]?.content ?? ""
        const toolNames = (body.tools ?? []).map((t) => t.function?.name ?? "").filter(Boolean)

        if (sys.includes("General-Purpose worker subagent")) {
          planChildWireTools = toolNames
          if (!msgs.some((m) => m.role === "tool")) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "child-plan-write",
                          function: {
                            name: "write",
                            arguments: JSON.stringify({ filePath: "blocked.txt", content: "nope" })
                          }
                        },
                        {
                          index: 1,
                          id: "child-plan-skill",
                          function: {
                            name: "skill",
                            arguments: JSON.stringify({ name: "demo-skill" })
                          }
                        }
                      ]
                    }
                  }
                ]
              })
            ])
          }
          const toolOut = msgs
            .filter((m) => m.role === "tool")
            .map((m) => m.content)
            .join("\n")
          expect(toolOut).toContain("Always cite line numbers.")
          return makeSseResponse([
            JSON.stringify({
              choices: [{ delta: { content: `Plan child saw: ${toolOut.slice(0, 120)}` } }]
            })
          ])
        }

        if (!msgs.some((m) => m.role === "tool")) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "parent-plan-agent",
                        function: {
                          name: "agent",
                          arguments: JSON.stringify({
                            subagent_type: "general",
                            description: "Check plan floor",
                            prompt: "Load demo-skill and try writing."
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Plan parent done." } }] })
        ])
      }

      const planSession = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        { homeDir: tmpHome, decisionSettings: { enabled: false } }
      )
      planSession.setDynamicTools(dyn)
      planSession.setPermissionMode("dontAsk")

      await Effect.runPromise(
        planSession.streamTurn("Delegate in dontAsk mode", { fetchImpl: planFetch }).pipe(Stream.runDrain)
      )

      expect(planChildWireTools).toContain("mcp__demo__read_item")
      expect(planChildWireTools).toContain("skill")
      expect(fs.existsSync(path.join(tmpDir, "blocked.txt"))).toBe(false)

      // 4. End-to-end: parent in `ask` mode bubbles `onApprovalRequest` into child subagent!
      const approvalRequests: Array<string> = []
      let askDecision: "allow" | "deny" = "deny"
      const askFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content: string; tool_call_id?: string }>
        }
        const msgs = body.messages ?? []
        const sys = msgs[0]?.content ?? ""

        if (sys.includes("General-Purpose worker subagent")) {
          if (!msgs.some((m) => m.role === "tool")) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: `child-ask-write-${askDecision}`,
                          function: {
                            name: "write",
                            arguments: JSON.stringify({
                              filePath: `ask-${askDecision}.txt`,
                              content: `wrote-${askDecision}\n`
                            })
                          }
                        }
                      ]
                    }
                  }
                ]
              })
            ])
          }
          const resultText = msgs.find((m) => m.role === "tool")?.content ?? ""
          return makeSseResponse([
            JSON.stringify({ choices: [{ delta: { content: `Child tool result: ${resultText}` } }] })
          ])
        }

        const expectedCallId = `parent-ask-agent-${askDecision}`
        if (!msgs.some((m) => m.role === "tool" && m.tool_call_id === expectedCallId)) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: expectedCallId,
                        function: {
                          name: "agent",
                          arguments: JSON.stringify({
                            subagent_type: "general",
                            description: `Write file (${askDecision})`,
                            prompt: "Write the requested file."
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Ask parent done." } }] })
        ])
      }

      const askSession = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        { homeDir: tmpHome, decisionSettings: { enabled: false } }
      )
      askSession.setDynamicTools(dyn)
      askSession.setPermissionMode("ask")

      // Denied in ask mode -> callback invoked and file NOT written
      askDecision = "deny"
      await Effect.runPromise(
        askSession
          .streamTurn("Delegate write under ask (deny)", {
            fetchImpl: askFetch,
            onApprovalRequest: async (req) => {
              approvalRequests.push(`deny:${req.toolName}`)
              return "deny"
            }
          })
          .pipe(Stream.runDrain)
      )
      expect(approvalRequests).toEqual(["deny:write"])
      expect(fs.existsSync(path.join(tmpDir, "ask-deny.txt"))).toBe(false)

      // Allowed in ask mode -> callback invoked and file IS written
      askDecision = "allow"
      await Effect.runPromise(
        askSession
          .streamTurn("Delegate write under ask (allow)", {
            fetchImpl: askFetch,
            onApprovalRequest: async (req) => {
              approvalRequests.push(`allow:${req.toolName}`)
              return "allow"
            }
          })
          .pipe(Stream.runDrain)
      )
      expect(approvalRequests).toEqual(["deny:write", "allow:write"])
      expect(fs.readFileSync(path.join(tmpDir, "ask-allow.txt"), "utf8")).toBe("wrote-allow\n")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("supports cache-exact forked subagents (byte-identical system prompt + FORK_CHILD_LINEAGE_TAG), cross-model relay, and verify/past_chat archetypes", async () => {
    // 1. Unit checks for same-model cache-exact fork vs cross-model relay
    const parentSnapshot = {
      provider: mockEndpoint.provider,
      model: mockEndpoint.model,
      baseUrl: mockEndpoint.baseUrl,
      systemPrompt: "PARENT_FROZEN_SYSTEM_PROMPT_V1\nRule: stay exact.",
      messages: [
        { role: "user" as const, content: "Investigate module A." },
        {
          role: "assistant" as const,
          content: "Calling agent fork.",
          reasoningContent: "Internal chain of thought",
          thoughtSignature: "sig_parent_xyz",
          toolCalls: [
            {
              id: "call_fork_1",
              name: "agent",
              arguments: '{"subagent_type":"fork","description":"check A","prompt":"audit A"}',
              thoughtSignature: "sig_tc_1"
            }
          ]
        }
      ]
    }

    const sameModelFork = buildPsionicForkContext({
      parentSnapshot,
      childEndpoint: mockEndpoint,
      childDirectivePrompt: "Audit module A thoroughly."
    })
    expect(sameModelFork.mode).toBe("same_model_cache_exact")
    expect(sameModelFork.systemPrompt).toBe(parentSnapshot.systemPrompt)
    expect(sameModelFork.initialHistory).toHaveLength(3)
    expect(sameModelFork.initialHistory[2]).toEqual({
      role: "tool",
      toolCallId: "call_fork_1",
      toolName: "agent",
      content: FORK_PLACEHOLDER_TOOL_RESULT
    })
    expect(sameModelFork.childPrompt).toContain(FORK_CHILD_LINEAGE_TAG)
    expect(sameModelFork.childPrompt).toContain("<fork_directive>")

    const crossModelFork = buildPsionicForkContext({
      parentSnapshot,
      childEndpoint: { ...mockEndpoint, provider: "openagents", model: OPENAGENTS_CARBON_MODEL_ID },
      childDirectivePrompt: "Audit module A thoroughly."
    })
    expect(crossModelFork.mode).toBe("cross_model_relay")
    expect(crossModelFork.systemPrompt).toBeUndefined()
    expect(crossModelFork.initialHistory).toHaveLength(0)
    expect(crossModelFork.childPrompt).toContain(FORK_CHILD_LINEAGE_TAG)
    expect(crossModelFork.childPrompt).toContain("<parent_conversation>")
    expect(crossModelFork.childPrompt).not.toContain("sig_parent_xyz")
    expect(crossModelFork.childPrompt).not.toContain("Internal chain of thought")

    // 2. Verify & past_chat prompts reuse monorepo subagentArchetypes rules
    const verifyPrompt = buildSubagentSystemPrompt({
      subagentType: "verify",
      description: "Verify build",
      cwd: "/tmp/repo",
      endpoint: mockEndpoint,
      mode: "auto",
      tools: selectSubagentTools(createDefaultWorkspaceTools(), "verify")
    })
    expect(verifyPrompt).toContain("[VERIFY_PASSED]")
    expect(verifyPrompt).toContain("[VERIFY_FAILED]")

    const pastChatPrompt = buildSubagentSystemPrompt({
      subagentType: "past_chat",
      description: "Search past sessions",
      cwd: "/tmp/repo",
      endpoint: mockEndpoint,
      mode: "auto",
      tools: selectSubagentTools(createDefaultWorkspaceTools(), "past_chat"),
      sessionsDir: "/tmp/sessions"
    })
    expect(pastChatPrompt).toContain("transcript archaeologist")
    expect(pastChatPrompt).toContain("/tmp/sessions")

    // 3. Fork recursion guard blocks nested fork when lineage tag is present
    const guardedTool = createSubagentTool({
      getEndpoint: () => mockEndpoint,
      getCatalog: () => [],
      getMode: () => "auto",
      getBaseTools: () => createDefaultWorkspaceTools(),
      getCwd: () => process.cwd(),
      getDepth: () => 0,
      getParentForkSnapshot: () => ({
        ...parentSnapshot,
        messages: [{ role: "user", content: `Already forked\n${FORK_CHILD_LINEAGE_TAG}` }]
      }),
      createChildSession: () => {
        throw new Error("should not spawn recursive fork")
      }
    })
    const recursionRes = await Effect.runPromise(
      guardedTool.executeRaw(
        JSON.stringify({ subagent_type: "fork", description: "nested fork", prompt: "loop" }),
        { cwd: process.cwd(), sessionId: "s1", agentId: "main" }
      )
    )
    expect(recursionRes.ok).toBe(false)
    expect(recursionRes.preview).toBe("fork recursion blocked")

    // 4. End-to-end ChatSession fork: child receives byte-identical parent system prompt prefix + history + lineage tag
    const observedPayloads: Array<{
      readonly isChild: boolean
      readonly systemPrompt: string
      readonly messages: ReadonlyArray<{ role: string; content: string; tool_call_id?: string }>
    }> = []

    const forkFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        messages?: Array<{ role: string; content: string; tool_call_id?: string }>
      }
      const msgs = body.messages ?? []
      const sys = msgs[0]?.content ?? ""
      const lastUser = [...msgs].reverse().find((m) => m.role === "user")?.content ?? ""
      const isChild = lastUser.includes(FORK_CHILD_LINEAGE_TAG)
      observedPayloads.push({ isChild, systemPrompt: sys, messages: msgs })

      if (isChild) {
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "Fork child verified parent context." } }],
            usage: { prompt_tokens: 55, completion_tokens: 9 }
          })
        ])
      }

      if (!msgs.some((m) => m.role === "tool")) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "parent-fork-call-1",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          subagent_type: "fork",
                          description: "Fork context audit",
                          prompt: "Check prior context and confirm."
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }

      return makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "Parent merged fork child reply." } }]
        })
      ])
    }

    const forkHome = makeTempHome("psionic-subagent-fork-home-")
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "auto",
      undefined,
      createDefaultWorkspaceTools(),
      process.cwd(),
      undefined,
      { homeDir: forkHome, decisionSettings: { enabled: false } }
    )
    try {
      const agentsCmd = session.handleInput("/agents")
      expect(agentsCmd.kind).toBe("output")
      if (agentsCmd.kind === "output") {
        expect(agentsCmd.text).toContain("fork")
        expect(agentsCmd.text).toContain("verify")
        expect(agentsCmd.text).toContain("past_chat")
      }

      await Effect.runPromise(
        session
          .streamTurn("Fork a child with exact parent context.", { fetchImpl: forkFetch })
          .pipe(Stream.runDrain)
      )

      const parentReq = observedPayloads.find((p) => !p.isChild)
      const childReq = observedPayloads.find((p) => p.isChild)
      expect(parentReq).toBeDefined()
      expect(childReq).toBeDefined()
      // Byte-identical system prompt prefix for KV-cache reuse!
      expect(childReq!.systemPrompt).toBe(parentReq!.systemPrompt)
      // Child inherited parent user turn + placeholder tool result for pending agent call + lineage tag
      expect(
        childReq!.messages.some(
          (m) => m.role === "user" && m.content.includes("Fork a child with exact parent context.")
        )
      ).toBe(true)
      expect(
        childReq!.messages.some(
          (m) =>
            m.role === "tool" &&
            m.tool_call_id === "parent-fork-call-1" &&
            m.content === FORK_PLACEHOLDER_TOOL_RESULT
        )
      ).toBe(true)
      const childDirective = [...childReq!.messages].reverse().find((m) => m.role === "user")
      expect(childDirective?.content).toContain(FORK_CHILD_LINEAGE_TAG)
      expect(childDirective?.content).toContain("<fork_directive>")
    } finally {
      session.disposeLsp()
    }
  })

  it("isolates edits in temporary Git worktrees (keeping modified worktrees, auto-cleaning empty ones, and enforcing confinement)", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-subagent-wt-repo-"))
    const keptWorktrees: Array<string> = []
    try {
      execFileSync("git", ["init", "-q"], { cwd: tmpRepo })
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: tmpRepo })
      execFileSync("git", ["config", "user.name", "Test"], { cwd: tmpRepo })
      fs.writeFileSync(path.join(tmpRepo, "base.txt"), "original-content\n", "utf8")
      fs.mkdirSync(path.join(tmpRepo, ".coder"), { recursive: true })
      fs.writeFileSync(
        path.join(tmpRepo, ".coder", "worktree.json"),
        JSON.stringify({ setup: "touch SHOULD_NOT_AUTO_RUN" }),
        "utf8"
      )
      execFileSync("git", ["add", "base.txt", ".coder/worktree.json"], { cwd: tmpRepo })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: tmpRepo })

      // 1. Unit check for worktree confinement helper
      expect(
        checkWorktreeToolConfinement({
          toolName: "write",
          rawArgs: JSON.stringify({ filePath: "inside.txt", content: "ok" }),
          worktreeRoot: tmpRepo
        }).safe
      ).toBe(true)
      expect(
        checkWorktreeToolConfinement({
          toolName: "write",
          rawArgs: JSON.stringify({ filePath: "../escape.txt", content: "bad" }),
          worktreeRoot: tmpRepo
        }).safe
      ).toBe(false)
      expect(
        checkWorktreeToolConfinement({
          toolName: "bash",
          rawArgs: JSON.stringify({ command: "git push origin main" }),
          worktreeRoot: tmpRepo
        }).safe
      ).toBe(false)

      // 2. End-to-end: worktree subagent writes inside worktree AND attempts an escaping write to parent repo;
      //    sibling clean worktree subagent makes no edits and is auto-removed.
      const escapedParentFile = path.join(tmpRepo, "escaped-to-parent.txt")
      let capturedToolResultBlocks: Array<string> = []

      const wtFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content: string }>
        }
        const msgs = body.messages ?? []
        const sys = msgs[0]?.content ?? ""

        // Dirty worker subagent inside isolated worktree
        if (sys.includes("General-Purpose worker subagent")) {
          if (!msgs.some((m) => m.role === "tool")) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "wt-write-safe",
                          function: {
                            name: "write",
                            arguments: JSON.stringify({
                              filePath: "isolated-feature.txt",
                              content: "written inside worktree\n"
                            })
                          }
                        },
                        {
                          index: 1,
                          id: "wt-write-escape",
                          function: {
                            name: "write",
                            arguments: JSON.stringify({
                              filePath: escapedParentFile,
                              content: "should be blocked\n"
                            })
                          }
                        }
                      ]
                    }
                  }
                ]
              })
            ])
          }
          const escapeMsg =
            msgs.find((m) => m.role === "tool" && m.content.includes("worktree"))?.content ?? ""
          return makeSseResponse([
            JSON.stringify({
              choices: [
                { delta: { content: `Wrote isolated-feature.txt; escape blocked: ${escapeMsg}` } }
              ]
            })
          ])
        }

        // Clean read-only subagent inside isolated worktree (no edits -> auto-removed)
        if (sys.includes("Explore subagent")) {
          if (!msgs.some((m) => m.role === "tool")) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "wt-read-clean",
                          function: {
                            name: "read",
                            arguments: JSON.stringify({ filePath: "base.txt" })
                          }
                        }
                      ]
                    }
                  }
                ]
              })
            ])
          }
          return makeSseResponse([
            JSON.stringify({ choices: [{ delta: { content: "Read base.txt cleanly." } }] })
          ])
        }

        // Parent turn spawning both worktree subagents
        const toolResults = msgs.filter((m) => m.role === "tool")
        if (toolResults.length === 0) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "parent-wt-dirty",
                        function: {
                          name: "agent",
                          arguments: JSON.stringify({
                            subagent_type: "general",
                            isolation: "worktree",
                            description: "Edit in worktree",
                            prompt: "Create isolated-feature.txt in your worktree."
                          })
                        }
                      },
                      {
                        index: 1,
                        id: "parent-wt-clean",
                        function: {
                          name: "agent",
                          arguments: JSON.stringify({
                            subagent_type: "explore",
                            isolation: "worktree",
                            description: "Read-only worktree",
                            prompt: "Read base.txt without editing."
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        capturedToolResultBlocks = toolResults.map((m) => m.content)
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Worktree subagents finished." } }] })
        ])
      }

      const wtHome = makeTempHome("psionic-subagent-wt-home-")
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        createDefaultWorkspaceTools(),
        tmpRepo,
        undefined,
        { homeDir: wtHome, decisionSettings: { enabled: false } }
      )
      try {

      await Effect.runPromise(
        session
          .streamTurn("Run isolated worktree subagents.", { fetchImpl: wtFetch })
          .pipe(Stream.runDrain)
      )

      // Parent working tree was NOT mutated by either subagent (and escaping write was blocked!)
      expect(fs.readFileSync(path.join(tmpRepo, "base.txt"), "utf8")).toBe("original-content\n")
      expect(fs.existsSync(path.join(tmpRepo, "isolated-feature.txt"))).toBe(false)
      expect(fs.existsSync(escapedParentFile)).toBe(false)

      // Dirty worktree was preserved with diff summary & path, and unapproved setup script was gated
      const dirtyResult = capturedToolResultBlocks.find((b) => b.includes("worktree_changes"))
      expect(dirtyResult).toBeDefined()
      expect(dirtyResult).toContain("<worktree_setup_gate>")
      const pathMatch = dirtyResult!.match(/worktree_path="([^"]+)"/)
      expect(pathMatch?.[1]).toBeTruthy()
      const keptPath = pathMatch![1]!
      keptWorktrees.push(keptPath)
      expect(fs.existsSync(path.join(keptPath, "SHOULD_NOT_AUTO_RUN"))).toBe(false)
      expect(fs.readFileSync(path.join(keptPath, "isolated-feature.txt"), "utf8")).toBe(
        "written inside worktree\n"
      )

      // Clean worktree was automatically removed on exit
      const cleanResult = capturedToolResultBlocks.find((b) => b.includes("worktree_cleanup"))
      expect(cleanResult).toBeDefined()
      expect(cleanResult).toContain('removed="true"')

      const records = session.getSubagentRegistry().listAll()
      const cleanRecord = records.find((r) => r.subagentType === "explore")
      expect(cleanRecord?.worktreeRemoved).toBe(true)

      // `git worktree list` only has the parent repo + the 1 modified worktree (not the clean one!)
      const wtList = execFileSync("git", ["worktree", "list", "--porcelain"], {
        cwd: tmpRepo,
        encoding: "utf8"
      })
      const worktreeLines = wtList.split("\n").filter((l) => l.startsWith("worktree "))
      expect(worktreeLines).toHaveLength(2)
      } finally {
        session.disposeLsp()
      }
    } finally {
      for (const wt of keptWorktrees) {
        try {
          execFileSync("git", ["worktree", "remove", "--force", wt], { cwd: tmpRepo })
        } catch {
          // ignore
        }
        try {
          fs.rmSync(path.dirname(wt), { recursive: true, force: true })
        } catch {
          // ignore
        }
      }
      fs.rmSync(tmpRepo, { recursive: true, force: true })
    }
  })

  it("caps in-memory SubagentRecord.entries at 200 and persists sidechain JSONL + .meta.json when parent has a transcript", async () => {
    // 1. Bounded in-memory UI entries cap
    const entries: Array<SubagentTranscriptEntry> = []
    appendBoundedSubagentEntry(entries, { kind: "prompt", text: "Initial prompt" })
    let droppedTotal = 0
    for (let i = 0; i < MAX_SUBAGENT_MEMORY_ENTRIES + 60; i += 1) {
      droppedTotal += appendBoundedSubagentEntry(entries, {
        kind: "tool",
        id: `t-${i}`,
        name: "read",
        summary: `file-${i}.ts`,
        status: "ok",
        preview: "ok"
      })
    }
    expect(entries).toHaveLength(MAX_SUBAGENT_MEMORY_ENTRIES)
    expect(entries[0]).toEqual({ kind: "prompt", text: "Initial prompt" })
    expect(droppedTotal).toBe(61)

    // 2. End-to-end sidechain JSONL + .meta.json persistence
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sidechain-cwd-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sidechain-home-"))
    fs.writeFileSync(path.join(tmpDir, "hello.txt"), "sidechain-hello\n", "utf8")

    try {
      const parentTranscript = createSessionTranscript({
        cwd: tmpDir,
        endpoint: mockEndpoint,
        homeDir: tmpHome
      })
      expect(parentTranscript).toBeDefined()

      const sidechainFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content: string }>
        }
        const msgs = body.messages ?? []
        const sys = msgs[0]?.content ?? ""

        if (sys.includes("Explore subagent")) {
          if (!msgs.some((m) => m.role === "tool")) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "sc-read-1",
                          function: {
                            name: "read",
                            arguments: JSON.stringify({ filePath: "hello.txt" })
                          }
                        }
                      ]
                    }
                  }
                ]
              })
            ])
          }
          return makeSseResponse([
            JSON.stringify({
              choices: [{ delta: { content: "Found sidechain-hello." } }],
              usage: { prompt_tokens: 25, completion_tokens: 7 }
            })
          ])
        }

        if (!msgs.some((m) => m.role === "tool")) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "parent-sc-1",
                        function: {
                          name: "agent",
                          arguments: JSON.stringify({
                            subagent_type: "explore",
                            description: "Read hello.txt",
                            prompt: "Read hello.txt and return its contents."
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Done with sidechain." } }] })
        ])
      }

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        parentTranscript,
        { homeDir: tmpHome, decisionSettings: { enabled: false } }
      )

      await Effect.runPromise(
        session
          .streamTurn("Spawn a subagent with sidechain logging.", { fetchImpl: sidechainFetch })
          .pipe(Stream.runDrain)
      )

      const records = session.getSubagentRegistry().listAll()
      expect(records).toHaveLength(1)
      const rec = records[0]!
      const expected = resolveSubagentSidechainPaths(
        parentTranscript!.filePath,
        parentTranscript!.sessionId,
        rec.id
      )

      expect(rec.sidechainTranscriptPath).toBe(expected.jsonlPath)
      expect(rec.sidechainMetaPath).toBe(expected.metaPath)
      expect(fs.existsSync(expected.jsonlPath)).toBe(true)
      expect(fs.existsSync(expected.metaPath)).toBe(true)

      const jsonlLines = fs
        .readFileSync(expected.jsonlPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string; name?: string })
      expect(jsonlLines.some((l) => l.type === "session_start")).toBe(true)
      expect(jsonlLines.some((l) => l.type === "user_prompt")).toBe(true)
      expect(jsonlLines.some((l) => l.type === "tool_call" && l.name === "read")).toBe(true)
      expect(jsonlLines.some((l) => l.type === "assistant_turn")).toBe(true)

      const meta = JSON.parse(fs.readFileSync(expected.metaPath, "utf8")) as Record<string, unknown>
      expect(meta["schema"]).toBe("openagents.psionic.subagent-sidechain.v1")
      expect(meta["parentSessionId"]).toBe(parentTranscript!.sessionId)
      expect(meta["subagentId"]).toBe(rec.id)
      expect(meta["subagentType"]).toBe("explore")
      expect(meta["status"]).toBe("completed")
      expect(meta["toolCount"]).toBe(1)
      expect(meta["permissionMode"]).toBe("bypassPermissions")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
