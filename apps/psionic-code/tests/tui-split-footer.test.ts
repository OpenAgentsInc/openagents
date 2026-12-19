/**
 * Wave 3B (`#14805`) — Unit, headless `@opentui/core@0.9.18` `createTestRenderer`,
 * and real bounded PTY (`psionic-code --classic`) verification for `split-footer` mode:
 * - Progressive block-safe `SplitFooterScrollbackStream` (`ScrollbackSurface`, `settle()`,
 *   `commitRows()`, `MarkdownRenderable.committedBlockCount`, microtask delta coalescing)
 * - Dynamic `StickyFooterController` (`composer`, `autocomplete`, `approval`, `picker`,
 *   `question`, `subagent`) with zero `scrollBox` mounted inside `footerHeight`
 * - Strict `externalOutputMode` <-> `screenMode` transition & shutdown ordering
 * - Debounced (`250ms`) terminal resize replay (`resetSplitFooterForReplay({ clearSavedLines: true })`),
 *   `/clear` replay, and live `/tui classic` <-> `/tui fullscreen` switching
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type { ScreenMode } from "@opentui/core"
import { describe, expect, it } from "vitest"
import {
  SPLIT_FOOTER_INITIAL_HEIGHT,
  SPLIT_FOOTER_RESIZE_DEBOUNCE_MS,
  computeSplitFooterDesiredHeight,
  resolveSplitFooterActiveView
} from "../src/tui/layout.ts"
import {
  buildSplitFooterRendererInit,
  coalesceSplitFooterCommit,
  transitionRendererScreenMode,
  type ScreenModeControllableRenderer,
  type SplitFooterCommit
} from "../src/tui/splitFooter/index.ts"

const PKG_DIR = path.resolve(import.meta.dirname, "..")

function runBunRendererJson<T>(script: string, timeoutMs = 25_000): T {
  const out = execFileSync("bun", ["-e", script], {
    cwd: PKG_DIR,
    encoding: "utf8",
    timeout: timeoutMs,
    env: { ...process.env, SSH_CONNECTION: "1" }
  }).trim()
  const lastLine = out.split("\n").pop() ?? "{}"
  return JSON.parse(lastLine) as T
}

describe("Wave 3B (#14805) — Pure Split-Footer Geometry, Coalescing & Protocol Ordering", () => {
  it("computes dynamic sticky footer heights across composer, autocomplete, approval, picker, question, and subagent states without ever mounting scrollBox", () => {
    expect(resolveSplitFooterActiveView({})).toBe("composer")
    expect(resolveSplitFooterActiveView({ hasAutocomplete: true })).toBe("autocomplete")
    expect(resolveSplitFooterActiveView({ hasAutocomplete: true, hasPendingApproval: true })).toBe(
      "approval"
    )
    expect(resolveSplitFooterActiveView({ isViewingSubagent: true, hasAutocomplete: true })).toBe(
      "subagent"
    )
    expect(resolveSplitFooterActiveView({ hasPicker: true, isViewingSubagent: true })).toBe(
      "picker"
    )
    expect(resolveSplitFooterActiveView({ hasQuestionOrModal: true, hasPicker: true })).toBe(
      "question"
    )

    const baseComposer = computeSplitFooterDesiredHeight({
      terminalHeight: 32,
      terminalWidth: 100,
      composerLines: 1
    })
    expect(baseComposer).toEqual({
      activeView: "composer",
      mountViewportInFooter: false,
      mountScrollBoxInFooter: false,
      desiredHeight: SPLIT_FOOTER_INITIAL_HEIGHT,
      footerHeight: SPLIT_FOOTER_INITIAL_HEIGHT
    })

    const multilineComposer = computeSplitFooterDesiredHeight({
      terminalHeight: 32,
      terminalWidth: 100,
      composerLines: 4
    })
    expect(multilineComposer.footerHeight).toBe(8)
    expect(multilineComposer.mountViewportInFooter).toBe(false)
    expect(multilineComposer.mountScrollBoxInFooter).toBe(false)

    const narrowComposer = computeSplitFooterDesiredHeight({
      terminalHeight: 32,
      terminalWidth: 64,
      composerLines: 1
    })
    expect(narrowComposer.footerHeight).toBe(SPLIT_FOOTER_INITIAL_HEIGHT + 1)

    const autocomplete = computeSplitFooterDesiredHeight({
      terminalHeight: 32,
      terminalWidth: 100,
      composerLines: 1,
      hasAutocomplete: true,
      autocompleteRows: 6
    })
    expect(autocomplete.activeView).toBe("autocomplete")
    expect(autocomplete.mountViewportInFooter).toBe(false)
    expect(autocomplete.footerHeight).toBe(baseComposer.footerHeight + 6)

    const approval = computeSplitFooterDesiredHeight({
      terminalHeight: 32,
      terminalWidth: 100,
      composerLines: 1,
      hasPendingApproval: true,
      approvalRows: 9
    })
    expect(approval.activeView).toBe("approval")
    expect(approval.mountViewportInFooter).toBe(false)
    expect(approval.footerHeight).toBe(baseComposer.footerHeight + 9)

    for (const overlayCase of [
      { flag: { hasQuestionOrModal: true }, expected: "question" as const },
      { flag: { hasPicker: true }, expected: "picker" as const },
      { flag: { isViewingSubagent: true }, expected: "subagent" as const }
    ]) {
      const geom = computeSplitFooterDesiredHeight({
        terminalHeight: 30,
        terminalWidth: 100,
        composerLines: 1,
        ...overlayCase.flag
      })
      expect(geom.activeView).toBe(overlayCase.expected)
      expect(geom.mountViewportInFooter).toBe(true)
      expect(geom.mountScrollBoxInFooter).toBe(false)
      expect(geom.footerHeight).toBeGreaterThanOrEqual(12)
      expect(geom.footerHeight).toBeLessThanOrEqual(30)
    }

    // Clamps safely on short terminals so composer leaves >=1 row of scrollback above
    const cramped = computeSplitFooterDesiredHeight({
      terminalHeight: 8,
      terminalWidth: 80,
      composerLines: 8
    })
    expect(cramped.footerHeight).toBe(7)
    expect(SPLIT_FOOTER_RESIZE_DEBOUNCE_MS).toBe(250)
  })

  it("coalesces bursty progress deltas for the same part while keeping distinct parts and final commits separate", () => {
    const p1: SplitFooterCommit = {
      kind: "assistant",
      phase: "progress",
      text: "Hello ",
      partId: "step-1:prose",
      turnId: 1
    }
    const p2: SplitFooterCommit = {
      kind: "assistant",
      phase: "progress",
      text: "world!",
      partId: "step-1:prose",
      turnId: 1
    }
    const pFinal: SplitFooterCommit = {
      kind: "assistant",
      phase: "final",
      text: "",
      partId: "step-1:prose",
      turnId: 1
    }
    const otherPart: SplitFooterCommit = {
      kind: "assistant",
      phase: "progress",
      text: "Next",
      partId: "step-2:prose",
      turnId: 1
    }

    expect(coalesceSplitFooterCommit(p1, p2)).toEqual({
      kind: "assistant",
      phase: "progress",
      text: "Hello world!",
      partId: "step-1:prose",
      turnId: 1
    })
    expect(coalesceSplitFooterCommit(p1, pFinal)).toBeUndefined()
    expect(coalesceSplitFooterCommit(p1, otherPart)).toBeUndefined()
  })

  it("enforces strict @opentui/core@0.9.18 externalOutputMode <-> screenMode transition ordering", () => {
    const splitInit = buildSplitFooterRendererInit("split-footer", { TERM: "xterm-256color" })
    expect(splitInit).toEqual({
      screenMode: "split-footer",
      footerHeight: SPLIT_FOOTER_INITIAL_HEIGHT,
      externalOutputMode: "capture-stdout",
      useMouse: false,
      clearOnShutdown: false
    })

    const altInit = buildSplitFooterRendererInit("alternate-screen", { TERM: "xterm-256color" })
    expect(altInit).toEqual({
      screenMode: "alternate-screen",
      useMouse: true
    })

    const transitions: Array<string> = []
    let currentScreen: ScreenMode = "alternate-screen"
    let currentExternal: "capture-stdout" | "passthrough" = "passthrough"
    let currentFooterHeight = 10
    let currentMouse = true

    const strictRenderer: ScreenModeControllableRenderer = {
      get screenMode() {
        return currentScreen
      },
      set screenMode(next: ScreenMode) {
        if (currentExternal === "capture-stdout" && next !== "split-footer") {
          throw new Error('externalOutputMode "capture-stdout" requires screenMode "split-footer"')
        }
        transitions.push(`screenMode=${next}`)
        currentScreen = next
      },
      get externalOutputMode() {
        return currentExternal
      },
      set externalOutputMode(next: "capture-stdout" | "passthrough") {
        if (next === "capture-stdout" && currentScreen !== "split-footer") {
          throw new Error('externalOutputMode "capture-stdout" requires screenMode "split-footer"')
        }
        transitions.push(`externalOutputMode=${next}`)
        currentExternal = next
      },
      get footerHeight() {
        return currentFooterHeight
      },
      set footerHeight(next: number) {
        transitions.push(`footerHeight=${next}`)
        currentFooterHeight = next
      },
      get useMouse() {
        return currentMouse
      },
      set useMouse(next: boolean) {
        transitions.push(`useMouse=${String(next)}`)
        currentMouse = next
      }
    }

    // 1. Entering split-footer (`/tui classic`): screenMode MUST be set BEFORE externalOutputMode
    expect(transitionRendererScreenMode(strictRenderer, "split-footer", { footerHeight: 5 })).toBe(
      true
    )
    expect(currentScreen).toBe("split-footer")
    expect(currentExternal).toBe("capture-stdout")
    expect(currentFooterHeight).toBe(5)
    expect(currentMouse).toBe(false)
    expect(transitions.indexOf("screenMode=split-footer")).toBeLessThan(
      transitions.indexOf("externalOutputMode=capture-stdout")
    )

    transitions.length = 0

    // 2. Leaving split-footer (`/tui fullscreen`): externalOutputMode="passthrough" MUST come BEFORE screenMode="alternate-screen"
    expect(
      transitionRendererScreenMode(strictRenderer, "alternate-screen", {
        env: { TERM: "xterm-256color" }
      })
    ).toBe(true)
    expect(currentScreen).toBe("alternate-screen")
    expect(currentExternal).toBe("passthrough")
    expect(currentMouse).toBe(true)
    expect(transitions.indexOf("externalOutputMode=passthrough")).toBeLessThan(
      transitions.indexOf("screenMode=alternate-screen")
    )
  })
})

describe("Wave 3B (#14805) — Headless @opentui/core@0.9.18 createTestRenderer & Real PTY Verification", () => {
  it("flushes completed Markdown blocks progressively via committedBlockCount + commitRows(), holds open fences, streams text/code rows without duplication, and coalesces microtask bursts", () => {
    const result = runBunRendererJson<{
      readonly coalescedCount: number
      readonly activeSurfacesMidStream: number
      readonly midStreamOutput: string
      readonly afterDoneOutput: string
      readonly activeSurfacesAfterDone: number
      readonly textMidOutput: string
      readonly textFinalOutput: string
      readonly codeMidOutput: string
      readonly codeFinalOutput: string
    }>(`
      import { destroyTreeSitterClient } from "@opentui/core"
      import { MockTreeSitterClient, createTestRenderer } from "@opentui/core/testing"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { SplitFooterScrollbackStream } from "./src/tui/splitFooter/index.ts"

      const setup = await createTestRenderer({
        width: 72,
        height: 24,
        screenMode: "split-footer",
        footerHeight: 5,
        externalOutputMode: "capture-stdout",
        useMouse: false,
        clearOnShutdown: false
      })

      try {
        const mockTs = new MockTreeSitterClient({ autoResolveTimeout: 0 })
        mockTs.setMockResult({ highlights: [] })
        const stream = new SplitFooterScrollbackStream(setup.renderer, PSIONIC_DARK_THEME, {
          wrotePriorOutput: false,
          treeSitterClient: mockTs
        })

        // 1. User prompt flushes immediately on submit
        await stream.append({ kind: "user", text: "Explain progressive scrollback" })
        await setup.renderOnce()
        const promptText = setup.externalOutput.takeText()
        if (!promptText.includes("Explain progressive scrollback")) {
          throw new Error("Expected user prompt in scrollback immediately: " + JSON.stringify(promptText))
        }

        // 2. Synchronous burst of 15 token deltas: completed paragraph + OPEN code fence
        const tokens = [
          "First ", "completed ", "paragraph ", "flushes ", "early.\\n\\n",
          "\`\`\`ts\\n", "export ", "const ", "answer ", "= ", "42\\n",
          "const ", "pending ", "= ", "true"
        ]
        for (const tok of tokens) {
          stream.enqueue({
            kind: "assistant",
            phase: "progress",
            text: tok,
            partId: "step-1:prose",
            turnId: 1
          })
        }
        await stream.idle()
        await setup.renderOnce()

        const coalescedCount = stream.getCoalescedDeltaCount()
        const activeSurfacesMidStream = stream.getActiveSurfaceCount()
        const midStreamOutput = setup.externalOutput.takeText()

        // Close the code fence and finish with a trailing paragraph
        await stream.append({
          kind: "assistant",
          phase: "progress",
          text: "\\n\`\`\`\\n\\nFinal closing paragraph.",
          partId: "step-1:prose",
          turnId: 1
        })
        await stream.append({
          kind: "assistant",
          phase: "final",
          text: "",
          partId: "step-1:prose",
          turnId: 1
        })
        await setup.renderOnce()
        const afterDoneOutput = setup.externalOutput.takeText()
        const activeSurfacesAfterDone = stream.getActiveSurfaceCount()

        // 3. Progressive streaming tool-stream (TextRenderable: commits 0 .. height - 1)
        await stream.append({
          kind: "tool-stream",
          phase: "progress",
          toolName: "bash",
          text: "alpha-row-1\\nbeta-row-2\\ngamma-partial",
          partId: "tool-bash-1",
          turnId: 1
        })
        await setup.renderOnce()
        const textMidOutput = setup.externalOutput.takeText()

        await stream.append({
          kind: "tool-stream",
          phase: "final",
          toolName: "bash",
          text: "-complete",
          partId: "tool-bash-1",
          turnId: 1
        })
        await setup.renderOnce()
        const textFinalOutput = setup.externalOutput.takeText()

        // 4. Progressive streaming CodeRenderable (0 .. height - 1)
        await stream.append({
          kind: "code",
          phase: "progress",
          filetype: "typescript",
          text: "const lineOne = 1\\nconst lineTwo = 2\\nconst lineThree",
          partId: "code-1",
          turnId: 1
        })
        await setup.renderOnce()
        const codeMidOutput = setup.externalOutput.takeText()

        await stream.append({
          kind: "code",
          phase: "final",
          filetype: "typescript",
          text: " = 3",
          partId: "code-1",
          turnId: 1
        })
        await setup.renderOnce()
        const codeFinalOutput = setup.externalOutput.takeText()

        stream.destroy()
        setup.renderer.externalOutputMode = "passthrough"
        setup.renderer.screenMode = "main-screen"
        await setup.dispose()
        destroyTreeSitterClient()

        console.log(JSON.stringify({
          coalescedCount,
          activeSurfacesMidStream,
          midStreamOutput,
          afterDoneOutput,
          activeSurfacesAfterDone,
          textMidOutput,
          textFinalOutput,
          codeMidOutput,
          codeFinalOutput
        }))
      } catch (err) {
        try {
          if (setup.renderer.externalOutputMode === "capture-stdout") setup.renderer.externalOutputMode = "passthrough"
          if (setup.renderer.screenMode === "split-footer") setup.renderer.screenMode = "main-screen"
          await setup.dispose()
        } catch {}
        destroyTreeSitterClient()
        throw err
      }
    `)

    // Synchronous 15-token burst coalesced into a single ScrollbackSurface pass
    expect(result.coalescedCount).toBe(14)
    expect(result.activeSurfacesMidStream).toBe(1)
    expect(result.activeSurfacesAfterDone).toBe(0)

    // Completed paragraph flushed mid-stream while open code fence stayed retained
    expect(result.midStreamOutput).toContain("First completed paragraph flushes early.")
    expect(result.midStreamOutput).not.toContain("export const answer = 42")

    // On Done, code fence + final paragraph flushed WITHOUT duplicating the first paragraph!
    expect(result.afterDoneOutput).toContain("export const answer = 42")
    expect(result.afterDoneOutput).toContain("const pending = true")
    expect(result.afterDoneOutput).toContain("Final closing paragraph.")
    expect(result.afterDoneOutput).not.toContain("First completed paragraph flushes early.")

    // Progressive TextRenderable tool-stream: completed lines flush mid-stream, partial held until Done, zero duplication
    expect(result.textMidOutput).toContain("alpha-row-1")
    expect(result.textMidOutput).toContain("beta-row-2")
    expect(result.textMidOutput).not.toContain("gamma-partial")
    expect(result.textFinalOutput).toContain("gamma-partial-complete")
    expect(result.textFinalOutput).not.toContain("alpha-row-1")
    expect(result.textFinalOutput).not.toContain("beta-row-2")

    // Progressive CodeRenderable: completed lines flush mid-stream, partial held until Done, zero duplication
    expect(result.codeMidOutput).toContain("const lineOne = 1")
    expect(result.codeMidOutput).toContain("const lineTwo = 2")
    expect(result.codeMidOutput).not.toContain("const lineThree")
    expect(result.codeFinalOutput).toContain("const lineThree = 3")
    expect(result.codeFinalOutput).not.toContain("const lineOne = 1")
  })

  it("keeps scrollBox unmounted in split-footer sticky footer, resizes footerHeight across all views, and replays multi-round turns on debounced RESIZE, /clear, and live /tui mode toggles with zero duplication", () => {
    const result = runBunRendererJson<{
      readonly hasScrollBoxInSplitFooter: boolean
      readonly restFooterHeight: number
      readonly multilineFooterHeight: number
      readonly autocompleteFooterHeight: number
      readonly approvalFooterHeight: number
      readonly questionFooterHeight: number
      readonly pickerFooterHeight: number
      readonly subagentFooterHeight: number
      readonly resetReplayCallsOnBurstResize: number
      readonly replayOutput: string
      readonly postResizeTailOutput: string
      readonly clearReplayCalls: number
      readonly clearOutput: string
      readonly fullscreenExternalMode: string
      readonly fullscreenScreenMode: string
      readonly hasScrollBoxInFullscreen: boolean
      readonly backToClassicScreenMode: string
      readonly backToClassicExternalMode: string
      readonly hasScrollBoxBackInClassic: boolean
    }>(`
      import { BoxRenderable, TextRenderable, destroyTreeSitterClient } from "@opentui/core"
      import { MockTreeSitterClient, createTestRenderer } from "@opentui/core/testing"
      import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { createTranscriptController } from "./src/tui/transcriptController.ts"
      import {
        SplitFooterController,
        shutdownSplitFooterRenderer
      } from "./src/tui/splitFooter/index.ts"

      function containsNodeById(node, targetId) {
        if (node.id === targetId) return true
        if (typeof node.getChildren === "function") {
          for (const child of node.getChildren()) {
            if (containsNodeById(child, targetId)) return true
          }
        }
        return false
      }

      const setup = await createTestRenderer({
        width: 100,
        height: 30,
        screenMode: "split-footer",
        footerHeight: 5,
        externalOutputMode: "capture-stdout",
        useMouse: false,
        clearOnShutdown: false
      })

      try {
        const { renderer } = setup
        const mockTs = new MockTreeSitterClient({ autoResolveTimeout: 0 })
        mockTs.setMockResult({ highlights: [] })

        let resetReplayCalls = 0
        const origReset = renderer.resetSplitFooterForReplay.bind(renderer)
        renderer.resetSplitFooterForReplay = (opts) => {
          resetReplayCalls += 1
          try {
            origReset(opts)
          } catch {
            /* test renderer without full PTY setup */
          }
        }

        let modalOpen = false
        let pickerOpen = false
        let viewingSubagent = false
        let pendingApproval = false

        const layout = createTuiShellLayout(renderer, PSIONIC_DARK_THEME, "local", "Ask anything…")
        let baseTranscriptRef

        const splitFooter = new SplitFooterController({
          renderer,
          initialMode: "split-footer",
          refs: {
            shell: layout.shell,
            viewportBox: layout.viewportBox,
            transcriptViewportBox: layout.transcriptViewportBox,
            subagentScrollBox: layout.subagentScrollBox,
            resumePickerBox: layout.resumePickerBox,
            overlayPickerBox: layout.overlayPickerBox,
            modalOverlayBox: layout.modalOverlayBox,
            input: layout.input,
            footerBar: layout.footerBar,
            toastSlotBox: layout.toastSlotBox,
            statusLineBox: layout.statusLineBox,
            agentPanelBox: layout.agentPanelBox,
            autocompleteBox: layout.autocompleteBox,
            queueBarBox: layout.queueBarBox,
            approvalPanelBox: layout.approvalPanelBox
          },
          probes: {
            isClosing: () => false,
            hasModalOpen: () => modalOpen,
            hasPickerOpen: () => pickerOpen,
            isViewingSubagent: () => viewingSubagent,
            hasPendingApproval: () => pendingApproval
          },
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getCwd: () => "/tmp/ws",
          getHomeDir: () => "/tmp",
          getGitBranch: () => "main",
          getShowThinking: () => true,
          getShowTokenSpeed: () => true,
          getCollapsedReadGroups: () => true,
          getToolRenderContext: () => baseTranscriptRef.buildToolRenderContext(),
          wrotePriorOutput: false,
          resizeDebounceMs: 40,
          treeSitterClient: mockTs,
          env: { TERM: "xterm-256color" }
        })

        const baseTranscript = createTranscriptController({
          renderer,
          scrollBox: layout.scrollBox,
          stickyPromptBar: layout.stickyPromptBar,
          stickyPromptText: layout.stickyPromptText,
          jumpToBottomBar: layout.jumpToBottomBar,
          jumpToBottomText: layout.jumpToBottomText,
          isClosing: () => false,
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getReducedMotion: () => true,
          getCollapsedReadGroups: () => true,
          getShowTokenSpeed: () => true,
          emitToScrollbackIfSplitFooter: () => {},
          buildWelcomeNode: () => new BoxRenderable(renderer, { width: "100%", height: 3 }),
          onWelcomeUnmounted: () => {},
          pushToast: () => "t1",
          updateSpinnerVerb: () => {},
          onResetSubagentView: () => {},
          onChromeUpdated: () => {}
        })
        baseTranscriptRef = baseTranscript
        const transcript = splitFooter.bindTranscript(baseTranscript)

        await setup.renderOnce()
        const hasScrollBoxInSplitFooter = containsNodeById(renderer.root, "psionic-transcript")
        const restFooterHeight = renderer.footerHeight

        // Multiline composer height growth & shrink
        layout.input.editBuffer.setText("line 1\\nline 2\\nline 3\\nline 4")
        splitFooter.syncStickyFooter()
        const multilineFooterHeight = renderer.footerHeight
        layout.input.editBuffer.setText("")
        splitFooter.syncStickyFooter()

        // Slash/mention autocomplete height
        for (let i = 0; i < 5; i += 1) {
          layout.autocompleteBox.add(new TextRenderable(renderer, { content: "/cmd-" + i, height: 1 }))
        }
        splitFooter.syncStickyFooter()
        const autocompleteFooterHeight = renderer.footerHeight
        for (const c of [...layout.autocompleteBox.getChildren()]) layout.autocompleteBox.remove(c)
        splitFooter.syncStickyFooter()

        // Tool approval panel height
        pendingApproval = true
        layout.approvalPanelBox.add(new BoxRenderable(renderer, { width: "100%", height: 7 }))
        splitFooter.syncStickyFooter()
        const approvalFooterHeight = renderer.footerHeight
        pendingApproval = false
        for (const c of [...layout.approvalPanelBox.getChildren()]) layout.approvalPanelBox.remove(c)
        splitFooter.syncStickyFooter()

        // Question modal, picker, and subagent views
        modalOpen = true
        splitFooter.syncStickyFooter()
        const questionFooterHeight = renderer.footerHeight
        if (containsNodeById(renderer.root, "psionic-transcript")) {
          throw new Error("scrollBox must not mount during question modal in split-footer")
        }
        modalOpen = false

        pickerOpen = true
        splitFooter.syncStickyFooter()
        const pickerFooterHeight = renderer.footerHeight
        pickerOpen = false

        viewingSubagent = true
        splitFooter.syncStickyFooter()
        const subagentFooterHeight = renderer.footerHeight
        viewingSubagent = false
        splitFooter.syncStickyFooter()

        // Multi-round Turn 1 (completed) + Turn 2 (in-flight mid-stream)
        transcript.appendWelcomeHeader()
        transcript.appendUserMessage("Audit auth flow")
        const t1 = transcript.beginLiveTurn(1)
        t1.setLiveState({ accumulatedReasoning: "Round 1 thinking trace" })
        t1.setLiveState({ accumulated: "Round 1 pre-tool prose" })
        t1.resetRoundBlocksForNextStep()
        t1.liveToolManager.startTool({ id: "call-1", name: "read", summary: "src/auth.ts" })
        const doneTool1 = t1.liveToolManager.finishTool({
          id: "call-1",
          name: "read",
          summary: "src/auth.ts",
          preview: "read 48 lines",
          ok: true,
          durationMs: 12
        })
        t1.setLiveState({ accumulated: "Turn 1 final conclusion." })
        t1.finalizeTurnItem({
          reasoning: "",
          preToolSteps: [{ reasoning: "Round 1 thinking trace", prose: "Round 1 pre-tool prose", toolCountBeforeNext: 0 }],
          tools: [doneTool1],
          reply: "Turn 1 final conclusion.",
          metrics: { elapsedMs: 900, outputTokens: 64, tokensPerSecond: 71.1, estimated: false }
        })
        t1.dispose()

        // Turn 2 in-flight: pre-tool step + tool + active Round 2 with 1 committed paragraph & 1 open code fence!
        transcript.appendUserMessage("Patch auth bug")
        const t2 = transcript.beginLiveTurn(2)
        t2.setLiveState({ accumulated: "Turn 2 pre-tool plan" })
        t2.resetRoundBlocksForNextStep()
        t2.liveToolManager.startTool({ id: "call-2", name: "bash", summary: "pnpm test" })
        t2.liveToolManager.finishTool({
          id: "call-2",
          name: "bash",
          summary: "pnpm test",
          preview: "12 passed",
          ok: true,
          durationMs: 320
        })
        t2.setLiveState({
          accumulated: "Turn 2 committed paragraph.\\n\\n\`\`\`ts\\nconst fixed = "
        })

        await splitFooter.idle()
        await setup.renderOnce()
        // Drain pre-resize output so we inspect the clean resize replay output
        setup.externalOutput.clear()

        // Burst of 3 terminal resizes within debounce window -> must coalesce into 1 replay!
        setup.resize(92, 28)
        setup.resize(84, 26)
        setup.resize(78, 26)
        await new Promise((r) => setTimeout(r, 90))
        await splitFooter.idle()
        await setup.renderOnce()

        const resetReplayCallsOnBurstResize = resetReplayCalls
        const replayOutput = setup.externalOutput.takeText()

        // Finish Turn 2 after resize -> open fence closes & flushes ONCE without repeating pre-resize blocks!
        t2.setLiveState({
          accumulated: "Turn 2 committed paragraph.\\n\\n\`\`\`ts\\nconst fixed = true\\n\`\`\`\\n\\nTurn 2 done."
        })
        t2.finalizeTurnItem({
          reasoning: "",
          preToolSteps: [{ prose: "Turn 2 pre-tool plan", toolCountBeforeNext: 0 }],
          tools: t2.liveToolManager.getCompletedInputs(),
          reply: "Turn 2 committed paragraph.\\n\\n\`\`\`ts\\nconst fixed = true\\n\`\`\`\\n\\nTurn 2 done."
        })
        t2.dispose()
        await splitFooter.idle()
        await setup.renderOnce()
        const postResizeTailOutput = setup.externalOutput.takeText()

        // /clear replay
        const beforeClearCalls = resetReplayCalls
        transcript.clearForNewSession()
        await splitFooter.idle()
        await setup.renderOnce()
        const clearReplayCalls = resetReplayCalls - beforeClearCalls
        const clearOutput = setup.externalOutput.takeText()

        // Live /tui fullscreen -> /tui classic switch
        transcript.appendUserMessage("Post-clear turn")
        await splitFooter.idle()
        await setup.renderOnce()
        setup.externalOutput.clear()

        splitFooter.switchScreenModeLive("alternate-screen")
        await setup.renderOnce()
        const fullscreenExternalMode = renderer.externalOutputMode
        const fullscreenScreenMode = renderer.screenMode
        const hasScrollBoxInFullscreen = containsNodeById(renderer.root, "psionic-transcript")

        splitFooter.switchScreenModeLive("split-footer")
        await splitFooter.idle()
        await setup.renderOnce()
        const backToClassicScreenMode = renderer.screenMode
        const backToClassicExternalMode = renderer.externalOutputMode
        const hasScrollBoxBackInClassic = containsNodeById(renderer.root, "psionic-transcript")

        transcript.dispose()
        await shutdownSplitFooterRenderer(renderer)
        await setup.dispose()
        destroyTreeSitterClient()

        console.log(JSON.stringify({
          hasScrollBoxInSplitFooter,
          restFooterHeight,
          multilineFooterHeight,
          autocompleteFooterHeight,
          approvalFooterHeight,
          questionFooterHeight,
          pickerFooterHeight,
          subagentFooterHeight,
          resetReplayCallsOnBurstResize,
          replayOutput,
          postResizeTailOutput,
          clearReplayCalls,
          clearOutput,
          fullscreenExternalMode,
          fullscreenScreenMode,
          hasScrollBoxInFullscreen,
          backToClassicScreenMode,
          backToClassicExternalMode,
          hasScrollBoxBackInClassic
        }))
      } catch (err) {
        try {
          await shutdownSplitFooterRenderer(setup.renderer)
          await setup.dispose()
        } catch {}
        destroyTreeSitterClient()
        throw err
      }
    `)

    // 1. Sticky footer never mounts scrollBox in split-footer mode and resizes dynamically
    expect(result.hasScrollBoxInSplitFooter).toBe(false)
    expect(result.restFooterHeight).toBe(5)
    expect(result.multilineFooterHeight).toBe(8)
    expect(result.autocompleteFooterHeight).toBeGreaterThan(result.restFooterHeight)
    expect(result.approvalFooterHeight).toBeGreaterThan(result.restFooterHeight)
    expect(result.questionFooterHeight).toBeGreaterThanOrEqual(14)
    expect(result.pickerFooterHeight).toBeGreaterThanOrEqual(12)
    expect(result.subagentFooterHeight).toBeGreaterThanOrEqual(12)

    // 2. Burst of 3 resizes debounced into 1 resetSplitFooterForReplay call
    expect(result.resetReplayCallsOnBurstResize).toBe(1)

    // 3. Chronological ordering + zero duplication on resize replay (including in-flight Turn 2!)
    const idxPrompt1 = result.replayOutput.indexOf("Audit auth flow")
    const idxThink1 = result.replayOutput.indexOf("Round 1 thinking trace")
    const idxPreProse1 = result.replayOutput.indexOf("Round 1 pre-tool prose")
    const idxTool1 = result.replayOutput.indexOf("src/auth.ts")
    const idxFinal1 = result.replayOutput.indexOf("Turn 1 final conclusion.")
    const idxPrompt2 = result.replayOutput.indexOf("Patch auth bug")
    const idxPreProse2 = result.replayOutput.indexOf("Turn 2 pre-tool plan")
    const idxTool2 = result.replayOutput.indexOf("pnpm test")
    const idxPara2 = result.replayOutput.indexOf("Turn 2 committed paragraph.")

    expect(idxPrompt1).toBeGreaterThanOrEqual(0)
    expect(idxThink1).toBeGreaterThan(idxPrompt1)
    expect(idxPreProse1).toBeGreaterThan(idxThink1)
    expect(idxTool1).toBeGreaterThan(idxPreProse1)
    expect(idxFinal1).toBeGreaterThan(idxTool1)
    expect(idxPrompt2).toBeGreaterThan(idxFinal1)
    expect(idxPreProse2).toBeGreaterThan(idxPrompt2)
    expect(idxTool2).toBeGreaterThan(idxPreProse2)
    expect(idxPara2).toBeGreaterThan(idxTool2)

    // Open code fence stayed retained during resize replay, then flushed once on Turn 2 completion
    expect(result.replayOutput).not.toContain("const fixed =")
    expect(result.postResizeTailOutput).toContain("const fixed = true")
    expect(result.postResizeTailOutput).toContain("Turn 2 done.")
    expect(result.postResizeTailOutput).not.toContain("Turn 2 committed paragraph.")
    expect(result.postResizeTailOutput).not.toContain("Turn 2 pre-tool plan")

    // Exact single occurrence in replay
    expect(result.replayOutput.match(/Round 1 pre-tool prose/g)?.length).toBe(1)
    expect(result.replayOutput.match(/Turn 2 pre-tool plan/g)?.length).toBe(1)
    expect(result.replayOutput.match(/Turn 2 committed paragraph\./g)?.length).toBe(1)

    // 4. /clear resets scrollback and emits fresh welcome banner without old turns
    expect(result.clearReplayCalls).toBe(1)
    expect(result.clearOutput).toContain("Psionic Code")
    expect(result.clearOutput).not.toContain("Audit auth flow")

    // 5. Live /tui fullscreen <-> /tui classic transitions
    expect(result.fullscreenExternalMode).toBe("passthrough")
    expect(result.fullscreenScreenMode).toBe("alternate-screen")
    expect(result.hasScrollBoxInFullscreen).toBe(true)
    expect(result.backToClassicScreenMode).toBe("split-footer")
    expect(result.backToClassicExternalMode).toBe("capture-stdout")
    expect(result.hasScrollBoxBackInClassic).toBe(false)
  })

  it("boots real `bun src/cli.ts --classic` in a bounded PTY, streams progressive scrollback without alternate-screen entry, and exits cleanly", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-14805-pty-"))
    try {
      const tmpWs = path.join(tmpRoot, "ws")
      const tmpHome = path.join(tmpRoot, "home")
      fs.mkdirSync(tmpWs, { recursive: true })
      fs.mkdirSync(path.join(tmpHome, ".openagents", "psionic-code"), { recursive: true })
      fs.writeFileSync(
        path.join(tmpHome, ".openagents", "psionic-code", "preferences.json"),
        `${JSON.stringify({ mode: "local", onboardingComplete: true })}\n`,
        "utf8"
      )

      const pyScript = `
