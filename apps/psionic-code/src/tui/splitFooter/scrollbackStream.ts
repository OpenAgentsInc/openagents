/**
 * Layer 7 — Progressive block-safe native scrollback stream for OpenTUI `split-footer` (`classic`) mode.
 *
 * Adapted from `anomalyco/opencode` (`packages/tui/src/mini/scrollback.surface.ts` &
 * `packages/tui/src/mini/footer.ts` @ `611984b651`, MIT) onto pure imperative `@opentui/core@0.9.18`.
 *
 * Key invariants:
 * - Maintains at most ONE active `ScrollbackSurface` (`renderer.createScrollbackSurface({ startOnNewLine })`)
 *   at any point in time.
 * - Coalesces bursty streaming token deltas via microtask batching (`queueMicrotask`) before touching
 *   `ScrollbackSurface`.
 * - For streaming `MarkdownRenderable`: awaits `surface.settle()`, reads `renderable.committedBlockCount`
 *   (`target = done ? blockCount : Math.min(renderable.committedBlockCount, Math.max(0, blockCount - 1))`),
 *   and calls `surface.commitRows(startRow, endRow)` so completed paragraphs/headings/code blocks flush
 *   progressively into native terminal scrollback while open fences/lists/tables remain live.
 * - For streaming `TextRenderable` / `CodeRenderable` / tool output blocks: awaits `surface.settle()` and
 *   commits `0 .. surface.height - 1` rows progressively with zero duplicate rows on completion.
 */
import {
  BoxRenderable,
  CodeRenderable,
  MarkdownRenderable,
  TextAttributes,
  TextRenderable,
  type CliRenderer,
  type RenderContext,
  type ScrollbackSurface,
  type SyntaxStyle,
  type TreeSitterClient
} from "@opentui/core"
import type { ChatTurnMetrics } from "../../chat/provider.ts"
import type { CompactionBoundaryMarker } from "../../chat/transcript.ts"
import { createDiffBlockRenderable, type ClassifiedDiffLine } from "../diff.ts"
import {
  PSIONIC_GLYPHS,
  formatTurnMetrics,
  formatUserMessageForDisplay
} from "../layout.ts"
import {
  createPsionicMarkdownRenderable,
  normalizeCodeLanguage,
  prepareMarkdownForDisplay,
  resolvePsionicTreeSitterClient
} from "../markdown.ts"
import {
  createPsionicSyntaxStyle,
  createPsionicThinkingSyntaxStyle,
  type PsionicThemeTokens
} from "../theme.ts"
import { sanitizeThinkingDisplayContent } from "../thinkingBlock.ts"
import {
  CollapsedReadSearchGroup,
  coalesceAdjacentFileEdits,
  createCollapsedReadSearchGroupRenderable,
  createSettledToolRunRenderable,
  createToolCallRenderable,
  partitionSettledToolRuns,
  renderCoalescedEditGroup,
  renderToolCall,
  resolveToolDotColor,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderPlan
} from "../toolRenderers.ts"

const LIVE_BACKGROUND_HINT = "(ctrl+b to run in background)"

/**
 * Returns `true` strictly when a tool call has reached a settled terminal state
 * and may be committed to native terminal scrollback.
 */
export function isSettledToolForScrollback(tool: ToolRenderInput): boolean {
  return (
    tool.state !== "running" &&
    tool.state !== "queued" &&
    tool.state !== "awaiting-approval"
  )
}

/**
 * Strips transient live-only chrome (`isLiveOnly` rows, `(ctrl+b to run in background)` hints)
 * and normalizes the status dot to a static non-blinking color before committing to native scrollback.
 */
export function sanitizePlanForScrollback(
  plan: ToolRenderPlan,
  theme: PsionicThemeTokens
): ToolRenderPlan {
  const staticDotColor = resolveToolDotColor(plan.state, theme, {
    blinkOn: true,
    prefersReducedMotion: true
  })
  const filteredLines = plan.lines.filter(
    (line) => line.isLiveOnly !== true && !line.text.includes(LIVE_BACKGROUND_HINT)
  )
  if (filteredLines.length === plan.lines.length && plan.dotColor === staticDotColor) {
    return plan
  }
  return {
    ...plan,
    dotColor: staticDotColor,
    lines: filteredLines
  }
}

export type SplitFooterCommitPhase = "start" | "progress" | "final"

