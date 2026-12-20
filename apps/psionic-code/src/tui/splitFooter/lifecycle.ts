/**
 * Layer 7 — OpenTUI `split-footer` (`classic`) lifecycle, screen-mode transition ordering,
 * canonical replay ledger, and debounced resize / `/clear` scrollback replay.
 *
 * Adapted from `anomalyco/opencode` (`packages/tui/src/mini/runtime.lifecycle.ts` &
 * `packages/tui/src/mini/runtime.ts` @ `611984b651`, MIT) onto pure imperative `@opentui/core@0.9.18`.
 *
 * Critical `@opentui/core@0.9.18` transition ordering:
 * - Leaving `split-footer` (shutdown or `/tui fullscreen`):
 *   MUST set `renderer.externalOutputMode = "passthrough"` BEFORE `renderer.screenMode = "main-screen"` / `"alternate-screen"`.
 * - Entering `split-footer` (`/tui classic`):
 *   MUST set `renderer.screenMode = "split-footer"` BEFORE `renderer.externalOutputMode = "capture-stdout"`.
 */
import * as fs from "node:fs"
import {
  BoxRenderable,
  CliRenderEvents,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer,
  type RenderContext,
  type ScreenMode,
  type TreeSitterClient
} from "@opentui/core"
import {
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { ChatEndpoint } from "../../chat/provider.ts"
import type { TuiSessionController } from "../../contracts/sessionView.ts"
import {
  parseSessionFile,
  type LoadedSession,
  type RestoredSessionTurn
} from "../../chat/transcript.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../../version.ts"
import { buildInlineDiffFromPersistedDiff, type ClassifiedDiffLine } from "../diff.ts"
import {
  PSIONIC_EMBLEM_LINES,
  SPLIT_FOOTER_INITIAL_HEIGHT,
  SPLIT_FOOTER_RESIZE_DEBOUNCE_MS,
  formatDisplayPath,
  formatEndpointBackend,
  formatModelDisplayName
} from "../layout.ts"
import {
  shouldEnableMouseCapture,
  type OpenTuiScreenMode
} from "../terminalProtocol.ts"
import type { PsionicThemeTokens } from "../theme.ts"
import {
  CollapsedReadSearchGroup,
  createCollapsedReadSearchGroupRenderable,
  createToolCallRenderable,
  isReadSearchBurstTool,
  renderToolCall,
  type ToolRenderContext,
  type ToolRenderInput
} from "../toolRenderers.ts"
import {
  planStaticTurnSegments,
  reconstructTurnsFromChatHistory,
  restoredToolCallToRenderInput,
  type LiveTurnBlockHandle,
  type StaticTurnPreToolStep,
  type StaticTurnSnapshot,
  type TranscriptController
} from "../transcriptController.ts"
import {
  SplitFooterScrollbackStream,
  type SplitFooterCommit
} from "./scrollbackStream.ts"
import {
  StickyFooterController,
  type StickyFooterRefs,
  type StickyFooterStateProbes
} from "./stickyFooter.ts"

export interface SplitFooterRendererInit {
  readonly screenMode: OpenTuiScreenMode
  readonly footerHeight?: number
  readonly externalOutputMode?: "capture-stdout" | "passthrough"
  readonly useMouse: boolean
  readonly clearOnShutdown?: boolean
}

export function buildSplitFooterRendererInit(
  screenMode: OpenTuiScreenMode,
  env: Readonly<Record<string, string | undefined>> = process.env
): SplitFooterRendererInit {
  if (screenMode === "split-footer") {
    return {
      screenMode: "split-footer",
      footerHeight: SPLIT_FOOTER_INITIAL_HEIGHT,
      externalOutputMode: "capture-stdout",
      useMouse: false,
      clearOnShutdown: false
    }
  }
  return {
    screenMode: "alternate-screen",
    useMouse: shouldEnableMouseCapture(env)
  }
}

export interface ScreenModeControllableRenderer {
  screenMode: ScreenMode
  footerHeight: number
  externalOutputMode: "capture-stdout" | "passthrough"
  useMouse?: boolean
  readonly isDestroyed?: boolean
}

/**
 * Transitions a live `@opentui/core@0.9.18` `CliRenderer` between `split-footer`
 * and `alternate-screen` / `main-screen` in strict protocol order so OpenTUI never throws
 * `externalOutputMode "capture-stdout" requires screenMode "split-footer"`.
 */
export function transitionRendererScreenMode(
  renderer: ScreenModeControllableRenderer,
  nextScreenMode: ScreenMode,
  options: {
    readonly footerHeight?: number | undefined
    readonly enableMouseOnAlternate?: boolean | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
  } = {}
): boolean {
  if (renderer.isDestroyed) return false
  try {
    if (nextScreenMode === "split-footer") {
      if ("useMouse" in renderer) {
        renderer.useMouse = false
      }
      renderer.screenMode = "split-footer"
      renderer.footerHeight = Math.max(
        1,
        Math.floor(options.footerHeight ?? SPLIT_FOOTER_INITIAL_HEIGHT)
      )
      renderer.externalOutputMode = "capture-stdout"
      return true
    }

    if (renderer.externalOutputMode === "capture-stdout") {
      renderer.externalOutputMode = "passthrough"
    }
    renderer.screenMode = nextScreenMode
    if (nextScreenMode === "alternate-screen" && "useMouse" in renderer) {
      renderer.useMouse =
        options.enableMouseOnAlternate ?? shouldEnableMouseCapture(options.env)
    }
    return true
  } catch {
    return false
  }
}

/**
 * Gracefully shuts down a `CliRenderer`, ensuring `externalOutputMode = "passthrough"`
 * is applied strictly BEFORE `screenMode = "main-screen"` and `renderer.destroy()`.
 */
export async function shutdownSplitFooterRenderer(renderer: CliRenderer): Promise<void> {
  if (renderer.isDestroyed) {
    await renderer.closed.catch(() => {})
    return
  }
  if (renderer.externalOutputMode === "capture-stdout") {
    renderer.externalOutputMode = "passthrough"
  }
  if (renderer.screenMode === "split-footer") {
    renderer.screenMode = "main-screen"
  }
  if (!renderer.isDestroyed) {
    renderer.destroy()
  }
  await renderer.closed.catch(() => {})
}

export function buildSplitFooterWelcomeSplash(options: {
  readonly ctx: RenderContext
  readonly theme: PsionicThemeTokens
  readonly displayCwd: string
  readonly endpoint?: ChatEndpoint | undefined
  readonly gitBranch?: string | undefined
}): BoxRenderable {
  const { ctx, theme } = options
  const welcomeRow = new BoxRenderable(ctx, {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingLeft: 1,
    paddingRight: 1
  })
  const emblemBox = new BoxRenderable(ctx, {
    width: 7,
    flexShrink: 0,
    flexDirection: "column"
  })
  for (const line of PSIONIC_EMBLEM_LINES) {
    emblemBox.add(
      new TextRenderable(ctx, {
        content: line,
        fg: theme.text.accent,
        width: 7,
        height: 1
      })
    )
  }
  const metaBox = new BoxRenderable(ctx, {
    flexGrow: 1,
    flexDirection: "column"
  })
  metaBox.add(
    new TextRenderable(ctx, {
      content: t`${bold(fg(theme.text.primary)(PSIONIC_CODE_NAME))} ${fg(theme.text.muted)(`v${PSIONIC_CODE_VERSION}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  const subtitleContent = options.endpoint
    ? t`${bold(fg(theme.text.secondary)(formatModelDisplayName(options.endpoint)))} ${fg(theme.text.muted)(`· ${formatEndpointBackend(options.endpoint)}`)}`
    : t`${fg(theme.text.muted)("classic scrollback · /help for commands")}`
  metaBox.add(
    new TextRenderable(ctx, {
      content: subtitleContent,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  const cwdLabel =
    options.gitBranch && options.gitBranch.trim().length > 0
      ? `${options.displayCwd} · ${options.gitBranch.trim()}`
      : options.displayCwd
  metaBox.add(
    new TextRenderable(ctx, {
      content: cwdLabel,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  welcomeRow.add(emblemBox)
  welcomeRow.add(metaBox)
  return welcomeRow
}

export type SplitFooterHistoryItem =
  | { readonly kind: "welcome" }
  | { readonly kind: "user"; readonly text: string }
  | {
      readonly kind: "turn"
      readonly snapshot: StaticTurnSnapshot
      readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
    }
  | { readonly kind: "provenance"; readonly items: ReadonlyArray<CapabilityProvenanceItem> }
  | { readonly kind: "notice"; readonly text: string; readonly color?: string | undefined }
  | { readonly kind: "markdown-block"; readonly markdown: string }
  | { readonly kind: "diff-block"; readonly lines: ReadonlyArray<ClassifiedDiffLine> }
  | { readonly kind: "tool-result"; readonly tool: ToolRenderInput }

export function formatSplitFooterProvenanceLine(
  items: ReadonlyArray<CapabilityProvenanceItem>
): string {
  if (items.length === 0) return ""
  return `provenance · ${items.map((item) => formatCapabilityProvenancePill(item)).join(" · ")}`
}

type ActiveTurnCompletedSegment =
  | { readonly kind: "thinking"; readonly content: string; readonly stepIndex: number }
  | { readonly kind: "prose"; readonly content: string; readonly stepIndex: number }
  | { readonly kind: "tool-result"; readonly tool: ToolRenderInput }
  | { readonly kind: "tool-group"; readonly tools: ReadonlyArray<ToolRenderInput>; readonly partId: string }
  | { readonly kind: "notice"; readonly text: string; readonly color?: string | undefined }

interface ActiveTurnReplayState {
  readonly turnId: number
  stepIndex: number
  burstGroupSeq: number
  readonly completedSegments: Array<ActiveTurnCompletedSegment>
  readonly activeLiveTools: Map<string, ToolRenderInput>
  readonly pendingBurstTools: Array<ToolRenderInput>
  readonly finishedToolIds: Set<string>
  activeReasoning: string
  activeReasoningFinalized: boolean
  activeProse: string
  activeProseFinalized: boolean
  finalized: boolean
}

function buildInterruptedTurnSnapshot(state: ActiveTurnReplayState): StaticTurnSnapshot {
  const preToolSteps: Array<StaticTurnPreToolStep> = []
  const tools: Array<ToolRenderInput> = []
  let pendingReasoning: string | undefined
  let pendingProse: string | undefined

  const flushPendingPreStep = (): void => {
    if (pendingReasoning || pendingProse) {
      preToolSteps.push({
        ...(pendingReasoning ? { reasoning: pendingReasoning } : {}),
        ...(pendingProse ? { prose: pendingProse } : {}),
        toolCountBeforeNext: tools.length
      })
      pendingReasoning = undefined
      pendingProse = undefined
    }
  }

  for (const seg of state.completedSegments) {
    if (seg.kind === "thinking") {
      pendingReasoning = pendingReasoning ? `${pendingReasoning}\n\n${seg.content}` : seg.content
    } else if (seg.kind === "prose") {
      pendingProse = pendingProse ? `${pendingProse}\n\n${seg.content}` : seg.content
    } else if (seg.kind === "tool-result") {
      flushPendingPreStep()
      tools.push(seg.tool)
    } else if (seg.kind === "tool-group") {
      flushPendingPreStep()
      tools.push(...seg.tools)
    }
  }
  flushPendingPreStep()

  return {
    reasoning: state.activeReasoning.trim(),
    ...(preToolSteps.length > 0 ? { preToolSteps } : {}),
    tools,
    reply: state.activeProse
  }
}

export interface SplitFooterControllerOptions {
  readonly renderer: CliRenderer
  readonly initialMode: OpenTuiScreenMode
  readonly refs: StickyFooterRefs
  readonly probes: StickyFooterStateProbes
  readonly getTheme: () => PsionicThemeTokens
  readonly getSession: () => TuiSessionController | undefined
  readonly getCwd: () => string
  readonly getHomeDir?: (() => string) | undefined
  readonly getGitBranch?: (() => string | undefined) | undefined
  readonly getShowThinking: () => boolean
  readonly getShowTokenSpeed: () => boolean
  readonly getCollapsedReadGroups: () => boolean
  readonly getToolRenderContext?: (() => ToolRenderContext) | undefined
  readonly bare?: boolean | undefined
  readonly wrotePriorOutput?: boolean | undefined
  readonly resizeDebounceMs?: number | undefined
  readonly treeSitterClient?: TreeSitterClient | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export class SplitFooterController {
  private readonly renderer: CliRenderer
  private readonly opts: SplitFooterControllerOptions
  public readonly stickyFooter: StickyFooterController
  private scrollback: SplitFooterScrollbackStream
  private mode: OpenTuiScreenMode
  private readonly history: Array<SplitFooterHistoryItem> = []
  private activeTurn: ActiveTurnReplayState | undefined
  private suppressTranscriptIntercept = false
  private replaying = false
  private replayQueued = false
  private replayPromise: Promise<void> | undefined
  private resizeTimer: ReturnType<typeof setTimeout> | undefined
  private lastTerminalWidth: number
  private lastTerminalHeight: number
  private disposed = false
  private readonly onRendererResize: () => void

  constructor(options: SplitFooterControllerOptions) {
    this.renderer = options.renderer
    this.opts = options
    this.mode = options.initialMode
    this.stickyFooter = new StickyFooterController({
      renderer: options.renderer,
      refs: options.refs,
      probes: options.probes,
      initialMode: options.initialMode
    })
    this.scrollback = this.createScrollbackStream(options.wrotePriorOutput ?? true)
    this.lastTerminalWidth = this.readTerminalWidth()
    this.lastTerminalHeight = this.readTerminalHeight()

    this.onRendererResize = () => {
      if (this.disposed || this.opts.probes.isClosing()) return
      const nextW = this.readTerminalWidth()
      const nextH = this.readTerminalHeight()
      if (nextW === this.lastTerminalWidth && nextH === this.lastTerminalHeight) {
        return
      }
      this.lastTerminalWidth = nextW
      this.lastTerminalHeight = nextH
      if (this.mode !== "split-footer") return
      this.scheduleResizeReplay()
    }
    this.renderer.on(CliRenderEvents.RESIZE, this.onRendererResize)
  }

  private readTerminalWidth(): number {
    return typeof this.renderer.terminalWidth === "number" && this.renderer.terminalWidth > 0
      ? this.renderer.terminalWidth
      : this.renderer.width
  }

  private readTerminalHeight(): number {
    return typeof this.renderer.terminalHeight === "number" && this.renderer.terminalHeight > 0
      ? this.renderer.terminalHeight
      : this.renderer.height
  }

  private createScrollbackStream(wrotePriorOutput: boolean): SplitFooterScrollbackStream {
    return new SplitFooterScrollbackStream(this.renderer, this.opts.getTheme(), {
      cwd: this.opts.getCwd,
      wrotePriorOutput,
      showThinking: this.opts.getShowThinking,
      showTokenSpeed: this.opts.getShowTokenSpeed,
      getToolRenderContext: this.opts.getToolRenderContext,
      treeSitterClient: this.opts.treeSitterClient
    })
  }

  public getMode(): OpenTuiScreenMode {
    return this.mode
  }

  public isSplitFooter(): boolean {
    return this.mode === "split-footer"
  }

  public getScrollbackStream(): SplitFooterScrollbackStream {
    return this.scrollback
  }

  public getReplayHistory(): ReadonlyArray<SplitFooterHistoryItem> {
    return this.history
  }

  public syncStickyFooter(): void {
    if (this.disposed) return
    this.stickyFooter.sync()
  }

  public async idle(): Promise<void> {
    if (this.replayPromise) {
      await this.replayPromise.catch(() => {})
    }
    await this.scrollback.idle().catch(() => {})
  }

  public onThemeChanged(): void {
    if (this.disposed) return
    this.scrollback.setTheme(this.opts.getTheme())
  }

  /**
   * Switches live between `split-footer` (`classic`) and `alternate-screen` (`fullscreen`)
   * with strict `externalOutputMode` ordering, sticky-footer layout synchronization, and
   * full scrollback replay when entering `split-footer`.
   */
  public switchScreenModeLive(nextMode: OpenTuiScreenMode): boolean {
    if (this.disposed || this.renderer.isDestroyed) return false
    if (this.resizeTimer !== undefined) {
      clearTimeout(this.resizeTimer)
      this.resizeTimer = undefined
    }

    if (nextMode === "alternate-screen") {
      this.syncLiveToolBox(undefined)
      this.scrollback.destroy()
      const switched = transitionRendererScreenMode(this.renderer, "alternate-screen", {
        env: this.opts.env
      })
      if (!switched) return false
      this.mode = "alternate-screen"
      this.stickyFooter.setMode("alternate-screen")
      this.scrollback = this.createScrollbackStream(false)
      return true
    }

    // Entering `split-footer`: detach `scrollBox` from `shell` FIRST so it never flashes inside the footer!
    this.mode = "split-footer"
    const geom = this.stickyFooter.setMode("split-footer")
    const switched = transitionRendererScreenMode(this.renderer, "split-footer", {
      footerHeight: geom.footerHeight,
      env: this.opts.env
    })
    if (!switched) {
      this.mode = "alternate-screen"
      this.stickyFooter.setMode("alternate-screen")
      return false
    }
    this.stickyFooter.sync()
    this.lastTerminalWidth = this.readTerminalWidth()
    this.lastTerminalHeight = this.readTerminalHeight()
    void this.replayNow({ resetTerminal: false })
    return true
  }

  private scheduleResizeReplay(): void {
    if (this.resizeTimer !== undefined) {
      clearTimeout(this.resizeTimer)
    }
    const delayMs = Math.max(0, Math.floor(this.opts.resizeDebounceMs ?? SPLIT_FOOTER_RESIZE_DEBOUNCE_MS))
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined
      if (this.disposed || this.opts.probes.isClosing() || this.mode !== "split-footer") return
      void this.replayNow({ resetTerminal: true })
    }, delayMs)
    this.resizeTimer.unref?.()
  }

  /**
   * Executes a single-flight scrollback reset + chronological replay of all committed
   * session turns plus any uncommitted in-flight turn segments/deltas.
   */
  public replayNow(options: { readonly resetTerminal?: boolean | undefined } = {}): Promise<void> {
    if (this.disposed || this.renderer.isDestroyed || this.mode !== "split-footer") {
      return Promise.resolve()
    }
    if (this.resizeTimer !== undefined) {
      clearTimeout(this.resizeTimer)
      this.resizeTimer = undefined
    }
    this.replayQueued = true
    if (this.replayPromise) return this.replayPromise

    const run = (async () => {
      while (this.replayQueued && !this.disposed && !this.renderer.isDestroyed && this.mode === "split-footer") {
        this.replayQueued = false
        await this.performReplayPass(options.resetTerminal !== false)
      }
    })().finally(() => {
      if (this.replayPromise === run) {
        this.replayPromise = undefined
      }
    })
    this.replayPromise = run
    return run
  }

  private async performReplayPass(resetTerminal: boolean): Promise<void> {
    this.replaying = true
    try {
      await this.scrollback.idle().catch(() => {})
      if (this.disposed || this.renderer.isDestroyed || this.mode !== "split-footer") return

      this.scrollback.destroy()
      if (resetTerminal) {
        try {
          this.renderer.resetSplitFooterForReplay({ clearSavedLines: true })
        } catch {
          /* In unit tests where native terminal setup was not invoked, continue replay into externalOutput */
        }
      }

      const nextStream = this.createScrollbackStream(!resetTerminal)
      this.scrollback = nextStream

      let replayedHistoryCount = 0
      let replayedTurnRef: ActiveTurnReplayState | undefined
      let replayedSegCount = 0
      let replayedReasoningLen = 0
      let replayedReasoningDone = false
      let replayedProseLen = 0
      let replayedProseDone = false

      // Catch up in a bounded loop if new deltas arrived while awaiting async Tree-sitter settle!
      for (let pass = 0; pass < 4; pass += 1) {
        if (this.disposed || this.renderer.isDestroyed || this.mode !== "split-footer") return

        while (replayedHistoryCount < this.history.length) {
          const historyIdx = replayedHistoryCount
          const item = this.history[historyIdx]!
          replayedHistoryCount += 1
          for (const commit of this.expandHistoryItemToCommits(item, historyIdx + 1)) {
            nextStream.enqueue(commit)
          }
        }

        const live = this.activeTurn
        if (live && !live.finalized) {
          if (replayedTurnRef !== live) {
            replayedTurnRef = live
            replayedSegCount = 0
            replayedReasoningLen = 0
            replayedReasoningDone = false
            replayedProseLen = 0
            replayedProseDone = false
          }

          while (replayedSegCount < live.completedSegments.length) {
            const seg = live.completedSegments[replayedSegCount]!
            replayedSegCount += 1
            if (seg.kind === "thinking") {
              nextStream.enqueue({
                kind: "reasoning",
                phase: "final",
                text: seg.content,
                partId: `step-${seg.stepIndex}:reasoning`,
                turnId: live.turnId
              })
            } else if (seg.kind === "prose") {
              nextStream.enqueue({
                kind: "assistant",
                phase: "final",
                text: seg.content,
                partId: `step-${seg.stepIndex}:prose`,
                turnId: live.turnId
              })
            } else if (seg.kind === "tool-result") {
              nextStream.enqueue({
                kind: "tool-result",
                tool: seg.tool,
                partId: seg.tool.id,
                turnId: live.turnId
              })
            } else if (seg.kind === "tool-group") {
              nextStream.enqueue({
                kind: "tool-group",
                tools: seg.tools,
                collapseReadBursts: this.opts.getCollapsedReadGroups(),
                partId: seg.partId,
                turnId: live.turnId
              })
            } else if (seg.kind === "notice") {
              nextStream.enqueue({
                kind: "notice",
                text: seg.text,
                color: seg.color
              })
            }
            // A completed segment advances past any earlier partial reasoning/prose from prior steps.
            replayedReasoningLen = 0
            replayedReasoningDone = false
            replayedProseLen = 0
            replayedProseDone = false
          }

          if (live.activeReasoning.length > replayedReasoningLen) {
            const delta = live.activeReasoning.slice(replayedReasoningLen)
            replayedReasoningLen = live.activeReasoning.length
            nextStream.enqueue({
              kind: "reasoning",
              phase: "progress",
              text: delta,
              partId: `step-${live.stepIndex}:reasoning`,
              turnId: live.turnId
            })
          }
          if (live.activeReasoningFinalized && !replayedReasoningDone && replayedReasoningLen > 0) {
            replayedReasoningDone = true
            nextStream.enqueue({
              kind: "reasoning",
              phase: "final",
              text: "",
              partId: `step-${live.stepIndex}:reasoning`,
              turnId: live.turnId
            })
          }

          if (live.activeProse.length > replayedProseLen) {
            const delta = live.activeProse.slice(replayedProseLen)
            replayedProseLen = live.activeProse.length
            nextStream.enqueue({
              kind: "assistant",
              phase: "progress",
              text: delta,
              partId: `step-${live.stepIndex}:prose`,
              turnId: live.turnId
            })
          }
          if (live.activeProseFinalized && !replayedProseDone && replayedProseLen > 0) {
            replayedProseDone = true
            nextStream.enqueue({
              kind: "assistant",
              phase: "final",
              text: "",
              partId: `step-${live.stepIndex}:prose`,
              turnId: live.turnId
            })
          }
        }

        await nextStream.idle()

        const historyCaughtUp = replayedHistoryCount >= this.history.length
        const liveNow = this.activeTurn
        const liveCaughtUp =
          !liveNow ||
          liveNow.finalized ||
          (liveNow === replayedTurnRef &&
            replayedSegCount >= liveNow.completedSegments.length &&
            replayedReasoningLen >= liveNow.activeReasoning.length &&
            replayedProseLen >= liveNow.activeProse.length)
        if (historyCaughtUp && liveCaughtUp) {
          break
        }
      }
    } finally {
      this.replaying = false
    }
  }

  private buildWelcomeCommit(): SplitFooterCommit {
    return {
      kind: "welcome",
      buildNode: (ctx) =>
        buildSplitFooterWelcomeSplash({
          ctx,
          theme: this.opts.getTheme(),
          displayCwd: formatDisplayPath(this.opts.getCwd(), this.opts.getHomeDir?.()),
          endpoint: this.opts.getSession()?.getEndpoint(),
          gitBranch: this.opts.getGitBranch?.()
        })
    }
  }

  private expandTurnSnapshotToCommits(
    snapshot: StaticTurnSnapshot,
    turnSeq: number
  ): ReadonlyArray<SplitFooterCommit> {
    const out: Array<SplitFooterCommit> = []
    const segments = planStaticTurnSegments(snapshot, {
      showThinking: this.opts.getShowThinking()
    })
    let segIdx = 0
    for (const seg of segments) {
      segIdx += 1
      if (seg.kind === "compaction-before" || seg.kind === "compaction-after") {
        out.push({ kind: "compaction", marker: seg.marker })
      } else if (seg.kind === "thinking") {
        out.push({
          kind: "reasoning",
          phase: "final",
          text: seg.content,
          partId: `replay-turn-${turnSeq}-thinking-${segIdx}`,
          turnId: turnSeq
        })
      } else if (seg.kind === "prose") {
        out.push({
          kind: "assistant",
          phase: "final",
          text: seg.content,
          partId: `replay-turn-${turnSeq}-prose-${segIdx}`,
          turnId: turnSeq
        })
      } else if (seg.kind === "tools") {
        out.push({
          kind: "tool-group",
          tools: seg.calls,
          collapseReadBursts: this.opts.getCollapsedReadGroups(),
          partId: `replay-turn-${turnSeq}-tools-${segIdx}`,
          turnId: turnSeq
        })
      } else if (seg.kind === "metrics") {
        out.push({ kind: "metrics", metrics: seg.metrics })
      }
    }
    return out
  }

  private expandHistoryItemToCommits(
    item: SplitFooterHistoryItem,
    historySeq: number
  ): ReadonlyArray<SplitFooterCommit> {
    switch (item.kind) {
      case "welcome":
        return this.opts.bare ? [] : [this.buildWelcomeCommit()]
      case "user":
        return [{ kind: "user", text: item.text }]
      case "notice":
        return [{ kind: "notice", text: item.text, color: item.color }]
      case "markdown-block":
        return [{ kind: "markdown-block", markdown: item.markdown }]
      case "diff-block":
        return [{ kind: "diff-block", lines: item.lines }]
      case "tool-result":
        return [{ kind: "tool-result", tool: item.tool, partId: item.tool.id, turnId: historySeq }]
      case "provenance": {
        const line = formatSplitFooterProvenanceLine(item.items)
        return line.length > 0
          ? [{ kind: "notice", text: line, color: this.opts.getTheme().text.muted }]
          : []
      }
      case "turn": {
        const commits = [...this.expandTurnSnapshotToCommits(item.snapshot, historySeq)]
        if (item.capabilityProvenance && item.capabilityProvenance.length > 0) {
          const line = formatSplitFooterProvenanceLine(item.capabilityProvenance)
          if (line.length > 0) {
            commits.push({ kind: "notice", text: line, color: this.opts.getTheme().text.muted })
          }
        }
        return commits
      }
    }
  }

  private syncLiveToolBox(state: ActiveTurnReplayState | undefined): void {
    const box = this.opts.refs.liveToolBox
    if (!box || box.isDestroyed || this.disposed || this.renderer.isDestroyed) return

    for (const child of [...box.getChildren()]) {
      box.remove(child)
      child.destroyRecursively()
    }

    if (
      this.mode !== "split-footer" ||
      !state ||
      state.finalized ||
      (state.activeLiveTools.size === 0 && state.pendingBurstTools.length === 0)
    ) {
      box.visible = false
      this.stickyFooter.sync()
      return
    }

    const theme = this.opts.getTheme()
    const baseCtx: ToolRenderContext = this.opts.getToolRenderContext
      ? this.opts.getToolRenderContext()
      : {
          theme,
          verbose: false,
          blinkOn: true,
          prefersReducedMotion: true,
          maxWidth: Math.max(40, this.readTerminalWidth() - 4),
          cwd: this.opts.getCwd(),
          enableLinks: true,
          suppressDecorativeBg: true
        }
    const toolCtx: ToolRenderContext = {
      ...baseCtx,
      suppressDecorativeBg: true
    }

    const liveTools = Array.from(state.activeLiveTools.values())
    const activeBurstTools = this.opts.getCollapsedReadGroups()
      ? liveTools.filter((tool) => isReadSearchBurstTool(tool.name))
      : []
    const nonBurstLiveTools = this.opts.getCollapsedReadGroups()
      ? liveTools.filter((tool) => !isReadSearchBurstTool(tool.name))
      : liveTools

    const burstMembers = [...state.pendingBurstTools, ...activeBurstTools]
    if (burstMembers.length > 0) {
      if (burstMembers.length === 1) {
        const node = createToolCallRenderable(
          this.renderer,
          renderToolCall(burstMembers[0]!, toolCtx),
          theme,
          { suppressDecorativeBg: true }
        )
        if (node) box.add(node)
      } else {
        const group = new CollapsedReadSearchGroup({
          id: `sf-live-burst-${state.turnId}-${burstMembers[0]!.id}`
        })
        for (const member of burstMembers) group.addCall(member)
        box.add(
          createCollapsedReadSearchGroupRenderable(this.renderer, group, toolCtx, {
            suppressDecorativeBg: true
          })
        )
        group.dispose()
      }
    }

    for (const tool of nonBurstLiveTools) {
      const node = createToolCallRenderable(
        this.renderer,
        renderToolCall(tool, toolCtx),
        theme,
        { suppressDecorativeBg: true }
      )
      if (node) box.add(node)
    }

    box.visible = box.getChildren().length > 0
    this.stickyFooter.sync()
  }

  private enqueueIfLiveSplitFooter(commit: SplitFooterCommit): void {
    if (this.disposed || this.replaying || this.mode !== "split-footer") return
    this.scrollback.enqueue(commit)
  }

  public emitWelcome(): void {
    this.history.push({ kind: "welcome" })
    if (!this.opts.bare) {
      this.enqueueIfLiveSplitFooter(this.buildWelcomeCommit())
    }
  }

  public emitUserPrompt(text: string): void {
    this.history.push({ kind: "user", text })
    this.enqueueIfLiveSplitFooter({ kind: "user", text })
  }

  public emitNotice(text: string, color?: string): void {
    this.history.push({ kind: "notice", text, color })
    this.enqueueIfLiveSplitFooter({ kind: "notice", text, color })
  }

  public emitProvenancePills(items: ReadonlyArray<CapabilityProvenanceItem>): void {
    if (items.length === 0) return
    const line = formatSplitFooterProvenanceLine(items)
    this.history.push({ kind: "provenance", items })
    if (line.length > 0) {
      const hasExternal = items.some((i) => i.kind !== "weights-only")
      const color = hasExternal ? this.opts.getTheme().text.accent : this.opts.getTheme().text.muted
      this.enqueueIfLiveSplitFooter({ kind: "notice", text: line, color })
    }
  }

  public emitMarkdownBlock(markdown: string): void {
    this.history.push({ kind: "markdown-block", markdown })
    this.enqueueIfLiveSplitFooter({ kind: "markdown-block", markdown })
  }

  public emitDiffBlock(lines: ReadonlyArray<ClassifiedDiffLine>): void {
    if (lines.length === 0) return
    this.history.push({ kind: "diff-block", lines })
    this.enqueueIfLiveSplitFooter({ kind: "diff-block", lines })
  }

  public emitToolResult(tool: ToolRenderInput): void {
    this.history.push({ kind: "tool-result", tool })
    this.enqueueIfLiveSplitFooter({ kind: "tool-result", tool })
  }

  public resetAndClearForNewSession(): void {
    this.history.length = 0
    this.activeTurn = undefined
    this.syncLiveToolBox(undefined)
    this.history.push({ kind: "welcome" })
    if (this.mode === "split-footer") {
      void this.replayNow({ resetTerminal: true })
    }
  }

  private pushRestoredTurnToHistory(
    turn: RestoredSessionTurn,
    preToolSteps?: ReadonlyArray<StaticTurnPreToolStep>
  ): void {
    if (turn.prompt.length > 0) {
      this.history.push({ kind: "user", text: turn.prompt })
    }
    const toolInputs = turn.tools.map((tc) => {
      const base = restoredToolCallToRenderInput(tc)
      if (base.persistedDiff) void buildInlineDiffFromPersistedDiff(base.persistedDiff)
      return base
    })
    this.history.push({
      kind: "turn",
      snapshot: {
        reasoning: turn.reasoning,
        ...(preToolSteps ? { preToolSteps } : {}),
        tools: toolInputs,
        reply: turn.reply,
        metrics: turn.metrics,
        compactionBefore: turn.compactionBefore,
        compactionAfter: turn.compactionAfter
      },
      ...(turn.capabilityProvenance && turn.capabilityProvenance.length > 0
        ? { capabilityProvenance: turn.capabilityProvenance }
        : {})
    })
  }

  /**
   * Binds `TranscriptController` so user prompts, progressive streaming Markdown/thinking/tool
   * blocks, `/clear`, `/resume`, and `/rewind` stay synchronized between fullscreen and
   * `split-footer` (`classic`) mode without modifying `transcriptController.ts`.
   */
  public bindTranscript(base: TranscriptController): TranscriptController {
    const wrapLiveTurn = (turnId: number, inner: LiveTurnBlockHandle): LiveTurnBlockHandle => {
      const state: ActiveTurnReplayState = {
        turnId,
        stepIndex: 1,
        burstGroupSeq: 0,
        completedSegments: [],
        activeLiveTools: new Map(),
        pendingBurstTools: [],
        finishedToolIds: new Set(),
        activeReasoning: "",
        activeReasoningFinalized: false,
        activeProse: "",
        activeProseFinalized: false,
        finalized: false
      }
      this.activeTurn = state

      const flushPendingBurst = (): void => {
        if (state.pendingBurstTools.length === 0) return
        const batch = state.pendingBurstTools.splice(0)
        if (batch.length === 1) {
          const tool = batch[0]!
          state.completedSegments.push({ kind: "tool-result", tool })
          this.enqueueIfLiveSplitFooter({
            kind: "tool-result",
            tool,
            partId: tool.id,
            turnId
          })
        } else {
          state.burstGroupSeq += 1
          const partId = `turn-${turnId}-burst-${state.burstGroupSeq}-${batch[0]!.id}`
          state.completedSegments.push({ kind: "tool-group", tools: batch, partId })
          this.enqueueIfLiveSplitFooter({
            kind: "tool-group",
            tools: batch,
            collapseReadBursts: true,
            partId,
            turnId
          })
        }
        this.syncLiveToolBox(state)
      }

      const settleActiveToolsAndFlush = (mode: "interrupted" | "failed"): void => {
        flushPendingBurst()
        if (state.activeLiveTools.size > 0) {
          const remaining = Array.from(state.activeLiveTools.values())
          state.activeLiveTools.clear()
          for (const tool of remaining) {
            if (state.finishedToolIds.has(tool.id)) continue
            state.finishedToolIds.add(tool.id)
            const settledTool: ToolRenderInput =
              mode === "interrupted"
                ? {
                    ...tool,
                    state: "warning",
                    outcome: "interrupted",
                    preview: "Interrupted",
                    liveTail: undefined
                  }
                : {
                    ...tool,
                    state: "error",
                    outcome: "error",
                    preview: "Failed",
                    liveTail: undefined
                  }
            state.completedSegments.push({ kind: "tool-result", tool: settledTool })
            this.enqueueIfLiveSplitFooter({
              kind: "tool-result",
              tool: settledTool,
              partId: settledTool.id,
              turnId
            })
          }
        }
        this.syncLiveToolBox(undefined)
      }

      const origStartTool = inner.liveToolManager.startTool.bind(inner.liveToolManager)
      inner.liveToolManager.startTool = (params, renderHooks) => {
        const started = origStartTool(params, renderHooks)
        if (!state.finalized && !state.finishedToolIds.has(started.id)) {
          const hasActiveBurst = Array.from(state.activeLiveTools.values()).some((tool) =>
            isReadSearchBurstTool(tool.name)
          )
          if (
            state.pendingBurstTools.length > 0 &&
            (!this.opts.getCollapsedReadGroups() || !isReadSearchBurstTool(started.name)) &&
            !hasActiveBurst
          ) {
            flushPendingBurst()
          }
          state.activeLiveTools.set(started.id, started)
          this.syncLiveToolBox(state)
        }
        return started
      }

      const origUpdateProgress = inner.liveToolManager.updateProgress.bind(inner.liveToolManager)
      inner.liveToolManager.updateProgress = (params, renderHooks) => {
        const updated = origUpdateProgress(params, renderHooks)
        if (updated && !state.finalized && state.activeLiveTools.has(updated.id)) {
          state.activeLiveTools.set(updated.id, updated)
          this.syncLiveToolBox(state)
        }
        return updated
      }

      const origFinishTool = inner.liveToolManager.finishTool.bind(inner.liveToolManager)
      inner.liveToolManager.finishTool = (params, renderHooks) => {
        const completed = origFinishTool(params, renderHooks)
        if (!state.finalized) {
          state.activeLiveTools.delete(completed.id)
          if (state.finishedToolIds.has(completed.id)) {
            this.syncLiveToolBox(state)
            return completed
          }
          state.finishedToolIds.add(completed.id)
          const isBurstEligible =
            this.opts.getCollapsedReadGroups() &&
            isReadSearchBurstTool(completed.name) &&
            completed.state !== "running" &&
            completed.state !== "queued" &&
            completed.state !== "awaiting-approval"
          if (isBurstEligible) {
            state.pendingBurstTools.push(completed)
          } else {
            flushPendingBurst()
            state.completedSegments.push({ kind: "tool-result", tool: completed })
            this.enqueueIfLiveSplitFooter({
              kind: "tool-result",
              tool: completed,
              partId: completed.id,
              turnId
            })
          }
          this.syncLiveToolBox(state)
        }
        return completed
      }

      const closeActiveReasoningIfNeeded = (): void => {
        if (!state.activeReasoningFinalized && state.activeReasoning.trim().length > 0) {
          state.activeReasoningFinalized = true
          this.enqueueIfLiveSplitFooter({
            kind: "reasoning",
            phase: "final",
            text: "",
            partId: `step-${state.stepIndex}:reasoning`,
            turnId
          })
        }
      }

      return {
        ...inner,
        appendTurnNotice: (text, color) => {
          inner.appendTurnNotice(text, color)
          const trimmed = text.trim()
          if (trimmed.length > 0 && !state.finalized) {
            flushPendingBurst()
            state.completedSegments.push({ kind: "notice", text: trimmed, color })
            this.enqueueIfLiveSplitFooter({
              kind: "notice",
              text: trimmed,
              color: color ?? this.opts.getTheme().text.muted
            })
          }
        },
        setLiveState: (patch) => {
          inner.setLiveState(patch)
          if (state.finalized) return

          if (patch.accumulatedReasoning !== undefined) {
            const nextR = patch.accumulatedReasoning
            if (nextR.trim().length > 0 && nextR !== state.activeReasoning) {
              flushPendingBurst()
            }
            if (nextR.length > state.activeReasoning.length && nextR.startsWith(state.activeReasoning)) {
              const delta = nextR.slice(state.activeReasoning.length)
              state.activeReasoning = nextR
              if (!state.activeReasoningFinalized) {
                this.enqueueIfLiveSplitFooter({
                  kind: "reasoning",
                  phase: "progress",
                  text: delta,
                  partId: `step-${state.stepIndex}:reasoning`,
                  turnId
                })
              }
            } else if (nextR !== state.activeReasoning) {
              const wasEmpty = state.activeReasoning.length === 0
              state.activeReasoning = nextR
              // Only enqueue non-incremental reasoning when nothing has been streamed for
              // this step yet (single-shot non-streaming Done). Never re-emit a finalized
              // or already-streamed reasoning block into scrollback out of order.
              if (wasEmpty && !state.activeReasoningFinalized && nextR.length > 0) {
                this.enqueueIfLiveSplitFooter({
                  kind: "reasoning",
                  phase: "progress",
                  text: nextR,
                  partId: `step-${state.stepIndex}:reasoning`,
                  turnId
                })
              }
            }
          }

          if (patch.accumulated !== undefined) {
            const nextP = patch.accumulated
            if (nextP.trim().length > 0 && nextP !== state.activeProse) {
              flushPendingBurst()
            }
            closeActiveReasoningIfNeeded()
            if (nextP.length > state.activeProse.length && nextP.startsWith(state.activeProse)) {
              const delta = nextP.slice(state.activeProse.length)
              state.activeProse = nextP
              this.enqueueIfLiveSplitFooter({
                kind: "assistant",
                phase: "progress",
                text: delta,
                partId: `step-${state.stepIndex}:prose`,
                turnId
              })
            } else if (nextP !== state.activeProse) {
              state.activeProse = nextP
            }
          }

          if (
            patch.turnFinalText !== undefined &&
            patch.accumulated === undefined &&
            state.activeLiveTools.size === 0
          ) {
            const nextFinal = patch.turnFinalText
            if (nextFinal.trim().length > 0 && nextFinal !== state.activeProse) {
              flushPendingBurst()
            }
            closeActiveReasoningIfNeeded()
            if (nextFinal.length > state.activeProse.length && nextFinal.startsWith(state.activeProse)) {
              const delta = nextFinal.slice(state.activeProse.length)
              state.activeProse = nextFinal
              this.enqueueIfLiveSplitFooter({
                kind: "assistant",
                phase: "progress",
                text: delta,
                partId: `step-${state.stepIndex}:prose`,
                turnId
              })
            } else if (state.activeProse.length === 0 && nextFinal.length > 0) {
              state.activeProse = nextFinal
              this.enqueueIfLiveSplitFooter({
                kind: "assistant",
                phase: "progress",
                text: nextFinal,
                partId: `step-${state.stepIndex}:prose`,
                turnId
              })
            }
          }
        },
        finalizeThinkingHeader: () => {
          inner.finalizeThinkingHeader()
          if (!state.finalized) {
            closeActiveReasoningIfNeeded()
          }
        },
        resetRoundBlocksForNextStep: () => {
          if (!state.finalized) {
            if (state.activeReasoning.trim().length > 0 || state.activeProse.trim().length > 0) {
              flushPendingBurst()
            }
            if (state.activeReasoning.trim().length > 0) {
              closeActiveReasoningIfNeeded()
              state.completedSegments.push({
                kind: "thinking",
                content: state.activeReasoning.trim(),
                stepIndex: state.stepIndex
              })
            }
            if (state.activeProse.trim().length > 0) {
              if (!state.activeProseFinalized) {
                state.activeProseFinalized = true
                this.enqueueIfLiveSplitFooter({
                  kind: "assistant",
                  phase: "final",
                  text: "",
                  partId: `step-${state.stepIndex}:prose`,
                  turnId
                })
              }
              state.completedSegments.push({
                kind: "prose",
                content: state.activeProse,
                stepIndex: state.stepIndex
              })
            }
            state.stepIndex += 1
            state.activeReasoning = ""
            state.activeReasoningFinalized = false
            state.activeProse = ""
            state.activeProseFinalized = false
          }
          inner.resetRoundBlocksForNextStep()
        },
        discardCurrentRoundBlocks: () => {
          if (!state.finalized) {
            if (state.activeReasoning.trim().length > 0 || state.activeProse.trim().length > 0) {
              flushPendingBurst()
            }
            closeActiveReasoningIfNeeded()
            if (state.activeProse.trim().length > 0 && !state.activeProseFinalized) {
              state.activeProseFinalized = true
              this.enqueueIfLiveSplitFooter({
                kind: "assistant",
                phase: "final",
                text: "",
                partId: `step-${state.stepIndex}:prose`,
                turnId
              })
            }
            state.stepIndex += 1
            state.activeReasoning = ""
            state.activeReasoningFinalized = false
            state.activeProse = ""
            state.activeProseFinalized = false
          }
          inner.discardCurrentRoundBlocks()
        },
        finalizeTurnItem: (snapshot) => {
          inner.finalizeTurnItem(snapshot)
          if (state.finalized) return
          state.finalized = true
          flushPendingBurst()
          state.activeLiveTools.clear()
          this.syncLiveToolBox(undefined)
          closeActiveReasoningIfNeeded()

          if (state.activeProse.trim().length === 0 && snapshot.reply.trim().length === 0) {
            this.enqueueIfLiveSplitFooter({
              kind: "assistant",
              phase: "final",
              text: "(empty response)",
              partId: `step-${state.stepIndex}:prose`,
              turnId
            })
          } else {
            const extra = snapshot.reply.startsWith(state.activeProse)
              ? snapshot.reply.slice(state.activeProse.length)
              : state.activeProse.length === 0
                ? snapshot.reply
                : ""
            state.activeProseFinalized = true
            this.enqueueIfLiveSplitFooter({
              kind: "assistant",
              phase: "final",
              text: extra,
              partId: `step-${state.stepIndex}:prose`,
              turnId
            })
          }

          if (snapshot.metrics) {
            this.enqueueIfLiveSplitFooter({ kind: "metrics", metrics: snapshot.metrics })
          }

          this.history.push({ kind: "turn", snapshot })
          if (this.activeTurn === state) {
            this.activeTurn = undefined
          }
        },
        interruptTurnItem: (cancelledText) => {
          inner.interruptTurnItem(cancelledText)
          if (state.finalized) return
          state.finalized = true
          settleActiveToolsAndFlush("interrupted")
          closeActiveReasoningIfNeeded()
          if (state.activeProse.trim().length > 0 && !state.activeProseFinalized) {
            const extra =
              cancelledText && cancelledText.startsWith(state.activeProse)
                ? cancelledText.slice(state.activeProse.length)
                : ""
            if (extra.length > 0) {
              state.activeProse += extra
            }
            state.activeProseFinalized = true
            this.enqueueIfLiveSplitFooter({
              kind: "assistant",
              phase: "final",
              text: extra,
              partId: `step-${state.stepIndex}:prose`,
              turnId
            })
          } else if (cancelledText && cancelledText.trim().length > 0 && !state.activeProseFinalized) {
            state.activeProse = cancelledText
            state.activeProseFinalized = true
            this.enqueueIfLiveSplitFooter({
              kind: "assistant",
              phase: "final",
              text: cancelledText,
              partId: `step-${state.stepIndex}:prose`,
              turnId
            })
          }
          this.history.push({ kind: "turn", snapshot: buildInterruptedTurnSnapshot(state) })
          if (this.activeTurn === state) {
            this.activeTurn = undefined
          }
        },
        failTurnItem: () => {
          inner.failTurnItem()
          if (state.finalized) return
          state.finalized = true
          settleActiveToolsAndFlush("failed")
          closeActiveReasoningIfNeeded()
          if (state.activeProse.trim().length > 0 && !state.activeProseFinalized) {
            state.activeProseFinalized = true
            this.enqueueIfLiveSplitFooter({
              kind: "assistant",
              phase: "final",
              text: "",
              partId: `step-${state.stepIndex}:prose`,
              turnId
            })
          }
          this.history.push({ kind: "turn", snapshot: buildInterruptedTurnSnapshot(state) })
          if (this.activeTurn === state) {
            this.activeTurn = undefined
          }
        },
        unpinTurnItem: () => {
          inner.unpinTurnItem()
          if (state.finalized) return
          state.finalized = true
          settleActiveToolsAndFlush("interrupted")
          closeActiveReasoningIfNeeded()
          if (state.activeProse.trim().length > 0 && !state.activeProseFinalized) {
            state.activeProseFinalized = true
            this.enqueueIfLiveSplitFooter({
              kind: "assistant",
              phase: "final",
              text: "",
              partId: `step-${state.stepIndex}:prose`,
              turnId
            })
          }
          this.history.push({ kind: "turn", snapshot: buildInterruptedTurnSnapshot(state) })
          if (this.activeTurn === state) {
            this.activeTurn = undefined
          }
        },
        removeTurnItem: () => {
          inner.removeTurnItem()
          state.finalized = true
          state.activeLiveTools.clear()
          state.pendingBurstTools.length = 0
          this.syncLiveToolBox(undefined)
          if (this.activeTurn === state) {
            this.activeTurn = undefined
          }
        }
      }
    }

    return {
      ...base,
      appendWelcomeHeader: () => {
        base.appendWelcomeHeader()
        if (!this.suppressTranscriptIntercept) {
          this.emitWelcome()
        }
      },
      appendUserMessage: (text) => {
        base.appendUserMessage(text)
        if (!this.suppressTranscriptIntercept) {
          this.emitUserPrompt(text)
        }
      },
      appendNotice: (text, color) => {
        base.appendNotice(text, color)
        if (!this.suppressTranscriptIntercept) {
          this.emitNotice(text, color)
        }
      },
      appendMarkdownBlock: (markdown) => {
        base.appendMarkdownBlock(markdown)
        if (!this.suppressTranscriptIntercept) {
          this.emitMarkdownBlock(markdown)
        }
      },
      appendDiffBlock: (lines) => {
        base.appendDiffBlock(lines)
        if (!this.suppressTranscriptIntercept) {
          this.emitDiffBlock(lines)
        }
      },
      clearForNewSession: () => {
        base.clearForNewSession()
        if (!this.suppressTranscriptIntercept) {
          this.resetAndClearForNewSession()
        }
      },
      replayRestoredSession: (loaded: LoadedSession) => {
        this.suppressTranscriptIntercept = true
        try {
          base.replayRestoredSession(loaded)
        } finally {
          this.suppressTranscriptIntercept = false
        }
        this.history.length = 0
        this.activeTurn = undefined
        this.syncLiveToolBox(undefined)
        this.history.push({ kind: "welcome" })
        this.history.push({
          kind: "notice",
          text: `Resumed session ${loaded.summary.sessionId} (${loaded.summary.turns} turn${loaded.summary.turns === 1 ? "" : "s"} · ${loaded.summary.model}).`,
          color: this.opts.getTheme().feedback.info
        })
        for (const turn of loaded.restoredTurns) {
          this.pushRestoredTurnToHistory(turn)
        }
        if (this.mode === "split-footer") {
          void this.replayNow({ resetTerminal: true })
        }
      },
      rebuildTranscriptFromSession: () => {
        this.suppressTranscriptIntercept = true
        try {
          base.rebuildTranscriptFromSession()
        } finally {
          this.suppressTranscriptIntercept = false
        }
        const session = this.opts.getSession()
        if (!session) return
        this.history.length = 0
        this.activeTurn = undefined
        this.syncLiveToolBox(undefined)
        this.history.push({ kind: "welcome" })
        const reconstructed = reconstructTurnsFromChatHistory(session.getExportHistory())
        const tPath = session.getTranscriptPath()
        let parsedTurns: ReadonlyArray<RestoredSessionTurn> | undefined
        if (tPath && fs.existsSync(tPath)) {
          const parsed = parseSessionFile(tPath)
          if (parsed && parsed.restoredTurns.length === reconstructed.length) {
            parsedTurns = parsed.restoredTurns
          }
        }
        for (let i = 0; i < reconstructed.length; i += 1) {
          const histTurn = reconstructed[i]!
          this.pushRestoredTurnToHistory(parsedTurns?.[i] ?? histTurn, histTurn.preToolSteps)
        }
        if (this.mode === "split-footer") {
          void this.replayNow({ resetTerminal: true })
        }
      },
      beginLiveTurn: (turnId) => wrapLiveTurn(turnId, base.beginLiveTurn(turnId)),
      onThemeChanged: () => {
        base.onThemeChanged()
        this.onThemeChanged()
      },
      dispose: () => {
        base.dispose()
        this.dispose()
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.resizeTimer !== undefined) {
      clearTimeout(this.resizeTimer)
      this.resizeTimer = undefined
    }
    this.renderer.off(CliRenderEvents.RESIZE, this.onRendererResize)
    this.syncLiveToolBox(undefined)
    this.stickyFooter.dispose()
    this.scrollback.destroy()
  }
}