import fcntl, http.server, json, os, pty, select, socketserver, struct, subprocess, sys, termios, threading, time

class MockSseHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass
    def do_GET(self):
        if self.path.startswith("/v1/models") or self.path.startswith("/props"):
            body = json.dumps({"data": [{"id": "local/pq4a", "object": "model"}]}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.end_headers()
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        _ = self.rfile.read(length) if length > 0 else b""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        chunks = [
            "SPLIT_FOOTER_BLOCK_ONE_OK\\n\\n",
            "\`\`\`ts\\nconst classicMode = true\\n\`\`\`\\n\\n",
            "SPLIT_FOOTER_BLOCK_TWO_OK"
        ]
        for piece in chunks:
            payload = {"choices": [{"index": 0, "delta": {"content": piece}, "finish_reason": None}]}
            self.wfile.write(("data: " + json.dumps(payload) + "\\n\\n").encode("utf-8"))
            self.wfile.flush()
            time.sleep(0.03)
        done_payload = {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 12, "completion_tokens": 18, "total_tokens": 30}}
        self.wfile.write(("data: " + json.dumps(done_payload) + "\\n\\n").encode("utf-8"))
        self.wfile.write(b"data: [DONE]\\n\\n")
        self.wfile.flush()

class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True

server = ReusableTCPServer(("127.0.0.1", 0), MockSseHandler)
port = server.server_address[1]
threading.Thread(target=server.serve_forever, daemon=True).start()

