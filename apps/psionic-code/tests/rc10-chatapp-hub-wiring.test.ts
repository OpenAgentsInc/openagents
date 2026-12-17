import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { CustomAgentProfile } from "../src/agents/customProfiles.ts"
import { TeamMailboxStore } from "../src/agents/mailbox.ts"
import type { ImplicitTeamManager } from "../src/agents/team.ts"
import { PromptHistoryController, resolvePromptHistoryJsonlPath } from "../src/chat/history.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { BUILTIN_SUBAGENT_TYPES } from "../src/chat/subagent.ts"
import { McpManager } from "../src/mcp/client.ts"
import { ApprovalQueueController } from "../src/tui/approvalPanel.ts"
import {
  ChatAppToolStreamManager,
  applyLiveScreenModeToRenderer,
  buildAgentAutocompleteOptions,
  createChatAppModalCoordinator,
  createSearchablePickerModalDescriptor,
  createWave3ModalDispatcher,
  persistHooksToSettingsByScope,
  persistSettingsPatchToScope,
  planStaticTurnSegments,
  reconstructTurnsFromChatHistory,
  resolveLiveThemePreset,
  resolveSessionColorBorderToken,
  type Wave3ModalDispatcherDeps
} from "../src/tui/chatApp.ts"
import type { DiffModalState } from "../src/tui/diffModal.ts"
import { CONFIG_MODAL_SETTINGS, type ConfigModalState } from "../src/tui/interactivePickers.ts"
import { DEFAULT_KEYBINDINGS, KeymapDispatcher } from "../src/tui/keymap.ts"
import { prepareMarkdownForDisplay } from "../src/tui/markdown.ts"
import type { ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"
import { createVimState, reduceVimKey } from "../src/tui/vim.ts"
import { createMockAudioCaptureAdapter } from "../src/voice/audioCapture.ts"
import {
  PushToTalkController,
  parseVoiceSlashArgs,
  stripTrailingWarmupSpaces
} from "../src/voice/pushToTalk.ts"
import { listSupportedVoiceLanguages } from "../src/voice/streamStt.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const tempDirs: Array<string> = []

function makeTempDir(prefix = "psionic-rc10-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function mkKey(
  name: string,
  opts: {
    readonly sequence?: string | undefined
    readonly ctrl?: boolean | undefined
    readonly meta?: boolean | undefined
    readonly shift?: boolean | undefined
  } = {}
): ModalKeyInput {
  return {
    name,
    sequence: opts.sequence ?? (name.length === 1 ? name : ""),
    ctrl: opts.ctrl ?? false,
    meta: opts.meta ?? false,
    shift: opts.shift ?? false
  }
}

function sendWord(dispatch: (key: ModalKeyInput) => unknown, text: string): void {
  for (const ch of text) {
    dispatch(mkKey(ch, { sequence: ch }))
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // ignore temp cleanup error
      }
    }
  }
})

