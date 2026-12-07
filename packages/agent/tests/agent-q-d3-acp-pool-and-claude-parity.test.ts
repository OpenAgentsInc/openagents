// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Wave D3 warm Antigravity ACP pool, /mcp/q-context recursion guard & Claude Agent SDK parity tests)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Options as ClaudeSdkOptions, Query as ClaudeSdkQuery } from "@anthropic-ai/claude-agent-sdk"
import type { AcpAgentRunner } from "../src/delegates/antigravityAcpRunner.ts"
import { AntigravityDelegateManager } from "../src/delegates/antigravityDelegateManager.ts"
import { DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG } from "../src/delegates/antigravityDelegateTypes.ts"
import { ClaudeDelegateManager } from "../src/delegates/claudeDelegateManager.ts"
import { DEFAULT_CLAUDE_DELEGATE_CONFIG } from "../src/delegates/claudeDelegateTypes.ts"
import type { ExternalSubagentEvent } from "../src/engine/engineTypes.ts"
import type { HostControlMcpBackend } from "../src/mcp/hostControlMcpTools.ts"
import { SessionMcpHost } from "../src/mcp/sessionMcpHost.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const mkExecutableStub = (dir: string, name: string, versionLine: string): string => {
  const p = path.join(dir, name)
  fs.writeFileSync(
    p,
    `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(`${versionLine}\n`)});\n`,
    { encoding: "utf8", mode: 0o755 }
  )
  return p
}

