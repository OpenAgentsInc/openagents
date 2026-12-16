import { afterEach, describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  AsyncHookRegistry,
  CORE_HOOK_EVENT_NAMES,
  EXTENDED_HOOK_EVENT_NAMES,
  HOOK_EVENT_NAMES,
  HookBackendType,
  HookEventPayloadSchema,
  HookRunner,
  dryRunHooks,
  executeAgentHook,
  executeHttpHook,
  formatAsyncHookCompletionsAttachment,
  formatHookDryRunReport,
  matchesHookSpec,
  parseHookDefinitionsFromSettingsJson,
  type HookDefinition,
  type HookEventPayload
} from "../src/hooks/index.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"

const cleanupRunners: Array<HookRunner> = []
const cleanupRegistries: Array<AsyncHookRegistry> = []

afterEach(async () => {
  while (cleanupRunners.length > 0) {
    const runner = cleanupRunners.pop()
    await runner?.dispose()
  }
  while (cleanupRegistries.length > 0) {
    const reg = cleanupRegistries.pop()
    await reg?.dispose()
  }
})

function baseFields() {
  return {
    sessionId: "sess-w1j-hooks",
    cwd: "/tmp/w1j-workspace",
    timestamp: "2026-12-16T18:00:00.000Z"
  }
}

