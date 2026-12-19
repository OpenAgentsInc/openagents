/**
 * `CollapsedReadSearchGroup` (700ms debounced active target, `VerbGroup` preview,
 * `Ctrl+O` / per-group 3-state expansion), generalized exploratory & settled-run
 * partitioning (GB-01), drag-safe click targets & focus rail (GB-02), settled-tool
 * visual muting & 3-tier backgrounds (GB-03), ANSI span rendering (GB-05),
 * tree-sitter `Read` preview mounting (GB-06), and O(1) indicator handles (GB-08).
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
import { createDiffBlockRenderable, createReadCodePreviewRenderable } from "../diff.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import { isMonoTheme, type PsionicThemeTokens } from "../theme.ts"
import { ansiSpansToStyledText } from "./ansiSgr.ts"
import { defaultToolRendererRegistry, type ToolRendererRegistry } from "./registry.ts"
import {
  READ_SEARCH_TARGET_DEBOUNCE_MS,
  buildFileLinkUrl,
  getFriendlyToolName,
  normalizeToolName,
  parseToolArgsObject,
  readStringArg,
  resolveBadgeColor,
  resolveEffectiveExpansionMode,
  resolveEffectiveVisualState,
  resolveToneColor,
  resolveToolDotColor,
  truncateText,
  type BackgroundTier,
  type ToolCallBoxRenderable,
  type ToolExpansionMode,
  type ToolIndicatorHandle,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan,
  type ToolRenderableHandle,
  type ToolVisualState
} from "./renderShared.ts"

export type ReadSearchBurstCategory = "read" | "search" | "list" | "lsp" | "web"

export interface VerbGroupItem {
  readonly toolId: string
  readonly label: string
  readonly state: ToolVisualState
  readonly linkUrl?: string | undefined
}

export interface VerbGroupSection {
  readonly category: ReadSearchBurstCategory
  readonly heading: string
  readonly items: ReadonlyArray<VerbGroupItem>
}

export interface SettledToolRunCounts {
  readonly reads: number
  readonly searches: number
  readonly lists: number
  readonly lspOps: number
  readonly webOps: number
  readonly bashOps: number
  readonly otherOps: number
  readonly total: number
}

export type SettledToolSegment =
  | { readonly kind: "single"; readonly call: ToolRenderInput }
  | {
      readonly kind: "read-search-burst"
      readonly groupId: string
      readonly calls: ReadonlyArray<ToolRenderInput>
    }
  | {
      readonly kind: "settled-run"
      readonly groupId: string
      readonly calls: ReadonlyArray<ToolRenderInput>
      readonly counts: SettledToolRunCounts
      readonly summaryText: string
    }

const VERB_GROUP_CATEGORY_ORDER: ReadonlyArray<ReadSearchBurstCategory> = [
  "read",
  "search",
  "list",
  "lsp",
  "web"
]

const FILE_MUTATING_TOOL_NAMES = new Set<string>([
  "edit",
  "edit_file",
  "write",
  "write_file",
  "notebook_edit",
  "notebookedit",
  "multi_edit",
  "multiedit",
  "apply_patch"
])

const INTERACTIVE_OR_SUBAGENT_TOOL_NAMES = new Set<string>([
  "ask_user_question",
  "agent",
  "subagent"
])

const SILENT_AT_REST_TOOL_NAMES = new Set<string>([
  "todowrite",
  "todo_write",
  "todoread",
  "todo_read",
  "get_dynamic_tools",
  "tool_search"
])

export function getReadSearchBurstCategory(rawName: string): ReadSearchBurstCategory | undefined {
  const lower = normalizeToolName(rawName)
  if (lower === "read" || lower === "read_file" || lower === "read_pdf") return "read"
  if (lower === "glob" || lower === "grep" || lower === "search") return "search"
  if (lower === "list" || lower === "ls") return "list"
  if (lower === "lsp" || lower.startsWith("lsp_")) return "lsp"
  if (lower === "websearch" || lower === "web_search" || lower === "webfetch" || lower === "web_fetch") {
    return "web"
  }
  if (lower === "get_dynamic_tools" || lower === "tool_search") return "search"
  return undefined
}

export function isReadSearchBurstTool(rawName: string): boolean {
  return getReadSearchBurstCategory(rawName) !== undefined
}

/**
 * Deterministic stable group ID shared across live streaming bursts, static settled runs,
 * coalesced edits, and `VirtualizedTranscriptWindow` remounts.
 */
export function makeDeterministicGroupId(
  prefix: "burst" | "settled-run" | "coalesced-edit",
  firstToolCallId: string,
  turnId?: string
): string {
  const cleanTurn = turnId?.trim()
  return cleanTurn && cleanTurn.length > 0
    ? `${prefix}:${cleanTurn}:${firstToolCallId}`
    : `${prefix}:${firstToolCallId}`
}

/**
 * Hard safety gate deciding whether a tool call may be folded into a collapsed
 * `settled-run` (GB-01). Never collapses:
 * 1. Live calls (`running`, `queued`, `awaiting-approval`)
 * 2. Errors, warnings, `hook-blocked`, non-zero `exitCode`, or non-`"ok"` outcomes
 * 3. File-mutating tools (`edit`, `write`, `notebook_edit`, or any `persistedDiff`)
 * 4. Interactive / subagent / silent-at-rest tools (`ask_user_question`, `agent`,
 *    `subagent`, `agentTree`, `questionInfo`, `todowrite`/`todoread`/`get_dynamic_tools`/`tool_search`)
 */
