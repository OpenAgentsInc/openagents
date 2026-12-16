import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { PromptHistoryController } from "../src/chat/history.ts"
import { TurnSnapshotStore } from "../src/chat/turnSnapshots.ts"
import { ApprovalQueueController } from "../src/tui/approvalPanel.ts"
import {
  ChatAppToolStreamManager,
  StalledRetryTracker,
  applyBackslashEnterContinuation,
  buildHudFooterSnapshot,
  createChatAppModalCoordinator,
  dispatchComposerKillRingKey,
  executeBashEscapeCommand,
  formatBashEscapeContextBlock,
  formatJumpToBottomLabel,
  formatStickyPromptText,
  handleSelectionAwareCtrlC,
  isComposerAtFirstVisualRow,
  isComposerAtLastVisualRow,
  isThemePreferenceName,
  openExternalLinkSafe,
  parseRetryCountdownNotice,
  restoredToolCallToRenderInput
} from "../src/tui/chatApp.ts"
import { ComposerKillRing } from "../src/tui/composerHelpers.ts"
import { KeymapDispatcher } from "../src/tui/keymap.ts"
import { detectComposerMode, getComposerChromeStyle } from "../src/tui/layout.ts"
import { createPlanApprovalModalDescriptor } from "../src/tui/planApprovalModal.ts"
import { createQuestionModalDescriptor } from "../src/tui/questionModal.ts"
import { DoubleEscDetector, createRewindModalDescriptor } from "../src/tui/rewindModal.ts"
import { DARKLIT_PSIONIC_THEME } from "../src/tui/theme.ts"
import { ToastQueueController } from "../src/tui/toastQueue.ts"
import { renderToolCall } from "../src/tui/toolRenderers.ts"
import { VirtualizedTranscriptWindow } from "../src/tui/transcriptWindow.ts"
import { createTrustDialogDescriptor } from "../src/tui/trustDialog.ts"
import {
  createVimState,
  getVimCursorStyle,
  recordVimInsertKey,
  reduceVimKey,
  resetVimForNewTurn,
  shouldVimInterceptKey
} from "../src/tui/vim.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CHAT_APP_SOURCE_PATH = path.resolve(__dirname, "../src/tui/chatApp.ts")

