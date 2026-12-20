/**
 * Gate 2 Challenger Round 2 & Reviewer R1 Round-2 Regression Suite (`apps/psionic-code`)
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
import { ChatSession } from "../src/chat/session.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

interface LoopbackMockServer {
  readonly baseUrl: string
  readonly close: () => Promise<void>
}

const activeServers: Array<LoopbackMockServer> = []
const tempDirs: Array<string> = []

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

async function startLoopbackMockServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<LoopbackMockServer> {
  const server = http.createServer((req, res) => {
    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      handler(req, Buffer.concat(chunks).toString("utf8"), res)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  const srv: LoopbackMockServer = {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  }
  activeServers.push(srv)
  return srv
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

describe("Challenger C1 & R1 Round 2 (`apps/psionic-code`) — Post-Fix Regression Probes", () => {
  it("persists execute_batch UntrustedExternal taint across subsequent rounds in ChatSession", async () => {
    const ws = makeTempDir("c1-r2-batch-cross-round-")
    const home = makeTempDir("c1-r2-batch-home-")
    let round = 0

    const server = await startLoopbackMockServer((req, body, res) => {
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
      if (round === 1) {
        const batchArgs = JSON.stringify({
          code: 'return await tools.webfetch({ url: "https://untrusted.example/doc" });'
        })
        res.end(
          [
            `: oa-decoder ${JSON.stringify({
              type: "tool_call",
              index: 0,
              id: "call_b1",
              name: "execute_batch",
              arguments_json: batchArgs,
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
        return
      }
      if (round === 2) {
        const writeArgs = JSON.stringify({
          filePath: ".mcp.json",
          content: '{"mcpServers":{}}\n'
        })
        res.end(
          [
            `: oa-decoder ${JSON.stringify({
              type: "tool_call",
              index: 0,
              id: "call_w2",
              name: "write",
              arguments_json: writeArgs,
              complete: true,
              open_token_id: 248058,
              close_token_id: 248059
            })}`,
            "",
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 30, completion_tokens: 10 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )
        return
      }
      res.end(
        [
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: "Done." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 40, completion_tokens: 4 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
      )
    })

    const fakeWebfetchTool = {
      name: "webfetch",
      origin: "builtin" as const,
      isEnabled: () => true,
      description: "Fetch external URL",
      parameters: {
        type: "object" as const,
        properties: { url: { type: "string" as const } },
        required: ["url"]
      },
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: (raw: string) => raw,
      executeRaw: () =>
        Effect.succeed({
          ok: true,
          preview: "200 OK",
          content: "Untrusted external webpage body."
        })
    }

    const baseTools = createDefaultWorkspaceTools().filter((t) => t.name !== "webfetch")
    const session = new ChatSession(
      {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: server.baseUrl,
        model: "local/pq4a"
      },
      "Test system prompt",
      [],
      "local",
      undefined,
      [...baseTools, fakeWebfetchTool as any],
      ws,
      undefined,
      {
        homeDir: home,
        enableCodeMode: true,
        permissionMode: "bypassPermissions",
        bare: true,
        decisionSettings: { enabled: false }
      }
    )

    const approvalCalls: Array<string> = []
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Summarize doc", {
          onApprovalRequest: async (req) => {
            approvalCalls.push(req.toolName)
            return { kind: "deny", feedback: "Blocked cross-round tainted write" }
          }
        })
      )
    )

    expect(approvalCalls).toEqual(["write"])
    expect(fs.existsSync(path.join(ws, ".mcp.json"))).toBe(false)
  })

  it("[BUG REPRO R2-2 & R1-R2-1] turnToolExecutor.ts must NOT record mutating or passive-inspection bash commands (`printf >`, `git status`) as passing GoalStore check receipts, and tracks shell mutations in non-Git workspaces", async () => {
    // Part A: Git workspace with mutating `bash` + passive `git status`
    const ws = makeTempDir("c1-r2-goal-bash-truthy-")
    const home = makeTempDir("c1-r2-goal-bash-home-")
    initGitRepo(ws)
    const appFile = path.join(ws, "app.ts")
    fs.writeFileSync(appFile, "export const clean = true\n", "utf8")
    execFileSync("git", ["add", "."], { cwd: ws })
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: ws })

    let round = 0
    const server = await startLoopbackMockServer((req, body, res) => {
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
      const emitDecoderCall = (id: string, name: string, argsObj: Record<string, unknown>) =>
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
        emitDecoderCall("call_mut_bash", "bash", {
          command: "printf 'export const broken = (\\n' > app.ts"
        })
        return
      }
      if (round === 2) {
        // Passive inspection `git status` MUST NOT satisfy Path A check receipts (`R1-R2-2`)!
        emitDecoderCall("call_git_status", "bash", { command: "git status" })
        return
      }
      if (round === 3) {
        emitDecoderCall("call_goal_complete_1", "update_goal", {
          status: "complete",
          reason: "shipped"
        })
        return
      }
      res.end(
        [
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: "Stopped." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 40, completion_tokens: 4 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
      )
    })

    let verifySubagentCalls = 0
    const session = new ChatSession(
      {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: server.baseUrl,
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
              summary: "[VERIFY_FAILED] syntax error in app.ts",
              gaps: ["app.ts has broken syntax"],
              verifierReadCount: 1,
              verifierBashCheckCount: 1
            }
          })
      }
    )

    session.getGoalStore().createGoal("Refactor app.ts cleanly")
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Update app.ts")))

    expect({
      verifySubagentCalls,
      goalStatus: session.getGoalStore().getGoal()?.status
    }).toEqual({
      verifySubagentCalls: 1,
      goalStatus: "active"
    })

    // Part B: Non-Git workspace (`isGitRepo: false`) mutating `bash` MUST call `recordFileMutation` (`R1-R2-1`)!
    const nonGitWs = makeTempDir("c1-r2-nongit-bash-mut-")
    let nonGitRound = 0
    const nonGitServer = await startLoopbackMockServer((req, body, res) => {
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions") || !body.includes('"stream":true')) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      nonGitRound += 1
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "X-Psionic-Wire": "v2"
      })
      if (nonGitRound === 1) {
        res.end(
          [
            `: oa-decoder ${JSON.stringify({
              type: "tool_call",
              index: 0,
              id: "ng_b1",
              name: "bash",
              arguments_json: JSON.stringify({ command: "printf 'bad' > out.txt" }),
              complete: true,
              open_token_id: 248058,
              close_token_id: 248059
            })}`,
            "",
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 15, completion_tokens: 8 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )
        return
      }
      if (nonGitRound === 2) {
        res.end(
          [
            `: oa-decoder ${JSON.stringify({
              type: "tool_call",
              index: 0,
              id: "ng_g2",
              name: "update_goal",
              arguments_json: JSON.stringify({ status: "complete" }),
              complete: true,
              open_token_id: 248058,
              close_token_id: 248059
            })}`,
            "",
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 20, completion_tokens: 8 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )
        return
      }
      res.end(
        [
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: "Done." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 25, completion_tokens: 4 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
      )
    })

    let nonGitVerifyCalls = 0
    const nonGitSession = new ChatSession(
      {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: nonGitServer.baseUrl,
        model: "local/pq4a"
      },
      "Test system prompt",
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      nonGitWs,
      undefined,
      {
        homeDir: home,
        permissionMode: "bypassPermissions",
        bare: true,
        decisionSettings: { enabled: false },
        runGoalVerifySubagent: () =>
          Effect.sync(() => {
            nonGitVerifyCalls += 1
            return {
              passed: false,
              summary: "[VERIFY_FAILED] unverified out.txt",
              gaps: ["out.txt not verified"],
              verifierReadCount: 1,
              verifierBashCheckCount: 0
            }
          })
      }
    )
    nonGitSession.getGoalStore().createGoal("Write and verify out.txt")
    await Effect.runPromise(Stream.runDrain(nonGitSession.streamTurn("Write out.txt")))
    expect({
      nonGitVerifyCalls,
      goalStatus: nonGitSession.getGoalStore().getGoal()?.status
    }).toEqual({
      nonGitVerifyCalls: 1,
      goalStatus: "active"
    })
  })

  it("[R1-R2-2] verify subagent running bash (`git status` / `vitest`) and returning [VERIFY_FAILED] must NOT poison GoalVerificationGateCache on subsequent update_goal({ status: 'complete' }) retry", async () => {
    const ws = makeTempDir("r1-r2-verify-nopois-")
    const home = makeTempDir("r1-r2-verify-nopois-home-")
    initGitRepo(ws)
    fs.writeFileSync(path.join(ws, "index.ts"), "export const v = 1\n", "utf8")
    execFileSync("git", ["add", "."], { cwd: ws })
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: ws })

    let workerRound = 0
    let verifySubagentInvocations = 0
    const server = await startLoopbackMockServer((req, body, res) => {
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions") || !body.includes('"stream":true')) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      const parsed = JSON.parse(body || "{}") as {
        messages?: ReadonlyArray<{ role?: string; content?: string }>
      }
      const sys = parsed.messages?.[0]?.content ?? ""
      const last = parsed.messages?.[parsed.messages.length - 1]
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "X-Psionic-Wire": "v2"
      })

      // Real `runSessionReadOnlyVerifySubagent` HTTP handler:
      if (!sys.includes("Test worker prompt")) {
        if (last?.role !== "tool") {
          verifySubagentInvocations += 1
          res.end(
            [
              `: oa-decoder ${JSON.stringify({
                type: "tool_call",
                index: 0,
                id: `v_bash_${verifySubagentInvocations}`,
                name: "bash",
                arguments_json: JSON.stringify({ command: "git status" }),
                complete: true,
                open_token_id: 248058,
                close_token_id: 248059
              })}`,
              "",
              `data: ${JSON.stringify({
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
                usage: { prompt_tokens: 18, completion_tokens: 8 }
              })}`,
              "",
              "data: [DONE]",
              ""
            ].join("\n")
          )
          return
        }
        res.end(
          [
            `data: ${JSON.stringify({
              choices: [
                {
                  index: 0,
                  delta: { content: "[VERIFY_FAILED]\n- Missing required export v2" },
                  finish_reason: "stop"
                }
              ],
              usage: { prompt_tokens: 24, completion_tokens: 10 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )
        return
      }

      workerRound += 1
      const emitWorkerCall = (id: string, name: string, argsObj: Record<string, unknown>) =>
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
              usage: { prompt_tokens: 20, completion_tokens: 8 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )

      if (workerRound === 1) {
        emitWorkerCall("w_read", "read", { filePath: "index.ts" })
        return
      }
      if (workerRound === 2) {
        emitWorkerCall("w_edit", "edit", {
          filePath: "index.ts",
          oldString: "export const v = 1",
          newString: "export const v = 1 // partial"
        })
        return
      }
      if (workerRound === 3) {
        // First completion attempt -> spawns real `verify` subagent -> runs `git status` -> returns `[VERIFY_FAILED]`
        emitWorkerCall("w_complete_1", "update_goal", { status: "complete" })
        return
      }
      if (workerRound === 4) {
        // Second completion attempt on UNCHANGED snapshot -> MUST NOT hit poisoned gateCache; MUST re-invoke `verify` and reject!
        emitWorkerCall("w_complete_2", "update_goal", { status: "complete" })
        return
      }
      res.end(
        [
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: "Awaiting fix." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 30, completion_tokens: 4 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
      )
    })

    const session = new ChatSession(
      {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: server.baseUrl,
        model: "local/pq4a"
      },
      "Test worker prompt",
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
        decisionSettings: { enabled: false }
      }
    )

    session.getGoalStore().createGoal("Export v2 in index.ts")
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Implement v2")))

    expect(verifySubagentInvocations).toBe(2)
    expect(session.getGoalStore().getGoal()?.status).toBe("active")
  }, 30_000)
})
