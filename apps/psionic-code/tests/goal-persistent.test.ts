import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cli.ts"
import {
  ChatSession,
  GoalStore,
  formatFooterLeft,
  formatGoalElapsedSeconds,
  formatGoalFooterBadge,
  formatTokensCompact,
  loadThreadGoal,
  parseGoalBudget,
  type ChatEndpoint
} from "../src/index.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "mock-cloud",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "google/gemini-4-neon"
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

describe("Codex-parity /goal and /persistent modes", () => {
  it("parses budgets, formats compact indicators, persists goals, and toggles /persistent with effort save/restore", () => {
    expect(parseGoalBudget("50k")).toBe(50_000)
    expect(parseGoalBudget("1.5m")).toBe(1_500_000)
    expect(parseGoalBudget("12000")).toBe(12_000)
    expect(parseGoalBudget("invalid")).toBeUndefined()

    expect(formatTokensCompact(63_876)).toBe("63.9K")
    expect(formatTokensCompact(50_000)).toBe("50K")
    expect(formatGoalElapsedSeconds(59)).toBe("59s")
    expect(formatGoalElapsedSeconds(90 * 60)).toBe("1h 30m")
    expect(formatGoalElapsedSeconds(26 * 3600 + 5 * 60)).toBe("1d 2h 5m")

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-goal-store-"))
    try {
      const store = new GoalStore({ sessionId: "sess-1", homeDir: tmpHome, persist: true })
      const created = store.createGoal("Fix open issue #123", 50_000)
      expect(created.status).toBe("active")
      expect(loadThreadGoal("sess-1", tmpHome)?.objective).toBe("Fix open issue #123")
      expect(formatGoalFooterBadge(created)).toBe("goal:active 0/50K")

      const accounted = store.accountTurnUsage({
        tokensDelta: 12_500,
        elapsedSeconds: 90,
        emptyResponse: false
      })
      expect(formatGoalFooterBadge(accounted.goal)).toBe("goal:active 12.5K/50K")
      expect(
        formatFooterLeft({
          endpoint: mockEndpoint,
          mode: "cloud",
          persistentMode: true,
          goalBadge: formatGoalFooterBadge(accounted.goal)
        })
      ).toContain("persistent · goal:active 12.5K/50K")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }

    // /persistent saves & restores effort; /goal enables persistent mode and only /persistent turns it off
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "cloud",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { reasoningEffort: "high", persistGoal: false }
    )
    expect(session.isPersistentMode()).toBe(false)

    const onRes = session.handleInput("/persistent")
    expect(onRes.kind).toBe("persistent-changed")
    expect(session.isPersistentMode()).toBe(true)

    session.setReasoningEffort("low")
    const offRes = session.handleInput("/persistent")
    expect(offRes.kind).toBe("persistent-changed")
    expect(session.isPersistentMode()).toBe(false)
    expect(session.getReasoningEffort()).toBe("high")

    const goalRes = session.handleInput("/goal --budget 100k Resolve open issue")
    expect(goalRes.kind).toBe("goal-run")
    expect(session.isPersistentMode()).toBe(true)
    expect(session.getGoalStore().getGoal()?.tokenBudget).toBe(100_000)

    const pauseRes = session.handleInput("/goal pause")
    expect(pauseRes.kind).toBe("output")
    expect(session.getGoalStore().getGoal()?.status).toBe("paused")
    expect(session.isPersistentMode()).toBe(true)

    const resumeRes = session.handleInput("/goal resume")
    expect(resumeRes.kind).toBe("goal-run")
    expect(session.getGoalStore().getGoal()?.status).toBe("active")

    const editRes = session.handleInput("/goal edit Resolve issue and add regression test")
    expect(editRes.kind).toBe("goal-run")
    expect(session.getGoalStore().getGoal()?.objective).toBe(
      "Resolve issue and add regression test"
    )
  })

  it("enforces Codex goal tool guards (persistent required, single active goal, allowed update statuses)", async () => {
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "cloud",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { persistGoal: false }
    )
    const createTool = session.getTools().find((t) => t.name === "create_goal")
    const updateTool = session.getTools().find((t) => t.name === "update_goal")
    const getTool = session.getTools().find((t) => t.name === "get_goal")
    expect(createTool).toBeDefined()
    expect(updateTool).toBeDefined()
    expect(getTool).toBeDefined()

    const ctx = { cwd: process.cwd(), sessionId: "s1", agentId: "main" }
    const denied = await Effect.runPromise(
      createTool!.executeRaw(JSON.stringify({ objective: "Do work" }), ctx)
    )
    expect(denied.ok).toBe(false)
    expect(denied.preview).toBe("persistent mode required")

    session.enablePersistentMode()
    const created = await Effect.runPromise(
      createTool!.executeRaw(JSON.stringify({ objective: "Ship feature", token_budget: 5000 }), ctx)
    )
    expect(created.ok).toBe(true)

    const duplicate = await Effect.runPromise(
      createTool!.executeRaw(JSON.stringify({ objective: "Second goal" }), ctx)
    )
    expect(duplicate.ok).toBe(false)

    const badStatus = await Effect.runPromise(
      updateTool!.executeRaw(JSON.stringify({ status: "active" }), ctx)
    )
    expect(badStatus.ok).toBe(false)
    expect(badStatus.preview).toBe("forbidden status")

    const completed = await Effect.runPromise(
      updateTool!.executeRaw(JSON.stringify({ status: "complete" }), ctx)
    )
    expect(completed.ok).toBe(true)
    expect(session.getGoalStore().getGoal()?.status).toBe("complete")
  })

  it("runs an autonomous multi-turn /goal loop headlessly until verified update_goal(complete) and respects token budgets", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-goal-loop-"))
    let turnNumber = 0
    const capturedPrompts: Array<string> = []

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "mock/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        messages?: Array<{ role: string; content: string }>
      }
      const messages = body.messages ?? []
      const sys = messages[0]?.content ?? ""
      const last = messages[messages.length - 1]

      // Read-only `verify` subagent (`PBD-04` Path B) spawned by `update_goal({ status: "complete" })`:
      if (!sys.includes("<persistent_mode>")) {
        if (last?.role !== "tool") {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c_verify_read",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ filePath: "fix.txt" })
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
            choices: [{ delta: { content: "[VERIFY_PASSED]\nVerified fix.txt contains fixed." } }],
            usage: { prompt_tokens: 40, completion_tokens: 12 }
          })
        ])
      }

      expect(sys).toContain("<persistent_mode>")
      expect(sys).toContain("<goal_objective>")

      if (last?.role === "user") {
        turnNumber += 1
        capturedPrompts.push(last.content)
      }

      // Turn 1: write fix file, do NOT complete goal yet -> triggers automatic continuation!
      if (turnNumber === 1) {
        if (last?.role !== "tool") {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c_write",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ filePath: "fix.txt", content: "fixed\n" })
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
            choices: [{ delta: { content: "Wrote fix.txt; still need to verify." } }],
            usage: { prompt_tokens: 100, completion_tokens: 20 }
          })
        ])
      }

      // Turn 2 (automatic goal continuation): verify fix.txt and call update_goal({ status: "complete" })
      if (last?.role !== "tool") {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "c_complete",
                      function: {
                        name: "update_goal",
                        arguments: JSON.stringify({ status: "complete" })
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
          choices: [{ delta: { content: "Verified fix.txt and marked goal complete." } }],
          usage: { prompt_tokens: 120, completion_tokens: 25 }
        })
      ])
    }

    const stdoutChunks: Array<string> = []
    try {
      const code = await runHeadlessPrompt({
        baseUrl: "http://127.0.0.1:9999/v1",
        model: "mock/pq4a",
        prompt: "",
        goal: "Create and verify fix.txt",
        goalBudget: 10_000,
        cwd: tmpDir,
        json: true,
        writeStdout: (c) => stdoutChunks.push(c),
        writeStderr: () => {},
        fetchImpl
      })
      expect(code).toBe(0)
      expect(fs.readFileSync(path.join(tmpDir, "fix.txt"), "utf8")).toBe("fixed\n")
      expect(turnNumber).toBe(2)
      expect(capturedPrompts[1]).toContain("Continue working toward the active thread goal.")

      const events = stdoutChunks
        .join("")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type?: string; goal?: { status?: string } })
      expect(events.some((e) => e.type === "goal_continuation")).toBe(true)
      const finished = events.find((e) => e.type === "goal_finished")
      expect(finished?.goal?.status).toBe("complete")

      // CLI parsing for --goal, --goal-budget, --max-continuations, --persistent
      const parsed = parseCliArgs([
        "--goal",
        "Fix open issue",
        "--goal-budget",
        "250k",
        "--max-continuations",
        "12",
        "--persistent",
        "--json"
      ])
      expect(parsed.mode).toBe("print")
      expect(parsed.goal).toBe("Fix open issue")
      expect(parsed.goalBudget).toBe(250_000)
      expect(parsed.maxContinuations).toBe(12)
      expect(parsed.persistent).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 15_000)

  it("triggers budget_limited wrap-up when token budget is reached and persistent-mode todo follow-ups", async () => {
    // 1. Token budget cap test
    let budgetCalls = 0
    const budgetEvents: Array<string> = []
    const budgetCode = await runHeadlessPrompt({
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "mock/pq4a",
      prompt: "",
      goal: "Long task",
      goalBudget: 100,
      json: true,
      writeStdout: (c) => budgetEvents.push(c),
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "mock/pq4a" }] }), { status: 200 })
        }
        budgetCalls += 1
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  content: budgetCalls === 1 ? "Made initial progress." : "Budget wrap-up summary."
                }
              }
            ],
            usage: { prompt_tokens: 90, completion_tokens: 30 }
          })
        ])
      }
    })
    expect(budgetCode).toBe(0)
    expect(budgetCalls).toBe(2) // Turn 1 exceeds 100-token budget -> Turn 2 wrap-up -> stops
    expect(budgetEvents.join("")).toContain('"type":"goal_budget_limited"')

    // 2. Persistent mode open-todo follow-up test
    let persistTurns = 0
    const persistEvents: Array<string> = []
    const persistCode = await runHeadlessPrompt({
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "mock/pq4a",
      prompt: "Track and complete checklist",
      persistent: true,
      json: true,
      writeStdout: (c) => persistEvents.push(c),
      writeStderr: () => {},
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "mock/pq4a" }] }), { status: 200 })
        }
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content: string }>
        }
        const last = body.messages?.[body.messages.length - 1]
        if (last?.role === "user") persistTurns += 1
        if (persistTurns === 1 && last?.role !== "tool") {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "t1",
                        function: {
                          name: "todowrite",
                          arguments: JSON.stringify({
                            todos: [{ id: "1", content: "Verify build", status: "pending" }]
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
        if (persistTurns === 2 && last?.role !== "tool") {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "t2",
                        function: {
                          name: "todowrite",
                          arguments: JSON.stringify({
                            todos: [{ id: "1", content: "Verify build", status: "completed" }]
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
          JSON.stringify({ choices: [{ delta: { content: `Turn ${persistTurns} done.` } }] })
        ])
      }
    })
    expect(persistCode).toBe(0)
    expect(persistTurns).toBe(2)
    expect(persistEvents.join("")).toContain('"type":"persistent_followup"')
  }, 15_000)
})
