import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { BUILTIN_COMMAND_HANDLERS } from "../src/chat/commandRegistry.ts"
import { ChatSession } from "../src/chat/session.ts"
import { PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from "../src/chat/provider.ts"
import { formatHelp, main as runCliMain, parseCliArgs } from "../src/cli.ts"
import { McpManager } from "../src/mcp/client.ts"
import { readStoredPreferences } from "../src/chat/preferences.ts"
import { createConfigTool, isBlockedSensitiveConfigKey } from "../src/tools/configTool.ts"
import {
  WAVE3_MODAL_IDS,
  computeImeCursorParkPosition,
  createChatAppModalCoordinator,
  createWave3ModalDispatcher,
  resolveEffectiveReducedMotion
} from "../src/tui/chatApp.ts"
import { KeymapDispatcher } from "../src/tui/keymap.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const LOCAL_ENDPOINT = {
  provider: "psionic-pq4a",
  protocol: "openai" as const,
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 4A — CLI plugin, completion & --ide wiring", () => {
  it("parses plugin, completion, and --ide flags cleanly", () => {
    const pluginParsed = parseCliArgs(["plugin", "list", "--json"])
    expect(pluginParsed.mode).toBe("plugin")
    expect(pluginParsed.pluginArgs).toEqual(["list", "--json"])

    const compParsed = parseCliArgs(["completion", "zsh"])
    expect(compParsed.mode).toBe("completion")
    expect(compParsed.completionArgs).toEqual(["zsh"])

    const ideParsed = parseCliArgs(["--ide", "--permission-mode", "plan"])
    expect(ideParsed.mode).toBe("tui")
    expect(ideParsed.ide).toBe(true)
    expect(ideParsed.permissionMode).toBe("plan")
  })

  it("keeps --help free of forbidden v0.2 tokens while documenting plugin, completion & --ide", () => {
    const help = formatHelp()
    expect(help).toContain("plugin")
    expect(help).toContain("completion <bash|zsh|fish>")
    expect(help).toContain("--ide")

    const isCloudProfile =
      typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    if (!isCloudProfile) {
      const forbidden = ["login", "--cloud", "update", "self-hosted-runner", "provider", "tbench"]
      for (const token of forbidden) {
        if (token.startsWith("--")) {
          expect(help.toLowerCase()).not.toContain(token)
        } else {
          expect(new RegExp(`\\b${token}\\b`, "i").test(help)).toBe(false)
        }
      }
    }
  })

  it("executes psionic-code completion bash|zsh|fish and plugin --help through main()", async () => {
    const outChunks: Array<string> = []
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      outChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stdout.write
    try {
      const zshCode = await runCliMain(["completion", "zsh"])
      expect(zshCode).toBe(0)
      expect(outChunks.join("")).toContain("#compdef")

      outChunks.length = 0
      const pluginHelpCode = await runCliMain(["plugin", "--help"])
      expect(pluginHelpCode).toBe(0)
      expect(outChunks.join("")).toContain("psionic-code plugin")
    } finally {
      process.stdout.write = origWrite
    }
  })
})

