import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cli.ts"
import {
  AGENT_TOOL_NAME,
  ChatSession,
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  createDefaultWorkspaceTools,
  createSubagentTool,
  formatFooterRight,
  formatMainPanelLine,
  formatPanelDuration,
  formatSubagentPanelLine,
  readStoredPreferences,
  resolveChatSelection,
  resolveSubagentEndpoint,
  saveStoredPreferences,
  selectSubagentTools,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatTurnEvent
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

describe("Psionic Code subagent delegation", () => {
  it("exposes `agent` on root ChatSession and enforces least-privilege + depth-1 guard on child pools", () => {
    const session = new ChatSession(mockEndpoint)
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
    expect(exploreTools).toEqual(["env_info", "glob", "grep", "list", "read"])
    expect(exploreTools).not.toContain(AGENT_TOOL_NAME)
    expect(exploreTools).not.toContain("write")
    expect(exploreTools).not.toContain("bash")

    const planTools = selectSubagentTools(base, "plan").map((t) => t.name)
    expect(planTools).toEqual(["env_info", "glob", "grep", "list", "read"])

    const generalTools = selectSubagentTools(base, "general").map((t) => t.name)
    expect(generalTools).toContain("write")
    expect(generalTools).toContain("edit")
    expect(generalTools).toContain("bash")
    expect(generalTools).not.toContain(AGENT_TOOL_NAME)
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

    try {
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir
      )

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
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("formats Claude Code-style under-input panel rows and footer navigation hints", () => {
    expect(formatMainPanelLine({ isSelected: false, isViewed: true })).toBe("  ⏺ main")
    expect(formatMainPanelLine({ isSelected: true, isViewed: false })).toBe("❯ ○ main")

    const runningRow = formatSubagentPanelLine({
      subagentType: "explore",
      description: "Read package.json name/version",
      isRunning: true,
      elapsedMs: 2500,
      tokenCount: 1420,
      isSelected: true,
      isViewed: false,
      maxWidth: 100
    })
    expect(runningRow.prefix).toBe("❯ ")
    expect(runningRow.bullet).toBe("○")
    expect(runningRow.namePart).toBe("explore: ")
    expect(runningRow.suffix).toContain("▶ 2.5s · ↓ 1,420 tokens")
    expect(runningRow.hint).toBe(" · x to stop")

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
    expect(doneRow.suffix).toBe(" ⏸ 1m 4s")
    expect(doneRow.hint).toBe(" · x to clear")
    expect(formatPanelDuration(500)).toBe("0.5s")
    expect(formatPanelDuration(15_000)).toBe("15s")
    expect(formatFooterRight(false, { hasSubagents: true })).toContain("↓ agents")
    expect(formatFooterRight(false, { panelSelected: true })).toContain("enter view")
    expect(formatFooterRight(false, { viewingSubagent: true })).toContain("↓ main")
  })

  it("supports Neon and Carbon via OpenAgents Cloud for both main and subagents (per-call, default /agents model, fallback, and auth guard)", async () => {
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

    // 2. Transient /api/v1/models failure while authenticated still falls back to core Neon & Carbon catalog
    const offlineModelsFetch: typeof fetch = async () => {
      throw new Error("network timeout")
    }
    const fallbackCarbon = await Effect.runPromise(
      resolveChatSelection({
        mode: "cloud",
        model: "carbon",
        env: { OPENAGENTS_TOKEN: "oa_live_cloud_token" },
        homeDir: "/nonexistent-home-for-test",
        fetchImpl: offlineModelsFetch
      })
    )
    expect(fallbackCarbon.endpoint.model).toBe(OPENAGENTS_CARBON_MODEL_ID)
    expect(fallbackCarbon.catalog.map((m) => m.id)).toContain(OPENAGENTS_NEON_MODEL_ID)
    expect(fallbackCarbon.catalog.map((m) => m.id)).toContain(OPENAGENTS_CARBON_MODEL_ID)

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

    const session = new ChatSession(mockEndpoint, undefined, cloudCatalog, "auto", cloudAuth)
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
})