export function isCollapsibleSettledTool(call: ToolRenderInput): boolean {
  // 1. Live calls never collapse
  if (
    call.state === "running" ||
    call.state === "queued" ||
    call.state === "awaiting-approval"
  ) {
    return false
  }

  // 2. Errors, warnings, hook-blocked, non-zero exitCode, or non-ok outcomes never collapse
  if (call.state !== "success") {
    return false
  }
  const effectiveState = resolveEffectiveVisualState(call.state, call.outcome)
  if (effectiveState !== "success") {
    return false
  }
  if (call.exitCode !== undefined && call.exitCode !== 0) {
    return false
  }
  if (call.outcome !== undefined && call.outcome !== "ok") {
    return false
  }

  const lower = normalizeToolName(call.name)

  // 3. File-mutating tools & diffs never collapse
  if (call.persistedDiff !== undefined || FILE_MUTATING_TOOL_NAMES.has(lower)) {
    return false
  }

  // 4. Interactive, subagent, and silent-at-rest tools never collapse
  if (
    call.agentTree !== undefined ||
    call.questionInfo !== undefined ||
    INTERACTIVE_OR_SUBAGENT_TOOL_NAMES.has(lower) ||
    SILENT_AT_REST_TOOL_NAMES.has(lower)
  ) {
    return false
  }

  return true
}

function isHttpUrl(value: string | undefined): value is string {
  return value !== undefined && /^https?:\/\//i.test(value.trim())
}

function extractTargetHint(input: ToolRenderInput): string | undefined {
  const args = parseToolArgsObject(input)
  const target =
    input.readInfo?.filePath ??
    input.lspInfo?.filePath ??
    input.webFetchInfo?.url ??
    input.webSearchInfo?.query ??
    readStringArg(args, ["filePath", "file_path", "path", "pattern", "query", "url", "uri", "q"])
  if (target) return truncateText(target, 80)
  if (input.summary && input.summary.trim().length > 0) {
    return truncateText(input.summary.trim(), 80)
  }
  return undefined
}

function extractTargetLabelAndLink(
  input: ToolRenderInput,
  ctx: Pick<ToolRenderContext, "cwd" | "enableLinks">
): { readonly label: string; readonly linkUrl?: string | undefined } {
  const args = parseToolArgsObject(input)
  const linksEnabled = ctx.enableLinks !== false
  const cat = getReadSearchBurstCategory(input.name)
  const lower = normalizeToolName(input.name)

  if (cat === "read") {
    const filePath =
      input.readInfo?.filePath ?? readStringArg(args, ["filePath", "file_path", "path"])
    const label = truncateText(filePath ?? input.summary?.trim() ?? getFriendlyToolName(input.name), 80)
    const linkUrl = linksEnabled && filePath ? buildFileLinkUrl(filePath, ctx.cwd) : undefined
    return { label, ...(linkUrl ? { linkUrl } : {}) }
  }

  if (cat === "lsp") {
    const filePath =
      input.lspInfo?.filePath ?? readStringArg(args, ["filePath", "file_path", "path"])
    const symbol = input.lspInfo?.symbol ?? readStringArg(args, ["symbol", "query"])
    const op = input.lspInfo?.operation ?? readStringArg(args, ["operation"])
    const parts = [op, symbol, filePath].filter((p): p is string => Boolean(p && p.trim().length > 0))
    const label = truncateText(parts.join(" · ") || input.summary?.trim() || "LSP", 80)
    const linkUrl = linksEnabled && filePath ? buildFileLinkUrl(filePath, ctx.cwd) : undefined
    return { label, ...(linkUrl ? { linkUrl } : {}) }
  }

  if (cat === "list") {
    const listPath = readStringArg(args, ["path", "dir", "filePath", "file_path"])
    const label = truncateText(listPath ?? input.summary?.trim() ?? ".", 80)
    const linkUrl = linksEnabled && listPath ? buildFileLinkUrl(listPath, ctx.cwd) : undefined
    return { label, ...(linkUrl ? { linkUrl } : {}) }
  }

  if (cat === "search") {
    const pattern = readStringArg(args, ["pattern", "query", "q"])
    const searchPath = readStringArg(args, ["path", "filePath", "file_path", "dir"])
    const combined =
      pattern && searchPath ? `${pattern} · ${searchPath}` : pattern ?? searchPath ?? input.summary?.trim()
    const label = truncateText(combined ?? getFriendlyToolName(input.name), 80)
    const linkUrl = linksEnabled && searchPath ? buildFileLinkUrl(searchPath, ctx.cwd) : undefined
    return { label, ...(linkUrl ? { linkUrl } : {}) }
  }

  if (cat === "web") {
    if (lower === "webfetch" || lower === "web_fetch") {
      const url = input.webFetchInfo?.url ?? readStringArg(args, ["url", "uri"])
      const label = truncateText(url ?? input.summary?.trim() ?? "WebFetch", 80)
      const linkUrl = linksEnabled && isHttpUrl(url) ? url.trim() : undefined
      return { label, ...(linkUrl ? { linkUrl } : {}) }
    }
    const query = input.webSearchInfo?.query ?? readStringArg(args, ["query", "q"])
    const candidateUrl =
      readStringArg(args, ["url", "uri"]) ?? input.webSearchInfo?.results?.[0]?.url
    const label = truncateText(query ?? candidateUrl ?? input.summary?.trim() ?? "WebSearch", 80)
    const linkUrl = linksEnabled && isHttpUrl(candidateUrl) ? candidateUrl.trim() : undefined
    return { label, ...(linkUrl ? { linkUrl } : {}) }
  }

  if (lower === "bash" || lower === "shell" || lower === "run_command") {
    const desc = readStringArg(args, ["description", "desc"])
    const cmd = readStringArg(args, ["command", "cmd"])
    const raw = desc ?? cmd ?? input.summary?.trim() ?? ""
    const flattened = raw.replace(/\s+/g, " ").trim()
    return { label: truncateText(flattened || "Bash", 80) }
  }

  const filePath = readStringArg(args, ["filePath", "file_path", "path"])
  const url = readStringArg(args, ["url", "uri"])
  const fallback =
    filePath ??
    url ??
    readStringArg(args, ["query", "pattern", "command"]) ??
    input.summary?.trim() ??
    getFriendlyToolName(input.name)
  const linkUrl = linksEnabled
    ? isHttpUrl(url)
      ? url.trim()
      : filePath
        ? buildFileLinkUrl(filePath, ctx.cwd)
        : undefined
    : undefined
  return {
    label: truncateText(fallback, 80),
    ...(linkUrl ? { linkUrl } : {})
  }
}

