/**
 * `CollapsedReadSearchGroup` (700ms debounced active target + `Ctrl+O` expansion),
 * burst partitioning, and OpenTUI renderable builders.
 */
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  dim,
  fg,
  link,
  type CliRenderer,
  type TextChunk
} from "@opentui/core"
import { createDiffBlockRenderable } from "../diff.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import type { PsionicThemeTokens } from "../theme.ts"
import { defaultToolRendererRegistry, type ToolRendererRegistry } from "./registry.ts"
import {
  READ_SEARCH_TARGET_DEBOUNCE_MS,
  normalizeToolName,
  parseToolArgsObject,
  readStringArg,
  resolveBadgeColor,
  resolveEffectiveVisualState,
  resolveToneColor,
  resolveToolDotColor,
  truncateText,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan,
  type ToolVisualState
} from "./renderShared.ts"

export type ReadSearchBurstCategory = "read" | "search" | "list" | "lsp"

export function getReadSearchBurstCategory(rawName: string): ReadSearchBurstCategory | undefined {
  const lower = normalizeToolName(rawName)
  if (lower === "read" || lower === "read_file" || lower === "read_pdf") return "read"
  if (lower === "glob" || lower === "grep" || lower === "search") return "search"
  if (lower === "list" || lower === "ls") return "list"
  if (lower === "lsp" || lower.startsWith("lsp_")) return "lsp"
  if (lower === "get_dynamic_tools" || lower === "tool_search") return "search"
  return undefined
}

export function isReadSearchBurstTool(rawName: string): boolean {
  return getReadSearchBurstCategory(rawName) !== undefined
}

export interface CollapsedReadSearchGroupOptions {
  readonly id?: string | undefined
  /** Debounce window before switching the active target sub-line (default: 700ms). */
  readonly debounceMs?: number | undefined
  readonly registry?: ToolRendererRegistry | undefined
  readonly onChange?: (() => void) | undefined
  readonly now?: (() => number) | undefined
  readonly setTimer?: ((fn: () => void, ms: number) => unknown) | undefined
  readonly clearTimer?: ((handle: unknown) => void) | undefined
}

export interface CollapsedReadSearchRenderPlan {
  readonly groupId: string
  readonly expanded: boolean
  readonly isActive: boolean
  readonly dotColor: string
  readonly summaryText: string
  readonly activeTarget?: string | undefined
  readonly hasErrors: boolean
  readonly counts: {
    readonly reads: number
    readonly searches: number
    readonly lists: number
    readonly lspOps: number
    readonly total: number
  }
  /** Populated with full per-tool plans when `ctx.verbose === true`. */
  readonly expandedPlans: ReadonlyArray<ToolRenderPlan>
  readonly estimatedLines: number
}

function extractTargetHint(input: ToolRenderInput): string | undefined {
  const args = parseToolArgsObject(input)
  const file =
    input.readInfo?.filePath ??
    input.lspInfo?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path", "pattern", "query"])
  if (file) return truncateText(file, 80)
  if (input.summary && input.summary.trim().length > 0) {
    return truncateText(input.summary.trim(), 80)
  }
  return undefined
}

/**
 * Coalesces consecutive bursts of read/search calls (`Read`, `Glob`, `Grep`, `List`, `LSP`,
 * `get_dynamic_tools`) into one crisp live-updating summary row with a 700ms debounced
 * active target sub-line, expanding into full individual tool renderers on `Ctrl+O`.
 */
export class CollapsedReadSearchGroup {
  readonly id: string
  private readonly debounceMs: number
  private readonly registry: ToolRendererRegistry
  private readonly onChange?: (() => void) | undefined
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown
  private readonly clearTimerFn: (handle: unknown) => void

  private readonly calls: Array<ToolRenderInput> = []
  private readonly indexById = new Map<string, number>()
  private debouncedTarget: string | undefined
  private pendingTarget: string | undefined
  private debounceTimer: unknown
  private disposed = false