describe("Wave 4A — Config tool & Wave 3H tools registered in ChatSession", () => {
  it("validates and updates allowlisted preferences while blocking sensitive keys", () => {
    const homeDir = makeTempDir("oa-w4a-cfg-home-")
    const applied: Array<{ readonly key: string; readonly value: unknown }> = []
    const tool = createConfigTool({
      homeDir,
      getAvailableOutputStyles: () => ["default", "concise", "explanatory", "learning"],
      onApplySetting: (key, value) => {
        applied.push({ key, value })
        return { ok: true, value }
      }
    })

    const toolCtx = { cwd: homeDir, sessionId: "w4a-cfg", agentId: "psionic-main" }
    const listRes = Effect.runSync(tool.executeRaw(JSON.stringify({ action: "list" }), toolCtx))
    expect(listRes.ok).toBe(true)
    const listed = JSON.parse(listRes.content) as {
      readonly ok: boolean
      readonly allowedKeys: ReadonlyArray<string>
    }
    expect(listed.ok).toBe(true)
    expect(listed.allowedKeys).toContain("theme")
    expect(listed.allowedKeys).toContain("outputStyle")

    const setRes = Effect.runSync(
      tool.executeRaw(
        JSON.stringify({ action: "set", setting: "reasoningEffort", value: "high", persist: true }),
        toolCtx
      )
    )
    expect(setRes.ok).toBe(true)
    expect(applied).toEqual([{ key: "reasoningEffort", value: "high" }])
    expect(readStoredPreferences(homeDir)?.reasoningEffort).toBe("high")

    for (const badKey of [
      "apiKey",
      "baseUrl",
      "hooks",
      "managedPolicy",
      "bypassPermissions",
      "permissions",
      "secretToken"
    ]) {
      expect(isBlockedSensitiveConfigKey(badKey)).toBe(true)
      const blocked = Effect.runSync(
        tool.executeRaw(JSON.stringify({ action: "set", setting: badKey, value: "evil" }), toolCtx)
      )
      expect(blocked.ok).toBe(false)
      expect(blocked.content).toContain("Refused to access sensitive")
    }
  })

  it("registers Task DAG, synthetic_output, team lifecycle, notebook, and config tools in ChatSession", async () => {
    const cwd = makeTempDir("oa-w4a-sess-cwd-")
    const homeDir = makeTempDir("oa-w4a-sess-home-")
    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      {
        homeDir,
        watchSkills: false,
        jsonSchema: {
          type: "object",
          properties: { status: { type: "string" } },
          required: ["status"]
        }
      }
    )

    try {
      const toolNames = new Set(session.getTools().map((t) => t.name))
      expect(toolNames.has("task_create")).toBe(true)
      expect(toolNames.has("task_update")).toBe(true)
      expect(toolNames.has("task_get")).toBe(true)
      expect(toolNames.has("task_list")).toBe(true)
      expect(toolNames.has("synthetic_output")).toBe(true)
      expect(toolNames.has("team_create")).toBe(true)
      expect(toolNames.has("team_delete")).toBe(true)
      expect(toolNames.has("notebook_read")).toBe(true)
      expect(toolNames.has("notebook_edit")).toBe(true)
      expect(toolNames.has("config")).toBe(true)

      const toolCtx = { cwd, sessionId: "w4a-sess", agentId: "psionic-main" }
      // Exercise task_create + task_list
      const createTask = session.getTools().find((t) => t.name === "task_create")!
      const created = await Effect.runPromise(
        createTask.executeRaw(
          JSON.stringify({ subject: "Wire Wave 4A", description: "Connect Wave 3 leaves" }),
          toolCtx
        )
      )
      expect(created.ok).toBe(true)
      expect(session.getTaskDagStore().list().length).toBe(1)

      // Exercise synthetic_output validation
      const synth = session.getTools().find((t) => t.name === "synthetic_output")!
      const synthBad = await Effect.runPromise(synth.executeRaw(JSON.stringify({}), toolCtx))
      expect(synthBad.ok).toBe(false)
      const synthOk = await Effect.runPromise(
        synth.executeRaw(JSON.stringify({ status: "green" }), toolCtx)
      )
      expect(synthOk.ok).toBe(true)

      // Exercise notebook_read + notebook_edit on a temp .ipynb
      const nbPath = path.join(cwd, "demo.ipynb")
      fs.writeFileSync(
        nbPath,
        JSON.stringify({
          cells: [
            { cell_type: "code", id: "c1", source: ["x = 1\n"], metadata: {}, outputs: [] }
          ],
          metadata: {},
          nbformat: 4,
          nbformat_minor: 5
        }),
        "utf8"
      )
      const nbRead = session.getTools().find((t) => t.name === "notebook_read")!
      const readRes = await Effect.runPromise(
        nbRead.executeRaw(JSON.stringify({ notebook_path: "demo.ipynb" }), toolCtx)
      )
      expect(readRes.ok, readRes.content).toBe(true)
      expect(readRes.content).toContain("x = 1")

      const nbEdit = session.getTools().find((t) => t.name === "notebook_edit")!
      const editRes = await Effect.runPromise(
        nbEdit.executeRaw(
          JSON.stringify({
            notebook_path: "demo.ipynb",
            cell_id: "c1",
            edit_mode: "replace",
            new_source: "x = 42"
          }),
          toolCtx
        )
      )
      expect(editRes.ok, editRes.content).toBe(true)
      expect(fs.readFileSync(nbPath, "utf8")).toContain("x = 42")

      // Exercise config tool live mutation on session
      const cfgTool = session.getTools().find((t) => t.name === "config")!
      const cfgRes = await Effect.runPromise(
        cfgTool.executeRaw(
          JSON.stringify({ action: "set", setting: "outputStyle", value: "learning", persist: false }),
          toolCtx
        )
      )
      expect(cfgRes.ok).toBe(true)
      expect(session.getActiveOutputStyle()).toBe("learning")
    } finally {
      session.close()
    }
  })
})

