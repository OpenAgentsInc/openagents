/**
 * Headless OpenTUI Tear Model-Based Test (`@anomaly/tear/mbt` + `@opentui/core/testing`)
 * for GB-01 / GB-02 (#14858) / GB-06 / GB-08:
 * - Real `createTestRenderer`, `TuiSessionStore`, `ChatAppToolStreamManager`,
 *   `VirtualizedTranscriptWindow`, `buildStaticTurnBox`, `TranscriptController`,
 *   and `ComposerController` (`@opentui/keymap@0.9.18` mode stack).
 * - Verifies per-group & per-tool click toggle isolation, 3-state cycling
 *   (`collapsed -> preview -> expanded -> collapsed`), deterministic group IDs
 *   across live->static transitions & `remountVisible()`, `Ctrl+O` global verbose
 *   override preservation, and keyboard transcript block focus (`Alt+[/]`, `]/[`,
 *   `Enter`/`Space`, `Esc`) without stranding focus on empty transcripts.
 * - Harness-only planted bug (`bug: "override-clobber"`, NEVER in production code)
 *   simulates clearing `groupExpansionOverrides` on `Ctrl+O` so `--bug override-clobber`
 *   / `--plant-bug` deterministically fails.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { BoxRenderable, TextRenderable, type CliRenderer, type Renderable } from "@opentui/core"
import {
  createMockKeys,
  createTestRenderer,
  type MockInput,
  type TestRendererSetup
} from "@opentui/core/testing"
import { McpManager } from "../../src/mcp/client.ts"
import { ApprovalQueueController } from "../../src/tui/approvalPanel.ts"
import { createTuiShellLayout, type TuiShellLayout } from "../../src/tui/chromeHelpers.ts"
import {
  DEFAULT_COMPOSER_PLACEHOLDER,
  createComposerController,
  type ComposerController
} from "../../src/tui/composerController.ts"
import { TranscriptSearchController } from "../../src/tui/interactivePickers.ts"
import {
  createChatAppModalCoordinator,
  createWave3ModalDispatcher,
  type ChatAppModalCoordinator,
  type Wave3ModalDispatcher
} from "../../src/tui/modalDispatcher.ts"
import { PromptQueue } from "../../src/tui/promptQueue.ts"
import { PSIONIC_DARK_THEME } from "../../src/tui/theme.ts"
import {
  makeDeterministicGroupId,
  nextToolExpansionMode,
  type ToolExpansionMode
} from "../../src/tui/toolRenderers.ts"
import {
  createTranscriptController,
  type TranscriptController
} from "../../src/tui/transcriptController.ts"

export type DisclosureAction =
  | {
      readonly op: "streamExploratoryBurstTurn"
      readonly burstKind: "read-search" | "read-web"
      readonly toggleWhileLive: boolean
    }
  | { readonly op: "streamMixedTurn" }
  | { readonly op: "clickToggleBlock"; readonly targetIndex: number }
  | { readonly op: "toggleCtrlO" }
  | {
      readonly op: "keyboardNavigateAndToggle"
      readonly direction: "next" | "prev"
      readonly steps: number
      readonly toggleKey: "return" | "space"
      readonly exitWithEsc: boolean
    }
  | { readonly op: "remountVisible" }

export interface DisclosureIssue {
  readonly name:
    | "zero-destroyed-renderables-in-tree"
    | "per-block-toggle-isolation"
    | "three-state-cycle-consistent"
    | "deterministic-burst-id-preserved"
    | "ctrl-o-flips-verbose"
    | "ctrl-o-preserves-tool-overrides"
    | "ctrl-o-preserves-group-overrides"
    | "ctrl-o-restores-compact-modes"
    | "empty-transcript-never-strands-focus"
    | "focus-enters-transcript-mode"
    | "focus-left-rail-accent"
    | "single-focused-block-accent"
    | "keyboard-toggle-cycles-focused-block"
    | "esc-exits-focus-to-composer"
    | "remount-preserves-disclosure-state"
  readonly detail: string
}

export interface DisclosureReply {
  readonly issues: ReadonlyArray<DisclosureIssue>
  readonly verbose: boolean
  readonly mountedBlocksCount: number
  readonly focusedBlockId: string | undefined
}

export interface DisclosureHostSnapshot {
  readonly turnsCount: number
  readonly verbose: boolean
  readonly mountedBlocksCount: number
  readonly focusedBlockId: string | undefined
  readonly activeMode: string
  readonly composerFocused: boolean
  readonly toolOverrideCount: number
  readonly groupOverrideCount: number
}

interface MountedBlockInfo {
  readonly blockId: string
  readonly kind: "tool" | "group"
  readonly node: BoxRenderable
}

function walkLiveTreeForDestroyed(node: Renderable, pathPrefix = "root"): Array<string> {
  const broken: Array<string> = []
  const label = `${pathPrefix}/${node.id || "anon"}`
  if (node.isDestroyed) {
    broken.push(label)
    return broken
  }
  for (const child of node.getChildren()) {
    if ("getChildren" in child) {
      broken.push(...walkLiveTreeForDestroyed(child, label))
    }
  }
  return broken
}

function collectTextContent(node: Renderable): string {
  const parts: Array<string> = []
  const stack: Array<Renderable> = [node]
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (cur instanceof TextRenderable) {
      const c = cur.content
      if (typeof c === "string") {
        parts.push(c)
      } else if (c && typeof c === "object" && "chunks" in c) {
        const chunks = (c as { readonly chunks: ReadonlyArray<{ readonly text?: string }> }).chunks
        parts.push(chunks.map((ch) => ch.text ?? "").join(""))
      }
    }
    const children = cur.getChildren()
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]!)
    }
  }
  return parts.join("\n")
}

function dispatchPrimaryHeaderClick(cardRoot: BoxRenderable): boolean {
  const headerRow = cardRoot.getChildren()[0]
  if (!headerRow || typeof headerRow.processMouseEvent !== "function") return false
  const ev = {
    type: "down" as const,
    button: 0,
    x: 0,
    y: 0,
    target: headerRow,
    modifiers: { shift: false, alt: false, ctrl: false },
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      ev.defaultPrevented = true
    },
    stopPropagation() {
      ev.propagationStopped = true
    }
  }
  headerRow.processMouseEvent(ev as never)
  return true
}

function hasLeftRailAccent(box: BoxRenderable): boolean {
  return Array.isArray(box.border) && box.border.includes("left")
}

function recordEqual(
  a: Readonly<Record<string, ToolExpansionMode>>,
  b: Readonly<Record<string, ToolExpansionMode>>
): boolean {
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  if (ka.length !== kb.length) return false
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i] || a[ka[i]!] !== b[kb[i]!]) return false
  }
  return true
}

class TuiDisclosureAndFocusHarness {
  private readonly plantOverrideClobberBug: boolean
  private setup!: TestRendererSetup
  private renderer!: CliRenderer
  private mockInput!: MockInput
  private layout!: TuiShellLayout
  private modalCoordinator!: ChatAppModalCoordinator
  private wave3Modals!: Wave3ModalDispatcher
  private mcpManager!: McpManager
  private approvalQueue!: ApprovalQueueController
  private promptQueue!: PromptQueue
  private transcript!: TranscriptController
  private composer!: ComposerController
  private closing = false
  private turnSeq = 0
  private callSeq = 0
  private readonly knownGroupIds = new Set<string>()

  constructor(plantOverrideClobberBug: boolean) {
    this.plantOverrideClobberBug = plantOverrideClobberBug
  }

  private nextCallId(prefix: string): string {
    this.callSeq += 1
    return `${prefix}-${this.callSeq}`
  }

  async open(): Promise<void> {
    this.setup = await createTestRenderer({
      width: 100,
      height: 32,
      backgroundColor: PSIONIC_DARK_THEME.surface.ground,
      exitOnCtrlC: false,
      kittyKeyboard: true,
      useMouse: true
    })
    await this.setup.renderer.setupTerminal()
    this.renderer = this.setup.renderer
    this.mockInput = this.setup.mockInput ?? createMockKeys(this.renderer)

    this.layout = createTuiShellLayout(
      this.renderer,
      PSIONIC_DARK_THEME,
      "local",
      DEFAULT_COMPOSER_PLACEHOLDER
    )

    this.modalCoordinator = createChatAppModalCoordinator({ onChange: () => {} })
    this.mcpManager = new McpManager({ cwd: "/workspace", trustedWorkspace: true })
    this.approvalQueue = new ApprovalQueueController({
      cwd: "/workspace",
      passthroughComposerOnTypingGuard: true,
      persistRulesInternally: false,
      onChange: () => {}
    })
    this.promptQueue = new PromptQueue()
    const transcriptSearch = new TranscriptSearchController()

    this.transcript = createTranscriptController({
      renderer: this.renderer,
      scrollBox: this.layout.scrollBox,
      stickyPromptBar: this.layout.stickyPromptBar,
      stickyPromptText: this.layout.stickyPromptText,
      jumpToBottomBar: this.layout.jumpToBottomBar,
      jumpToBottomText: this.layout.jumpToBottomText,
      maxMountedTranscriptItems: 12,
      initialVerbose: false,
      initialShowThinking: true,
      isClosing: () => this.closing,
      getTheme: () => PSIONIC_DARK_THEME,
      getSession: () => undefined,
      getReducedMotion: () => true,
      getCollapsedReadGroups: () => true,
      getShowTokenSpeed: () => false,
      emitToScrollbackIfSplitFooter: () => {},
      buildWelcomeNode: () => new BoxRenderable(this.renderer, { width: "100%", height: 1 }),
      onWelcomeUnmounted: () => {},
      pushToast: () => "toast-id",
      updateSpinnerVerb: () => {},
      onResetSubagentView: () => {},
      onChromeUpdated: () => {}
    })

    this.composer = createComposerController({
      renderer: this.renderer,
      inputBox: this.layout.inputBox,
      promptGlyph: this.layout.promptGlyph,
      input: this.layout.input,
      autocompleteBox: this.layout.autocompleteBox,
      scrollBox: this.layout.scrollBox,
      subagentScrollBox: this.layout.subagentScrollBox,
      footerRightText: this.layout.footerRightText,
      promptQueue: this.promptQueue,
      mcpManager: this.mcpManager,
      modalCoordinator: this.modalCoordinator,
      transcriptSearch,
      getWave3Modals: () => this.wave3Modals,
      getApprovalQueue: () => this.approvalQueue,
      getSession: () => undefined,
      getTheme: () => PSIONIC_DARK_THEME,
      isClosing: () => this.closing,
      isTurnActive: () => false,
      getActiveAbort: () => undefined,
      getTBenchAutocompleteTasks: () => [],
      getResumePickerState: () => undefined,
      getActivePickerState: () => undefined,
      getViewingSubagentId: () => undefined,
      getPanelSelectedIndex: () => undefined,
      setPanelSelectedIndex: () => {},
      getVisibleSubagents: () => [],
      getFooterRightText: () => "",
      setViewedSubagent: () => {},
      refreshAgentPanel: () => {},
      refreshPromptQueueBar: () => {},
      refreshInteractiveOverlay: () => {},
      closeInteractiveOverlay: () => {},
      syncActiveViewport: () => {},
      updateChrome: () => {},
      stopSpinner: () => {},
      pushToast: () => "toast-id",
      openModelPicker: () => {},
      openThemePicker: () => {},
      openConfigPicker: () => {},
      openMcpPicker: () => {},
      openTranscriptSearch: () => {},
      openRewindModal: () => {},
      toggleVerboseTranscript: this.transcript.toggleVerboseTranscript,
      getFocusedTranscriptBlockId: this.transcript.getFocusedBlockId,
      focusNextTranscriptBlock: this.transcript.focusNextToolBlock,
      focusPrevTranscriptBlock: this.transcript.focusPrevToolBlock,
      toggleFocusedTranscriptBlock: this.transcript.toggleFocusedToolBlock,
      clearFocusedTranscriptBlock: this.transcript.clearFocusedToolBlock,
      checkTranscriptScrollVirtualization: this.transcript.checkTranscriptScrollVirtualization,
      jumpTranscriptToBottom: this.transcript.jumpTranscriptToBottom,
      clearLastAutoCopiedSelection: () => {},
      dispatchResumePickerKey: () => {},
      dispatchActivePickerKey: () => {},
      runSuspendedExternalEditor: async (txt) => ({ ok: true, changed: false, text: txt, editor: "noop" }),
      suspendToShell: async () => {},
      finishAndExit: async () => {},
      executeBashEscapePrompt: async () => {},
      runPrompt: async () => {},
      cwd: "/workspace",
      warmWorkspaceIndex: false,
      watchKeybindings: false
    })

    this.wave3Modals = createWave3ModalDispatcher({
      modalCoordinator: this.modalCoordinator,
      getSession: () => undefined,
      getMcpManager: () => this.mcpManager,
      getKeymapDispatcher: () => this.composer.keymapDispatcher,
      getCwd: () => "/workspace",
      getHomeDir: () => "/tmp",
      getThemeName: () => "dark",
      getScreenMode: () => "fullscreen",
      getEffort: () => "medium",
      getReducedMotion: () => true,
      onOpenRewindModal: () => {},
      onRedraw: () => {}
    })

    this.layout.input.focus()
    await this.setup.renderOnce()
  }

  async close(): Promise<void> {
    this.closing = true
    this.approvalQueue?.denyAllPending("tear close")
    this.modalCoordinator?.clear()
    this.composer?.dispose()
    this.transcript?.dispose()
    this.mcpManager?.disconnectAll()
    if (this.renderer && !this.renderer.isDestroyed) {
      this.renderer.destroy()
      await this.renderer.closed
    }
  }

  /**
   * Collect top-level mounted focusable/clickable tool & group cards inside `scrollBox`
   * (stopping descent into burst / settled-run children so child cards inside expanded
   * groups are not mistaken for top-level blocks).
   */
  private collectTopLevelBlocks(): Array<MountedBlockInfo> {
    const out: Array<MountedBlockInfo> = []
    const visit = (node: Renderable): void => {
      if (node.isDestroyed) return
      if (node instanceof BoxRenderable && typeof node.id === "string") {
        if (node.id.startsWith("psionic-burst-")) {
          out.push({ blockId: node.id.slice("psionic-burst-".length), kind: "group", node })
          return
        }
        if (node.id.startsWith("psionic-settled-run-")) {
          out.push({ blockId: node.id.slice("psionic-settled-run-".length), kind: "group", node })
          return
        }
        if (node.id.startsWith("psionic-tool-coalesced-edit:")) {
          out.push({ blockId: node.id.slice("psionic-tool-".length), kind: "group", node })
          return
        }
        if (node.id.startsWith("psionic-tool-")) {
          out.push({ blockId: node.id.slice("psionic-tool-".length), kind: "tool", node })
          return
        }
      }
      for (const child of node.getChildren()) {
        visit(child)
      }
    }
    visit(this.layout.scrollBox)
    return out
  }

  private verifyTreeHealth(issues: Array<DisclosureIssue>, label: string): void {
    const destroyed = walkLiveTreeForDestroyed(this.renderer.root)
    if (destroyed.length > 0) {
      issues.push({
        name: "zero-destroyed-renderables-in-tree",
        detail: `${label}: mounted destroyed renderables: ${destroyed.join(", ")}`
      })
    }
  }

  observe(): DisclosureHostSnapshot {
    const state = this.transcript.sessionStore.getState()
    return {
      turnsCount: state.turns.length,
      verbose: state.verbose,
      mountedBlocksCount: this.collectTopLevelBlocks().length,
      focusedBlockId: state.focusedBlockId,
      activeMode: this.composer.keymapDispatcher.mode.current(),
      composerFocused: this.renderer.currentFocusedEditor === this.layout.input,
      toolOverrideCount: Object.keys(state.toolExpansionOverrides).length,
      groupOverrideCount: Object.keys(state.groupExpansionOverrides).length
    }
  }

  async act(action: DisclosureAction): Promise<DisclosureReply> {
    const issues: Array<DisclosureIssue> = []

    switch (action.op) {
      case "streamExploratoryBurstTurn": {
        const turnNo = ++this.turnSeq
        const live = this.transcript.beginLiveTurn(turnNo, `Explore #${turnNo}`)
        const hooks = {
          renderer: this.renderer,
          turnContent: live.turnContent,
          getContext: this.transcript.buildToolRenderContext,
          onGroupChange: () => this.renderer.requestRender()
        }

        const firstId = this.nextCallId("read")
        const secondId = this.nextCallId(action.burstKind === "read-web" ? "webfetch" : "grep")
        const expectedBurstId = makeDeterministicGroupId("burst", firstId, live.turnItemId)

        live.liveToolManager.startTool(
          { id: firstId, name: "read", summary: "src/a.ts", rawArgs: JSON.stringify({ filePath: "src/a.ts" }) },
          hooks
        )
        live.liveToolManager.startTool(
          action.burstKind === "read-web"
            ? {
                id: secondId,
                name: "webfetch",
                summary: "https://example.com",
                rawArgs: JSON.stringify({ url: "https://example.com" })
              }
            : {
                id: secondId,
                name: "grep",
                summary: "export",
                rawArgs: JSON.stringify({ pattern: "export" })
              },
          hooks
        )
        await this.setup.renderOnce()

        if (action.toggleWhileLive && !this.transcript.isVerbose()) {
          const liveBurst = this.collectTopLevelBlocks().find((b) => b.blockId === expectedBurstId)
          if (!liveBurst) {
            issues.push({
              name: "deterministic-burst-id-preserved",
              detail: `expected live burst ${expectedBurstId} to be mounted`
            })
          } else {
            dispatchPrimaryHeaderClick(liveBurst.node)
            await this.setup.renderOnce()
          }
        }

        live.liveToolManager.finishTool(
          {
            id: firstId,
            name: "read",
            summary: "src/a.ts",
            preview: "2 lines",
            fullOutput: "export const a = 1\nexport const b = 2\n",
            ok: true,
            durationMs: 3
          },
          hooks
        )
        live.liveToolManager.finishTool(
          action.burstKind === "read-web"
            ? {
                id: secondId,
                name: "webfetch",
                summary: "https://example.com",
                preview: "200 OK",
                fullOutput: "Example Domain",
                ok: true,
                durationMs: 12
              }
            : {
                id: secondId,
                name: "grep",
                summary: "export",
                preview: "2 matches",
                fullOutput: "src/a.ts:1:export const a = 1\n",
                ok: true,
                durationMs: 4
              },
          hooks
        )

        const modeBeforeFinalize = this.transcript.sessionStore.getGroupExpansionMode(expectedBurstId)
        live.finalizeTurnItem({
          turnId: live.turnItemId,
          reasoning: "",
          tools: live.liveToolManager.getCompletedInputs(),
          reply: `Summary for turn #${turnNo}.`
        })
        live.dispose()
        this.knownGroupIds.add(expectedBurstId)

        // Remount static turn and verify deterministic burst ID preserved!
        this.transcript.remountVisible()
        await this.setup.renderOnce()

        if (!this.transcript.isVerbose()) {
          const remounted = this.collectTopLevelBlocks().find((b) => b.blockId === expectedBurstId)
          const modeAfterRemount = this.transcript.sessionStore.getGroupExpansionMode(expectedBurstId)
          if (!remounted || modeAfterRemount !== modeBeforeFinalize) {
            issues.push({
              name: "deterministic-burst-id-preserved",
              detail: `burst ${expectedBurstId} remount=${Boolean(remounted)}, mode ${String(modeBeforeFinalize)} -> ${String(modeAfterRemount)}`
            })
          }
        }
        this.verifyTreeHealth(issues, "streamExploratoryBurstTurn")
        break
      }

      case "streamMixedTurn": {
        const turnNo = ++this.turnSeq
        const live = this.transcript.beginLiveTurn(turnNo, `Edit and test #${turnNo}`)
        const hooks = {
          renderer: this.renderer,
          turnContent: live.turnContent,
          getContext: this.transcript.buildToolRenderContext,
          onGroupChange: () => this.renderer.requestRender()
        }

        const ed1 = this.nextCallId("edit")
        const ed2 = this.nextCallId("edit")
        const bashErr = this.nextCallId("bash")
        const sr1 = this.nextCallId("read")
        const sr2 = this.nextCallId("grep")
        const sr3 = this.nextCallId("bash")
        const sr4 = this.nextCallId("read")

        live.liveToolManager.finishTool(
          {
            id: ed1,
            name: "edit",
            summary: "src/app.ts",
            rawArgs: JSON.stringify({ filePath: "src/app.ts", oldString: "const x = 1", newString: "const x = 2" }),
            preview: "Edited",
            ok: true,
            durationMs: 4
          },
          hooks
        )
        live.liveToolManager.finishTool(
          {
            id: ed2,
            name: "edit",
            summary: "src/app.ts",
            rawArgs: JSON.stringify({ filePath: "src/app.ts", oldString: "const y = 3", newString: "const y = 4" }),
            preview: "Edited",
            ok: true,
            durationMs: 4
          },
          hooks
        )
        live.liveToolManager.finishTool(
          {
            id: bashErr,
            name: "bash",
            summary: "pnpm test",
            rawArgs: JSON.stringify({ command: "pnpm test" }),
            stdout: Array.from({ length: 10 }, (_, i) => `test output line ${i + 1}`).join("\n"),
            exitCode: 1,
            preview: "failed",
            ok: false,
            durationMs: 25
          },
          hooks
        )
        live.liveToolManager.finishTool(
          {
            id: sr1,
            name: "read",
            summary: "src/one.ts",
            rawArgs: JSON.stringify({ filePath: "src/one.ts" }),
            preview: "5 lines",
            ok: true,
            durationMs: 2
          },
          hooks
        )
        live.liveToolManager.finishTool(
          {
            id: sr2,
            name: "grep",
            summary: "foo",
            rawArgs: JSON.stringify({ pattern: "foo" }),
            preview: "1 match",
            ok: true,
            durationMs: 2
          },
          hooks
        )
        live.liveToolManager.finishTool(
          {
            id: sr3,
            name: "bash",
            summary: "echo ok",
            rawArgs: JSON.stringify({ command: "echo ok" }),
            stdout: "ok\n",
            exitCode: 0,
            preview: "ok",
            ok: true,
            durationMs: 3
          },
          hooks
        )
        live.liveToolManager.finishTool(
          {
            id: sr4,
            name: "read",
            summary: "src/two.ts",
            rawArgs: JSON.stringify({ filePath: "src/two.ts" }),
            preview: "5 lines",
            ok: true,
            durationMs: 2
          },
          hooks
        )

        this.knownGroupIds.add(makeDeterministicGroupId("coalesced-edit", ed1, live.turnItemId))
        this.knownGroupIds.add(makeDeterministicGroupId("settled-run", sr1, live.turnItemId))

        live.finalizeTurnItem({
          turnId: live.turnItemId,
          reasoning: "",
          tools: live.liveToolManager.getCompletedInputs(),
          reply: `Mixed turn #${turnNo} complete.`
        })
        live.dispose()
        this.transcript.remountVisible()
        await this.setup.renderOnce()
        this.verifyTreeHealth(issues, "streamMixedTurn")
        break
      }

      case "clickToggleBlock": {
        const blocks = this.collectTopLevelBlocks()
        if (blocks.length === 0) break
        const target = blocks[Math.abs(action.targetIndex) % blocks.length]!
        const beforeState = this.transcript.sessionStore.getState()
        const beforeTools = { ...beforeState.toolExpansionOverrides }
        const beforeGroups = { ...beforeState.groupExpansionOverrides }
        const prevMode: ToolExpansionMode =
          target.kind === "group"
            ? (beforeGroups[target.blockId] ?? "collapsed")
            : (beforeTools[target.blockId] ?? "collapsed")
        const expectedNextMode = nextToolExpansionMode(prevMode)

        const clicked = dispatchPrimaryHeaderClick(target.node)
        await this.setup.renderOnce()
        if (!clicked) {
          issues.push({
            name: "three-state-cycle-consistent",
            detail: `failed to dispatch click on block ${target.blockId}`
          })
          break
        }

        const afterState = this.transcript.sessionStore.getState()
        const actualStored =
          target.kind === "group"
            ? afterState.groupExpansionOverrides[target.blockId]
            : afterState.toolExpansionOverrides[target.blockId]
        const expectedStored: ToolExpansionMode | undefined =
          expectedNextMode === "collapsed" ? undefined : expectedNextMode

        if (actualStored !== expectedStored) {
          issues.push({
            name: "three-state-cycle-consistent",
            detail: `block ${target.blockId} (${target.kind}): expected stored=${String(expectedStored)}, got ${String(actualStored)}`
          })
        }

        // Verify STRICT isolation: zero sibling tool or group overrides may change!
        const expectedTools: Record<string, ToolExpansionMode> = { ...beforeTools }
        const expectedGroups: Record<string, ToolExpansionMode> = { ...beforeGroups }
        if (target.kind === "tool") {
          if (expectedStored === undefined) delete expectedTools[target.blockId]
          else expectedTools[target.blockId] = expectedStored
        } else {
          if (expectedStored === undefined) delete expectedGroups[target.blockId]
          else expectedGroups[target.blockId] = expectedStored
        }

        if (
          !recordEqual(afterState.toolExpansionOverrides, expectedTools) ||
          !recordEqual(afterState.groupExpansionOverrides, expectedGroups)
        ) {
          issues.push({
            name: "per-block-toggle-isolation",
            detail: `toggling ${target.kind}:${target.blockId} mutated sibling overrides`
          })
        }

        this.verifyTreeHealth(issues, "clickToggleBlock")
        break
      }

      case "toggleCtrlO": {
        const beforeState = this.transcript.sessionStore.getState()
        const beforeVerbose = beforeState.verbose
        const beforeTools = { ...beforeState.toolExpansionOverrides }
        const beforeGroups = { ...beforeState.groupExpansionOverrides }

        this.mockInput.pressKey("o", { ctrl: true })
        await this.setup.renderOnce()

        if (this.plantOverrideClobberBug) {
          // Harness-only planted regression (`--bug override-clobber`): clobbers group overrides on Ctrl+O!
          for (const gid of Object.keys(this.transcript.sessionStore.getState().groupExpansionOverrides)) {
            this.transcript.sessionStore.setGroupExpansionMode(gid, undefined)
          }
          this.transcript.remountVisible()
          await this.setup.renderOnce()
        }

        const afterState = this.transcript.sessionStore.getState()
        if (afterState.verbose === beforeVerbose) {
          issues.push({
            name: "ctrl-o-flips-verbose",
            detail: `Ctrl+O did not flip verbose (stayed ${String(afterState.verbose)})`
          })
        }
        if (!recordEqual(afterState.toolExpansionOverrides, beforeTools)) {
          issues.push({
            name: "ctrl-o-preserves-tool-overrides",
            detail: `Ctrl+O clobbered toolExpansionOverrides: ${JSON.stringify(beforeTools)} -> ${JSON.stringify(afterState.toolExpansionOverrides)}`
          })
        }
        if (!recordEqual(afterState.groupExpansionOverrides, beforeGroups)) {
          issues.push({
            name: "ctrl-o-preserves-group-overrides",
            detail: `Ctrl+O clobbered groupExpansionOverrides: ${JSON.stringify(beforeGroups)} -> ${JSON.stringify(afterState.groupExpansionOverrides)}`
          })
        }

        // When returning to compact mode, verify mounted groups with "preview" override render their preview body
        if (!afterState.verbose) {
          const blocks = this.collectTopLevelBlocks()
          for (const b of blocks) {
            if (b.kind === "group" && b.node.id.startsWith("psionic-burst-")) {
              const mode = afterState.groupExpansionOverrides[b.blockId] ?? "collapsed"
              const text = collectTextContent(b.node)
              if (mode === "preview" && !text.includes("Read (")) {
                issues.push({
                  name: "ctrl-o-restores-compact-modes",
                  detail: `burst ${b.blockId} expected preview VerbGroup heading after returning to compact mode`
                })
              }
            }
          }
        }
        this.verifyTreeHealth(issues, "toggleCtrlO")
        break
      }

      case "keyboardNavigateAndToggle": {
        const blocksBefore = this.collectTopLevelBlocks()
        if (blocksBefore.length === 0) {
          this.layout.input.focus()
          this.mockInput.pressKey(action.direction === "next" ? "]" : "[", { meta: true })
          await this.setup.renderOnce()
          if (
            this.transcript.getFocusedBlockId() !== undefined ||
            this.composer.keymapDispatcher.mode.current() !== "composer" ||
            this.renderer.currentFocusedEditor !== this.layout.input
          ) {
            issues.push({
              name: "empty-transcript-never-strands-focus",
              detail: `empty transcript stranded focus (focused=${String(this.transcript.getFocusedBlockId())}, mode=${this.composer.keymapDispatcher.mode.current()})`
            })
          }
          break
        }

        // Enter transcript focus mode via global Alt+] or Alt+[
        this.mockInput.pressKey(action.direction === "next" ? "]" : "[", { meta: true })
        await this.setup.renderOnce()

        const initialFocused = this.transcript.getFocusedBlockId()
        if (
          initialFocused === undefined ||
          this.composer.keymapDispatcher.mode.current() !== "transcript" ||
          this.renderer.currentFocusedEditor !== null
        ) {
          issues.push({
            name: "focus-enters-transcript-mode",
            detail: `expected transcript mode with blurred composer (focused=${String(initialFocused)}, mode=${this.composer.keymapDispatcher.mode.current()})`
          })
          break
        }

        // Step with `]` or `[` inside transcript mode
        for (let s = 0; s < action.steps; s += 1) {
          this.mockInput.pressKey(action.direction === "next" ? "]" : "[")
          await this.setup.renderOnce()
        }

        const focusedId = this.transcript.getFocusedBlockId()
        const mountedNow = this.collectTopLevelBlocks()
        const accentedBlocks = mountedNow.filter((b) => hasLeftRailAccent(b.node))
        if (!focusedId || accentedBlocks.length !== 1 || accentedBlocks[0]!.blockId !== focusedId) {
          issues.push({
            name: "single-focused-block-accent",
            detail: `expected exactly 1 focused block '${String(focusedId)}' with left-rail border, got [${accentedBlocks.map((b) => b.blockId).join(", ")}]`
          })
        }

        // Toggle focused block with Enter or Space and verify exact 3-state transition
        const focusedBlock = mountedNow.find((b) => b.blockId === focusedId)
        if (focusedBlock) {
          const beforeState = this.transcript.sessionStore.getState()
          const prevMode: ToolExpansionMode =
            focusedBlock.kind === "group"
              ? (beforeState.groupExpansionOverrides[focusedBlock.blockId] ?? "collapsed")
              : (beforeState.toolExpansionOverrides[focusedBlock.blockId] ?? "collapsed")
          const expectedNext = nextToolExpansionMode(prevMode)
          const expectedStored: ToolExpansionMode | undefined =
            expectedNext === "collapsed" ? undefined : expectedNext

          if (action.toggleKey === "return") this.mockInput.pressEnter()
          else this.mockInput.pressKey(" ")
          await this.setup.renderOnce()

          const afterState = this.transcript.sessionStore.getState()
          const actualStored =
            focusedBlock.kind === "group"
              ? afterState.groupExpansionOverrides[focusedBlock.blockId]
              : afterState.toolExpansionOverrides[focusedBlock.blockId]

          if (actualStored !== expectedStored) {
            issues.push({
              name: "keyboard-toggle-cycles-focused-block",
              detail: `focused ${focusedBlock.kind}:${focusedBlock.blockId} expected ${String(expectedStored)}, got ${String(actualStored)}`
            })
          }
        }

        if (action.exitWithEsc) {
          this.mockInput.pressEscape()
          await this.setup.renderOnce()
          if (
            this.transcript.getFocusedBlockId() !== undefined ||
            this.composer.keymapDispatcher.mode.current() !== "composer" ||
            this.renderer.currentFocusedEditor !== this.layout.input
          ) {
            issues.push({
              name: "esc-exits-focus-to-composer",
              detail: `Esc failed to return focus to composer (focused=${String(this.transcript.getFocusedBlockId())}, mode=${this.composer.keymapDispatcher.mode.current()})`
            })
          }
        }
        this.verifyTreeHealth(issues, "keyboardNavigateAndToggle")
        break
      }

      case "remountVisible": {
        const beforeState = this.transcript.sessionStore.getState()
        const beforeTools = { ...beforeState.toolExpansionOverrides }
        const beforeGroups = { ...beforeState.groupExpansionOverrides }
        const beforeFocused = beforeState.focusedBlockId

        this.transcript.remountVisible()
        await this.setup.renderOnce()

        const afterState = this.transcript.sessionStore.getState()
        if (
          !recordEqual(afterState.toolExpansionOverrides, beforeTools) ||
          !recordEqual(afterState.groupExpansionOverrides, beforeGroups) ||
          afterState.focusedBlockId !== beforeFocused
        ) {
          issues.push({
            name: "remount-preserves-disclosure-state",
            detail: `remountVisible() altered disclosure/focus state`
          })
        }
        this.verifyTreeHealth(issues, "remountVisible")
        break
      }
    }

    const snap = this.observe()
    return {
      issues,
      verbose: snap.verbose,
      mountedBlocksCount: snap.mountedBlocksCount,
      focusedBlockId: snap.focusedBlockId
    }
  }
}