  constructor(options: CollapsedReadSearchGroupOptions = {}) {
    this.id = options.id ?? "read-search-group"
    this.debounceMs = Math.max(0, Math.floor(options.debounceMs ?? READ_SEARCH_TARGET_DEBOUNCE_MS))
    this.registry = options.registry ?? defaultToolRendererRegistry
    this.onChange = options.onChange
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimerFn =
      options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== undefined) {
      this.clearTimerFn(this.debounceTimer)
      this.debounceTimer = undefined
    }
  }

  private scheduleTargetDebounce(target: string | undefined): void {
    if (this.disposed) return
    if (!target || target.trim().length === 0) return
    if (target === this.debouncedTarget && this.debounceTimer === undefined) return
    this.pendingTarget = target
    this.clearDebounceTimer()
    if (this.debounceMs === 0) {
      this.debouncedTarget = target
      this.pendingTarget = undefined
      this.onChange?.()
      return
    }
    this.debounceTimer = this.setTimerFn(() => {
      this.debounceTimer = undefined
      if (this.disposed) return
      if (!this.isActive()) {
        this.pendingTarget = undefined
        this.debouncedTarget = undefined
        return
      }
      this.debouncedTarget = this.pendingTarget
      this.pendingTarget = undefined
      this.onChange?.()
    }, this.debounceMs)
  }

  canAccept(rawName: string): boolean {
    return isReadSearchBurstTool(rawName)
  }

  addCall(input: ToolRenderInput): boolean {
    if (!this.canAccept(input.name)) return false
    const existingIdx = this.indexById.get(input.id)
    if (existingIdx !== undefined) {
      this.calls[existingIdx] = input
    } else {
      this.indexById.set(input.id, this.calls.length)
      this.calls.push(input)
    }
    if (this.isCallActive(input)) {
      this.scheduleTargetDebounce(extractTargetHint(input))
    } else if (!this.isActive()) {
      this.clearDebounceTimer()
      this.pendingTarget = undefined
      this.debouncedTarget = undefined
    }
    this.onChange?.()
    return true
  }

  updateCall(id: string, patch: Partial<ToolRenderInput>): boolean {
    const idx = this.indexById.get(id)
    if (idx === undefined) return false
    const merged: ToolRenderInput = { ...this.calls[idx]!, ...patch, id }
    this.calls[idx] = merged
    if (this.isCallActive(merged)) {
      this.scheduleTargetDebounce(extractTargetHint(merged))
    } else if (!this.isActive()) {
      this.clearDebounceTimer()
      this.pendingTarget = undefined
      this.debouncedTarget = undefined
    }
    this.onChange?.()
    return true
  }

  completeCall(
    id: string,
    result: Partial<
      Pick<
        ToolRenderInput,
        | "state"
        | "outcome"
        | "preview"
        | "fullOutput"
        | "stderr"
        | "durationMs"
        | "totalLines"
        | "readInfo"
        | "lspInfo"
      >
    >
  ): boolean {
    return this.updateCall(id, {
      ...result,
      state: result.state ?? (result.outcome === "error" ? "error" : "success")
    })
  }

  private isCallActive(call: ToolRenderInput): boolean {
    return (
      call.state === "running" ||
      call.state === "queued" ||
      call.state === "awaiting-approval"
    )
  }

  isActive(): boolean {
    return this.calls.some((c) => this.isCallActive(c))
  }

  getCalls(): ReadonlyArray<ToolRenderInput> {
    return this.calls
  }

  getDebouncedTarget(): string | undefined {
    return this.debouncedTarget
  }

  getCounts(): CollapsedReadSearchRenderPlan["counts"] {
    let reads = 0
    let searches = 0
    let lists = 0
    let lspOps = 0
    for (const call of this.calls) {
      const cat = getReadSearchBurstCategory(call.name)
      if (cat === "read") reads += 1
      else if (cat === "search") searches += 1
      else if (cat === "list") lists += 1
      else if (cat === "lsp") lspOps += 1
    }
    return { reads, searches, lists, lspOps, total: this.calls.length }
  }

  buildSummaryText(active: boolean): string {
    const counts = this.getCounts()
    const parts: Array<string> = []
    if (counts.reads > 0) {
      const verb = active ? "Reading" : "Read"
      parts.push(`${verb} ${counts.reads} ${counts.reads === 1 ? "file" : "files"}`)
    }
    if (counts.searches > 0) {
      const verb = active ? "searching" : "searched"
      const phrase = `${verb} ${counts.searches} ${counts.searches === 1 ? "pattern" : "patterns"}`
      parts.push(parts.length === 0 ? phrase[0]!.toUpperCase() + phrase.slice(1) : phrase)
    }
    if (counts.lists > 0) {
      const verb = active ? "listing" : "listed"
      const phrase = `${verb} ${counts.lists} ${counts.lists === 1 ? "directory" : "directories"}`
      parts.push(parts.length === 0 ? phrase[0]!.toUpperCase() + phrase.slice(1) : phrase)
    }
    if (counts.lspOps > 0) {
      const verb = active ? "inspecting" : "inspected"
      const phrase = `${verb} ${counts.lspOps} ${counts.lspOps === 1 ? "symbol" : "symbols"}`
      parts.push(parts.length === 0 ? phrase[0]!.toUpperCase() + phrase.slice(1) : phrase)
    }
    if (parts.length === 0) {
      return active ? "Exploring…" : "Explored workspace"
    }
    const joined = parts.join(", ")
    return active ? `${joined}…` : `${joined} (ctrl+o to expand)`
  }

  buildRenderPlan(ctx: ToolRenderContext): CollapsedReadSearchRenderPlan {
    const active = this.isActive()
    const counts = this.getCounts()
    const hasErrors = this.calls.some(
      (c) =>
        resolveEffectiveVisualState(c.state, c.outcome) === "error" ||
        resolveEffectiveVisualState(c.state, c.outcome) === "warning"
    )

    if (ctx.verbose) {
      const expandedPlans = this.calls.map((call) => this.registry.render(call, ctx))
      const estimatedLines = expandedPlans.reduce((sum, p) => sum + p.estimatedLines, 0)
      return {
        groupId: this.id,
        expanded: true,
        isActive: active,
        dotColor: resolveToolDotColor(
          active ? "running" : hasErrors ? "warning" : "success",
          ctx.theme,
          { blinkOn: ctx.blinkOn, prefersReducedMotion: ctx.prefersReducedMotion }
        ),
        summaryText: this.buildSummaryText(active),
        ...(active && this.debouncedTarget ? { activeTarget: this.debouncedTarget } : {}),
        hasErrors,
        counts,
        expandedPlans,
        estimatedLines: Math.max(1, estimatedLines)
      }
    }

    const summaryText = this.buildSummaryText(active)
    const activeTarget = active ? this.debouncedTarget : undefined
    const dotState: ToolVisualState = active ? "running" : hasErrors ? "warning" : "success"

    return {
      groupId: this.id,
      expanded: false,
      isActive: active,
      dotColor: resolveToolDotColor(dotState, ctx.theme, {
        blinkOn: ctx.blinkOn,
        prefersReducedMotion: ctx.prefersReducedMotion
      }),
      summaryText,
      ...(activeTarget !== undefined ? { activeTarget } : {}),
      hasErrors,
      counts,
      expandedPlans: [],
      estimatedLines: activeTarget ? 2 : 1
    }
  }

  dispose(): void {
    this.disposed = true
    this.clearDebounceTimer()
    this.pendingTarget = undefined
    this.debouncedTarget = undefined
  }
}

