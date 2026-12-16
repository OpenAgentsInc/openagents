import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { isCloudFeatureEnabled } from "../src/features.ts"
import { parseCliArgs } from "../src/cli.ts"
import {
  BUILTIN_SLASH_COMMANDS,
  ChatSession,
  RsiLoopStore,
  formatRsiFooterBadge,
  formatRsiScorecard,
  formatRsiSummary,
  invokeOpenAgentsRsiAction,
  loadRsiSessionLoop,
  parseRsiCommand,
  type ChatEndpoint
} from "../src/index.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"

const FORBIDDEN_CRYPTO_RE = /\b(sats?|bitcoin|btc|lightning|wallet)\b/i

const mockEndpoint: ChatEndpoint = {
  provider: "openagents",
  protocol: "openai",
  baseUrl: "https://openagents.com/api/v1",
  model: "google/gemini-4-neon"
}

describe("Psionic Code /rsi mode — local hillclimbing & OpenAgents Cloud RSI", () => {
  it("registers /rsi in autocomplete and parses all /rsi subcommands & flags cleanly", () => {
    const def = BUILTIN_SLASH_COMMANDS.find((c) => c.name === "rsi")
    expect(def).toBeDefined()
    expect(def?.description).not.toMatch(FORBIDDEN_CRYPTO_RE)

    expect(parseRsiCommand("")).toEqual({ kind: "status-or-onboard" })
    expect(parseRsiCommand("help")).toEqual({ kind: "help" })
    expect(parseRsiCommand("status checkout-latency")).toEqual({
      kind: "status",
      loopRef: "checkout-latency"
    })
    expect(parseRsiCommand("scorecard")).toEqual({ kind: "scorecard" })
    expect(parseRsiCommand("run-shift rsi_123")).toEqual({
      kind: "run-shift",
      loopRef: "rsi_123"
    })
    expect(parseRsiCommand("shift")).toEqual({ kind: "run-shift" })
    expect(parseRsiCommand("pause")).toEqual({ kind: "pause" })
    expect(parseRsiCommand("resume rsi_123")).toEqual({ kind: "resume", loopRef: "rsi_123" })
    expect(parseRsiCommand("clear")).toEqual({ kind: "clear" })

    expect(parseRsiCommand("cap $40")).toEqual({
      kind: "cap",
      capUsdMicros: 40_000_000,
      capFormatted: "$40.00"
    })
    expect(parseRsiCommand("cap rsi_123 $50")).toEqual({
      kind: "cap",
      loopRef: "rsi_123",
      capUsdMicros: 50_000_000,
      capFormatted: "$50.00"
    })
    expect(parseRsiCommand("cap $75 checkout-latency")).toEqual({
      kind: "cap",
      loopRef: "checkout-latency",
      capUsdMicros: 75_000_000,
      capFormatted: "$75.00"
    })
    expect(parseRsiCommand("cap bogus").kind).toBe("invalid")

    expect(parseRsiCommand("mine atif --path ~/.openagents/exports --cloud")).toEqual({
      kind: "mine",
      source: "atif",
      sourcePath: "~/.openagents/exports",
      cloud: true
    })

    expect(
      parseRsiCommand('--bench "pnpm test" --cap $35 --budget 200k --lever L-B --minimize Cut p95 latency')
    ).toEqual({
      kind: "start-loop",
      objective: "Cut p95 latency",
      benchmarkCmd: "pnpm test",
      capUsdMicros: 35_000_000,
      tokenBudget: 200_000,
      lever: "L-B_skill_tool_recipe",
      direction: "minimize",
      cloud: false
    })
  })

  it("enforces exact McNemar & paired bootstrap promotion gating, rollback, plateau escalation, and persistence", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-rsi-store-"))
    try {
      const store = new RsiLoopStore({
        sessionId: "rsi-sess-1",
        homeDir: tmpHome,
        persist: true
      })
      const created = store.createLoop({
        objective: "Raise Terminal-Bench pass rate from 50% to 85%",
        benchmarkCmd: "pnpm eval:tb",
        capUsdMicros: 40_000_000,
        tokenBudget: 150_000
      })
      expect(created.status).toBe("active")
      expect(created.capUsdMicros).toBe(40_000_000)

      // 1. Baseline
      const baseRes = store.recordExperiment({
        hypothesis: "Initial unmodified champion baseline",
        candidateScoreBps: 5000,
        isBaseline: true
      })
      expect(baseRes.receipt.verdict).toBe("baseline")
      expect(baseRes.loop.baselineScoreBps).toBe(5000)
      expect(baseRes.loop.championScoreBps).toBe(5000)

      // 2. Statistically significant paired Challenger win -> promoted!
      const taskBase = [0, 0, 0, 0, 0, 0, 10000, 10000, 10000, 10000]
      const taskCand = [10000, 10000, 10000, 10000, 10000, 0, 10000, 10000, 10000, 10000]
      const winRes = store.recordExperiment({
        hypothesis: "Fix F4 tool JSON argument decoding on nested arrays",
        lever: "L-C_repo_code_harness",
        failureMode: "F4_tool_grammar_trunc",
        firstBadSeq: "case-04:step-7",
        candidateScoreBps: 9000,
        taskBaseBps: taskBase,
        taskCandBps: taskCand
      })
      expect(winRes.receipt.verdict).toBe("promoted")
      expect(winRes.receipt.rescuesN01).toBe(5)
      expect(winRes.receipt.regressionsN10).toBe(0)
      expect(winRes.receipt.pMcNemarOneSided).toBeLessThanOrEqual(0.05)
      expect(winRes.loop.championScoreBps).toBe(9000)
      expect(winRes.loop.promotionsCount).toBe(1)

      // 3. Three consecutive non-improving trials -> rolled back & plateau escalation hint!
      let lastEscalation: string | undefined
      for (let i = 1; i <= 3; i += 1) {
        const failRes = store.recordExperiment({
          hypothesis: `Ineffective trial ${i}`,
          lever: "L-C_repo_code_harness",
          failureMode: "F7_dead_end_thrash",
          candidateScoreBps: 8500,
          rescuesN01: 0,
          regressionsN10: 1
        })
        expect(failRes.receipt.verdict).toBe("rolled_back")
        lastEscalation = failRes.escalateLeverHint
      }
      expect(lastEscalation).toContain("L-D")

      // 4. Persisted to disk & formatted cleanly (USD only, zero crypto)
      const reloaded = loadRsiSessionLoop("rsi-sess-1", tmpHome)
      expect(reloaded?.promotionsCount).toBe(1)
      expect(reloaded?.rollbacksCount).toBe(3)
      const summary = formatRsiSummary(reloaded)
      const scorecard = formatRsiScorecard(reloaded)
      const badge = formatRsiFooterBadge(reloaded)
      expect(summary).toContain("$40.00")
      expect(summary).not.toMatch(FORBIDDEN_CRYPTO_RE)
      expect(scorecard).toContain("50.00%")
      expect(scorecard).toContain("90.00%")
      expect(scorecard).not.toMatch(FORBIDDEN_CRYPTO_RE)
      expect(badge).toContain("rsi:active")
      expect(badge).toContain("+40.00%")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "integrates /rsi into ChatSession tools, slash commands, and autonomous post-turn continuation",
    async () => {
    const session = new ChatSession(mockEndpoint, undefined, [], "auto", undefined, undefined, process.cwd(), undefined, {
      persistGoal: false,
      maxGoalContinuations: 3
    })

    // All 4 RSI tools are registered on depth-0 sessions.
    const toolNames = session.getTools().map((t) => t.name)
    expect(toolNames).toContain("rsi_loop_state")
    expect(toolNames).toContain("rsi_record_experiment")
    expect(toolNames).toContain("rsi_update_loop")
    expect(toolNames).toContain("rsi_cloud")

    // Start local RSI loop via `/rsi`
    const started = session.handleInput('/rsi --bench "pnpm test" --budget 1000 Optimize parser speed')
    expect(started.kind).toBe("rsi-run")
    expect(session.isPersistentMode()).toBe(true)

    // Tool call records baseline and promotes a challenger
    const recordTool = session.getTools().find((t) => t.name === "rsi_record_experiment")!
    const baseOut = await Effect.runPromise(
      recordTool.executeRaw(
        JSON.stringify({ hypothesis: "Baseline", candidate_score_bps: 6000, is_baseline: true }),
        { cwd: process.cwd(), sessionId: "test-rsi", agentId: "main" }
      )
    )
    expect(baseOut.ok).toBe(true)

    // Post-turn continuation advances automatically while active & under budget
    const step1 = session.evaluatePostTurnContinuation({
      tokensDelta: 400,
      elapsedSeconds: 5,
      emptyResponse: false,
      wasInterrupted: false
    })
    expect(step1.kind).toBe("rsi-continuation")

    // Exceeding tokenBudget transitions cleanly to rsi-budget-wrapup
    const step2 = session.evaluatePostTurnContinuation({
      tokensDelta: 800,
      elapsedSeconds: 5,
      emptyResponse: false,
      wasInterrupted: false
    })
    expect(step2.kind).toBe("rsi-budget-wrapup")
    expect(session.getRsiStore().getLoop()?.status).toBe("budget_limited")

    // Cloud slash action dispatch for explicit loop ref
    const cloudStatus = session.handleInput("/rsi status checkout-latency")
    expect(cloudStatus).toEqual({
      kind: "rsi-cloud-action",
      verb: "status",
      loopRef: "checkout-latency"
    })
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "dispatches Cloud RSI actions to /api/v1/invoke with Bearer auth and redacts secrets",
    async () => {
    const calls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const headers = new Headers(init?.headers)
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      calls.push({ url, auth: headers.get("authorization"), body })
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            loopId: "rsi_cloud_42",
            slug: "checkout-latency",
            status: "active",
            monthlyCapUsd: "$40.00",
            leaked: "oa_pat_supersecret1234567890"
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const res = await invokeOpenAgentsRsiAction({
      verb: "onboard",
      input: { goalStatement: "Cut p95 latency", monthlyCapUsdMicros: 40_000_000 },
      auth: {
        accountId: "acct-test",
        label: "default",
        origin: "https://openagents.com",
        email: "dev@openagents.com",
        accessToken: "oa_at_testtoken1234567890",
        authKind: "workos"
      },
      fetchImpl: mockFetch
    })

    expect(res.ok).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe("https://openagents.com/api/v1/invoke")
    expect(calls[0]?.auth).toBe("Bearer oa_at_testtoken1234567890")
    expect(calls[0]?.body["action"]).toBe("openagents.rsi_chat.onboard")
    if (res.ok) {
      expect(res.result["loopId"]).toBe("rsi_cloud_42")
      expect(String(res.result["leaked"])).not.toContain("oa_pat_supersecret1234567890")
    }
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "parses CLI --rsi flags and executes multi-turn headless --rsi loop to verified completion",
    async () => {
    const parsed = parseCliArgs([
      "--rsi",
      "Improve parser throughput",
      "--rsi-bench",
      "pnpm bench",
      "--rsi-cap",
      "$30",
      "--headless",
      "--json"
    ])
    expect(parsed.mode).toBe("print")
    expect(parsed.rsi).toBe("Improve parser throughput")
    expect(parsed.rsiBench).toBe("pnpm bench")
    expect(parsed.rsiCapUsdMicros).toBe(30_000_000)

    // Real multi-turn headless run with mocked OpenAI SSE stream:
    // Call 1: records baseline -> Call 2: continues Turn 1 -> Call 3 (Shift 1): records promotion & marks complete!
    let fetchCount = 0
    const mockFetch: typeof fetch = async () => {
      fetchCount += 1
      const makeSse = (chunks: ReadonlyArray<Record<string, unknown>>): Response => {
        const body = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      if (fetchCount === 1) {
        return makeSse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call-base",
                      type: "function",
                      function: {
                        name: "rsi_record_experiment",
                        arguments: JSON.stringify({
                          hypothesis: "Baseline benchmark measurement",
                          candidate_score_bps: 7000,
                          is_baseline: true
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ])
      }
      if (fetchCount === 2) {
        return makeSse([
          {
            choices: [
              {
                delta: { content: "Recorded baseline at 70.00%. Preparing Shift 1." },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20 }
          }
        ])
      }
      if (fetchCount === 3) {
        return makeSse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call-win",
                      type: "function",
                      function: {
                        name: "rsi_record_experiment",
                        arguments: JSON.stringify({
                          hypothesis: "Cache regex compilation across parse calls",
                          lever: "L-C",
                          candidate_score_bps: 8600,
                          rescues_n01: 4,
                          regressions_n10: 0
                        })
                      }
                    },
                    {
                      index: 1,
                      id: "call-done",
                      type: "function",
                      function: {
                        name: "rsi_update_loop",
                        arguments: JSON.stringify({ status: "complete" })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ])
      }
      return makeSse([
        {
          choices: [
            {
              delta: { content: "Promoted new Champion at 86.00% (+16.00%). RSI loop complete." },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 150, completion_tokens: 25 }
        }
      ])
    }

    const lines: Array<string> = []
    const exitCode = await runHeadlessPrompt({
      prompt: "Improve parser throughput",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "mock-model",
      rsi: "Improve parser throughput",
      rsiBench: "pnpm bench",
      rsiCapUsdMicros: 30_000_000,
      json: true,
      decisionSettings: { enabled: false },
      fetchImpl: mockFetch,
      writeStdout: (chunk) => lines.push(chunk),
      writeStderr: () => {}
    })

    expect(exitCode).toBe(0)
    const output = lines.join("")
    expect(output).toContain('"type":"rsi_continuation"')
    expect(output).toContain('"continuationTurn":1')
    expect(output).toContain('"type":"rsi_finished"')
    expect(output).toContain("Promoted new Champion at 86.00%")
  })
})
