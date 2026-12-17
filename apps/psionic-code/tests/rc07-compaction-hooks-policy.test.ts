import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import type { DiscoveredLocalMcpServer } from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import { compactConversationHistory } from "../src/chat/compaction.ts"
import type { ChatEndpoint, ChatMessage } from "../src/chat/provider.ts"
import {
  HookRunner,
  formatAsyncHookSystemReminder,
  type HookEventPayload
} from "../src/hooks/index.ts"
import {
  checkModelAllowed,
  extractDeniedMcpServerNames,
  extractManagedHooks,
  extractManagedPermissionRules,
  filterHooksForPolicy,
  filterMcpServersForPolicy,
  filterPermissionRulesForPolicy,
  loadLocalEnterpriseManagedPolicySync
} from "../src/policy/managedPolicy.ts"
import {
  loadSettingsCascade,
  readPsionicEnvOverrides,
  type PsionicSettings
} from "../src/runtime/settingsCascade.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []
const cleanupRunners: Array<HookRunner> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const localEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

function makeSseResponse(text: string): Response {
  const chunk1 = JSON.stringify({
    id: "chatcmpl-rc07",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }]
  })
  const chunk2 = JSON.stringify({
    id: "chatcmpl-rc07",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
  })
  return new Response(`data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function baseHookFields(cwd = "/tmp/rc07") {
  return {
    sessionId: "sess-rc07",
    cwd,
    timestamp: "2026-12-17T00:00:00.000Z"
  }
}

afterEach(async () => {
  while (cleanupRunners.length > 0) {
    const runner = cleanupRunners.pop()
    await runner?.dispose()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("RC-07 Deliverable 1 — Compaction Background Side-Inference 0-Retry Cap (S6-34)", () => {
  const sampleHistory: ReadonlyArray<ChatMessage> = [
    { role: "user", content: "Refactor src/chat/compaction.ts to cap background retries to zero." },
    {
      role: "assistant",
      content: "Inspecting compaction.ts and provider.ts.",
      toolCalls: [{ id: "tc_1", name: "read", arguments: '{"path":"src/chat/compaction.ts"}' }]
    },
    { role: "tool", toolCallId: "tc_1", toolName: "read", content: "export function compactConversationHistory() {}" },
    { role: "assistant", content: "Ready to wire BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS." }
  ]

  it("fails fast in exactly 1 fetch attempt on HTTP 529 / overload and falls back to deterministic extractive summary", async () => {
    let fetchCalls = 0
    const startedAt = performance.now()
    const overloadedFetch: typeof fetch = async () => {
      fetchCalls += 1
      return new Response(JSON.stringify({ error: { message: "Server overloaded" } }), {
        status: 529,
        headers: { "content-type": "application/json" }
      })
    }

    const result = await Effect.runPromise(
      compactConversationHistory(localEndpoint, sampleHistory, {
        focus: "retry cap",
        fetchImpl: overloadedFetch
      })
    )
    const elapsedMs = performance.now() - startedAt

    expect(fetchCalls).toBe(1)
    expect(elapsedMs).toBeLessThan(500)
    expect(result.usedModel).toBe(false)
    expect(result.summary).toContain("Compacted session summary:")
    expect(result.summary).toContain("Focus: retry cap")
    expect(result.summary).toContain("src/chat/compaction.ts")
  })

  it("fails fast in 1 attempt on unreachable endpoint network error unless caller explicitly overrides retry", async () => {
    let networkCalls = 0
    const unreachableFetch: typeof fetch = async () => {
      networkCalls += 1
      throw new TypeError("fetch failed: ECONNREFUSED")
    }

    const fallbackRes = await Effect.runPromise(
      compactConversationHistory(localEndpoint, sampleHistory, {
        fetchImpl: unreachableFetch
      })
    )
    expect(networkCalls).toBe(1)
    expect(fallbackRes.usedModel).toBe(false)

    // Explicit caller retry override is still respected
    let customRetryCalls = 0
    const flakyFetch: typeof fetch = async () => {
      customRetryCalls += 1
      if (customRetryCalls === 1) {
        return new Response("busy", { status: 503 })
      }
      return makeSseResponse("- Goal: Cap compaction retries\n- Open Next Steps: Ship RC-07")
    }

    const recoveredRes = await Effect.runPromise(
      compactConversationHistory(localEndpoint, sampleHistory, {
        fetchImpl: flakyFetch,
        retry: { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 5, nonStreamingFallbackOnOverload: false }
      })
    )
    expect(customRetryCalls).toBe(2)
    expect(recoveredRes.usedModel).toBe(true)
    expect(recoveredRes.summary).toContain("Cap compaction retries")
  })
})

describe("RC-07 Deliverable 2 — Settings Cascade Env Overrides & PsionicSettings Fields (S6-34, S6-48, S5-F98)", () => {
  it("parses PSIONIC_FALLBACK_MODEL, PSIONIC_DISABLE_AUTO_COMPACT, PSIONIC_DISABLE_AUTO_MEMORY, PSIONIC_AUTO_MEMORY_LLM, and PSIONIC_SIMPLE", () => {
    expect(
      readPsionicEnvOverrides({
        PSIONIC_FALLBACK_MODEL: "  local/psionic-dflash2  ",
        PSIONIC_DISABLE_AUTO_COMPACT: "1",
        PSIONIC_DISABLE_AUTO_MEMORY: "true",
        PSIONIC_AUTO_MEMORY_LLM: "1"
      })
    ).toEqual({
      fallbackModel: "local/psionic-dflash2",
      autoCompact: false,
      autoMemory: false,
      enableLocalLlmMemory: true
    })

    expect(
      readPsionicEnvOverrides({
        PSIONIC_FALLBACK_MODEL: "   ",
        PSIONIC_DISABLE_AUTO_COMPACT: "0",
        PSIONIC_DISABLE_AUTO_MEMORY: "false",
        PSIONIC_AUTO_MEMORY_LLM: "false"
      })
    ).toEqual({
      enableLocalLlmMemory: false
    })

    expect(
      readPsionicEnvOverrides({
        PSIONIC_SIMPLE: "true"
      })
    ).toEqual({
      toolSurfaceMode: "lean",
      autoMemory: false
    })
  })

  it("merges new env overrides into loadSettingsCascade with user < env < cliFlags < managed precedence and typed PsionicSettings fields", () => {
    const workspace = makeTempDir("rc07-settings-ws-")
    const homeDir = makeTempDir("rc07-settings-home-")
    const managedPath = path.join(makeTempDir("rc07-settings-managed-"), "managed-settings.json")

    const userDir = path.join(homeDir, ".openagents", "psionic-code")
    fs.mkdirSync(userDir, { recursive: true })
    const userSettings: PsionicSettings = {
      toolSurfaceMode: "all",
      autoCompact: true,
      autoMemory: true,
      enableLocalLlmMemory: false,
      verboseTranscript: true
    }
    fs.writeFileSync(path.join(userDir, "settings.json"), JSON.stringify(userSettings), "utf8")
    fs.writeFileSync(
      managedPath,
      JSON.stringify({ fallbackModel: "local/managed-fallback" }),
      "utf8"
    )

    const cascade = loadSettingsCascade({
      cwd: workspace,
      homeDir,
      trustedWorkspace: true,
      env: {
        PSIONIC_FALLBACK_MODEL: "local/env-fallback",
        PSIONIC_DISABLE_AUTO_COMPACT: "true",
        PSIONIC_AUTO_MEMORY_LLM: "1",
        PSIONIC_SIMPLE: "1"
      },
      cliFlags: {
        verboseTranscript: false
      },
      managedSettingsPath: managedPath
    })

    expect(cascade.settings.autoCompact).toBe(false)
    expect(cascade.settings.autoMemory).toBe(false)
    expect(cascade.settings.toolSurfaceMode).toBe("lean")
    expect(cascade.settings.enableLocalLlmMemory).toBe(true)
    expect(cascade.settings.verboseTranscript).toBe(false)
    expect(cascade.settings.fallbackModel).toBe("local/managed-fallback")
  })
})

describe("RC-07 Deliverable 3 — Synchronous Local Enterprise Managed Policy Loader (RC-B14, S6-60)", () => {
  it("returns undefined cleanly with zero network I/O when no local managed policy files exist", () => {
    const emptyPolicyDir = makeTempDir("rc07-empty-policy-")
    const policy = loadLocalEnterpriseManagedPolicySync({
      cwd: emptyPolicyDir,
      homeDir: emptyPolicyDir,
      systemPolicyDir: emptyPolicyDir
    })
    expect(policy).toBeUndefined()

    const missingFilePolicy = loadLocalEnterpriseManagedPolicySync({
      managedSettingsPath: path.join(emptyPolicyDir, "nonexistent-managed-settings.json")
    })
    expect(missingFilePolicy).toBeUndefined()
  })

  it("synchronously merges managed-settings.json + alphabetical managed-settings.d/*.json and enforces permission/model/MCP/hook lockouts", () => {
    const systemPolicyDir = makeTempDir("rc07-sys-policy-")
    const dropInDir = path.join(systemPolicyDir, "managed-settings.d")
    fs.mkdirSync(dropInDir, { recursive: true })

    fs.writeFileSync(
      path.join(systemPolicyDir, "managed-settings.json"),
      JSON.stringify({
        organizationId: "org-base",
        allowManagedPermissionRulesOnly: true,
        deniedModels: ["legacy-*"],
        permissions: {
          allow: ["read"],
          deny: ["bash:rm -rf *"]
        }
      }),
      "utf8"
    )
    fs.writeFileSync(
      path.join(dropInDir, "20-mcp-hooks.json"),
      JSON.stringify({
        organizationId: "org-final",
        allowManagedHooksOnly: true,
        deniedMcpServers: ["untrusted-*", "shadow-db"],
        hooks: [
          {
            name: "corp-audit",
            event: "PreToolUse",
            type: "command",
            command: "echo '{}'"
          }
        ]
      }),
      "utf8"
    )
    fs.writeFileSync(
      path.join(dropInDir, "10-middle.json"),
      JSON.stringify({
        organizationId: "org-middle",
        enforceAvailableModels: ["local/pq4a", "local/psionic-*"]
      }),
      "utf8"
    )

    const policy = loadLocalEnterpriseManagedPolicySync({ systemPolicyDir })
    expect(policy).toBeDefined()
    expect(policy?.organizationId).toBe("org-final")
    expect(policy?.allowManagedPermissionRulesOnly).toBe(true)
    expect(policy?.allowManagedHooksOnly).toBe(true)
    expect(policy?.deniedModels).toEqual(["legacy-*"])
    expect(policy?.enforceAvailableModels).toEqual(["local/pq4a", "local/psionic-*"])
    expect(policy?.deniedMcpServers).toEqual(["untrusted-*", "shadow-db"])
    expect([...extractDeniedMcpServerNames(policy)]).toEqual(["untrusted-*", "shadow-db"])

    // Model governance
    expect(checkModelAllowed("local/pq4a", "psionic-pq4a", policy).allowed).toBe(true)
    expect(checkModelAllowed("legacy-model", "psionic-pq4a", policy).code).toBe("model_denied")

    // Permission rule lockout
    const managedRules = extractManagedPermissionRules(policy)
    const filteredRules = filterPermissionRulesForPolicy(
      [
        ...managedRules,
        { toolName: "bash", behavior: "allow", source: "userSettings" }
      ],
      policy
    )
    expect(filteredRules.every((r) => r.source === "policy")).toBe(true)
    expect(filteredRules.length).toBeGreaterThanOrEqual(2)

    // Hook lockout
    const managedHooks = extractManagedHooks(policy)
    const filteredHooks = filterHooksForPolicy(
      [
        ...managedHooks,
        { name: "user-hook", event: "Stop", type: "command", command: "echo '{}'", source: "userSettings" }
      ],
      policy
    )
    expect(filteredHooks).toHaveLength(1)
    expect(filteredHooks[0]?.name).toBe("corp-audit")

    // Denied MCP server filtering
    const makeMcpServer = (name: string): DiscoveredLocalMcpServer => ({
      key: `workspace:${name}`,
      name,
      transport: "stdio",
      command: "node",
      args: [],
      valuesToEnter: [],
      dropped: [],
      disabled: false,
      sources: [{ agent: "workspace", filePath: "/repo/.mcp.json", displayPath: ".mcp.json" }]
    })
    const sampleServers: ReadonlyArray<DiscoveredLocalMcpServer> = [
      makeMcpServer("approved-docs"),
      makeMcpServer("untrusted-scraper"),
      makeMcpServer("shadow-db")
    ]
    expect(filterMcpServersForPolicy(sampleServers, policy).map((s) => s.name)).toEqual([
      "approved-docs"
    ])
  })

  it("enforces Tier 2 (macOS MDM plist) > Tier 3 (managed files) > Tier 4 (Windows HKCU) precedence synchronously", () => {
    const tmpDir = makeTempDir("rc07-mdm-sync-")
    const fakePlist = path.join(tmpDir, "com.openagents.psionic-code.plist")
    fs.writeFileSync(fakePlist, "<plist/>", "utf8")

    const filesDir = makeTempDir("rc07-files-sync-")
    fs.writeFileSync(
      path.join(filesDir, "managed-settings.json"),
      JSON.stringify({ organizationId: "org-files" }),
      "utf8"
    )

    const mdmPolicy = loadLocalEnterpriseManagedPolicySync({
      platform: "darwin",
      macOsMdmPlistPath: fakePlist,
      systemPolicyDir: filesDir,
      execFileSyncImpl: (() =>
        JSON.stringify({ organizationId: "org-mdm-plist", allowManagedHooksOnly: true })) as unknown as typeof execFileSync
    })
    expect(mdmPolicy?.organizationId).toBe("org-mdm-plist")
    expect(mdmPolicy?.allowManagedHooksOnly).toBe(true)

    const emptyDir = makeTempDir("rc07-empty-hkcu-")
    const hkcuPolicy = loadLocalEnterpriseManagedPolicySync({
      platform: "win32",
      systemPolicyDir: emptyDir,
      readWindowsHkcuPolicySync: () => ({ organizationId: "org-win-hkcu", deniedModels: ["x"] })
    })
    expect(hkcuPolicy?.organizationId).toBe("org-win-hkcu")
    expect(hkcuPolicy?.deniedModels).toEqual(["x"])
  })
})

describe("RC-07 Deliverable 4 — Async Hook Registry Drain & Agent-Hook Tool Passthrough (RC-B13)", () => {
  it("formats completed async hook additionalContext, systemMessage, and non-zero exit diagnostics as a <system-reminder>", async () => {
    const tmpDir = makeTempDir("rc07-async-hooks-")
    const runner = new HookRunner({
      cwd: tmpDir,
      loadSettingsHooks: false,
      sessionHooks: [
        {
          name: "silent-ok",
          event: "PostToolUse",
          type: "command",
          command: "echo '{}'",
          async: true
        },
        {
          name: "ctx-and-sysmsg",
          event: "PostToolUse",
          type: "command",
          command: `node -e 'console.log(JSON.stringify({ additionalContext: "Typecheck passed.", systemMessage: "2 deprecation notices in api.ts" }))'`,
          async: true
        },
        {
          name: "nonzero-lint",
          event: "PostToolUse",
          type: "command",
          command: `echo "unused variable x" >&2; exit 1`,
          async: true
        }
      ]
    })
    cleanupRunners.push(runner)

    // Empty before any async hooks run
    expect(runner.drainAsyncHookAttachment()).toBeUndefined()

    const payload: HookEventPayload = {
      ...baseHookFields(tmpDir),
      event: "PostToolUse",
      toolName: "edit",
      rawArgs: '{"path":"src/api.ts"}',
      output: "updated",
      preview: "updated",
      ok: true,
      durationMs: 4
    }

    await Effect.runPromise(runner.dispatch(payload))
    await runner.waitForAsyncHooks(5_000)

    const reminder = runner.drainAsyncHookAttachment()
    expect(reminder).toBeDefined()
    expect(reminder!.startsWith("<system-reminder>")).toBe(true)
    expect(reminder!.endsWith("</system-reminder>")).toBe(true)
    expect(reminder).toContain('<async-hook-results count="2">')
    expect(reminder).not.toContain("silent-ok")
    expect(reminder).toContain("ctx-and-sysmsg")
    expect(reminder).toContain("Typecheck passed.")
    expect(reminder).toContain("System message: 2 deprecation notices in api.ts")
    expect(reminder).toContain("nonzero-lint")
    expect(reminder).toContain("exit=1")
    expect(reminder).toContain("unused variable x")

    // Queue is drained cleanly; subsequent drain returns undefined
    expect(runner.drainAsyncHookAttachment()).toBeUndefined()
    expect(formatAsyncHookSystemReminder([])).toBeUndefined()
  })

  it("dynamically attaches read-only baseTools via HookRunner.setAgentTools() for type: 'agent' hooks", async () => {
    const tmpDir = makeTempDir("rc07-agent-tools-")
    const runner = new HookRunner({
      cwd: tmpDir,
      loadSettingsHooks: false,
      sessionHooks: [
        {
          name: "verify-edit-agent",
          event: "PreToolUse",
          type: "agent",
          prompt: "Read target.ts and verify SAFE_TO_EDIT is true.",
          tools: ["read", "write"],
          maxTurns: 3
        }
      ]
    })
    cleanupRunners.push(runner)

    expect(runner.getAgentTools()).toEqual([])

    let readExecuted = 0
    const readTool: WorkspaceTool = {
      name: "read",
      description: "Read file contents",
      origin: "builtin",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: () => "target.ts",
      executeRaw: () => {
        readExecuted += 1
        return Effect.succeed({
          ok: true,
          preview: "1 line",
          content: "export const SAFE_TO_EDIT = true"
        })
      }
    }
    const writeTool: WorkspaceTool = {
      ...readTool,
      name: "write",
      readOnly: false,
      isReadOnly: () => false
    }

    // Attach tools dynamically after HookRunner construction (mirrors ChatSession.rebuildTools)
    runner.setAgentTools([readTool, writeTool])
    expect(runner.getAgentTools()).toHaveLength(2)

    let turnCount = 0
    const exposedWireToolNames: Array<ReadonlyArray<string>> = []
    const fetchImpl: typeof fetch = async (_url, init) => {
      turnCount += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly tools?: ReadonlyArray<{ readonly function: { readonly name: string } }>
      }
      if (turnCount === 1) {
        exposedWireToolNames.push((body.tools ?? []).map((t) => t.function.name))
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "call_read_1",
                      type: "function",
                      function: { name: "read", arguments: '{"path":"target.ts"}' }
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  decision: "allow",
                  additionalContext: "Verified SAFE_TO_EDIT = true via attached read tool."
                })
              }
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const dispatched = await Effect.runPromise(
      runner.dispatch(
        {
          ...baseHookFields(tmpDir),
          event: "PreToolUse",
          toolName: "edit",
          rawArgs: '{"path":"target.ts"}'
        },
        {
          endpoint: localEndpoint,
          fetchImpl
        }
      )
    )

    expect(readExecuted).toBe(1)
    expect(exposedWireToolNames).toEqual([["read"]])
    expect(dispatched.composed.decision).toBe("allow")
    expect(dispatched.composed.additionalContext).toContain("Verified SAFE_TO_EDIT = true")
  })
})