export type PartitionedToolSegment =
  | { readonly kind: "single"; readonly call: ToolRenderInput }
  | { readonly kind: "read-search-burst"; readonly calls: ReadonlyArray<ToolRenderInput> }

/**
 * Partition an ordered list of tool calls into standalone calls and collapsed
 * consecutive read/search bursts (`>= minBurstSize`, default 2).
 */
export function partitionToolCallsWithBursts(
  calls: ReadonlyArray<ToolRenderInput>,
  minBurstSize: number = 2
): ReadonlyArray<PartitionedToolSegment> {
  const segments: Array<PartitionedToolSegment> = []
  let buffer: Array<ToolRenderInput> = []

  const flush = (): void => {
    if (buffer.length === 0) return
    if (buffer.length >= Math.max(2, minBurstSize)) {
      segments.push({ kind: "read-search-burst", calls: buffer })
    } else {
      for (const item of buffer) {
        segments.push({ kind: "single", call: item })
      }
    }
    buffer = []
  }

  for (const call of calls) {
    if (isReadSearchBurstTool(call.name)) {
      buffer.push(call)
    } else {
      flush()
      segments.push({ kind: "single", call })
    }
  }
  flush()
  return segments
}

// ---------------------------------------------------------------------------
// OpenTUI Renderable Builders (`selectable: false` Gutters + Links)
// ---------------------------------------------------------------------------

