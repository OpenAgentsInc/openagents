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
import {
  isSettledToolForScrollback,
  sanitizePlanForScrollback
} from "../src/tui/splitFooter/scrollbackStream.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"
import { renderToolCall, resolveToolDotColor } from "../src/tui/toolRenderers.ts"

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
    start_new_session=True,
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

describe("GB-07 (#14863) — Split-Footer Strict Single-Commit Live->Settled Boundary, Bg Stripping & Interrupt Flush", () => {
  it("gates unsettled tools and strips live-only hints and blink-off dots in sanitizePlanForScrollback", () => {
    expect(isSettledToolForScrollback({ id: "t-run", name: "bash", summary: "ls", state: "running" })).toBe(false)
    expect(isSettledToolForScrollback({ id: "t-q", name: "bash", summary: "ls", state: "queued" })).toBe(false)
    expect(
      isSettledToolForScrollback({ id: "t-app", name: "bash", summary: "ls", state: "awaiting-approval" })
    ).toBe(false)
    expect(isSettledToolForScrollback({ id: "t-ok", name: "bash", summary: "ls", state: "success" })).toBe(true)
    expect(isSettledToolForScrollback({ id: "t-err", name: "bash", summary: "ls", state: "error" })).toBe(true)
    expect(isSettledToolForScrollback({ id: "t-warn", name: "bash", summary: "ls", state: "warning" })).toBe(true)

    const runningBashPlan = renderToolCall(
      {
        id: "bash-live",
        name: "bash",
        summary: "sleep 5",
        rawArgs: JSON.stringify({ command: "sleep 5" }),
        state: "running",
        elapsedMs: 1200
      },
      {
        theme: PSIONIC_DARK_THEME,
        verbose: false,
        blinkOn: false,
        prefersReducedMotion: false,
        maxWidth: 80
      }
    )
    expect(runningBashPlan.lines.some((l) => l.text.includes("(ctrl+b to run in background)"))).toBe(true)

    const sanitized = sanitizePlanForScrollback(runningBashPlan, PSIONIC_DARK_THEME)
    expect(sanitized.lines.some((l) => l.isLiveOnly === true)).toBe(false)
    expect(sanitized.lines.some((l) => l.text.includes("(ctrl+b to run in background)"))).toBe(false)
    expect(sanitized.dotColor).toBe(
      resolveToolDotColor(runningBashPlan.state, PSIONIC_DARK_THEME, {
        blinkOn: true,
        prefersReducedMotion: true
      })
    )
  })

  it("enforces live-until-settled single-commit boundary, buffers open bursts, strips decorative panelBg while preserving semantic diff tints, and flushes cleanly on interrupt/fail", () => {
    const result = runBunRendererJson<{
      readonly outputWhileRunning: string
      readonly committedWhileRunning: number
      readonly liveBoxVisibleWhileRunning: boolean
      readonly footerHeightWhileRunning: number
      readonly footerHeightAtRest: number
      readonly outputWhileBurstOpen: string
      readonly committedWhileBurstOpen: number
      readonly directRunningAttemptOutput: string
      readonly settledOutput: string
      readonly settledCommittedIds: ReadonlyArray<string>
      readonly settledCommittedGroups: ReadonlyArray<string>
      readonly duplicateCommitOutput: string
      readonly liveBoxVisibleAfterSettle: boolean
      readonly footerHeightAfterSettle: number
      readonly hasDecorativePanelBg: boolean
      readonly hasDecorativeTierNode: boolean
      readonly hasSemanticDiffAddedBg: boolean
      readonly hasSemanticDiffRemovedBg: boolean
      readonly hasSemanticFg: boolean
      readonly interruptWhileRunningOutput: string
      readonly interruptFlushedOutput: string
      readonly interruptCommittedIds: ReadonlyArray<string>
      readonly interruptLateDupOutput: string
      readonly liveBoxVisibleAfterInterrupt: boolean
      readonly liveBoxChildrenAfterInterrupt: number
      readonly failFlushedOutput: string
      readonly failCommitted: boolean
      readonly liveBoxVisibleAfterFail: boolean
    }>(`
      import { BoxRenderable, RGBA, destroyTreeSitterClient } from "@opentui/core"
      import { MockTreeSitterClient, createTestRenderer } from "@opentui/core/testing"
      import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { createTranscriptController } from "./src/tui/transcriptController.ts"
      import {
        SplitFooterController,
        shutdownSplitFooterRenderer
      } from "./src/tui/splitFooter/index.ts"

      function rgbaMatchesHex(value, hex) {
        if (!value) return false
        const target = RGBA.fromHex(hex)
        if (typeof value === "string") return value.toLowerCase() === hex.toLowerCase()
        if (typeof value === "object" && "r" in value && "g" in value && "b" in value) {
          return (
            Math.abs(value.r - target.r) < 0.01 &&
            Math.abs(value.g - target.g) < 0.01 &&
            Math.abs(value.b - target.b) < 0.01
          )
        }
        return false
      }

      function collectSurfaceColors(node, out) {
        if (!node) return
        if ("backgroundTier" in node && node.backgroundTier === "decorative") {
          out.hasDecorativeTierNode = true
        }
        const bg = node.backgroundColor ?? node.bg
        if (rgbaMatchesHex(bg, PSIONIC_DARK_THEME.tool.panelBg)) {
          out.hasDecorativePanelBg = true
        }
        if (
          rgbaMatchesHex(bg, PSIONIC_DARK_THEME.diff.addedBg) ||
          rgbaMatchesHex(node.addedBg, PSIONIC_DARK_THEME.diff.addedBg)
        ) {
          out.hasSemanticDiffAddedBg = true
        }
        if (
          rgbaMatchesHex(bg, PSIONIC_DARK_THEME.diff.removedBg) ||
          rgbaMatchesHex(node.removedBg, PSIONIC_DARK_THEME.diff.removedBg)
        ) {
          out.hasSemanticDiffRemovedBg = true
        }
        if (node.fg || (node.content && typeof node.content === "object" && "chunks" in node.content)) {
          out.hasSemanticFg = true
        }
        if (typeof node.getChildren === "function") {
          for (const child of node.getChildren()) {
            collectSurfaceColors(child, out)
          }
        }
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

        const layout = createTuiShellLayout(renderer, PSIONIC_DARK_THEME, "local", "Ask anything…")
        const liveToolBox = new BoxRenderable(renderer, {
          id: "psionic-live-tool-box",
          width: "100%",
          flexDirection: "column",
          visible: false
        })
        layout.shell.add(liveToolBox, 0)

        let baseTranscriptRef
        let verboseOverride = false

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
            approvalPanelBox: layout.approvalPanelBox,
            liveToolBox
          },
          probes: {
            isClosing: () => false,
            hasModalOpen: () => false,
            hasPickerOpen: () => false,
            isViewingSubagent: () => false,
            hasPendingApproval: () => false
          },
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getCwd: () => "/tmp/ws",
          getShowThinking: () => true,
          getShowTokenSpeed: () => false,
          getCollapsedReadGroups: () => true,
          getToolRenderContext: () => ({
            ...baseTranscriptRef.buildToolRenderContext(),
            verbose: verboseOverride,
            blinkOn: false,
            prefersReducedMotion: false,
            suppressDecorativeBg: false
          }),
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
          getReducedMotion: () => false,
          getCollapsedReadGroups: () => true,
          getShowTokenSpeed: () => false,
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
        const footerHeightAtRest = renderer.footerHeight
        setup.externalOutput.clear()

        // 1. Live running tools + open burst stay out of scrollback until settled/closed
        const t1 = transcript.beginLiveTurn(1)
        t1.liveToolManager.startTool({
          id: "burst-r1",
          name: "read",
          summary: "src/a.ts",
          rawArgs: JSON.stringify({ filePath: "src/a.ts" })
        })
        t1.liveToolManager.startTool({
          id: "burst-g1",
          name: "grep",
          summary: "TODO",
          rawArgs: JSON.stringify({ pattern: "TODO" })
        })
        t1.liveToolManager.startTool({
          id: "burst-w1",
          name: "web_search",
          summary: "opentui scrollback",
          rawArgs: JSON.stringify({ query: "opentui scrollback" })
        })
        t1.liveToolManager.startTool({
          id: "bash-1",
          name: "bash",
          summary: "vitest run",
          rawArgs: JSON.stringify({ command: "vitest run", description: "Run tests" })
        })
        t1.liveToolManager.updateProgress({
          id: "bash-1",
          name: "bash",
          detail: "running suite...",
          stdout: "line 1\\nline 2\\n",
          elapsedMs: 1200
        })
        await splitFooter.idle()
        await setup.renderOnce()

        const outputWhileRunning = setup.externalOutput.takeText()
        const committedWhileRunning = splitFooter.getScrollbackStream().getCommittedToolIds().size
        const liveBoxVisibleWhileRunning = liveToolBox.visible
        const footerHeightWhileRunning = renderer.footerHeight

        // Direct attempt to commit a running tool must be rejected by scrollbackStream
        await splitFooter.getScrollbackStream().append({
          kind: "tool-result",
          tool: {
            id: "direct-running-bash",
            name: "bash",
            summary: "sleep 10",
            rawArgs: JSON.stringify({ command: "sleep 10" }),
            state: "running",
            elapsedMs: 1500
          }
        })
        await setup.renderOnce()
        const directRunningAttemptOutput = setup.externalOutput.takeText()

        // Complete burst members: must stay buffered in pendingBurstTools (ZERO premature commits!)
        t1.liveToolManager.finishTool({
          id: "burst-r1",
          name: "read",
          summary: "src/a.ts",
          preview: "10 lines",
          ok: true,
          durationMs: 5,
          rawArgs: JSON.stringify({ filePath: "src/a.ts" })
        })
        t1.liveToolManager.finishTool({
          id: "burst-g1",
          name: "grep",
          summary: "TODO",
          preview: "2 matches",
          ok: true,
          durationMs: 8,
          rawArgs: JSON.stringify({ pattern: "TODO" })
        })
        t1.liveToolManager.finishTool({
          id: "burst-w1",
          name: "web_search",
          summary: "opentui scrollback",
          preview: "3 results",
          ok: true,
          durationMs: 18,
          rawArgs: JSON.stringify({ query: "opentui scrollback" })
        })
        await splitFooter.idle()
        await setup.renderOnce()

        const outputWhileBurstOpen = setup.externalOutput.takeText()
        const committedWhileBurstOpen = splitFooter.getScrollbackStream().getCommittedToolIds().size

        // Now finish non-burst bash -> closes & commits burst ONCE + commits bash ONCE
        const completedBash = t1.liveToolManager.finishTool({
          id: "bash-1",
          name: "bash",
          summary: "vitest run",
          preview: "1 passed",
          stdout: "\\x1b[32mPASS\\x1b[0m tests/ok.test.ts\\n",
          ok: true,
          durationMs: 42,
          rawArgs: JSON.stringify({ command: "vitest run", description: "Run tests" })
        })
        await splitFooter.idle()
        await setup.renderOnce()

        const settledOutput = setup.externalOutput.takeText()
        const settledCommittedIds = [...splitFooter.getScrollbackStream().getCommittedToolIds()]
        const settledCommittedGroups = [...splitFooter.getScrollbackStream().getCommittedGroupIds()]
        const liveBoxVisibleAfterSettle = liveToolBox.visible
        const footerHeightAfterSettle = renderer.footerHeight

        // Re-sending duplicate tool-result & tool-group commits emits ZERO rows
        await splitFooter.getScrollbackStream().append({
          kind: "tool-result",
          tool: completedBash,
          partId: completedBash.id,
          turnId: 1
        })
        await splitFooter.getScrollbackStream().append({
          kind: "tool-group",
          tools: t1.liveToolManager.getCompletedInputs(),
          collapseReadBursts: true,
          partId: "dup-group",
          turnId: 1
        })
        await setup.renderOnce()
        const duplicateCommitOutput = setup.externalOutput.takeText()

        t1.finalizeTurnItem({
          reasoning: "",
          tools: t1.liveToolManager.getCompletedInputs(),
          reply: "Done."
        })
        t1.dispose()
        await splitFooter.idle()
        await setup.renderOnce()
        setup.externalOutput.clear()

        // 2. Decorative panelBg stripping vs semantic diff background & fg preservation (even in verbose/expanded mode!)
        const surfaceAudit = {
          hasDecorativePanelBg: false,
          hasDecorativeTierNode: false,
          hasSemanticDiffAddedBg: false,
          hasSemanticDiffRemovedBg: false,
          hasSemanticFg: false
        }
        const origCreateSurface = renderer.createScrollbackSurface.bind(renderer)
        renderer.createScrollbackSurface = (opts) => {
          const surface = origCreateSurface(opts)
          const origCommitRows = surface.commitRows.bind(surface)
          surface.commitRows = (start, end, commitOpts) => {
            collectSurfaceColors(surface.root, surfaceAudit)
            return origCommitRows(start, end, commitOpts)
          }
          return surface
        }

        verboseOverride = true
        await splitFooter.getScrollbackStream().append({
          kind: "tool-result",
          tool: {
            id: "edit-bg-check",
            name: "edit",
            summary: "src/app.ts",
            rawArgs: JSON.stringify({
              filePath: "src/app.ts",
              oldString: "const x = 1\\n",
              newString: "const x = 2\\n"
            }),
            state: "success",
            preview: "Edited src/app.ts",
            durationMs: 9
          }
        })
        await setup.renderOnce()
        verboseOverride = false
        renderer.createScrollbackSurface = origCreateSurface

        const hasDecorativePanelBg = surfaceAudit.hasDecorativePanelBg
        const hasDecorativeTierNode = surfaceAudit.hasDecorativeTierNode
        const hasSemanticDiffAddedBg = surfaceAudit.hasSemanticDiffAddedBg
        const hasSemanticDiffRemovedBg = surfaceAudit.hasSemanticDiffRemovedBg
        const hasSemanticFg = surfaceAudit.hasSemanticFg

        // 3. Interrupt (Esc/Ctrl+C) flushes buffered burst + active tools ONCE as interrupted and clears liveToolBox
        setup.externalOutput.clear()
        const t2 = transcript.beginLiveTurn(2)
        t2.liveToolManager.startTool({
          id: "int-bash-1",
          name: "bash",
          summary: "cargo build",
          rawArgs: JSON.stringify({ command: "cargo build" })
        })
        t2.liveToolManager.updateProgress({
          id: "int-bash-1",
          name: "bash",
          detail: "compiling...",
          stdout: "Compiling crate v0.1.0\\n",
          elapsedMs: 900
        })
        t2.liveToolManager.startTool({
          id: "int-r1",
          name: "read",
          summary: "src/c.ts",
          rawArgs: JSON.stringify({ filePath: "src/c.ts" })
        })
        t2.liveToolManager.startTool({
          id: "int-grep-1",
          name: "grep",
          summary: "needle",
          rawArgs: JSON.stringify({ pattern: "needle" })
        })
        // int-r1 finishes while burst sibling int-grep-1 & int-bash-1 are still running -> stays buffered!
        t2.liveToolManager.finishTool({
          id: "int-r1",
          name: "read",
          summary: "src/c.ts",
          preview: "5 lines",
          ok: true,
          durationMs: 3,
          rawArgs: JSON.stringify({ filePath: "src/c.ts" })
        })
        await splitFooter.idle()
        await setup.renderOnce()
        const interruptWhileRunningOutput = setup.externalOutput.takeText()

        t2.interruptTurnItem("_[cancelled]_")
        t2.dispose()
        await splitFooter.idle()
        await setup.renderOnce()

        const interruptFlushedOutput = setup.externalOutput.takeText()
        const interruptCommittedIds = ["int-r1", "int-bash-1", "int-grep-1"].filter((id) =>
          splitFooter.getScrollbackStream().hasCommittedTool(id)
        )
        const liveBoxVisibleAfterInterrupt = liveToolBox.visible
        const liveBoxChildrenAfterInterrupt = liveToolBox.getChildren().length

        await splitFooter.getScrollbackStream().append({
          kind: "tool-result",
          tool: {
            id: "int-bash-1",
            name: "bash",
            summary: "cargo build",
            state: "warning",
            outcome: "interrupted",
            preview: "Interrupted"
          }
        })
        await setup.renderOnce()
        const interruptLateDupOutput = setup.externalOutput.takeText()

        // 4. failTurnItem flushes active tool once as failed and clears liveToolBox
        setup.externalOutput.clear()
        const t3 = transcript.beginLiveTurn(3)
        t3.liveToolManager.startTool({
          id: "fail-bash-1",
          name: "bash",
          summary: "make all",
          rawArgs: JSON.stringify({ command: "make all" })
        })
        t3.failTurnItem()
        t3.dispose()
        await splitFooter.idle()
        await setup.renderOnce()

        const failFlushedOutput = setup.externalOutput.takeText()
        const failCommitted = splitFooter.getScrollbackStream().hasCommittedTool("fail-bash-1")
        const liveBoxVisibleAfterFail = liveToolBox.visible

        transcript.dispose()
        await shutdownSplitFooterRenderer(renderer)
        await setup.dispose()
        destroyTreeSitterClient()

        console.log(JSON.stringify({
          outputWhileRunning,
          committedWhileRunning,
          liveBoxVisibleWhileRunning,
          footerHeightWhileRunning,
          footerHeightAtRest,
          outputWhileBurstOpen,
          committedWhileBurstOpen,
          directRunningAttemptOutput,
          settledOutput,
          settledCommittedIds,
          settledCommittedGroups,
          duplicateCommitOutput,
          liveBoxVisibleAfterSettle,
          footerHeightAfterSettle,
          hasDecorativePanelBg,
          hasDecorativeTierNode,
          hasSemanticDiffAddedBg,
          hasSemanticDiffRemovedBg,
          hasSemanticFg,
          interruptWhileRunningOutput,
          interruptFlushedOutput,
          interruptCommittedIds,
          interruptLateDupOutput,
          liveBoxVisibleAfterInterrupt,
          liveBoxChildrenAfterInterrupt,
          failFlushedOutput,
          failCommitted,
          liveBoxVisibleAfterFail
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

    // 1. Live tools & open burst stay strictly out of scrollback; liveToolBox grows sticky footer
    expect(result.outputWhileRunning).toBe("")
    expect(result.committedWhileRunning).toBe(0)
    expect(result.liveBoxVisibleWhileRunning).toBe(true)
    expect(result.footerHeightWhileRunning).toBeGreaterThan(result.footerHeightAtRest)
    expect(result.directRunningAttemptOutput).toBe("")
    expect(result.outputWhileBurstOpen).toBe("")
    expect(result.committedWhileBurstOpen).toBe(0)

    // Settled burst (including web_search!) + bash commit ONCE without live hints
    expect(result.settledOutput).toContain("Read 1 file")
    expect(result.settledOutput).toContain("searched 1 pattern")
    expect(result.settledOutput).toContain("searched web (1)")
    expect(result.settledOutput).toContain("Run tests")
    expect(result.settledOutput).not.toContain("(ctrl+b to run in background)")
    expect(result.settledCommittedIds).toEqual(
      expect.arrayContaining(["burst-r1", "burst-g1", "burst-w1", "bash-1"])
    )
    expect(result.settledCommittedGroups.length).toBe(1)
    expect(result.duplicateCommitOutput).toBe("")
    expect(result.liveBoxVisibleAfterSettle).toBe(false)
    expect(result.footerHeightAfterSettle).toBe(result.footerHeightAtRest)

    // 2. Decorative panelBg stripped, semantic diff bg + semantic fg preserved
    expect(result.hasDecorativePanelBg).toBe(false)
    expect(result.hasDecorativeTierNode).toBe(false)
    expect(result.hasSemanticDiffAddedBg).toBe(true)
    expect(result.hasSemanticDiffRemovedBg).toBe(true)
    expect(result.hasSemanticFg).toBe(true)

    // 3. Interrupt flushes buffered + active tools ONCE as interrupted & clears live box
    expect(result.interruptWhileRunningOutput).toBe("")
    expect(result.interruptFlushedOutput).toContain("src/c.ts")
    expect(result.interruptFlushedOutput).toContain("cargo build")
    expect(result.interruptFlushedOutput).toContain("Interrupted")
    expect(result.interruptFlushedOutput).not.toContain("(ctrl+b to run in background)")
    expect(result.interruptCommittedIds).toEqual(["int-r1", "int-bash-1", "int-grep-1"])
    expect(result.interruptLateDupOutput).toBe("")
    expect(result.liveBoxVisibleAfterInterrupt).toBe(false)
    expect(result.liveBoxChildrenAfterInterrupt).toBe(0)

    // 4. failTurnItem flushes active tool once & clears live box
    expect(result.failFlushedOutput).toContain("make all")
    expect(result.failCommitted).toBe(true)
    expect(result.liveBoxVisibleAfterFail).toBe(false)
  })

  it("preserves Turn 1, Turn 2, and Turn 3 tool groups across multi-turn resize replay with coalesced edits and settled-run parity (F3 & F11)", () => {
    const result = runBunRendererJson<{
      readonly replayOutput: string
      readonly committedToolCount: number
      readonly committedGroupCount: number
      readonly committedGroups: ReadonlyArray<string>
    }>(`
      import { BoxRenderable, destroyTreeSitterClient } from "@opentui/core"
      import { MockTreeSitterClient, createTestRenderer } from "@opentui/core/testing"
      import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { createTranscriptController } from "./src/tui/transcriptController.ts"
      import {
        SplitFooterController,
        shutdownSplitFooterRenderer
      } from "./src/tui/splitFooter/index.ts"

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
            hasModalOpen: () => false,
            hasPickerOpen: () => false,
            isViewingSubagent: () => false,
            hasPendingApproval: () => false
          },
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getCwd: () => "/tmp/ws",
          getShowThinking: () => true,
          getShowTokenSpeed: () => false,
          getCollapsedReadGroups: () => true,
          getToolRenderContext: () => baseTranscriptRef.buildToolRenderContext(),
          wrotePriorOutput: false,
          resizeDebounceMs: 25,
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
          getShowTokenSpeed: () => false,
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

        // Turn 1: 2 exploratory reads (burst)
        transcript.appendUserMessage("Turn 1 inspect")
        const t1 = transcript.beginLiveTurn(1)
        const t1Tools = [
          t1.liveToolManager.finishTool({
            id: "t1-r1", name: "read", summary: "src/one.ts", preview: "10 lines", ok: true, durationMs: 3,
            rawArgs: JSON.stringify({ filePath: "src/one.ts" })
          }),
          t1.liveToolManager.finishTool({
            id: "t1-r2", name: "read", summary: "src/two.ts", preview: "12 lines", ok: true, durationMs: 4,
            rawArgs: JSON.stringify({ filePath: "src/two.ts" })
          })
        ]
        t1.finalizeTurnItem({ reasoning: "", tools: t1Tools, reply: "Turn 1 reply" })
        t1.dispose()

        // Turn 2: 2 consecutive same-file edits (must coalesce into 2 edits!)
        transcript.appendUserMessage("Turn 2 patch")
        const t2 = transcript.beginLiveTurn(2)
        const t2Tools = [
          t2.liveToolManager.finishTool({
            id: "t2-e1", name: "edit", summary: "src/target.ts", preview: "Edited", ok: true, durationMs: 6,
            rawArgs: JSON.stringify({ filePath: "src/target.ts", oldString: "const a = 1\\n", newString: "const a = 2\\n" })
          }),
          t2.liveToolManager.finishTool({
            id: "t2-e2", name: "edit", summary: "src/target.ts", preview: "Edited", ok: true, durationMs: 7,
            rawArgs: JSON.stringify({ filePath: "src/target.ts", oldString: "const b = 1\\n", newString: "const b = 3\\n" })
          })
        ]
        t2.finalizeTurnItem({ reasoning: "", tools: t2Tools, reply: "Turn 2 reply" })
        t2.dispose()

        // Turn 3: 4 mixed settled non-mutating tools (must collapse into settled-run!)
        transcript.appendUserMessage("Turn 3 verify")
        const t3 = transcript.beginLiveTurn(3)
        const t3Tools = [
          t3.liveToolManager.finishTool({
            id: "t3-r1", name: "read", summary: "src/three.ts", preview: "8 lines", ok: true, durationMs: 2,
            rawArgs: JSON.stringify({ filePath: "src/three.ts" })
          }),
          t3.liveToolManager.finishTool({
            id: "t3-g1", name: "grep", summary: "foo", preview: "1 match", ok: true, durationMs: 3,
            rawArgs: JSON.stringify({ pattern: "foo" })
          }),
          t3.liveToolManager.finishTool({
            id: "t3-w1", name: "web_search", summary: "vitest", preview: "4 results", ok: true, durationMs: 12,
            rawArgs: JSON.stringify({ query: "vitest" })
          }),
          t3.liveToolManager.finishTool({
            id: "t3-b1", name: "bash", summary: "echo ok", preview: "ok", stdout: "ok\\n", ok: true, durationMs: 15,
            rawArgs: JSON.stringify({ command: "echo ok" })
          })
        ]
        t3.finalizeTurnItem({ reasoning: "", tools: t3Tools, reply: "Turn 3 reply" })
        t3.dispose()

        await splitFooter.idle()
        await setup.renderOnce()
        setup.externalOutput.clear()

        // Resize & full replay: Turn 1, Turn 2, AND Turn 3 tool groups must ALL replay without colliding!
        setup.resize(90, 28)
        await splitFooter.replayNow({ resetTerminal: true })
        await setup.renderOnce()

        const replayOutput = setup.externalOutput.takeText()
        const stream = splitFooter.getScrollbackStream()
        const committedToolCount = stream.getCommittedToolIds().size
        const committedGroups = [...stream.getCommittedGroupIds()]

        transcript.dispose()
        await shutdownSplitFooterRenderer(renderer)
        await setup.dispose()
        destroyTreeSitterClient()

        console.log(JSON.stringify({
          replayOutput,
          committedToolCount,
          committedGroupCount: committedGroups.length,
          committedGroups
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

    // All 3 turns' tool groups replayed cleanly with unique composite group keys
    expect(result.committedToolCount).toBe(8)
    expect(result.committedGroupCount).toBe(3)
    expect(new Set(result.committedGroups).size).toBe(3)

    // Turn 1 read burst, Turn 2 coalesced multi-edit (F11), Turn 3 mixed settled-run (F11) all present in order
    const idxT1 = result.replayOutput.indexOf("Read 2 files")
    const idxT2 = result.replayOutput.indexOf("2 edits")
    const idxT3 = result.replayOutput.indexOf("Ran 4 tools")
    expect(idxT1).toBeGreaterThanOrEqual(0)
    expect(idxT2).toBeGreaterThan(idxT1)
    expect(idxT3).toBeGreaterThan(idxT2)
    expect(result.replayOutput.match(/Read 2 files/g)?.length).toBe(1)
    expect(result.replayOutput.match(/Edit\(src\/target\.ts\)/g)?.length).toBe(1)
    expect(result.replayOutput.match(/Ran 4 tools/g)?.length).toBe(1)
  })

  it("preserves open bursts across prose-free resetRoundBlocksForNextStep, orders interrupted tools before _[cancelled]_, and deduplicates rapid finishTool & intra-batch tool-group duplicates", () => {
    const result = runBunRendererJson<{
      readonly betweenStepsOutput: string
      readonly afterProseOutput: string
      readonly burstGroupsAfterFirst: number
      readonly secondBurstOutput: string
      readonly interruptOutput: string
      readonly interruptReplayOutput: string
      readonly dupBurstOutput: string
      readonly dupBashLiveOutput: string
      readonly dupBashReplayOutput: string
      readonly intraBatchOutput: string
    }>(`
      import { BoxRenderable, destroyTreeSitterClient } from "@opentui/core"
      import { MockTreeSitterClient, createTestRenderer } from "@opentui/core/testing"
      import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { createTranscriptController } from "./src/tui/transcriptController.ts"
      import {
        SplitFooterController,
        shutdownSplitFooterRenderer
      } from "./src/tui/splitFooter/index.ts"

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
            hasModalOpen: () => false,
            hasPickerOpen: () => false,
            isViewingSubagent: () => false,
            hasPendingApproval: () => false
          },
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getCwd: () => "/tmp/ws",
          getShowThinking: () => true,
          getShowTokenSpeed: () => false,
          getCollapsedReadGroups: () => true,
          getToolRenderContext: () => baseTranscriptRef.buildToolRenderContext(),
          wrotePriorOutput: false,
          resizeDebounceMs: 30,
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
          getShowTokenSpeed: () => false,
          emitToScrollbackIfSplitFooter: () => {},
          buildWelcomeNode: () => new BoxRenderable(renderer, { width: "100%", height: 2 }),
          onWelcomeUnmounted: () => {},
          pushToast: () => "t1",
          updateSpinnerVerb: () => {},
          onResetSubagentView: () => {},
          onChromeUpdated: () => {}
        })
        baseTranscriptRef = baseTranscript
        const transcript = splitFooter.bindTranscript(baseTranscript)

        await setup.renderOnce()
        setup.externalOutput.clear()

        // Regression 1: chatApp calls resetRoundBlocksForNextStep() before EVERY ToolCallStart.
        // Sequential read -> grep -> web_search with NO intervening prose must stay buffered into ONE tool-group!
        const t1 = transcript.beginLiveTurn(1)
        t1.resetRoundBlocksForNextStep()
        t1.liveToolManager.startTool({ id: "seq-r1", name: "read", summary: "src/a.ts", rawArgs: JSON.stringify({ filePath: "src/a.ts" }) })
        t1.liveToolManager.finishTool({ id: "seq-r1", name: "read", summary: "src/a.ts", preview: "4 lines", ok: true, durationMs: 3, rawArgs: JSON.stringify({ filePath: "src/a.ts" }) })

        t1.resetRoundBlocksForNextStep()
        t1.liveToolManager.startTool({ id: "seq-g1", name: "grep", summary: "needle", rawArgs: JSON.stringify({ pattern: "needle" }) })
        t1.liveToolManager.finishTool({ id: "seq-g1", name: "grep", summary: "needle", preview: "2 matches", ok: true, durationMs: 5, rawArgs: JSON.stringify({ pattern: "needle" }) })

        t1.resetRoundBlocksForNextStep()
        t1.liveToolManager.startTool({ id: "seq-w1", name: "web_search", summary: "opentui", rawArgs: JSON.stringify({ query: "opentui" }) })
        t1.liveToolManager.finishTool({ id: "seq-w1", name: "web_search", summary: "opentui", preview: "3 results", ok: true, durationMs: 9, rawArgs: JSON.stringify({ query: "opentui" }) })

        await splitFooter.idle()
        await setup.renderOnce()
        const betweenStepsOutput = setup.externalOutput.takeText()

        // Intervening prose closes the first burst cleanly as ONE tool-group before the prose!
        t1.setLiveState({ accumulated: "Found context; checking one more file." })
        await splitFooter.idle()
        await setup.renderOnce()
        const burstGroupsAfterFirst = splitFooter.getScrollbackStream().getCommittedGroupIds().size

        // Next round after prose finalizes the intervening prose paragraph and starts a fresh burst cleanly
        t1.resetRoundBlocksForNextStep()
        await splitFooter.idle()
        await setup.renderOnce()
        const afterProseOutput = setup.externalOutput.takeText()
        t1.liveToolManager.startTool({ id: "seq-r2", name: "read", summary: "src/b.ts", rawArgs: JSON.stringify({ filePath: "src/b.ts" }) })
        t1.liveToolManager.finishTool({ id: "seq-r2", name: "read", summary: "src/b.ts", preview: "6 lines", ok: true, durationMs: 2, rawArgs: JSON.stringify({ filePath: "src/b.ts" }) })
        t1.finalizeTurnItem({
          reasoning: "",
          tools: t1.liveToolManager.getCompletedInputs(),
          reply: "All done."
        })
        t1.dispose()
        await splitFooter.idle()
        await setup.renderOnce()
        const secondBurstOutput = setup.externalOutput.takeText()

        // Regression 2: setLiveState({ turnFinalText: "_[cancelled]_" }) -> interruptTurnItem("_[cancelled]_")
        // while a tool is running MUST commit the interrupted tool card BEFORE [cancelled]!
        setup.externalOutput.clear()
        const t2 = transcript.beginLiveTurn(2)
        t2.liveToolManager.startTool({
          id: "cancel-bash-1",
          name: "bash",
          summary: "sleep 99",
          rawArgs: JSON.stringify({ command: "sleep 99" })
        })
        t2.setLiveState({ turnFinalText: "_[cancelled]_" })
        t2.interruptTurnItem("_[cancelled]_")
        t2.dispose()
        await splitFooter.idle()
        await setup.renderOnce()
        const interruptOutput = setup.externalOutput.takeText()

        setup.externalOutput.clear()
        await splitFooter.replayNow({ resetTerminal: true })
        await setup.renderOnce()
        const interruptReplayOutput = setup.externalOutput.takeText()

        // Regression 3A: Duplicate finishTool for burst (read) & non-burst (bash) must be idempotent!
        setup.externalOutput.clear()
        const t3 = transcript.beginLiveTurn(3)
        t3.liveToolManager.startTool({ id: "dup-r1", name: "read", summary: "src/only.ts", rawArgs: JSON.stringify({ filePath: "src/only.ts" }) })
        t3.liveToolManager.finishTool({ id: "dup-r1", name: "read", summary: "src/only.ts", preview: "8 lines", ok: true, durationMs: 2, rawArgs: JSON.stringify({ filePath: "src/only.ts" }) })
        t3.liveToolManager.finishTool({ id: "dup-r1", name: "read", summary: "src/only.ts", preview: "8 lines", ok: true, durationMs: 2, rawArgs: JSON.stringify({ filePath: "src/only.ts" }) })
        t3.setLiveState({ accumulated: "Checked single file." })
        await splitFooter.idle()
        await setup.renderOnce()
        const dupBurstOutput = setup.externalOutput.takeText()

        t3.liveToolManager.startTool({ id: "dup-b1", name: "bash", summary: "echo unique-cmd", rawArgs: JSON.stringify({ command: "echo unique-cmd" }) })
        t3.liveToolManager.finishTool({ id: "dup-b1", name: "bash", summary: "echo unique-cmd", preview: "unique-cmd", stdout: "unique-cmd\\n", ok: true, durationMs: 4, rawArgs: JSON.stringify({ command: "echo unique-cmd" }) })
        t3.liveToolManager.finishTool({ id: "dup-b1", name: "bash", summary: "echo unique-cmd", preview: "unique-cmd", stdout: "unique-cmd\\n", ok: true, durationMs: 4, rawArgs: JSON.stringify({ command: "echo unique-cmd" }) })
        await splitFooter.idle()
        await setup.renderOnce()
        const dupBashLiveOutput = setup.externalOutput.takeText()

        // Mid-turn replay must ALSO emit dup-b1 only once
        setup.externalOutput.clear()
        await splitFooter.replayNow({ resetTerminal: true })
        await setup.renderOnce()
        const dupBashReplayOutput = setup.externalOutput.takeText()

        t3.finalizeTurnItem({
          reasoning: "",
          tools: t3.liveToolManager.getCompletedInputs(),
          reply: "Turn 3 done."
        })
        t3.dispose()
        await splitFooter.idle()
        await setup.renderOnce()

        // Regression 3B: Intra-batch duplicate tool IDs [b2, b2] in scrollbackStream tool-group commit ONCE!
        setup.externalOutput.clear()
        const b2 = {
          id: "intra-dup-bash",
          name: "bash",
          summary: "echo intra-once",
          rawArgs: JSON.stringify({ command: "echo intra-once" }),
          state: "success",
          preview: "intra-once",
          stdout: "intra-once\\n",
          durationMs: 3
        }
        await splitFooter.getScrollbackStream().append({
          kind: "tool-group",
          tools: [b2, b2],
          collapseReadBursts: true,
          partId: "intra-dup-group",
          turnId: 99
        })
        await setup.renderOnce()
        const intraBatchOutput = setup.externalOutput.takeText()

        transcript.dispose()
        await shutdownSplitFooterRenderer(renderer)
        await setup.dispose()
        destroyTreeSitterClient()

        console.log(JSON.stringify({
          betweenStepsOutput,
          afterProseOutput,
          burstGroupsAfterFirst,
          secondBurstOutput,
          interruptOutput,
          interruptReplayOutput,
          dupBurstOutput,
          dupBashLiveOutput,
          dupBashReplayOutput,
          intraBatchOutput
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

    // Regression 1: open burst preserved across prose-free resetRoundBlocksForNextStep() calls
    expect(result.betweenStepsOutput).toBe("")
    expect(result.burstGroupsAfterFirst).toBe(1)
    expect(result.afterProseOutput).toContain("Read 1 file, searched 1 pattern, searched web (1)")
    expect(result.afterProseOutput.indexOf("Read 1 file")).toBeLessThan(
      result.afterProseOutput.indexOf("Found context; checking one more file.")
    )
    expect(result.secondBurstOutput).toContain("src/b.ts")
    expect(result.secondBurstOutput).toContain("All done.")

    // Regression 2: interrupted tool card renders BEFORE [cancelled] in BOTH live scrollback & replay!
    const liveIdxTool = result.interruptOutput.indexOf("sleep 99")
    const liveIdxCancelled = result.interruptOutput.indexOf("[cancelled]")
    expect(liveIdxTool).toBeGreaterThanOrEqual(0)
    expect(liveIdxCancelled).toBeGreaterThan(liveIdxTool)
    expect(result.interruptOutput).toContain("Interrupted")

    const replayIdxTool = result.interruptReplayOutput.indexOf("sleep 99")
    const replayIdxCancelled = result.interruptReplayOutput.indexOf("[cancelled]")
    expect(replayIdxTool).toBeGreaterThanOrEqual(0)
    expect(replayIdxCancelled).toBeGreaterThan(replayIdxTool)

    // Regression 3A: duplicate finishTool does NOT promote 1 read into 2 or duplicate bash
    expect(result.dupBurstOutput).toContain("Read(src/only.ts)")
    expect(result.dupBurstOutput).not.toContain("Read 2 files")
    expect(result.dupBashLiveOutput.match(/Bash\(echo unique-cmd\)/g)?.length).toBe(1)
    expect(result.dupBashReplayOutput.match(/Bash\(echo unique-cmd\)/g)?.length).toBe(1)

    // Regression 3B: intra-batch duplicate [b2, b2] commits at most once
    expect(result.intraBatchOutput.match(/Bash\(echo intra-once\)/g)?.length).toBe(1)
  })
})
