/**
 * Collapsible exploration tool-call batching (`GH-15061`) for Psionic Code Mobile.
 *
 * Pure grouping logic + expand/collapse state + scroll-anchor preservation +
 * Darklit v2 / Arcade / Psionic themed renderer (`RingGlyph` + `InlinePair`).
 */
import type { Html } from "effect/ui/html"
import { InlinePair, RingGlyph, type RingGlyphState, type RingGlyphTone } from "@openagentsinc/ui"

export type ExplorationToolName = "Read" | "Grep" | "Glob" | "LS" | "WebSearch" | "ReadUrl"

export const EXPLORATION_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "read",
  "read_file",
  "view_file",
  "view_file_outline",
  "view_code_item",
  "grep",
  "grep_search",
  "glob",
  "find_by_name",
  "ls",
  "list_dir",
  "websearch",
  "search_web",
  "readurl",
  "read_url_content"
])

export type ToolCallStatus = "ok" | "running" | "error" | "pending" | "approval"

export interface ToolBatchItem {
  readonly id: string
  readonly toolName: string
  readonly status: ToolCallStatus
  readonly durationMs?: number | undefined
  readonly startedAtMs?: number | undefined
  readonly completedAtMs?: number | undefined
  readonly label?: string | undefined
  readonly summary?: string | undefined
  readonly fileDiff?: unknown | undefined
  readonly diffAdds?: number | undefined
  readonly diffDels?: number | undefined
  readonly hasPreview?: boolean | undefined
  readonly needsApproval?: boolean | undefined
  readonly mutating?: boolean | undefined
}

export interface ToolBatchSingleEntry<T extends ToolBatchItem> {
  readonly kind: "single"
  readonly item: T
}

export interface ToolBatchGroupEntry<T extends ToolBatchItem> {
  readonly kind: "batch"
  readonly batchId: string
  readonly items: ReadonlyArray<T>
  readonly count: number
  readonly elapsedMs: number
  readonly runningStartedAtMs?: number | undefined
  readonly status: "ok" | "running"
  readonly summaryPrimary: string
  readonly summaryMuted: string
}

export type ToolBatchEntry<T extends ToolBatchItem> =
  | ToolBatchSingleEntry<T>
  | ToolBatchGroupEntry<T>

/**
 * Returns true if `toolName` is one of the 6 non-mutating exploration tools.
 */
export function isExplorationToolName(toolName: string): boolean {
  return EXPLORATION_TOOL_NAMES.has(toolName.trim().toLowerCase())
}

/**
 * Strict predicate: only non-mutating exploration calls with status `ok` or
 * `running` and no `fileDiff`, preview, or approval gate may be collapsed.
 */
export function isCollapsibleExplorationTool(item: ToolBatchItem): boolean {
  if (!isExplorationToolName(item.toolName)) return false
  if (item.status !== "ok" && item.status !== "running") return false
  if (item.fileDiff !== undefined && item.fileDiff !== null) return false
  if (item.hasPreview === true) return false
  if (item.needsApproval === true) return false
  if (item.mutating === true) return false
  return true
}

function normalizeExplorationNoun(toolName: string): string {
  switch (toolName.trim().toLowerCase()) {
    case "read":
    case "read_file":
    case "view_file":
    case "view_file_outline":
    case "view_code_item":
      return "read"
    case "grep":
    case "grep_search":
      return "search"
    case "glob":
    case "find_by_name":
      return "glob"
    case "ls":
    case "list_dir":
      return "list"
    case "websearch":
    case "search_web":
      return "web search"
    case "readurl":
    case "read_url_content":
      return "fetch"
    default:
      return "call"
  }
}