function formatVerbGroupHeading(category: ReadSearchBurstCategory, count: number): string {
  switch (category) {
    case "read":
      return `Read (${count})`
    case "search":
      return `Search (${count})`
    case "list":
      return `List (${count})`
    case "lsp":
      return `LSP (${count})`
    case "web":
      return `Web (${count})`
  }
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
  readonly expansionMode: ToolExpansionMode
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
    readonly webOps: number
    readonly total: number
  }
  /** Populated with verb-grouped sections when `expansionMode === "preview"`. */
  readonly verbGroups: ReadonlyArray<VerbGroupSection>
  /** Populated with full per-tool plans when `expansionMode === "expanded"` (or `ctx.verbose === true`). */
  readonly expandedPlans: ReadonlyArray<ToolRenderPlan>
  readonly estimatedLines: number
}

/**
 * Coalesces consecutive bursts of exploratory calls (`Read`, `Glob`, `Grep`, `List`, `LSP`,
 * `WebSearch`, `WebFetch`, `get_dynamic_tools`) into one crisp live-updating summary row with
 * a 700ms debounced active target sub-line, intermediate `VerbGroup` preview, and full
 * expansion into individual tool renderers on `Ctrl+O` or per-group toggle.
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
        | "webFetchInfo"
        | "webSearchInfo"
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
    let webOps = 0
    for (const call of this.calls) {
      const cat = getReadSearchBurstCategory(call.name)
      if (cat === "read") reads += 1
      else if (cat === "search") searches += 1
      else if (cat === "list") lists += 1
      else if (cat === "lsp") lspOps += 1
      else if (cat === "web") webOps += 1
    }
    return { reads, searches, lists, lspOps, webOps, total: this.calls.length }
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
    if (counts.webOps > 0) {
      let webFetches = 0
      let webSearches = 0
      for (const call of this.calls) {
        const lower = normalizeToolName(call.name)
        if (lower === "webfetch" || lower === "web_fetch") webFetches += 1
        else if (lower === "websearch" || lower === "web_search") webSearches += 1
      }
      if (webFetches > 0) {
        const verb = active ? "fetching" : "fetched"
        const phrase = `${verb} ${webFetches} ${webFetches === 1 ? "page" : "pages"}`
        parts.push(parts.length === 0 ? phrase[0]!.toUpperCase() + phrase.slice(1) : phrase)
      }
      if (webSearches > 0) {
        const verb = active ? "searching" : "searched"
        const phrase = `${verb} web (${webSearches})`
        parts.push(parts.length === 0 ? phrase[0]!.toUpperCase() + phrase.slice(1) : phrase)
      }
    }
    if (parts.length === 0) {
      return active ? "Exploring…" : "Explored workspace"
    }
    const joined = parts.join(", ")
    return active ? `${joined}…` : `${joined} (ctrl+o to expand)`
  }

  private buildVerbGroups(ctx: ToolRenderContext): ReadonlyArray<VerbGroupSection> {
    const buckets = new Map<ReadSearchBurstCategory, Array<VerbGroupItem>>()
    for (const call of this.calls) {
      const cat = getReadSearchBurstCategory(call.name)
      if (!cat) continue
      const { label, linkUrl } = extractTargetLabelAndLink(call, ctx)
      const item: VerbGroupItem = {
        toolId: call.id,
        label,
        state: resolveEffectiveVisualState(call.state, call.outcome),
        ...(linkUrl ? { linkUrl } : {})
      }
      const list = buckets.get(cat)
      if (list) {
        list.push(item)
      } else {
        buckets.set(cat, [item])
      }
    }

    const sections: Array<VerbGroupSection> = []
    for (const category of VERB_GROUP_CATEGORY_ORDER) {
      const items = buckets.get(category)
      if (items && items.length > 0) {
        sections.push({
          category,
          heading: formatVerbGroupHeading(category, items.length),
          items
        })
      }
    }
    return sections
  }

  buildRenderPlan(ctx: ToolRenderContext): CollapsedReadSearchRenderPlan {
    const active = this.isActive()
    const counts = this.getCounts()
    const expansionMode = resolveEffectiveExpansionMode(ctx)
    const hasErrors = this.calls.some(
      (c) =>
        resolveEffectiveVisualState(c.state, c.outcome) === "error" ||
        resolveEffectiveVisualState(c.state, c.outcome) === "warning"
    )
    const dotState: ToolVisualState = active ? "running" : hasErrors ? "warning" : "success"
    const dotColor = resolveToolDotColor(dotState, ctx.theme, {
      blinkOn: ctx.blinkOn,
      prefersReducedMotion: ctx.prefersReducedMotion
    })
    const summaryText = this.buildSummaryText(active)
    const activeTarget = active ? this.debouncedTarget : undefined

    if (expansionMode === "expanded") {
      const expandedCtx: ToolRenderContext = {
        ...ctx,
        expansionMode: "expanded",
        verbose: true
      }
      const expandedPlans = this.calls.map((call) => this.registry.render(call, expandedCtx))
      const estimatedLines = expandedPlans.reduce((sum, p) => sum + p.estimatedLines, 0)
      return {
        groupId: this.id,
        expanded: true,
        expansionMode,
        isActive: active,
        dotColor,
        summaryText,
        ...(activeTarget !== undefined ? { activeTarget } : {}),
        hasErrors,
        counts,
        verbGroups: [],
        expandedPlans,
        estimatedLines: Math.max(1, estimatedLines)
      }
    }

    if (expansionMode === "preview") {
      const verbGroups = this.buildVerbGroups(ctx)
      const verbLines = verbGroups.reduce((sum, sec) => sum + 1 + sec.items.length, 0)
      return {
        groupId: this.id,
        expanded: false,
        expansionMode,
        isActive: active,
        dotColor,
        summaryText,
        ...(activeTarget !== undefined ? { activeTarget } : {}),
        hasErrors,
        counts,
        verbGroups,
        expandedPlans: [],
        estimatedLines: 1 + (activeTarget ? 1 : 0) + verbLines
      }
    }

    return {
      groupId: this.id,
      expanded: false,
      expansionMode,
      isActive: active,
      dotColor,
      summaryText,
      ...(activeTarget !== undefined ? { activeTarget } : {}),
      hasErrors,
      counts,
      verbGroups: [],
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
 * consecutive exploratory bursts (`>= minBurstSize`, default 2).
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

function computeSettledRunCounts(calls: ReadonlyArray<ToolRenderInput>): SettledToolRunCounts {
  let reads = 0
  let searches = 0
  let lists = 0
  let lspOps = 0
  let webOps = 0
  let bashOps = 0
  let otherOps = 0

  for (const call of calls) {
    const cat = getReadSearchBurstCategory(call.name)
    if (cat === "read") {
      reads += 1
    } else if (cat === "search") {
      searches += 1
    } else if (cat === "list") {
      lists += 1
    } else if (cat === "lsp") {
      lspOps += 1
    } else if (cat === "web") {
      webOps += 1
    } else {
      const lower = normalizeToolName(call.name)
      if (lower === "bash" || lower === "shell" || lower === "run_command") {
        bashOps += 1
      } else {
        otherOps += 1
      }
    }
  }

  return {
    reads,
    searches,
    lists,
    lspOps,
    webOps,
    bashOps,
    otherOps,
    total: calls.length
  }
}

function formatSettledRunSummary(counts: SettledToolRunCounts): string {
  const parts: Array<string> = []
  if (counts.reads > 0) parts.push(`${counts.reads} ${counts.reads === 1 ? "read" : "reads"}`)
  if (counts.searches > 0) {
    parts.push(`${counts.searches} ${counts.searches === 1 ? "search" : "searches"}`)
  }
  if (counts.lists > 0) parts.push(`${counts.lists} ${counts.lists === 1 ? "list" : "lists"}`)
  if (counts.lspOps > 0) parts.push(`${counts.lspOps} lsp`)
  if (counts.webOps > 0) parts.push(`${counts.webOps} web`)
  if (counts.bashOps > 0) parts.push(`${counts.bashOps} bash`)
  if (counts.otherOps > 0) parts.push(`${counts.otherOps} other`)

  const prefix = `Ran ${counts.total} ${counts.total === 1 ? "tool" : "tools"}`
  return parts.length > 0
    ? `${prefix} · ${parts.join(", ")} (click or ctrl+o)`
    : `${prefix} (click or ctrl+o)`
}

/**
 * Outer settled-run partitioner (GB-01):
 * - Scans `calls` for contiguous runs satisfying `isCollapsibleSettledTool(call)`.
 * - Pure exploratory runs (`>= minBurstSize`, default 2) emit `"read-search-burst"`.
 * - Mixed safe settled runs (`>= minRunSize`, default 4) emit `"settled-run"`.
 * - Shorter mixed safe runs (`< minRunSize`) delegate to `partitionToolCallsWithBursts`.
 * - Any live, errored, warning, mutating, interactive, subagent, or silent-at-rest call
 *   immediately breaks the run and emits `{ kind: "single", call }`.
 */