cli_path = sys.argv[1]
cwd_path = sys.argv[2]
home_path = sys.argv[3]

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 28, 104, 0, 0))

env = os.environ.copy()
env["HOME"] = home_path
env["TERM"] = "xterm-256color"
env["SSH_CONNECTION"] = "1"
env["PSIONIC_NO_SESSION_PERSISTENCE"] = "1"

proc = subprocess.Popen(
    [
        "bun",
        cli_path,
        "--classic",
        "--bare",
        "--local",
        "--base-url",
        f"http://127.0.0.1:{port}/v1",
        "--model",
        "local/pq4a",
    ],
    cwd=cwd_path,
    stdin=slave,
    stdout=slave,
    stderr=slave,
    env=env,
    close_fds=True,
)
os.close(slave)

buf = bytearray()

def respond_terminal_queries(chunk):
    # Answer DSR cursor position (ESC[6n) and DA1 sentinel (ESC[c) like a real VT terminal
    for _ in range(chunk.count(b"\\x1b[6n")):
        try:
            os.write(master, b"\\x1b[10;1R")
        except OSError:
            pass
    for _ in range(chunk.count(b"\\x1b[c")):
        try:
            os.write(master, b"\\x1b[?62;22c")
        except OSError:
            pass

def drain(seconds, stop_bytes=None):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        rem = max(0.01, end - time.monotonic())
        r, _, _ = select.select([master], [], [], min(0.08, rem))
        if r:
            try:
                chunk = os.read(master, 16384)
                if not chunk:
                    break
                buf.extend(chunk)
                respond_terminal_queries(chunk)
            except OSError:
                break
        if stop_bytes is not None and stop_bytes in buf:
            return True
        if proc.poll() is not None:
            break
    return stop_bytes is not None and stop_bytes in buf