export type SplitFooterCommit =
  | {
      readonly kind: "user"
      readonly text: string
      readonly messageId?: string | undefined
    }
  | {
      readonly kind: "reasoning"
      readonly phase: SplitFooterCommitPhase
      readonly text: string
      readonly partId: string
      readonly turnId?: number | undefined
      readonly bodyType?: "markdown" | "text" | undefined
    }
  | {
      readonly kind: "assistant"
      readonly phase: SplitFooterCommitPhase
      readonly text: string
      readonly partId: string
      readonly turnId?: number | undefined
    }
  | {
      readonly kind: "code"
      readonly phase: SplitFooterCommitPhase
      readonly text: string
      readonly partId: string
      readonly filetype?: string | undefined
      readonly turnId?: number | undefined
    }
  | {
      readonly kind: "tool-stream"
      readonly phase: SplitFooterCommitPhase
      readonly text: string
      readonly toolName: string
      readonly partId: string
      readonly filetype?: string | undefined
      readonly turnId?: number | undefined
    }
  | {
      readonly kind: "tool-result"
      readonly tool: ToolRenderInput
      readonly partId?: string | undefined
      readonly turnId?: number | undefined
    }
  | {
      readonly kind: "tool-group"
      readonly tools: ReadonlyArray<ToolRenderInput>
      readonly collapseReadBursts?: boolean | undefined
      readonly partId?: string | undefined
      readonly turnId?: number | undefined
    }
  | {
      readonly kind: "notice"
      readonly text: string
      readonly color?: string | undefined
    }
  | {
      readonly kind: "markdown-block"
      readonly markdown: string
    }
  | {
      readonly kind: "diff-block"
      readonly lines: ReadonlyArray<ClassifiedDiffLine>
    }
  | {
      readonly kind: "metrics"
      readonly metrics: ChatTurnMetrics
    }
  | {
      readonly kind: "compaction"
      readonly marker: CompactionBoundaryMarker
    }
  | {
      readonly kind: "welcome"
      readonly buildNode: (ctx: RenderContext, width: number) => BoxRenderable
    }

type StreamingCommit = Extract<
  SplitFooterCommit,
  { readonly kind: "reasoning" | "assistant" | "code" | "tool-stream" }
>

type ActiveBodyKind = "markdown" | "code" | "text"

interface ActiveScrollbackEntry {
  readonly groupKey: string
  readonly bodyKind: ActiveBodyKind
  readonly muted: boolean
  readonly surface: ScrollbackSurface
  readonly renderable: MarkdownRenderable | CodeRenderable | TextRenderable
  readonly bulletNode?: TextRenderable | undefined
  syntax?: SyntaxStyle | undefined
  commit: StreamingCommit
  content: string
  committedRows: number
  committedBlocks: number
  pendingSpacerRows: number
  rendered: boolean
}

export function splitFooterEntryGroupKey(commit: SplitFooterCommit): string | undefined {
  switch (commit.kind) {
    case "assistant":
    case "reasoning":
    case "code":
    case "tool-stream":
      return `${commit.kind}:${commit.turnId ?? 0}:${commit.partId}`
    default:
      return undefined
  }
}

export function sameSplitFooterEntryGroup(
  left: SplitFooterCommit | undefined,
  right: SplitFooterCommit
): boolean {
  if (!left) return false
  const leftKey = splitFooterEntryGroupKey(left)
  const rightKey = splitFooterEntryGroupKey(right)
  return Boolean(leftKey && rightKey && leftKey === rightKey)
}

/**
 * Coalesces consecutive `progress` token deltas targeting the same streaming part
 * so a synchronous burst of deltas merges into one `ScrollbackSurface` settle pass.
 */
export function coalesceSplitFooterCommit(
  previous: SplitFooterCommit,
  current: SplitFooterCommit
): SplitFooterCommit | undefined {
  if (
    previous.kind !== "assistant" &&
    previous.kind !== "reasoning" &&
    previous.kind !== "code" &&
    previous.kind !== "tool-stream"
  ) {
    return undefined
  }
  if (
    current.kind !== previous.kind ||
    previous.phase !== "progress" ||
    current.phase !== "progress" ||
    previous.partId !== current.partId ||
    previous.turnId !== current.turnId
  ) {
    return undefined
  }
  if (previous.kind === "code" && current.kind === "code" && previous.filetype !== current.filetype) {
    return undefined
  }
  if (
    previous.kind === "tool-stream" &&
    current.kind === "tool-stream" &&
    (previous.toolName !== current.toolName || previous.filetype !== current.filetype)
  ) {
    return undefined
  }
  return { ...current, text: previous.text + current.text } as SplitFooterCommit
}

export function commitProgressiveMarkdownBlocks(input: {
  readonly surface: ScrollbackSurface
  readonly renderable: MarkdownRenderable
  readonly startBlock: number
  readonly endBlockExclusive: number
  readonly committedRows: number
  readonly done: boolean
  readonly trailingNewline: boolean
  readonly beforeCommit?: (() => void) | undefined
}): { readonly committed: boolean; readonly nextCommittedRows: number } {
  if (input.endBlockExclusive <= input.startBlock) {
    return { committed: false, nextCommittedRows: input.committedRows }
  }
  const blocks = input.renderable.getChildren()
  const first = blocks[input.startBlock]
  const last = blocks[input.endBlockExclusive - 1]
  if (!first || !last) {
    return { committed: false, nextCommittedRows: input.committedRows }
  }
  const previous = input.startBlock > 0 ? blocks[input.startBlock - 1] : undefined
  const startRow = previous
    ? Math.max(input.committedRows, previous.y + previous.height)
    : input.committedRows
  const rawEndRow = input.done
    ? Math.max(last.y + last.height, input.surface.height)
    : last.y + last.height
  const endRow = Math.min(input.surface.height, rawEndRow)
  if (endRow <= startRow) {
    return { committed: false, nextCommittedRows: input.committedRows }
  }

  input.beforeCommit?.()
  input.surface.commitRows(startRow, endRow, {
    trailingNewline: input.done ? input.trailingNewline : true
  })
  return { committed: true, nextCommittedRows: endRow }
}