export function partitionSettledToolRuns(
  calls: ReadonlyArray<ToolRenderInput>,
  options?: {
    readonly minRunSize?: number | undefined
    readonly minBurstSize?: number | undefined
    readonly turnId?: string | undefined
  }
): ReadonlyArray<SettledToolSegment> {
  const minRunSize = Math.max(2, Math.floor(options?.minRunSize ?? 4))
  const minBurstSize = Math.max(2, Math.floor(options?.minBurstSize ?? 2))
  const turnId = options?.turnId

  const segments: Array<SettledToolSegment> = []
  let run: Array<ToolRenderInput> = []

  const flushRun = (): void => {
    if (run.length === 0) return
    const allExploratory = run.every((c) => isReadSearchBurstTool(c.name))
    if (allExploratory) {
      if (run.length >= minBurstSize) {
        segments.push({
          kind: "read-search-burst",
          groupId: makeDeterministicGroupId("burst", run[0]!.id, turnId),
          calls: run
        })
      } else {
        for (const call of run) {
          segments.push({ kind: "single", call })
        }
      }
    } else if (run.length >= minRunSize) {
      const counts = computeSettledRunCounts(run)
      segments.push({
        kind: "settled-run",
        groupId: makeDeterministicGroupId("settled-run", run[0]!.id, turnId),
        calls: run,
        counts,
        summaryText: formatSettledRunSummary(counts)
      })
    } else {
      const subSegments = partitionToolCallsWithBursts(run, minBurstSize)
      for (const sub of subSegments) {
        if (sub.kind === "read-search-burst") {
          segments.push({
            kind: "read-search-burst",
            groupId: makeDeterministicGroupId("burst", sub.calls[0]!.id, turnId),
            calls: sub.calls
          })
        } else {
          segments.push({ kind: "single", call: sub.call })
        }
      }
    }
    run = []
  }

  for (const call of calls) {
    if (isCollapsibleSettledTool(call)) {
      run.push(call)
    } else {
      flushRun()
      segments.push({ kind: "single", call })
    }
  }
  flushRun()
  return segments
}