describe("Wave 2C — chatApp.ts Composer, Vim, Kill-Ring & !bash Wiring (1E)", () => {
  it("supports \\ + Enter continuation newline insertion", () => {
    const applied = applyBackslashEnterContinuation("echo hello\\", 11)
    expect(applied.applied).toBe(true)
    expect(applied.text).toBe("echo hello\n")
    expect(applied.cursor).toBe(11)

    const mid = applyBackslashEnterContinuation("foo\\bar", 4)
    expect(mid.applied).toBe(true)
    expect(mid.text).toBe("foo\nbar")
    expect(mid.cursor).toBe(4)

    const normal = applyBackslashEnterContinuation("hello", 5)
    expect(normal.applied).toBe(false)
    expect(normal.text).toBe("hello")
  })

  it("checks wrapped visualCursor.visualRow and virtualLineCount for Up/Down boundaries", () => {
    // Logical line 0 wrapped onto visual row 1 -> NOT at first visual row
    expect(
      isComposerAtFirstVisualRow({
        visualCursor: { visualRow: 1 },
        logicalCursor: { row: 0 }
      })
    ).toBe(false)
    expect(
      isComposerAtFirstVisualRow({
        visualCursor: { visualRow: 0 },
        logicalCursor: { row: 0 }
      })
    ).toBe(true)

    // Logical line 0 wrapped across 3 visual rows -> at visual row 1, NOT at last visual row
    expect(
      isComposerAtLastVisualRow({
        visualCursor: { visualRow: 1 },
        logicalCursor: { row: 0 },
        virtualLineCount: 3,
        lineCount: 1
      })
    ).toBe(false)
    expect(
      isComposerAtLastVisualRow({
        visualCursor: { visualRow: 2 },
        logicalCursor: { row: 0 },
        virtualLineCount: 3,
        lineCount: 1
      })
    ).toBe(true)
  })

  it("unblocks Ctrl+K kill-to-EOL (global chords moved to ctrl+x) and executes ComposerKillRing", () => {
    const killRing = new ComposerKillRing()
    const commands: Array<string> = []
    const slashes: Array<string> = []
    const dispatcher = new KeymapDispatcher({
      overrides: [{ context: "global", key: "ctrl+x d", command: "command:diff" }],
      onCommand: (cmd) => {
        commands.push(cmd)
        return true
      },
      onSlashCommand: (slash) => {
        slashes.push(slash)
        return true
      }
    })
    dispatcher.setActiveContext("composer")
    // Ctrl+K is NO LONGER captured by global picker chords (which moved to ctrl+x)
    const ctrlKGlobal = dispatcher.dispatch({ name: "k", ctrl: true })
    expect(ctrlKGlobal.handled).toBe(false)
    expect(ctrlKGlobal.pending).toBe(false)

    // Direct composer kill-ring handles Ctrl+K / Ctrl+U / Ctrl+W / Ctrl+Y / Alt+Y
    const k1 = dispatchComposerKillRingKey(killRing, "hello world", 5, { name: "k", ctrl: true })
    expect(k1.handled).toBe(true)
    expect(k1.action).toBe("killToEol")
    expect(k1.text).toBe("hello")

    // Ctrl+Y dispatches composer.yank via KeymapDispatcher and restores killed text
    const ctrlY = dispatcher.dispatch({ name: "y", ctrl: true })
    expect(ctrlY.handled).toBe(true)
    expect(commands).toContain("composer.yank")
    const yanked = dispatchComposerKillRingKey(killRing, k1.text, k1.cursor, { name: "y", ctrl: true })
    expect(yanked.text).toBe("hello world")

    // Custom `command:<slashName>` binding on ctrl+x d fires slash handler
    dispatcher.dispatch({ name: "x", ctrl: true })
    dispatcher.dispatch({ name: "d" })
    expect(slashes).toContain("diff")
    dispatcher.dispose()
  })

  it("handles Vim Ctrl+[ insert exit, Insert-mode dot-repeat, DECSCUSR cursor style, and resetVimForNewTurn", () => {
    let state = createVimState({ text: "hello", cursor: 5, mode: "insert" })
    expect(getVimCursorStyle(state.mode)).toBe("line")
    expect(shouldVimInterceptKey(state, { name: "[", ctrl: true })).toBe(true)

    // Exit Insert mode with Ctrl+[
    const exitRes = reduceVimKey(state, { name: "[", ctrl: true })
    expect(exitRes.consumed).toBe(true)
    state = exitRes.state
    expect(state.mode).toBe("normal")
    expect(getVimCursorStyle(state.mode)).toBe("block")

    // Change word (`cw`) + record Insert keystrokes + Esc
    let r = reduceVimKey(state, { name: "0", sequence: "0" })
    r = reduceVimKey(r.state, { name: "c", sequence: "c" })
    r = reduceVimKey(r.state, { name: "w", sequence: "w" })
    expect(r.state.mode).toBe("insert")
    let ins = recordVimInsertKey(r.state, { name: "h", sequence: "h" })
    ins = recordVimInsertKey(ins, { name: "i", sequence: "i" })
    const afterInsert = reduceVimKey({ ...ins, text: "hi", cursor: 2 }, { name: "escape" })
    expect(afterInsert.state.lastEdit).toBeDefined()

    // New turn preserves lastEdit & register
    const nextTurn = resetVimForNewTurn(afterInsert.state, { mode: "insert" })
    expect(nextTurn.text).toBe("")
    expect(nextTurn.lastEdit).toEqual(afterInsert.state.lastEdit)
    expect(nextTurn.register).toEqual(afterInsert.state.register)
  })

  it("detects !bash mode with amber chrome and executes immediate shell escape without LLM turn", async () => {
    expect(detectComposerMode("!echo hi")).toBe("bash")
    expect(detectComposerMode("echo hi")).toBe("prompt")
    const bashStyle = getComposerChromeStyle("bash", DARKLIT_PSIONIC_THEME)
    expect(bashStyle.promptGlyph).toBe("!")
    expect(bashStyle.borderColor).toBe(DARKLIT_PSIONIC_THEME.feedback.warning)

    const chunks: Array<string> = []
    const result = await executeBashEscapeCommand("printf 'wave2c-stdout\\n'; printf 'wave2c-err\\n' >&2", {
      onOutput: (_stream, chunk) => chunks.push(chunk)
    })
    expect(result.exitCode).toBe(0)
    expect(result.aborted).toBe(false)
    expect(result.stdout).toContain("wave2c-stdout")
    expect(result.stderr).toContain("wave2c-err")
    expect(result.contextBlock).toBe(
      formatBashEscapeContextBlock({
        command: result.command,
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode
      })
    )
    expect(chunks.join("")).toContain("wave2c-stdout")
  })

  it("supports pre-TTFT Esc history dedupe via removeLastIfMatches", () => {
    const history = new PromptHistoryController({ persist: false, initialEntries: ["first"] })
    history.push("second prompt")
    expect(history.getAll()).toEqual(["first", "second prompt"])
    expect(history.removeLastIfMatches("second prompt")).toBe(true)
    expect(history.getAll()).toEqual(["first"])
  })
})