export interface CreateToolCallRenderableOptions {
  readonly onToggleExpand?: (() => void) | undefined
  readonly isExpanded?: boolean | undefined
}

/**
 * Build a complete OpenTUI `BoxRenderable` for any `ToolRenderPlan`.
 * Returns `undefined` when `plan.silent === true` (e.g. `todowrite`/`get_dynamic_tools` at rest).
 */
export function createToolCallRenderable(
  renderer: CliRenderer,
  plan: ToolRenderPlan,
  theme: PsionicThemeTokens,
  options?: CreateToolCallRenderableOptions
): BoxRenderable | undefined {
  if (plan.silent) return undefined

  const canClickExpand = Boolean(options?.onToggleExpand && plan.truncatedLineCount > 0)
  const canClickCollapse = Boolean(options?.onToggleExpand && options?.isExpanded)

  const root = new BoxRenderable(renderer, {
    id: `psionic-tool-${plan.toolId}`,
    width: "100%",
    flexDirection: "column",
    flexShrink: 0,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (canClickExpand) {
    root.onMouseDown = (event) => {
      if (event && typeof event.button === "number" && event.button !== 0) return
      options?.onToggleExpand?.()
    }
  }

  // Row 1: `● ` (selectable: false) + bold friendly name + `(args)` + optional badge
  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "row",
    flexShrink: 0,
    alignItems: "flex-start"
  })
  if (canClickCollapse && !canClickExpand) {
    headerRow.onMouseDown = (event) => {
      if (event && typeof event.button === "number" && event.button !== 0) return
      options?.onToggleExpand?.()
    }
  }
  headerRow.add(
    new TextRenderable(renderer, {
      content: `${PSIONIC_GLYPHS.bullet} `,
      fg: plan.dotColor,
      width: 2,
      flexShrink: 0,
      height: 1,
      selectable: false
    })
  )

  const headerChunks: Array<TextChunk> = [bold(fg(theme.text.primary)(plan.displayName))]
  if (plan.argSummary.length > 0) {
    headerChunks.push(fg(theme.text.muted)("("))
    const argChunk = fg(theme.text.secondary)(plan.argSummary)
    headerChunks.push(plan.headerLinkUrl ? link(plan.headerLinkUrl)(argChunk) : argChunk)
    headerChunks.push(fg(theme.text.muted)(")"))
  }
  if (plan.badge) {
    const badgeColor = resolveBadgeColor(plan.badge.tone, theme)
    headerChunks.push(fg(theme.text.subtle)("  "))
    headerChunks.push(bold(fg(badgeColor)(`[${plan.badge.label}]`)))
  }

  headerRow.add(
    new TextRenderable(renderer, {
      content: new StyledText(headerChunks),
      flexGrow: 1,
      wrapMode: "word",
      selectable: true
    })
  )
  root.add(headerRow)

  const appendLineRow = (line: ToolRenderLine): void => {
    const row = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "row",
      flexShrink: 0,
      alignItems: "flex-start"
    })
    row.add(
      new TextRenderable(renderer, {
        content: line.gutter,
        fg: theme.text.subtle,
        width: line.gutter.length,
        flexShrink: 0,
        selectable: false
      })
    )
    const color = resolveToneColor(line.tone, theme)
    const content =
      line.styled ??
      (line.linkUrl
        ? new StyledText([link(line.linkUrl)(fg(color)(line.text))])
        : line.isTruncationHint
          ? new StyledText([dim(fg(color)(line.text))])
          : line.text)

    row.add(
      new TextRenderable(renderer, {
        content,
        ...(typeof content === "string" ? { fg: color } : {}),
        flexGrow: 1,
        wrapMode: "word",
        selectable: !line.isTruncationHint
      })
    )
    root.add(row)
  }

  const hasDiffBlock = Boolean(plan.inlineDiff && plan.inlineDiff.lines.length > 0)

  // Detail lines (`  └  `, `  ├─ `, `  └─ `, `     `) with `selectable: false` gutters
  for (const line of plan.lines) {
    if (hasDiffBlock && line.isTruncationHint) continue
    appendLineRow(line)
  }

  // Inline Myers diff block (Edit / Write overwrite)
  if (plan.inlineDiff && plan.inlineDiff.lines.length > 0) {
    root.add(
      createDiffBlockRenderable(renderer, theme, plan.inlineDiff.lines, {
        indentLeft: 5,
        showLineNumbers: true,
        showSummary: false,
        filePath: plan.inlineDiff.filePath,
        language: plan.inlineDiff.language
      })
    )
    for (const line of plan.lines) {
      if (line.isTruncationHint) {
        appendLineRow(line)
      }
    }
  }

  return root
}