// ---------------------------------------------------------------------------
// OpenTUI Renderable Builders (`selectable: false` Gutters, Muting, Focus & O(1) Handles)
// ---------------------------------------------------------------------------

export interface CreateToolCallRenderableOptions {
  readonly onToggleExpand?: (() => void) | undefined
  readonly isExpanded?: boolean | undefined
  readonly expansionMode?: ToolExpansionMode | undefined
  readonly isFocused?: boolean | undefined
  readonly suppressDecorativeBg?: boolean | undefined
}

export interface CreateGroupRenderableOptions {
  readonly onToggleExpand?: (() => void) | undefined
  readonly expansionMode?: ToolExpansionMode | undefined
  readonly isFocused?: boolean | undefined
  readonly suppressDecorativeBg?: boolean | undefined
  readonly registry?: ToolRendererRegistry | undefined
}

function shouldApplyDecorativePanelBg(
  theme: PsionicThemeTokens,
  suppressDecorativeBg?: boolean
): boolean {
  return (
    !suppressDecorativeBg &&
    !isMonoTheme(theme) &&
    theme.tool.panelBg !== theme.surface.ground
  )
}

function attachPrimaryClickToggle(
  target: BoxRenderable,
  onToggleExpand: (() => void) | undefined
): void {
  if (!onToggleExpand) return
  target.onMouseDown = (event) => {
    if (event && typeof event.button === "number" && event.button !== 0) return
    onToggleExpand()
  }
}

function createSingleIndicatorHandle(
  dotNode: TextRenderable,
  initialGlyph: string,
  initialColor: string
): ToolIndicatorHandle {
  let currentGlyph = initialGlyph
  let currentColor = initialColor
  return {
    setIndicatorColor(nextFg: string): void {
      currentColor = nextFg
      if (!dotNode.isDestroyed) {
        dotNode.fg = nextFg
      }
    },
    setIndicatorGlyph(nextGlyph: string, nextFg: string): void {
      currentGlyph = nextGlyph
      currentColor = nextFg
      if (!dotNode.isDestroyed) {
        dotNode.content = nextGlyph
        dotNode.fg = nextFg
      }
    },
    getIndicatorColor(): string {
      return currentColor
    },
    getIndicatorGlyph(): string {
      return currentGlyph
    }
  }
}

function attachBoxMetadata(
  root: BoxRenderable,
  indicatorHandle: ToolIndicatorHandle,
  backgroundTier?: BackgroundTier
): ToolCallBoxRenderable {
  return Object.assign(root, {
    indicatorHandle,
    ...(backgroundTier ? { backgroundTier } : {})
  })
}

function isFullProminenceToolCard(
  state: ToolVisualState,
  effectiveExpansionMode: ToolExpansionMode,
  options?: Pick<CreateToolCallRenderableOptions, "isFocused" | "isExpanded">
): boolean {
  return (
    state === "running" ||
    state === "awaiting-approval" ||
    state === "error" ||
    state === "warning" ||
    options?.isFocused === true ||
    effectiveExpansionMode === "expanded" ||
    options?.isExpanded === true
  )
}

/**
 * Build a complete OpenTUI `ToolCallBoxRenderable` for any `ToolRenderPlan` with:
 * - State-driven settled-tool visual muting & 3-tier backgrounds (GB-03)
 * - Drag-safe click hit targets strictly on header & truncation/footer rows (GB-02)
 * - Left-rail accent indicator when `options?.isFocused === true` (GB-02)
 * - ANSI `styledSpans` rendering (GB-05)
 * - Native tree-sitter `Read` preview mounting with automatic fallback (GB-06)
 * - O(1) `indicatorHandle` on the returned box (GB-08)
 *
 * Returns `undefined` when `plan.silent === true` (e.g. `todowrite`/`get_dynamic_tools` at rest).
 */