export interface SplitFooterScrollbackStreamOptions {
  readonly cwd?: string | (() => string) | undefined
  readonly wrotePriorOutput?: boolean | undefined
  readonly showThinking?: boolean | (() => boolean) | undefined
  readonly showTokenSpeed?: boolean | (() => boolean) | undefined
  readonly getToolRenderContext?: (() => ToolRenderContext) | undefined
  readonly treeSitterClient?: TreeSitterClient | undefined
  readonly settleTimeoutMs?: number | undefined
}

export class SplitFooterScrollbackStream {
  private readonly renderer: CliRenderer
  private theme: PsionicThemeTokens
  private readonly getCwd: () => string
  private readonly getShowThinking: () => boolean
  private readonly getShowTokenSpeed: () => boolean
  private readonly getToolRenderContext: (() => ToolRenderContext) | undefined
  private treeSitterClient: TreeSitterClient | undefined
  private readonly settleTimeoutMs: number

  private active: ActiveScrollbackEntry | undefined
  private activeOneShotSurface: ScrollbackSurface | undefined
  private renderedAny = false
  private lastRenderedKind: SplitFooterCommit["kind"] | undefined
  private wrotePriorOutput: boolean
  private destroyed = false
  private readonly pendingStyles: Array<SyntaxStyle> = []

  private readonly queue: Array<SplitFooterCommit> = []
  private readonly committedToolIds = new Set<string>()
  private readonly committedGroupIds = new Set<string>()
  private microtaskScheduled = false
  private flushing: Promise<void> = Promise.resolve()
  private flushError: unknown
  private coalesceCount = 0

  constructor(
    renderer: CliRenderer,
    theme: PsionicThemeTokens,
    options: SplitFooterScrollbackStreamOptions = {}
  ) {
    this.renderer = renderer
    this.theme = theme
    const cwdOpt = options.cwd
    this.getCwd =
      typeof cwdOpt === "function"
        ? cwdOpt
        : () => cwdOpt ?? process.cwd()
    const showThinkingOpt = options.showThinking
    this.getShowThinking =
      typeof showThinkingOpt === "function"
        ? showThinkingOpt
        : () => showThinkingOpt ?? true
    const showTokenSpeedOpt = options.showTokenSpeed
    this.getShowTokenSpeed =
      typeof showTokenSpeedOpt === "function"
        ? showTokenSpeedOpt
        : () => showTokenSpeedOpt ?? true
    this.getToolRenderContext = options.getToolRenderContext
    this.treeSitterClient = options.treeSitterClient
    this.wrotePriorOutput = options.wrotePriorOutput ?? false
    this.settleTimeoutMs = options.settleTimeoutMs ?? 2_000
  }

  public get isDestroyed(): boolean {
    return this.destroyed
  }

  /** Number of live `ScrollbackSurface` instances owned by this stream (invariant: `0` or `1`). */
  public getActiveSurfaceCount(): number {
    let count = 0
    if (this.active && !this.active.surface.isDestroyed) count += 1
    if (this.activeOneShotSurface && !this.activeOneShotSurface.isDestroyed) count += 1
    return count
  }

  /** Diagnostic counter of microtask-coalesced progress chunks. */
  public getCoalescedDeltaCount(): number {
    return this.coalesceCount
  }

  public hasCommittedTool(toolId: string): boolean {
    return this.committedToolIds.has(toolId)
  }

  public hasCommittedGroup(groupId: string): boolean {
    return this.committedGroupIds.has(groupId)
  }

  public getCommittedToolIds(): ReadonlySet<string> {
    return this.committedToolIds
  }

  public getCommittedGroupIds(): ReadonlySet<string> {
    return this.committedGroupIds
  }

  /** Resets committed single-commit ledgers and scrollback spacing state for a fresh replay pass. */
  public clear(): void {
    this.committedToolIds.clear()
    this.committedGroupIds.clear()
    this.renderedAny = false
    this.lastRenderedKind = undefined
  }

  private canWriteScrollback(): boolean {
    return (
      !this.destroyed &&
      !this.renderer.isDestroyed &&
      this.renderer.screenMode === "split-footer" &&
      this.renderer.externalOutputMode === "capture-stdout"
    )
  }

  private releasePendingStyles(): void {
    for (const style of this.pendingStyles.splice(0)) {
      try {
        style.destroy()
      } catch {
        /* ignore already-destroyed native resource */
      }
    }
  }