describe("RC-10 + RC-11 + RC-12: chatApp & keymap Interactive TUI Hub Wiring", () => {
  describe("RC-B07: Multi-Round Ctrl+O & Scroll-Eviction Remount Preservation", () => {
    it("reconstructs multi-round pre-tool thinking (with elapsedMs), intermediate prose, tools, and final reply in chronological order", () => {
      const segments = planStaticTurnSegments({
        preToolSteps: [
          {
            reasoning: "Round 0 reasoning about workspace layout",
            reasoningElapsedMs: 1_420,
            prose:
              "Let me inspect `src/tui/chatApp.ts` first.<system-reminder>internal</system-reminder>",
            toolCountBeforeNext: 0
          },
          {
            reasoning: "Round 1 reasoning after reading file",
            reasoningElapsedMs: 890,
            prose: "Now running the targeted verification suite.",
            toolCountBeforeNext: 2
          }
        ],
        reasoning: "Final synthesis reasoning",
        reasoningElapsedMs: 510,
        tools: [
          {
            id: "tc-1",
            name: "read",
            summary: "src/tui/chatApp.ts",
            state: "success",
            preview: "ok"
          },
          {
            id: "tc-2",
            name: "grep",
            summary: "StaticTurnSnapshot",
            state: "success",
            preview: "2 hits"
          },
          { id: "tc-3", name: "bash", summary: "vitest run", state: "success", preview: "passed" }
        ],
        reply: "All checks green.<task-notification>done</task-notification>",
        metrics: {
          elapsedMs: 3_200,
          outputTokens: 240,
          tokensPerSecond: 75,
          estimated: false
        }
      })

      expect(segments.map((s) => s.kind)).toEqual([
        "thinking",
        "prose",
        "tools",
        "thinking",
        "prose",
        "tools",
        "thinking",
        "prose",
        "metrics"
      ])

      expect(segments[0]).toEqual({
        kind: "thinking",
        content: "Round 0 reasoning about workspace layout",
        elapsedMs: 1_420
      })
      expect(segments[1]).toEqual({
        kind: "prose",
        content: "Let me inspect `src/tui/chatApp.ts` first."
      })
      expect(segments[2]?.kind === "tools" ? segments[2].calls.map((c) => c.id) : []).toEqual([
        "tc-1",
        "tc-2"
      ])
      expect(segments[3]).toEqual({
        kind: "thinking",
        content: "Round 1 reasoning after reading file",
        elapsedMs: 890
      })
      expect(segments[4]).toEqual({
        kind: "prose",
        content: "Now running the targeted verification suite."
      })
      expect(segments[5]?.kind === "tools" ? segments[5].calls.map((c) => c.id) : []).toEqual([
        "tc-3"
      ])
      expect(segments[6]).toEqual({
        kind: "thinking",
        content: "Final synthesis reasoning",
        elapsedMs: 510
      })
      expect(segments[7]).toEqual({
        kind: "prose",
        content: "All checks green."
      })
    })

    it("never wipes earlier rounds' saved reasoning when final post-tool round has empty reasoning", () => {
      const segments = planStaticTurnSegments({
        preToolSteps: [
          {
            reasoning: "Initial deep plan before calling edit",
            reasoningElapsedMs: 2_150,
            prose: "Applying the patch now.",
            toolCountBeforeNext: 0
          }
        ],
        reasoning: "",
        tools: [
          {
            id: "tc-edit",
            name: "edit",
            summary: "chatApp.ts",
            state: "success",
            preview: "updated"
          }
        ],
        reply: "Updated `chatApp.ts`."
      })

      expect(segments.map((s) => s.kind)).toEqual(["thinking", "prose", "tools", "prose"])
      expect(segments[0]).toEqual({
        kind: "thinking",
        content: "Initial deep plan before calling edit",
        elapsedMs: 2_150
      })
    })

    it("respects showThinking: false when planning static turn segments", () => {
      const segments = planStaticTurnSegments(
        {
          preToolSteps: [
            {
              reasoning: "Hidden reasoning",
              reasoningElapsedMs: 500,
              prose: "Visible prose",
              toolCountBeforeNext: 0
            }
          ],
          reasoning: "Hidden final reasoning",
          tools: [{ id: "t1", name: "read", summary: "a.ts", state: "success", preview: "ok" }],
          reply: "Final answer"
        },
        { showThinking: false }
      )
      expect(segments.some((s) => s.kind === "thinking")).toBe(false)
      expect(segments.map((s) => s.kind)).toEqual(["prose", "tools", "prose"])
    })

    it("breaks consecutive read/search burst groups across multi-round boundaries", () => {
      const mgr = new ChatAppToolStreamManager()
      mgr.startTool({ id: "r1", name: "read", summary: "a.ts" })
      mgr.finishTool({
        id: "r1",
        name: "read",
        summary: "a.ts",
        preview: "ok",
        ok: true,
        durationMs: 5
      })
      mgr.breakBurstGroup()
      mgr.startTool({ id: "r2", name: "grep", summary: "foo" })
      mgr.finishTool({
        id: "r2",
        name: "grep",
        summary: "foo",
        preview: "1 hit",
        ok: true,
        durationMs: 4
      })
      expect(mgr.getCompletedInputs().map((i) => i.id)).toEqual(["r1", "r2"])
      mgr.dispose()
    })
  })

  describe("RC-B08: Approval Panel Typing-Guard Passthrough", () => {
    it("passes composer keys through without swallowing when composerText is non-empty or keystroke guard is active", async () => {
      const approvalCwd = makeTempDir("psionic-rc10-approval-")
      const persistedCalls: Array<string> = []
      let nowMs = 10_000
      const queue = new ApprovalQueueController({
        cwd: approvalCwd,
        now: () => nowMs,
        passthroughComposerOnTypingGuard: true,
        persistRulesInternally: false,
        onPersistRule: (_rule, scope, spec) => {
          persistedCalls.push(`${scope}:${spec}`)
        }
      })

      const decisionPromise = queue.enqueueStructured({
        toolName: "bash",
        summary: "pnpm test",
        rawArgs: JSON.stringify({ command: "pnpm test" }),
        reason: "Requires shell execution"
      })

      // User starts typing in composer -> typing guard activates and keys pass through
      queue.setComposerText("also check")
      queue.recordComposerKeystroke(nowMs)
      expect(queue.isTypingGuardActive(nowMs, "also check")).toBe(true)

      for (const keyName of ["1", "2", "3", "y", "n", "a", "return"]) {
        const res = queue.handleKey(
          { name: keyName, sequence: keyName === "return" ? "\r" : keyName },
          { composerText: "also check", nowMs }
        )
        expect(res.handled).toBe(false)
        expect(queue.hasPending()).toBe(true)
      }

      // Composer cleared + typing guard window elapsed -> 'r' + Enter commits pattern rule via onPersistRule without internal disk write
      queue.setComposerText("")
      nowMs += 1_000
      expect(queue.isTypingGuardActive(nowMs, "")).toBe(false)

      const enterEdit = queue.handleKey({ name: "e", sequence: "e" }, { composerText: "", nowMs })
      expect(enterEdit.handled).toBe(true)
      const approved = queue.handleKey(
        { name: "return", sequence: "\r" },
        { composerText: "", nowMs }
      )
      expect(approved.handled).toBe(true)
      const outcome = await decisionPromise
      expect(outcome.kind).toBe("allow")
      expect(persistedCalls.length).toBe(1)
      expect(fs.existsSync(path.join(approvalCwd, ".psionic", "settings.local.json"))).toBe(false)
    })
  })

  describe("RC-B09: All 5 Interactive Management Modals (/tasks, /config, /permissions, /agents, /hooks)", () => {
    function buildHarness(overrides: Partial<Wave3ModalDispatcherDeps> = {}) {
      const cwd = makeTempDir("psionic-rc10-ws-")
      const homeDir = makeTempDir("psionic-rc10-home-")
      const coordinator = createChatAppModalCoordinator()
      const session = new ChatSession(
        LOCAL_ENDPOINT,
        "system",
        [
          {
            id: "local/pq4a",
            label: "PQ4A Local",
            provider: "psionic-pq4a",
            protocol: "openai",
            baseUrl: LOCAL_ENDPOINT.baseUrl,
            status: "live"
          }
        ],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { bare: true }
      )
      const mcpManager = new McpManager({ cwd, trustedWorkspace: true })
      const keymap = new KeymapDispatcher({ homeDir })
      const notices: Array<string> = []
      const insertedPrompts: Array<{ text: string; submit?: boolean | undefined }> = []
      const appliedConfigs: Array<{
        changes: Record<string, unknown>
        scope?: string | undefined
      }> = []
      const openedFiles: Array<string> = []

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
        getEffort: () => "high",
        getHarness: () => "auto",
        getReducedMotion: () => false,
        getVerboseTranscript: () => false,
        getShowThinking: () => true,
        getCopyOnSelect: () => true,
        getCollapsedReadGroups: () => true,
        getDiffContextLines: () => 3,
        getShowTokenSpeed: () => true,
        onNotice: (msg) => notices.push(msg),
        onInsertPrompt: (text, submit) => insertedPrompts.push({ text, submit }),
        onOpenFileInEditor: async (fp) => {
          openedFiles.push(fp)
          return true
        },
        onApplyConfigChanges: (changes, scope) => {
          appliedConfigs.push({ changes: changes as Record<string, unknown>, scope })
        },
        ...overrides
      })

      const cleanup = async (): Promise<void> => {
        await session.getTaskRuntime().dispose()
      }

      return {
        cwd,
        homeDir,
        coordinator,
        session,
        mcpManager,
        keymap,
        dispatcher,
        notices,
        insertedPrompts,
        appliedConfigs,
        openedFiles,
        cleanup
      }
    }

    it("/tasks modal onKillTask executes Effect.runPromise(runtime.stopTask) and stops a live background process", async () => {
      const h = buildHarness()
      const runtime = h.session.getTaskRuntime()
      const started = runtime.launchLocalBash({
        command: "sleep 30",
        shell: "/bin/sh",
        shellFlag: "-c",
        cwd: h.cwd,
        label: "long sleep task"
      })
      expect(runtime.getTask(started.id)?.status).toBe("running")

      expect(h.dispatcher.openModal("tasks")).toBe(true)
      expect(h.coordinator.isOpen()).toBe(true)

      // Press 'k' to prompt kill confirmation, then 'y' to confirm kill
      h.coordinator.dispatchKey(mkKey("k"))
      h.coordinator.dispatchKey(mkKey("y"))

      const deadline = Date.now() + 3_000
      while (runtime.getTask(started.id)?.status === "running" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(runtime.getTask(started.id)?.status).not.toBe("running")
      await h.cleanup()
    })

    it("/config hydrates all 24 settings, honors initialTab for /status & /usage, and persists scoped changes", async () => {
      const h = buildHarness()

      expect(h.dispatcher.openModal("status")).toBe(true)
      const statusState = h.coordinator.stack.top()?.descriptor.getState() as ConfigModalState
      expect(statusState.activeTab).toBe("status")
      for (const spec of CONFIG_MODAL_SETTINGS) {
        expect(statusState.draftValues[spec.id]).toBeDefined()
      }
      h.coordinator.clear()

      expect(h.dispatcher.openModal("usage")).toBe(true)
      const usageState = h.coordinator.stack.top()?.descriptor.getState() as ConfigModalState
      expect(usageState.activeTab).toBe("usage")
      h.coordinator.clear()

      expect(h.dispatcher.openModal("config", { scope: "localSettings" })).toBe(true)
      // Cycle first setting ('theme') with Space, then press Ctrl+S to commit & close
      h.coordinator.dispatchKey(mkKey("space", { sequence: " " }))
      h.coordinator.dispatchKey(mkKey("s", { sequence: "\x13", ctrl: true }))

      expect(h.appliedConfigs.length).toBe(1)
      expect(h.appliedConfigs[0]?.scope).toBe("localSettings")
      expect(h.appliedConfigs[0]?.changes["theme"]).toBeDefined()

      const writtenPath = persistSettingsPatchToScope(
        { verboseTranscript: true, autoCompactThresholdPct: 75 },
        "localSettings",
        { cwd: h.cwd, homeDir: h.homeDir }
      )
      expect(writtenPath).toBe(path.join(h.cwd, ".psionic", "settings.local.json"))
      const diskJson = JSON.parse(fs.readFileSync(writtenPath!, "utf8")) as Record<string, unknown>
      expect(diskJson["verboseTranscript"]).toBe(true)
      expect(diskJson["autoCompactThresholdPct"]).toBe(75)

      await h.cleanup()
    })

    it("/permissions modal syncs add-rule, delete-rule, add-dir, remove-dir, and set-mode live to session", async () => {
      const h = buildHarness()
      const extraDir = path.join(h.cwd, "packages-extra")
      fs.mkdirSync(extraDir, { recursive: true })

      const removedRules: Array<string> = []
      const removedDirs: Array<string> = []
      const seam = h.session as unknown as {
        removePermissionRule?: (r: {
          toolName: string
          behavior: string
          pattern?: string | undefined
        }) => boolean
        removeDirectory?: (d: string) => boolean
      }
      if (!seam.removePermissionRule) {
        seam.removePermissionRule = (r) => {
          removedRules.push(`${r.behavior}:${r.toolName}:${r.pattern ?? "*"}`)
          return true
        }
      }
      if (!seam.removeDirectory) {
        seam.removeDirectory = (d) => {
          removedDirs.push(d)
          return true
        }
      }

      expect(h.dispatcher.openModal("permissions")).toBe(true)
      // Press 'a' on Allow tab -> type 'Bash(git status:*)' -> Enter
      h.coordinator.dispatchKey(mkKey("a"))
      sendWord((k) => h.coordinator.dispatchKey(k), "Bash(git status:*)")
      h.coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      expect(
        h.session
          .getPermissionRules()
          .some((r) => r.behavior === "allow" && r.pattern === "git status:*")
      ).toBe(true)

      // Press 'd' then 'y' to delete the rule
      h.coordinator.dispatchKey(mkKey("d"))
      h.coordinator.dispatchKey(mkKey("y"))
      expect(
        removedRules.length > 0 ||
          !h.session.getPermissionRules().some((r) => r.pattern === "git status:*")
      ).toBe(true)

      // Switch directly to Workspace tab ('4') -> add extraDir
      h.coordinator.dispatchKey(mkKey("4"))
      h.coordinator.dispatchKey(mkKey("a"))
      sendWord((k) => h.coordinator.dispatchKey(k), extraDir)
      h.coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      expect(h.session.getAdditionalDirs().some((d) => d.endsWith("packages-extra"))).toBe(true)

      // Select added directory (index 1, below readonly cwd) and remove it
      h.coordinator.dispatchKey(mkKey("down"))
      h.coordinator.dispatchKey(mkKey("d"))
      h.coordinator.dispatchKey(mkKey("y"))
      expect(
        removedDirs.length > 0 ||
          !h.session.getAdditionalDirs().some((d) => d.endsWith("packages-extra"))
      ).toBe(true)

      await h.cleanup()
    })

    it("/agents modal creates custom agent .md file, reloads custom profiles, and unlinks on delete", async () => {
      const h = buildHarness()
      let reloadCount = 0
      let customProfilesList: Array<CustomAgentProfile> = []
      ;(
        h.session as unknown as {
          getCustomAgentProfiles: () => ReadonlyArray<CustomAgentProfile>
          reloadCustomAgentProfiles?: () => ReadonlyArray<CustomAgentProfile>
        }
      ).getCustomAgentProfiles = () => customProfilesList
      ;(
        h.session as unknown as {
          reloadCustomAgentProfiles?: () => ReadonlyArray<CustomAgentProfile>
        }
      ).reloadCustomAgentProfiles = () => {
        reloadCount += 1
        return customProfilesList
      }

      expect(h.dispatcher.openModal("agents")).toBe(true)
      // Press 'c' to open the Create-Agent wizard tab
      h.coordinator.dispatchKey(mkKey("c"))
      // Step 0: name
      sendWord((k) => h.coordinator.dispatchKey(k), "sec-auditor")
      h.coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      // Step 1: scope (default 'project')
      h.coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      // Step 2: description
      sendWord((k) => h.coordinator.dispatchKey(k), "Audits auth boundaries")
      h.coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      // Step 3: tools
      h.coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      // Step 4: system prompt
      sendWord((k) => h.coordinator.dispatchKey(k), "Inspect security invariants carefully.")
      h.coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      // Step 5: confirm -> writes markdown file, calls reloadCustomAgentProfiles, and closes modal
      h.coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))

      const expectedPath = path.join(h.cwd, ".agents", "agents", "sec-auditor.md")
      expect(fs.existsSync(expectedPath)).toBe(true)
      const content = fs.readFileSync(expectedPath, "utf8")
      expect(content).toContain("name: sec-auditor")
      expect(content).toContain("Inspect security invariants carefully.")
      expect(reloadCount).toBe(1)

      // Populate custom profile and reopen `/agents` to test deletion ('d' on Custom tab)
      customProfilesList = [
        {
          name: "sec-auditor",
          description: "Audits auth boundaries",
          systemPrompt: "Inspect security invariants carefully.",
          filePath: expectedPath,
          realPath: expectedPath,
          tier: "project",
          allowedTools: ["read", "grep"],
          model: "inherit"
        }
      ]
      expect(h.dispatcher.openModal("agents")).toBe(true)
      // Tab twice: all -> builtin -> custom
      h.coordinator.dispatchKey(mkKey("tab"))
      h.coordinator.dispatchKey(mkKey("tab"))
      h.coordinator.dispatchKey(mkKey("d"))

      expect(fs.existsSync(expectedPath)).toBe(false)
      expect(reloadCount).toBe(2)

      await h.cleanup()
    })

    it("/hooks modal persists added/deleted hooks into .psionic/settings.local.json and calls session.reloadHooks()", async () => {
      const h = buildHarness()
      expect(h.dispatcher.openModal("hooks")).toBe(true)

      // Open Add Hook editor ('a')
      h.coordinator.dispatchKey(mkKey("a"))
      // Field 0: name -> move down to Field 3: target
      h.coordinator.dispatchKey(mkKey("down"))
      h.coordinator.dispatchKey(mkKey("down"))
      h.coordinator.dispatchKey(mkKey("down"))
      sendWord((k) => h.coordinator.dispatchKey(k), "echo hook-ran")
      // Field 4: source ('projectSettings' -> press Left -> 'localSettings')
      h.coordinator.dispatchKey(mkKey("down"))
      h.coordinator.dispatchKey(mkKey("left"))
      // Save with Ctrl+S
      h.coordinator.dispatchKey(mkKey("s", { sequence: "\x13", ctrl: true }))

      const localSettingsFile = path.join(h.cwd, ".psionic", "settings.local.json")
      expect(fs.existsSync(localSettingsFile)).toBe(true)
      const parsed = JSON.parse(fs.readFileSync(localSettingsFile, "utf8")) as {
        hooks?: Record<string, Array<{ command?: string }>>
      }
      const eventLists = Object.values(parsed.hooks ?? {})
      expect(eventLists.some((arr) => arr.some((entry) => entry.command === "echo hook-ran"))).toBe(
        true
      )

      // Deleting all hooks removes empty `hooks` key cleanly
      persistHooksToSettingsByScope([], {
        cwd: h.cwd,
        homeDir: h.homeDir,
        touchedSource: "localSettings"
      })
      const afterDelete = JSON.parse(fs.readFileSync(localSettingsFile, "utf8")) as Record<
        string,
        unknown
      >
      expect(afterDelete["hooks"]).toBeUndefined()

      await h.cleanup()
    })
  })

  describe("RC-B10: Unreachable Modals (/diff, /export, /plan, /keybindings, /output-style, /color) & Rewind Ghost-Turn Cleanup", () => {
    it("populates both Uncommitted and Staged git diff sources and selects Staged when args='staged'", () => {
      const repoDir = makeTempDir("psionic-rc10-git-")
      execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" })
      execFileSync("git", ["config", "user.email", "test@example.com"], {
        cwd: repoDir,
        stdio: "ignore"
      })
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "ignore" })

      fs.writeFileSync(path.join(repoDir, "tracked.txt"), "line1\n", "utf8")
      fs.writeFileSync(path.join(repoDir, "staged.txt"), "alpha\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" })
      execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" })

      // Create one staged change and one unstaged change
      fs.writeFileSync(path.join(repoDir, "staged.txt"), "alpha\nbeta\n", "utf8")
      execFileSync("git", ["add", "staged.txt"], { cwd: repoDir, stdio: "ignore" })
      fs.writeFileSync(path.join(repoDir, "tracked.txt"), "line1\nline2\n", "utf8")

      const coordinator = createChatAppModalCoordinator()
      const mcp = new McpManager({ cwd: repoDir, trustedWorkspace: true })
      const keymap = new KeymapDispatcher({ homeDir: repoDir })
      const dispatcher = createWave3ModalDispatcher({
        modalCoordinator: coordinator,
        getSession: () => undefined,
        getMcpManager: () => mcp,
        getKeymapDispatcher: () => keymap,
        getCwd: () => repoDir,
        getThemeName: () => "dark",
        getEditorMode: () => "normal",
        getScreenMode: () => "fullscreen",
        getEffort: () => "high",
        getHarness: () => "auto",
        getReducedMotion: () => false
      })

      expect(dispatcher.openModal("diff", { args: "staged" })).toBe(true)
      const diffState = coordinator.stack.top()?.descriptor.getState() as DiffModalState
      expect(diffState.sources.map((s) => s.id)).toEqual(["uncommitted", "staged"])
      expect(diffState.sources[0]?.files.some((f) => f.filePath.includes("tracked.txt"))).toBe(true)
      expect(diffState.sources[1]?.files.some((f) => f.filePath.includes("staged.txt"))).toBe(true)
      expect(diffState.activeSourceId).toBe("staged")
    })

    it("writes exported conversation to disk when ExportModal resolves with destination='file' and bare /export sets openModal='export'", async () => {
      const cwd = makeTempDir("psionic-rc10-export-")
      const homeDir = makeTempDir("psionic-rc10-export-home-")
      const coordinator = createChatAppModalCoordinator()
      const session = new ChatSession(
        LOCAL_ENDPOINT,
        "system",
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { bare: true }
      )
      const bareAction = session.handleInput("/export")
      expect(bareAction.kind).toBe("export")
      if (bareAction.kind === "export") {
        expect(bareAction.openModal).toBe("export")
      }
      const directAction = session.handleInput("/export out.md")
      if (directAction.kind === "export") {
        expect(directAction.openModal).toBeUndefined()
      }

      const notices: Array<string> = []
      const dispatcher = createWave3ModalDispatcher({
        modalCoordinator: coordinator,
        getSession: () => session,
        getMcpManager: () => new McpManager({ cwd, trustedWorkspace: true }),
        getKeymapDispatcher: () => new KeymapDispatcher({ homeDir }),
        getCwd: () => cwd,
        getHomeDir: () => homeDir,
        getThemeName: () => "dark",
        getEditorMode: () => "normal",
        getScreenMode: () => "fullscreen",
        getEffort: () => "high",
        getHarness: () => "auto",
        getReducedMotion: () => false,
        onNotice: (txt) => notices.push(txt)
      })

      expect(dispatcher.openModal("export")).toBe(true)
      const exportState = coordinator.stack.top()?.descriptor.getState() as { filePath: string }
      const expectedFile = path.resolve(cwd, exportState.filePath)
      expect(expectedFile.startsWith(path.join(homeDir, ".openagents", "psionic-code", "exports"))).toBe(true)
      expect(expectedFile.startsWith(cwd)).toBe(false)
      // Default destination is 'file' -> Enter writes file to disk
      coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      expect(fs.existsSync(expectedFile)).toBe(true)
      expect(fs.readdirSync(cwd)).toEqual([])
      expect(notices.some((n) => n.includes(expectedFile))).toBe(true)

      await session.getTaskRuntime().dispose()
    })

    it("routes plan & keybindings modals (plus open/edit in $EDITOR) and searchable output-style/color pickers", async () => {
      const cwd = makeTempDir("psionic-rc10-plan-")
      const homeDir = makeTempDir("psionic-rc10-plan-home-")
      const coordinator = createChatAppModalCoordinator()
      const session = new ChatSession(
        LOCAL_ENDPOINT,
        "system",
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { bare: true }
      )
      const openedInEditor: Array<string> = []
      const dispatcher = createWave3ModalDispatcher({
        modalCoordinator: coordinator,
        getSession: () => session,
        getMcpManager: () => new McpManager({ cwd, trustedWorkspace: true }),
        getKeymapDispatcher: () => new KeymapDispatcher({ homeDir }),
        getCwd: () => cwd,
        getHomeDir: () => homeDir,
        getThemeName: () => "dark",
        getEditorMode: () => "normal",
        getScreenMode: () => "fullscreen",
        getEffort: () => "high",
        getHarness: () => "auto",
        getReducedMotion: () => false,
        onOpenFileInEditor: async (fp) => {
          openedInEditor.push(fp)
          return true
        }
      })

      // `plan` opens PlanApprovalModal; `plan` with args="open" opens plan file in $EDITOR
      expect(dispatcher.openModal("plan")).toBe(true)
      expect(coordinator.isOpen()).toBe(true)
      coordinator.clear()
      expect(dispatcher.openModal("plan", { args: "open" })).toBe(true)
      expect(openedInEditor.length).toBe(1)

      // `keybindings` opens HelpModal; `keybindings` with args="edit" writes template & opens $EDITOR
      expect(dispatcher.openModal("keybindings")).toBe(true)
      expect(coordinator.isOpen()).toBe(true)
      coordinator.clear()
      expect(dispatcher.openModal("keybindings", { args: "edit" })).toBe(true)
      expect(openedInEditor.length).toBe(2)
      expect(fs.existsSync(openedInEditor[1]!)).toBe(true)

      // Searchable picker for `/color` filters by query and updates session color + border token
      expect(dispatcher.openModal("color")).toBe(true)
      expect(coordinator.stack.top()?.descriptor.id).toBe("session-color-picker")
      sendWord((k) => coordinator.dispatchKey(k), "emerald")
      coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      expect(session.getSessionColor()).toBe("emerald")
      expect(resolveSessionColorBorderToken(session.getSessionColor(), PSIONIC_DARK_THEME)).toBe(
        PSIONIC_DARK_THEME.feedback.success
      )
      expect(resolveSessionColorBorderToken("default", PSIONIC_DARK_THEME)).toBeUndefined()

      // Searchable picker for `/output-style`
      expect(dispatcher.openModal("output-style")).toBe(true)
      expect(coordinator.stack.top()?.descriptor.id).toBe("output-style-picker")
      const picker = createSearchablePickerModalDescriptor({
        id: "test-picker",
        title: "Test Picker",
        items: [
          {
            id: "a",
            title: "Alpha",
            subtitle: "First",
            previewLines: ["Alpha preview"],
            searchText: "alpha first",
            payload: "alpha"
          },
          {
            id: "b",
            title: "Beta",
            subtitle: "Second",
            previewLines: ["Beta preview"],
            searchText: "beta second",
            payload: "beta"
          }
        ],
        onSelect: () => {}
      })
      expect(picker.getState().items.length).toBe(2)

      await session.getTaskRuntime().dispose()
    })

    it("reconstructs clean post-rewind turns without ghost turns after session.rewind", async () => {
      const cwd = makeTempDir("psionic-rc10-rewind-")
      const session = new ChatSession(
        LOCAL_ENDPOINT,
        "system",
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { bare: true }
      )

      const snapshots = session.getTurnSnapshots()
      const fileCache = session.getFileStateCache()

      // Simulate Turn 1 + Turn 2 in session history & snapshot store
      const h0 = session.getExportHistory()
      snapshots.beginTurn({
        turn: 1,
        historyLengthBefore: h0.length,
        historyBefore: h0,
        turnsBefore: 0,
        transcriptHeadUuid: null,
        promptPreview: "First turn prompt",
        fileStateCacheBefore: fileCache
      })
      const h1 = [
        ...h0,
        { role: "user" as const, content: "First turn prompt" },
        {
          role: "assistant" as const,
          content: "Checking files.",
          reasoningContent: "Need to read readme",
          toolCalls: [{ id: "call-1", name: "read", arguments: '{"filePath":"README.md"}' }]
        },
        { role: "tool" as const, toolCallId: "call-1", content: "# Readme" },
        { role: "assistant" as const, content: "First turn answer." }
      ]
      snapshots.finishTurn(1)

      snapshots.beginTurn({
        turn: 2,
        historyLengthBefore: h1.length,
        historyBefore: h1,
        turnsBefore: 1,
        transcriptHeadUuid: null,
        promptPreview: "Second turn ghost prompt",
        fileStateCacheBefore: fileCache
      })
      snapshots.finishTurn(2)

      const rewound = session.rewind({
        selector: { kind: "steps", steps: 1 },
        mode: "both"
      })
      expect(rewound.rewoundTurns).toBe(1)

      const rebuilt = reconstructTurnsFromChatHistory(session.getExportHistory())
      expect(rebuilt.length).toBe(1)
      expect(rebuilt[0]?.prompt).toBe("First turn prompt")
      expect(rebuilt[0]?.reply).toBe("First turn answer.")
      expect(rebuilt[0]?.preToolSteps?.[0]?.reasoning).toBe("Need to read readme")
      expect(rebuilt.some((t) => t.prompt.includes("ghost"))).toBe(false)

      await session.getTaskRuntime().dispose()
    })
  })

  describe("RC-B11 & RC-B12: Live /tui classic Scrollback, XML Strip & /voice Hold-Spacebar", () => {
    it("toggles externalOutputMode='capture-stdout' on split-footer and restores 'passthrough' on alternate-screen", () => {
      const fakeRenderer: {
        screenMode?: "main-screen" | "alternate-screen" | "split-footer"
        footerHeight?: number
        externalOutputMode?: string
      } = {
        screenMode: "alternate-screen",
        externalOutputMode: "passthrough"
      }

      expect(applyLiveScreenModeToRenderer(fakeRenderer, "split-footer")).toBe(true)
      expect(fakeRenderer.screenMode).toBe("split-footer")
      expect(fakeRenderer.externalOutputMode).toBe("capture-stdout")
      expect(fakeRenderer.footerHeight).toBeGreaterThan(0)

      expect(applyLiveScreenModeToRenderer(fakeRenderer, "alternate-screen")).toBe(true)
      expect(fakeRenderer.screenMode).toBe("alternate-screen")
      expect(fakeRenderer.externalOutputMode).toBe("passthrough")
    })

    it("strips <system-reminder> and <task-notification> wrappers for live streaming markdown", () => {
      const raw =
        "<system-reminder>secret hook note</system-reminder>Hello **world**!\n<task-notification>task-1 done</task-notification>"
      expect(prepareMarkdownForDisplay(raw)).toBe("Hello **world**!")
    })

    it("routes hold-spacebar repeats past initial warmup space, strips warmup space on promote, and cancels on blur", async () => {
      let nowMs = 1_000
      let composerText = ""
      let cursorOffset = 0
      const mockCapture = createMockAudioCaptureAdapter()

      const ptt = new PushToTalkController({
        enabled: true,
        supportsKittyRelease: false,
        now: () => nowMs,
        captureAdapter: mockCapture.adapter,
        onStripWarmupSpaces: (count) => {
          const s = stripTrailingWarmupSpaces(composerText, count, cursorOffset)
          composerText = s.text
          cursorOffset = s.cursorOffset
        }
      })

      // 1st Space press in empty composer: starts warmup, lets single space enter composer
      expect(ptt.shouldRouteComposerKey("space", composerText)).toBe(true)
      const r1 = ptt.handleKey({ eventType: "press", name: "space", sequence: " " })
      expect(r1.action).toBe("warmup-started")
      expect(r1.consumed).toBe(false)
      composerText = " "
      cursorOffset = 1

      // Crucial RC-B12 invariant: `shouldRouteComposerKey` stays true even though composerText is `" "`!
      expect(ptt.shouldRouteComposerKey("space", composerText)).toBe(true)

      // Repeat presses promote warmup -> recording and strip the warmup space cleanly!
      nowMs += 180
      ptt.handleKey({ eventType: "repeat", name: "space", sequence: " " })
      nowMs += 180
      const r3 = ptt.handleKey({ eventType: "repeat", name: "space", sequence: " " })
      expect(r3.consumed).toBe(true)
      expect(ptt.getSnapshot().state).toBe("recording")
      expect(composerText).toBe("")
      expect(cursorOffset).toBe(0)

      // Terminal blur stops active hold recording so mic never sticks open
      ptt.onBlur()
      await ptt.flushPending()
      expect(ptt.getSnapshot().state).not.toBe("warmup")

      // Subcommand parsing coverage for /voice status, languages, stop, cancel
      expect(parseVoiceSlashArgs("status").action).toBe("status")
      expect(parseVoiceSlashArgs("languages").action).toBe("languages")
      expect(parseVoiceSlashArgs("stop").action).toBe("stop")
      expect(parseVoiceSlashArgs("cancel").action).toBe("cancel")
      expect(listSupportedVoiceLanguages().length).toBeGreaterThan(0)
      ptt.dispose()
    })
  })

  describe("RC-B16 & RC-B17: Keymap, GlobalSearch, History Timestamps, Subagent Autocomplete, Vim Wrap & Secondary Modals", () => {
    it("binds ctrl+z -> global.suspend and ctrl+x ctrl+f -> global.openGlobalSearch without hijacking bare ctrl+p", () => {
      expect(
        DEFAULT_KEYBINDINGS.some((b) => b.key === "ctrl+z" && b.command === "global.suspend")
      ).toBe(true)
      expect(
        DEFAULT_KEYBINDINGS.some(
          (b) => b.key === "ctrl+x ctrl+f" && b.command === "global.openGlobalSearch"
        )
      ).toBe(true)

      const tmpDir = makeTempDir("psionic-rc10-km-")
      const dispatcher = new KeymapDispatcher({ homeDir: tmpDir })
      expect(dispatcher.getWarnings()).toEqual([])

      const chatAppSrc = fs.readFileSync(path.resolve(__dirname, "../src/tui/chatApp.ts"), "utf8")
      expect(chatAppSrc).not.toContain('if (key.ctrl && !key.meta && key.name === "p")')
      expect(chatAppSrc).toContain('if (key.ctrl && key.shift && !key.meta && key.name === "p")')
    })

    it("passes sessions & mcpPrompts to GlobalSearchModal and avoids double-slash //skill insertion", async () => {
      const cwd = makeTempDir("psionic-rc10-search-")
      const homeDir = makeTempDir("psionic-rc10-search-home-")
      const skillDir = path.join(cwd, ".agents", "skills", "ship-check")
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, "SKILL.md"),
        "---\nname: /ship-check\ndescription: Verify release readiness\n---\nRun checks.\n",
        "utf8"
      )

      const coordinator = createChatAppModalCoordinator()
      const session = new ChatSession(
        LOCAL_ENDPOINT,
        "system",
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { bare: false }
      )
      const inserted: Array<{ text: string; submit?: boolean | undefined }> = []
      const dispatcher = createWave3ModalDispatcher({
        modalCoordinator: coordinator,
        getSession: () => session,
        getMcpManager: () => new McpManager({ cwd, trustedWorkspace: true }),
        getKeymapDispatcher: () => new KeymapDispatcher({ homeDir }),
        getCwd: () => cwd,
        getHomeDir: () => homeDir,
        getThemeName: () => "dark",
        getEditorMode: () => "normal",
        getScreenMode: () => "fullscreen",
        getEffort: () => "high",
        getHarness: () => "auto",
        getReducedMotion: () => false,
        onInsertPrompt: (text, submit) => inserted.push({ text, submit })
      })

      expect(dispatcher.openModal("search", { args: "/ship-check" })).toBe(true)
      coordinator.dispatchKey(mkKey("return", { sequence: "\r" }))
      expect(inserted.length).toBe(1)
      expect(inserted[0]?.text.startsWith("//")).toBe(false)
      expect(inserted[0]?.text).toBe("/ship-check ")

      await session.getTaskRuntime().dispose()
    })

    it("preserves real persisted timestamps in PromptHistoryController.getRecords(), includes BUILTIN_SUBAGENT_TYPES in @agent autocomplete, fixes resolveLiveThemePreset argument order, and passes wrapWidth + :help in Vim", () => {
      const histHome = makeTempDir("psionic-rc10-hist-")
      const projectDir = makeTempDir("psionic-rc10-proj-")
      const historyFile = resolvePromptHistoryJsonlPath(histHome)
      fs.mkdirSync(path.dirname(historyFile), { recursive: true })
      fs.writeFileSync(
        historyFile,
        `${JSON.stringify({
          display: "cargo test --workspace",
          timestamp: 1_700_000_123_000,
          project: path.resolve(projectDir)
        })}\n`,
        "utf8"
      )
      const history = new PromptHistoryController({ homeDir: histHome, project: projectDir })
      const records = history.getRecords()
      expect(records.length).toBe(1)
      expect(records[0]?.timestamp).toBe(1_700_000_123_000)

      // Built-in subagent types + custom profile in @agent autocomplete
      const agentOpts = buildAgentAutocompleteOptions([
        { name: "custom-reviewer", description: "Reviews diffs" }
      ])
      const names = agentOpts.map((a) => a.name)
      for (const builtin of BUILTIN_SUBAGENT_TYPES) {
        expect(names).toContain(builtin)
      }
      expect(names).toContain("custom-reviewer")

      // resolveLiveThemePreset passes env as 2nd arg and detectOptions as 3rd arg
      const lightResolved = resolveLiveThemePreset("auto", {}, { osColorScheme: "light" })
      const darkResolved = resolveLiveThemePreset("auto", {}, { osColorScheme: "dark" })
      expect(lightResolved.name).toBe("light")
      expect(darkResolved.name).toBe("dark")

      // Vim wrapWidth visual-line motion (`gj`) + `:help` action
      const longLine = "abcdefghijklmnopqrstuvwxyz0123456789"
      const vim0 = createVimState({ text: longLine, cursor: 2, mode: "normal" })
      const gj1 = reduceVimKey(vim0, { name: "g", sequence: "g" }, { wrapWidth: 20 })
      const gj2 = reduceVimKey(gj1.state, { name: "j", sequence: "j" }, { wrapWidth: 20 })
      expect(gj2.state.cursor).toBe(22)

      const helpState = createVimState({ text: "hello", cursor: 0, mode: "normal" })
      const helpRes = reduceVimKey(helpState, { name: "?", sequence: "?" }, { wrapWidth: 80 })
      expect(helpRes.action).toBe("help")
    })

    it("wires doctor auto-rerun on empty checks, memory instructionFiles + onOpenInEditor, team members + mailboxMessages, and context compact/open-mcp", async () => {
      const cwd = makeTempDir("psionic-rc10-sec-")
      const homeDir = makeTempDir("psionic-rc10-sec-home-")
      fs.writeFileSync(path.join(cwd, "AGENTS.md"), "# Workspace Rules\nKeep tests green.\n", "utf8")

      const coordinator = createChatAppModalCoordinator()
      const session = new ChatSession(
        LOCAL_ENDPOINT,
        "system",
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { bare: false }
      )

      let doctorCalls = 0
      ;(
        session as unknown as { runDoctorDiagnostics: () => Promise<unknown> }
      ).runDoctorDiagnostics = async () => {
        doctorCalls += 1
        return {
          text: "ok",
          report: {
            ok: true,
            version: "0.2.0",
            cwd,
            generatedAt: new Date().toISOString(),
            durationMs: 5,
            counts: { pass: 1, warn: 0, fail: 0, total: 1 },
            checks: [{ id: "env", label: "Environment", status: "pass", detail: "ok" }]
          }
        }
      }

      const mailbox = new TeamMailboxStore({ homeDir })
      await mailbox.sendMessage({
        teamId: "rc10-team",
        from: "worker-1",
        to: session.getAgentId(),
        kind: "direct",
        body: "Finished shard verification"
      })
      const fakeTeamMgr = {
        teamId: "rc10-team",
        leaderId: session.getAgentId(),
        mailbox,
        listTeammates: () => []
      } as unknown as ImplicitTeamManager
      ;(session as unknown as { getTeamManager: () => ImplicitTeamManager }).getTeamManager = () =>
        fakeTeamMgr

      const openedFiles: Array<string> = []
      const inserted: Array<{ text: string; submit?: boolean | undefined }> = []
      const dispatcher = createWave3ModalDispatcher({
        modalCoordinator: coordinator,
        getSession: () => session,
        getMcpManager: () => new McpManager({ cwd, trustedWorkspace: true }),
        getKeymapDispatcher: () => new KeymapDispatcher({ homeDir }),
        getCwd: () => cwd,
        getHomeDir: () => homeDir,
        getThemeName: () => "dark",
        getEditorMode: () => "normal",
        getScreenMode: () => "fullscreen",
        getEffort: () => "high",
        getHarness: () => "auto",
        getReducedMotion: () => false,
        onOpenFileInEditor: async (fp) => {
          openedFiles.push(fp)
          return true
        },
        onInsertPrompt: (text, submit) => inserted.push({ text, submit })
      })

      // 1. Doctor auto-triggers initial diagnostics when cached checks are empty
      expect(dispatcher.openModal("doctor")).toBe(true)
      await new Promise((r) => setTimeout(r, 20))
      expect(doctorCalls).toBe(1)
      coordinator.clear()

      // 2. Memory modal populates instructionFiles and invokes onOpenInEditor on 'e'
      expect(dispatcher.openModal("memory")).toBe(true)
      coordinator.dispatchKey(mkKey("e"))
      expect(openedFiles.length).toBe(1)
      coordinator.clear()

      // 3. Team modal populates leader + unread mailbox messages
      expect(dispatcher.openModal("team")).toBe(true)
      const teamState = coordinator.stack.top()?.descriptor.getState() as {
        members: ReadonlyArray<{ id: string; unreadMessages: number }>
        mailbox: ReadonlyArray<{ text: string }>
      }
      expect(teamState.members.length).toBeGreaterThanOrEqual(1)
      expect(teamState.mailbox.some((m) => m.text === "Finished shard verification")).toBe(true)
      coordinator.clear()

      // 4. Context modal wires 'r' refresh, 'c' -> /compact, and 'm' -> mcp modal
      expect(dispatcher.openModal("context")).toBe(true)
      coordinator.dispatchKey(mkKey("r"))
      coordinator.dispatchKey(mkKey("c"))
      expect(inserted).toContainEqual({ text: "/compact", submit: true })

      expect(dispatcher.openModal("context")).toBe(true)
      coordinator.dispatchKey(mkKey("m"))
      expect(coordinator.stack.top()?.descriptor.kind).toBe("mcp")

      await session.getTaskRuntime().dispose()
    })
  })
})
