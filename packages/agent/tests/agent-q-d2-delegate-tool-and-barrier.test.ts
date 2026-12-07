// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Wave D2 delegate_agent tool, Qwen4XmlToolDfa grammar, Snapshot B continuity & waitForIdleTree tests)
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  CANONICAL_Q_PLUGINS,
  CANONICAL_Q_PROFILES,
  DELEGATE_AGENT_TOOL_NAME,
  OpenAgentsEngine,
  QClassEModuleRegistry,
  QSovereignDelegateOrchestrator,
  Qwen4XmlToolDfa,
  compileQwen4XmlToolsGbnf,
  type EngineSubagentDetail,
  type ExternalSubagentAdapter,
  type QExternalCodingDelegateTarget
} from "../src/index.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const mkGitWorkspace = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  fs.mkdirSync(path.join(dir, "src"), { recursive: true })
  fs.writeFileSync(path.join(dir, "src", "feature.mjs"), "export const flag = false;\n", "utf8")
  fs.writeFileSync(
    path.join(dir, "check.mjs"),
    "import { flag } from './src/feature.mjs'; if (!flag) process.exit(1); console.log('GREEN');\n",
    "utf8"
  )
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "d2@openagents.local"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Wave D2"], { cwd: dir })
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-qm", "init"], { cwd: dir })
  return dir
}

const createScriptedQwen4Server = async (
  scriptedSteps: ReadonlyArray<string>
): Promise<{
  readonly baseUrl: string
  readonly capturedBodies: Array<Record<string, unknown>>
  readonly close: () => Promise<void>
}> => {
  const capturedBodies: Array<Record<string, unknown>> = []
  let idx = 0
  const srv = http.createServer((req, res) => {
    if (req.url?.includes("/prefix-prewarm") || req.url?.includes("/workspace-context")) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    let raw = ""
    req.on("data", (c) => {
      raw += String(c)
    })
    req.on("end", () => {
      try {
        capturedBodies.push(JSON.parse(raw) as Record<string, unknown>)
      } catch {
        // ignore
      }
      const reply = scriptedSteps[idx] ?? "Done."
      idx += 1
      res.writeHead(200, { "content-type": "text/event-stream" })
      const chunk = {
        id: `chatcmpl_d2_${idx}`,
        object: "chat.completion.chunk",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: reply },
            finish_reason: "stop"
          }
        ],
        usage: { prompt_tokens: 300, completion_tokens: 32, total_tokens: 332 }
      }
      res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      res.write("data: [DONE]\n\n")
      res.end()
    })
  })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const port = (srv.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    capturedBodies,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve()))
  }
}

