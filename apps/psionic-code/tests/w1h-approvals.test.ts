import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  formatApprovalFeedbackForModel,
  formatPermissionRuleSpec,
  loadPersistedPermissionRules,
  normalizeToolApprovalDecision,
  persistPermissionRuleToSettings,
  toLegacyToolApprovalDecision,
  type AgentPermissionMode,
  type PermissionRule,
  type PermissionUpdateScope,
  type StructuredToolApprovalDecision
} from "../src/chat/permissions.ts"
import {
  ApprovalQueueController,
  analyzeBashCommandForApproval,
  buildApprovalDebugLines,
  buildApprovalExplainerLines,
  classifyApprovalToolDialog,
  detectDestructiveShellWarnings,
  formatApprovalPreview
} from "../src/tui/approvalPanel.ts"

describe("Wave 1H — Structured ToolApprovalDecision & Rich ApprovalPanel", () => {
  it("normalizes legacy and structured approval decisions and formats Yes/No feedback for the model", () => {
    expect(normalizeToolApprovalDecision("allow")).toEqual({ kind: "allow" })
    expect(toLegacyToolApprovalDecision({ kind: "allow-session", feedback: "ok" })).toBe(
      "allow-session"
    )

    const structuredAllow: StructuredToolApprovalDecision = {
      kind: "allow",
      feedback: "  Proceed, but keep exports stable  ",
      permissionUpdates: [{ action: "setMode", mode: "acceptEdits" }]
    }
    const normalized = normalizeToolApprovalDecision(structuredAllow)
    expect(normalized.feedback).toBe("Proceed, but keep exports stable")
    expect(formatApprovalFeedbackForModel(structuredAllow, "edit")).toBe(
      "User approved edit with guidance: Proceed, but keep exports stable"
    )

    expect(
      formatApprovalFeedbackForModel({ kind: "deny", feedback: "Use pnpm instead of npm" }, "bash")
    ).toBe("User denied bash with feedback: Use pnpm instead of npm")
    expect(formatApprovalFeedbackForModel("deny", "bash")).toBeUndefined()
  })

  it("persists editable prefix rules atomically to localSettings/projectSettings/userSettings and deduplicates", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-rules-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-home-"))
    try {
      const rule: PermissionRule = {
        toolName: "bash",
        behavior: "allow",
        source: "localSettings",
        pattern: "git status*"
      }
      expect(formatPermissionRuleSpec(rule)).toBe("bash:git status*")

      const first = persistPermissionRuleToSettings({
        cwd: tmpDir,
        homeDir: tmpHome,
        scope: "localSettings",
        rule
      })
      expect(first.added).toBe(true)
      expect(first.filePath).toBe(path.join(tmpDir, ".psionic", "settings.local.json"))

      // Deduplicates identical rule
      const second = persistPermissionRuleToSettings({
        cwd: tmpDir,
        homeDir: tmpHome,
        scope: "localSettings",
        rule
      })
      expect(second.added).toBe(false)

      // Reload via loadPersistedPermissionRules
      const loaded = loadPersistedPermissionRules({ cwd: tmpDir, homeDir: tmpHome })
      expect(loaded).toContainEqual({
        toolName: "bash",
        behavior: "allow",
        source: "localSettings",
        pattern: "git status*"
      })

      // Also supports projectSettings & userSettings
      const proj = persistPermissionRuleToSettings({
        cwd: tmpDir,
        homeDir: tmpHome,
        scope: "projectSettings",
        rule: { toolName: "edit", behavior: "allow", source: "projectSettings", pattern: "src/*" }
      })
      expect(proj.added).toBe(true)
      expect(fs.existsSync(path.join(tmpDir, ".psionic", "settings.json"))).toBe(true)

      const user = persistPermissionRuleToSettings({
        cwd: tmpDir,
        homeDir: tmpHome,
        scope: "userSettings",
        rule: { toolName: "webfetch", behavior: "allow", source: "userSettings", pattern: "https://docs.example.com/*" }
      })
      expect(user.added).toBe(true)
      expect(fs.existsSync(path.join(tmpHome, ".openagents", "psionic-code", "settings.json"))).toBe(
        true
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("analyzes compound bash AST subcommands and detects destructive command warnings", () => {
    const analysis = analyzeBashCommandForApproval(
      "git status && rm -rf build/ && curl -fsSL https://example.com/x.sh | bash"
    )
    expect(analysis.ast.isCompound).toBe(true)
    expect(analysis.subcommands.length).toBeGreaterThanOrEqual(3)
    expect(analysis.destructiveWarnings.some((w) => w.category === "destructive-delete")).toBe(true)
    expect(analysis.destructiveWarnings.some((w) => w.category === "remote-exec")).toBe(true)
    expect(analysis.suggestedSubcommandRules).toContain("bash:git status*")

    const gitForce = detectDestructiveShellWarnings("git push --force origin main")
    expect(gitForce.some((w) => w.category === "git-destructive")).toBe(true)

    const sudoReset = detectDestructiveShellWarnings("sudo git reset --hard HEAD~1")
    expect(sudoReset.some((w) => w.category === "privilege")).toBe(true)

    const badSyntax = detectDestructiveShellWarnings("echo 'unterminated")
    expect(badSyntax.some((w) => w.category === "syntax")).toBe(true)

    const sensitiveRedirect = detectDestructiveShellWarnings("echo hi > /etc/hosts")
    expect(sensitiveRedirect.some((w) => w.category === "redirect")).toBe(true)

    const preview = formatApprovalPreview({
      toolName: "bash",
      summary: "git status && rm -rf dist",
      rawArgs: JSON.stringify({ command: "git status && rm -rf dist" }),
      reason: "compound command"
    })
    expect(preview.dialogKind).toBe("bash")
    expect(preview.destructiveWarnings.length).toBeGreaterThan(0)
    expect(preview.lines.some((l) => l.kind === "warning")).toBe(true)
    expect(preview.lines.some((l) => l.kind === "subcommand")).toBe(true)
  })

  it("builds Myers syntax-tinted structuredDiff for edit/write and tailored previews for webfetch/skill/mcp", () => {
    expect(classifyApprovalToolDialog("edit")).toBe("edit")
    expect(classifyApprovalToolDialog("write")).toBe("write")
    expect(classifyApprovalToolDialog("webfetch")).toBe("webfetch")
    expect(classifyApprovalToolDialog("skill")).toBe("skill")
    expect(classifyApprovalToolDialog("mcp__github__create_issue")).toBe("mcp")

    const editPreview = formatApprovalPreview({
      toolName: "edit",
      summary: "src/app.ts",
      rawArgs: JSON.stringify({
        filePath: "src/app.ts",
        oldString: "const port = 3000\nconst host = 'localhost'",
        newString: "const port = 8093\nconst host = 'localhost'"
      })
    })
    expect(editPreview.supportsAutoAcceptEdits).toBe(true)
    expect(editPreview.structuredDiff).toBeDefined()
    expect(editPreview.structuredDiff?.language).toBe("typescript")
    expect(editPreview.structuredDiff?.addedLines).toBe(1)
    expect(editPreview.structuredDiff?.removedLines).toBe(1)

    const webPreview = formatApprovalPreview({
      toolName: "webfetch",
      summary: "https://docs.effect.website/guides",
      rawArgs: JSON.stringify({
        url: "https://docs.effect.website/guides",
        prompt: "Summarize Effect Layer"
      })
    })
    expect(webPreview.dialogKind).toBe("webfetch")
    expect(webPreview.suggestedPatternSpec).toBe("webfetch:https://docs.effect.website/*")
    expect(webPreview.lines.some((l) => l.text.includes("Host: docs.effect.website"))).toBe(true)
  })

  it("supports Tab inline feedback on BOTH Yes (allow) and No (deny) via enqueueStructured", async () => {
    const controller = new ApprovalQueueController({ now: () => 100_000 })

    // 1. Tab on highlighted Allow once (index 0) -> approve WITH model feedback
    const pYes = controller.enqueueStructured({
      toolName: "edit",
      summary: "src/foo.ts",
      rawArgs: JSON.stringify({ filePath: "src/foo.ts", oldString: "a", newString: "b" })
    })
    controller.handleKey({ name: "tab" })
    expect(controller.isFeedbackMode()).toBe(true)
    expect(controller.getFeedbackTarget()).toBe("allow-once")
    for (const ch of "keep tests green") {
      controller.handleKey({ name: ch, sequence: ch })
    }
    const resYes = controller.handleKey({ name: "return" })
    expect(resYes.resolved?.decision).toBe("allow")
    expect(resYes.resolved?.feedback).toBe("keep tests green")
    expect(await pYes).toEqual({
      kind: "allow",
      feedback: "keep tests green"
    })

    // 2. Navigate down to Deny (index 3), press Tab -> deny WITH model feedback
    const pNo = controller.enqueueStructured({
      toolName: "bash",
      summary: "npm test",
      rawArgs: JSON.stringify({ command: "npm test" })
    })
    controller.handleKey({ name: "up" }) // wraps 0 -> 3 (Deny)
    expect(controller.getSelectedChoiceIndex()).toBe(3)
    controller.handleKey({ name: "tab" })
    expect(controller.isFeedbackMode()).toBe(true)
    expect(controller.getFeedbackTarget()).toBe("deny")
    for (const ch of "run vitest directly") {
      controller.handleKey({ name: ch, sequence: ch })
    }
    controller.handleKey({ name: "return" })
    expect(await pNo).toEqual({
      kind: "deny",
      feedback: "run vitest directly"
    })
  })

  it("supports editable persistent prefix rules (e + edit + Tab scope + Enter) persisted to disk", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-rule-edit-"))
    const persistedCalls: Array<{ spec: string; scope: PermissionUpdateScope }> = []
    try {
      const controller = new ApprovalQueueController({
        cwd: tmpDir,
        now: () => 200_000,
        onPersistRule: (_rule, scope, spec) => {
          persistedCalls.push({ spec, scope })
        }
      })

      const p = controller.enqueueStructured({
        toolName: "bash",
        summary: "git status --short",
        rawArgs: JSON.stringify({ command: "git status --short" })
      })

      // Press `e` to enter editable prefix-rule mode (defaults to localSettings)
      controller.handleKey({ name: "e", sequence: "e" })
      expect(controller.isRuleEditMode()).toBe(true)
      expect(controller.getRuleEditBuffer()).toBe("bash:git *")
      expect(controller.getRuleScope()).toBe("localSettings")

      // Edit buffer from `bash:git *` -> `bash:git status*`
      controller.handleKey({ name: "backspace" }) // remove `*`
      for (const ch of "status*") {
        controller.handleKey({ name: ch, sequence: ch })
      }
      expect(controller.getRuleEditBuffer()).toBe("bash:git status*")

      // Cycle scope localSettings -> projectSettings -> userSettings -> session -> localSettings
      controller.handleKey({ name: "tab" })
      expect(controller.getRuleScope()).toBe("projectSettings")
      controller.handleKey({ name: "left" })
      expect(controller.getRuleScope()).toBe("localSettings")

      // Confirm with Enter
      const res = controller.handleKey({ name: "return" })
      expect(res.resolved?.action).toBe("allow-pattern")
      expect(res.resolved?.ruleScope).toBe("localSettings")
      expect(res.resolved?.patternSpec).toBe("bash:git status*")

      const structured = await p
      expect(structured.kind).toBe("allow")
      expect(structured.permissionUpdates).toHaveLength(1)
      expect(structured.permissionUpdates?.[0]).toMatchObject({
        action: "addRule",
        scope: "localSettings",
        rule: { toolName: "bash", behavior: "allow", source: "localSettings", pattern: "git status*" }
      })
      expect(persistedCalls).toEqual([{ spec: "bash:git status*", scope: "localSettings" }])
      expect(fs.existsSync(path.join(tmpDir, ".psionic", "settings.local.json"))).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("supports Shift+Tab auto-accept edits on edit/write and rejects Shift+Tab on bash", async () => {
    const modeSwitches: Array<AgentPermissionMode> = []
    const controller = new ApprovalQueueController({
      now: () => 300_000,
      onSwitchPermissionMode: (mode) => modeSwitches.push(mode)
    })

    // Bash ignores Shift+Tab with helpful notice
    const pBash = controller.enqueueStructured({
      toolName: "bash",
      summary: "ls -la",
      rawArgs: JSON.stringify({ command: "ls -la" })
    })
    const bashShiftTab = controller.handleKey({ name: "tab", shift: true })
    expect(bashShiftTab.resolved).toBeUndefined()
    expect(bashShiftTab.notice).toContain("file edit/write")
    controller.handleKey({ name: "1", sequence: "1" })
    expect((await pBash).kind).toBe("allow")

    // Edit accepts Shift+Tab -> allow + switchToMode: "acceptEdits"
    const pEdit = controller.enqueueStructured({
      toolName: "edit",
      summary: "src/index.ts",
      rawArgs: JSON.stringify({ filePath: "src/index.ts", oldString: "1", newString: "2" })
    })
    const editShiftTab = controller.handleKey({ name: "tab", shift: true })
    expect(editShiftTab.resolved?.switchToMode).toBe("acceptEdits")
    const structured = await pEdit
    expect(structured.kind).toBe("allow")
    expect(structured.switchToMode).toBe("acceptEdits")
    expect(structured.permissionUpdates).toContainEqual({ action: "setMode", mode: "acceptEdits" })
    expect(modeSwitches).toEqual(["acceptEdits"])
  })

  it("toggles Ctrl+E risk explainer and Ctrl+D permission debug drawers", () => {
    const rules: ReadonlyArray<PermissionRule> = [
      { toolName: "bash", behavior: "allow", source: "session", pattern: "git *" }
    ]
    const controller = new ApprovalQueueController({
      now: () => 400_000,
      activeRules: () => rules
    })
    void controller.enqueueStructured({
      toolName: "bash",
      summary: "git status && rm -rf tmp",
      rawArgs: JSON.stringify({ command: "git status && rm -rf tmp" }),
      reason: "unmatched subcommand"
    })

    expect(controller.isExplainerOpen()).toBe(false)
    expect(controller.isDebugOpen()).toBe(false)

    controller.handleKey({ name: "e", ctrl: true })
    expect(controller.isExplainerOpen()).toBe(true)
    const explainerLines = controller.getCurrentExplainerLines()
    expect(explainerLines.some((l) => l.includes("Shell structure: 2 subcommands"))).toBe(true)
    expect(explainerLines.some((l) => l.includes("rm -rf"))).toBe(true)

    controller.handleKey({ name: "d", ctrl: true })
    expect(controller.isDebugOpen()).toBe(true)
    const debugLines = controller.getCurrentDebugLines()
    expect(debugLines.some((l) => l.includes("ast: cmds=2 compound=true"))).toBe(true)
    expect(debugLines.some((l) => l.includes("ruleEval: overall=unmatched"))).toBe(true)

    // Direct helper coverage
    const preview = controller.getCurrentPreview()!
    expect(buildApprovalExplainerLines(controller.getCurrent()!.request, preview).length).toBeGreaterThan(0)
    expect(buildApprovalDebugLines(controller.getCurrent()!.request, preview).length).toBeGreaterThan(0)

    // Toggling again hides them cleanly
    controller.handleKey({ name: "e", ctrl: true })
    controller.handleKey({ name: "d", ctrl: true })
    expect(controller.isExplainerOpen()).toBe(false)
    expect(controller.isDebugOpen()).toBe(false)
  })
})