const disclosureHost = host<
  TuiDisclosureAndFocusHarness,
  DisclosureAction,
  DisclosureReply,
  DisclosureHostSnapshot
>({
  open: async (ctx) => {
    const app = new TuiDisclosureAndFocusHarness(ctx.bug === "override-clobber")
    await app.open()
    return app
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close()
})

interface DisclosureModelState {
  stepSeq: number
}

export default test<DisclosureAction, DisclosureModelState, { tui: typeof disclosureHost }>({
  id: "psionic-tui-disclosure-and-focus",
  description:
    "Headless OpenTUI GB-01/GB-02/GB-06 progressive disclosure, per-group click isolation, 3-state cycling, Ctrl+O override preservation, keyboard block focus, and remountVisible() state consistency",
  bug: "override-clobber",
  maxSteps: 14,
  hosts: { tui: disclosureHost },

  state: () => ({ stepSeq: 0 }),

  choices(w): Choice<DisclosureAction>[] {
    const snap = w.snapshots.tui
    const seq = w.state.stepSeq
    const out: Array<Choice<DisclosureAction>> = [
      choice<DisclosureAction>(
        { op: "streamExploratoryBurstTurn", burstKind: "read-search", toggleWhileLive: true },
        5
      ),
      choice<DisclosureAction>(
        { op: "streamExploratoryBurstTurn", burstKind: "read-web", toggleWhileLive: false },
        4
      ),
      choice<DisclosureAction>({ op: "streamMixedTurn" }, 4),
      choice<DisclosureAction>({ op: "toggleCtrlO" }, 5),
      choice<DisclosureAction>(
        {
          op: "keyboardNavigateAndToggle",
          direction: seq % 2 === 0 ? "next" : "prev",
          steps: (seq % 3) + 1,
          toggleKey: seq % 2 === 0 ? "return" : "space",
          exitWithEsc: true
        },
        4
      ),
      choice<DisclosureAction>({ op: "remountVisible" }, 3)
    ]

    if (snap.mountedBlocksCount > 0) {
      out.push(choice<DisclosureAction>({ op: "clickToggleBlock", targetIndex: seq }, 6))
      out.push(choice<DisclosureAction>({ op: "clickToggleBlock", targetIndex: seq + 1 }, 5))
      out.push(
        choice<DisclosureAction>(
          {
            op: "keyboardNavigateAndToggle",
            direction: "next",
            steps: 1,
            toggleKey: "space",
            exitWithEsc: false
          },
          3
        )
      )
    }

    return out
  },

  act(w, action) {
    w.state.stepSeq += 1
    w.hosts.tui.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as DisclosureReply
    for (const issue of reply.issues) {
      assert(false, issue.name, `${JSON.stringify(sent.action)}: ${issue.detail}`)
    }
  },

  check(w) {
    const snap = w.snapshots.tui
    if (snap.focusedBlockId !== undefined) {
      expect(snap.activeMode, "focused-block-implies-transcript-mode").toEqual("transcript")
      expect(snap.composerFocused, "focused-block-blurs-composer").toEqual(false)
    } else {
      expect(snap.activeMode, "unfocused-implies-composer-mode").toEqual("composer")
      expect(snap.composerFocused, "unfocused-focuses-composer").toEqual(true)
    }
  }
})