describe("Wave 2C — Terminal Protocols, Selection-Aware Ctrl+C, Links & HUD (1F / R2-08 / R2-16)", () => {
  it("prioritizes copying active selection on Ctrl+C without aborting turn or exiting", () => {
    let clearedSelection = false
    let aborted = false
    let exited = false
    let copiedText = ""

    const outcome = handleSelectionAwareCtrlC({
      hasSelection: true,
      selectedText: "selected transcript text",
      clearSelection: () => {
        clearedSelection = true
      },
      copyText: (txt) => {
        copiedText = txt
        return { ok: true, method: "native", bytes: txt.length }
      },
      isTurnActive: true,
      onAbortTurn: () => {
        aborted = true
      },
      composerText: "draft",
      onClearComposer: () => {},
      lastCtrlCAt: 0,
      nowMs: 1000,
      onWarnExit: () => {},
      onExit: () => {
        exited = true
      }
    })

    expect(outcome.action).toBe("copied-selection")
    expect(copiedText).toBe("selected transcript text")
    expect(clearedSelection).toBe(true)
    expect(aborted).toBe(false)
    expect(exited).toBe(false)

    // Without selection: aborts turn -> clears composer -> warns -> double-press exits
    const abortOutcome = handleSelectionAwareCtrlC({
      hasSelection: false,
      selectedText: "",
      clearSelection: () => {},
      isTurnActive: true,
      onAbortTurn: () => {
        aborted = true
      },
      composerText: "",
      onClearComposer: () => {},
      lastCtrlCAt: 0,
      nowMs: 2000,
      onWarnExit: () => {},
      onExit: () => {
        exited = true
      }
    })
    expect(abortOutcome.action).toBe("aborted-turn")
    expect(aborted).toBe(true)

    const exitOutcome = handleSelectionAwareCtrlC({
      hasSelection: false,
      selectedText: "",
      clearSelection: () => {},
      isTurnActive: false,
      onAbortTurn: () => {},
      composerText: "",
      onClearComposer: () => {},
      lastCtrlCAt: 2000,
      nowMs: 2500,
      onWarnExit: () => {},
      onExit: () => {
        exited = true
      }
    })
    expect(exitOutcome.action).toBe("exited")
    expect(exited).toBe(true)
  })

  it("opens OSC 8 links locally, copies over SSH instead of calling open, and rejects unsafe URLs", () => {
    let spawned: { cmd: string; args: ReadonlyArray<string> } | undefined
    const localRes = openExternalLinkSafe("https://example.com/docs", {
      env: {},
      platform: "darwin",
      spawnOpen: (cmd, args) => {
        spawned = { cmd, args }
      }
    })
    expect(localRes.ok).toBe(true)
    expect(localRes.action).toBe("opened")
    expect(spawned).toEqual({ cmd: "open", args: ["https://example.com/docs"] })

    let osc52Written = ""
    const sshRes = openExternalLinkSafe("https://example.com/docs", {
      env: { SSH_CONNECTION: "1.2.3.4 5555 5.6.7.8 22" },
      platform: "darwin",
      copyOptions: {
        write: (seq) => {
          osc52Written = seq
        }
      },
      spawnOpen: () => {
        throw new Error("Must never invoke native opener over SSH!")
      }
    })
    expect(sshRes.ok).toBe(true)
    expect(sshRes.action).toBe("copied")
    expect(osc52Written).toContain("\x1b]52;c;")

    const badRes = openExternalLinkSafe("javascript:alert(1)")
    expect(badRes.ok).toBe(false)
    expect(badRes.action).toBe("rejected")
  })

  it("builds HUD footer with bright red bypassPermissions pill, context meter, git/bg/MCP badges & narrow responsive reflow", () => {
    const hud = buildHudFooterSnapshot({
      endpoint: {
        provider: "psionic-qwen4",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a",
        contextLimit: 100_000
      },
      mode: "local",
      permissionMode: "bypassPermissions",
      bashMode: true,
      untrustedWorkspace: true,
      gitBranch: "main",
      worktreeName: "oa-r2-2c",
      backgroundBashCount: 2,
      mcpConnectedCount: 1,
      mcpFailedCount: 1,
      estimatedContextTokens: 85_000,
      rightText: "esc interrupt · ctrl+o verbose",
      columns: 64,
      rows: 20,
      theme: DARKLIT_PSIONIC_THEME
    })

    const combinedText = hud.leftStyled.chunks.map((c) => c.text).join("")
    expect(combinedText).toContain("bypass permissions on")
    expect(combinedText).toContain("! bash mode")
    expect(combinedText).toContain("untrusted · /trust")
    expect(combinedText).toContain("oa-r2-2c/main")
    expect(combinedText).toContain("2 bg")
    expect(combinedText).toContain("1 MCP server failed")
    expect(combinedText).toContain("Context low")
    expect(hud.contextMeter?.severity).toBe("critical")
    // Narrow (<80 cols) flips to 2-row stacked column layout
    expect(hud.responsive.flexDirection).toBe("column")
    expect(hud.responsive.height).toBe(2)

    expect(formatStickyPromptText("Inspect the entire repository architecture", 28)).toMatch(/^❯ /)
    expect(formatJumpToBottomLabel(0)).toBe("↓ Jump to bottom")
    expect(formatJumpToBottomLabel(3)).toBe("↓ 3 new messages")

    expect(isThemePreferenceName("dark-daltonized")).toBe(true)
    expect(isThemePreferenceName("light-ansi")).toBe(true)
    expect(isThemePreferenceName("bogus-theme")).toBe(false)
  })
})