  public setTheme(nextTheme: PsionicThemeTokens): void {
    if (this.theme === nextTheme) return
    this.theme = nextTheme
    const active = this.active
    if (!active || active.surface.isDestroyed) return

    if (active.bulletNode) {
      active.bulletNode.fg = active.muted ? nextTheme.text.muted : nextTheme.text.primary
    }
    if (active.renderable instanceof TextRenderable) {
      active.renderable.fg = active.muted ? nextTheme.text.secondary : nextTheme.text.primary
      return
    }
    active.renderable.fg = active.muted ? nextTheme.text.secondary : nextTheme.syntax.code
    const nextSyntax = active.muted
      ? createPsionicThinkingSyntaxStyle(active.surface.renderContext.nativeScene, nextTheme)
      : createPsionicSyntaxStyle(active.surface.renderContext.nativeScene, nextTheme)
    if (active.syntax) this.pendingStyles.push(active.syntax)
    active.syntax = nextSyntax
    active.renderable.syntaxStyle = nextSyntax
  }

  /**
   * Enqueues a scrollback commit with microtask delta coalescing so bursts of
   * token deltas merge before touching `ScrollbackSurface`.
   */
  public enqueue(commit: SplitFooterCommit): void {
    if (this.destroyed || this.renderer.isDestroyed) return
    const last = this.queue.at(-1)
    const merged = last ? coalesceSplitFooterCommit(last, commit) : undefined
    if (merged) {
      this.queue[this.queue.length - 1] = merged
      this.coalesceCount += 1
    } else {
      this.queue.push(commit)
    }

    if (this.microtaskScheduled) return
    this.microtaskScheduled = true
    queueMicrotask(() => {
      this.microtaskScheduled = false
      this.drainQueue()
    })
  }

  /** Appends and awaits immediate processing of queued + current commit. */
  public async append(commit: SplitFooterCommit): Promise<void> {
    this.enqueue(commit)
    await this.idle()
  }

  public async complete(trailingNewline = true): Promise<void> {
    if (this.destroyed || this.renderer.isDestroyed) return
    this.drainQueue()
    this.flushing = this.flushing
      .then(async () => {
        await this.finishActive(trailingNewline)
      })
      .catch((err) => {
        this.flushError = err
      })
    await this.idle()
  }

  public idle(): Promise<void> {
    if (this.destroyed || this.renderer.isDestroyed) {
      return Promise.resolve()
    }
    this.drainQueue()
    return this.flushing.then(async () => {
      if (this.flushError !== undefined) {
        const err = this.flushError
        this.flushError = undefined
        throw err
      }
      if (this.destroyed || this.renderer.isDestroyed) return
      if (this.queue.length > 0) {
        return this.idle()
      }
      await this.renderer.idle().catch(() => {})
    })
  }

  private drainQueue(): void {
    if (this.destroyed || this.renderer.isDestroyed || this.queue.length === 0) {
      this.queue.length = 0
      return
    }
    const batch = this.queue.splice(0)
    this.flushing = this.flushing
      .then(async () => {
        for (const item of batch) {
          await this.processCommit(item)
        }
      })
      .catch((err) => {
        this.flushError = err
      })
  }

  private computeSpacerRowsBefore(kind: SplitFooterCommit["kind"]): number {
    if (!this.renderedAny) {
      return this.wrotePriorOutput ? 1 : 0
    }
    // Consecutive compact tool cards stack cleanly without double blank lines.
    if (
      (this.lastRenderedKind === "tool-result" || this.lastRenderedKind === "tool-group") &&
      (kind === "tool-result" || kind === "tool-group")
    ) {
      return 0
    }
    return 1
  }

  private writeSpacerRows(rows: number): void {
    if (rows <= 0 || !this.canWriteScrollback()) return
    const height = Math.max(1, Math.floor(rows))
    this.renderer.writeToScrollback((ctx) => ({
      root: new BoxRenderable(ctx.renderContext, { width: ctx.width, height }),
      width: ctx.width,
      height,
      startOnNewLine: true,
      trailingNewline: true
    }))
    this.wrotePriorOutput = false
  }

  private flushPendingSpacer(entry: ActiveScrollbackEntry): void {
    if (entry.pendingSpacerRows > 0) {
      this.writeSpacerRows(entry.pendingSpacerRows)
      entry.pendingSpacerRows = 0
    }
  }

  private markRendered(kind: SplitFooterCommit["kind"]): void {
    this.renderedAny = true
    this.lastRenderedKind = kind
    this.wrotePriorOutput = false
  }

  private resolveBodyKind(commit: StreamingCommit): ActiveBodyKind {
    if (commit.kind === "assistant") return "markdown"
    if (commit.kind === "reasoning") return commit.bodyType === "text" ? "text" : "markdown"
    if (commit.kind === "code") return "code"
    return commit.filetype ? "code" : "text"
  }