/**
 * Build an OpenTUI `BoxRenderable` for a `CollapsedReadSearchGroup` (either 1–2 collapsed
 * lines or all expanded per-tool cards when `ctx.verbose === true`).
 */
export function createCollapsedReadSearchGroupRenderable(
  renderer: CliRenderer,
  group: CollapsedReadSearchGroup,
  ctx: ToolRenderContext
): BoxRenderable {
  const plan = group.buildRenderPlan(ctx)
  const container = new BoxRenderable(renderer, {
    id: `psionic-burst-${plan.groupId}`,
    width: "100%",
    flexDirection: "column"
  })

  if (plan.expanded) {
    for (const childPlan of plan.expandedPlans) {
      const childNode = createToolCallRenderable(renderer, childPlan, ctx.theme)
      if (childNode) {
        container.add(childNode)
      }
    }
    return container
  }

  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
    paddingLeft: 1,
    paddingRight: 1
  })
  headerRow.add(
    new TextRenderable(renderer, {
      content: plan.isActive ? `${PSIONIC_GLYPHS.bullet} ` : "  ",
      fg: plan.dotColor,
      width: 2,
      flexShrink: 0,
      height: 1,
      selectable: false
    })
  )
  headerRow.add(
    new TextRenderable(renderer, {
      content: plan.summaryText,
      fg: plan.isActive
        ? ctx.theme.text.primary
        : plan.hasErrors
          ? ctx.theme.feedback.warning
          : ctx.theme.text.muted,
      flexGrow: 1,
      wrapMode: "word",
      selectable: true
    })
  )
  container.add(headerRow)

  if (plan.activeTarget) {
    const targetRow = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "row",
      alignItems: "flex-start",
      paddingLeft: 1,
      paddingRight: 1
    })
    targetRow.add(
      new TextRenderable(renderer, {
        content: PSIONIC_GLYPHS.resultConnector,
        fg: ctx.theme.text.subtle,
        width: PSIONIC_GLYPHS.resultConnector.length,
        flexShrink: 0,
        selectable: false
      })
    )
    targetRow.add(
      new TextRenderable(renderer, {
        content: plan.activeTarget,
        fg: ctx.theme.text.muted,
        flexGrow: 1,
        truncate: true,
        selectable: false
      })
    )
    container.add(targetRow)
  }

  return container
}