def safe_write(data):
    try:
        os.write(master, data)
    except OSError:
        pass

try:
    boot_ok = drain(5.0, "ctrl+c ×2 exit".encode("utf-8"))
    drain(0.3)

    safe_write(b"Test split footer live stream\\r")
    stream_ok = drain(6.0, b"SPLIT_FOOTER_BLOCK_TWO_OK")
    drain(0.3)

    # Resize PTY window and verify clean debounced replay
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 26, 84, 0, 0))
    proc.send_signal(28)  # SIGWINCH
    drain(0.8)

    safe_write(b"/exit")
    drain(0.25)
    safe_write(b"\\x1b")  # dismiss slash autocomplete popup
    drain(0.15)
    safe_write(b"\\r")
    drain(3.0)
    if proc.poll() is None:
        safe_write(b"\\x03")
        drain(0.5)
        safe_write(b"\\x03")
        drain(1.5)
    exit_code = proc.wait(timeout=3.0)
finally:
    if proc.poll() is None:
        try:
            proc.kill()
        except OSError:
            pass
    try:
        os.close(master)
    except OSError:
        pass
    server.shutdown()

raw_str = buf.decode("utf-8", errors="replace")
print(json.dumps({
    "bootOk": boot_ok,
    "streamOk": stream_ok,
    "hasBlockOne": "SPLIT_FOOTER_BLOCK_ONE_OK" in raw_str,
    "hasBlockTwo": "SPLIT_FOOTER_BLOCK_TWO_OK" in raw_str,
    "enteredAltScreen": "\\x1b[?1049h" in raw_str,
    "enabledMouseCapture": "\\x1b[?1000h" in raw_str,
    "restoredTerminal": "\\x1b[?2004l" in raw_str and "\\x1b[?25h" in raw_str,
    "exitCode": exit_code,
    "totalBytes": len(buf),
}))
`
      const rawOut = execFileSync(
        "python3",
        ["-c", pyScript, path.join(PKG_DIR, "src/cli.ts"), tmpWs, tmpHome],
        {
          cwd: PKG_DIR,
          encoding: "utf8",
          timeout: 25_000,
          env: { ...process.env, SSH_CONNECTION: "1" }
        }
      ).trim()
      const ptyRes = JSON.parse(rawOut.split("\n").pop() ?? "{}") as {
        readonly bootOk: boolean
        readonly streamOk: boolean
        readonly hasBlockOne: boolean
        readonly hasBlockTwo: boolean
        readonly enteredAltScreen: boolean
        readonly enabledMouseCapture: boolean
        readonly restoredTerminal: boolean
        readonly exitCode: number
        readonly totalBytes: number
      }

      expect(ptyRes.bootOk).toBe(true)
      expect(ptyRes.streamOk).toBe(true)
      expect(ptyRes.hasBlockOne).toBe(true)
      expect(ptyRes.hasBlockTwo).toBe(true)
      expect(ptyRes.enteredAltScreen).toBe(false)
      expect(ptyRes.enabledMouseCapture).toBe(false)
      expect(ptyRes.restoredTerminal).toBe(true)
      expect(ptyRes.exitCode).toBe(0)
      expect(ptyRes.totalBytes).toBeGreaterThan(100)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }, 30_000)
})
