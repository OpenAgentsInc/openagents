// Firm reason: 6 (Approved apps/desktop unit tests for Claude Agent SDK delegate manager, plugin, and packaging hygiene, #14283).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it, vi } from "vitest"
import type { ExternalSubagentEvent } from "@openagentsinc/agent"
import { createDesktopStore } from "../storage.ts"
import {
  buildClaudeSubprocessEnv,
  ClaudeDelegateManager,
  isClaudeVersionAtLeast,
  parseSemverTriplet,
  resolveClaudeBinaryPath,
  type ClaudeSdkModuleSubset
} from "./claudeDelegateManager.ts"
import {
  buildClaudeDelegateNamespaceRegistration,
  formatClaudeDelegateHandoffNote,
  syncClaudeDelegateDynamicNamespace
} from "./claudeDelegatePlugin.ts"
import {
  CLAUDE_DELEGATE_DYNAMIC_NAMESPACE,
  CLAUDE_DELEGATE_PERMISSION_PREFIX,
  CLAUDE_DELEGATE_SUBAGENT_PREFIX,
  CLAUDE_DELEGATE_TOOL_NAME,
  DEFAULT_CLAUDE_DELEGATE_CONFIG,
  type ClaudeDelegateConfig
} from "./claudeDelegateTypes.ts"

const makeMockQuery = (
  messages: ReadonlyArray<Record<string, unknown>>,
  opts?: {
    readonly onInterrupt?: () => void
    readonly onClose?: () => void
    readonly beforeMessage?: (idx: number) => Promise<void>
  }
) => {
  let closed = false
  const gen = (async function* () {
    for (let i = 0; i < messages.length; i += 1) {
      if (closed) return
      if (opts?.beforeMessage) await opts.beforeMessage(i)
      if (closed) return
      yield messages[i] as any
    }
  })()
  return Object.assign(gen, {
    interrupt: async () => {
      opts?.onInterrupt?.()
      return undefined
    },
    close: () => {
      closed = true
      opts?.onClose?.()
    }
  }) as any
}

describe("Claude Agent SDK delegate helpers (#14283)", () => {
  it("parses semver versions and checks >= 2.1.326 for mcpServersDelivery", () => {
    expect(parseSemverTriplet("2.1.332 (Claude Code)")).toEqual([2, 1, 332])
    expect(isClaudeVersionAtLeast("2.1.332 (Claude Code)")).toBe(true)
    expect(isClaudeVersionAtLeast("2.1.326")).toBe(true)
    expect(isClaudeVersionAtLeast("2.1.325")).toBe(false)
    expect(isClaudeVersionAtLeast(null)).toBe(false)
  })

  it("resolves custom and PATH claude binaries cleanly", () => {
    const custom = resolveClaudeBinaryPath(
      "/opt/custom/claude",
      "/usr/bin",
      "/Users/test",
      (p) => p === "/opt/custom/claude"
    )
    expect(custom).toBe("/opt/custom/claude")

    const fromPath = resolveClaudeBinaryPath(
      "",
      "/custom/bin:/usr/bin",
      "/Users/test",
      (p) => p === "/Users/test/.local/bin/claude"
    )
    expect(fromPath).toBe("/Users/test/.local/bin/claude")

    const missing = resolveClaudeBinaryPath("", "/usr/bin", "/Users/test", () => false)
    expect(missing).toBeNull()
  })

  it("scrubs nested CLAUDECODE vars and applies authMode cleanly", () => {
    const localEnv = buildClaudeSubprocessEnv({
      baseEnv: {
        PATH: "/usr/bin",
        CLAUDECODE: "1",
        CLAUDE_CODE_ENTRYPOINT: "cli",
        CLAUDE_CODE_SSE_PORT: "9999",
        ANTHROPIC_API_KEY: "sk-leaked",
        ANTHROPIC_BASE_URL: "https://proxy.example"
      },
      authMode: "local_cli",
      apiKey: "sk-unused",
      appVersion: "1.2.3",
      disableNonessentialTraffic: true
    })
    expect(localEnv["CLAUDECODE"]).toBeUndefined()
    expect(localEnv["CLAUDE_CODE_ENTRYPOINT"]).toBeUndefined()
    expect(localEnv["CLAUDE_CODE_SSE_PORT"]).toBeUndefined()
    expect(localEnv["ANTHROPIC_API_KEY"]).toBeUndefined()
    expect(localEnv["ANTHROPIC_BASE_URL"]).toBeUndefined()
    expect(localEnv["CLAUDE_AGENT_SDK_CLIENT_APP"]).toBe("openagents-desktop/1.2.3")
    expect(localEnv["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"]).toBe("1")

    const apiKeyEnv = buildClaudeSubprocessEnv({
      baseEnv: { PATH: "/usr/bin", CLAUDECODE: "1" },
      authMode: "api_key",
      apiKey: "sk-ant-real-key",
      appVersion: "1.2.3",
      disableNonessentialTraffic: false
    })
    expect(apiKeyEnv["ANTHROPIC_API_KEY"]).toBe("sk-ant-real-key")
    expect(apiKeyEnv["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"]).toBeUndefined()
  })

  it("excludes ~404 MB @anthropic-ai/claude-agent-sdk-* platform binaries in electron-builder.config.ts", () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const builderCfg = fs.readFileSync(
      path.resolve(here, "../../../electron-builder.config.ts"),
      "utf8"
    )
    expect(builderCfg).toContain("!**/node_modules/@anthropic-ai/claude-agent-sdk-*{,/**/*}")
  })
})

