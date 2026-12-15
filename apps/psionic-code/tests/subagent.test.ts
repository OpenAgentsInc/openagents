import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  AGENT_TOOL_NAME,
  ChatSession,
  createDefaultWorkspaceTools,
  createSubagentTool,
  formatFooterRight,
  formatMainPanelLine,
  formatPanelDuration,
  formatSubagentPanelLine,
  selectSubagentTools,
  type ChatEndpoint,
  type ChatTurnEvent
} from "../src/index.ts"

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
})