export function createToolCallRenderable(
  renderer: CliRenderer,
  plan: ToolRenderPlan,
  theme: PsionicThemeTokens,
  options?: CreateToolCallRenderableOptions
): ToolCallBoxRenderable | undefined {
  if (plan.silent) return undefined

  const effectiveMode: ToolExpansionMode =
    options?.expansionMode ?? plan.expansionMode ?? (options?.isExpanded ? "expanded" : "collapsed")
  const fullProminence = isFullProminenceToolCard(plan.state, effectiveMode, options)
  const applyDecorativeBg =
    shouldApplyDecorativePanelBg(theme, options?.suppressDecorativeBg) &&
    (effectiveMode === "preview" || effectiveMode === "expanded" || options?.isExpanded === true)
  const isFocused = options?.isFocused === true

  const root = new BoxRenderable(renderer, {
    id: `psionic-tool-${plan.toolId}`,
    width: "100%",
    flexDirection: "column",
    flexShrink: 0,
    paddingLeft: isFocused ? 0 : 1,
    paddingRight: 1,
    ...(isFocused
      ? { border: ["left"], borderStyle: "single", borderColor: theme.text.accent }
      : {}),
    ...(applyDecorativeBg ? { backgroundColor: theme.tool.panelBg } : {})
  })

  // Row 1: `● ` (selectable: false) + prominence-aware name + `(args)` + optional badge
  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "row",
    flexShrink: 0,
    alignItems: "flex-start"
  })
  attachPrimaryClickToggle(headerRow, options?.onToggleExpand)

  const dotGlyph = `${PSIONIC_GLYPHS.bullet} `
  const dotNode = new TextRenderable(renderer, {
    content: dotGlyph,
    fg: plan.dotColor,
    width: 2,
    flexShrink: 0,
    height: 1,
    selectable: false
  })
  headerRow.add(dotNode)

  const headerChunks: Array<TextChunk> = [
    fullProminence
      ? bold(fg(theme.text.primary)(plan.displayName))
      : fg(theme.tool.settledHeaderFg)(plan.displayName)
  ]
  if (plan.argSummary.length > 0) {
    const parenColor = fullProminence ? theme.text.muted : theme.tool.settledArgsFg
    const argColor = fullProminence ? theme.text.secondary : theme.tool.settledArgsFg
    headerChunks.push(fg(parenColor)("("))
    const argChunk = fg(argColor)(plan.argSummary)
    headerChunks.push(plan.headerLinkUrl ? link(plan.headerLinkUrl)(argChunk) : argChunk)
    headerChunks.push(fg(parenColor)(")"))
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
    const isInteractiveHint = Boolean(line.isTruncationHint || line.isFooter)
    if (isInteractiveHint) {
      attachPrimaryClickToggle(row, options?.onToggleExpand)
    }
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
      (line.styledSpans
        ? ansiSpansToStyledText(line.styledSpans, color)
        : line.linkUrl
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
        selectable: !isInteractiveHint
      })
    )
    root.add(row)
  }

  // GB-06: Attempt native tree-sitter Read code preview when present; fall back seamlessly if unavailable.
  const codePreviewNode = plan.codePreview
    ? createReadCodePreviewRenderable(renderer, theme, plan.codePreview, {
        indentLeft: 5,
        suppressDecorativeBg: options?.suppressDecorativeBg
      })
    : undefined

  const hasDiffBlock = Boolean(plan.inlineDiff && plan.inlineDiff.lines.length > 0)

  // Detail lines (`  └  `, `  ├─ `, `  └─ `, `     `) with `selectable: false` gutters
  for (const line of plan.lines) {
    if (codePreviewNode && line.isCodePreviewFallback === true) continue
    if ((hasDiffBlock || codePreviewNode) && line.isTruncationHint) continue
    appendLineRow(line)
  }

  if (codePreviewNode) {
    root.add(codePreviewNode)
  }

  // Inline Myers diff block (Edit / Write overwrite) — semantic diff backgrounds preserved
  if (hasDiffBlock && plan.inlineDiff) {
    root.add(
      createDiffBlockRenderable(renderer, theme, plan.inlineDiff.lines, {
        indentLeft: 5,
        showLineNumbers: true,
        showSummary: false,
        filePath: plan.inlineDiff.filePath,
        language: plan.inlineDiff.language
      })
    )
  }

  if (codePreviewNode || hasDiffBlock) {
    for (const line of plan.lines) {
      if (line.isTruncationHint) {
        appendLineRow(line)
      }
    }
  }

  const indicatorHandle = createSingleIndicatorHandle(dotNode, dotGlyph, plan.dotColor)
  return attachBoxMetadata(root, indicatorHandle, applyDecorativeBg ? "decorative" : undefined)
}

/**
 * Convenience wrapper returning `{ root, ...indicatorHandle }` for callers that want direct
 * O(1) indicator mutation without dereferencing `root.indicatorHandle`.
 */
export function createToolCallRenderableHandle(
  renderer: CliRenderer,
  plan: ToolRenderPlan,
  theme: PsionicThemeTokens,
  options?: CreateToolCallRenderableOptions
): ToolRenderableHandle | undefined {
  const root = createToolCallRenderable(renderer, plan, theme, options)
  if (!root || !root.indicatorHandle) return undefined
  return {
    root,
    setIndicatorColor: root.indicatorHandle.setIndicatorColor,
    setIndicatorGlyph: root.indicatorHandle.setIndicatorGlyph,
    getIndicatorColor: root.indicatorHandle.getIndicatorColor,
    getIndicatorGlyph: root.indicatorHandle.getIndicatorGlyph
  }
}

function resolveGroupHeaderTextContent(
  summaryText: string,
  theme: PsionicThemeTokens,
  state: {
    readonly isActive: boolean
    readonly hasErrors: boolean
    readonly isFocused: boolean
    readonly isExpanded: boolean
  }
): StyledText {
  if (state.isActive || state.isFocused || state.isExpanded) {
    return new StyledText([bold(fg(theme.text.primary)(summaryText))])
  }
  if (state.hasErrors) {
    return new StyledText([fg(theme.feedback.warning)(summaryText)])
  }
  return new StyledText([fg(theme.tool.settledHeaderFg)(summaryText)])
}

/**
 * Build an OpenTUI `ToolCallBoxRenderable` for a `CollapsedReadSearchGroup`:
 * - `"collapsed"`: 1–2 muted lines with debounced active target & click-to-toggle header
 * - `"preview"`: `VerbGroup` sub-headers (`Read (N)`, `Search (N)`, `Web (N)`, …) with
 *   `selectable: false` gutters and intact OSC-8 `file://` / `https://` links
 * - `"expanded"`: full per-tool cards with O(1) `indicatorHandle` delegation to running children
 */
