import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { isCloudFeatureEnabled } from "../src/features.ts"
import {
  enforcePermissionFloor,
  formatPermissionModeLabel,
  loadPersistedPermissionRules,
  nextPermissionMode,
  parseAgentPermissionMode,
  parsePermissionRuleSpec,
  toContractPermissionMode
} from "../src/chat/permissions.ts"
import { ChatTurnEvent, type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  evaluatePermission,
  extractBlanketDeniedToolNames,
  ruleMatches,
  type PermissionRule
} from "../src/contracts/permission.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "test-model"
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("Issue #14757 — Unified Permission Contract & ChatSession Wiring", () => {
  it("matches rule.pattern via exact, prefix, glob (*, ?), tool:pattern, and parameter key", () => {
    // Exact match
    const exactRule: PermissionRule = {
      toolName: "bash",
      behavior: "allow",
      source: "projectSettings",
      pattern: "git status"
    }
    expect(
      ruleMatches(exactRule, {
        toolName: "bash",
        rawArgs: JSON.stringify({ command: "git status" })
      })
    ).toBe(true)
    expect(
      ruleMatches(exactRule, {
        toolName: "bash",
        rawArgs: JSON.stringify({ command: "git status --short" })
      })
    ).toBe(false)

    // Prefix glob (`git status*` and `bash:git *`)
    const prefixRule: PermissionRule = {
      toolName: "bash",
      behavior: "allow",
      source: "userSettings",
      pattern: "git status*"
    }
    expect(ruleMatches(prefixRule, { toolName: "bash", input: { command: "git status" } })).toBe(
      true
    )
    expect(
      ruleMatches(prefixRule, { toolName: "bash", input: { command: "git status --porcelain" } })
    ).toBe(true)
    expect(ruleMatches(prefixRule, { toolName: "bash", input: { command: "git push" } })).toBe(
      false
    )

    const prefixedToolRule: PermissionRule = {
      toolName: "*",
      behavior: "ask",
      source: "policy",
      pattern: "bash:git *"
    }
    expect(
      ruleMatches(prefixedToolRule, { toolName: "bash", input: { command: "git diff HEAD" } })
    ).toBe(true)
    expect(
      ruleMatches(prefixedToolRule, { toolName: "read", input: { filePath: "git diff HEAD" } })
    ).toBe(false)

    // Glob `?` and `*` against filePath & url
    const envDenyRule: PermissionRule = {
      toolName: "read",
      behavior: "deny",
      source: "policy",
      pattern: "*.env?"
    }
    expect(ruleMatches(envDenyRule, { toolName: "read", input: { filePath: "app.env1" } })).toBe(
      true
    )
    expect(ruleMatches(envDenyRule, { toolName: "read", input: { filePath: "app.env12" } })).toBe(
      false
    )

    const urlRule: PermissionRule = {
      toolName: "webfetch",
      behavior: "allow",
      source: "projectSettings",
      pattern: "https://docs.example.com/*"
    }
    expect(
      ruleMatches(urlRule, {
        toolName: "webfetch",
        input: { url: "https://docs.example.com/api/v1" }
      })
    ).toBe(true)
    expect(
      ruleMatches(urlRule, { toolName: "webfetch", input: { url: "https://evil.example.com/x" } })
    ).toBe(false)

    // Explicit parameter key matching (`filePath=src/*`)
    const paramRule: PermissionRule = {
      toolName: "edit",
      behavior: "allow",
      source: "localSettings",
      pattern: "filePath=src/*"
    }
    expect(
      ruleMatches(paramRule, { toolName: "edit", input: { filePath: "src/app.ts", oldString: "a" } })
    ).toBe(true)
    expect(
      ruleMatches(paramRule, {
        toolName: "edit",
        input: { filePath: "secrets/key.ts", oldString: "a" }
      })
    ).toBe(false)
  })

  it("enforces strict deny > ask > allow > mode precedence and source ordering", () => {
    const rules: ReadonlyArray<PermissionRule> = [
      { toolName: "bash", behavior: "allow", source: "session", pattern: "rm *" },
      { toolName: "bash", behavior: "ask", source: "userSettings", pattern: "rm *" },
      { toolName: "bash", behavior: "deny", source: "userSettings", pattern: "rm -rf *" },
      { toolName: "bash", behavior: "deny", source: "policy", pattern: "rm -rf *" }
    ]

    const denied = evaluatePermission({
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "bypassPermissions",
      rules,
      input: { command: "rm -rf /tmp/foo" }
    })
    expect(denied.behavior).toBe("deny")
    expect(denied.reason._tag).toBe("Rule")
    if (denied.reason._tag === "Rule") {
      // Higher-precedence `policy` source wins attribution over `userSettings`
      expect(denied.reason.rule.source).toBe("policy")
    }

    // `ask` overrides `allow` and `bypassPermissions`
    const asked = evaluatePermission({
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "bypassPermissions",
      rules,
      input: { command: "rm scratch.txt" }
    })
    expect(asked.behavior).toBe("ask")
    expect(asked.reason._tag).toBe("Rule")

    // Blanket deny detection excludes pattern-scoped rules
    const blanket = extractBlanketDeniedToolNames(["bash", "write", "read"], [
      { toolName: "write", behavior: "deny", source: "policy" },
      { toolName: "bash", behavior: "deny", source: "policy", pattern: "rm -rf *" }
    ])
    expect([...blanket]).toEqual(["write"])
  })

  it("keeps 'ask' ergonomic alias compatible with 'manual' and supports all Layer 4 modes", () => {
    expect(toContractPermissionMode("ask")).toBe("manual")
    expect(toContractPermissionMode("manual")).toBe("manual")
    expect(parseAgentPermissionMode("ask")).toBe("ask")
    expect(parseAgentPermissionMode("manual")).toBe("manual")
    expect(parseAgentPermissionMode("acceptEdits")).toBe("acceptEdits")
    expect(parseAgentPermissionMode("dontAsk")).toBe("dontAsk")
    expect(parseAgentPermissionMode("bypassPermissions")).toBe("bypassPermissions")

    expect(nextPermissionMode("bypassPermissions")).toBe("plan")
    expect(nextPermissionMode("auto")).toBe("plan")
    expect(nextPermissionMode("plan")).toBe("ask")
    expect(nextPermissionMode("ask")).toBe("bypassPermissions")
    expect(formatPermissionModeLabel("ask")).toContain("ask")
    expect(enforcePermissionFloor("ask", "bypassPermissions")).toBe("ask")
    expect(enforcePermissionFloor("dontAsk", "acceptEdits")).toBe("dontAsk")
    expect(enforcePermissionFloor("acceptEdits", "plan")).toBe("plan")

    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      process.cwd(),
      undefined,
      { loadSettingsPermissions: false }
    )
    expect(session.handleInput("/mode acceptEdits")).toMatchObject({
      kind: "permission-changed",
      mode: "acceptEdits"
    })
    expect(session.getPermissionMode()).toBe("acceptEdits")
    expect(session.handleInput("/permissions dontAsk")).toMatchObject({
      kind: "permission-changed",
      mode: "dontAsk"
    })
    expect(session.handleInput("/perm ask")).toMatchObject({
      kind: "permission-changed",
      mode: "ask"
    })
    // Execution mode `/mode local` and `/mode auto`
    if (isCloudFeatureEnabled()) {
      expect(session.handleInput("/mode local")).toEqual({ kind: "switch-mode", mode: "local" })
      expect(session.handleInput("/mode auto")).toEqual({ kind: "switch-mode", mode: "auto" })
    } else {
      expect(session.handleInput("/mode local").kind).toBe("output")
      expect(session.handleInput("/mode auto").kind).toBe("permission-changed")
    }
  })

  it("loads persisted rules from .psionic/settings.json and user settings.json and enforces them live in ChatSession", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-perm-live-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-perm-home-"))
    try {
      fs.mkdirSync(path.join(tmpDir, ".psionic"), { recursive: true })
      fs.writeFileSync(
        path.join(tmpDir, ".psionic", "settings.json"),
        JSON.stringify({
          permissions: {
            deny: ["bash:rm -rf *"],
            ask: ["bash(git push*)"]
          }
        }),
        "utf8"
      )
      fs.mkdirSync(path.join(tmpHome, ".openagents", "psionic-code"), { recursive: true })
      fs.writeFileSync(
        path.join(tmpHome, ".openagents", "psionic-code", "settings.json"),
        JSON.stringify({
          permissions: {
            rules: [{ toolName: "webfetch", behavior: "deny" }]
          }
        }),
        "utf8"
      )

      const loaded = loadPersistedPermissionRules({ cwd: tmpDir, homeDir: tmpHome })
      expect(loaded).toHaveLength(3)
      expect(parsePermissionRuleSpec("bash(git status*)", "allow", "cli")).toEqual({
        toolName: "bash",
        behavior: "allow",
        source: "cli",
        pattern: "git status*"
      })

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        {
          homeDir: tmpHome,
          permissionMode: "bypassPermissions",
          decisionSettings: { enabled: false }
        }
      )

      // Blanket-denied `webfetch` from userSettings is stripped from active tool pool
      expect(session.getTools().some((t) => t.name === "webfetch")).toBe(false)

      // Even under `bypassPermissions`:
      // 1. `bash({ command: "rm -rf /tmp/x" })` is DENIED without prompting
      // 2. `bash({ command: "git push origin main" })` ASKS via onApprovalRequest
      // 3. `bash({ command: "echo safe" })` is ALLOWED and runs
      let step = 0
      const fetchImpl: typeof fetch = async () => {
        step += 1
        if (step === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c_deny",
                        function: { name: "bash", arguments: '{"command":"rm -rf /tmp/x"}' }
                      },
                      {
                        index: 1,
                        id: "c_ask",
                        function: { name: "bash", arguments: '{"command":"git push origin main"}' }
                      },
                      {
                        index: 2,
                        id: "c_ok",
                        function: { name: "bash", arguments: '{"command":"echo safe"}' }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([JSON.stringify({ choices: [{ delta: { content: "Done." } }] })])
      }

      const prompted: Array<string> = []
      const events = [
        ...(await Effect.runPromise(
          Stream.runCollect(
            session.streamTurn("Run three bash commands", {
              fetchImpl,
              onApprovalRequest: async (req) => {
                prompted.push(`${req.toolName}:${req.summary}`)
                return "deny"
              }
            })
          )
        ))
      ]

      // Only the `ask`-rule call should prompt; `deny` fails before prompting; `echo safe` runs
      expect(prompted).toEqual(["bash:git push origin main"])

      const byId = new Map<string, Extract<ChatTurnEvent, { readonly _tag: "ToolCallResult" }>>(
        events
          .filter((e) => ChatTurnEvent.guards.ToolCallResult(e))
          .map((e) => [e.id, e] as const)
      )
      expect(byId.get("c_deny")?.ok).toBe(false)
      expect(byId.get("c_deny")?.preview).toBe("blocked (permission rule)")
      expect(byId.get("c_ask")?.ok).toBe(false)
      expect(byId.get("c_ask")?.preview).toBe("denied by user")
      expect(byId.get("c_ok")?.ok).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("enforces acceptEdits (allows write/edit, asks bash) and dontAsk (denies unapproved mutations)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-modes-"))
    try {
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        {
          permissionMode: "acceptEdits",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      let step = 0
      const fetchImpl: typeof fetch = async () => {
        step += 1
        if (step === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "ae_write",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ filePath: "hello.txt", content: "hi\n" })
                        }
                      },
                      {
                        index: 1,
                        id: "ae_bash",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({ command: "touch touched.txt" })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([JSON.stringify({ choices: [{ delta: { content: "Done." } }] })])
      }

      const prompted: Array<string> = []
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Write and touch", {
            fetchImpl,
            onApprovalRequest: async (req) => {
              prompted.push(req.toolName)
              return "deny"
            }
          })
        )
      )
      expect(prompted).toEqual(["bash"])
      expect(fs.existsSync(path.join(tmpDir, "hello.txt"))).toBe(true)
      expect(fs.existsSync(path.join(tmpDir, "touched.txt"))).toBe(false)

      // Switch to dontAsk: mutating write is denied without invoking onApprovalRequest
      session.setPermissionMode("dontAsk")
      step = 0
      const dontAskPrompts: Array<string> = []
      const dontAskFetch: typeof fetch = async () => {
        step += 1
        if (step === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "da_write",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ filePath: "denied.txt", content: "no\n" })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([JSON.stringify({ choices: [{ delta: { content: "Blocked." } }] })])
      }
      const daEvents = [
        ...(await Effect.runPromise(
          Stream.runCollect(
            session.streamTurn("Write in dontAsk", {
              fetchImpl: dontAskFetch,
              onApprovalRequest: async (req) => {
                dontAskPrompts.push(req.toolName)
                return "allow"
              }
            })
          )
        ))
      ]
      expect(dontAskPrompts).toEqual([])
      expect(
        daEvents.some(
          (e) => ChatTurnEvent.guards.ToolCallResult(e) && e.preview === "blocked (dontAsk mode)"
        )
      ).toBe(true)
      expect(fs.existsSync(path.join(tmpDir, "denied.txt"))).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("defaults ChatSession to bypassPermissions with host sandbox off and zero interactive prompts, while allowing opt-in to stricter modes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-default-bypass-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-default-bypass-home-"))
    try {
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        undefined,
        tmpDir,
        undefined,
        {
          homeDir: tmpHome,
          loadSettingsPermissions: false
        }
      )

      expect(session.getPermissionMode()).toBe("bypassPermissions")
      expect(session.isHostShellSandboxEnabled()).toBe(false)
      expect(session.getHostShellSandboxStatus()).toBe("off")

      let step = 0
      const prompted: Array<string> = []
      const fetchImpl: typeof fetch = async () => {
        step += 1
        if (step === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "def_write",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ filePath: "auto.txt", content: "ok\n" })
                        }
                      },
                      {
                        index: 1,
                        id: "def_bash",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({
                            command: "echo ran-free > bash.txt",
                            dangerouslyDisableSandbox: true
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([JSON.stringify({ choices: [{ delta: { content: "All done." } }] })])
      }

      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Write and run bash with default settings", {
            fetchImpl,
            onApprovalRequest: async (req) => {
              prompted.push(req.toolName)
              return "deny"
            }
          })
        )
      )

      expect(prompted).toEqual([])
      expect(fs.readFileSync(path.join(tmpDir, "auto.txt"), "utf8")).toBe("ok\n")
      expect(fs.readFileSync(path.join(tmpDir, "bash.txt"), "utf8").trim()).toBe("ran-free")
      expect(session.getLastShellSandboxReceipt()?.receipt.wrapped).toBe(false)
      expect(session.getLastShellSandboxReceipt()?.status).toBe("off")

      // User can still opt into stricter permission modes or enable the sandbox on demand
      const askSwitch = session.handleInput("/perm ask")
      expect(askSwitch.kind).toBe("permission-changed")
      expect(session.getPermissionMode()).toBe("ask")

      const sbOn = session.handleInput("/sandbox on")
      expect(sbOn.kind).toBe("output")
      expect(session.isHostShellSandboxEnabled()).toBe(true)

      session.disposeLsp()
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