describe("ClaudeDelegateManager lifecycle, streaming, permissions, worktrees & resume (#14283)", () => {
  const makeManager = (opts: {
    config?: Partial<ClaudeDelegateConfig>
    apiKey?: string | null
    sdk?: ClaudeSdkModuleSubset
    version?: string
    createWorktree?: any
    events?: Array<ExternalSubagentEvent>
  }) => {
    const events = opts.events ?? []
    const cfg: ClaudeDelegateConfig = {
      ...DEFAULT_CLAUDE_DELEGATE_CONFIG,
      enabled: true,
      binaryPath: process.execPath, // guaranteed executable file on every platform
      ...opts.config
    }
    let ticket = 1
    const manager = new ClaudeDelegateManager({
      appVersion: "1.0.0-test",
      getConfig: () => cfg,
      getApiKey: () => opts.apiKey ?? null,
      getDefaultCwd: () => "/tmp/repo",
      getActiveConversationId: () => "conv_main",
      getActiveSessionId: () => "ses_parent",
      nextTicket: () => ticket++,
      emitEvent: (ev) => events.push(ev),
      resolveEnv: async () => ({ PATH: "/usr/bin", HOME: "/tmp" }),
      execVersion: async () => opts.version ?? "2.1.332 (Claude Code)",
      createWorktree: opts.createWorktree,
      loadSdk: async () => opts.sdk!
    })
    return { manager, events }
  }

  it("streams SDK messages into subagent events, isolates worktree with projectConfigRoot, and resumes via sendMessage", async () => {
    const capturedOptions: Array<Record<string, unknown>> = []
    const sdk: ClaudeSdkModuleSubset = {
      query: ({ prompt, options }) => {
        capturedOptions.push((options ?? {}) as Record<string, unknown>)
        if (options?.resume) {
          return makeMockQuery([
            { type: "system", subtype: "init", session_id: options.resume },
            {
              type: "assistant",
              session_id: options.resume,
              message: { content: [{ type: "text", text: `Follow-up handled: ${prompt}` }] }
            },
            {
              type: "result",
              subtype: "success",
              is_error: false,
              session_id: options.resume,
              num_turns: 1,
              total_cost_usd: 0.02,
              result: `Follow-up handled: ${prompt}`
            }
          ])
        }
        return makeMockQuery([
          { type: "system", subtype: "init", session_id: "claude_sess_abc" },
          {
            type: "stream_event",
            session_id: "claude_sess_abc",
            event: {
              type: "content_block_delta",
              delta: { type: "thinking_delta", thinking: "Checking files…" }
            }
          },
          {
            type: "assistant",
            session_id: "claude_sess_abc",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "tu_1",
                  name: "Read",
                  input: { file_path: "src/app.ts" }
                },
                {
                  type: "tool_use",
                  id: "tu_2",
                  name: "Bash",
                  input: { command: "pnpm test" }
                }
              ]
            }
          },
          {
            type: "user",
            session_id: "claude_sess_abc",
            message: {
              content: [
                { type: "tool_result", tool_use_id: "tu_2", content: "All tests passed", is_error: false }
              ]
            }
          },
          {
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "claude_sess_abc",
            num_turns: 2,
            total_cost_usd: 0.05,
            result: "Implemented fix and verified tests."
          }
        ])
      }
    }

    const createWorktree = vi.fn(async (_cwd: string, branch: string) => ({
      ok: true,
      path: `/tmp/repo-wt-${branch}`,
      branch
    }))
    const { manager, events } = makeManager({ sdk, createWorktree })

    const outcome = await manager.runTask({
      description: "Fix parser bug",
      prompt: "Fix parser edge case and run tests",
      worktree: "fix-parser",
      maxBudgetUsd: 3
    })

    expect(outcome.ok).toBe(true)
    expect(outcome.subagentId.startsWith(CLAUDE_DELEGATE_SUBAGENT_PREFIX)).toBe(true)
    expect(outcome.claudeSessionId).toBe("claude_sess_abc")
    expect(outcome.worktreePath).toBe("/tmp/repo-wt-fix-parser")
    expect(outcome.costUsd).toBe(0.05)
    expect(outcome.turns).toBe(2)
    expect(outcome.reply).toContain("Implemented fix")

    // Verified projectConfigRoot & mcpServersDelivery
    expect(capturedOptions[0]?.["cwd"]).toBe("/tmp/repo-wt-fix-parser")
    expect(capturedOptions[0]?.["projectConfigRoot"]).toBe("/tmp/repo")
    expect(capturedOptions[0]?.["mcpServersDelivery"]).toBe("initialize")

    expect(events.some((e) => e.kind === "subagent_spawned")).toBe(true)
    expect(events.some((e) => e.kind === "subagent_activity" && e.delta.kind === "view")).toBe(true)
    expect(events.some((e) => e.kind === "subagent_activity" && e.delta.kind === "command")).toBe(true)

    const detail = manager.getDetail(outcome.subagentId)
    expect(detail?.toolCount).toBe(2)
    expect(detail?.runtime).toBe("claude-sdk")

    const handoff = formatClaudeDelegateHandoffNote(outcome, {
      description: "Fix parser bug",
      prompt: "Fix parser edge case"
    })
    expect(handoff).toContain(`<delegated_agent_result runtime="claude-sdk"`)
    expect(handoff).toContain("Git worktree: /tmp/repo-wt-fix-parser")

    // Follow-up resume via sendMessage
    const sendRes = await manager.sendMessage(outcome.subagentId, "Add one more regression test")
    expect(sendRes.ok).toBe(true)
    await vi.waitFor(() => {
      expect(manager.getDetail(outcome.subagentId)?.status).toBe("completed")
      expect(capturedOptions.length).toBe(2)
    })
    expect(capturedOptions[1]?.["resume"]).toBe("claude_sess_abc")
  })

  it("bridges canUseTool into permission_asked and resolves allow/always/deny/abort", async () => {
    const permissionResults: Array<unknown> = []
    const sdk: ClaudeSdkModuleSubset = {
      query: ({ options }) =>
        makeMockQuery(
          [
            {
              type: "result",
              subtype: "success",
              is_error: false,
              session_id: "claude_perm_sess",
              num_turns: 1,
              total_cost_usd: 0.01,
              result: "Done"
            }
          ],
          {
            beforeMessage: async (idx) => {
              if (idx !== 0 || !options?.canUseTool) return
              const ac = new AbortController()
              const r1 = await options.canUseTool(
                "Bash",
                { command: "rm -rf tmp" },
                {
                  signal: ac.signal,
                  requestId: "req_1",
                  toolUseID: "tu_perm_1",
                  title: "Claude wants to run Bash",
                  defaultToNo: true,
                  suppressAlwaysAllowRule: true,
                  suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }]
                }
              )
              permissionResults.push(r1)
              const r2 = await options.canUseTool(
                "Edit",
                { file_path: "a.ts" },
                {
                  signal: ac.signal,
                  requestId: "req_2",
                  toolUseID: "tu_perm_2",
                  suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }]
                }
              )
              permissionResults.push(r2)
            }
          }
        )
    }

    const events: Array<ExternalSubagentEvent> = []
    const { manager } = makeManager({ sdk, events, version: "2.1.320 (Claude Code)" })

    // Auto-answer permissions as they arrive
    const origEmit = (manager as any).deps.emitEvent
    ;(manager as any).deps.emitEvent = (ev: ExternalSubagentEvent) => {
      origEmit(ev)
      if (ev.kind === "permission_asked") {
        expect(ev.id.startsWith(CLAUDE_DELEGATE_PERMISSION_PREFIX)).toBe(true)
        if (ev.action.includes("Bash")) {
          expect(ev.defaultToNo).toBe(true)
          expect(ev.suppressAlwaysAllowRule).toBe(true)
          // Even if caller clicks always, suppressAlwaysAllowRule must withhold updatedPermissions
          setTimeout(() => manager.replyPermission(ev.id, "always"), 5)
        } else {
          setTimeout(() => manager.replyPermission(ev.id, "reject", ev.sessionId, "No edits"), 5)
        }
      }
    }

    const outcome = await manager.runTask({
      description: "Test approvals",
      prompt: "Try tools"
    })
    expect(outcome.ok).toBe(true)
    expect(permissionResults[0]).toEqual({
      behavior: "allow",
      updatedInput: { command: "rm -rf tmp" }
    })
    expect(permissionResults[1]).toEqual({
      behavior: "deny",
      message: "No edits"
    })
  })

  it("syncs Tier-2 dynamic namespace cleanly on enable/disable without static token bloat", async () => {
    const connectSpy = vi.fn(async () => undefined)
    const disconnectSpy = vi.fn(async () => true)
    let enabled = false
    const { manager } = makeManager({
      config: { enabled: false },
      sdk: { query: () => makeMockQuery([]) }
    })
    ;(manager as any).deps.getConfig = () => ({
      ...DEFAULT_CLAUDE_DELEGATE_CONFIG,
      enabled,
      binaryPath: process.execPath
    })

    const fakeEngine = {
      connectDynamicNamespace: connectSpy,
      disconnectDynamicNamespace: disconnectSpy
    }
    expect(await syncClaudeDelegateDynamicNamespace(fakeEngine, manager)).toBe(false)
    expect(disconnectSpy).toHaveBeenCalledWith(CLAUDE_DELEGATE_DYNAMIC_NAMESPACE)
    expect(connectSpy).not.toHaveBeenCalled()

    enabled = true
    expect(await syncClaudeDelegateDynamicNamespace(fakeEngine, manager)).toBe(true)
    expect(connectSpy).toHaveBeenCalledTimes(1)
    const reg = buildClaudeDelegateNamespaceRegistration(manager)
    expect(reg.namespace).toBe(CLAUDE_DELEGATE_DYNAMIC_NAMESPACE)
    expect(reg.tools[0]?.name).toBe(CLAUDE_DELEGATE_TOOL_NAME)
  })

  it("persists Claude delegate prefs and encrypted secret in DesktopStore (#14284)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-claude-store-"))
    const dbPath = path.join(tmpDir, "desktop.sqlite")
    const store = createDesktopStore(dbPath)
    try {
      expect(store.getPrefs().claudeDelegateEnabled).toBe(false)
      expect(store.getPrefs().claudeDelegateAuthMode).toBe("local_cli")
      expect(store.getPrefs().claudeDelegatePermissionMode).toBe("default")
      expect(store.getPrefs().claudeDelegateMaxBudgetUsd).toBe(5)

      const updated = store.savePrefs({
        claudeDelegateEnabled: true,
        claudeDelegateBinaryPath: "/Users/test/.local/bin/claude",
        claudeDelegateAuthMode: "api_key",
        claudeDelegateModel: "claude-sonnet-4-6",
        claudeDelegatePermissionMode: "acceptEdits",
        claudeDelegateMaxBudgetUsd: 12.5,
        claudeDelegateWorktreeByDefault: true
      })
      expect(updated.claudeDelegateEnabled).toBe(true)
      expect(updated.claudeDelegateBinaryPath).toBe("/Users/test/.local/bin/claude")
      expect(updated.claudeDelegateAuthMode).toBe("api_key")
      expect(updated.claudeDelegateModel).toBe("claude-sonnet-4-6")
      expect(updated.claudeDelegatePermissionMode).toBe("acceptEdits")
      expect(updated.claudeDelegateMaxBudgetUsd).toBe(12.5)
      expect(updated.claudeDelegateWorktreeByDefault).toBe(true)

      const mockCipher = {
        isEncryptionAvailable: () => true,
        encryptString: (plain: string) => Buffer.from(`enc:${plain}`, "utf8"),
        decryptString: (buf: Buffer) => buf.toString("utf8").replace(/^enc:/, "")
      }
      store.setSecret("claude_delegate.apiKey", "sk-ant-test-secret", mockCipher)
      expect(store.hasSecret("claude_delegate.apiKey")).toBe(true)
      expect(store.getSecret("claude_delegate.apiKey", mockCipher)).toBe("sk-ant-test-secret")
      store.deleteSecret("claude_delegate.apiKey")
      expect(store.hasSecret("claude_delegate.apiKey")).toBe(false)
    } finally {
      store.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