export function createCollapsedReadSearchGroupRenderable(
  renderer: CliRenderer,
  group: CollapsedReadSearchGroup,
  ctx: ToolRenderContext,
  options?: CreateGroupRenderableOptions
): ToolCallBoxRenderable {
  const effectiveMode: ToolExpansionMode =
    options?.expansionMode ?? resolveEffectiveExpansionMode(ctx)
  const suppressBg = options?.suppressDecorativeBg ?? ctx.suppressDecorativeBg
  const isFocused = options?.isFocused === true
  const effectiveCtx: ToolRenderContext = {
    ...ctx,
    expansionMode: effectiveMode,
    verbose: effectiveMode === "expanded",
    ...(suppressBg !== undefined ? { suppressDecorativeBg: suppressBg } : {})
  }
  const plan = group.buildRenderPlan(effectiveCtx)
  const applyDecorativeBg =
    effectiveMode === "preview" && shouldApplyDecorativePanelBg(ctx.theme, suppressBg)

  const container = new BoxRenderable(renderer, {
    id: `psionic-burst-${plan.groupId}`,
    width: "100%",
    flexDirection: "column",
    ...(isFocused
      ? { border: ["left"], borderStyle: "single", borderColor: ctx.theme.text.accent }
      : {}),
    ...(applyDecorativeBg ? { backgroundColor: ctx.theme.tool.panelBg } : {})
  })

  const rowPadLeft = isFocused ? 0 : 1

  if (plan.expansionMode === "expanded") {
    let headerDotHandle: ToolIndicatorHandle | undefined
    if (options?.onToggleExpand) {
      const headerRow = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "row",
        alignItems: "flex-start",
        paddingLeft: rowPadLeft,
        paddingRight: 1
      })
      attachPrimaryClickToggle(headerRow, options.onToggleExpand)
      const initialGlyph = plan.isActive ? `${PSIONIC_GLYPHS.bullet} ` : "  "
      const dotNode = new TextRenderable(renderer, {
        content: initialGlyph,
        fg: plan.dotColor,
        width: 2,
        flexShrink: 0,
        height: 1,
        selectable: false
      })
      headerRow.add(dotNode)
      headerRow.add(
        new TextRenderable(renderer, {
          content: resolveGroupHeaderTextContent(plan.summaryText, ctx.theme, {
            isActive: plan.isActive,
            hasErrors: plan.hasErrors,
            isFocused,
            isExpanded: true
          }),
          flexGrow: 1,
          wrapMode: "word",
          selectable: true
        })
      )
      container.add(headerRow)
      headerDotHandle = createSingleIndicatorHandle(dotNode, initialGlyph, plan.dotColor)
    }

    const runningChildHandles: Array<ToolIndicatorHandle> = []
    for (const childPlan of plan.expandedPlans) {
      const childNode = createToolCallRenderable(renderer, childPlan, ctx.theme, {
        expansionMode: "expanded",
        isExpanded: true,
        suppressDecorativeBg: suppressBg
      })
      if (childNode) {
        container.add(childNode)
        if (childPlan.state === "running" && childNode.indicatorHandle) {
          runningChildHandles.push(childNode.indicatorHandle)
        }
      }
    }

    let currentColor = plan.dotColor
    let currentGlyph = plan.isActive ? `${PSIONIC_GLYPHS.bullet} ` : "  "
    const compositeHandle: ToolIndicatorHandle = {
      setIndicatorColor(nextFg: string): void {
        currentColor = nextFg
        if (headerDotHandle && plan.isActive) {
          headerDotHandle.setIndicatorColor(nextFg)
        }
        for (const childHandle of runningChildHandles) {
          childHandle.setIndicatorColor(nextFg)
        }
      },
      setIndicatorGlyph(nextGlyph: string, nextFg: string): void {
        currentGlyph = nextGlyph
        currentColor = nextFg
        if (headerDotHandle && plan.isActive) {
          headerDotHandle.setIndicatorGlyph(nextGlyph, nextFg)
        }
        for (const childHandle of runningChildHandles) {
          childHandle.setIndicatorGlyph(nextGlyph, nextFg)
        }
      },
      getIndicatorColor(): string {
        return currentColor
      },
      getIndicatorGlyph(): string {
        return currentGlyph
      }
    }
    return attachBoxMetadata(container, compositeHandle)
  }

  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
    paddingLeft: rowPadLeft,
    paddingRight: 1
  })
  attachPrimaryClickToggle(headerRow, options?.onToggleExpand)

  const initialGlyph = plan.isActive ? `${PSIONIC_GLYPHS.bullet} ` : "  "
  const dotNode = new TextRenderable(renderer, {
    content: initialGlyph,
    fg: plan.dotColor,
    width: 2,
    flexShrink: 0,
    height: 1,
    selectable: false
  })
  headerRow.add(dotNode)
  headerRow.add(
    new TextRenderable(renderer, {
      content: resolveGroupHeaderTextContent(plan.summaryText, ctx.theme, {
        isActive: plan.isActive,
        hasErrors: plan.hasErrors,
        isFocused,
        isExpanded: false
      }),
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
      paddingLeft: rowPadLeft,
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

  if (plan.expansionMode === "preview" && plan.verbGroups.length > 0) {
    for (const section of plan.verbGroups) {
      const headingRow = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "row",
        alignItems: "flex-start",
        paddingLeft: rowPadLeft,
        paddingRight: 1
      })
      headingRow.add(
        new TextRenderable(renderer, {
          content: "  ",
          fg: ctx.theme.text.subtle,
          width: 2,
          flexShrink: 0,
          selectable: false
        })
      )
      headingRow.add(
        new TextRenderable(renderer, {
          content: new StyledText([bold(fg(ctx.theme.text.secondary)(section.heading))]),
          flexGrow: 1,
          wrapMode: "word",
          selectable: true
        })
      )
      container.add(headingRow)

      section.items.forEach((item, idx) => {
        const gutter = idx === section.items.length - 1 ? "  └─ " : "  ├─ "
        const itemRow = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start",
          paddingLeft: rowPadLeft,
          paddingRight: 1
        })
        itemRow.add(
          new TextRenderable(renderer, {
            content: gutter,
            fg: ctx.theme.text.subtle,
            width: gutter.length,
            flexShrink: 0,
            selectable: false
          })
        )
        const itemColor =
          item.state === "error"
            ? ctx.theme.feedback.error
            : item.state === "warning"
              ? ctx.theme.feedback.warning
              : ctx.theme.text.secondary
        const content = item.linkUrl
          ? new StyledText([link(item.linkUrl)(fg(itemColor)(item.label))])
          : item.label
        itemRow.add(
          new TextRenderable(renderer, {
            content,
            ...(typeof content === "string" ? { fg: itemColor } : {}),
            flexGrow: 1,
            wrapMode: "word",
            selectable: true
          })
        )
        container.add(itemRow)
      })
    }
  }

  const indicatorHandle = createSingleIndicatorHandle(dotNode, initialGlyph, plan.dotColor)
  return attachBoxMetadata(container, indicatorHandle, applyDecorativeBg ? "decorative" : undefined)
}

