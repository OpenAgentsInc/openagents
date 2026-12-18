import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  ChatSession,
  exportSession,
  type ChatEndpoint,
  type WorkspaceTool
} from "../src/index.ts"
import { isNonMutatingInspectionBashCommand } from "../src/chat/session.ts"
import { parseAndValidateAtif } from "@openagentsinc/shared/atif-traces.ts"

const localPq4aEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const localInklingEndpoint: ChatEndpoint = {
  provider: "psionic-inkling",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:18794/v1",
  model: "local/psionic-inkling-2-mini"
}

function makeSseResponse(payload: Record<string, unknown>): Response {
  const sse = `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`
  return new Response(sse, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("Issue #14773 — Bash Doom-Loop Breaker & PQ4A Effort Escalation", () => {
  it("classifies piped/chained read-only git inspection commands as non-mutating and rejects mutating commands", () => {
    const coderosLoopCommand =
      'git log --oneline -1 941a4d5a0d; git branch --contains 941a4d5a0d 2>/dev/null | head -5; echo ===; git log --oneline origin/main --grep="drop root coax" -1; echo ===; git ls-tree origin/main --name-only | grep -E "^(coax|psionic)$" || echo "not in origin/main tree"'
    expect(isNonMutatingInspectionBashCommand(coderosLoopCommand)).toBe(true)
    expect(isNonMutatingInspectionBashCommand("git status --short && git stash list | head -10")).toBe(
      true
    )
    expect(isNonMutatingInspectionBashCommand('echo "a -> b" && git diff --stat 2>&1')).toBe(true)

    expect(isNonMutatingInspectionBashCommand("git reset --hard origin/main")).toBe(false)
    expect(isNonMutatingInspectionBashCommand("git branch -D old-branch")).toBe(false)
    expect(isNonMutatingInspectionBashCommand("rm -rf coax/")).toBe(false)
    expect(isNonMutatingInspectionBashCommand("echo hi > out.txt")).toBe(false)
    expect(isNonMutatingInspectionBashCommand("sed -i 's/a/b/g' foo.ts")).toBe(false)
    expect(isNonMutatingInspectionBashCommand("git status && git clean -fd")).toBe(false)
  })

  it("blocks repeated identical piped bash calls on the 3rd invocation, escalates PQ4A effort, and forces termination", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-doom-loop-"))
    const loopCmd =
      'git log --oneline -1 941a4d5a0d; git branch --contains 941a4d5a0d 2>/dev/null | head -5; echo ===; git ls-tree origin/main --name-only | grep -E "^(coax|psionic)$" || echo "not in origin/main tree"'

    let actualBashExecutions = 0
    const mockBashTool: WorkspaceTool = {
      name: "bash",
      description: "Run shell command",
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"]
      },
      readOnly: false,
      origin: "builtin",
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: (raw) => raw.slice(0, 60),
      executeRaw: () =>
        Effect.sync(() => {
          actualBashExecutions += 1
          return {
            ok: true,
            // Mirrors real workspaceTools.ts: piped bash reports mutated: true!
            mutated: true,
            preview: "exit 0",
            content: "exit 0\n941a4d5a0d refactor(coax)\n* main\n===\nnot in origin/main tree"
          }
        })
    }

    const session = new ChatSession(
      localPq4aEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [mockBashTool],
      tmpDir,
      undefined,
      {
        permissionMode: "bypassPermissions",
        reasoningEffort: "auto",
        decisionSettings: { enabled: false }
      }
    )

    const seenEfforts: Array<string | undefined> = []
    const seenToolChoices: Array<unknown> = []
    const seenToolResultMessages: Array<string> = []
    let roundReq = 0

    const mockFetch: typeof fetch = (async (_url, init) => {
      roundReq += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly reasoning_effort?: string
        readonly tool_choice?: unknown
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
      }
      seenEfforts.push(body.reasoning_effort)
      seenToolChoices.push(body.tool_choice)
      for (const m of body.messages ?? []) {
        if (m.role === "tool" && !seenToolResultMessages.includes(m.content)) {
          seenToolResultMessages.push(m.content)
        }
      }

      // If hard-none synthesis was enforced (`tool_choice: "none"`), emit final answer
      if (body.tool_choice === "none") {
        return makeSseResponse({
          choices: [
            {
              delta: { content: "Here is the final answer after loop termination." },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 400, completion_tokens: 30 }
        })
      }

      // Stubbornly keep emitting the exact same bash tool call every round (even ignoring notice once)
      return makeSseResponse({
        choices: [
          {
            delta: {
              content: "Let me check the untracked dirs before deciding.",
              tool_calls: [
                {
                  index: 0,
                  id: `call_loop_${roundReq}`,
                  type: "function",
                  function: {
                    name: "bash",
                    arguments: JSON.stringify({ command: loopCmd })
                  }
                }
              ]
            },
            finish_reason: "tool_calls"
          }
        ],
        usage: { prompt_tokens: 200 + roundReq * 40, completion_tokens: 50 }
      })
    }) as typeof fetch

    try {
      const events = await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("get me to a clean main branch", {
            fetchImpl: mockFetch
          })
        )
      )

      const eventList = Array.from(events)
      const doneEv = eventList.find((e) => e._tag === "Done")
      expect(doneEv).toBeDefined()

      // Must only actually execute bash TWICE (3rd call is hard-blocked before execution)
      expect(actualBashExecutions).toBe(2)
      // Must terminate quickly (Round 1 exec, Round 2 exec+warn, Round 3 blocked+notice, Round 4 ignored notice -> Round 5 hard-none)
      expect(roundReq).toBeLessThanOrEqual(5)
      // Round 1 runs at IR6 Stage-1 "medium" (matching anchor_effort="medium") and escalates to Stage-2 "high" after repeat warning
      expect(seenEfforts[0]).toBe("medium")
      expect(seenEfforts).toContain("high")
      // Final forced round must have used tool_choice: "none"
      expect(seenToolChoices[seenToolChoices.length - 1]).toBe("none")
      // Warning note on 2nd repeat and hard-block message on 3rd repeat must appear
      expect(
        seenToolResultMessages.some((m) => m.includes("Repeated identical tool call detected (2×"))
      ).toBe(true)
      expect(seenToolResultMessages.some((m) => m.includes("Duplicate tool call blocked:"))).toBe(
        true
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("allows polling bash commands with changing output and resets repeat counts after a real edit", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-loop-allow-"))
    let pollCounter = 0

    const mockBashTool: WorkspaceTool = {
      name: "bash",
      description: "Run shell command",
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"]
      },
      readOnly: false,
      origin: "builtin",
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: (raw) => raw.slice(0, 60),
      executeRaw: (raw) =>
        Effect.sync(() => {
          const parsed = JSON.parse(raw) as { command: string }
          if (parsed.command === "git status --short") {
            pollCounter += 1
            return {
              ok: true,
              mutated: false,
              preview: "exit 0",
              content: `exit 0\nchanged-line-${pollCounter}`
            }
          }
          return {
            ok: true,
            mutated: true,
            preview: "exit 0",
            content: "exit 0\nsame-test-output"
          }
        })
    }

    const mockEditTool: WorkspaceTool = {
      name: "edit",
      description: "Edit a file",
      parameters: {
        type: "object",
        properties: { filePath: { type: "string" } },
        required: ["filePath"]
      },
      readOnly: false,
      origin: "builtin",
      concurrencySafe: false,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => false,
      summarizeArgs: (raw) => raw,
      executeRaw: () =>
        Effect.sync(() => ({
          ok: true,
          mutated: true,
          preview: "edited",
          content: "Edited file successfully."
        }))
    }

    const session = new ChatSession(
      localInklingEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [mockBashTool, mockEditTool],
      tmpDir,
      undefined,
      { permissionMode: "bypassPermissions", decisionSettings: { enabled: false } }
    )

    let step = 0
    const mockFetch: typeof fetch = (async () => {
      step += 1
      if (step <= 4) {
        // 4 polls of git status with changing stdout must ALL run without blocking
        return makeSseResponse({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: `call_poll_${step}`,
                    type: "function",
                    function: {
                      name: "bash",
                      arguments: JSON.stringify({ command: "git status --short" })
                    }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 }
        })
      }
      if (step === 5 || step === 6) {
        return makeSseResponse({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: `call_test_${step}`,
                    type: "function",
                    function: {
                      name: "bash",
                      arguments: JSON.stringify({ command: "pnpm test" })
                    }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 }
        })
      }
      if (step === 7) {
        // Intervening file edit resets repeat counter for `pnpm test`
        return makeSseResponse({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_edit_1",
                    type: "function",
                    function: {
                      name: "edit",
                      arguments: JSON.stringify({ filePath: "src/app.ts" })
                    }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 }
        })
      }
      if (step === 8) {
        // Re-running `pnpm test` after an edit must NOT be blocked
        return makeSseResponse({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_test_after_edit",
                    type: "function",
                    function: {
                      name: "bash",
                      arguments: JSON.stringify({ command: "pnpm test" })
                    }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 }
        })
      }
      return makeSseResponse({
        choices: [
          {
            delta: { content: "All polls and post-edit test re-run succeeded." },
            finish_reason: "stop"
          }
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 }
      })
    }) as typeof fetch

    try {
      const events = await Effect.runPromise(
        Stream.runCollect(session.streamTurn("poll and test", { fetchImpl: mockFetch }))
      )
      const toolResults = Array.from(events).filter((e) => e._tag === "ToolCallResult")
      expect(pollCounter).toBe(4)
      // None of the 4 polls or the post-edit test re-run were blocked
      expect(toolResults.every((r) => r.ok)).toBe(true)
      expect(toolResults.length).toBe(8)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("catches alternating A -> B -> A -> B -> A non-mutating piped bash cycles", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-alt-loop-"))
    const cmdA = "git log --oneline -1 | head -1"
    const cmdB = "git branch --list | head -5"
    let executionsA = 0
    let executionsB = 0

    const mockBashTool: WorkspaceTool = {
      name: "bash",
      description: "Run shell command",
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"]
      },
      readOnly: false,
      origin: "builtin",
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: (raw) => raw.slice(0, 40),
      executeRaw: (raw) =>
        Effect.sync(() => {
          const parsed = JSON.parse(raw) as { command: string }
          if (parsed.command === cmdA) {
            executionsA += 1
            return { ok: true, mutated: true, preview: "exit 0", content: "exit 0\nabc123 commit" }
          }
          executionsB += 1
          return { ok: true, mutated: true, preview: "exit 0", content: "exit 0\n* main" }
        })
    }

    const session = new ChatSession(
      localInklingEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [mockBashTool],
      tmpDir,
      undefined,
      { permissionMode: "bypassPermissions", decisionSettings: { enabled: false } }
    )

    let req = 0
    const mockFetch: typeof fetch = (async (_url, init) => {
      req += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as { readonly tool_choice?: unknown }
      if (body.tool_choice === "none") {
        return makeSseResponse({
          choices: [{ delta: { content: "Stopped alternating loop." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 150, completion_tokens: 15 }
        })
      }
      const nextCmd = req % 2 === 1 ? cmdA : cmdB
      return makeSseResponse({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: `call_alt_${req}`,
                  type: "function",
                  function: { name: "bash", arguments: JSON.stringify({ command: nextCmd }) }
                }
              ]
            },
            finish_reason: "tool_calls"
          }
        ],
        usage: { prompt_tokens: 150, completion_tokens: 20 }
      })
    }) as typeof fetch

    try {
      await Effect.runPromise(
        Stream.runCollect(session.streamTurn("check git", { fetchImpl: mockFetch }))
      )
      // A ran twice (rounds 1, 3), B ran twice (rounds 2, 4), then A on round 5 was hard-blocked
      expect(executionsA).toBe(2)
      expect(executionsB).toBe(2)
      expect(req).toBeLessThanOrEqual(7)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("preserves repeated bash loop tracking across mid-turn compaction", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-compact-loop-"))
    const loopCmd = "git log --oneline -1 | head -1"
    let loopExecutions = 0
    let callCounter = 0

    const mockBashTool: WorkspaceTool = {
      name: "bash",
      description: "Run shell command",
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"]
      },
      readOnly: false,
      origin: "builtin",
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: (raw) => raw.slice(0, 40),
      executeRaw: (raw) =>
        Effect.sync(() => {
          callCounter += 1
          const parsed = JSON.parse(raw) as { command: string }
          if (parsed.command === loopCmd) {
            loopExecutions += 1
            return {
              ok: true,
              mutated: true,
              preview: "exit 0",
              content: `exit 0\nidentical-loop-output-${"x".repeat(400)}`
            }
          }
          return {
            ok: true,
            mutated: true,
            preview: "exit 0",
            content: `exit 0\nfiller-${callCounter}-${"y".repeat(600)}`
          }
        })
    }

    const session = new ChatSession(
      localInklingEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [mockBashTool],
      tmpDir,
      undefined,
      {
        permissionMode: "bypassPermissions",
        decisionSettings: { enabled: false },
        contextWindowTokens: 1_800,
        midTurnCompaction: {
          enabled: true,
          highWaterRatio: 0.45,
          keepRecentRounds: 2,
          cooldownRounds: 1
        }
      }
    )

    let req = 0
    const mockFetch: typeof fetch = (async (_url, init) => {
      req += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as { readonly tool_choice?: unknown }
      if (body.tool_choice === "none") {
        return makeSseResponse({
          choices: [{ delta: { content: "Terminated after compaction." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 900, completion_tokens: 20 }
        })
      }
      // Rounds 1-2: repeat loopCmd twice; Rounds 3-6: filler non-mutating inspections to trigger mid-turn compaction;
      // Round 7+: re-emit loopCmd — must STILL be hard-blocked despite mid-turn compaction!
      const cmd =
        req <= 2 || req >= 7 ? loopCmd : `echo filler_${req} | head -1`
      return makeSseResponse({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: `call_cmp_${req}`,
                  type: "function",
                  function: { name: "bash", arguments: JSON.stringify({ command: cmd }) }
                }
              ]
            },
            finish_reason: "tool_calls"
          }
        ],
        usage: { prompt_tokens: 300 + req * 250, completion_tokens: 40 }
      })
    }) as typeof fetch

    try {
      const events = await Effect.runPromise(
        Stream.runCollect(session.streamTurn("inspect repo", { fetchImpl: mockFetch }))
      )
      const notices = Array.from(events).filter((e) => e._tag === "SystemOneNotice")
      expect(notices.some((n) => n.component === "mid_turn_compact")).toBe(true)
      // Despite mid-turn compaction firing between round 2 and round 7, loopCmd was STILL blocked on round 7!
      expect(loopExecutions).toBe(2)
      expect(req).toBeLessThanOrEqual(9)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("Issue #14774 — Post-Abort /export Retains Rounds, Token Metrics, and Accurate State", () => {
  it("preserves completed rounds, token counts, and startedAt for /export after an aborted turn", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-abort-export-"))
    let resolveSlowStarted!: () => void
    const slowStarted = new Promise<void>((resolve) => {
      resolveSlowStarted = resolve
    })

    const probeTool: WorkspaceTool = {
      name: "fast_or_slow",
      description: "Fast round 1, slow round 2",
      parameters: {
        type: "object",
        properties: { phase: { type: "string" } },
        required: ["phase"]
      },
      readOnly: true,
      origin: "builtin",
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: (raw) => raw,
      executeRaw: (raw, ctx) =>
        Effect.promise(async () => {
          const parsed = JSON.parse(raw) as { phase: string }
          if (parsed.phase === "fast") {
            return { ok: true, preview: "fast ok", content: "fast round output" }
          }
          resolveSlowStarted()
          await new Promise<void>((resolve) => {
            if (ctx.signal?.aborted) {
              resolve()
              return
            }
            ctx.signal?.addEventListener("abort", () => resolve(), { once: true })
          })
          return { ok: false, preview: "aborted", content: "aborted" }
        })
    }

    const session = new ChatSession(
      localInklingEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [probeTool],
      tmpDir,
      undefined,
      { permissionMode: "bypassPermissions", decisionSettings: { enabled: false } }
    )

    let req = 0
    const mockFetch: typeof fetch = (async (_url, init) => {
      req += 1
      if (init?.signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError")
      }
      if (req === 1) {
        return makeSseResponse({
          choices: [
            {
              delta: {
                content: "Checking fast probe first.",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_fast_1",
                    type: "function",
                    function: { name: "fast_or_slow", arguments: JSON.stringify({ phase: "fast" }) }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ],
          usage: { prompt_tokens: 340, completion_tokens: 85 }
        })
      }
      if (req === 2) {
        return makeSseResponse({
          choices: [
            {
              delta: {
                content: "Starting slow probe now.",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_slow_2",
                    type: "function",
                    function: { name: "fast_or_slow", arguments: JSON.stringify({ phase: "slow" }) }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ],
          usage: { prompt_tokens: 410, completion_tokens: 60 }
        })
      }
      // Round 3 after abort shouldn't complete; reject on abort signal
      if (init?.signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError")
      }
      return makeSseResponse({
        choices: [{ delta: { content: "Follow-up reply completed cleanly." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 120, completion_tokens: 25 }
      })
    }) as typeof fetch

    const ac = new AbortController()
    try {
      const turnPromise = Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("diagnose git stash conflict", {
            fetchImpl: mockFetch,
            signal: ac.signal
          })
        )
      )

      await slowStarted
      ac.abort()

      await expect(turnPromise).rejects.toThrow()

      // Turn is no longer active
      expect(session.hasActiveTurn()).toBe(false)
      // Default `commitAbortedTurns: true` commits completed rounds + synthetic interrupted tool_result directly
      expect(session.getHistory().length).toBeGreaterThanOrEqual(3)

      // Post-abort `/export` MUST capture all completed rounds + token totals without duplicating committed messages!
      const exportHistory = session.getExportHistory()
      expect(exportHistory.length).toBe(session.getHistory().length)
      expect(exportHistory.filter((m) => m.role === "user" && m.content.includes("diagnose git stash conflict")).length).toBe(1)
      const exportStats = session.getExportStats()
      expect(exportHistory.length).toBeGreaterThanOrEqual(3)
      expect(exportHistory[0]?.role).toBe("user")
      expect(exportHistory[0]?.content).toContain("diagnose git stash conflict")
      expect(exportStats.totalInputTokens).toBeGreaterThanOrEqual(340)
      expect(exportStats.totalOutputTokens).toBeGreaterThanOrEqual(85)

      const exportPath = path.join(tmpDir, "post-abort.atif.json")
      const exported = exportSession({
        sessionId: session.getSessionId(),
        cwd: tmpDir,
        model: session.getEndpoint().model,
        provider: session.getEndpoint().provider,
        history: exportHistory,
        startedAt: session.getStartedAt(),
        executionMode: session.getMode(),
        reasoningEffort: session.getReasoningEffort(),
        totalInputTokens: exportStats.totalInputTokens,
        totalOutputTokens: exportStats.totalOutputTokens,
        state: session.hasActiveTurn() ? "interrupted" : "ended",
        outputPath: exportPath
      })

      const rawJson = fs.readFileSync(exported.filePath, "utf8")
      const validated = parseAndValidateAtif(rawJson)
      expect(validated.ok).toBe(true)
      const parsed = JSON.parse(rawJson) as {
        readonly state: string
        readonly created_at: string
        readonly steps: ReadonlyArray<{ readonly source: string }>
        readonly final_metrics: {
          readonly total_prompt_tokens: number
          readonly total_completion_tokens: number
        }
      }
      expect(parsed.state).toBe("ended")
      expect(parsed.created_at).toBe(session.getStartedAt())
      expect(parsed.steps.length).toBeGreaterThanOrEqual(2)
      expect(parsed.final_metrics.total_prompt_tokens).toBeGreaterThanOrEqual(340)
      expect(parsed.final_metrics.total_completion_tokens).toBeGreaterThanOrEqual(85)

      // Completing a follow-up turn clears the aborted snapshot and returns normal committed history
      req = 10
      await Effect.runPromise(
        Stream.runCollect(session.streamTurn("fresh follow-up", { fetchImpl: mockFetch }))
      )
      expect(session.getExportHistory()).toEqual(session.getHistory())
      expect(session.getExportHistory().some((m) => m.content.includes("fresh follow-up"))).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
