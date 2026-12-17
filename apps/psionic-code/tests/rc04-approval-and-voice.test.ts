import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  loadPersistedPermissionRules,
  persistPermissionRuleToSettings,
  type PermissionRule,
  type PermissionUpdateScope
} from "../src/chat/permissions.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"
import {
  ApprovalQueueController,
  DEFAULT_TYPING_GUARD_WINDOW_MS,
  TYPING_GUARD_HINT_TEXT
} from "../src/tui/approvalPanel.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("RC-04 — Approval Panel Typing-Guard Arbitration & 3x Rule Persistence Fix", () => {
  it("never triggers blind 1-4 or Enter allow/deny while the user is actively typing in the composer", async () => {
    let clock = 10_000
    const controller = new ApprovalQueueController({
      typingGuardWindowMs: DEFAULT_TYPING_GUARD_WINDOW_MS,
      passthroughComposerOnTypingGuard: true,
      now: () => clock
    })

    // User starts typing in composer; approval arrives 80ms later mid-sentence
    controller.recordComposerKeystroke(clock)
    clock = 10_080
    let settled = false
    const pending = controller
      .enqueueStructured({
        toolName: "bash",
        summary: "rm -rf build",
        rawArgs: JSON.stringify({ command: "rm -rf build" }),
        reason: "destructive shell command"
      })
      .then((d) => {
        settled = true
        return d
      })

    // Even on first character when composerText is still empty, passthrough yields `handled: false`
    for (const digit of ["1", "2", "3", "4"]) {
      const r = controller.handleKey({ name: digit, sequence: digit }, { nowMs: clock, composerText: "" })
      expect(r).toEqual({
        handled: false,
        blockedByTypingGuard: true,
        notice: TYPING_GUARD_HINT_TEXT
      })
    }
    const enterWhileEmptyGuard = controller.handleKey(
      { name: "return" },
      { nowMs: clock, composerText: "" }
    )
    expect(enterWhileEmptyGuard.handled).toBe(false)
    expect(enterWhileEmptyGuard.blockedByTypingGuard).toBe(true)

    // User continues typing `"fix step 1"` and hits Enter to queue prompt
    let composer = "fix step "
    controller.recordComposerKeystroke(clock)
    const digitMidSentence = controller.handleKey(
      { name: "1", sequence: "1" },
      { nowMs: clock + 50, composerText: composer }
    )
    expect(digitMidSentence.handled).toBe(false)
    expect(digitMidSentence.resolved).toBeUndefined()
    composer += "1"

    const enterMidSentence = controller.handleKey(
      { name: "return" },
      { nowMs: clock + 100, composerText: composer }
    )
    expect(enterMidSentence.handled).toBe(false)
    expect(enterMidSentence.resolved).toBeUndefined()
    expect(controller.hasPending()).toBe(true)
    expect(settled).toBe(false)

    // Even after a 60,000ms pause (zero wall-clock timers!), digits 1-4 and Enter still pass through to composer
    clock += 60_000
    const digitAfterLongPause = controller.handleKey(
      { name: "2", sequence: "2" },
      { nowMs: clock, composerText: composer }
    )
    expect(digitAfterLongPause.handled).toBe(false)
    expect(digitAfterLongPause.blockedByTypingGuard).toBe(true)
    expect(controller.hasPending()).toBe(true)
    expect(settled).toBe(false)

    // Also verify default controller never fires 1-4 or Enter while composer holds focus
    const defaultCtrl = new ApprovalQueueController({ now: () => clock })
    defaultCtrl.recordComposerKeystroke(clock)
    void defaultCtrl.enqueue({
      toolName: "bash",
      summary: "git push",
      rawArgs: JSON.stringify({ command: "git push" })
    })
    expect(
      defaultCtrl.handleKey({ name: "1", sequence: "1" }, { nowMs: clock + 50, composerText: "step " }).handled
    ).toBe(false)
    expect(
      defaultCtrl.handleKey({ name: "return" }, { nowMs: clock + 50, composerText: "step 1" }).handled
    ).toBe(false)
    expect(defaultCtrl.hasPending()).toBe(true)

    // First `Tab` transfers focus deterministically to the approval panel; second `Tab` opens inline feedback
    const focusTabRes = controller.handleKey({ name: "tab" }, { nowMs: clock + 120, composerText: composer })
    expect(focusTabRes.handled).toBe(true)
    expect(controller.isPanelFocused()).toBe(true)
    expect(controller.isFeedbackMode()).toBe(false)

    const tabRes = controller.handleKey({ name: "tab" }, { nowMs: clock + 125, composerText: composer })
    expect(tabRes.handled).toBe(true)
    expect(controller.isFeedbackMode()).toBe(true)
    for (const ch of "ok 1") {
      const subRes = controller.handleKey({ name: ch, sequence: ch }, { nowMs: clock + 130, composerText: composer })
      expect(subRes.handled).toBe(true)
    }
    const confirmSub = controller.handleKey(
      { name: "return" },
      { nowMs: clock + 140, composerText: composer }
    )
    expect(confirmSub.handled).toBe(true)
    expect(confirmSub.resolved?.decision).toBe("allow")
    expect(await pending).toEqual({ kind: "allow", feedback: "ok 1" })

    // Explicit `Esc` also denies immediately even while typing guard is active
    controller.recordComposerKeystroke(clock + 200)
    const p2 = controller.enqueue({
      toolName: "bash",
      summary: "npm publish",
      rawArgs: JSON.stringify({ command: "npm publish" })
    })
    const escRes = controller.handleKey(
      { name: "escape" },
      { nowMs: clock + 220, composerText: "still typing" }
    )
    expect(escRes.handled).toBe(true)
    expect(await p2).toBe("deny")
  })

  it("persists edited non-session pattern rules (`e`) exactly once and never adds a duplicate session rule", async () => {
    const root = makeTempDir("oa-rc04-rules-")
    const cwd = path.join(root, "repo")
    const homeDir = path.join(root, "home")
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(homeDir, { recursive: true })

    const writeSpy = vi.spyOn(fs, "writeFileSync")
    const sessionAllowCalls: Array<string> = []
    const persistHookCalls: Array<{ spec: string; scope: PermissionUpdateScope }> = []

    const mockEndpoint: ChatEndpoint = {
      provider: "openai",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "test-model"
    }

    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir,
        permissionMode: "ask",
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    )

    const approvalQueue = new ApprovalQueueController({
      cwd,
      homeDir,
      persistRulesInternally: false,
      onAllowPatternRule: (_rule, spec) => {
        sessionAllowCalls.push(spec)
      },
      onPersistRule: (_rule: PermissionRule, scope: PermissionUpdateScope, spec: string) => {
        persistHookCalls.push({ spec, scope })
      }
    })

    let step = 0
    const fetchImpl: typeof fetch = async () => {
      step += 1
      if (step === 1) {
        const chunk = JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_write_1",
                    function: {
                      name: "write",
                      arguments: JSON.stringify({
                        filePath: "notes/rc04.txt",
                        content: "rc04-ok"
                      })
                    }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        })
        return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      const doneChunk = JSON.stringify({
        choices: [{ delta: { content: "Done." }, finish_reason: "stop" }]
      })
      return new Response(`data: ${doneChunk}\n\ndata: [DONE]\n\n`, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("write note", {
          fetchImpl,
          onApprovalRequest: (req) => {
            const p = approvalQueue.enqueueStructured(req)
            // Open `e` inline rule editor (defaults to `localSettings`), press Enter
            approvalQueue.handleKey({ name: "e", sequence: "e" })
            approvalQueue.handleKey({ name: "return" })
            return p
          }
        })
      )
    )

    // 1. Session-only `onAllowPatternRule` was NOT called for `localSettings` scope
    expect(sessionAllowCalls).toEqual([])
    expect(persistHookCalls).toEqual([{ spec: "write:notes/*", scope: "localSettings" }])

    // 2. Settings file was written ONCE (by ChatSession applying `permissionUpdates`)
    const settingsFileWrites = writeSpy.mock.calls.filter(([target]) =>
      String(target).includes("settings.local.json")
    )
    expect(settingsFileWrites).toHaveLength(1)

    const loaded = loadPersistedPermissionRules({ cwd, homeDir, trustedWorkspace: true })
    expect(loaded).toEqual([
      {
        toolName: "write",
        behavior: "allow",
        source: "localSettings",
        pattern: "notes/*"
      }
    ])

    // 3. Even when `persistRulesInternally: true` AND `onPersistRule` writes to disk, total writes === 1
    writeSpy.mockClear()
    const standaloneCtrl = new ApprovalQueueController({
      cwd,
      homeDir,
      persistRulesInternally: true,
      onPersistRule: (rule, scope) => {
        if (scope !== "session") {
          persistPermissionRuleToSettings({ cwd, homeDir, scope, rule })
        }
      }
    })
    const pStandalone = standaloneCtrl.enqueueStructured({
      toolName: "edit",
      summary: "src/index.ts",
      rawArgs: JSON.stringify({ filePath: "src/index.ts", oldString: "a", newString: "b" })
    })
    standaloneCtrl.handleKey({ name: "e", sequence: "e" })
    standaloneCtrl.handleKey({ name: "return" })
    await pStandalone

    const secondWrites = writeSpy.mock.calls.filter(([target]) =>
      String(target).includes("settings.local.json")
    )
    expect(secondWrites).toHaveLength(1)
  })
})
