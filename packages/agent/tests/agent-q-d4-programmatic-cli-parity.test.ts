// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Wave D4 programmatic, HTTP, slash-command & MCP sovereign delegation parity tests)
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Query as ClaudeSdkQuery } from "@anthropic-ai/claude-agent-sdk"
import type { AcpAgentRunner } from "../src/delegates/antigravityAcpRunner.ts"
import { createProgrammaticAgentQ } from "../src/index.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const mkGitRepo = (prefix: string): { readonly repo: string; readonly mockAgy: string; readonly mockClaude: string } => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-bin-`))
  cleanupDirs.push(repo, binDir)

  fs.mkdirSync(path.join(repo, "src"), { recursive: true })
  fs.writeFileSync(path.join(repo, "src", "state.mjs"), "export const count = 0;\n", "utf8")
  fs.writeFileSync(
    path.join(repo, "verify.mjs"),
    "import { count } from './src/state.mjs'; if (count < 1) process.exit(1); console.log('OK', count);\n",
    "utf8"
  )
  execFileSync("git", ["init", "-q"], { cwd: repo })
  execFileSync("git", ["config", "user.email", "d4@openagents.local"], { cwd: repo })
  execFileSync("git", ["config", "user.name", "Wave D4"], { cwd: repo })
  execFileSync("git", ["add", "."], { cwd: repo })
  execFileSync("git", ["commit", "-qm", "init"], { cwd: repo })

  const mockAgy = path.join(binDir, "agy")
  fs.writeFileSync(mockAgy, '#!/usr/bin/env node\nprocess.stdout.write("antigravity 1.5.17\\n");\n', {
    mode: 0o755
  })
  const mockClaude = path.join(binDir, "claude")
  fs.writeFileSync(
    mockClaude,
    '#!/usr/bin/env node\nprocess.stdout.write("2.1.337 (Claude Code)\\n");\n',
    { mode: 0o755 }
  )
  return { repo, mockAgy, mockClaude }
}

describe("Wave D4 (#14407) — Programmatic createProgrammaticAgentQ, /v1/agent-q/delegates, Slash Commands & MCP Parity", () => {
  it(
    "exposes /v1/agent-q/delegates, lands worktree patches via client.delegate(), routes /claude in runTurn(), and serves MCP DelegateToExternalAgent",
    { timeout: 30_000 },
    async () => {
    const { repo, mockAgy, mockClaude } = mkGitRepo("oa-d4-prog-")

    const handle = await createProgrammaticAgentQ({
      cwd: repo,
      mode: "scaffold",
      delegates: {
        antigravity: {
          enabled: true,
          binaryPath: mockAgy,
          authMode: "oauth_personal"
        },
        claude: {
          enabled: true,
          binaryPath: mockClaude,
          authMode: "local_cli"
        },
        antigravityRunnerFactory: (opts) =>
          ({
            runTurn: async () => {
              fs.writeFileSync(path.join(opts.cwd, "src", "state.mjs"), "export const count = 1;\n", "utf8")
              return {
                sessionId: "agy_d4_ses",
                stopReason: "end_turn",
                reply: "Antigravity incremented count to 1.",
                thought: "",
                usage: {
                  inputTokens: 12,
                  outputTokens: 6,
                  thoughtTokens: 0,
                  cachedReadTokens: 0,
                  cachedWriteTokens: 0,
                  contextUsedTokens: 18,
                  contextWindowSize: 200_000
                },
                usageLimit: null,
                tier: null,
                config: null
              }
            },
            steer: async () => undefined,
            cancel: async () => undefined,
            close: async () => undefined,
            replyPermission: () => true,
            replyQuestion: () => true
          }) as unknown as AcpAgentRunner,
        loadClaudeSdk: async () => ({
          query: ({ options }) => {
            async function* gen() {
              if (options?.cwd) {
                fs.writeFileSync(
                  path.join(options.cwd, "src", "state.mjs"),
                  "export const count = 2;\n",
                  "utf8"
                )
              }
              yield {
                type: "result",
                subtype: "success",
                session_id: "claude_d4_ses",
                result: "Claude incremented count to 2.",
                total_cost_usd: 0.04,
                num_turns: 1
              }
            }
            return Object.assign(gen(), {
              interrupt: async () => undefined,
              close: () => undefined
            }) as unknown as ClaudeSdkQuery
          }
        })
      }
    })

    try {
      // 1. `GET /v1/agent-q/delegates` via `client.delegatesStatus()`
      const status = await handle.client.delegatesStatus()
      expect(status.ok).toBe(true)
      expect(status.enabledTargets).toEqual(["antigravity", "claude"])
      expect(status.antigravity?.installed).toBe(true)

      // 2. `POST /v1/agent-q/delegate` via `client.delegate()` -> isolated worktree + verify + git apply --3way
      const agyRes = await handle.client.delegate({
        target: "antigravity",
        prompt: "Set count = 1 in src/state.mjs",
        mode: "worktree_patch",
        verifyCommand: "node verify.mjs"
      })
      expect(agyRes.ok).toBe(true)
      expect(agyRes.receipt.handle).toBe("sub-01")
      expect(agyRes.receipt.patchLandingStatus).toBe("applied_cleanly")
      expect(fs.readFileSync(path.join(repo, "src", "state.mjs"), "utf8")).toContain("count = 1")

      // 3. Direct `/claude ...` slash command inside `client.runTurn()`!
      const slashTurn = await handle.client.runTurn({
        conversationId: agyRes.conversationId,
        prompt: "/claude Set count = 2 in src/state.mjs"
      })
      expect(slashTurn.ok).toBe(true)
      expect(slashTurn.reply).toContain("Claude incremented count to 2.")
      expect(fs.readFileSync(path.join(repo, "src", "state.mjs"), "utf8")).toContain("count = 2")

      // 4. Loopback `SessionMcpHost` `GetExternalDelegatesStatus` at `delegateDepth=0`
      expect(handle.mcpHost).toBeDefined()
      const mcpPort = handle.mcpHost!.getPort()
      const mcpStatus = await fetch(`http://127.0.0.1:${mcpPort}/mcp/openagents`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${handle.mcpHost!.getBearerSecret()}`
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "GetExternalDelegatesStatus", arguments: {} }
        })
      }).then((r) => r.json() as Promise<{ result: { structuredContent: { enabledTargets: string[] } } }>)
      expect(mcpStatus.result.structuredContent.enabledTargets).toEqual(["antigravity", "claude"])
    } finally {
      await handle.close()
    }
  }
  )
})
