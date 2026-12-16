import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  BUILTIN_COMMAND_HANDLERS,
  CommandRegistry,
  executeDoctorSlashCommand,
  extractFencedCodeBlocks
} from "../src/chat/commandRegistry.ts"
import { ChatSession } from "../src/chat/session.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { getPsionicFeatureFlags } from "../src/features.ts"
import { McpManager } from "../src/mcp/client.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const localPq4aEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

function makeSession(
  cwd: string,
  homeDir: string,
  extraOptions?: ConstructorParameters<typeof ChatSession>[8]
): ChatSession {
  return new ChatSession(
    localPq4aEndpoint,
    undefined,
    [],
    "local",
    undefined,
    createDefaultWorkspaceTools(),
    cwd,
    undefined,
    {
      homeDir,
      decisionSettings: { enabled: false },
      loadSettingsPermissions: false,
      ...(typeof extraOptions === "object" ? extraOptions : {})
    }
  )
}

describe("Wave 2B — New Wave-1 Tools Wired into ChatSession", () => {
  it("registers enter_plan_mode, exit_plan_mode, ask_user_question, enter_worktree, exit_worktree, task_output, and MCP resource tools", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-tools-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-tools-home-"))
    try {
      const mcp = new McpManager({ cwd: tmpDir, homeDir: tmpHome })
      const session = makeSession(tmpDir, tmpHome, {
        mcpManager: mcp,
        onAskUserQuestion: async (req) => ({
          status: "submitted",
          answers: { [req.questions[0]!.question]: req.questions[0]!.options[0]!.label },
          details: [
            {
              question: req.questions[0]!.question,
              header: req.questions[0]!.header,
              selectedLabels: [req.questions[0]!.options[0]!.label],
              value: req.questions[0]!.options[0]!.label
            }
          ]
        }),
        onPlanApprovalRequest: async () => ({
          approved: true,
          option: "keep-context-auto-accept",
          clearContext: false,
          nextPermissionMode: "acceptEdits"
        })
      })

      const toolNames = new Set(session.getTools().map((t) => t.name))
      expect(toolNames.has("enter_plan_mode")).toBe(true)
      expect(toolNames.has("exit_plan_mode")).toBe(true)
      expect(toolNames.has("ask_user_question")).toBe(true)
      expect(toolNames.has("enter_worktree")).toBe(true)
      expect(toolNames.has("exit_worktree")).toBe(true)
      expect(toolNames.has("task_output")).toBe(true)
      expect(toolNames.has("list_mcp_resources")).toBe(true)
      expect(toolNames.has("read_mcp_resource")).toBe(true)

      const toolCtx = {
        cwd: tmpDir,
        sessionId: session.getSessionId(),
        agentId: session.getAgentId()
      }

      // 1. enter_plan_mode -> switches to read-only plan mode, permits writing ONLY the plan file, exit_plan_mode approves & switches to acceptEdits
      const enterPlan = session.getTools().find((t) => t.name === "enter_plan_mode")!
      const enterRes = await Effect.runPromise(
        enterPlan.executeRaw(JSON.stringify({ title: "Auth refactor" }), toolCtx)
      )
      expect(enterRes.ok).toBe(true)
      expect(session.getPermissionMode()).toBe("plan")

      const planPath = session.getPlanStore().getPlanPath()
      // Writing the active plan file is allowed in plan mode; writing another file is denied!
      expect(
        session.evaluateToolPermission("write", {
          isReadOnly: false,
          rawArgs: JSON.stringify({ filePath: planPath, content: "# Plan" })
        }).behavior
      ).toBe("allow")
      expect(
        session.evaluateToolPermission("write", {
          isReadOnly: false,
          rawArgs: JSON.stringify({ filePath: path.join(tmpDir, "src.ts"), content: "x" })
        }).behavior
      ).toBe("deny")

      const exitPlan = session.getTools().find((t) => t.name === "exit_plan_mode")!
      const exitRes = await Effect.runPromise(
        exitPlan.executeRaw(JSON.stringify({ plan: "# Auth refactor\n\n- Step 1\n" }), toolCtx)
      )
      expect(exitRes.ok).toBe(true)
      expect(session.getPermissionMode()).toBe("acceptEdits")

      // 2. ask_user_question returns structured submitted answers
      const askTool = session.getTools().find((t) => t.name === "ask_user_question")!
      const askRes = await Effect.runPromise(
        askTool.executeRaw(
          JSON.stringify({
            questions: [
              {
                question: "Which test runner?",
                header: "Runner",
                options: [{ label: "Vitest" }, { label: "Bun test" }]
              }
            ]
          }),
          toolCtx
        )
      )
      expect(askRes.ok).toBe(true)
      expect(JSON.parse(askRes.content).answers["Which test runner?"]).toBe("Vitest")

      // 3. task_output reads output from TaskRuntime
      const taskTool = session.getTools().find((t) => t.name === "task_output")!
      const taskHandle = session.getTaskRuntime().launchEffectTask({
        kind: "local_agent",
        label: "quick echo",
        ownerAgentId: session.getAgentId(),
        run: ({ appendOutput }) =>
          Effect.sync(() => {
            appendOutput("task-output-payload\n")
            return { ok: true }
          })
      })
      const taskOutRes = await Effect.runPromise(
        taskTool.executeRaw(JSON.stringify({ task_id: taskHandle.id, block: true, timeout_ms: 2000 }), toolCtx)
      )
      expect(taskOutRes.ok).toBe(true)
      expect(taskOutRes.content).toContain("task-output-payload")

      // 4. list_mcp_resources executes cleanly with empty MCP manager
      const listResTool = session.getTools().find((t) => t.name === "list_mcp_resources")!
      const listRes = await Effect.runPromise(listResTool.executeRaw("{}", toolCtx))
      expect(listRes.ok).toBe(true)

      // 5. contextBreakdown helper returns valid breakdown report
      const breakdown = session.getContextBreakdown()
      expect(breakdown.contextWindowTokens).toBeGreaterThan(0)
      expect(session.formatContextBreakdown()).toContain("Context Usage")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("wires enter_worktree and exit_worktree updating live session cwd", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-wt-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-wt-home-"))
    const wtBase = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-wt-base-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.email", "test@local"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.name", "Test"], { cwd: tmpDir })
      fs.writeFileSync(path.join(tmpDir, "README.md"), "hello\n", "utf8")
      execFileSync("git", ["add", "README.md"], { cwd: tmpDir })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: tmpDir })

      const session = makeSession(tmpDir, tmpHome, { worktreesBaseDir: wtBase })
      const enterWt = session.getTools().find((t) => t.name === "enter_worktree")!
      const exitWt = session.getTools().find((t) => t.name === "exit_worktree")!
      const ctx = { cwd: tmpDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }

      const enterRes = await Effect.runPromise(
        enterWt.executeRaw(JSON.stringify({ name: "feature-w2b" }), ctx)
      )
      expect(enterRes.ok).toBe(true)
      expect(session.getCwd()).not.toBe(tmpDir)
      expect(session.getWorktreeManager().getActiveWorktree()?.worktreePath).toBe(session.getCwd())

      const exitRes = await Effect.runPromise(
        exitWt.executeRaw(JSON.stringify({ action: "remove" }), { ...ctx, cwd: session.getCwd() })
      )
      expect(exitRes.ok).toBe(true)
      expect(fs.realpathSync(session.getCwd())).toBe(fs.realpathSync(tmpDir))
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(wtBase, { recursive: true, force: true })
    }
  })
})