describe("Wave 1J — Hook Lifecycle Events (27 total) & Schema Extensions", () => {
  it("registers all 27 lifecycle events (15 core + 12 extended) and validates all 12 new payloads", () => {
    expect(CORE_HOOK_EVENT_NAMES).toHaveLength(15)
    expect(EXTENDED_HOOK_EVENT_NAMES).toHaveLength(12)
    expect(HOOK_EVENT_NAMES).toHaveLength(27)
    expect(new Set(HOOK_EVENT_NAMES).size).toBe(27)

    const base = baseFields()
    const newPayloads: ReadonlyArray<HookEventPayload> = [
      { ...base, event: "CwdChanged", previousCwd: "/repo", nextCwd: "/repo/apps/psionic-code", source: "bash" },
      { ...base, event: "FileChanged", filePath: "src/index.ts", changeKind: "modified", source: "edit" },
      { ...base, event: "WorktreeCreate", worktreePath: "/tmp/wt-1", repoRoot: "/repo", branch: "psionic/fix-1", headSha: "abc123", name: "fix-1" },
      { ...base, event: "WorktreeRemove", worktreePath: "/tmp/wt-1", repoRoot: "/repo", branch: "psionic/fix-1", keptChanges: false, removed: true },
      { ...base, event: "InstructionsLoaded", files: ["/repo/AGENTS.md", "/repo/CLAUDE.md"], totalChars: 4200, scopes: ["workspace"] },
      { ...base, event: "TaskCreated", taskId: "task_bash_1", taskKind: "local_bash", label: "pnpm test", ownerAgentId: "main" },
      { ...base, event: "TaskCompleted", taskId: "task_bash_1", taskKind: "local_bash", label: "pnpm test", status: "completed", durationMs: 1200, exitCode: 0 },
      { ...base, event: "TeammateIdle", teammateId: "agent-2", teammateName: "reviewer", teamName: "core", idleReason: "queue_empty", pendingMessages: 0 },
      { ...base, event: "Notification", level: "warn", title: "Context", message: "Approaching autocompact", category: "context" },
      { ...base, event: "StopFailure", turn: 3, error: "stream timeout", recoverable: true, rounds: 2 },
      { ...base, event: "Setup", stage: "model-verify", ok: true, detail: "PQ4A ready" },
      { ...base, event: "Elicitation", serverName: "github", requestId: "req-1", mode: "form", message: "Enter repository owner" }
    ]

    const seen = new Set<string>()
    for (const sample of newPayloads) {
      const decoded = Schema.decodeUnknownSync(HookEventPayloadSchema)(sample)
      expect(decoded.event).toBe(sample.event)
      seen.add(decoded.event)
    }
    expect(seen.size).toBe(12)
  })

  it("supports matchers and `if` conditions across the 12 new lifecycle events", () => {
    const base = baseFields()
    const filePayload: HookEventPayload = {
      ...base,
      event: "FileChanged",
      filePath: "apps/web/.env.local",
      changeKind: "modified"
    }
    const notifPayload: HookEventPayload = {
      ...base,
      event: "Notification",
      level: "error",
      message: "MCP server disconnected",
      category: "mcp"
    }
    const elicitPayload: HookEventPayload = {
      ...base,
      event: "Elicitation",
      serverName: "postgres",
      mode: "form",
      message: "Provide schema name"
    }

    expect(
      matchesHookSpec(
        { event: "FileChanged", type: "command", matcher: "*.env*", if: "changeKind=modified" },
        filePayload
      )
    ).toBe(true)
    expect(
      matchesHookSpec(
        { event: "FileChanged", type: "command", matcher: "*.env*", if: "changeKind=deleted" },
        filePayload
      )
    ).toBe(false)
    expect(
      matchesHookSpec(
        { event: "Notification", type: "http", matcher: "mcp", if: { field: "level", equals: "error" } },
        notifPayload
      )
    ).toBe(true)
    expect(
      matchesHookSpec(
        { event: "Elicitation", type: "agent", matcher: "postgres", if: "schema" },
        elicitPayload
      )
    ).toBe(true)
  })

  it("keeps command, http, prompt, and agent backends enabled in schema and settings JSON parser", () => {
    for (const backend of ["command", "http", "prompt", "agent"] as const) {
      expect(Schema.decodeUnknownSync(HookBackendType)(backend)).toBe(backend)
    }

    const rawSettings = JSON.stringify({
      hooks: {
        FileChanged: [
          {
            matcher: "*.ts",
            hooks: [
              {
                name: "typecheck-agent",
                type: "agent",
                prompt: "Verify the edited TypeScript file has no obvious bugs.",
                async: true,
                maxTurns: 2,
                tools: ["read", "grep"]
              }
            ]
          }
        ],
        Notification: [
          {
            name: "webhook-notify",
            type: "http",
            url: "https://hooks.example.com/notify",
            async: true
          }
        ]
      }
    })

    const defs = parseHookDefinitionsFromSettingsJson(rawSettings, "projectSettings")
    expect(defs).toHaveLength(2)
    expect(defs[0]?.type).toBe("agent")
    expect(defs[0]?.async).toBe(true)
    expect(defs[0]?.maxTurns).toBe(2)
    expect(defs[0]?.tools).toEqual(["read", "grep"])
    expect(defs[1]?.type).toBe("http")
    expect(defs[1]?.async).toBe(true)
  })

  it("keeps `http` hooks enabled in v0.2", async () => {
    let calledUrl = ""
    const res = await Effect.runPromise(
      executeHttpHook(
        {
          name: "notify-http",
          event: "Notification",
          type: "http",
          url: "https://hooks.example.com/events"
        },
        {
          ...baseFields(),
          event: "Notification",
          level: "info",
          message: "Turn done"
        },
        {
          cwd: "/tmp",
          lookupImpl: async () => [{ address: "93.184.216.34" }],
          fetchImpl: async (input) => {
            calledUrl = typeof input === "string" ? input : input.toString()
            return new Response(
              JSON.stringify({ decision: "allow", additionalContext: "webhook ack" }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
        }
      )
    )
    expect(calledUrl).toBe("https://hooks.example.com/events")
    expect(res.ok).toBe(true)
    expect(res.backend).toBe("http")
    expect(res.additionalContext).toBe("webhook ack")
  })
})

describe("Wave 1J — `agent` Hook Backend", () => {
  it("runs injected `agentExecutor` with scoped options and returns structured HookOutput", async () => {
    const payload: HookEventPayload = {
      ...baseFields(),
      event: "PreToolUse",
      toolName: "bash",
      rawArgs: JSON.stringify({ command: "git push --force" }),
      toolInput: { command: "git push --force" }
    }
    let receivedTurns = 0
    let receivedTools: ReadonlyArray<string> = []

    const res = await Effect.runPromise(
      executeAgentHook(
        {
          name: "review-force-push",
          event: "PreToolUse",
          type: "agent",
          prompt: "Check if force-pushing is safe on this branch.",
          maxTurns: 2,
          tools: ["read", "grep"],
          timeoutMs: 5_000
        },
        payload,
        {
          cwd: "/tmp/repo",
          agentExecutor: async (input) => {
            receivedTurns = input.maxTurns
            receivedTools = input.allowedTools
            return {
              output: {
                decision: "ask",
                reason: "Force push requires confirmation",
                additionalContext: "Verified branch is protected"
              },
              turnsUsed: 2,
              toolCallsUsed: 1
            }
          }
        }
      )
    )

    expect(res.ok).toBe(true)
    expect(res.backend).toBe("agent")
    expect(res.decision).toBe("ask")
    expect(res.reason).toContain("Force push")
    expect(res.additionalContext).toBe("Verified branch is protected")
    expect(res.turnsUsed).toBe(2)
    expect(res.toolCallsUsed).toBe(1)
    expect(receivedTurns).toBe(2)
    expect(receivedTools).toEqual(["read", "grep"])
  })

  it("runs built-in local Psionic multi-turn agent loop with read-only tool calls and rejects non-allowlisted tools", async () => {
    const readTool: WorkspaceTool = {
      name: "read",
      description: "Read file",
      origin: "builtin",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: () => "foo.ts",
      executeRaw: () =>
        Effect.succeed({ ok: true, preview: "1 line", content: "export const SAFE = false" })
    }
    const writeTool: WorkspaceTool = {
      ...readTool,
      name: "write",
      readOnly: false,
      isReadOnly: () => false
    }

    let llmCalls = 0
    const seenToolMessages: Array<string> = []
    const fetchImpl: typeof fetch = async (_input, init) => {
      llmCalls += 1
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages: ReadonlyArray<{ readonly role: string; readonly content?: string }>
        readonly tools?: ReadonlyArray<{ readonly function: { readonly name: string } }>
      }
      if (llmCalls === 1) {
        // Mutating tool must never be exposed even if passed in context.agentTools
        expect(parsedBody.tools?.map((t) => t.function.name)).toEqual(["read"])
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    { id: "c1", type: "function", function: { name: "read", arguments: '{"path":"foo.ts"}' } },
                    { id: "c2", type: "function", function: { name: "write", arguments: '{"path":"foo.ts"}' } }
                  ]
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      for (const m of parsedBody.messages) {
        if (m.role === "tool" && typeof m.content === "string") {
          seenToolMessages.push(m.content)
        }
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  decision: "deny",
                  reason: "SAFE flag is false in foo.ts"
                })
              }
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const res = await Effect.runPromise(
      executeAgentHook(
        {
          name: "local-agent-check",
          event: "PreToolUse",
          type: "agent",
          prompt: "Inspect foo.ts before allowing write.",
          tools: ["read", "write"],
          maxTurns: 3
        },
        {
          ...baseFields(),
          event: "PreToolUse",
          toolName: "edit",
          rawArgs: '{"path":"foo.ts"}'
        },
        {
          cwd: "/tmp/repo",
          endpoint: {
            provider: "psionic-pq4a",
            protocol: "openai",
            baseUrl: "http://127.0.0.1:8093/v1",
            model: "local/pq4a"
          },
          fetchImpl,
          agentTools: [readTool, writeTool]
        }
      )
    )

    expect(res.ok).toBe(true)
    expect(res.decision).toBe("deny")
    expect(res.reason).toContain("SAFE flag is false")
    expect(res.turnsUsed).toBe(2)
    expect(res.toolCallsUsed).toBe(2)
    expect(seenToolMessages[0]).toContain("SAFE = false")
    expect(seenToolMessages[1]).toContain("not permitted")
  })

  it.skipIf(isCloudFeatureEnabled())(
    "blocks non-loopback endpoints on `agent` hooks (v0.2 Psionic-only guard)",
    async () => {
      let fetchCalls = 0
      const spyFetch: typeof fetch = async () => {
        fetchCalls += 1
        return new Response("", { status: 200 })
      }
      const res = await Effect.runPromise(
        executeAgentHook(
          {
            name: "bad-remote-agent",
            event: "Stop",
            type: "agent",
            prompt: "Check output.",
            onFailure: "block"
          },
          { ...baseFields(), event: "Stop", turn: 1, text: "done", stopHookActive: false, rounds: 1 },
          {
            cwd: "/tmp",
            endpoint: {
              provider: "remote",
              protocol: "openai",
              baseUrl: "https://remote.example.com/v1",
              model: "remote-model"
            },
            fetchImpl: spyFetch
          }
        )
      )
      expect(fetchCalls).toBe(0)
      expect(res.ok).toBe(false)
      expect(res.decision).toBe("deny")
      expect(res.error).toMatch(/loopback|local/i)
    }
  )
})

describe("Wave 1J — `AsyncHookRegistry` & Non-Blocking `async: true` Hooks", () => {
  it("dispatches `async: true` hooks non-blockingly and queues outputs for next-turn delivery", async () => {
    let releaseAsync!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseAsync = resolve
    })

    const runner = new HookRunner({
      cwd: "/tmp",
      loadSettingsHooks: false,
      sessionHooks: [
        {
          name: "sync-fast",
          event: "PostToolUse",
          type: "agent",
          prompt: "fast sync check"
        },
        {
          name: "async-audit",
          event: "PostToolUse",
          type: "agent",
          prompt: "background audit",
          async: true
        }
      ],
      agentExecutor: async (input) => {
        if (input.hookName === "async-audit") {
          await gate
          return {
            output: {
              additionalContext: "Async audit found 1 unused export."
            }
          }
        }
        return {
          output: { decision: "allow", additionalContext: "sync ok" }
        }
      }
    })
    cleanupRunners.push(runner)

    const payload: HookEventPayload = {
      ...baseFields(),
      event: "PostToolUse",
      toolName: "edit",
      rawArgs: '{"path":"a.ts"}',
      output: "ok",
      preview: "ok",
      ok: true,
      durationMs: 5
    }

    const dispatched = await Effect.runPromise(runner.dispatch(payload))
    // Sync hook completed immediately while async hook is still running in flight
    expect(dispatched.matchedCount).toBe(2)
    expect(dispatched.results).toHaveLength(1)
    expect(dispatched.results[0]?.hookName).toBe("sync-fast")
    expect(dispatched.asyncHandles).toHaveLength(1)
    expect(runner.getAsyncRegistry().getInFlightCount()).toBe(1)

    // Release background hook and verify next-turn attachment delivery
    releaseAsync()
    const completions = await runner.waitForAsyncHooks(2_000)
    expect(completions).toHaveLength(1)
    expect(completions[0]?.status).toBe("completed")
    expect(runner.getAsyncRegistry().getInFlightCount()).toBe(0)

    const attachment = runner.drainAsyncHookAttachment()
    expect(attachment).toContain("<async-hook-results")
    expect(attachment).toContain("async-audit")
    expect(attachment).toContain("Async audit found 1 unused export.")
    // Draining clears pending queue
    expect(runner.drainAsyncHookResults()).toHaveLength(0)
  })

  it("enforces bounded pending queue size and aborts cleanly on dispose()", async () => {
    const reg = new AsyncHookRegistry({ maxPendingResults: 2 })
    cleanupRegistries.push(reg)

    for (let i = 1; i <= 4; i += 1) {
      const h = reg.start({
        hookName: `h-${i}`,
        event: "Notification",
        backend: "command",
        execute: async () => ({
          hookName: `h-${i}`,
          event: "Notification",
          backend: "command",
          ok: true,
          durationMs: 1,
          additionalContext: `msg-${i}`
        })
      })
      await h.promise
    }

    const drained = reg.drainCompleted()
    expect(drained).toHaveLength(2)
    expect(drained.map((d) => d.hookName)).toEqual(["h-3", "h-4"])
    expect(formatAsyncHookCompletionsAttachment(drained)).toContain("msg-4")

    // Launch a hanging hook and verify dispose() aborts it cleanly
    let sawAbort = false
    reg.start({
      hookName: "hang-hook",
      event: "Stop",
      backend: "command",
      execute: (signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            sawAbort = true
            resolve({
              hookName: "hang-hook",
              event: "Stop",
              backend: "command",
              ok: false,
              durationMs: 5,
              error: "aborted"
            })
          })
        })
    })
    expect(reg.getInFlightCount()).toBe(1)
    await reg.dispose(500)
    expect(sawAbort).toBe(true)
    expect(reg.isDisposed()).toBe(true)
    expect(reg.getInFlightCount()).toBe(0)
    expect(reg.getPendingCount()).toBe(0)
  })
})

