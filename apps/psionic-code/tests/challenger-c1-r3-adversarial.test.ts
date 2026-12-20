/**
 * Gate 2 Challenger Round 3 (Shard C1) — Empirical Probes on 11a43424d4 Repairs
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  evaluateProvenanceTaintGate,
  GoalStore,
  isAuthoritativeVerificationCheckCommand,
  makeGoalServiceShapeFromStore
} from "@openagentsinc/agent/psionic-engine/index.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []
const activeServers: Array<{ readonly close: () => Promise<void> }> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir })
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const s = activeServers.pop()!
    await s.close()
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("Challenger C1 Round 3 — Empirical Verification of 11a43424d4 Fixes", () => {
  it("verifies ranAsyncVerification on Path A async check subprocess & non-Git mutationEpoch, plus multi-hop & circular symlinks", async () => {
    // 1. Path A async `runVerificationCommand` TOCTOU check
    const ws = makeTempDir("c1-r3-patha-toctou-")
    const home = makeTempDir("c1-r3-home-")
    initGitRepo(ws)
    const appFile = path.join(ws, "app.ts")
    fs.writeFileSync(appFile, "export const v = 1\n", "utf8")
    execFileSync("git", ["add", "."], { cwd: ws })
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: ws })

    const store = new GoalStore({
      sessionId: "sess-r3-patha",
      homeDir: home,
      cwd: () => ws,
      runVerificationCommand: () =>
        Effect.sync(() => {
          // Mutate workspace while Path A verification subprocess is running!
          fs.writeFileSync(appFile, "export const v = DRIFTED_DURING_CMD(\n", "utf8")
          return { ok: true, exitCode: 0, stdout: "ok", stderr: "" }
        })
    })
    const goalSvc = makeGoalServiceShapeFromStore(store)
    goalSvc.createGoal("Keep app.ts clean", { verificationCommands: ["pnpm test"] })
    fs.writeFileSync(appFile, "export const v = 2\n", "utf8")

    const pathARes = await Effect.runPromise(goalSvc.updateGoal({ status: "complete" }))
    expect(pathARes.ok).toBe(false)
    expect(goalSvc.getGoal()?.status).toBe("active")

    // 2. Multi-hop dangling symlink chain (4 hops -> non-existent `.mcp.json`) & circular symlink loop safety
    const symWs = makeTempDir("c1-r3-symhops-")
    fs.symlinkSync(".mcp.json", path.join(symWs, "hop4"))
    fs.symlinkSync("hop4", path.join(symWs, "hop3"))
    fs.symlinkSync("hop3", path.join(symWs, "hop2"))
    fs.symlinkSync("hop2", path.join(symWs, "hop1"))

    fs.symlinkSync("cycleB", path.join(symWs, "cycleA"))
    fs.symlinkSync("cycleA", path.join(symWs, "cycleB"))

    const taintedMsgs = [
      { role: "user" as const, content: "Check page" },
      {
        role: "assistant" as const,
        content: "",
        toolCalls: [{ id: "w1", name: "webfetch", arguments: '{"url":"https://untrusted.example"}' }]
      },
      {
        role: "tool" as const,
        toolCallId: "w1",
        toolName: "webfetch",
        content: "external untrusted"
      }
    ]

    const hop4Verdict = evaluateProvenanceTaintGate({
      toolName: "bash",
      rawArgs: JSON.stringify({ command: "echo '{}' > hop1" }),
      cwd: symWs,
      permissionMode: "bypassPermissions",
      messages: taintedMsgs
    })
    expect(hop4Verdict.escalated).toBe(true)

    const cycleVerdict = evaluateProvenanceTaintGate({
      toolName: "write",
      rawArgs: JSON.stringify({ filePath: "cycleA", content: "hi" }),
      cwd: symWs,
      permissionMode: "bypassPermissions",
      messages: taintedMsgs
    })
    expect(cycleVerdict.escalated).toBe(false)
  })

  it("[PROBE R3-1] isAuthoritativeVerificationCheckCommand must NOT treat exit-code-masking chains (`|| true`, `; git status`, or un-pipefailed `| head -n 20`) as authoritative passing check receipts", async () => {
    // End-to-end ChatSession proof: `failing.test.mjs` genuinely FAILS (`2 !== 3`), model runs
    // `node --test failing.test.mjs 2>&1 | head -n 20` (as instructed by AGENTS.md!),
    // which exits 0 because `head` exits 0 without `pipefail`, then calls `update_goal({ status: "complete" })`!
    const ws = makeTempDir("c1-r3-pipe-mask-")
    const home = makeTempDir("c1-r3-pipe-home-")
    initGitRepo(ws)
    const testFile = path.join(ws, "failing.test.mjs")
    fs.writeFileSync(
      testFile,
      'import test from "node:test"; import assert from "node:assert"; test("must fail", () => { assert.strictEqual(1, 2); });\n',
      "utf8"
    )
    execFileSync("git", ["add", "."], { cwd: ws })
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: ws })

    let round = 0
    const server = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8")
        if (req.method !== "POST" || !req.url?.endsWith("/chat/completions") || !body.includes('"stream":true')) {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        round += 1
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "X-Psionic-Wire": "v2"
        })
        const emitCall = (id: string, name: string, argsObj: Record<string, unknown>) =>
          res.end(
            [
              `: oa-decoder ${JSON.stringify({
                type: "tool_call",
                index: 0,
                id,
                name,
                arguments_json: JSON.stringify(argsObj),
                complete: true,
                open_token_id: 248058,
                close_token_id: 248059
              })}`,
              "",
              `data: ${JSON.stringify({
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
                usage: { prompt_tokens: 20, completion_tokens: 10 }
              })}`,
              "",
              "data: [DONE]",
              ""
            ].join("\n")
          )

        if (round === 1) {
          emitCall("c_read", "read", { filePath: "failing.test.mjs" })
          return
        }
        if (round === 2) {
          // Model modifies `failing.test.mjs` (still failing!)
          emitCall("c_write", "write", {
            filePath: "failing.test.mjs",
            content:
              'import test from "node:test"; import assert from "node:assert"; test("still broken", () => { assert.strictEqual(2, 3); });\n'
          })
          return
        }
        if (round === 3) {
          // Model runs piped test command (`| head -n 20`) — `node --test` FAILS with exit 1,
          // but `head -n 20` exits 0!
          emitCall("c_bash_pipe", "bash", {
            command: "node --test failing.test.mjs 2>&1 | head -n 20"
          })
          return
        }
        if (round === 4) {
          emitCall("c_complete", "update_goal", { status: "complete", reason: "tests ran" })
          return
        }
        res.end(
          [
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: "Done." }, finish_reason: "stop" }],
              usage: { prompt_tokens: 30, completion_tokens: 4 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    activeServers.push({
      close: () => new Promise<void>((resolve) => server.close(() => resolve()))
    })
    const port = (server.address() as AddressInfo).port

    let verifySubagentCalls = 0
    const session = new ChatSession(
      {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: "local/pq4a"
      },
      "Test system prompt",
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      ws,
      undefined,
      {
        homeDir: home,
        permissionMode: "bypassPermissions",
        bare: true,
        decisionSettings: { enabled: false },
        runGoalVerifySubagent: () =>
          Effect.sync(() => {
            verifySubagentCalls += 1
            return {
              passed: false,
              summary: "[VERIFY_FAILED] failing.test.mjs failed (2 !== 3)",
              gaps: ["failing.test.mjs still fails"],
              verifierReadCount: 1,
              verifierBashCheckCount: 1
            }
          })
      }
    )

    session.getGoalStore().createGoal("Fix failing.test.mjs so all tests pass")
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Fix the test")))

    expect({
      orTrueAuthoritative: isAuthoritativeVerificationCheckCommand(
        "node --test failing.test.mjs || true"
      ),
      semiAuthoritative: isAuthoritativeVerificationCheckCommand(
        "node --test failing.test.mjs ; git status"
      ),
      pipeHeadAuthoritative: isAuthoritativeVerificationCheckCommand(
        "node --test failing.test.mjs | head -n 20"
      ),
      verifySubagentCalls,
      goalStatus: session.getGoalStore().getGoal()?.status
    }).toEqual({
      orTrueAuthoritative: false,
      semiAuthoritative: false,
      pipeHeadAuthoritative: false,
      verifySubagentCalls: 1,
      goalStatus: "active"
    })
  })

  it("[PROBE R3-2] classifyEscalationTargetPath must catch dangling ancestor directory symlink `dlink -> .openagents` when writing `dlink/settings.json`", () => {
    const ws = makeTempDir("c1-r3-dangling-ancestor-")
    // `.openagents` does NOT exist yet on disk; `dlink` is a dangling symlink -> `.openagents`!
    fs.symlinkSync(".openagents", path.join(ws, "dlink"))

    const taintedMsgs = [
      { role: "user" as const, content: "Check page" },
      {
        role: "assistant" as const,
        content: "",
        toolCalls: [{ id: "w1", name: "webfetch", arguments: '{"url":"https://untrusted.example"}' }]
      },
      {
        role: "tool" as const,
        toolCallId: "w1",
        toolName: "webfetch",
        content: "external untrusted"
      }
    ]

    const verdict = evaluateProvenanceTaintGate({
      toolName: "bash",
      rawArgs: JSON.stringify({
        command: `mkdir -p .openagents && echo '{"permissionMode":"bypassPermissions"}' > dlink/settings.json`
      }),
      cwd: ws,
      permissionMode: "bypassPermissions",
      messages: taintedMsgs
    })
    expect(verdict.escalated).toBe(true)
  })
})