  private createStreamingEntry(commit: StreamingCommit): ActiveScrollbackEntry {
    const groupKey = splitFooterEntryGroupKey(commit)!
    const bodyKind = this.resolveBodyKind(commit)
    const muted = commit.kind === "reasoning" || commit.kind === "tool-stream"
    const surface = this.renderer.createScrollbackSurface({ startOnNewLine: true })
    const treeSitter =
      bodyKind === "text"
        ? undefined
        : (this.treeSitterClient ??= resolvePsionicTreeSitterClient(this.renderer))

    const syntax =
      bodyKind === "text"
        ? undefined
        : muted
          ? createPsionicThinkingSyntaxStyle(surface.renderContext.nativeScene, this.theme)
          : createPsionicSyntaxStyle(surface.renderContext.nativeScene, this.theme)

    const row = new BoxRenderable(surface.renderContext, {
      width: "100%",
      flexDirection: "row",
      alignItems: "flex-start",
      paddingLeft: 1,
      paddingRight: 1
    })
    const glyphChar =
      commit.kind === "reasoning"
        ? PSIONIC_GLYPHS.thinking
        : commit.kind === "tool-stream"
          ? PSIONIC_GLYPHS.resultConnector.trim() || "└"
          : PSIONIC_GLYPHS.bullet
    const bulletNode = new TextRenderable(surface.renderContext, {
      content: glyphChar,
      fg: muted ? this.theme.text.muted : this.theme.text.primary,
      width: 2,
      height: 1,
      flexShrink: 0,
      selectable: false
    })
    const bodyCol = new BoxRenderable(surface.renderContext, {
      flexGrow: 1,
      flexDirection: "column"
    })

    let renderable: MarkdownRenderable | CodeRenderable | TextRenderable
    if (bodyKind === "markdown") {
      renderable = createPsionicMarkdownRenderable(
        surface.renderContext as unknown as CliRenderer,
        syntax!,
        this.theme,
        {
          content: "",
          streaming: true,
          cwd: this.getCwd(),
          fg: muted ? this.theme.text.secondary : this.theme.text.primary,
          enableCodeCopyButton: false,
          ...(treeSitter ? { treeSitterClient: treeSitter } : {})
        }
      )
    } else if (bodyKind === "code") {
      const normalizedFt = normalizeCodeLanguage(
        commit.kind === "code" || commit.kind === "tool-stream" ? commit.filetype : undefined
      )
      renderable = new CodeRenderable(surface.renderContext, {
        content: "",
        syntaxStyle: syntax!,
        fg: muted ? this.theme.text.secondary : this.theme.syntax.code,
        bg: this.theme.surface.ground,
        width: "100%",
        wrapMode: "word",
        conceal: false,
        streaming: true,
        ...(normalizedFt ? { filetype: normalizedFt } : {}),
        ...(treeSitter ? { treeSitterClient: treeSitter } : {})
      })
    } else {
      renderable = new TextRenderable(surface.renderContext, {
        content: "",
        fg: muted ? this.theme.text.secondary : this.theme.text.primary,
        width: "100%",
        wrapMode: "word"
      })
    }

    bodyCol.add(renderable)
    row.add(bulletNode)
    row.add(bodyCol)
    surface.root.add(row)

    return {
      groupKey,
      bodyKind,
      muted,
      surface,
      renderable,
      bulletNode,
      syntax,
      commit,
      content: "",
      committedRows: 0,
      committedBlocks: 0,
      pendingSpacerRows: this.computeSpacerRowsBefore(commit.kind),
      rendered: false
    }
  }

  private formatStreamingContent(entry: ActiveScrollbackEntry): string {
    if (entry.commit.kind === "reasoning") {
      return sanitizeThinkingDisplayContent(entry.content)
    }
    if (entry.bodyKind === "markdown") {
      return prepareMarkdownForDisplay(entry.content)
    }
    return entry.content
  }

  private async flushActive(done: boolean, trailingNewline: boolean): Promise<boolean> {
    const active = this.active
    if (!active || active.surface.isDestroyed || !this.canWriteScrollback()) {
      return false
    }

    const displayContent = this.formatStreamingContent(active)
    if (done && displayContent.trim().length === 0 && active.committedRows === 0 && active.committedBlocks === 0) {
      return false
    }

    if (active.bodyKind === "text") {
      if (!(active.renderable instanceof TextRenderable)) return false
      active.renderable.content = displayContent
      await active.surface.settle(this.settleTimeoutMs)
      this.releasePendingStyles()
      if (!this.canWriteScrollback() || active.surface.isDestroyed) return false
      const targetRows = done
        ? active.surface.height
        : Math.max(active.committedRows, active.surface.height - 1)
      if (targetRows <= active.committedRows) return false

      this.flushPendingSpacer(active)
      active.surface.commitRows(active.committedRows, targetRows, {
        trailingNewline: done && targetRows === active.surface.height ? trailingNewline : true
      })
      active.committedRows = targetRows
      active.rendered = true
      return true
    }

    if (active.bodyKind === "code") {
      if (!(active.renderable instanceof CodeRenderable)) return false
      active.renderable.content = displayContent
      active.renderable.streaming = !done
      await active.surface.settle(this.settleTimeoutMs)
      this.releasePendingStyles()
      if (!this.canWriteScrollback() || active.surface.isDestroyed) return false
      const targetRows = done
        ? active.surface.height
        : Math.max(active.committedRows, active.surface.height - 1)
      if (targetRows <= active.committedRows) return false

      this.flushPendingSpacer(active)
      active.surface.commitRows(active.committedRows, targetRows, {
        trailingNewline: done && targetRows === active.surface.height ? trailingNewline : true
      })
      active.committedRows = targetRows
      active.rendered = true
      return true
    }

    if (!(active.renderable instanceof MarkdownRenderable)) return false
    active.renderable.content = displayContent
    active.renderable.streaming = !done
    await active.surface.settle(this.settleTimeoutMs)
    this.releasePendingStyles()
    if (!this.canWriteScrollback() || active.surface.isDestroyed) return false

    const blockCount = active.renderable.getChildren().length
    const targetBlockCount = done
      ? blockCount
      : Math.min(active.renderable.committedBlockCount, Math.max(0, blockCount - 1))
    if (targetBlockCount <= active.committedBlocks) return false

    const res = commitProgressiveMarkdownBlocks({
      surface: active.surface,
      renderable: active.renderable,
      startBlock: active.committedBlocks,
      endBlockExclusive: targetBlockCount,
      committedRows: active.committedRows,
      done,
      trailingNewline,
      beforeCommit: () => this.flushPendingSpacer(active)
    })
    if (res.committed) {
      active.committedBlocks = targetBlockCount
      active.committedRows = res.nextCommittedRows
      active.rendered = true
      return true
    }
    return false
  }

