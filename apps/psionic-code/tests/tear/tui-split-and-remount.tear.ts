/**
 * Headless OpenTUI Tear Model-Based Test (`@anomaly/tear/mbt` + `@opentui/core/testing`)
 * for Wave 3D (`#14807`):
 * - `@opentui/keymap@0.9.18` focus-aware mode stack (`"composer"`, `"approval"`, `"modal"`, `"picker"`, `"subagent"`)
 *   + `registerTextareaMappingSuspension` + `registerEditBufferCommands` + `Ctrl+P` readline safety
 * - Multi-round `think -> prose -> tool -> prose` turn streaming, `Ctrl+O` verbose toggle, scroll & terminal
 *   resize (`60x20` <-> `140x45`), and `RewindModal` checkpoint truncation + remount
 * - Deterministic composer vs. tool-approval focus arbitration (zero wall-clock timers: pausing > 1,000ms mid-sentence
 *   while typing `"fix bug 123"` + `Enter` keeps digits in composer; explicit `Tab` switches focus to approve/deny)
 * - Absolute `zIndex` overlays (`Toast` `zIndex: 2600`, `Modal` `zIndex: 3000`, `position: "absolute"`) with
 *   `renderAfter` hardware-cursor bleed suppression, zero `scrollBox` layout reflows, and safe focus restoration.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  createTerminalSpanRecorder,
  type TerminalFrame,
  type TerminalSpanRecorder
} from "@anomaly/tear/host/record"
import {
  DEFAULT_PSIONIC_BASE_URL,
  DEFAULT_PSIONIC_MODEL_ID,
  SimulatedPsionicSse,
  SimulationNetwork
} from "@openagentsinc/agent/testing/index.ts"
import { BoxRenderable, type CliRenderer, type Renderable } from "@opentui/core"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  MockTreeSitterClient,
  createMockKeys,
  createMockMouse,
  createTestRenderer,
  type MockInput,
  type MockMouse,
  type TestRendererSetup
} from "@opentui/core/testing"
import type { ToolApprovalDecision } from "../../src/chat/permissions.ts"
import type { ChatEndpoint } from "../../src/chat/provider.ts"
import { ChatSession } from "../../src/chat/session.ts"
import { createSessionTranscript } from "../../src/chat/transcript.ts"
import { McpManager } from "../../src/mcp/client.ts"
import { ApprovalQueueController, renderApprovalPanel } from "../../src/tui/approvalPanel.ts"
import { createTuiShellLayout, type TuiShellLayout } from "../../src/tui/chromeHelpers.ts"
import {
  DEFAULT_COMPOSER_PLACEHOLDER,
  createComposerController,
  type ComposerController
} from "../../src/tui/composerController.ts"
import { createHelpModalDescriptor, renderHelpModal, type HelpModalState } from "../../src/tui/helpOverlay.ts"
import { TranscriptSearchController } from "../../src/tui/interactivePickers.ts"
import {
  createChatAppModalCoordinator,
  createWave3ModalDispatcher,
  type ChatAppModalCoordinator,
  type Wave3ModalDispatcher
} from "../../src/tui/modalDispatcher.ts"
import {
  MODAL_OVERLAY_Z_INDEX,
  createModalOverlayContainer
} from "../../src/tui/modalPrimitives.ts"
import { PromptQueue, renderPromptQueueBar } from "../../src/tui/promptQueue.ts"
import {
  createRewindModalDescriptor,
  renderRewindModal,
  type RewindModalResult,
  type RewindModalState
} from "../../src/tui/rewindModal.ts"
import {
  SplitFooterController,
  shutdownSplitFooterRenderer
} from "../../src/tui/splitFooter/index.ts"
import { PSIONIC_DARK_THEME } from "../../src/tui/theme.ts"
import {
  TOAST_OVERLAY_Z_INDEX,
  ToastQueueController,
  mountToastOverlayLayer
} from "../../src/tui/toastQueue.ts"
import {
  createTranscriptController,
  planStaticTurnSegments,
  type TranscriptController
} from "../../src/tui/transcriptController.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: DEFAULT_PSIONIC_BASE_URL,
  model: DEFAULT_PSIONIC_MODEL_ID
}

export type ViewportSpec =
  | { readonly cols: 60; readonly rows: 20 }
  | { readonly cols: 100; readonly rows: 30 }
  | { readonly cols: 140; readonly rows: 45 }

export type TuiAction =
  | { readonly op: "streamMultiRoundTurn"; readonly label: string }
  | { readonly op: "toggleCtrlO" }
  | { readonly op: "resizeAndScroll"; readonly cols: 60 | 100 | 140; readonly rows: 20 | 30 | 45 }
  | { readonly op: "approvalMidSentenceAndTabResolve"; readonly decision: "allow" | "deny" }
  | { readonly op: "toastOverlayCycle"; readonly tier: "info" | "warning" | "success" }
  | { readonly op: "helpModalCycle" }
  | { readonly op: "rewindModalTruncate" }
  | { readonly op: "composerReadlineCtrlP" }
  | { readonly op: "splitFooterLiveBurstAndSettle"; readonly burstSize: 2 | 3 }
  | { readonly op: "splitFooterInterruptActiveTurn" }
  | { readonly op: "splitFooterResizeReplay"; readonly cols: 72 | 100 | 120 }

export interface TuiIssue {
  readonly name:
    | "composer-retains-focus-across-approval-pause"
    | "approval-tab-handoff-and-focus-restore"
    | "toast-overlay-absolute-zindex"
    | "toast-zero-layout-reflow"
    | "toast-suppresses-cursor-bleed"
    | "modal-overlay-zindex-3000"
    | "modal-zero-layout-reflow"
    | "modal-suppresses-cursor-bleed"
    | "modal-restores-live-focus"
    | "chronological-turn-segments"
    | "ctrl-p-never-hijacked-in-composer"
    | "zero-destroyed-renderables-in-tree"
    | "viewport-dimensions-synced"
    | "split-footer-live-until-settled"
    | "split-footer-single-commit-no-duplicates"
    | "split-footer-no-live-hints-in-scrollback"
    | "split-footer-interrupt-flush-and-clear"
    | "split-footer-multi-turn-resize-replay"
  readonly detail: string
}

export interface TuiActionReply {
  readonly issues: ReadonlyArray<TuiIssue>
  readonly turnsCount: number
  readonly verbose: boolean
  readonly cols: number
  readonly rows: number
}

export interface TuiHostSnapshot {
  readonly turnsCount: number
  readonly verbose: boolean
  readonly cols: number
  readonly rows: number
  readonly modalOpen: boolean
  readonly pendingApprovals: number
  readonly activeMode: string
  readonly composerFocused: boolean
  readonly splitTurnsCount: number
  readonly splitLiveBoxVisible: boolean
}

interface FakeTimer {
  readonly id: number
  readonly runAt: number
  readonly fn: () => void
  cleared: boolean
}

class DeterministicClock {
  private nowMs = 10_000
  private nextId = 1
  private readonly timers: Array<FakeTimer> = []

  readonly now = (): number => this.nowMs

  readonly setTimer = (fn: () => void, ms: number): number => {
    const id = this.nextId++
    this.timers.push({ id, runAt: this.nowMs + Math.max(1, ms), fn, cleared: false })
    return id
  }

  readonly clearTimer = (handle: unknown): void => {
    const found = this.timers.find((t) => t.id === handle)
    if (found) found.cleared = true
  }

  advance(deltaMs: number): void {
    const target = this.nowMs + Math.max(0, deltaMs)
    while (true) {
      const due = this.timers
        .filter((t) => !t.cleared && t.runAt <= target)
        .sort((a, b) => a.runAt - b.runAt || a.id - b.id)[0]
      if (!due) break
      this.nowMs = due.runAt
      due.cleared = true
      due.fn()
    }
    this.nowMs = target
  }
}

function walkLiveTreeForDestroyed(node: Renderable, pathPrefix: string = "root"): Array<string> {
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

const decoder = new TextDecoder()

function readScreenText(renderer: CliRenderer): string {
  return decoder.decode(renderer.currentRenderBuffer.getRealCharBytes(false))
}

class TuiSplitAndRemountHarness {
  private readonly plantApprovalStealsDigitsBug: boolean
  private readonly recorder: TerminalSpanRecorder
  private frameSeq = 0
  private tmpRoot = ""
  private cwd = ""
  private homeDir = ""
  private readonly clock = new DeterministicClock()
  private readonly sse = SimulatedPsionicSse.createController()
  private simNet!: ReturnType<typeof SimulationNetwork.makeSync>
  private setup!: TestRendererSetup
  private renderer!: CliRenderer
  private mockInput!: MockInput
  private mockMouse!: MockMouse
  private layout!: TuiShellLayout
  private toastQueue!: ToastQueueController
  private toastOverlay!: ReturnType<typeof mountToastOverlayLayer>
  private modalOverlayContainer!: ReturnType<typeof createModalOverlayContainer>
  private modalCoordinator!: ChatAppModalCoordinator
  private wave3Modals!: Wave3ModalDispatcher
  private mcpManager!: McpManager
  private session!: ChatSession
  private approvalQueue!: ApprovalQueueController
  private promptQueue!: PromptQueue
  private transcript!: TranscriptController
  private composer!: ComposerController
  private turnActive = false
  private turnSeq = 0
  private closing = false
  private submittedPrompts: Array<string> = []
  private splitSetup!: TestRendererSetup
  private splitLiveToolBox!: BoxRenderable
  private splitFooter!: SplitFooterController
  private splitTranscript!: TranscriptController
  private splitTurnSeq = 0
  private readonly splitCommittedToolIds = new Set<string>()
  private readonly splitTurnMarkers: Array<string> = []

  constructor(plantApprovalStealsDigitsBug: boolean, recordDir?: string) {
    this.plantApprovalStealsDigitsBug = plantApprovalStealsDigitsBug
    this.recorder = createTerminalSpanRecorder(recordDir, {
      node: "tui",
      scale: 1,
      padding: 4
    })
  }

  private captureFrame(label: string): void {
    if (!this.recorder.enabled || !this.renderer || this.renderer.isDestroyed) return
    const rawLines = readScreenText(this.renderer).split("\n")
    const cols = Math.max(1, this.renderer.width)
    const rows = Math.max(1, this.renderer.height)
    const lines: Array<{ readonly spans: readonly [{ readonly text: string }] }> = []
    for (let r = 0; r < rows; r += 1) {
      const text = (rawLines[r] ?? "").slice(0, cols)
      lines.push({ spans: [{ text }] })
    }
    const frame: TerminalFrame = { cols, rows, lines }
    const tNs = BigInt(this.clock.now()) * 1_000_000n + BigInt(++this.frameSeq)
    this.recorder.capture(tNs, frame, label)
  }

  async open(): Promise<void> {
    this.tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tear-tui-14807-"))
    this.cwd = path.join(this.tmpRoot, "workspace")
    this.homeDir = path.join(this.tmpRoot, "home")
    fs.mkdirSync(path.join(this.cwd, "src"), { recursive: true })
    fs.mkdirSync(this.homeDir, { recursive: true })
    fs.writeFileSync(path.join(this.cwd, "src", "index.ts"), "export const v = 1\n", "utf8")

    this.simNet = SimulationNetwork.makeSync(this.sse.routes())

    this.setup = await createTestRenderer({
      width: 100,
      height: 30,
      backgroundColor: PSIONIC_DARK_THEME.surface.ground,
      exitOnCtrlC: false,
      kittyKeyboard: true,
      useMouse: true
    })
    await this.setup.renderer.setupTerminal()
    this.renderer = this.setup.renderer
    this.mockInput = this.setup.mockInput ?? createMockKeys(this.renderer)
    this.mockMouse = this.setup.mockMouse ?? createMockMouse(this.renderer)

    this.layout = createTuiShellLayout(
      this.renderer,
      PSIONIC_DARK_THEME,
      "local",
      DEFAULT_COMPOSER_PLACEHOLDER
    )

    this.toastQueue = new ToastQueueController({
      now: this.clock.now,
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer
    })
    this.toastOverlay = mountToastOverlayLayer(
      this.renderer,
      this.toastQueue,
      () => PSIONIC_DARK_THEME,
      { host: this.layout.shell }
    )

    this.modalOverlayContainer = createModalOverlayContainer(this.renderer, PSIONIC_DARK_THEME, {
      host: this.layout.shell,
      id: "psionic-tear-modal-overlay",
      top: 1,
      left: 2,
      right: 2
    })

    const syncModalOverlay = (): void => {
      if (this.closing || this.renderer.isDestroyed) return
      const top = this.modalCoordinator.stack.top()
      if (!top) {
        for (const child of [...this.modalOverlayContainer.getChildren()]) {
          this.modalOverlayContainer.remove(child)
          child.destroyRecursively()
        }
        this.modalOverlayContainer.visible = false
        return
      }
      this.modalOverlayContainer.visible = true
      if (top.descriptor.kind === "help") {
        renderHelpModal(
          this.renderer,
          this.modalOverlayContainer,
          PSIONIC_DARK_THEME,
          top.descriptor.getState() as HelpModalState
        )
      } else if (top.descriptor.kind === "rewind-modal") {
        renderRewindModal(
          this.renderer,
          this.modalOverlayContainer,
          PSIONIC_DARK_THEME,
          top.descriptor.getState() as RewindModalState
        )
      } else {
        this.modalCoordinator.renderTop(
          this.renderer,
          this.modalOverlayContainer,
          PSIONIC_DARK_THEME
        )
      }
    }

    this.modalCoordinator = createChatAppModalCoordinator({
      onChange: syncModalOverlay
    })

    this.mcpManager = new McpManager({
      cwd: this.cwd,
      homeDir: this.homeDir,
      trustedWorkspace: true
    })

    const writer = createSessionTranscript({
      cwd: this.cwd,
      endpoint: LOCAL_ENDPOINT,
      homeDir: this.homeDir
    })
    this.session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      this.cwd,
      writer,
      {
        homeDir: this.homeDir,
        bare: true,
        persistGoal: false,
        decisionSettings: { enabled: false },
        enableMemory: false,
        enableMemoryExtraction: false,
        enableMemoryConsolidation: false,
        enableLocalLlmMemory: false,
        enableBackgroundReviews: false,
        watchSettings: false,
        watchSkills: false,
        loadSettingsPermissions: false,
        loadSettingsHooks: false,
        registerInTeamDirectory: false,
        trustedWorkspace: true,
        enforceWorkspaceTrust: false,
        mcpManager: this.mcpManager,
        permissionMode: "ask"
      }
    )

    this.promptQueue = new PromptQueue()
    const transcriptSearch = new TranscriptSearchController()

    this.approvalQueue = new ApprovalQueueController({
      cwd: this.cwd,
      homeDir: this.homeDir,
      now: this.clock.now,
      passthroughComposerOnTypingGuard: true,
      persistRulesInternally: false,
      onChange: () => {
        if (this.closing || this.renderer.isDestroyed) return
        renderApprovalPanel(
          this.renderer,
          this.layout.approvalPanelBox,
          PSIONIC_DARK_THEME,
          this.approvalQueue,
          { composerText: this.layout.input.plainText, nowMs: this.clock.now() }
        )
      }
    })

    this.transcript = createTranscriptController({
      renderer: this.renderer,
      scrollBox: this.layout.scrollBox,
      stickyPromptBar: this.layout.stickyPromptBar,
      stickyPromptText: this.layout.stickyPromptText,
      jumpToBottomBar: this.layout.jumpToBottomBar,
      jumpToBottomText: this.layout.jumpToBottomText,
      initialVerbose: false,
      initialShowThinking: true,
      isClosing: () => this.closing,
      getTheme: () => PSIONIC_DARK_THEME,
      getSession: () => this.session,
      getReducedMotion: () => true,
      getCollapsedReadGroups: () => true,
      getShowTokenSpeed: () => false,
      emitToScrollbackIfSplitFooter: () => {},
      buildWelcomeNode: () => this.layout.stickyPromptBar,
      onWelcomeUnmounted: () => {},
      pushToast: (t) => this.toastQueue.push(t).id,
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
      getSession: () => this.session,
      getTheme: () => PSIONIC_DARK_THEME,
      isClosing: () => this.closing,
      isTurnActive: () => this.turnActive,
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
      refreshPromptQueueBar: () => {
        renderPromptQueueBar(
          this.renderer,
          this.layout.queueBarBox,
          PSIONIC_DARK_THEME,
          this.promptQueue,
          { maxWidth: Math.max(20, this.renderer.width - 4) }
        )
      },
      refreshInteractiveOverlay: () => {},
      closeInteractiveOverlay: () => {},
      syncActiveViewport: syncModalOverlay,
      updateChrome: () => {},
      stopSpinner: () => {},
      pushToast: (t) => this.toastQueue.push(t).id,
      openModelPicker: () => {},
      openThemePicker: () => {},
      openConfigPicker: () => {},
      openMcpPicker: () => {},
      openTranscriptSearch: () => {},
      openRewindModal: () => this.openRewindOverlay(),
      toggleVerboseTranscript: () => this.transcript.toggleVerboseTranscript(),
      checkTranscriptScrollVirtualization: () => this.transcript.checkTranscriptScrollVirtualization(),
      jumpTranscriptToBottom: () => this.transcript.jumpTranscriptToBottom(),
      clearLastAutoCopiedSelection: () => {},
      dispatchResumePickerKey: () => {},
      dispatchActivePickerKey: () => {},
      runSuspendedExternalEditor: async (txt) => ({ ok: true, changed: false, text: txt, editor: "noop" }),
      suspendToShell: async () => {},
      finishAndExit: async () => {},
      executeBashEscapePrompt: async () => {},
      runPrompt: async (raw) => {
        if (this.turnActive) {
          this.promptQueue.enqueue(raw)
          renderPromptQueueBar(
            this.renderer,
            this.layout.queueBarBox,
            PSIONIC_DARK_THEME,
            this.promptQueue,
            { maxWidth: Math.max(20, this.renderer.width - 4) }
          )
        } else {
          this.submittedPrompts.push(raw)
        }
      },
      cwd: this.cwd,
      homeDir: this.homeDir,
      warmWorkspaceIndex: false,
      watchKeybindings: false,
      now: this.clock.now
    })

    this.wave3Modals = createWave3ModalDispatcher({
      modalCoordinator: this.modalCoordinator,
      getSession: () => this.session,
      getMcpManager: () => this.mcpManager,
      getKeymapDispatcher: () => this.composer.keymapDispatcher,
      getCwd: () => this.cwd,
      getHomeDir: () => this.homeDir,
      getThemeName: () => "dark",
      getScreenMode: () => "fullscreen",
      getEffort: () => "medium",
      getReducedMotion: () => true,
      onOpenRewindModal: () => this.openRewindOverlay(),
      onRedraw: syncModalOverlay
    })

    this.layout.input.focus()
    await this.setup.renderOnce()

    // Secondary headless split-footer renderer for GB-07 single-commit / burst / interrupt / resize-replay invariants
    this.splitSetup = await createTestRenderer({
      width: 100,
      height: 28,
      screenMode: "split-footer",
      footerHeight: 5,
      externalOutputMode: "capture-stdout",
      useMouse: false,
      clearOnShutdown: false
    })
    const splitMockTs = new MockTreeSitterClient({ autoResolveTimeout: 0 })
    splitMockTs.setMockResult({ highlights: [] })
    const splitLayout = createTuiShellLayout(
      this.splitSetup.renderer,
      PSIONIC_DARK_THEME,
      "local",
      DEFAULT_COMPOSER_PLACEHOLDER
    )
    this.splitLiveToolBox = new BoxRenderable(this.splitSetup.renderer, {
      id: "psionic-tear-split-live-tool-box",
      width: "100%",
      flexDirection: "column",
      visible: false
    })
    splitLayout.shell.add(this.splitLiveToolBox, 0)
    let baseSplitTranscriptRef!: TranscriptController
    this.splitFooter = new SplitFooterController({
      renderer: this.splitSetup.renderer,
      initialMode: "split-footer",
      refs: {
        shell: splitLayout.shell,
        viewportBox: splitLayout.viewportBox,
        transcriptViewportBox: splitLayout.transcriptViewportBox,
        subagentScrollBox: splitLayout.subagentScrollBox,
        resumePickerBox: splitLayout.resumePickerBox,
        overlayPickerBox: splitLayout.overlayPickerBox,
        modalOverlayBox: splitLayout.modalOverlayBox,
        input: splitLayout.input,
        footerBar: splitLayout.footerBar,
        toastSlotBox: splitLayout.toastSlotBox,
        statusLineBox: splitLayout.statusLineBox,
        agentPanelBox: splitLayout.agentPanelBox,
        autocompleteBox: splitLayout.autocompleteBox,
        queueBarBox: splitLayout.queueBarBox,
        approvalPanelBox: splitLayout.approvalPanelBox,
        liveToolBox: this.splitLiveToolBox
      },
      probes: {
        isClosing: () => this.closing,
        hasModalOpen: () => false,
        hasPickerOpen: () => false,
        isViewingSubagent: () => false,
        hasPendingApproval: () => false
      },
      getTheme: () => PSIONIC_DARK_THEME,
      getSession: () => undefined,
      getCwd: () => this.cwd,
      getShowThinking: () => true,
      getShowTokenSpeed: () => false,
      getCollapsedReadGroups: () => true,
      getToolRenderContext: () => baseSplitTranscriptRef.buildToolRenderContext(),
      wrotePriorOutput: false,
      resizeDebounceMs: 30,
      treeSitterClient: splitMockTs,
      env: { TERM: "xterm-256color" }
    })
    const baseSplitTranscript = createTranscriptController({
      renderer: this.splitSetup.renderer,
      scrollBox: splitLayout.scrollBox,
      stickyPromptBar: splitLayout.stickyPromptBar,
      stickyPromptText: splitLayout.stickyPromptText,
      jumpToBottomBar: splitLayout.jumpToBottomBar,
      jumpToBottomText: splitLayout.jumpToBottomText,
      initialVerbose: false,
      initialShowThinking: true,
      isClosing: () => this.closing,
      getTheme: () => PSIONIC_DARK_THEME,
      getSession: () => undefined,
      getReducedMotion: () => true,
      getCollapsedReadGroups: () => true,
      getShowTokenSpeed: () => false,
      emitToScrollbackIfSplitFooter: () => {},
      buildWelcomeNode: () => new BoxRenderable(this.splitSetup.renderer, { width: "100%", height: 2 }),
      onWelcomeUnmounted: () => {},
      pushToast: () => "sf-toast",
      updateSpinnerVerb: () => {},
      onResetSubagentView: () => {},
      onChromeUpdated: () => {}
    })
    baseSplitTranscriptRef = baseSplitTranscript
    this.splitTranscript = this.splitFooter.bindTranscript(baseSplitTranscript)
    await this.splitSetup.renderOnce()
    this.splitSetup.externalOutput.clear()

    this.captureFrame("open")
  }

  private openRewindOverlay(): void {
    const store = this.session.getTurnSnapshots()
    if (store.listTurns().length === 0) return
    const { descriptor } = createRewindModalDescriptor({
      store,
      cwd: this.cwd,
      onResolve: (res: RewindModalResult) => {
        if (res.action !== "cancel" && res.action !== "summarize") {
          const rewound = this.session.rewind({ selector: res.selector, mode: res.action })
          if (rewound.rewoundTurns > 0 && res.action !== "code-only") {
            this.transcript.rebuildTranscriptFromSession()
          }
        }
      }
    })
    this.modalCoordinator.pushDescriptor(descriptor)
  }

  async close(): Promise<void> {
    this.closing = true
    await this.recorder.finish()
    this.approvalQueue?.denyAllPending("tear close")
    this.modalCoordinator?.clear()
    this.toastOverlay?.dispose()
    this.toastQueue?.dispose()
    this.transcript?.dispose()
    this.splitTranscript?.dispose()
    if (this.splitSetup?.renderer) {
      await shutdownSplitFooterRenderer(this.splitSetup.renderer)
      await this.splitSetup.dispose().catch(() => {})
    }
    this.composer?.dispose()
    this.mcpManager?.disconnectAll()
    this.session?.close()
    if (this.renderer && !this.renderer.isDestroyed) {
      this.renderer.destroy()
      await this.renderer.closed
    }
    if (this.tmpRoot && fs.existsSync(this.tmpRoot)) {
      fs.rmSync(this.tmpRoot, { recursive: true, force: true })
    }
  }

  observe(): TuiHostSnapshot {
    return {
      turnsCount: this.session.getTurnSnapshots().count(),
      verbose: this.transcript.isVerbose(),
      cols: this.renderer.width,
      rows: this.renderer.height,
      modalOpen: this.modalCoordinator.isOpen(),
      pendingApprovals: this.approvalQueue.size,
      activeMode: this.composer.keymapDispatcher.mode.current(),
      composerFocused: this.renderer.currentFocusedEditor === this.layout.input,
      splitTurnsCount: this.splitTurnSeq,
      splitLiveBoxVisible: this.splitLiveToolBox?.visible ?? false
    }
  }

  private verifyTreeHealth(issues: Array<TuiIssue>, contextLabel: string): void {
    const destroyed = walkLiveTreeForDestroyed(this.renderer.root)
    if (destroyed.length > 0) {
      issues.push({
        name: "zero-destroyed-renderables-in-tree",
        detail: `${contextLabel}: found destroyed renderables still mounted: ${destroyed.join(", ")}`
      })
    }
  }

  async act(action: TuiAction): Promise<TuiActionReply> {
    const issues: Array<TuiIssue> = []

    switch (action.op) {
      case "streamMultiRoundTurn": {
        const turnNo = ++this.turnSeq
        const prompt = `Explain module #${turnNo} (${action.label})`
        const think1 = `Inspecting src/index.ts for turn #${turnNo}.`
        const prose1 = `Reading workspace file for turn #${turnNo}.`
        const toolCallId = `call_read_${turnNo}`
        const toolArgs = JSON.stringify({ filePath: "src/index.ts" })
        const think2 = `Synthesizing answer for turn #${turnNo}.`
        const finalReply = `Completed analysis #${turnNo}: exported symbol \`v\` is healthy.`

        // Enqueue real 2-round SSE turn (`think -> prose -> read tool -> think -> prose`) on SimulatedPsionicSse
        this.sse.enqueue({
          kind: "sse",
          events: [
            { type: "reasoningDelta", text: think1 },
            { type: "textDelta", text: prose1 },
            { type: "toolCall", index: 0, id: toolCallId, name: "read", input: toolArgs },
            { type: "finish", reason: "tool-calls" }
          ]
        })
        this.sse.enqueue({
          kind: "sse",
          events: [
            { type: "reasoningDelta", text: think2 },
            { type: "textDelta", text: finalReply },
            { type: "finish", reason: "stop" }
          ]
        })

        await Effect.runPromise(
          Stream.runDrain(this.session.streamTurn(prompt, { fetchImpl: this.simNet.fetch }))
        )

        this.turnActive = true
        this.transcript.appendUserMessage(prompt)
        const live = this.transcript.beginLiveTurn(turnNo)
        const tb1 = live.ensureThinkingBlock()
        tb1.setContent(think1)
        live.ensureReplyBlock()
        live.setLiveState({
          accumulatedReasoning: think1,
          accumulated: prose1,
          reasoningDirty: true,
          replyDirty: true
        })
        live.flushStreamBuffers()
        tb1.finalize(120, think1)
        await this.setup.renderOnce()

        // Transition round 1 -> tool execution -> round 2 (`think -> prose -> tool -> prose`)
        live.resetRoundBlocksForNextStep()

        const renderHooks = {
          renderer: this.renderer,
          turnContent: live.turnContent,
          getContext: () => this.transcript.buildToolRenderContext(),
          onGroupChange: () => this.renderer.requestRender()
        }
        live.liveToolManager.startTool(
          { id: toolCallId, name: "read", summary: "src/index.ts", rawArgs: toolArgs },
          renderHooks
        )
        await this.setup.renderOnce()
        live.liveToolManager.finishTool(
          {
            id: toolCallId,
            name: "read",
            summary: "src/index.ts",
            preview: "1 line",
            ok: true,
            durationMs: 4,
            rawArgs: toolArgs
          },
          renderHooks
        )

        const tb2 = live.ensureThinkingBlock()
        tb2.setContent(think2)
        tb2.finalize(80, think2)
        live.ensureReplyBlock()
        live.setLiveState({
          accumulatedReasoning: think2,
          finalizedReasoningSnapshot: think2,
          finalizedReasoningElapsedMs: 80,
          accumulated: finalReply,
          turnFinalText: finalReply,
          reasoningDirty: true,
          replyDirty: true
        })
        live.flushStreamBuffers()

        const snapshot = {
          reasoning: think2,
          reasoningElapsedMs: 80,
          preToolSteps: [...live.preToolSteps],
          tools: live.liveToolManager.getCompletedInputs(),
          reply: finalReply
        }
        const segments = planStaticTurnSegments(snapshot, { showThinking: true })
        const kinds = segments.map((s) => s.kind)
        const expectedOrder = ["thinking", "prose", "tools", "thinking", "prose"]
        if (JSON.stringify(kinds) !== JSON.stringify(expectedOrder)) {
          issues.push({
            name: "chronological-turn-segments",
            detail: `expected ${expectedOrder.join(" -> ")}, got ${kinds.join(" -> ")}`
          })
        }

        live.finalizeTurnItem(snapshot)
        live.dispose()
        this.turnActive = false

        await this.setup.renderOnce()
        this.verifyTreeHealth(issues, "streamMultiRoundTurn")
        break
      }

      case "toggleCtrlO": {
        const verboseBefore = this.transcript.isVerbose()
        const scrollHeightBefore = this.layout.scrollBox.height
        this.mockInput.pressKey("o", { ctrl: true })
        await this.setup.renderOnce()
        const verboseAfter = this.transcript.isVerbose()
        if (verboseAfter === verboseBefore) {
          issues.push({
            name: "chronological-turn-segments",
            detail: `Ctrl+O failed to flip verbose transcript state (stayed ${verboseAfter})`
          })
        }
        if (this.layout.scrollBox.height !== scrollHeightBefore) {
          issues.push({
            name: "toast-zero-layout-reflow",
            detail: `Ctrl+O toast reflowed scrollBox height (${scrollHeightBefore} -> ${this.layout.scrollBox.height})`
          })
        }
        // Expire the Ctrl+O toast cleanly so subsequent steps start quiet
        this.clock.advance(10_000)
        await this.setup.renderOnce()
        this.verifyTreeHealth(issues, "toggleCtrlO")
        break
      }

      case "resizeAndScroll": {
        this.setup.resize(action.cols, action.rows)
        await this.setup.renderOnce()
        if (this.renderer.width !== action.cols || this.renderer.height !== action.rows) {
          issues.push({
            name: "viewport-dimensions-synced",
            detail: `expected ${action.cols}x${action.rows}, got ${this.renderer.width}x${this.renderer.height}`
          })
        }
        // Exercise both keyboard PageUp/PageDown and mouse wheel scroll inside viewport
        this.mockInput.pressKey("PAGEUP")
        await this.setup.renderOnce()
        await this.mockMouse.scroll(Math.floor(action.cols / 2), Math.floor(action.rows / 2), "down")
        this.mockInput.pressKey("PAGEDOWN")
        await this.setup.renderOnce()
        this.verifyTreeHealth(issues, `resizeAndScroll(${action.cols}x${action.rows})`)
        break
      }

      case "approvalMidSentenceAndTabResolve": {
        this.turnActive = true
        this.promptQueue.clear()
        this.composer.setComposerText("")
        this.layout.input.focus()
        await this.setup.renderOnce()

        // 1. User starts typing mid-sentence in the focused composer
        await this.mockInput.typeText("fix ")
        await this.setup.renderOnce()

        // 2. Concurrent tool approval arrives mid-turn
        let resolvedDecision: ToolApprovalDecision | undefined
        const approvalPromise = this.approvalQueue
          .enqueue({
            toolName: "bash",
            summary: "git status --short",
            rawArgs: JSON.stringify({ command: "git status --short" }),
            reason: "shell execution requires approval"
          })
          .then((d) => {
            resolvedDecision = d
            return d
          })
        await this.setup.renderOnce()

        // 3. Simulate a > 1,000ms pause mid-sentence (1,500ms)
        this.clock.advance(1_500)
        if (this.plantApprovalStealsDigitsBug) {
          // Planted harness-only regression: re-enables legacy >450ms wall-clock focus theft!
          this.layout.input.blur()
          this.approvalQueue.focusApprovalPanel()
        }

        // 4. User finishes typing `"bug 123"` + `Enter`
        await this.mockInput.typeText("bug 123")
        await this.setup.renderOnce()
        const draftBeforeSubmit = this.layout.input.plainText

        if (draftBeforeSubmit !== "fix bug 123" || resolvedDecision !== undefined || !this.approvalQueue.hasPending()) {
          issues.push({
            name: "composer-retains-focus-across-approval-pause",
            detail: `after 1500ms pause, expected draft 'fix bug 123' & pending approval, got draft='${draftBeforeSubmit}' resolved='${String(resolvedDecision)}'`
          })
          this.approvalQueue.denyAllPending("cleanup")
          this.composer.setComposerText("")
          this.layout.input.focus()
          this.turnActive = false
          await this.setup.renderOnce()
          break
        }

        this.mockInput.pressEnter()
        await this.setup.renderOnce()

        const queuedTop = this.promptQueue.peek()?.text
        if (queuedTop !== "fix bug 123" || !this.approvalQueue.hasPending() || resolvedDecision !== undefined) {
          issues.push({
            name: "composer-retains-focus-across-approval-pause",
            detail: `Enter should queue 'fix bug 123' without resolving approval (queued='${String(queuedTop)}', resolved='${String(resolvedDecision)}')`
          })
        }

        // 5. Explicit `Tab` focus switch to approval panel -> approve ("1") or deny ("4")
        this.mockInput.pressTab()
        await this.setup.renderOnce()
        if (this.composer.keymapDispatcher.mode.current() !== "approval") {
          issues.push({
            name: "approval-tab-handoff-and-focus-restore",
            detail: `expected mode 'approval' after Tab handoff, got '${this.composer.keymapDispatcher.mode.current()}'`
          })
        }

        await this.mockInput.typeText(action.decision === "allow" ? "1" : "4")
        await this.setup.renderOnce()
        const finalDecision = await approvalPromise

        if (finalDecision !== action.decision) {
          issues.push({
            name: "approval-tab-handoff-and-focus-restore",
            detail: `expected decision '${action.decision}', got '${finalDecision}'`
          })
        }
        if (
          this.renderer.currentFocusedEditor !== this.layout.input ||
          this.composer.keymapDispatcher.mode.current() !== "composer"
        ) {
          issues.push({
            name: "approval-tab-handoff-and-focus-restore",
            detail: `expected focus & mode to restore to composer after resolving approval (mode='${this.composer.keymapDispatcher.mode.current()}')`
          })
        }

        this.promptQueue.clear()
        renderPromptQueueBar(
          this.renderer,
          this.layout.queueBarBox,
          PSIONIC_DARK_THEME,
          this.promptQueue,
          { maxWidth: Math.max(20, this.renderer.width - 4) }
        )
        this.turnActive = false
        await this.setup.renderOnce()
        this.verifyTreeHealth(issues, "approvalMidSentenceAndTabResolve")
        break
      }

      case "toastOverlayCycle": {
        if (this.layout.scrollBox.scrollHeight > this.layout.scrollBox.height + 2) {
          this.layout.scrollBox.scrollTop = 2
          await this.setup.renderOnce()
        }
        const heightBefore = this.layout.scrollBox.height
        const scrollTopBefore = this.layout.scrollBox.scrollTop

        this.toastQueue.push({
          key: `tear-toast-${action.tier}`,
          tier: action.tier,
          message: `Overlay check (${action.tier})`,
          durationMs: 3_000
        })
        await this.setup.renderOnce()

        const c = this.toastOverlay.container
        if (c.zIndex !== TOAST_OVERLAY_Z_INDEX || !c.visible) {
          issues.push({
            name: "toast-overlay-absolute-zindex",
            detail: `expected visible toast overlay with zIndex=${TOAST_OVERLAY_Z_INDEX}, got zIndex=${c.zIndex} visible=${c.visible}`
          })
        }
        if (this.layout.scrollBox.height !== heightBefore || this.layout.scrollBox.scrollTop !== scrollTopBefore) {
          issues.push({
            name: "toast-zero-layout-reflow",
            detail: `toast push mutated scrollBox (${heightBefore}/${scrollTopBefore} -> ${this.layout.scrollBox.height}/${this.layout.scrollBox.scrollTop})`
          })
        }

        // Park hardware cursor underneath the toast box (with dock editor temporarily blurred so it
        // does not re-park the cursor to the bottom dock) and verify renderAfter suppresses cursor bleed
        if (c.width > 0 && c.height > 0) {
          this.layout.input.blur()
          this.renderer.setCursorPosition(c.x + 1, c.y + 1, true)
          c.requestRender()
          await this.setup.renderOnce()
          if (this.renderer.getCursorState().visible) {
            issues.push({
              name: "toast-suppresses-cursor-bleed",
              detail: `hardware cursor remained visible under toast overlay at (${c.x + 1}, ${c.y + 1})`
            })
          }
          this.layout.input.focus()
        }

        // Advance deterministic clock to expire toast
        this.clock.advance(3_500)
        await this.setup.renderOnce()
        if (c.visible || this.layout.scrollBox.height !== heightBefore || this.layout.scrollBox.scrollTop !== scrollTopBefore) {
          issues.push({
            name: "toast-zero-layout-reflow",
            detail: `toast expiry left visible=${c.visible} or mutated scrollBox (${this.layout.scrollBox.height}/${this.layout.scrollBox.scrollTop})`
          })
        }
        this.verifyTreeHealth(issues, "toastOverlayCycle")
        break
      }

      case "helpModalCycle": {
        this.layout.input.focus()
        if (this.layout.scrollBox.scrollHeight > this.layout.scrollBox.height + 2) {
          this.layout.scrollBox.scrollTop = 1
        }
        await this.setup.renderOnce()
        const heightBefore = this.layout.scrollBox.height
        const scrollTopBefore = this.layout.scrollBox.scrollTop

        const { descriptor } = createHelpModalDescriptor({
          dispatcher: this.composer.keymapDispatcher
        })
        this.modalCoordinator.pushDescriptor(descriptor)
        await this.setup.renderOnce()

        if (this.modalOverlayContainer.zIndex !== MODAL_OVERLAY_Z_INDEX || !this.modalOverlayContainer.visible) {
          issues.push({
            name: "modal-overlay-zindex-3000",
            detail: `expected modal overlay zIndex=${MODAL_OVERLAY_Z_INDEX}, got ${this.modalOverlayContainer.zIndex}`
          })
        }
        if (this.composer.keymapDispatcher.mode.current() !== "modal") {
          issues.push({
            name: "modal-overlay-zindex-3000",
            detail: `expected keymap mode 'modal' while HelpModal is open, got '${this.composer.keymapDispatcher.mode.current()}'`
          })
        }
        if (this.layout.scrollBox.height !== heightBefore || this.layout.scrollBox.scrollTop !== scrollTopBefore) {
          issues.push({
            name: "modal-zero-layout-reflow",
            detail: `opening HelpModal reflowed scrollBox (${heightBefore}/${scrollTopBefore} -> ${this.layout.scrollBox.height}/${this.layout.scrollBox.scrollTop})`
          })
        }

        // Verify renderAfter hides hardware cursor when positioned beneath the modal card
        if (this.modalOverlayContainer.width > 0 && this.modalOverlayContainer.height > 0) {
          this.renderer.setCursorPosition(
            this.modalOverlayContainer.x + 2,
            this.modalOverlayContainer.y + 2,
            true
          )
          this.modalOverlayContainer.requestRender()
          await this.setup.renderOnce()
          if (this.renderer.getCursorState().visible) {
            issues.push({
              name: "modal-suppresses-cursor-bleed",
              detail: "hardware cursor remained visible beneath active modal overlay"
            })
          }
        }

        // Navigate tabs + live search filter inside modal, then close via Esc twice
        this.mockInput.pressTab()
        await this.mockInput.typeText("rewind")
        await this.setup.renderOnce()
        const screen = readScreenText(this.renderer)
        if (!screen.includes("Help")) {
          issues.push({
            name: "modal-overlay-zindex-3000",
            detail: "HelpModal header not rendered in screen buffer"
          })
        }
        this.mockInput.pressEscape() // clears filter
        this.mockInput.pressEscape() // closes modal & restores focus
        await this.setup.renderOnce()

        if (
          this.modalCoordinator.isOpen() ||
          this.renderer.currentFocusedEditor !== this.layout.input ||
          this.layout.input.isDestroyed
        ) {
          issues.push({
            name: "modal-restores-live-focus",
            detail: `closing HelpModal did not restore focus to composer (open=${this.modalCoordinator.isOpen()})`
          })
        }
        if (this.layout.scrollBox.height !== heightBefore || this.layout.scrollBox.scrollTop !== scrollTopBefore) {
          issues.push({
            name: "modal-zero-layout-reflow",
            detail: `closing HelpModal mutated scrollBox (${heightBefore}/${scrollTopBefore} -> ${this.layout.scrollBox.height}/${this.layout.scrollBox.scrollTop})`
          })
        }
        this.verifyTreeHealth(issues, "helpModalCycle")
        break
      }

      case "rewindModalTruncate": {
        const beforeTurns = this.session.getTurnSnapshots().count()
        if (beforeTurns < 2) break
        this.layout.input.focus()
        await this.setup.renderOnce()

        // Open RewindModal (`Esc+Esc` or direct openRewindOverlay), select latest turn checkpoint -> action 2 (`conversation-only`)
        this.openRewindOverlay()
        await this.setup.renderOnce()
        this.mockInput.pressKey("UP") // step from "Current" onto last recorded turn checkpoint
        this.mockInput.pressEnter() // advance to Step 2 (`select-action`)
        await this.setup.renderOnce()
        await this.mockInput.typeText("2") // `conversation-only` rewind & remount!
        await this.setup.renderOnce()

        const afterTurns = this.session.getTurnSnapshots().count()
        if (afterTurns !== beforeTurns - 1) {
          issues.push({
            name: "chronological-turn-segments",
            detail: `RewindModal expected turns ${beforeTurns} -> ${beforeTurns - 1}, got ${afterTurns}`
          })
        }
        if (this.modalCoordinator.isOpen() || this.renderer.currentFocusedEditor !== this.layout.input) {
          issues.push({
            name: "modal-restores-live-focus",
            detail: "RewindModal close failed to restore focus to composer"
          })
        }
        this.verifyTreeHealth(issues, "rewindModalTruncate")
        break
      }

      case "composerReadlineCtrlP": {
        this.layout.input.focus()
        this.composer.setComposerText("first line\nsecond line")
        await this.setup.renderOnce()
        this.mockInput.pressKey("p", { ctrl: true })
        await this.setup.renderOnce()
        if (this.modalCoordinator.isOpen() || this.composer.keymapDispatcher.mode.current() !== "composer") {
          issues.push({
            name: "ctrl-p-never-hijacked-in-composer",
            detail: `Ctrl+P in composer opened a modal/palette (mode=${this.composer.keymapDispatcher.mode.current()}, modalOpen=${this.modalCoordinator.isOpen()})`
          })
        }
        if (this.layout.input.logicalCursor.row !== 0) {
          issues.push({
            name: "ctrl-p-never-hijacked-in-composer",
            detail: `expected Ctrl+P to move cursor from row 1 to row 0, got row=${this.layout.input.logicalCursor.row}`
          })
        }
        this.composer.setComposerText("")
        await this.setup.renderOnce()
        this.verifyTreeHealth(issues, "composerReadlineCtrlP")
        break
      }

      case "splitFooterLiveBurstAndSettle": {
        const turnNo = ++this.splitTurnSeq
        const marker = `SF_BURST_TURN_${turnNo}_DONE`
        const readId = `sf-t${turnNo}-r1`
        const grepId = `sf-t${turnNo}-g1`
        const webId = `sf-t${turnNo}-w1`
        const bashId = `sf-t${turnNo}-b1`
        const turnToolIds = action.burstSize === 3 ? [readId, grepId, webId, bashId] : [readId, grepId, bashId]

        this.splitSetup.externalOutput.clear()
        const live = this.splitTranscript.beginLiveTurn(turnNo)
        live.liveToolManager.startTool({
          id: readId,
          name: "read",
          summary: "src/index.ts",
          rawArgs: JSON.stringify({ filePath: "src/index.ts" })
        })
        live.liveToolManager.startTool({
          id: grepId,
          name: "grep",
          summary: "export",
          rawArgs: JSON.stringify({ pattern: "export" })
        })
        if (action.burstSize === 3) {
          live.liveToolManager.startTool({
            id: webId,
            name: "web_search",
            summary: `query-${turnNo}`,
            rawArgs: JSON.stringify({ query: `query-${turnNo}` })
          })
        }
        live.liveToolManager.startTool({
          id: bashId,
          name: "bash",
          summary: "echo ok",
          rawArgs: JSON.stringify({ command: "echo ok", description: `Run check ${turnNo}` })
        })
        live.liveToolManager.updateProgress({
          id: bashId,
          name: "bash",
          detail: "streaming...",
          stdout: "step 1\n",
          elapsedMs: 1100
        })
        await this.splitFooter.idle()
        await this.splitSetup.renderOnce()

        const whileRunning = this.splitSetup.externalOutput.takeText()
        const stream = this.splitFooter.getScrollbackStream()
        if (
          whileRunning.length > 0 ||
          turnToolIds.some((id) => stream.hasCommittedTool(id)) ||
          !this.splitLiveToolBox.visible
        ) {
          issues.push({
            name: "split-footer-live-until-settled",
            detail: `running tools leaked into scrollback or liveToolBox hidden (out=${JSON.stringify(whileRunning)}, liveVisible=${this.splitLiveToolBox.visible})`
          })
        }

        // Complete burst tools -> must remain buffered in pendingBurstTools while open!
        live.liveToolManager.finishTool({
          id: readId,
          name: "read",
          summary: "src/index.ts",
          preview: "1 line",
          ok: true,
          durationMs: 3,
          rawArgs: JSON.stringify({ filePath: "src/index.ts" })
        })
        live.liveToolManager.finishTool({
          id: grepId,
          name: "grep",
          summary: "export",
          preview: "1 match",
          ok: true,
          durationMs: 4,
          rawArgs: JSON.stringify({ pattern: "export" })
        })
        if (action.burstSize === 3) {
          live.liveToolManager.finishTool({
            id: webId,
            name: "web_search",
            summary: `query-${turnNo}`,
            preview: "2 results",
            ok: true,
            durationMs: 9,
            rawArgs: JSON.stringify({ query: `query-${turnNo}` })
          })
        }
        await this.splitFooter.idle()
        await this.splitSetup.renderOnce()

        const whileBurstOpen = this.splitSetup.externalOutput.takeText()
        if (whileBurstOpen.length > 0 || stream.hasCommittedTool(readId) || stream.hasCommittedTool(grepId)) {
          issues.push({
            name: "split-footer-live-until-settled",
            detail: `open burst committed prematurely before closing (out=${JSON.stringify(whileBurstOpen)})`
          })
        }

        // Finish bash -> closes burst + commits bash ONCE
        const completedBash = live.liveToolManager.finishTool({
          id: bashId,
          name: "bash",
          summary: "echo ok",
          preview: "ok",
          stdout: "ok\n",
          ok: true,
          durationMs: 12,
          rawArgs: JSON.stringify({ command: "echo ok", description: `Run check ${turnNo}` })
        })
        live.finalizeTurnItem({
          reasoning: "",
          tools: live.liveToolManager.getCompletedInputs(),
          reply: marker
        })
        live.dispose()
        await this.splitFooter.idle()
        await this.splitSetup.renderOnce()

        const settledOut = this.splitSetup.externalOutput.takeText()
        if (settledOut.includes("(ctrl+b to run in background)")) {
          issues.push({
            name: "split-footer-no-live-hints-in-scrollback",
            detail: `live background hint leaked into settled scrollback: ${settledOut}`
          })
        }
        for (const id of turnToolIds) {
          if (!stream.hasCommittedTool(id)) {
            issues.push({
              name: "split-footer-single-commit-no-duplicates",
              detail: `expected tool '${id}' in committedToolIds after settle`
            })
          }
          this.splitCommittedToolIds.add(id)
        }
        if (this.splitLiveToolBox.visible || this.splitLiveToolBox.getChildren().length !== 0) {
          issues.push({
            name: "split-footer-live-until-settled",
            detail: `liveToolBox not cleared after settle (visible=${this.splitLiveToolBox.visible}, children=${this.splitLiveToolBox.getChildren().length})`
          })
        }

        // Duplicate late commit must be rejected with ZERO scrollback output
        await stream.append({
          kind: "tool-result",
          tool: completedBash,
          partId: completedBash.id,
          turnId: turnNo
        })
        await this.splitSetup.renderOnce()
        const dupOut = this.splitSetup.externalOutput.takeText()
        if (dupOut.length > 0) {
          issues.push({
            name: "split-footer-single-commit-no-duplicates",
            detail: `duplicate commit emitted unexpected scrollback rows: ${JSON.stringify(dupOut)}`
          })
        }

        this.splitTurnMarkers.push(marker)
        break
      }

      case "splitFooterInterruptActiveTurn": {
        const turnNo = ++this.splitTurnSeq
        const bashId = `sf-int-${turnNo}-b1`
        const readId = `sf-int-${turnNo}-r1`
        const grepId = `sf-int-${turnNo}-g1`
        const intIds = [bashId, readId, grepId]

        this.splitSetup.externalOutput.clear()
        const live = this.splitTranscript.beginLiveTurn(turnNo)
        live.liveToolManager.startTool({
          id: bashId,
          name: "bash",
          summary: "sleep 30",
          rawArgs: JSON.stringify({ command: "sleep 30" })
        })
        live.liveToolManager.updateProgress({
          id: bashId,
          name: "bash",
          detail: "waiting...",
          stdout: "tick 1\n",
          elapsedMs: 800
        })
        live.liveToolManager.startTool({
          id: readId,
          name: "read",
          summary: "src/index.ts",
          rawArgs: JSON.stringify({ filePath: "src/index.ts" })
        })
        live.liveToolManager.startTool({
          id: grepId,
          name: "grep",
          summary: "needle",
          rawArgs: JSON.stringify({ pattern: "needle" })
        })
        live.liveToolManager.finishTool({
          id: readId,
          name: "read",
          summary: "src/index.ts",
          preview: "1 line",
          ok: true,
          durationMs: 2,
          rawArgs: JSON.stringify({ filePath: "src/index.ts" })
        })
        await this.splitFooter.idle()
        await this.splitSetup.renderOnce()

        const preInterruptOut = this.splitSetup.externalOutput.takeText()
        if (preInterruptOut.length > 0) {
          issues.push({
            name: "split-footer-live-until-settled",
            detail: `active tools committed before interrupt: ${JSON.stringify(preInterruptOut)}`
          })
        }

        live.interruptTurnItem("_[cancelled]_")
        live.dispose()
        await this.splitFooter.idle()
        await this.splitSetup.renderOnce()

        const flushOut = this.splitSetup.externalOutput.takeText()
        const stream = this.splitFooter.getScrollbackStream()
        if (!flushOut.includes("Interrupted") || flushOut.includes("(ctrl+b to run in background)")) {
          issues.push({
            name: "split-footer-interrupt-flush-and-clear",
            detail: `interrupt flush missing Interrupted or leaked live hint: ${JSON.stringify(flushOut)}`
          })
        }
        for (const id of intIds) {
          if (!stream.hasCommittedTool(id)) {
            issues.push({
              name: "split-footer-interrupt-flush-and-clear",
              detail: `interrupted turn tool '${id}' missing from committedToolIds`
            })
          }
          this.splitCommittedToolIds.add(id)
        }
        if (this.splitLiveToolBox.visible || this.splitLiveToolBox.getChildren().length !== 0) {
          issues.push({
            name: "split-footer-interrupt-flush-and-clear",
            detail: `liveToolBox remained mounted after interrupt`
          })
        }

        // Late duplicate after interrupt must emit ZERO output
        await stream.append({
          kind: "tool-result",
          tool: {
            id: bashId,
            name: "bash",
            summary: "sleep 30",
            state: "warning",
            outcome: "interrupted",
            preview: "Interrupted"
          }
        })
        await this.splitSetup.renderOnce()
        const lateDup = this.splitSetup.externalOutput.takeText()
        if (lateDup.length > 0) {
          issues.push({
            name: "split-footer-single-commit-no-duplicates",
            detail: `late duplicate after interrupt emitted rows: ${JSON.stringify(lateDup)}`
          })
        }
        break
      }

      case "splitFooterResizeReplay": {
        if (this.splitTurnSeq === 0) break
        this.splitSetup.externalOutput.clear()
        this.splitSetup.resize(action.cols, 28)
        await this.splitFooter.replayNow({ resetTerminal: true })
        await this.splitSetup.renderOnce()

        const replayed = this.splitSetup.externalOutput.takeText()
        const stream = this.splitFooter.getScrollbackStream()
        if (replayed.includes("(ctrl+b to run in background)")) {
          issues.push({
            name: "split-footer-no-live-hints-in-scrollback",
            detail: "live hint appeared during resize replay"
          })
        }
        for (const id of this.splitCommittedToolIds) {
          if (!stream.hasCommittedTool(id)) {
            issues.push({
              name: "split-footer-multi-turn-resize-replay",
              detail: `tool '${id}' dropped during multi-turn resize replay (${this.splitTurnSeq} turns)`
            })
          }
        }
        for (const marker of this.splitTurnMarkers) {
          const matches = replayed.split(marker).length - 1
          if (matches !== 1) {
            issues.push({
              name: "split-footer-multi-turn-resize-replay",
              detail: `expected marker '${marker}' once in resize replay, found ${matches}`
            })
          }
        }
        break
      }
    }

    this.captureFrame(action.op)
    return {
      issues,
      turnsCount: this.session.getTurnSnapshots().count(),
      verbose: this.transcript.isVerbose(),
      cols: this.renderer.width,
      rows: this.renderer.height
    }
  }
}

const tuiHost = host<TuiSplitAndRemountHarness, TuiAction, TuiActionReply, TuiHostSnapshot>({
  open: async (ctx) => {
    const app = new TuiSplitAndRemountHarness(
      ctx.bug === "approval-steals-composer-digits",
      ctx.recordDir
    )
    await app.open()
    return app
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close()
})

interface TuiModelState {
  stepSeq: number
}

export default test<TuiAction, TuiModelState, { tui: typeof tuiHost }>({
  id: "psionic-tui-split-and-remount",
  description:
    "Headless OpenTUI @opentui/keymap@0.9.18 focus-aware mode stack, multi-round turn streaming, Ctrl+O, resize, RewindModal truncation, zIndex overlays, and zero-timer composer vs approval arbitration",
  bug: "approval-steals-composer-digits",
  maxSteps: 16,
  hosts: { tui: tuiHost },

  state: () => ({ stepSeq: 0 }),

  choices(w): Choice<TuiAction>[] {
    const snap = w.snapshots.tui
    const nextSeq = w.state.stepSeq + 1
    const out: Array<Choice<TuiAction>> = [
      choice<TuiAction>({ op: "streamMultiRoundTurn", label: `s${nextSeq}` }, 5),
      choice<TuiAction>({ op: "approvalMidSentenceAndTabResolve", decision: "allow" }, 4),
      choice<TuiAction>({ op: "approvalMidSentenceAndTabResolve", decision: "deny" }, 3),
      choice<TuiAction>({ op: "toggleCtrlO" }, 3),
      choice<TuiAction>({ op: "toastOverlayCycle", tier: "info" }, 2),
      choice<TuiAction>({ op: "toastOverlayCycle", tier: "warning" }, 2),
      choice<TuiAction>({ op: "helpModalCycle" }, 3),
      choice<TuiAction>({ op: "composerReadlineCtrlP" }, 2),
      choice<TuiAction>({ op: "splitFooterLiveBurstAndSettle", burstSize: 2 }, 3),
      choice<TuiAction>({ op: "splitFooterLiveBurstAndSettle", burstSize: 3 }, 3),
      choice<TuiAction>({ op: "splitFooterInterruptActiveTurn" }, 3)
    ]

    if (snap.splitTurnsCount >= 1) {
      out.push(choice<TuiAction>({ op: "splitFooterResizeReplay", cols: 72 }, 2))
      out.push(choice<TuiAction>({ op: "splitFooterResizeReplay", cols: 120 }, 2))
    }

    if (snap.cols !== 60) {
      out.push(choice<TuiAction>({ op: "resizeAndScroll", cols: 60, rows: 20 }, 3))
    }
    if (snap.cols !== 140) {
      out.push(choice<TuiAction>({ op: "resizeAndScroll", cols: 140, rows: 45 }, 3))
    }
    if (snap.cols !== 100) {
      out.push(choice<TuiAction>({ op: "resizeAndScroll", cols: 100, rows: 30 }, 2))
    }
    if (snap.turnsCount >= 2) {
      out.push(choice<TuiAction>({ op: "rewindModalTruncate" }, 3))
    }

    return out
  },

  act(w, action) {
    w.state.stepSeq += 1
    w.hosts.tui.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as TuiActionReply
    for (const issue of reply.issues) {
      assert(false, issue.name, `${JSON.stringify(sent.action)}: ${issue.detail}`)
    }
  },

  check(w) {
    const snap = w.snapshots.tui
    expect(snap.modalOpen, "quiet-no-leaked-modal").toEqual(false)
    expect(snap.pendingApprovals, "quiet-no-leaked-approval").toEqual(0)
    expect(snap.activeMode, "quiet-mode-restored-to-composer").toEqual("composer")
    expect(snap.composerFocused, "quiet-composer-focused").toEqual(true)
    expect(snap.splitLiveBoxVisible, "quiet-split-footer-live-box-cleared").toEqual(false)
  }
})