describe("Wave 4A — Session runtime wiring (bareIsolation, !bash context, bundled skills, output-style)", () => {
  it("appends !bash escape output directly into conversation history via appendBashEscapeContext", () => {
    const cwd = makeTempDir("oa-w4a-bash-")
    const homeDir = makeTempDir("oa-w4a-bash-home-")
    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, watchSkills: false }
    )
    try {
      session.appendBashEscapeContext({
        command: "git status -sb",
        stdout: "## main\n",
        stderr: "",
        exitCode: 0
      })
      const hist = session.getExportHistory()
      expect(hist.length).toBe(1)
      expect(hist[0]?.role).toBe("user")
      expect(hist[0]?.content).toContain("<bash-input>git status -sb</bash-input>")
      expect(hist[0]?.content).toContain("<bash-stdout>## main\n</bash-stdout>")
      expect(hist[0]?.content).toContain("<bash-stderr></bash-stderr>")
    } finally {
      session.close()
    }
  })

  it("exposes all 5 curated bundled skills and honors bareIsolation + appendSystemPrompt + toolsFilter", () => {
    const cwd = makeTempDir("oa-w4a-skills-")
    const homeDir = makeTempDir("oa-w4a-skills-home-")
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "# Workspace Rules\nAlways test.\n", "utf8")

    const normalSession = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      {
        homeDir,
        watchSkills: true,
        appendSystemPrompt: "APPEND_MARKER_W4A",
        apiTimeoutMs: 12_345,
        inlineAgents: {
          auditor: { description: "Security auditor", prompt: "Audit carefully." }
        },
        activeAgent: "auditor"
      }
    )

    try {
      const skillNames = new Set(normalSession.getSkills().map((s) => s.name))
      for (const expected of ["verify", "simplify", "debug", "batch", "loop"]) {
        expect(skillNames.has(expected)).toBe(true)
      }
      expect(normalSession.getApiTimeoutMs()).toBe(12_345)
      expect(normalSession.getActiveAgentProfile()?.name).toBe("auditor")
      const prompt = normalSession.getResolvedSystemPrompt()
      expect(prompt).toContain("APPEND_MARKER_W4A")
      expect(prompt).toContain('<agent_profile name="auditor">')

      const styleRes = normalSession.setOutputStyle("learning")
      expect(styleRes.ok).toBe(true)
      const styledPrompt = normalSession.getResolvedSystemPrompt()
      const boundaryIdx = styledPrompt.indexOf(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
      const styleIdx = styledPrompt.indexOf('<output_style name="learning"')
      expect(boundaryIdx).toBeGreaterThan(-1)
      expect(styleIdx).toBeGreaterThan(boundaryIdx)
    } finally {
      normalSession.close()
    }

    const bareSession = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      {
        homeDir,
        bare: true,
        toolsFilter: ["read", "config"]
      }
    )

    try {
      const iso = bareSession.getBareIsolation()
      expect(iso.enabled).toBe(true)
      expect(iso.skipInstructions).toBe(true)
      expect(iso.skipHooks).toBe(true)
      expect(iso.skipPlugins).toBe(true)
      expect(iso.skipAutoMemory).toBe(true)
      expect(iso.skipLsp).toBe(true)
      expect(bareSession.getWorkspaceInstructionFiles().length).toBe(0)
      expect(bareSession.getTools().map((t) => t.name).sort()).toEqual(["config", "read"])
    } finally {
      bareSession.close()
    }
  })
})