/**
 * Convenience wrapper returning `{ root, ...indicatorHandle }` for `CollapsedReadSearchGroup`.
 */
export function createCollapsedReadSearchGroupRenderableHandle(
  renderer: CliRenderer,
  group: CollapsedReadSearchGroup,
  ctx: ToolRenderContext,
  options?: CreateGroupRenderableOptions
): ToolRenderableHandle {
  const root = createCollapsedReadSearchGroupRenderable(renderer, group, ctx, options)
  const handle = root.indicatorHandle!
  return {
    root,
    setIndicatorColor: handle.setIndicatorColor,
    setIndicatorGlyph: handle.setIndicatorGlyph,
    getIndicatorColor: handle.getIndicatorColor,
    getIndicatorGlyph: handle.getIndicatorGlyph
  }
}

/**
 * Build an OpenTUI `ToolCallBoxRenderable` for a mixed `"settled-run"` segment across all
 * 3 expansion states:
 * - `"collapsed"`: 1-line muted settled summary row with click-to-toggle header
 * - `"preview"`: summary header + compact 1-line-per-tool list with `selectable: false`
 *   gutters (`  ├─ ` / `  └─ `) and intact OSC-8 `file://` / `https://` links
 * - `"expanded"`: summary header (clickable to collapse back) + full child tool cards
 */
export function createSettledToolRunRenderable(
  renderer: CliRenderer,
  segment: Extract<SettledToolSegment, { readonly kind: "settled-run" }>,
  ctx: ToolRenderContext,
  options?: CreateGroupRenderableOptions
): ToolCallBoxRenderable {
  const effectiveMode: ToolExpansionMode =
    options?.expansionMode ?? resolveEffectiveExpansionMode(ctx)
  const suppressBg = options?.suppressDecorativeBg ?? ctx.suppressDecorativeBg
  const isFocused = options?.isFocused === true
  const registry = options?.registry ?? defaultToolRendererRegistry
  const applyDecorativeBg =
    effectiveMode === "preview" && shouldApplyDecorativePanelBg(ctx.theme, suppressBg)

  const dotColor = resolveToolDotColor("success", ctx.theme, {
    blinkOn: ctx.blinkOn,
    prefersReducedMotion: ctx.prefersReducedMotion
  })
  const dotGlyph = `${PSIONIC_GLYPHS.bullet} `

  const root = new BoxRenderable(renderer, {
    id: `psionic-settled-run-${segment.groupId}`,
    width: "100%",
    flexDirection: "column",
    flexShrink: 0,
    ...(isFocused
      ? { border: ["left"], borderStyle: "single", borderColor: ctx.theme.text.accent }
      : {}),
    ...(applyDecorativeBg ? { backgroundColor: ctx.theme.tool.panelBg } : {})
  })

  const rowPadLeft = isFocused ? 0 : 1

  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
    paddingLeft: rowPadLeft,
    paddingRight: 1
  })
  attachPrimaryClickToggle(headerRow, options?.onToggleExpand)

  const dotNode = new TextRenderable(renderer, {
    content: dotGlyph,
    fg: dotColor,
    width: 2,
    flexShrink: 0,
    height: 1,
    selectable: false
  })
  headerRow.add(dotNode)
  headerRow.add(
    new TextRenderable(renderer, {
      content: resolveGroupHeaderTextContent(segment.summaryText, ctx.theme, {
        isActive: false,
        hasErrors: false,
        isFocused,
        isExpanded: effectiveMode === "expanded"
      }),
      flexGrow: 1,
      wrapMode: "word",
      selectable: true
    })
  )
  root.add(headerRow)

  if (effectiveMode === "preview") {
    segment.calls.forEach((call, idx) => {
      const gutter = idx === segment.calls.length - 1 ? "  └─ " : "  ├─ "
      const friendly = getFriendlyToolName(call.name)
      const { label, linkUrl } = extractTargetLabelAndLink(call, ctx)
      const itemRow = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "row",
        alignItems: "flex-start",
        paddingLeft: rowPadLeft,
        paddingRight: 1
      })
      itemRow.add(
        new TextRenderable(renderer, {
          content: gutter,
          fg: ctx.theme.text.subtle,
          width: gutter.length,
          flexShrink: 0,
          selectable: false
        })
      )
      const chunks: Array<TextChunk> = [fg(ctx.theme.tool.settledHeaderFg)(friendly)]
      if (label.length > 0 && label !== friendly) {
        chunks.push(fg(ctx.theme.tool.settledArgsFg)(" · "))
        const targetChunk = fg(ctx.theme.text.secondary)(label)
        chunks.push(linkUrl ? link(linkUrl)(targetChunk) : targetChunk)
      }
      itemRow.add(
        new TextRenderable(renderer, {
          content: new StyledText(chunks),
          flexGrow: 1,
          wrapMode: "word",
          selectable: true
        })
      )
      root.add(itemRow)
    })
  } else if (effectiveMode === "expanded") {
    const expandedCtx: ToolRenderContext = {
      ...ctx,
      expansionMode: "expanded",
      verbose: true,
      ...(suppressBg !== undefined ? { suppressDecorativeBg: suppressBg } : {})
    }
    for (const call of segment.calls) {
      const childPlan = registry.render(call, expandedCtx)
      const childNode = createToolCallRenderable(renderer, childPlan, ctx.theme, {
        expansionMode: "expanded",
        isExpanded: true,
        suppressDecorativeBg: suppressBg
      })
      if (childNode) {
        root.add(childNode)
      }
    }
  }

  const indicatorHandle = createSingleIndicatorHandle(dotNode, dotGlyph, dotColor)
  return attachBoxMetadata(root, indicatorHandle, applyDecorativeBg ? "decorative" : undefined)
}