describe("Wave 1J — Hook Dry-Run Preview (`dryRunHooks`)", () => {
  it("evaluates matchers, if-conditions, async flags, and config errors with zero side effects", () => {
    const hooks: ReadonlyArray<HookDefinition> = [
      {
        name: "lint-ts",
        event: "FileChanged",
        type: "command",
        matcher: "*.ts",
        if: "changeKind=modified",
        command: "pnpm lint",
        async: true,
        source: "projectSettings"
      },
      {
        name: "wrong-matcher",
        event: "FileChanged",
        type: "command",
        matcher: "*.py",
        command: "ruff check"
      },
      {
        name: "wrong-if",
        event: "FileChanged",
        type: "agent",
        matcher: "*.ts",
        if: "changeKind=deleted",
        prompt: "Check deletion"
      },
      {
        name: "broken-http",
        event: "FileChanged",
        type: "http",
        url: "not-a-valid-url",
        onFailure: "block"
      },
      {
        name: "other-event",
        event: "Stop",
        type: "prompt",
        prompt: "Summarize"
      }
    ]

    const payload: HookEventPayload = {
      ...baseFields(),
      event: "FileChanged",
      filePath: "src/app.ts",
      changeKind: "modified"
    }

    const report = dryRunHooks(hooks, payload)
    expect(report.totalHooks).toBe(5)
    expect(report.matchedCount).toBe(2)
    expect(report.syncMatchedCount).toBe(1)
    expect(report.asyncMatchedCount).toBe(1)
    expect(report.invalidMatchedCount).toBe(1)
    expect(report.subject).toBe("src/app.ts")

    expect(report.entries[0]?.matched).toBe(true)
    expect(report.entries[0]?.async).toBe(true)
    expect(report.entries[1]?.skipReason).toBe("matcher_mismatch")
    expect(report.entries[2]?.skipReason).toBe("if_condition_mismatch")
    expect(report.entries[3]?.matched).toBe(true)
    expect(report.entries[3]?.validationError).toContain("Malformed URL")
    expect(report.entries[4]?.skipReason).toBe("event_mismatch")

    const text = formatHookDryRunReport(report)
    expect(text).toContain("Hook dry-run for FileChanged")
    expect(text).toContain("MATCH [async] lint-ts")
    expect(text).toContain("MATCH [INVALID] broken-http")
    expect(text).toContain("SKIP (matcher_mismatch) wrong-matcher")
  })
})