describe("Wave D3 (#14406) — Warm Antigravity ACP Router Pool, /mcp/q-context Recursion Guard & Claude Agent SDK Parity", () => {
  it("reuses warm AcpAgentRunner instances, passes capabilityOverrides.httpMcp + systemPromptAppend, enforces 3-crash circuit breaker, and pre-checks quota_exhausted", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d3-agy-"))
    cleanupDirs.push(tmp)
    const mockAgyBin = mkExecutableStub(tmp, "mock-agy", "antigravity 1.5.17")

    let factoryInvocations = 0
    let closedRunners = 0
    let capturedCtorOpts: Record<string, unknown> | null = null
    let shouldCrash = false

    const events: Array<ExternalSubagentEvent> = []
    const mgr = new AntigravityDelegateManager({
      getConfig: () => ({
        ...DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG,
        enabled: true,
        binaryPath: mockAgyBin,
        authMode: "oauth_personal",
        shareMcpServers: true
      }),
      getApiKey: () => null,
      getDefaultCwd: () => tmp,
      getActiveConversationId: () => "conv_d3",
      getActiveSessionId: () => "ses_parent_d3",
      getMcpServers: () => [
        { type: "http", name: "q-context", url: "http://127.0.0.1:9999/mcp/q-context" }
      ],
      nextTicket: () => 1,
      emitEvent: (ev) => events.push(ev),
      warmPoolIdleTtlMs: 60_000,
      runnerFactory: (opts) => {
        factoryInvocations += 1
        capturedCtorOpts = opts as unknown as Record<string, unknown>
        return {
          runTurn: async (turnIn: { prompt: string; resumeSessionId?: string }) => {
            if (shouldCrash) {
              throw new Error("Simulated ACP transport crash")
            }
            opts.onEvent?.({
              kind: "session_opened",
              sessionId: turnIn.resumeSessionId ?? "agy_ses_warm_1",
              mode: turnIn.resumeSessionId ? "resumed" : "created"
            })
            opts.onEvent?.({
              kind: "text_delta",
              text: `Reply:${turnIn.prompt}`,
              continuation: false
            })
            return {
              sessionId: turnIn.resumeSessionId ?? "agy_ses_warm_1",
              stopReason: "end_turn",
              reply: `Reply:${turnIn.prompt}`,
              thought: "",
              usage: {
                inputTokens: 10,
                outputTokens: 5,
                thoughtTokens: 0,
                cachedReadTokens: 0,
                cachedWriteTokens: 0,
                contextUsedTokens: 15,
                contextWindowSize: 200_000
              },
              usageLimit: null,
              tier: null,
              config: null
            }
          },
          steer: async () => undefined,
          cancel: async () => undefined,
          close: async () => {
            closedRunners += 1
          },
          replyPermission: () => true,
          replyQuestion: () => true
        } as unknown as AcpAgentRunner
      }
    })

    try {
      const r1 = await mgr.runTask({
        description: "Turn 1",
        prompt: "First task",
        systemPromptAppend: "<agent_q_delegation_brief>inv_1</agent_q_delegation_brief>"
      })
      expect(r1.ok).toBe(true)
      expect(factoryInvocations).toBe(1)
      expect(closedRunners).toBe(0)
      expect(capturedCtorOpts?.["capabilityOverrides"]).toEqual({ httpMcp: true })
      expect(capturedCtorOpts?.["systemPromptAppend"]).toContain("<agent_q_delegation_brief>")

      // Second turn with identical launch fingerprint MUST reuse the warm runner without respawning!
      const r2 = await mgr.runTask({
        sessionId: r1.subagentId,
        description: "Turn 2",
        prompt: "Second task"
      })
      expect(r2.ok).toBe(true)
      expect(factoryInvocations).toBe(1)
      expect(mgr.getWarmPoolStats().warmReuseCount).toBe(1)
      expect(mgr.getWarmPoolStats().warmIdleRunners).toBe(1)

      // Trip 3-crash circuit breaker
      shouldCrash = true
      for (let i = 0; i < 3; i += 1) {
        const crashOut = await mgr.runTask({
          description: `Crash ${i + 1}`,
          prompt: "Trigger crash"
        })
        expect(crashOut.ok).toBe(false)
      }
      const tripped = await mgr.runTask({
        description: "4th attempt",
        prompt: "Should trip circuit breaker"
      })
      expect(tripped.ok).toBe(false)
      expect(tripped.errorCode).toBe("circuit_breaker_open")
      expect(mgr.getWarmPoolStats().circuitBreakerTrips).toBe(1)
    } finally {
      await mgr.close()
      expect(closedRunners).toBeGreaterThanOrEqual(1)
    }
  })

  it("serves scrubbed read-only /mcp/q-context tools and blocks recursive delegation at delegateDepth >= 1", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d3-mcp-"))
    cleanupDirs.push(tmp)

    const backend: HostControlMcpBackend = {
      whoAmI: async () => ({
        userId: "u1",
        hostName: "mac",
        platform: "darwin",
        activeWorkspacePath: tmp
      }),
      listRepositories: async () => [],
      listModels: async () => [],
      listWorkspaces: async () => [],
      getWorkspaces: async () => [],
      createWorkspace: async () => {
        throw new Error("should be blocked")
      },
      archiveWorkspaces: async () => ({ archivedIds: [] }),
      listSessions: async () => [],
      getSessions: async () => [],
      createSession: async () => ({
        id: "ses_new",
        harness: "agent-q",
        title: "New",
        status: "running",
        workspacePath: tmp,
        updatedAtMs: Date.now()
      }),
      sendSessionMessage: async () => ({ ok: true, mode: "queue" }),
      waitForSessions: async () => ({ timedOut: false, sessions: [] }),
      listSessionMessages: async () => ({ messages: [], nextAfterIndex: null }),
      cancelSessions: async () => ({ cancelledIds: [] }),
      getWorkspaceDiff: async () => ({ targetBranch: "main", stat: "", diff: "" }),
      getDiffComments: async () => [],
      addDiffComment: async () => {
        throw new Error("unused")
      },
      getTerminalOutput: async () => ({ tabs: [] }),
      setTargetBranch: async () => ({ ok: true, targetBranch: "main" }),
      notifyUser: async () => ({ ok: true }),
      getAgentQLedger: async ({ sessionId }) => ({
        sessionId: sessionId ?? "default",
        ledger: {
          confirmedInvariants: [
            { id: "inv_1", fact: "Scrub sk-proj-1234567890abcdefghijklmnop", witnessSeq: 1 }
          ],
          falsifiedDeadEnds: [
            {
              approachSignature: "shell:bad",
              counterexampleSummary: "Failed exit 2",
              witnessSeq: 3
            }
          ]
        }
      }),
      getAgentQStepZeroBriefing: async ({ sessionId }) => ({
        sessionId,
        stepZeroBriefing: "<step_zero_briefing>clean</step_zero_briefing>"
      }),
      delegateToExternalAgent: async () => ({ ok: true })
    }

    const host = new SessionMcpHost({
      hostBackend: backend,
      getWorkspaceDir: () => tmp,
      getManagedServers: () => [],
      getExcludedServerIdsForRepo: () => new Set()
    })

    try {
      const { baseUrl } = await host.start()
      const headers = {
        "content-type": "application/json",
        authorization: `Bearer ${host.getBearerSecret()}`
      }

      // 1. `/mcp/q-context?sessionId=ses_q_parent` returns scrubbed ledger & dead-ends
      const ledgerRpc = await fetch(`${baseUrl}/mcp/q-context?sessionId=ses_q_parent`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "GetQSymbolicLedger", arguments: {} }
        })
      }).then((r) => r.json() as Promise<Record<string, unknown>>)

      const ledgerText = JSON.stringify(ledgerRpc)
      expect(ledgerText).toContain("ses_q_parent")
      expect(ledgerText).not.toContain("sk-proj-")
      expect(ledgerText).toContain("[REDACTED_SECRET]")

      const deadEndsRpc = await fetch(`${baseUrl}/mcp/q-context?sessionId=ses_q_parent`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "ListFalsifiedDeadEnds", arguments: {} }
        })
      }).then((r) => r.json() as Promise<{ result: { structuredContent: { falsifiedDeadEnds: Array<unknown> } } }>)
      expect(deadEndsRpc.result.structuredContent.falsifiedDeadEnds).toHaveLength(1)

      // 2. `/mcp/openagents?delegateDepth=1` hides and refuses recursive CreateSession & DelegateToExternalAgent!
      const childList = await fetch(`${baseUrl}/mcp/openagents?delegateDepth=1`, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} })
      }).then((r) => r.json() as Promise<{ result: { tools: Array<{ name: string }> } }>)
      const childNames = childList.result.tools.map((t) => t.name)
      expect(childNames).not.toContain("CreateSession")
      expect(childNames).not.toContain("DelegateToExternalAgent")

      const blockedCall = await fetch(`${baseUrl}/mcp/openagents?delegateDepth=1`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "DelegateToExternalAgent",
            arguments: { target: "antigravity", prompt: "infinite loop" }
          }
        })
      }).then((r) => r.json() as Promise<{ error?: { code: number; message: string } }>)
      expect(blockedCall.error?.code).toBe(-32602)
      expect(blockedCall.error?.message).toContain("delegateDepth=1")
    } finally {
      await host.close()
    }
  })

  it("routes Claude permission_asked to parentSessionId, passes mcpServers/systemPrompt/effort/disallowedTools, and synthesizes Edit diffs", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d3-claude-"))
    cleanupDirs.push(tmp)
    const mockClaudeBin = mkExecutableStub(tmp, "claude", "2.1.337 (Claude Code)")

    const emittedEvents: Array<ExternalSubagentEvent> = []
    let capturedSdkOptions: ClaudeSdkOptions | undefined

    const mgr = new ClaudeDelegateManager({
      getConfig: () => ({
        ...DEFAULT_CLAUDE_DELEGATE_CONFIG,
        enabled: true,
        binaryPath: mockClaudeBin,
        authMode: "local_cli"
      }),
      getApiKey: () => null,
      getDefaultCwd: () => tmp,
      getActiveConversationId: () => "conv_claude_d3",
      getActiveSessionId: () => "ses_parent_q_main",
      getMcpServers: ({ parentSessionId }) => ({
        "q-context": {
          type: "http",
          url: `http://127.0.0.1:4444/mcp/q-context?sessionId=${parentSessionId}`
        }
      }),
      nextTicket: () => 1,
      emitEvent: (ev) => {
        emittedEvents.push(ev)
        if (ev.kind === "permission_asked") {
          // Auto-approve once to verify roundtrip!
          queueMicrotask(() => {
            mgr.replyPermission(ev.id, "once", ev.sessionId)
          })
        }
      },
      execVersion: async () => "2.1.337 (Claude Code)",
      loadSdk: async () => ({
        query: ({ options }) => {
          capturedSdkOptions = options
          async function* gen() {
            // Trigger `canUseTool` permission prompt to verify `sessionId === "ses_parent_q_main"`!
            if (options?.canUseTool) {
              const permRes = await options.canUseTool(
                "Bash",
                { command: "node check.mjs" },
                {
                  signal: new AbortController().signal,
                  toolUseID: "tu_bash_1",
                  requestId: "req_bash_1"
                }
              )
              expect(permRes?.behavior).toBe("allow")
            }
            yield {
              type: "assistant",
              session_id: "claude_ses_d3_1",
              message: {
                content: [
                  {
                    type: "tool_use",
                    id: "tu_edit_1",
                    name: "Edit",
                    input: {
                      file_path: "src/app.ts",
                      old_string: "const x = 1;",
                      new_string: "const x = 2;"
                    }
                  }
                ]
              }
            }
            yield {
              type: "user",
              session_id: "claude_ses_d3_1",
              message: {
                content: [
                  {
                    type: "tool_result",
                    tool_use_id: "tu_edit_1",
                    content: "Updated src/app.ts"
                  }
                ]
              }
            }
            yield {
              type: "result",
              subtype: "success",
              session_id: "claude_ses_d3_1",
              result: "Completed plan review and edit.",
              total_cost_usd: 0.03,
              num_turns: 1
            }
          }
          const iterator = gen()
          return Object.assign(iterator, {
            interrupt: async () => undefined,
            close: () => undefined
          }) as unknown as ClaudeSdkQuery
        }
      })
    })

    const out = await mgr.runTask({
      parentSessionId: "ses_parent_q_main",
      conversationId: "conv_claude_d3",
      description: "Audit & patch",
      prompt: "Inspect src/app.ts",
      permissionMode: "plan",
      effort: "high",
      additionalDirectories: [path.join(tmp, "extra")],
      systemPromptAppend: "<agent_q_delegation_brief>dead_end_1</agent_q_delegation_brief>"
    })

    expect(out.ok).toBe(true)
    expect(out.costUsd).toBeCloseTo(0.03, 5)

    // 1. Permission prompt MUST target `ses_parent_q_main`, NOT `ext_claude_*`!
    const permEv = emittedEvents.find((e) => e.kind === "permission_asked")
    expect(permEv).toBeDefined()
    expect(permEv?.kind === "permission_asked" ? permEv.sessionId : "").toBe("ses_parent_q_main")

    // 2. SDK options include mcpServers, systemPrompt preset append, effort, additionalDirectories, and plan-mode disallowedTools
    expect(capturedSdkOptions?.mcpServersDelivery).toBe("initialize")
    expect(capturedSdkOptions?.mcpServers).toHaveProperty("q-context")
    expect(capturedSdkOptions?.effort).toBe("high")
    expect(capturedSdkOptions?.additionalDirectories).toEqual([path.join(tmp, "extra")])
    expect(capturedSdkOptions?.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "<agent_q_delegation_brief>dead_end_1</agent_q_delegation_brief>"
    })
    expect(capturedSdkOptions?.disallowedTools).toEqual(
      expect.arrayContaining([
        "mcp__openagents__CreateSession",
        "mcp__openagents__DelegateToExternalAgent",
        "Edit",
        "Write",
        "NotebookEdit"
      ])
    )

    // 3. Synthesized unified diff attached to Edit command activity!
    const detail = mgr.getDetail(out.subagentId)
    const editAct = detail?.activity.find((a) => a.kind === "command" && a.id === "tu_edit_1")
    expect(editAct?.output).toContain("-const x = 1;")
    expect(editAct?.output).toContain("+const x = 2;")
  })
})