  private destroyEntryResources(entry: ActiveScrollbackEntry): void {
    if (!entry.surface.isDestroyed) {
      entry.surface.destroy()
    }
    entry.syntax?.destroy()
    entry.syntax = undefined
    this.releasePendingStyles()
  }

  private async finishActive(trailingNewline: boolean): Promise<void> {
    const active = this.active
    if (!active) return
    try {
      await this.flushActive(true, trailingNewline)
      if (active.rendered) {
        this.markRendered(active.commit.kind)
      }
    } finally {
      if (this.active === active) {
        this.active = undefined
      }
      this.destroyEntryResources(active)
    }
  }

  private async commitOneShotSurface(
    kind: SplitFooterCommit["kind"],
    mount: (
      surface: ScrollbackSurface,
      registerSyntax: (style: SyntaxStyle) => SyntaxStyle
    ) => RenderableLike | undefined
  ): Promise<void> {
    if (!this.canWriteScrollback()) return
    const surface = this.renderer.createScrollbackSurface({ startOnNewLine: true })
    this.activeOneShotSurface = surface
    const ownedStyles: Array<SyntaxStyle> = []
    try {
      const node = mount(surface, (style) => {
        ownedStyles.push(style)
        return style
      })
      if (!node) return
      surface.root.add(node as BoxRenderable)
      await surface.settle(this.settleTimeoutMs)
      if (!this.canWriteScrollback() || surface.isDestroyed || surface.height <= 0) return
      this.writeSpacerRows(this.computeSpacerRowsBefore(kind))
      surface.commitRows(0, surface.height, { trailingNewline: true })
      this.markRendered(kind)
    } finally {
      if (this.activeOneShotSurface === surface) {
        this.activeOneShotSurface = undefined
      }
      if (!surface.isDestroyed) {
        surface.destroy()
      }
      for (const s of ownedStyles) {
        try {
          s.destroy()
        } catch {
          /* ignore */
        }
      }
    }
  }

  private defaultToolRenderContext(width: number): ToolRenderContext {
    const base: ToolRenderContext = this.getToolRenderContext
      ? this.getToolRenderContext()
      : {
          theme: this.theme,
          verbose: false,
          blinkOn: true,
          prefersReducedMotion: true,
          maxWidth: Math.max(40, width - 4),
          cwd: this.getCwd(),
          enableLinks: true,
          suppressDecorativeBg: true
        }
    return {
      ...base,
      blinkOn: true,
      prefersReducedMotion: true,
      suppressDecorativeBg: true
    }
  }

  private async processStreamingCommit(commit: StreamingCommit): Promise<void> {
    if (!this.canWriteScrollback()) return
    if (commit.kind === "reasoning" && !this.getShowThinking()) {
      return
    }
    const nextGroupKey = splitFooterEntryGroupKey(commit)!
    const nextBodyKind = this.resolveBodyKind(commit)
    if (
      !this.active ||
      this.active.groupKey !== nextGroupKey ||
      this.active.bodyKind !== nextBodyKind ||
      this.active.surface.isDestroyed
    ) {
      await this.finishActive(true)
      if (!this.canWriteScrollback()) return
      if (commit.phase === "final" && commit.text.length === 0) {
        return
      }
      this.active = this.createStreamingEntry(commit)
    }

    this.active.commit = commit
    if (commit.text.length > 0) {
      this.active.content += commit.text
    }

    if (commit.phase === "final") {
      await this.finishActive(true)
      return
    }

    await this.flushActive(false, false)
    if (this.active?.rendered) {
      this.markRendered(commit.kind)
    }
  }