describe("Wave 2C — Tool Renderers, Bursts, Verbose Remount & Toasts (1G / 1C)", () => {
  it("tracks streaming Bash rolling tail, Myers edit diffs, and replay diff hydration", () => {
    const manager = new ChatAppToolStreamManager()
    manager.startTool({
      id: "t1",
      name: "bash",
      summary: "seq 1 10",
      rawArgs: JSON.stringify({ command: "seq 1 10" })
    })
    expect(manager.getRunningCount()).toBe(1)

    manager.updateProgress({
      id: "t1",
      name: "bash",
      detail: "streaming",
      chunk: "line1\nline2\nline3\nline4\nline5\nline6\nline7\n",
      stream: "stdout"
    })
    const liveInputs = manager.getCompletedInputs()
    expect(liveInputs[0]?.liveTail?.length).toBe(5)
    expect(liveInputs[0]?.liveTail?.[0]?.text).toBe("line3")
    expect(liveInputs[0]?.liveTail?.[4]?.text).toBe("line7")

    const finishedBash = manager.finishTool({
      id: "t1",
      name: "bash",
      summary: "seq 1 10",
      preview: "line1",
      ok: false,
      durationMs: 420,
      exitCode: 2
    })
    expect(manager.getRunningCount()).toBe(0)
    expect(finishedBash.exitCode).toBe(2)

    const collapsedPlan = renderToolCall(finishedBash, {
      theme: DARKLIT_PSIONIC_THEME,
      verbose: false
    })
    expect(collapsedPlan.truncatedLineCount).toBeGreaterThan(0)
    const verbosePlan = renderToolCall(finishedBash, {
      theme: DARKLIT_PSIONIC_THEME,
      verbose: true
    })
    expect(verbosePlan.truncatedLineCount).toBe(0)

    // Edit tool Myers diff + replay restoration
    manager.startTool({
      id: "t2",
      name: "edit",
      summary: "src/app.ts",
      rawArgs: JSON.stringify({
        filePath: "src/app.ts",
        oldString: "const x = 1\n",
        newString: "const x = 2\n"
      })
    })
    const finishedEdit = manager.finishTool({
      id: "t2",
      name: "edit",
      summary: "src/app.ts",
      preview: "Edited src/app.ts",
      ok: true,
      durationMs: 12
    })
    expect(finishedEdit.persistedDiff).toBeDefined()
    expect(finishedEdit.persistedDiff?.addedLines).toBe(1)
    expect(finishedEdit.persistedDiff?.removedLines).toBe(1)

    const replayed = restoredToolCallToRenderInput({
      id: "t2" as never,
      name: "edit",
      summary: "src/app.ts",
      ok: true,
      preview: "Edited src/app.ts",
      durationMs: 12,
      diff: finishedEdit.persistedDiff
    })
    expect(replayed.persistedDiff?.filePath).toBe("src/app.ts")
    manager.dispose()
  })

  it("remounts visible transcript items on Ctrl+O verbose toggle while preserving scrollTop", () => {
    let verbose = false
    let scrollTop = 25
    const mounted: Array<{ id: string; verbose: boolean }> = []
    const win = new VirtualizedTranscriptWindow<{ id: string; verbose: boolean }>({
      maxMountedItems: 4,
      scrollViewport: {
        getScrollTop: () => scrollTop,
        setScrollTop: (top) => {
          scrollTop = top
        }
      },
      container: {
        add: (node, idx) => {
          if (idx === undefined) mounted.push(node)
          else mounted.splice(idx, 0, node)
        },
        remove: (node) => {
          const i = mounted.indexOf(node)
          if (i >= 0) mounted.splice(i, 1)
        },
        insertBefore: (node, anchor) => {
          const i = mounted.indexOf(anchor)
          if (i >= 0) mounted.splice(i, 0, node)
          else mounted.push(node)
        }
      }
    })

    for (let i = 1; i <= 6; i += 1) {
      win.push({
        id: `turn-${i}`,
        kind: "turn",
        estimatedLines: 3,
        createNode: () => ({ id: `turn-${i}`, verbose })
      })
    }
    expect(mounted.every((m) => m.verbose === false)).toBe(true)

    verbose = true
    const remounted = win.remountVisible({ preserveScroll: true })
    expect(remounted.remounted).toBe(4)
    expect(mounted.every((m) => m.verbose === true)).toBe(true)
    expect(scrollTop).toBe(25)

    // Upward scroll loadEarlierWithScrollAdjustment increases scrollTop by prepended lines
    const earlier = win.loadEarlierWithScrollAdjustment(2, 0)
    expect(earlier.loaded).toBe(2)
    expect(earlier.scrollTopDelta).toBeGreaterThan(0)
    expect(scrollTop).toBe(earlier.adjustedScrollTop)
  })

  it("tracks ToastQueueController priority folding and StalledRetryTracker countdowns", () => {
    const queue = new ToastQueueController({ defaultDurationsMs: { low: 0, medium: 0, high: 0, immediate: 0 } })
    queue.push({ key: "k1", tier: "info", message: "Copied" })
    queue.push({ key: "k1", tier: "info", message: "Copied" })
    expect(queue.getSnapshot().active?.count).toBe(2)

    queue.push({ key: "err", tier: "error", message: "Server offline" })
    expect(queue.getSnapshot().active?.tier).toBe("error")
    queue.dispose()

    const parsed = parseRetryCountdownNotice("retrying 2/3 in 2500ms")
    expect(parsed).toEqual({
      attempt: 2,
      maxAttempts: 3,
      delayMs: 2500,
      reason: "retrying 2/3 in 2500ms"
    })

    const tracker = new StalledRetryTracker()
    tracker.startTurn(1000)
    expect(tracker.evaluate(2500).stalledSeverity).toBe("none")
    expect(tracker.evaluate(4500).stalledSeverity).toBe("warning")
    expect(tracker.evaluate(12000).stalledSeverity).toBe("error")

    // Tool execution suppresses stalled warning
    tracker.setActiveToolsCount(1, 12000)
    expect(tracker.evaluate(25000).stalledSeverity).toBe("none")

    tracker.setActiveToolsCount(0, 25000)
    tracker.scheduleRetry(parsed!, 25000)
    expect(tracker.evaluate(25500).retryCountdownLabel).toBe("Retrying in 2s (2/3)…")
  })
})

