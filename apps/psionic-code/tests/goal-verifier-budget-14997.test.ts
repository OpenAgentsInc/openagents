import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  isAuthoritativeVerificationCheckCommand,
  isVerifyReadOnlyBashCheckCommand,
  parseVerifySubagentVerdict
} from "@openagentsinc/agent/psionic-engine/index.ts"
import { afterEach, describe, expect, it } from "vitest"
import {
  runHeadlessPrompt,
  type HeadlessJsonResult,
  type HeadlessNdjsonEvent
} from "../src/modes/headless.ts"
import { extractRequirements } from "../src/systemone/verification.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Issue 14997 Test"], { cwd: dir })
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

function makeToolCallSse(
  id: string,
  name: string,
  args: Record<string, unknown>,
  usage: { readonly prompt_tokens: number; readonly completion_tokens: number }
): Response {
  return makeSseResponse([
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id,
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          },
          finish_reason: "tool_calls"
        }
      ],
      usage
    })
  ])
}

function makeTextSse(
  content: string,
  usage: { readonly prompt_tokens: number; readonly completion_tokens: number }
): Response {
  return makeSseResponse([
    JSON.stringify({
      choices: [{ delta: { content }, finish_reason: "stop" }],
      usage
    })
  ])
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #14997 — --goal verifier specifics, node test checks, --goal-budget enforcement, turns accounting, and mid-goal abort progress", () => {
  it("recognizes safe `node <test-file>` and `cd <dir> && node <test-file>` as read-only authoritative verification checks while keeping unsafe node invocations blocked", () => {
    expect(isVerifyReadOnlyBashCheckCommand("node fizzbuzz.test.js").allowed).toBe(true)
    expect(isAuthoritativeVerificationCheckCommand("node fizzbuzz.test.js")).toBe(true)
    expect(isAuthoritativeVerificationCheckCommand("node ./tests/fizzbuzz.spec.mjs")).toBe(true)
    expect(
      isAuthoritativeVerificationCheckCommand("cd /tmp/oa-repo && node fizzbuzz.test.js")
    ).toBe(true)
    expect(isAuthoritativeVerificationCheckCommand("node --test fizzbuzz.test.js")).toBe(true)

    // Non-test scripts, eval/import flags, traversal, bare cd, and exit-masking stay rejected
    expect(isVerifyReadOnlyBashCheckCommand("node index.js").allowed).toBe(false)
    expect(isVerifyReadOnlyBashCheckCommand("node ../outside.test.js").allowed).toBe(false)
    expect(
      isVerifyReadOnlyBashCheckCommand("node -e 'process.exit(0)' fizzbuzz.test.js").allowed
    ).toBe(false)
    expect(
      isVerifyReadOnlyBashCheckCommand("node --import=./evil.mjs fizzbuzz.test.js").allowed
    ).toBe(false)
    expect(isAuthoritativeVerificationCheckCommand("cd /tmp/oa-repo")).toBe(false)
    expect(isAuthoritativeVerificationCheckCommand("node fizzbuzz.test.js; echo $?")).toBe(false)
    expect(isAuthoritativeVerificationCheckCommand("node fizzbuzz.test.js || true")).toBe(false)

    // Verdict parser extracts non-bulleted concrete lines when verifier omits bullets
    const nonBulleted = parseVerifySubagentVerdict(
      "[VERIFY_FAILED]\nfizzbuzz(15)[14] returned 15 instead of FizzBuzz"
    )
    expect(nonBulleted.passed).toBe(false)
    expect(nonBulleted.gaps).toEqual(["fizzbuzz(15)[14] returned 15 instead of FizzBuzz"])

    // Requirement extractor must not misparse range notation like `1..n` or version `v1.0` as filenames
    const reqs = extractRequirements(
      "Create fizzbuzz.js exporting fizzbuzz(n) returning array 1..n (v1.0), plus fizzbuzz.test.js"
    )
    const fileArtifacts = reqs.filter((r) => r.kind === "file_artifact").map((r) => r.targetPath)
    expect(fileArtifacts).toEqual(["fizzbuzz.js", "fizzbuzz.test.js"])
  })

  it("completes ok:true exitCode:0 shortly after `node fizzbuzz.test.js` passes and reports accurate multi-round turns & usage in JSON", async () => {
    const repoDir = makeTempDir("oa-14997-fizzbuzz-ok-")
    const homeDir = makeTempDir("oa-14997-home-ok-")
    initGitRepo(repoDir)

    let mainRound = 0
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith("/models") || url.endsWith("/server_info") || url.endsWith("/props")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      mainRound += 1
      if (mainRound === 1) {
        return makeToolCallSse(
          "c_write_fb",
          "write",
          {
            filePath: "fizzbuzz.js",
            content:
              "function fizzbuzz(n) {\n" +
              "  const out = [];\n" +
              "  for (let i = 1; i <= n; i++) {\n" +
              "    if (i % 15 === 0) out.push('FizzBuzz');\n" +
              "    else if (i % 3 === 0) out.push('Fizz');\n" +
              "    else if (i % 5 === 0) out.push('Buzz');\n" +
              "    else out.push(i);\n" +
              "  }\n" +
              "  return out;\n" +
              "}\n" +
              "module.exports = { fizzbuzz };\n"
          },
          { prompt_tokens: 400, completion_tokens: 60 }
        )
      }
      if (mainRound === 2) {
        return makeToolCallSse(
          "c_write_test",
          "write",
          {
            filePath: "fizzbuzz.test.js",
            content:
              "const assert = require('node:assert');\n" +
              "const { fizzbuzz } = require('./fizzbuzz.js');\n" +
              "assert.deepStrictEqual(fizzbuzz(15), [\n" +
              "  1, 2, 'Fizz', 4, 'Buzz', 'Fizz', 7, 8, 'Fizz', 'Buzz',\n" +
              "  11, 'Fizz', 13, 14, 'FizzBuzz'\n" +
              "]);\n" +
              "console.log('All fizzbuzz tests passed.');\n"
          },
          { prompt_tokens: 500, completion_tokens: 70 }
        )
      }
      if (mainRound === 3) {
        return makeToolCallSse(
          "c_run_test",
          "bash",
          { command: "node fizzbuzz.test.js" },
          { prompt_tokens: 600, completion_tokens: 25 }
        )
      }
      if (mainRound === 4) {
        return makeToolCallSse(
          "c_complete",
          "update_goal",
          { status: "complete" },
          { prompt_tokens: 700, completion_tokens: 20 }
        )
      }
      return makeTextSse("Created fizzbuzz.js and fizzbuzz.test.js; `node fizzbuzz.test.js` passed.", {
        prompt_tokens: 800,
        completion_tokens: 30
      })
    }

    const stdoutChunks: Array<string> = []
    const exitCode = await runHeadlessPrompt({
      prompt: "",
      goal: "Create fizzbuzz.js exporting fizzbuzz(n) and fizzbuzz.test.js using node assert covering n=15, and make node fizzbuzz.test.js pass.",
      goalBudget: 200_000,
      cwd: repoDir,
      homeDir,
      outputFormat: "json",
      permissionMode: "bypassPermissions",
      bare: true,
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      noSessionPersistence: true,
      installSignalHandlers: false,
      fetchImpl: mockFetch,
      writeStdout: (c) => stdoutChunks.push(c),
      writeStderr: () => {}
    })

    expect(exitCode).toBe(0)
    const parsed = JSON.parse(stdoutChunks.join("")) as HeadlessJsonResult
    expect(parsed.ok).toBe(true)
    expect(parsed.exitCode).toBe(0)
    expect(parsed.stopReason).toBe("end_turn")
    expect(parsed.turns).toBe(5)
    expect(parsed.usage.inputTokens).toBe(400 + 500 + 600 + 700 + 800)
    expect(parsed.usage.outputTokens).toBe(60 + 70 + 25 + 20 + 30)
    expect(parsed.usage.totalTokens).toBe(3205)
    expect(parsed.goalBudget).toEqual({
      maxTokens: 200_000,
      usedTokens: 3205,
      exceeded: false
    })

    const testOut = execFileSync("node", ["fizzbuzz.test.js"], { cwd: repoDir, encoding: "utf8" })
    expect(testOut).toContain("All fizzbuzz tests passed.")
  }, 15_000)

  it("surfaces concrete verifier rejection reasons to the agent AND in stream-json and text output, and synthesizes final verdict after verifier round limit", async () => {
    const repoDir = makeTempDir("oa-14997-reject-")
    const homeDir = makeTempDir("oa-14997-home-reject-")
    initGitRepo(repoDir)

    let mainRound = 0
    let verifyRound = 0
    const seenToolMessagesToAgent: Array<string> = []

    const makeMockFetch = (): typeof fetch => {
      mainRound = 0
      verifyRound = 0
      seenToolMessagesToAgent.length = 0
      return async (input, init) => {
        const url = String(input)
        if (url.endsWith("/models") || url.endsWith("/server_info") || url.endsWith("/props")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content: string; tool_call_id?: string }>
          tools?: ReadonlyArray<unknown>
        }
        const msgs = body.messages ?? []
        const sys = msgs[0]?.content ?? ""
        const last = msgs[msgs.length - 1]

        // Read-only verify subagent branch
        if (sys.includes("clean-room verification subagent")) {
          verifyRound += 1
          // First verification attempt: simulate verifier exhausting all 8 tool rounds
          // and then receiving the mandatory tool-less synthesis round!
          if (verifyRound <= 8) {
            return makeToolCallSse(
              `v_read_${verifyRound}`,
              "read",
              { filePath: "fizzbuzz.js" },
              { prompt_tokens: 50, completion_tokens: 10 }
            )
          }
          if (verifyRound === 9) {
            // Mandatory final synthesis call must have 0 tools and ask for explicit verdict!
            expect(body.tools === undefined || body.tools.length === 0).toBe(true)
            expect(last?.content).toContain("Verification tool round limit reached")
            return makeTextSse(
              "[VERIFY_FAILED]\n- fizzbuzz(15)[14] returned 15 instead of 'FizzBuzz' in fizzbuzz.js",
              { prompt_tokens: 80, completion_tokens: 25 }
            )
          }
          // Second verification attempt after agent fixes the bug:
          if (verifyRound === 10) {
            return makeToolCallSse(
              "v_read_fix",
              "read",
              { filePath: "fizzbuzz.js" },
              { prompt_tokens: 60, completion_tokens: 10 }
            )
          }
          return makeTextSse("[VERIFY_PASSED]\nVerified fizzbuzz.js returns FizzBuzz at 15.", {
            prompt_tokens: 70,
            completion_tokens: 15
          })
        }

        // Main agent branch
        for (const m of msgs) {
          if (m.role === "tool" && typeof m.content === "string") {
            seenToolMessagesToAgent.push(m.content)
          }
        }
        mainRound += 1
        if (mainRound === 1) {
          return makeToolCallSse(
            "m_write_buggy",
            "write",
            { filePath: "fizzbuzz.js", content: "module.exports = () => [15];\n" },
            { prompt_tokens: 200, completion_tokens: 30 }
          )
        }
        if (mainRound === 2) {
          // Call update_goal without passing check receipt -> invokes verify subagent -> rejects with specifics!
          return makeToolCallSse(
            "m_complete_1",
            "update_goal",
            { status: "complete" },
            { prompt_tokens: 220, completion_tokens: 15 }
          )
        }
        if (mainRound === 3) {
          // Fix file after receiving concrete rejection reason
          return makeToolCallSse(
            "m_write_fixed",
            "write",
            { filePath: "fizzbuzz.js", content: "module.exports = () => ['FizzBuzz'];\n" },
            { prompt_tokens: 260, completion_tokens: 30 }
          )
        }
        if (mainRound === 4) {
          return makeToolCallSse(
            "m_complete_2",
            "update_goal",
            { status: "complete" },
            { prompt_tokens: 280, completion_tokens: 15 }
          )
        }
        return makeTextSse("Fixed fizzbuzz.js and passed verification.", {
          prompt_tokens: 300,
          completion_tokens: 20
        })
      }
    }

    // 1. stream-json output mode
    const streamOut: Array<string> = []
    const streamCode = await runHeadlessPrompt({
      prompt: "",
      goal: "Create fizzbuzz.js returning FizzBuzz at 15",
      goalBudget: 100_000,
      cwd: repoDir,
      homeDir,
      outputFormat: "stream-json",
      permissionMode: "bypassPermissions",
      bare: true,
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      noSessionPersistence: true,
      installSignalHandlers: false,
      fetchImpl: makeMockFetch(),
      writeStdout: (c) => streamOut.push(c),
      writeStderr: () => {}
    })

    expect(streamCode).toBe(0)
    // Concrete rejection reason fed back to the agent inside update_goal tool result
    expect(
      seenToolMessagesToAgent.some((m) =>
        m.includes("fizzbuzz(15)[14] returned 15 instead of 'FizzBuzz' in fizzbuzz.js")
      )
    ).toBe(true)

    const events = streamOut
      .join("")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as HeadlessNdjsonEvent)

    const rejectionEv = events.find((e) => e.type === "goal_verification_rejected")
    expect(rejectionEv).toBeDefined()
    if (rejectionEv && rejectionEv.type === "goal_verification_rejected") {
      expect(rejectionEv.reason).toContain(
        "fizzbuzz(15)[14] returned 15 instead of 'FizzBuzz' in fizzbuzz.js"
      )
    }

    const resultEv = events.find((e) => e.type === "result")
    expect(resultEv).toBeDefined()
    if (resultEv && resultEv.type === "result") {
      expect(resultEv.ok).toBe(true)
      // 5 main rounds + 9 first-verifier rounds + 2 second-verifier rounds = 16 rounds!
      expect(resultEv.turns).toBe(16)
      // Includes verifier subagent tokens (8*60 + 105 + 70 + 85 = 740) + main tokens (1370) = 2110
      expect(resultEv.usage.totalTokens).toBe(2110)
    }

    // 2. text output mode surfaces verifier rejection reason on stderr
    const repoDir2 = makeTempDir("oa-14997-reject-text-")
    initGitRepo(repoDir2)
    const textStderr: Array<string> = []
    const textCode = await runHeadlessPrompt({
      prompt: "",
      goal: "Create fizzbuzz.js returning FizzBuzz at 15",
      goalBudget: 100_000,
      cwd: repoDir2,
      homeDir,
      outputFormat: "text",
      permissionMode: "bypassPermissions",
      bare: true,
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      noSessionPersistence: true,
      installSignalHandlers: false,
      fetchImpl: makeMockFetch(),
      writeStdout: () => {},
      writeStderr: (c) => textStderr.push(c)
    })

    expect(textCode).toBe(0)
    expect(textStderr.join("")).toContain("[goal verification rejected:")
    expect(textStderr.join("")).toContain(
      "fizzbuzz(15)[14] returned 15 instead of 'FizzBuzz' in fizzbuzz.js"
    )
  }, 15_000)

  it("stops a multi-round --goal loop cleanly with stopReason: 'goal_budget' as soon as --goal-budget is reached instead of looping past budget", async () => {
    const repoDir = makeTempDir("oa-14997-budget-")
    const homeDir = makeTempDir("oa-14997-home-budget-")
    initGitRepo(repoDir)

    let modelCalls = 0
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith("/models") || url.endsWith("/server_info") || url.endsWith("/props")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      modelCalls += 1
      // Each round emits a tool call and uses 300 tokens (250 in + 50 out).
      // With --goal-budget 500, Round 1 = 300 (<500), Round 2 = 600 (>=500) -> MUST STOP after Round 2!
      return makeToolCallSse(
        `c_step_${modelCalls}`,
        "write",
        { filePath: `step-${modelCalls}.txt`, content: `step ${modelCalls}\n` },
        { prompt_tokens: 250, completion_tokens: 50 }
      )
    }

    const jsonOut: Array<string> = []
    await runHeadlessPrompt({
      prompt: "",
      goal: "Run many steps",
      goalBudget: 500,
      cwd: repoDir,
      homeDir,
      outputFormat: "json",
      permissionMode: "bypassPermissions",
      bare: true,
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      noSessionPersistence: true,
      installSignalHandlers: false,
      fetchImpl: mockFetch,
      writeStdout: (c) => jsonOut.push(c),
      writeStderr: () => {}
    })

    // Must stop right at Round 2 (600 >= 500), NEVER spinning 10+ rounds!
    expect(modelCalls).toBe(2)
    const parsed = JSON.parse(jsonOut.join("")) as HeadlessJsonResult
    expect(parsed.stopReason).toBe("goal_budget")
    expect(parsed.turns).toBe(2)
    expect(parsed.usage.totalTokens).toBe(600)
    expect(parsed.goalBudget).toEqual({
      maxTokens: 500,
      usedTokens: 600,
      exceeded: true
    })
    expect(parsed.partialProgress?.goalStatus).toBe("budget_limited")
    expect(parsed.partialProgress?.modifiedFiles).toContain("step-1.txt")
  }, 15_000)

  it("reports mid-goal abort distinctly from goal failure with preserved partialProgress", async () => {
    const repoDir = makeTempDir("oa-14997-abort-")
    const homeDir = makeTempDir("oa-14997-home-abort-")
    initGitRepo(repoDir)

    let modelCalls = 0
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith("/models") || url.endsWith("/server_info") || url.endsWith("/props")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      modelCalls += 1
      if (modelCalls === 1) {
        return makeToolCallSse(
          "c_write_partial",
          "write",
          { filePath: "fizzbuzz.js", content: "module.exports = () => [];\n" },
          { prompt_tokens: 300, completion_tokens: 40 }
        )
      }
      // Simulate upstream abort mid-goal on round 2
      const err = new Error("The operation was aborted.")
      err.name = "AbortError"
      throw err
    }

    const jsonOut: Array<string> = []
    const exitCode = await runHeadlessPrompt({
      prompt: "",
      goal: "Create fizzbuzz.js and tests",
      goalBudget: 200_000,
      cwd: repoDir,
      homeDir,
      outputFormat: "json",
      permissionMode: "bypassPermissions",
      bare: true,
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      noSessionPersistence: true,
      installSignalHandlers: false,
      fetchImpl: mockFetch,
      writeStdout: (c) => jsonOut.push(c),
      writeStderr: () => {}
    })

    expect(exitCode).toBe(130)
    const parsed = JSON.parse(jsonOut.join("")) as HeadlessJsonResult
    expect(parsed.ok).toBe(false)
    expect(parsed.stopReason).toBe("aborted")
    expect(parsed.partialProgress).toBeDefined()
    expect(parsed.partialProgress?.goalStatus).toBe("paused")
    expect(parsed.partialProgress?.roundsCompleted).toBeGreaterThanOrEqual(1)
    expect(parsed.partialProgress?.modifiedFiles).toContain("fizzbuzz.js")
    expect(parsed.usage.totalTokens).toBe(340)
    expect(fs.existsSync(path.join(repoDir, "fizzbuzz.js"))).toBe(true)
  }, 15_000)
})