describe("Wave D2 (#14405) — Agent Q delegate_agent Tool, Qwen4XmlToolDfa Grammar, Snapshot B Continuity & waitForIdleTree", () => {
  it("compiles delegate_agent in Qwen4XmlToolDfa + GBNF with 0 UNKNOWN_TOOL and keeps all 6 Q profiles < 5,000 Tier-1 tokens", () => {
    const sovereignDesc = CANONICAL_Q_PLUGINS.find((p) => p.id === "q.delegate.sovereign")
    expect(sovereignDesc).toBeDefined()
    expect(sovereignDesc?.offeredTools).toContain("delegate_agent")
    expect(sovereignDesc?.defaultEnabled).toBe(false)

    const byId = new Map(CANONICAL_Q_PLUGINS.map((p) => [p.id, p]))
    for (const [, profile] of CANONICAL_Q_PROFILES) {
      const totalWithOptIn = [...profile.enabledPluginIds, "q.delegate.sovereign"].reduce(
        (sum, id) => sum + (byId.get(id)?.tokenBudget ?? 0),
        0
      )
      expect(totalWithOptIn).toBeLessThan(5_000)
    }

    const openAiTools = [
      {
        type: "function",
        function: {
          name: DELEGATE_AGENT_TOOL_NAME,
          description: "Delegate coding subtask",
          parameters: {
            type: "object",
            properties: {
              target: { type: "string", enum: ["antigravity", "claude"] },
              description: { type: "string" },
              prompt: { type: "string" },
              mode: { type: "string", enum: ["read_only", "worktree_patch", "in_place"] },
              verifyCommand: { type: "string" },
              maxBudgetUsd: { type: "number" }
            },
            required: ["target", "description", "prompt"]
          }
        }
      }
    ]

    const gbnf = compileQwen4XmlToolsGbnf(openAiTools)
    expect(gbnf).toContain("delegate_agent")

    const dfa = new Qwen4XmlToolDfa(openAiTools)
    const parsed = dfa.parseStreamContent(
      [
        "Delegating parser fix to Antigravity in an isolated worktree.",
        "<tool_call>",
        "<function=delegate_agent>",
        "<parameter=target>antigravity</parameter>",
        "<parameter=description>Enable feature flag</parameter>",
        "<parameter=prompt>Update src/feature.mjs so flag = true</parameter>",
        "<parameter=mode>worktree_patch</parameter>",
        "<parameter=verifyCommand>node check.mjs</parameter>",
        "<parameter=maxBudgetUsd>0.5</parameter>",
        "</function>",
        "</tool_call>"
      ].join("\n")
    )
    expect(parsed.accepts).toBe(true)
    expect(parsed.syntaxErrorCount).toBe(0)
    expect(parsed.calls).toHaveLength(1)
    expect(parsed.calls[0]?.valid).toBe(true)
    expect(parsed.calls[0]?.violations).toEqual([])
    expect(parsed.calls[0]?.arguments).toEqual({
      target: "antigravity",
      description: "Enable feature flag",
      prompt: "Update src/feature.mjs so flag = true",
      mode: "worktree_patch",
      verifyCommand: "node check.mjs",
      maxBudgetUsd: 0.5
    })
  })

  it(
    "exposes 0 delegate_agent tokens when disabled, preserves Snapshot B prefix (prefixInvalidations === 0) on mid-session toggle, and executes delegate_agent end-to-end",
    { timeout: 30_000 },
    async () => {
    const ws = mkGitWorkspace("oa-d2-snapb-")
    let enabledTargets: ReadonlyArray<QExternalCodingDelegateTarget> = []

    const orchestrator = new QSovereignDelegateOrchestrator({
      classEExecutor: new QClassEModuleRegistry(),
      isDelegateConnected: (t) => enabledTargets.includes(t),
      runDelegateTurn: async (input) => {
        fs.writeFileSync(path.join(input.cwd, "src", "feature.mjs"), "export const flag = true;\n", "utf8")
        return {
          subagentId: "ext_agy_d2_01",
          providerSessionId: "acp_d2_01",
          model: "gemini-3.1-pro-high",
          summaryText: "Enabled flag in src/feature.mjs",
          costUsd: 0
        }
      }
    })

    const mock = await createScriptedQwen4Server([
      // Turn 1 (delegates disabled): simple answer
      "Standing by locally.",
      // Turn 2 (after Antigravity toggled ON mid-session): Agent Q invokes `delegate_agent` directly!
      // `resolveDirectOffloadedTool` self-heals into `call_dynamic_tool` while keeping `event.tools` frozen!
      [
        "<tool_call>",
        "<function=delegate_agent>",
        "<parameter=target>antigravity</parameter>",
        "<parameter=description>Flip flag to true</parameter>",
        "<parameter=prompt>Set flag = true in src/feature.mjs</parameter>",
        "<parameter=mode>worktree_patch</parameter>",
        "<parameter=verifyCommand>node check.mjs</parameter>",
        "</function>",
        "</tool_call>"
      ].join("\n"),
      "Verified and applied Antigravity patch (sub-01)."
    ])

    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: path.join(ws, ".opencode-cfg"),
      sessionsDir: path.join(ws, ".oa-sessions"),
      storesDir: path.join(ws, ".oa-stores"),
      searchDbPath: path.join(ws, ".oa-search", "conversations.db"),
      projectsDir: path.join(ws, ".oa-projects"),
      indexDir: path.join(ws, ".oa-index"),
      databasePath: ":memory:",
      harness: { qStepZeroProbes: false },
      sovereignDelegateOrchestrator: orchestrator,
      getEnabledExternalDelegates: () => enabledTargets,
      agentQ: {
        mode: "psionic-qwen4",
        enablePrefixPrewarm: false,
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl
      }
    })

    try {
      await engine.start()

      // Turn 1: No delegates enabled -> `delegate_agent` MUST NOT appear in `tools`, while `get_dynamic_tools` & `call_dynamic_tool` DO!
      await engine.sendPrompt("Check local readiness.", { model: AGENT_Q_MODEL_OPTION_ID })
      await engine.waitForIdle()

      const req1Tools = (mock.capturedBodies[0]?.["tools"] as ReadonlyArray<{ function?: { name?: string } }>) ?? []
      const req1ToolNames = req1Tools.map((t) => t.function?.name ?? "")
      expect(req1ToolNames).not.toContain("delegate_agent")
      expect(req1ToolNames).toContain("get_dynamic_tools")
      expect(req1ToolNames).toContain("call_dynamic_tool")

      // Toggle Antigravity ON mid-session!
      enabledTargets = ["antigravity"]

      await engine.sendPrompt("Delegate feature.mjs update to @agy.", {
        model: AGENT_Q_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      const diag = engine.getHarnessDiagnostics()
      // Snapshot B continuity: 0 prefix invalidations, tail <context_delta> emitted, and patch landed cleanly!
      expect(diag.prefixInvalidations).toBe(0)
      expect(diag.contextDeltasEmitted).toBeGreaterThanOrEqual(1)

      const req2Tools = (mock.capturedBodies[1]?.["tools"] as ReadonlyArray<{ function?: { name?: string } }>) ?? []
      expect(req2Tools.map((t) => t.function?.name ?? "")).toEqual(req1ToolNames)

      const req2Text = JSON.stringify(mock.capturedBodies[1])
      expect(req2Text).toContain("[External Delegates Updated]")
      expect(fs.readFileSync(path.join(ws, "src", "feature.mjs"), "utf8")).toContain("flag = true")

      const req3Messages =
        (mock.capturedBodies[2]?.["messages"] as ReadonlyArray<{
          readonly role?: string
          readonly content?: unknown
        }>) ?? []
      const toolResultText = req3Messages
        .filter((m) => m.role === "tool")
        .map((m) => String(m.content ?? ""))
        .join("\n")
      expect(toolResultText).toContain('handle="sub-01"')
      expect(toolResultText).toContain('landing="applied_cleanly"')
    } finally {
      await engine.close().catch(() => undefined)
      await mock.close()
    }
  }
  )

  it(
    "awaits ExternalSubagentAdapter.awaitIdle in waitForIdleTree instead of returning prematurely on ext_* IDs",
    { timeout: 30_000 },
    async () => {
    const ws = mkGitWorkspace("oa-d2-idle-")
    const mock = await createScriptedQwen4Server(["Parent turn complete."])

    let extRunning = true
    let awaitedExternal = false
    const extDetail = (): EngineSubagentDetail => ({
      id: "ext_agy_bg_01",
      parentSessionId: "conv_test",
      agent: "antigravity",
      title: "Antigravity Worker",
      description: "Background ACP worker",
      prompt: "Run checks",
      directory: ws,
      status: extRunning ? "running" : "completed",
      startedAtMs: Date.now() - 50,
      endedAtMs: extRunning ? null : Date.now(),
      toolCount: 1,
      currentAction: extRunning ? "Running ACP turn" : "",
      waitingPermission: false,
      reply: extRunning ? "" : "Finished",
      errorText: "",
      runtime: "antigravity-acp",
      activity: []
    })

    const extAdapter: ExternalSubagentAdapter = {
      idPrefix: "ext_agy_",
      listForConversation: () => [extDetail()],
      getDetail: () => extDetail(),
      stop: async () => {
        extRunning = false
        return { ok: true }
      },
      sendMessage: async () => ({ ok: true }),
      awaitIdle: async () => {
        await new Promise<void>((resolve) =>
          setTimeout(() => {
            extRunning = false
            awaitedExternal = true
            resolve()
          }, 80)
        )
      }
    }

    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: path.join(ws, ".opencode-cfg"),
      sessionsDir: path.join(ws, ".oa-sessions"),
      storesDir: path.join(ws, ".oa-stores"),
      searchDbPath: path.join(ws, ".oa-search", "conversations.db"),
      projectsDir: path.join(ws, ".oa-projects"),
      indexDir: path.join(ws, ".oa-index"),
      databasePath: ":memory:",
      harness: { qStepZeroProbes: false },
      externalSubagentAdapters: [extAdapter],
      agentQ: {
        mode: "psionic-qwen4",
        enablePrefixPrewarm: false,
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl
      }
    })

    try {
      await engine.start()
      await engine.sendPrompt("Kick off parent.", { model: AGENT_Q_MODEL_OPTION_ID })
      await engine.waitForIdleTree()

      expect(awaitedExternal).toBe(true)
      expect(extRunning).toBe(false)
    } finally {
      await engine.close().catch(() => undefined)
      await mock.close()
    }
  }
  )
})