describe("Wave 2C — Unified Modal Stack, Esc+Esc Rewind & Structured Approvals (W0 + 1H)", () => {
  it("enforces modal priority (blocking TrustDialog over modal overlays) and Esc+Esc Rewind trigger", async () => {
    const mkKey = (name: string, sequence = "") => ({
      name,
      sequence,
      ctrl: false,
      meta: false,
      shift: false
    })
    const coordinator = createChatAppModalCoordinator()
    let rewindResult: string | undefined
    const store = new TurnSnapshotStore({ sessionId: "s1" })
    store.beginTurn({
      turn: 1,
      promptPreview: "refactor",
      historyLengthBefore: 0,
      turnsBefore: 0,
      transcriptHeadUuid: null
    })

    const rewind = createRewindModalDescriptor({
      store,
      onResolve: (res) => {
        rewindResult = res.action
      }
    })
    coordinator.pushDescriptor(rewind.descriptor)
    expect(coordinator.stack.top()?.descriptor.kind).toBe("rewind-modal")

    // Blocking TrustDialog preempts modal RewindModal and cannot be dismissed blindly via stack Esc
    let trustOutcome: string | undefined
    const trust = createTrustDialogDescriptor({
      cwd: process.cwd(),
      onResolve: (res) => {
        trustOutcome = res.action
      }
    })
    coordinator.pushDescriptor(trust.descriptor)
    expect(coordinator.hasBlocking()).toBe(true)
    expect(coordinator.stack.top()?.descriptor.kind).toBe("trust-dialog")

    // Confirm option 1 ("trust") -> closes TrustDialog and exposes RewindModal underneath
    coordinator.dispatchKey(mkKey("1", "1"))
    expect(trustOutcome).toBe("trust")
    expect(coordinator.hasBlocking()).toBe(false)
    expect(coordinator.stack.top()?.descriptor.kind).toBe("rewind-modal")

    // Esc closes RewindModal
    coordinator.dispatchKey(mkKey("escape"))
    expect(rewindResult).toBe("cancel")
    expect(coordinator.isOpen()).toBe(false)

    // DoubleEscDetector triggers within 450ms window
    const doubleEsc = new DoubleEscDetector({ windowMs: 450 })
    expect(doubleEsc.recordEscape(1000)).toBe(false)
    expect(doubleEsc.recordEscape(1300)).toBe(true)
    expect(doubleEsc.recordEscape(1400)).toBe(false)

    // PlanApprovalModal & QuestionModal stack cleanly
    let planApproved = false
    const plan = createPlanApprovalModalDescriptor({
      request: {
        sessionId: "s1",
        planPath: "/tmp/plan.md",
        planContent: "# Plan\n- Step 1",
        allowedPrompts: [],
        revisionCount: 0
      },
      onResolve: (d) => {
        planApproved = d.approved
      }
    })
    coordinator.pushDescriptor(plan.descriptor)
    expect(coordinator.stack.top()?.descriptor.kind).toBe("plan-approval-modal")
    coordinator.dispatchKey(mkKey("2", "2"))
    expect(planApproved).toBe(true)

    let questionAnswered = false
    const question = createQuestionModalDescriptor({
      request: {
        questions: [
          {
            header: "Target",
            question: "Which target?",
            multiSelect: false,
            options: [
              { label: "Local", description: "Local Psionic" },
              { label: "Skip", description: "Skip step" }
            ]
          }
        ]
      },
      onResolve: (resp) => {
        questionAnswered = resp.status === "submitted" && resp.details.length === 1
      }
    })
    coordinator.pushDescriptor(question.descriptor)
    expect(coordinator.stack.top()?.descriptor.kind).toBe("question-modal")
    coordinator.dispatchKey(mkKey("return"))
    coordinator.dispatchKey(mkKey("return"))
    expect(questionAnswered).toBe(true)

    // Structured ApprovalQueueController with Shift+Tab auto-accept
    let switchedMode: string | undefined
    const approvals = new ApprovalQueueController({
      typingGuardWindowMs: 0,
      onSwitchPermissionMode: (mode) => {
        switchedMode = mode
      }
    })
    const decisionPromise = approvals.enqueueStructured({
      toolName: "edit",
      summary: "src/app.ts",
      rawArgs: JSON.stringify({ filePath: "src/app.ts", oldString: "a", newString: "b" })
    })
    approvals.handleKey({ name: "tab", shift: true })
    const structured = await decisionPromise
    expect(structured.kind).toBe("allow")
    expect(structured.switchToMode).toBe("acceptEdits")
    expect(switchedMode).toBe("acceptEdits")
  })

  it("preserves v0.2 local-only purity and 49a3b82066 /export isMidTurn idle confirmation in chatApp.ts", () => {
    const src = fs.readFileSync(CHAT_APP_SOURCE_PATH, "utf8")
    // Zero runtime static imports of cloud/remote/otel/updater/tbench modules
    const runtimeImportLines = src
      .split("\n")
      .filter((line) => /^import\s+(?!type\b)/.test(line))
      .join("\n")
    expect(runtimeImportLines).not.toMatch(
      /(openagentsAuth|customProviders|rsiCloud|telemetry\/otel|remote\/|proxy\/|updateCli|chat\/tbench\.ts|containerTools|containerTactics)/
    )
    // Preserves /export isMidTurn confirmation in activityText
    expect(src).toContain("const isMidTurn = options.isMidTurn ?? (session?.hasActiveTurn() ?? false)")
    expect(src).toContain("Exported ${path.basename(exported.filePath)}")
    // Preserves backward-compatible launchChatTui export
    expect(src).toContain("export async function launchChatTui(options: LaunchChatTuiOptions = {}): Promise<void>")
  })
})