export function formatBatchElapsed(elapsedMs: number): string {
  const safeMs = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0)
  if (safeMs < 1_000) {
    return `${Math.round(safeMs)}ms`
  }
  if (safeMs < 60_000) {
    const secs = safeMs / 1_000
    return `${secs.toFixed(secs >= 10 ? 0 : 1)}s`
  }
  const mins = Math.floor(safeMs / 60_000)
  const remSecs = Math.round((safeMs % 60_000) / 1_000)
  return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`
}

export function formatLiveElapsedFromStart(
  startedAtMs: number,
  nowMs = Date.now()
): string {
  if (!Number.isFinite(startedAtMs) || startedAtMs <= 0) return ""
  const elapsedMs = Math.max(0, nowMs - startedAtMs)
  return formatBatchElapsed(elapsedMs)
}

/**
 * Lightweight 1Hz DOM ticker for running tool rows and running work-log headers.
 * Mutates only leaf text nodes carrying `data-live-since="<epochMs>"`, avoiding
 * full transcript re-renders or scroll-position jitter.
 */
export function tickLiveElapsedElements(
  root: ParentNode | null | undefined,
  nowMs = Date.now()
): number {
  if (!root || typeof root.querySelectorAll !== "function") return 0
  const nodes = root.querySelectorAll("[data-live-since]")
  let updated = 0
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i]
    if (!el) continue
    const rawSince = el.getAttribute("data-live-since")
    if (!rawSince) continue
    const sinceMs = Number(rawSince)
    if (!Number.isFinite(sinceMs) || sinceMs <= 0) continue
    const prefix = el.getAttribute("data-live-prefix") ?? ""
    const nextText = `${prefix}${formatLiveElapsedFromStart(sinceMs, nowMs)}`
    if (el.textContent !== nextText) {
      el.textContent = nextText
      updated += 1
    }
  }
  return updated
}

function resolveItemElapsedMs(item: ToolBatchItem, nowMs?: number): number {
  if (typeof item.durationMs === "number" && Number.isFinite(item.durationMs) && item.durationMs >= 0) {
    return item.durationMs
  }
  if (
    typeof item.startedAtMs === "number" &&
    typeof item.completedAtMs === "number" &&
    item.completedAtMs >= item.startedAtMs
  ) {
    return item.completedAtMs - item.startedAtMs
  }
  if (
    item.status === "running" &&
    typeof item.startedAtMs === "number" &&
    Number.isFinite(item.startedAtMs) &&
    item.startedAtMs > 0 &&
    nowMs !== undefined &&
    Number.isFinite(nowMs)
  ) {
    return Math.max(0, nowMs - item.startedAtMs)
  }
  return 0
}

function resolveEarliestRunningStartMs<T extends ToolBatchItem>(
  items: ReadonlyArray<T>
): number | undefined {
  let earliestRunning: number | undefined
  for (const item of items) {
    if (
      item.status === "running" &&
      typeof item.startedAtMs === "number" &&
      Number.isFinite(item.startedAtMs) &&
      item.startedAtMs > 0
    ) {
      earliestRunning =
        earliestRunning === undefined ? item.startedAtMs : Math.min(earliestRunning, item.startedAtMs)
    }
  }
  return earliestRunning
}

function buildBatchSummaryLabels<T extends ToolBatchItem>(
  items: ReadonlyArray<T>,
  status: "ok" | "running",
  elapsedMs: number,
  hasLiveRunningClock = false
): { readonly primary: string; readonly muted: string } {
  const count = items.length
  const firstNoun = normalizeExplorationNoun(items[0]?.toolName ?? "call")
  const allSame = items.every((item) => normalizeExplorationNoun(item.toolName) === firstNoun)
  const nounPlural =
    firstNoun === "search"
      ? "searches"
      : firstNoun === "web search"
        ? "searches"
        : firstNoun === "fetch"
          ? "fetches"
          : `${firstNoun}s`
  const primary = allSame ? `${count} ${nounPlural}` : `${count} calls`
  const muted =
    status === "running"
      ? hasLiveRunningClock && elapsedMs > 0
        ? `Running ${formatBatchElapsed(elapsedMs)}`
        : "Running"
      : elapsedMs > 0
        ? formatBatchElapsed(elapsedMs)
        : "Done"
  return { primary, muted }
}

/**
 * Pure coalescing pass: groups `>= 2` consecutive collapsible exploration tool
 * calls into an expandable batch entry. Lone exploration items, edits, errors,
 * previews, approvals, and mutating commands always remain standalone entries.
 */
export function groupToolCallsIntoBatches<T extends ToolBatchItem>(
  items: ReadonlyArray<T>,
  nowMs?: number
): ReadonlyArray<ToolBatchEntry<T>> {
  const entries: Array<ToolBatchEntry<T>> = []
  let run: Array<T> = []

  const flushRun = (): void => {
    if (run.length === 0) return
    if (run.length === 1) {
      entries.push({ kind: "single", item: run[0]! })
    } else {
      const batchItems = [...run]
      const batchId = `batch:${batchItems[0]!.id}`
      const elapsedMs = batchItems.reduce((sum, item) => sum + resolveItemElapsedMs(item, nowMs), 0)
      const status: "ok" | "running" = batchItems.some((item) => item.status === "running")
        ? "running"
        : "ok"
      const runningStartedAtMs = status === "running" ? resolveEarliestRunningStartMs(batchItems) : undefined
      const summary = buildBatchSummaryLabels(
        batchItems,
        status,
        elapsedMs,
        runningStartedAtMs !== undefined && nowMs !== undefined
      )
      entries.push({
        kind: "batch",
        batchId,
        items: batchItems,
        count: batchItems.length,
        elapsedMs,
        ...(runningStartedAtMs !== undefined ? { runningStartedAtMs } : {}),
        status,
        summaryPrimary: summary.primary,
        summaryMuted: summary.muted
      })
    }
    run = []
  }

  for (const item of items) {
    if (isCollapsibleExplorationTool(item)) {
      run.push(item)
    } else {
      flushRun()
      entries.push({ kind: "single", item })
    }
  }
  flushRun()
  return entries
}

function classifyWorkLogCategory(
  toolName: string
): "read" | "edit" | "run" | "search" | "thinking" | "step" {
  switch (toolName.trim().toLowerCase()) {
    case "thinking":
    case "thought":
      return "thinking"
    case "read":
    case "read_file":
    case "view_file":
    case "view_file_outline":
    case "view_code_item":
      return "read"
    case "edit":
    case "edit_file":
    case "replace_file_content":
    case "multi_replace_file_content":
    case "write":
    case "write_file":
    case "write_to_file":
      return "edit"
    case "bash":
    case "shell":
    case "exec":
    case "run_command":
    case "command_status":
      return "run"
    case "grep":
    case "grep_search":
    case "glob":
    case "find_by_name":
    case "ls":
    case "list_dir":
    case "websearch":
    case "search_web":
    case "readurl":
    case "read_url_content":
      return "search"
    default:
      return "step"
  }
}

function buildWorkLogSummaryLabels<T extends ToolBatchItem>(
  items: ReadonlyArray<T>,
  status: "ok" | "running",
  elapsedMs: number,
  hasLiveRunningClock = false
): { readonly primary: string; readonly muted: string } {
  let reads = 0
  let edits = 0
  let runs = 0
  let searches = 0
  let steps = 0
  for (const item of items) {
    const cat = classifyWorkLogCategory(item.toolName)
    if (cat === "thinking") continue
    if (cat === "read") reads += 1
    else if (cat === "edit") edits += 1
    else if (cat === "run") runs += 1
    else if (cat === "search") searches += 1
    else steps += 1
  }
  const parts: Array<string> = []
  if (reads > 0) parts.push(`${reads} ${reads === 1 ? "read" : "reads"}`)
  if (searches > 0) parts.push(`${searches} ${searches === 1 ? "search" : "searches"}`)
  if (edits > 0) parts.push(`${edits} ${edits === 1 ? "edit" : "edits"}`)
  if (runs > 0) parts.push(`${runs} ${runs === 1 ? "run" : "runs"}`)
  if (steps > 0 && parts.length === 0) parts.push(`${steps} ${steps === 1 ? "step" : "steps"}`)
  const primary = parts.length > 0 ? parts.slice(0, 3).join(", ") : `${items.length} steps`
  const muted =
    status === "running"
      ? hasLiveRunningClock && elapsedMs > 0
        ? `Working ${formatBatchElapsed(elapsedMs)}`
        : "Working"
      : elapsedMs > 0
        ? `Worked ${formatBatchElapsed(elapsedMs)}`
        : "Worked"
  return { primary, muted }
}

/**
 * Compact turn work-log grouping: collapses `>= 2` consecutive non-error,
 * non-preview, non-approval work items (including interleaved `Thinking`,
 * `Read`, `Search`, `Edit`/`Write` with `fileDiff`, `Run`, and `Task` runs)
 * into a single expandable summary row (`3 reads, 4 edits, 2 runs · Worked 14s`).
 */
export function groupTurnWorkLog<T extends ToolBatchItem>(
  items: ReadonlyArray<T>,
  nowMs?: number
): ReadonlyArray<ToolBatchEntry<T>> {
  const entries: Array<ToolBatchEntry<T>> = []
  let run: Array<T> = []

  const canFold = (item: T): boolean =>
    (item.status === "ok" || item.status === "running") &&
    item.hasPreview !== true &&
    item.needsApproval !== true

  const flushRun = (): void => {
    if (run.length === 0) return
    const nonThinkingCount = run.filter(
      (it) => classifyWorkLogCategory(it.toolName) !== "thinking"
    ).length
    if (run.length === 1 || nonThinkingCount === 0) {
      for (const singleItem of run) {
        entries.push({ kind: "single", item: singleItem })
      }
    } else {
      const batchItems = [...run]
      const batchId = `worklog:${batchItems[0]!.id}`
      const elapsedMs = batchItems.reduce((sum, item) => sum + resolveItemElapsedMs(item, nowMs), 0)
      const status: "ok" | "running" = batchItems.some((item) => item.status === "running")
        ? "running"
        : "ok"
      const runningStartedAtMs = status === "running" ? resolveEarliestRunningStartMs(batchItems) : undefined
      const summary = buildWorkLogSummaryLabels(
        batchItems,
        status,
        elapsedMs,
        runningStartedAtMs !== undefined && nowMs !== undefined
      )
      entries.push({
        kind: "batch",
        batchId,
        items: batchItems,
        count: batchItems.length,
        elapsedMs,
        ...(runningStartedAtMs !== undefined ? { runningStartedAtMs } : {}),
        status,
        summaryPrimary: summary.primary,
        summaryMuted: summary.muted
      })
    }
    run = []
  }

  for (const item of items) {
    if (canFold(item)) {
      run.push(item)
    } else {
      flushRun()
      entries.push({ kind: "single", item })
    }
  }
  flushRun()
  return entries
}

export type ToolBatchExpandState = ReadonlyMap<string, boolean>

export function createToolBatchState(): ToolBatchExpandState {
  return new Map<string, boolean>()
}

export function isToolBatchExpanded(state: ToolBatchExpandState, batchId: string): boolean {
  return state.get(batchId) === true
}

export function setToolBatchExpanded(
  state: ToolBatchExpandState,
  batchId: string,
  expanded: boolean
): ToolBatchExpandState {
  const next = new Map<string, boolean>(state)
  if (expanded) {
    next.set(batchId, true)
  } else {
    next.delete(batchId)
  }
  return next
}

export function toggleToolBatchExpanded(
  state: ToolBatchExpandState,
  batchId: string
): ToolBatchExpandState {
  return setToolBatchExpanded(state, batchId, !isToolBatchExpanded(state, batchId))
}

export interface BatchScrollAnchor {
  readonly batchId: string
  readonly topPx: number
  readonly scrollTop: number
}

/**
 * Captures the visual viewport offset of a batch row inside a scroll container
 * before toggling expand/collapse so the user's reading position stays locked.
 */
export function captureBatchScrollAnchor(
  scrollContainer: { readonly scrollTop: number; readonly querySelector: (sel: string) => Element | null } | null,
  batchId: string
): BatchScrollAnchor | undefined {
  if (!scrollContainer) return undefined
  const safeId = batchId.replaceAll('"', '\\"')
  const rowEl = scrollContainer.querySelector(`[data-tool-batch-id="${safeId}"]`)
  if (!rowEl) return undefined
  const rect = rowEl.getBoundingClientRect()
  return {
    batchId,
    topPx: rect.top,
    scrollTop: scrollContainer.scrollTop
  }
}

/**
 * Restores `scrollContainer.scrollTop` by the delta in the anchored batch row's
 * vertical screen position after DOM update.
 */
export function restoreBatchScrollAnchor(
  scrollContainer: {
    scrollTop: number
    readonly querySelector: (sel: string) => Element | null
  } | null,
  anchor: BatchScrollAnchor | undefined
): number {
  if (!scrollContainer || !anchor) return 0
  const safeId = anchor.batchId.replaceAll('"', '\\"')
  const rowEl = scrollContainer.querySelector(`[data-tool-batch-id="${safeId}"]`)
  if (!rowEl) return 0
  const nextTop = rowEl.getBoundingClientRect().top
  const delta = nextTop - anchor.topPx
  if (Math.abs(delta) > 0.5) {
    scrollContainer.scrollTop = Math.max(0, scrollContainer.scrollTop + delta)
  }
  return delta
}

export interface RenderToolCallBatchOptions<Msg, T extends ToolBatchItem> {
  readonly entry: ToolBatchGroupEntry<T>
  readonly expanded: boolean
  readonly onToggle: (batchId: string) => Msg
  readonly renderItem: (item: T) => ReturnType<Html.H<Msg>["div"]["children"]> | null
  readonly testIdPrefix?: string | undefined
}

/**
 * Renders a collapsible exploration tool batch row using `RingGlyph` + `InlinePair`
 * with theme-agnostic CSS tokens (`var(--oa-...)`), zero hex literals, zero
 * ALL-CAPS chrome labels, and >= 44px touch target.
 */
export const renderToolCallBatch = <Msg, T extends ToolBatchItem>(
  h: Html.H<Msg>,
  opts: RenderToolCallBatchOptions<Msg, T>
) => {
  const { entry, expanded } = opts
  const ringState: RingGlyphState = entry.status === "running" ? "working" : "semantic"
  const ringTone: RingGlyphTone | undefined = entry.status === "running" ? undefined : "ok"
  const panelId = `${opts.testIdPrefix ?? "tool-batch"}-panel-${entry.batchId}`
  let batchDiffAdds = 0
  let batchDiffDels = 0
  for (const it of entry.items) {
    if (it.fileDiff && typeof it.fileDiff === "object") {
      const fd = it.fileDiff as { readonly additions?: unknown; readonly deletions?: unknown }
      if (typeof fd.additions === "number" && Number.isFinite(fd.additions)) {
        batchDiffAdds += fd.additions
      }
      if (typeof fd.deletions === "number" && Number.isFinite(fd.deletions)) {
        batchDiffDels += fd.deletions
      }
    } else if (
      typeof it.diffAdds === "number" &&
      typeof it.diffDels === "number" &&
      Number.isFinite(it.diffAdds) &&
      Number.isFinite(it.diffDels)
    ) {
      batchDiffAdds += it.diffAdds
      batchDiffDels += it.diffDels
    }
  }
  const hasBatchDiffStats = batchDiffAdds > 0 || batchDiffDels > 0

  return h.div
    .key(entry.batchId)
    .class("pm-tool-batch")
    .attrs({
      "data-tool-batch-id": entry.batchId,
      "data-expanded": expanded ? "true" : "false",
      "data-testid": `${opts.testIdPrefix ?? "tool-batch"}-${entry.batchId}`,
      style: [
        "display:flex",
        "flex-direction:column",
        "border-top:1px solid var(--oa-hairline-subtle)",
        "border-bottom:1px solid var(--oa-hairline-subtle)",
        "background:transparent",
        "font-family:var(--font-sans)"
      ].join(";")
    })
    .children(
      h.button
        .class("pm-tool-batch-toggle")
        .attrs({
          type: "button",
          "aria-expanded": expanded ? "true" : "false",
          "aria-controls": panelId,
          "aria-label": `${entry.summaryPrimary} ${entry.summaryMuted}`,
          "data-testid": `${opts.testIdPrefix ?? "tool-batch"}-toggle-${entry.batchId}`,
          style: [
            "display:flex",
            "align-items:center",
            "justify-content:space-between",
            "gap:10px",
            "width:100%",
            "min-height:44px",
            "padding:8px 12px",
            "border:0",
            "background:transparent",
            "color:var(--oa-ink-primary)",
            "font-family:var(--font-sans)",
            "font-size:var(--text-ui, 13px)",
            "text-align:left",
            "cursor:pointer"
          ].join(";")
        })
        .on("click", () => opts.onToggle(entry.batchId))
        .children(
          h.span
            .attrs({
              style: "display:inline-flex;align-items:center;gap:8px;min-width:0;font-variant-numeric:tabular-nums"
            })
            .children(
              RingGlyph(h, {
                state: ringState,
                tone: ringTone,
                size: 10,
                decorative: true
              }),
              entry.status === "running" && entry.runningStartedAtMs !== undefined
                ? h.span
                    .attrs({
                      style:
                        "display:inline-flex;align-items:center;gap:6px;min-width:0;font-variant-numeric:tabular-nums"
                    })
                    .children(
                      h.span
                        .attrs({ style: "color:var(--oa-ink-primary)" })
                        .children(entry.summaryPrimary),
                      h.span
                        .attrs({
                          "aria-hidden": "true",
                          style: "color:var(--oa-ink-muted)"
                        })
                        .children("·"),
                      h.span
                        .class("pm-tool-duration-live")
                        .attrs({
                          "data-live-since": String(entry.runningStartedAtMs),
                          "data-live-prefix": entry.batchId.startsWith("worklog:")
                            ? "Working "
                            : "Running ",
                          "data-testid": `${opts.testIdPrefix ?? "tool-batch"}-live-timer-${entry.batchId}`,
                          style: "color:var(--oa-ink-muted)"
                        })
                        .children(entry.summaryMuted)
                    )
                : InlinePair(h, {
                    primary: entry.summaryPrimary,
                    muted: entry.summaryMuted,
                    separator: "·",
                    size: "ui"
                  })
            ),
          h.span
            .attrs({
              "aria-hidden": "true",
              style:
                "display:inline-flex;align-items:center;gap:8px;color:var(--oa-ink-muted);font-size:var(--text-micro, 12px);flex-shrink:0;font-variant-numeric:tabular-nums"
            })
            .children(
              hasBatchDiffStats
                ? h.span
                    .attrs({
                      style:
                        "display:inline-flex;align-items:center;gap:4px;font-family:var(--font-mono)"
                    })
                    .children(
                      h.span
                        .attrs({ style: "color:var(--oa-sem-ok)" })
                        .children(`+${batchDiffAdds}`),
                      h.span
                        .attrs({ style: "color:var(--oa-sem-alert)" })
                        .children(`-${batchDiffDels}`)
                    )
                : null,
              h.span(expanded ? "Hide" : "Show")
            )
        ),
      expanded
        ? h.div
          .attrs({
            id: panelId,
            role: "region",
            "aria-label": `${entry.summaryPrimary} details`,
            "data-testid": `${opts.testIdPrefix ?? "tool-batch"}-items-${entry.batchId}`,
            style: [
              "display:flex",
              "flex-direction:column",
              "gap:4px",
              "padding:4px 12px 10px 24px",
              "border-top:1px solid var(--oa-hairline-subtle)"
            ].join(";")
          })
          .children(...entry.items.map((item) => opts.renderItem(item)))
        : null
    )
}