describe("Wave 4A — P3 & Wave 3 slash commands", () => {
  it("preserves 1:1 parity between BUILTIN_COMMANDS and BUILTIN_COMMAND_HANDLERS and executes P3 commands", () => {
    const builtinNames = BUILTIN_COMMANDS.map((c) => c.name).sort()
    const handlerNames = Object.keys(BUILTIN_COMMAND_HANDLERS).sort()
    expect(builtinNames).toEqual(handlerNames)

    const cwd = makeTempDir("oa-w4a-cmds-")
    const homeDir = makeTempDir("oa-w4a-cmds-home-")
    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, watchSkills: false }
    )

    try {
      const ver = session.handleInput("/version")
      expect(ver.kind).toBe("output")
      if (ver.kind === "output") {
        expect(ver.text).toContain("Psionic Code")
        expect(ver.text).toContain("local/pq4a")
      }

      const rel = session.handleInput("/release-notes")
      expect(rel.kind).toBe("output")
      if (rel.kind === "output") {
        expect(rel.text).toContain("What's New")
        expect(rel.text).toContain("Local Psionic")
      }

      const fb = session.handleInput("/feedback Modal focus lag on resize")
      expect(fb.kind).toBe("output")
      if (fb.kind === "output") {
        expect(fb.text).toContain("https://github.com/OpenAgentsInc/openagents/issues/new")
        expect(fb.text).toContain("zero automatic telemetry")
      }

      const colorPicker = session.handleInput("/color")
      expect(colorPicker.kind).toBe("output")
      if (colorPicker.kind === "output") {
        expect(colorPicker.openModal).toBe("color")
      }
      const colorSet = session.handleInput("/color cyan")
      expect(colorSet.kind).toBe("output")
      expect(session.getSessionColor()).toBe("cyan")

      const styleOpen = session.handleInput("/output-style")
      expect(styleOpen.kind).toBe("output")
      if (styleOpen.kind === "output") {
        expect(styleOpen.openModal).toBe("output-style")
        expect(styleOpen.text).toContain("learning")
      }

      const modalCommands: ReadonlyArray<readonly [string, string]> = [
        ["/help", "help"],
        ["/permissions", "permissions"],
        ["/tasks", "tasks"],
        ["/copy", "copy"],
        ["/context", "context"],
        ["/doctor", "doctor"],
        ["/btw", "btw"],
        ["/plugins", "plugin"],
        ["/hooks", "hooks"],
        ["/agents", "agents"],
        ["/skills", "skills"],
        ["/memory", "memory"],
        ["/sandbox", "sandbox"],
        ["/team", "team"],
        ["/voice", "voice"],
        ["/ide", "ide"],
        ["/stats", "stats"],
        ["/terminal-setup", "terminal-setup"]
      ]

      for (const [cmd, expectedModal] of modalCommands) {
        const res = session.handleInput(cmd)
        expect(res.kind, `${cmd} should return output`).toBe("output")
        if (res.kind === "output") {
          expect(res.openModal, `${cmd} openModal`).toBe(expectedModal)
          expect(res.text.trim().length, `${cmd} fallback text`).toBeGreaterThan(0)
        }
      }
    } finally {
      session.close()
    }
  })
})

