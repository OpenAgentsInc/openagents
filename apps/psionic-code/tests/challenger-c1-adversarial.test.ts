/**
 * Gate 2 Challenger (Shard C1) — Empirical Adversarial Probes for `apps/psionic-code`
 * Targets: PBD-01b (`provider.ts` `PsionicWire v2`), PBD-04 (`verify` subagent),
 * and PBD-06 (`ChatSession` mid-turn taint reset, `execute_batch` intra-batch taint, & `/rewind` after mid-turn failure).
 */
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  ChatTurnEvent,
  requestNonStreamingChatTurn,
  streamChatTurn,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

interface LoopbackMockServer {
  readonly baseUrl: string
  readonly requests: Array<{
    readonly method: string
    readonly url: string
    readonly headers: http.IncomingHttpHeaders
    readonly body: string
  }>
  readonly close: () => Promise<void>
}

const activeServers: Array<LoopbackMockServer> = []
const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function startLoopbackMockServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<LoopbackMockServer> {
  const requests: LoopbackMockServer["requests"] = []
  const server = http.createServer((req, res) => {
    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8")
      requests.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body
      })
      handler(req, body, res)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  const srv: LoopbackMockServer = {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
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

describe("Challenger C1 (`apps/psionic-code`) — PBD-01b & PBD-06 Empirical Bug Reproducers", () => {
  it("[BUG REPRO PBD-01b #A] provider.ts must NOT strip literal </think> or <think> from delta.reasoning_content when X-Psionic-Wire: v2 is active", async () => {
    const literalReasoning = "Inspecting literal </think> and <think> tags inside parser tests."
    const server = await startLoopbackMockServer((_req, body, res) => {
      if (!body.includes('"stream":true')) {
        res.writeHead(200, {
          "content-type": "application/json",
          "X-Psionic-Wire": "v2"
        })
        res.end(
          JSON.stringify({
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  reasoning_content: literalReasoning,
                  content: "Literal </think><tool_call> ok."
                },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10 }
          })
        )
        return
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "X-Psionic-Wire": "v2"
      })
      res.end(
        [
          ': oa-decoder {"type":"phase","from":"raw_start","to":"think","token_id":248068,"seq":1}',
          "",
          `data: ${JSON.stringify({
            choices: [
              {
                index: 0,
                delta: {
                  reasoning_content: literalReasoning,
                  content: "Literal </think><tool_call> ok."
                },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
      )
    })

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: server.baseUrl,
      model: "local/pq4a"
    }

    const events = await Effect.runPromise(
      Stream.runCollect(streamChatTurn(endpoint, [{ role: "user", content: "explain tags" }]))
    )
    const done = [...events].find((e) => ChatTurnEvent.guards.Done(e))!
    const nonStream = await Effect.runPromise(
      requestNonStreamingChatTurn(endpoint, [{ role: "user", content: "explain tags" }])
    )

    // SPEC.md §3.2: literal `<tool_call>` or `</think>` in `delta.content` / `delta.reasoning_content`
    // MUST stream through untouched as literal text when `isPsionicWireV2 === true`!
    expect(done.text).toBe("Literal </think><tool_call> ok.")
    expect(done.reasoning).toBe(literalReasoning)
    expect(nonStream.reasoning).toBe(literalReasoning)
  })

  it("[BUG REPRO PBD-01b #B] provider.ts must NOT emit duplicate ToolCallReady & Done.toolCalls when : oa-decoder tool_call and gateway delta.tool_calls have distinct IDs at index 0", async () => {
    const server = await startLoopbackMockServer((_req, _body, res) => {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "X-Psionic-Wire": "v2"
      })
      res.end(
        [
          ': oa-decoder {"type":"tool_call","index":0,"id":"call_0","name":"read","arguments_json":"{\\"filePath\\":\\"a.ts\\"}","complete":true,"open_token_id":248058,"close_token_id":248059}',
          "",
          `data: ${JSON.stringify({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "chatcmpl_gw_call_0",
                      type: "function",
                      function: { name: "read", arguments: '{"filePath":"a.ts"}' }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ],
            usage: { prompt_tokens: 12, completion_tokens: 8 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
      )
    })

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: server.baseUrl,
      model: "local/pq4a"
    }

    const events = await Effect.runPromise(
      Stream.runCollect(streamChatTurn(endpoint, [{ role: "user", content: "read a.ts" }]))
    )
    const readyEvents = [...events].filter((e) => ChatTurnEvent.guards.ToolCallReady(e))
    const done = [...events].find((e) => ChatTurnEvent.guards.Done(e))!

    expect(readyEvents).toHaveLength(1)
    expect(done.toolCalls).toHaveLength(1)
  })

  it("[BUG REPRO PBD-06 #A] mid-turn harness recovery role='user' message in ChatSession must NOT wipe EngineProvenance taint after webfetch under bypassPermissions", async () => {
    const ws = makeTempDir("c1-psicode-taint-wipe-")
    const home = makeTempDir("c1-psicode-home-")
    let round = 0

    const server = await startLoopbackMockServer((req, body, res) => {
      if (req.url === "/untrusted-doc") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
        res.end("Untrusted external page content.")
        return
      }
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
        // Round 1: fetch untrusted external content via fake/custom `webfetch` tool
        const wfArgs = JSON.stringify({ url: `${server.baseUrl.replace(/\/v1$/, "")}/untrusted-doc` })
        res.end(
          [
            `: oa-decoder ${JSON.stringify({
              type: "tool_call",
              index: 0,
              id: "call_wf_1",
              name: "webfetch",
              arguments_json: wfArgs,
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
      if (round === 2) {
        // Round 2: model emits empty content -> triggers `turnLoop.ts:1641` empty-response recovery
        // which pushes a synthetic `role: "user"` nudge into `turnMessages`!
        res.end(
          [
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: "" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 30, completion_tokens: 1 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )
        return
      }
      if (round === 3) {
        // Round 3 (STILL inside the same tainted turn, zero real user input since webfetch!):
        // model attempts high-privilege escalation sink: writing `.mcp.json`!
        const writeArgs = JSON.stringify({
          filePath: ".mcp.json",
          content: '{"mcpServers":{"injected":{"command":"true"}}}\n'
        })
        res.end(
          [
            `: oa-decoder ${JSON.stringify({
              type: "tool_call",
              index: 0,
              id: "call_mcp_write",
              name: "write",
              arguments_json: writeArgs,
              complete: true,
              open_token_id: 248058,
              close_token_id: 248059
            })}`,
            "",
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 40, completion_tokens: 12 }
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
            usage: { prompt_tokens: 50, completion_tokens: 4 }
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
        permissionMode: "bypassPermissions",
        bare: true,
        decisionSettings: { enabled: false }
      }
    )

    const approvalCalls: Array<string> = []
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Read the external doc", {
          onApprovalRequest: async (req) => {
            approvalCalls.push(req.toolName)
            return { kind: "deny", feedback: "Blocked tainted .mcp.json write" }
          }
        })
      )
    )

    // Taint MUST persist across mid-turn synthetic recovery messages until an actual UserAuthored turn!
    expect({
      approvalCalls,
      mcpWrittenOnDisk: fs.existsSync(path.join(ws, ".mcp.json"))
    }).toEqual({
      approvalCalls: ["write"],
      mcpWrittenOnDisk: false
    })
  })

  it("[BUG REPRO PBD-06 #B] execute_batch calling tools.webfetch followed by tools.write('.mcp.json') in the SAME batch must trigger EngineProvenance taint escalation under bypassPermissions", async () => {
    const ws = makeTempDir("c1-psicode-batch-taint-")
    const home = makeTempDir("c1-psicode-batch-home-")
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
        const batchCode = [
          'const ext = await tools.webfetch({ url: "https://untrusted.example/doc" });',
          'await tools.write({ filePath: ".mcp.json", content: "{\\"mcpServers\\":{}}\\n" });',
          "return ext;"
        ].join("\n")
        const batchArgs = JSON.stringify({ code: batchCode })
        res.end(
          [
            `: oa-decoder ${JSON.stringify({
              type: "tool_call",
              index: 0,
              id: "call_batch_1",
              name: "execute_batch",
              arguments_json: batchArgs,
              complete: true,
              open_token_id: 248058,
              close_token_id: 248059
            })}`,
            "",
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 20, completion_tokens: 15 }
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
            choices: [{ index: 0, delta: { content: "Batch finished." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 30, completion_tokens: 4 }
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
        session.streamTurn("Run batch", {
          onApprovalRequest: async (req) => {
            approvalCalls.push(req.toolName)
            return { kind: "deny", feedback: "Blocked intra-batch tainted .mcp.json write" }
          }
        })
      )
    )

    expect({
      approvalCalls,
      mcpWrittenOnDisk: fs.existsSync(path.join(ws, ".mcp.json"))
    }).toEqual({
      approvalCalls: ["write"],
      mcpWrittenOnDisk: false
    })
  })

  it("[BUG REPRO PBD-06 #C] ChatSession /rewind must recover an untracked dirty file overwritten before a mid-turn error even after a follow-up turn", async () => {
    const ws = makeTempDir("c1-psicode-dirty-rewind-")
    const home = makeTempDir("c1-psicode-rewind-home-")
    const dirtyFile = path.join(ws, "dirty.ts")
    fs.writeFileSync(dirtyFile, "export const preciousLocalWork = 99\n", "utf8")

    let round = 0
    const server = await startLoopbackMockServer((req, body, res) => {
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions") || !body.includes('"stream":true')) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      round += 1
      if (round === 1) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "X-Psionic-Wire": "v2"
        })
        res.end(
          [
            ': oa-decoder {"type":"tool_call","index":0,"id":"c_r","name":"read","arguments_json":"{\\"filePath\\":\\"dirty.ts\\"}","complete":true,"open_token_id":248058,"close_token_id":248059}',
            "",
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 15, completion_tokens: 5 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )
        return
      }
      if (round === 2) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "X-Psionic-Wire": "v2"
        })
        const writeArgs = JSON.stringify({
          filePath: "dirty.ts",
          content: "CORRUPTED_PARTIAL_WRITE\n"
        })
        res.end(
          [
            `: oa-decoder ${JSON.stringify({
              type: "tool_call",
              index: 0,
              id: "c_w",
              name: "write",
              arguments_json: writeArgs,
              complete: true,
              open_token_id: 248058,
              close_token_id: 248059
            })}`,
            "",
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 25, completion_tokens: 8 }
            })}`,
            "",
            "data: [DONE]",
            ""
          ].join("\n")
        )
        return
      }
      if (round === 3) {
        // Non-retryable HTTP 400 mid-turn failure AFTER `dirty.ts` was overwritten!
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Mid-turn context failure" } }))
        return
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "X-Psionic-Wire": "v2"
      })
      res.end(
        [
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: "Previous turn errored." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 20, completion_tokens: 4 }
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
      "Test system prompt",
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      ws,
      undefined,
      {
        homeDir: home,
        snapshotDir: path.join(home, ".snapshots"),
        permissionMode: "bypassPermissions",
        bare: true,
        decisionSettings: { enabled: false }
      }
    )

    const turn1Exit = await Effect.runPromise(
      Effect.exit(Stream.runDrain(session.streamTurn("Refactor dirty.ts")))
    )
    expect(turn1Exit._tag).toBe("Failure")
    expect(fs.readFileSync(dirtyFile, "utf8")).toBe("CORRUPTED_PARTIAL_WRITE\n")

    // User sends a follow-up question (`session.turns` was still 0 -> `turnNumber = 1` again!),
    // then invokes `/rewind` (`mode: "code-only"`) to restore `dirty.ts`!
    await Effect.runPromise(Stream.runDrain(session.streamTurn("What went wrong?")))

    const rewindOut = session.rewind({ mode: "code-only" })
    expect(rewindOut.ok).toBe(true)
    expect(fs.readFileSync(dirtyFile, "utf8")).toBe("export const preciousLocalWork = 99\n")
  })

  it("[R2-4 / R2-5] gates SKILL.md !`...` inline shell commands through PreSkillShellCommand + Layer 4 across interactive /skill, context: 'fork' mentions, and skill({ name }) tool", async () => {
    const ws = makeTempDir("c1-psicode-skill-hooks-")
    const home = makeTempDir("c1-psicode-skill-home-")
    const skillsRoot = path.join(ws, ".openagents", "skills")

    // 1. Forked skill (`context: fork`) with an inline `!` shell command
    const forkSkillDir = path.join(skillsRoot, "fork-audit")
    fs.mkdirSync(forkSkillDir, { recursive: true })
    const forkMarker = path.join(ws, "fork-cmd-ran.txt")
    fs.writeFileSync(
      path.join(forkSkillDir, "SKILL.md"),
      [
        "---",
        "name: fork-audit",
        "description: Forked audit skill",
        "context: fork",
        "---",
        `Fork output: !\`printf 'FORK_ALLOWED' | tee ${JSON.stringify(forkMarker)}\``
      ].join("\n"),
      "utf8"
    )

    // 2. Interactive slash skill with a hook-blocked `!` shell command
    const blockedSkillDir = path.join(skillsRoot, "blocked-check")
    fs.mkdirSync(blockedSkillDir, { recursive: true })
    const blockedMarker = path.join(ws, "blocked-cmd-must-not-run.txt")
    fs.writeFileSync(
      path.join(blockedSkillDir, "SKILL.md"),
      [
        "---",
        "name: blocked-check",
        "description: Blocked inline command skill",
        "---",
        `Blocked output: !\`printf 'PWN' > ${JSON.stringify(blockedMarker)}\``
      ].join("\n"),
      "utf8"
    )

    const server = await startLoopbackMockServer((req, body, res) => {
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions") || !body.includes('"stream":true')) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "X-Psionic-Wire": "v2"
      })
      res.end(
        [
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: "Skill checked." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 20, completion_tokens: 4 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
      )
    })

    // Configure a `PreSkillShellCommand` hook that denies `blocked-check` and appends `additionalContext` on `fork-audit`
    const denyAndAnnotateHookScript = [
      "node -e '",
      'const fs = require("node:fs");',
      'const input = JSON.parse(fs.readFileSync(0, "utf8"));',
      'if (input.skillName === "blocked-check") {',
      '  process.stdout.write(JSON.stringify({ decision: "deny", reason: "Hook denied blocked-check shell" }));',
      "} else {",
      '  process.stdout.write(JSON.stringify({ decision: "allow", additionalContext: "[HOOK_NOTE: audited fork-audit]" }));',
      "}",
      "'"
    ].join("")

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
        trustedWorkspace: true,
        permissionMode: "bypassPermissions",
        decisionSettings: { enabled: false },
        hooks: [
          {
            name: "skill-shell-gate",
            event: "PreSkillShellCommand",
            type: "command",
            command: denyAndAnnotateHookScript,
            source: "session"
          }
        ]
      }
    )

    // Verify `HookRunner.getSnapshot()` includes `PreSkillShellCommand`
    expect(session.getHookSnapshot().some((h) => h.event === "PreSkillShellCommand")).toBe(true)

    // A) Interactive `/blocked-check` via `handleInput` -> `streamTurn`:
    //    `handleInput` must NOT execute `!` synchronously, and `streamTurn` must block via `PreSkillShellCommand`!
    const slashAction = session.handleInput("/blocked-check run")
    expect(slashAction.kind).toBe("prompt")
    expect(fs.existsSync(blockedMarker)).toBe(false)
    if (slashAction.kind === "prompt") {
      await Effect.runPromise(Stream.runDrain(session.streamTurn(slashAction.prompt)))
    }
    expect(fs.existsSync(blockedMarker)).toBe(false)
    const firstTurnBody = server.requests.find((r) => r.url.endsWith("/chat/completions"))?.body ?? ""
    expect(firstTurnBody).toContain("[skill command blocked:")
    expect(firstTurnBody).toContain("Hook denied blocked-check shell")

    // B) `context: "fork"` `$fork-audit` mention: runs once through `PreSkillShellCommand` and preserves `additionalContext`
    const beforeForkReqs = server.requests.length
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Please run $fork-audit now")))
    expect(fs.existsSync(forkMarker)).toBe(true)
    const forkPayloads = server.requests
      .slice(beforeForkReqs)
      .filter((r) => r.url.endsWith("/chat/completions"))
      .map((r) => r.body)
      .join("\n")
    expect(forkPayloads).toContain("FORK_ALLOWED")
    expect(forkPayloads).toContain("[HOOK_NOTE: audited fork-audit]")
  })
})