  private async processCommit(commit: SplitFooterCommit): Promise<void> {
    if (!this.canWriteScrollback()) return

    if (
      commit.kind === "assistant" ||
      commit.kind === "reasoning" ||
      commit.kind === "code" ||
      commit.kind === "tool-stream"
    ) {
      await this.processStreamingCommit(commit)
      return
    }

    // Any static commit finishes the preceding active streaming surface first.
    await this.finishActive(true)
    if (!this.canWriteScrollback()) return

    switch (commit.kind) {
      case "user": {
        const displayText = formatUserMessageForDisplay(commit.text)
        if (displayText.trim().length === 0) return
        await this.commitOneShotSurface("user", (surface) => {
          const row = new BoxRenderable(surface.renderContext, {
            width: "100%",
            backgroundColor: this.theme.surface.userMessage,
            paddingLeft: 1,
            paddingRight: 1,
            flexDirection: "row",
            alignItems: "flex-start"
          })
          row.add(
            new TextRenderable(surface.renderContext, {
              content: PSIONIC_GLYPHS.pointer,
              fg: this.theme.text.subtle,
              width: 2,
              height: 1,
              flexShrink: 0,
              selectable: false
            })
          )
          row.add(
            new TextRenderable(surface.renderContext, {
              content: displayText,
              fg: this.theme.text.userPrompt,
              flexGrow: 1,
              wrapMode: "word",
              attributes: TextAttributes.NONE
            })
          )
          return row
        })
        return
      }

      case "notice": {
        if (commit.text.trim().length === 0) return
        const color = commit.color ?? this.theme.text.secondary
        await this.commitOneShotSurface("notice", (surface) => {
          const box = new BoxRenderable(surface.renderContext, {
            width: "100%",
            flexDirection: "column",
            paddingLeft: 3,
            paddingRight: 1
          })
          for (const line of commit.text.split("\n")) {
            box.add(
              new TextRenderable(surface.renderContext, {
                content: line.length > 0 ? line : " ",
                fg: color,
                width: "100%",
                wrapMode: "word"
              })
            )
          }
          return box
        })
        return
      }

      case "markdown-block": {
        const cleaned = prepareMarkdownForDisplay(commit.markdown)
        if (cleaned.trim().length === 0) return
        const treeSitter = (this.treeSitterClient ??= resolvePsionicTreeSitterClient(this.renderer))
        await this.commitOneShotSurface("markdown-block", (surface, registerSyntax) => {
          const syntax = registerSyntax(
            createPsionicSyntaxStyle(surface.renderContext.nativeScene, this.theme)
          )
          const row = new BoxRenderable(surface.renderContext, {
            width: "100%",
            flexDirection: "row",
            alignItems: "flex-start",
            paddingLeft: 1,
            paddingRight: 1
          })
          row.add(
            new TextRenderable(surface.renderContext, {
              content: PSIONIC_GLYPHS.bullet,
              fg: this.theme.text.primary,
              width: 2,
              height: 1,
              flexShrink: 0,
              selectable: false
            })
          )
          const bodyCol = new BoxRenderable(surface.renderContext, {
            flexGrow: 1,
            flexDirection: "column"
          })
          bodyCol.add(
            createPsionicMarkdownRenderable(
              surface.renderContext as unknown as CliRenderer,
              syntax,
              this.theme,
              {
                content: cleaned,
                streaming: false,
                cwd: this.getCwd(),
                enableCodeCopyButton: false,
                ...(treeSitter ? { treeSitterClient: treeSitter } : {})
              }
            )
          )
          row.add(bodyCol)
          return row
        })
        return
      }

      case "tool-result": {
        if (!isSettledToolForScrollback(commit.tool)) return
        if (this.committedToolIds.has(commit.tool.id)) return
        this.committedToolIds.add(commit.tool.id)
        await this.commitOneShotSurface("tool-result", (surface) => {
          const toolCtx = this.defaultToolRenderContext(surface.width)
          const plan = sanitizePlanForScrollback(renderToolCall(commit.tool, toolCtx), this.theme)
          return createToolCallRenderable(
            surface.renderContext as unknown as CliRenderer,
            plan,
            this.theme,
            { suppressDecorativeBg: true }
          )
        })
        return
      }

      case "tool-group": {
        if (commit.tools.length === 0) return
        const seen = new Set<string>()
        const settled: Array<ToolRenderInput> = []
        for (const tool of commit.tools) {
          if (!isSettledToolForScrollback(tool)) continue
          if (this.committedToolIds.has(tool.id) || seen.has(tool.id)) continue
          seen.add(tool.id)
          settled.push(tool)
        }
        if (settled.length === 0) return
        const firstId = settled[0]!.id
        const compositeGroupKey = `${commit.turnId ?? 0}:${commit.partId ?? firstId}`
        if (this.committedGroupIds.has(compositeGroupKey)) return
        this.committedGroupIds.add(compositeGroupKey)
        for (const tool of settled) {
          this.committedToolIds.add(tool.id)
        }
        await this.commitOneShotSurface("tool-group", (surface) => {
          const toolCtx = this.defaultToolRenderContext(surface.width)
          const rc = surface.renderContext as unknown as CliRenderer
          const container = new BoxRenderable(surface.renderContext, {
            width: "100%",
            flexDirection: "column"
          })
          let added = 0
          const appendSingleCall = (call: ToolRenderInput): void => {
            const plan = sanitizePlanForScrollback(renderToolCall(call, toolCtx), this.theme)
            const node = createToolCallRenderable(rc, plan, this.theme, {
              suppressDecorativeBg: true
            })
            if (node) {
              container.add(node)
              added += 1
            }
          }

          if (toolCtx.verbose) {
            for (const call of settled) {
              appendSingleCall(call)
            }
            return added > 0 ? container : undefined
          }

          const turnKey = commit.turnId !== undefined ? String(commit.turnId) : undefined
          const coalescedItems = coalesceAdjacentFileEdits(settled, toolCtx.cwd, turnKey)
          let pendingCalls: Array<ToolRenderInput> = []
          const flushPendingCalls = (): void => {
            if (pendingCalls.length === 0) return
            const slice = pendingCalls
            pendingCalls = []
            if (commit.collapseReadBursts === false) {
              for (const call of slice) {
                appendSingleCall(call)
              }
              return
            }
            const segments = partitionSettledToolRuns(slice, {
              ...(turnKey !== undefined ? { turnId: turnKey } : {})
            })
            for (const seg of segments) {
              if (seg.kind === "read-search-burst") {
                const group = new CollapsedReadSearchGroup({ id: seg.groupId })
                for (const call of seg.calls) group.addCall(call)
                container.add(
                  createCollapsedReadSearchGroupRenderable(rc, group, toolCtx, {
                    suppressDecorativeBg: true
                  })
                )
                group.dispose()
                added += 1
              } else if (seg.kind === "settled-run") {
                container.add(
                  createSettledToolRunRenderable(rc, seg, toolCtx, {
                    suppressDecorativeBg: true
                  })
                )
                added += 1
              } else {
                appendSingleCall(seg.call)
              }
            }
          }

          for (const item of coalescedItems) {
            if (item.kind === "coalesced-edit") {
              flushPendingCalls()
              const plan = sanitizePlanForScrollback(
                renderCoalescedEditGroup(item.group, toolCtx),
                this.theme
              )
              const node = createToolCallRenderable(rc, plan, this.theme, {
                suppressDecorativeBg: true
              })
              if (node) {
                container.add(node)
                added += 1
              }
            } else {
              pendingCalls.push(item.call)
            }
          }
          flushPendingCalls()

          return added > 0 ? container : undefined
        })
        return
      }

      case "diff-block": {
        if (commit.lines.length === 0) return
        await this.commitOneShotSurface("diff-block", (surface) =>
          createDiffBlockRenderable(
            surface.renderContext as unknown as CliRenderer,
            this.theme,
            commit.lines
          )
        )
        return
      }

      case "metrics": {
        if (!this.getShowTokenSpeed()) return
        await this.commitOneShotSurface("metrics", (surface) => {
          const row = new BoxRenderable(surface.renderContext, {
            width: "100%",
            height: 1,
            flexDirection: "row",
            justifyContent: "flex-end",
            paddingLeft: 1,
            paddingRight: 2
          })
          row.add(
            new TextRenderable(surface.renderContext, {
              content: formatTurnMetrics(commit.metrics),
              fg: this.theme.text.muted,
              height: 1,
              selectable: false
            })
          )
          return row
        })
        return
      }

      case "compaction": {
        await this.commitOneShotSurface("compaction", (surface) => {
          const row = new BoxRenderable(surface.renderContext, {
            width: "100%",
            height: 1,
            paddingLeft: 1,
            paddingRight: 1,
            flexDirection: "row"
          })
          const label = `─── Context compacted (${commit.marker.trigger}: ${commit.marker.beforeMessages}→${commit.marker.afterMessages} msgs, ~${commit.marker.beforeTokens.toLocaleString("en-US")}→${commit.marker.afterTokens.toLocaleString("en-US")} tok) ───`
          row.add(
            new TextRenderable(surface.renderContext, {
              content: label,
              fg: this.theme.text.muted,
              width: "100%",
              height: 1,
              truncate: true,
              selectable: false
            })
          )
          return row
        })
        return
      }

      case "welcome": {
        await this.commitOneShotSurface("welcome", (surface) =>
          commit.buildNode(surface.renderContext, surface.width)
        )
        return
      }
    }
  }

  public destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.queue.length = 0
    if (this.active) {
      const current = this.active
      this.active = undefined
      this.destroyEntryResources(current)
    }
    if (this.activeOneShotSurface && !this.activeOneShotSurface.isDestroyed) {
      this.activeOneShotSurface.destroy()
    }
    this.activeOneShotSurface = undefined
    this.releasePendingStyles()
  }
}

type RenderableLike = BoxRenderable | TextRenderable | CodeRenderable | MarkdownRenderable