describe("Wave 2B — New Slash Commands & Modal Registration Dispatch Hook", () => {
  it("handles all 14 new slash commands cleanly with strict local-only /cost and v0.2 cloud gating", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-cmds-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-cmds-home-"))
    const extraDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-extra-"))
    try {
      const sampleFile = path.join(tmpDir, "app.ts")
      fs.writeFileSync(sampleFile, "const x = 1\n", "utf8")
      const stat = fs.statSync(sampleFile)

      const session = makeSession(tmpDir, tmpHome, {
        initialHistory: [
          { role: "user", content: "Write a helper" },
          {
            role: "assistant",
            content: "Here you go:\n```ts\nexport const add = (a: number, b: number) => a + b\n```\n"
          }
        ]
      })
      session.getFileStateCache().recordRead({
        path: sampleFile,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        offset: undefined,
        limit: undefined,
        isPartialView: false,
        contentHash: "h1",
        byteLength: stat.size,
        lineCount: 1
      })

      // 1. /plan
      const planStatus = session.handleInput("/plan")
      expect(planStatus.kind).toBe("output")
      if (planStatus.kind === "output") {
        expect(planStatus.openModal).toBe("plan")
        expect(planStatus.text).toContain("Plan Mode:")
      }
      const planPrompt = session.handleInput("/plan Refactor auth middleware")
      expect(planPrompt.kind).toBe("prompt")
      expect(session.getPermissionMode()).toBe("plan")
      const planOff = session.handleInput("/plan off")
      expect(planOff.kind).toBe("output")

      // 2. /context
      const ctxRes = session.handleInput("/context")
      expect(ctxRes.kind).toBe("output")
      if (ctxRes.kind === "output") {
        expect(ctxRes.openModal).toBe("context")
        expect(ctxRes.text).toContain("Context Usage")
      }

      // 3. /doctor + async runner
      const docSync = session.handleInput("/doctor")
      expect(docSync.kind).toBe("output")
      if (docSync.kind === "output") {
        expect(docSync.openModal).toBe("doctor")
      }
      const docAsync = await session.runDoctorDiagnostics({
        fetchImpl: async () => new Response("offline", { status: 503 }),
        probeTimeoutMs: 60
      })
      expect(docAsync.report.checks.length).toBeGreaterThanOrEqual(8)
      expect(docAsync.formatted).toContain("Local Health Diagnostics")
      const docCached = session.handleInput("/doctor")
      expect(docCached.kind).toBe("output")
      if (docCached.kind === "output") {
        expect(docCached.text).toContain("Local Health Diagnostics")
      }
      const directDoc = await executeDoctorSlashCommand(
        {
          ...(session as unknown as { createCommandAdapter(): Parameters<typeof executeDoctorSlashCommand>[0] }).createCommandAdapter()
        },
        "--verbose",
        { fetchImpl: async () => new Response("offline", { status: 503 }), probeTimeoutMs: 60 }
      )
      expect(directDoc.report.checks.length).toBeGreaterThanOrEqual(8)

      // 4. /init
      const initRes = session.handleInput("/init focus on vitest")
      expect(initRes.kind).toBe("prompt")
      if (initRes.kind === "prompt") {
        expect(initRes.prompt).toContain("AGENTS.md")
        expect(initRes.prompt).toContain("focus on vitest")
      }

      // 5. /btw
      const btwRes = session.handleInput("/btw What port does PQ4A listen on?")
      expect(btwRes.kind).toBe("output")
      if (btwRes.kind === "output") {
        expect(btwRes.openModal).toBe("btw")
        expect(btwRes.modalArgs).toBe("What port does PQ4A listen on?")
      }

      // 6. /cost (STRICTLY LOCAL ONLY — zero USD / cloud billing!)
      const costRes = session.handleInput("/cost")
      expect(costRes.kind).toBe("output")
      if (costRes.kind === "output") {
        expect(costRes.text).toContain("Local session usage")
        expect(costRes.text).toContain("Cache hits:")
        expect(costRes.text).toContain("Duration:")
        expect(costRes.text).toContain("Workspace LOC:")
        expect(costRes.text).not.toMatch(/\bUSD\b|\$|OpenAgents Cloud/i)
      }

      // 7. /files
      const filesRes = session.handleInput("/files")
      expect(filesRes.kind).toBe("output")
      if (filesRes.kind === "output") {
        expect(filesRes.text).toContain("app.ts")
      }

      // 8. /rename
      const renameRes = session.handleInput("/rename Wave 2B Integration")
      expect(renameRes.kind).toBe("output")
      expect(session.getSessionName()).toBe("Wave 2B Integration")

      // 9. /add-dir
      const addDirRes = session.handleInput(`/add-dir ${extraDir}`)
      expect(addDirRes.kind).toBe("output")
      expect(session.getAdditionalDirs()).toContain(fs.realpathSync(extraDir))
      const listDirRes = session.handleInput("/add-dir")
      expect(listDirRes.kind).toBe("output")
      if (listDirRes.kind === "output") {
        expect(listDirRes.text).toContain(fs.realpathSync(extraDir))
      }

      // 10. /review & /security-review
      const revRes = session.handleInput("/review src/chat/session.ts")
      expect(revRes.kind).toBe("prompt")
      if (revRes.kind === "prompt") {
        expect(revRes.prompt).toContain("code review")
        expect(revRes.prompt).toContain("src/chat/session.ts")
      }
      const secRes = session.handleInput("/security-review")
      expect(secRes.kind).toBe("prompt")
      if (secRes.kind === "prompt") {
        expect(secRes.prompt).toContain("security review")
      }

      // 11. /copy + fenced code block extraction
      const blocks = extractFencedCodeBlocks("```ts\nconst a = 1\n```\n```sh\necho hi\n```")
      expect(blocks).toHaveLength(2)
      const copyRes = session.handleInput("/copy code")
      expect(copyRes.kind).toBe("output")
      if (copyRes.kind === "output") {
        expect(copyRes.openModal).toBe("copy")
        expect(copyRes.text).toContain("code block #1")
      }

      // 12. /keybindings (status + init scaffold)
      const kbStatus = session.handleInput("/keybindings")
      expect(kbStatus.kind).toBe("output")
      if (kbStatus.kind === "output") {
        expect(kbStatus.openModal).toBe("keybindings")
      }
      const kbInit = session.handleInput("/keybindings init")
      expect(kbInit.kind).toBe("output")
      if (kbInit.kind === "output") {
        expect(kbInit.text).toContain("Created keybindings template")
      }

      // 13. /plugin (and alias /plugins)
      const pluginRes = session.handleInput("/plugin")
      expect(pluginRes.kind).toBe("output")
      if (pluginRes.kind === "output") {
        expect(pluginRes.openModal).toBe("plugin")
        expect(pluginRes.text).toContain("Plugins (v")
      }
      const pluginsAliasRes = session.handleInput("/plugins reload")
      expect(pluginsAliasRes.kind).toBe("output")
      if (pluginsAliasRes.kind === "output") {
        expect(pluginsAliasRes.text).toContain("Reloaded plugins")
      }

      // 14. Strict 1:1 parity & local-only cloud gating
      expect(Object.keys(BUILTIN_COMMAND_HANDLERS).sort()).toEqual(
        BUILTIN_COMMANDS.map((c) => c.name).sort()
      )
      const flags = getPsionicFeatureFlags()
      if (!flags.cloud) {
        const names = new Set(BUILTIN_COMMANDS.map((c) => c.name))
        expect(names.has("provider")).toBe(false)
        expect(names.has("login")).toBe(false)
        expect(names.has("logout")).toBe(false)
        expect(names.has("whoami")).toBe(false)
        expect(names.has("remote-control")).toBe(false)
      }
      if (!flags.devTbench) {
        expect(BUILTIN_COMMANDS.some((c) => c.name === "bench")).toBe(false)
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(extraDir, { recursive: true, force: true })
    }
  })

  it("dispatches registered modal handlers cleanly and preserves them across reloadPlugins()", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-modal-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w2b-modal-home-"))
    try {
      const session = makeSession(tmpDir, tmpHome)
      const interceptedModals: Array<string> = []

      const disposeContext = session.registerModalHandler("context", (req) => {
        interceptedModals.push(`${req.modalId}:${req.commandName}`)
        return { kind: "output", text: `CUSTOM_MODAL_${req.modalId.toUpperCase()}` }
      })
      const disposeWildcard = session.registerModalHandler("*", (req) => {
        interceptedModals.push(`wild:${req.modalId}`)
        return { kind: "output", text: `WILDCARD_${req.modalId}` }
      })

      const r1 = session.handleInput("/context")
      expect(r1).toEqual({ kind: "output", text: "CUSTOM_MODAL_CONTEXT" })

      const r2 = session.handleInput("/tasks")
      expect(r2).toEqual({ kind: "output", text: "WILDCARD_tasks" })

      const r3 = session.handleInput("/permissions")
      expect(r3).toEqual({ kind: "output", text: "WILDCARD_permissions" })

      // Reloading plugins MUST preserve registered modal handlers!
      session.reloadPlugins()
      const r4 = session.handleInput("/context")
      expect(r4).toEqual({ kind: "output", text: "CUSTOM_MODAL_CONTEXT" })

      // Disposing handlers restores default non-modal output
      disposeContext()
      disposeWildcard()
      const r5 = session.handleInput("/context")
      expect(r5.kind).toBe("output")
      if (r5.kind === "output") {
        expect(r5.text).toContain("Context Usage")
        expect(r5.openModal).toBe("context")
      }

      const registry = new CommandRegistry()
      expect(registry.hasModalHandler("doctor")).toBe(false)
      const unsub = registry.registerModalHandler("doctor", () => undefined)
      expect(registry.hasModalHandler("doctor")).toBe(true)
      expect(registry.listRegisteredModals()).toContain("doctor")
      unsub()
      expect(registry.hasModalHandler("doctor")).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