describe("Wave 4A — Wave 3 modal registry dispatch, prefersReducedMotion & CJK IME cursor parking", () => {
  it("dispatches every Wave 3 modal and all 4 blocking safety guards onto ModalStackController", () => {
    const cwd = makeTempDir("oa-w4a-modals-")
    const homeDir = makeTempDir("oa-w4a-modals-home-")
    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [
        {
          id: "local/pq4a",
          label: "PQ4A",
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          status: "live"
        }
      ],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, watchSkills: false }
    )
    const mcpManager = new McpManager({ cwd, trustedWorkspace: true })
    const keymap = new KeymapDispatcher()
    const coordinator = createChatAppModalCoordinator()
    let voiceTriggered = 0
    let resumeTriggered = 0
    let outputStyleTriggered = 0
    let colorTriggered = 0

    const dispatcher = createWave3ModalDispatcher({
      modalCoordinator: coordinator,
      getSession: () => session,
      getMcpManager: () => mcpManager,
      getKeymapDispatcher: () => keymap,
      getCwd: () => cwd,
      getHomeDir: () => homeDir,
      getThemeName: () => "dark",
      getEditorMode: () => "normal",
      getScreenMode: () => "fullscreen",
      getEffort: () => "auto",
      getHarness: () => "auto",
      getReducedMotion: () => false,
      onVoiceCommand: () => {
        voiceTriggered += 1
      },
      onOpenResumePicker: () => {
        resumeTriggered += 1
      },
      onOpenOutputStylePicker: () => {
        outputStyleTriggered += 1
      },
      onOpenColorPicker: () => {
        colorTriggered += 1
      }
    })

    try {
      const stackBackedModals: ReadonlyArray<string> = [
        "config",
        "model",
        "permissions",
        "tasks",
        "diff",
        "copy",
        "context",
        "doctor",
        "help",
        "shortcuts",
        "btw",
        "mcp",
        "plugins",
        "hooks",
        "agents",
        "skills",
        "memory",
        "sandbox",
        "team",
        "export",
        "ide",
        "stats",
        "terminal-setup",
        "search",
        "history-search"
      ]

      for (const modalId of stackBackedModals) {
        coordinator.clear()
        expect(WAVE3_MODAL_IDS).toContain(modalId)
        expect(dispatcher.openModal(modalId), `openModal(${modalId})`).toBe(true)
        expect(coordinator.isOpen(), `stack open for ${modalId}`).toBe(true)
        const closeOutcome = coordinator.dispatchKey({
          name: "escape",
          sequence: "\x1b",
          ctrl: false,
          meta: false,
          shift: false
        })
        expect(closeOutcome.handled, `escape handled for ${modalId}`).toBe(true)
      }

      // Callback-routed modals
      expect(dispatcher.openModal("voice", { args: "on" })).toBe(true)
      expect(voiceTriggered).toBe(1)
      expect(dispatcher.openModal("resume")).toBe(true)
      expect(resumeTriggered).toBe(1)
      expect(dispatcher.openModal("output-style")).toBe(true)
      expect(outputStyleTriggered).toBe(1)
      expect(dispatcher.openModal("color")).toBe(true)
      expect(colorTriggered).toBe(1)

      // All 4 blocking safety guard dialogs
      for (const guard of [
        "bypass-permissions",
        "invalid-settings",
        "mcp-multiselect",
        "worktree-exit"
      ] as const) {
        coordinator.clear()
        expect(dispatcher.openSafetyGuard(guard), `openSafetyGuard(${guard})`).toBe(true)
        expect(coordinator.hasBlocking(), `${guard} should be blocking`).toBe(true)
      }
    } finally {
      coordinator.clear()
      keymap.dispose()
      mcpManager.disconnectAll()
      session.close()
    }
  })

  it("resolves prefersReducedMotion and computes CJK-wide IME cursor parking accurately", () => {
    expect(resolveEffectiveReducedMotion(true, {})).toBe(true)
    expect(resolveEffectiveReducedMotion(false, { PSIONIC_REDUCED_MOTION: "1" })).toBe(false)
    expect(resolveEffectiveReducedMotion(undefined, { PSIONIC_REDUCED_MOTION: "1" })).toBe(true)
    expect(resolveEffectiveReducedMotion(undefined, { REDUCE_MOTION: "1" })).toBe(true)
    expect(resolveEffectiveReducedMotion(undefined, {})).toBe(false)

    // ASCII
    const ascii = computeImeCursorParkPosition({
      text: "hello",
      cursorOffset: 5,
      originCol: 4,
      originRow: 20,
      maxWidth: 40
    })
    expect(ascii).toEqual({ col: 9, row: 20, displayWidthOffset: 5 })

    // CJK wide characters: 3 CJK chars = 6 terminal cells
    const cjk = computeImeCursorParkPosition({
      text: "日本語abc",
      cursorOffset: 3,
      originCol: 4,
      originRow: 20,
      maxWidth: 40
    })
    expect(cjk).toEqual({ col: 10, row: 20, displayWidthOffset: 6 })

    // Wrapping & newline handling
    const wrapped = computeImeCursorParkPosition({
      text: "ab\n日本語",
      cursorOffset: 6,
      originCol: 3,
      originRow: 10,
      maxWidth: 5
    })
    // Line 0: "ab" -> newline -> Line 1: "日本" (width 4) -> "語" wraps to Line 2 (width 2)
    expect(wrapped.row).toBe(12)
    expect(wrapped.col).toBe(5)
    expect(wrapped.displayWidthOffset).toBe(8)
  })
})
