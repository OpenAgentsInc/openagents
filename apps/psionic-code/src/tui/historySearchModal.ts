/**
 * Layer 7 — Interactive Fuzzy `HistorySearchModal` (`Ctrl+R` Expanded Modal, `R2-27`).
 *
 * Built on `src/tui/modalPrimitives.ts` (`TabbedModalFrame`, `ModalOverlayDescriptor`).
 * Browses prompt history with fuzzy matching, deduplication with occurrence counts,
 * human relative timestamps, mode badges (`prompt` / `!bash` / `/cmd`), wrapped
 * multi-line preview scrolling, `Ctrl+R` next-match cycling, and `Enter` / `Tab`
 * accept-for-edit.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { PromptHistoryMode, PromptHistoryPasteRef, PromptHistoryRecord } from "../chat/history.ts"
import { fuzzyScoreMatch } from "./globalSearchModal.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type HistorySearchTabId = "all" | "prompt" | "bash" | "command"

export interface DeduplicatedHistoryEntry {
  readonly id: string
  readonly display: string
  readonly mode: PromptHistoryMode
  readonly timestamp: number
  readonly occurrenceCount: number
  readonly project?: string | undefined
  readonly sessionId?: string | undefined
  readonly pastedContents?: ReadonlyArray<PromptHistoryPasteRef> | undefined
}

export interface HistorySearchMatch {
  readonly entry: DeduplicatedHistoryEntry
  readonly score: number
  readonly matchedIndices: ReadonlyArray<number>
  readonly relativeTime: string
  readonly modeBadge: string
}

export interface HistorySearchModalState {
  readonly activeTabId: HistorySearchTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<HistorySearchTabId>>
  readonly query: string
  readonly totalDeduplicated: number
  readonly matches: ReadonlyArray<HistorySearchMatch>
  readonly selectedIndex: number
  readonly listScrollOffset: number
  readonly maxVisibleRows: number
  readonly previewScrollOffset: number
  readonly previewViewportLines: number
  readonly previewLines: ReadonlyArray<string>
}

export type HistorySearchModalResult =
  | { readonly action: "close" }
  | {
      readonly action: "accept"
      readonly acceptMode: "edit" | "submit"
      readonly trigger: "enter" | "tab"
      readonly text: string
      readonly entry: DeduplicatedHistoryEntry
    }

export interface CreateHistorySearchModalOptions {
  readonly records: ReadonlyArray<PromptHistoryRecord>
  readonly initialQuery?: string | undefined
  readonly initialTab?: HistorySearchTabId | undefined
  /**
   * When `false` (default), both `Enter` and `Tab` accept-for-edit into the composer
   * so recalled `!bash` or prompt drafts can be reviewed safely before submission.
   * When `true`, `Enter` returns `acceptMode: "submit"` while `Tab` returns `"edit"`.
   */
  readonly submitOnEnter?: boolean | undefined
  readonly maxVisibleRows?: number | undefined
  readonly previewViewportLines?: number | undefined
  readonly previewWrapWidth?: number | undefined
  readonly now?: (() => number) | undefined
  readonly onAccept?: ((result: Extract<HistorySearchModalResult, { action: "accept" }>) => void) | undefined
  readonly onClose?: ((result: HistorySearchModalResult | undefined) => void) | undefined
  readonly onChange?: (() => void) | undefined
}

// ---------------------------------------------------------------------------
// Formatting, Mode Badges & Deduplication Helpers
// ---------------------------------------------------------------------------

export function classifyHistoryRecordMode(record: PromptHistoryRecord): PromptHistoryMode {
  if (record.mode) return record.mode
  const trimmed = record.display.trimStart()
  if (trimmed.startsWith("!")) return "bash"
  if (trimmed.startsWith("/")) return "command"
  return "prompt"
}

export function formatHistoryModeBadge(mode: PromptHistoryMode): string {
  switch (mode) {
    case "bash":
      return "!bash"
    case "command":
      return "/cmd"
    case "prompt":
      return "prompt"
  }
}

/**
 * Format a millisecond epoch timestamp into a concise relative human string.
 */
export function formatRelativeTimestamp(
  timestampMs: number,
  nowMs: number = Date.now()
): string {
  // Legacy history.json entries used 1-based synthetic sequence numbers
  if (!Number.isFinite(timestampMs) || timestampMs <= 10_000) {
    return "earlier"
  }
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1_000))
  if (diffSec < 45) return "just now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return `${diffHours}h ago`
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays === 1) return "yesterday"
  if (diffDays < 14) return `${diffDays}d ago`
  const diffWeeks = Math.floor(diffDays / 7)
  if (diffWeeks < 8) return `${diffWeeks}w ago`
  const diffMonths = Math.floor(diffDays / 30)
  if (diffMonths < 12) return `${diffMonths}mo ago`
  const diffYears = Math.floor(diffDays / 365)
  return `${diffYears}y ago`
}

/**
 * Deduplicate prompt history records by `(mode, trimmed display)`, keeping the
 * newest timestamp and tracking total occurrence count, ordered newest-first.
 */
export function deduplicateHistoryRecords(
  records: ReadonlyArray<PromptHistoryRecord>
): ReadonlyArray<DeduplicatedHistoryEntry> {
  const byKey = new Map<
    string,
    {
      display: string
      mode: PromptHistoryMode
      timestamp: number
      occurrenceCount: number
      project?: string | undefined
      sessionId?: string | undefined
      pastedContents?: ReadonlyArray<PromptHistoryPasteRef> | undefined
      order: number
    }
  >()

  let order = 0
  for (const record of records) {
    const display = record.display.trim()
    if (display.length === 0) continue
    order += 1
    const mode = classifyHistoryRecordMode(record)
    const key = `${mode}\0${display}`
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, {
        display,
        mode,
        timestamp: record.timestamp,
        occurrenceCount: 1,
        project: record.project,
        sessionId: record.sessionId,
        pastedContents: record.pastedContents,
        order
      })
      continue
    }
    existing.occurrenceCount += 1
    if (record.timestamp >= existing.timestamp) {
      existing.timestamp = record.timestamp
      existing.project = record.project ?? existing.project
      existing.sessionId = record.sessionId ?? existing.sessionId
      existing.pastedContents = record.pastedContents ?? existing.pastedContents
      existing.order = order
    }
  }

  return [...byKey.values()]
    .sort((a, b) => b.timestamp - a.timestamp || b.order - a.order)
    .map((item, idx) => ({
      id: `hist-${idx}-${item.timestamp}`,
      display: item.display,
      mode: item.mode,
      timestamp: item.timestamp,
      occurrenceCount: item.occurrenceCount,
      ...(item.project !== undefined ? { project: item.project } : {}),
      ...(item.sessionId !== undefined ? { sessionId: item.sessionId } : {}),
      ...(item.pastedContents !== undefined ? { pastedContents: item.pastedContents } : {})
    }))
}

export function buildHistorySearchTabs(
  entries: ReadonlyArray<DeduplicatedHistoryEntry>
): ReadonlyArray<ModalTabSpec<HistorySearchTabId>> {
  const count = (mode: PromptHistoryMode) => entries.filter((e) => e.mode === mode).length
  return [
    { id: "all", label: "All", badge: String(entries.length) },
    { id: "prompt", label: "Prompts", badge: String(count("prompt")) },
    { id: "bash", label: "!Bash", badge: String(count("bash")) },
    { id: "command", label: "/Cmd", badge: String(count("command")) }
  ]
}

export function searchDeduplicatedHistory(
  entries: ReadonlyArray<DeduplicatedHistoryEntry>,
  query: string,
  tab: HistorySearchTabId,
  nowMs: number = Date.now()
): ReadonlyArray<HistorySearchMatch> {
  const scoped = tab === "all" ? entries : entries.filter((e) => e.mode === tab)
  const trimmed = query.trim()

  if (trimmed.length === 0) {
    return scoped.map((entry, idx) => ({
      entry,
      score: scoped.length - idx,
      matchedIndices: [],
      relativeTime: formatRelativeTimestamp(entry.timestamp, nowMs),
      modeBadge: formatHistoryModeBadge(entry.mode)
    }))
  }

  const out: Array<HistorySearchMatch> = []
  for (const entry of scoped) {
    const scored = fuzzyScoreMatch(trimmed, entry.display)
    if (!scored.matched) continue
    out.push({
      entry,
      score: scored.score,
      matchedIndices: scored.matchedIndices,
      relativeTime: formatRelativeTimestamp(entry.timestamp, nowMs),
      modeBadge: formatHistoryModeBadge(entry.mode)
    })
  }

  out.sort((a, b) => b.score - a.score || b.entry.timestamp - a.entry.timestamp)
  return out
}

function wrapPreviewText(text: string, width: number): ReadonlyArray<string> {
  const safeWidth = Math.max(20, Math.floor(width))
  const lines: Array<string> = []
  for (const rawLine of text.replace(/\r\n/g, "\n").split("\n")) {
    if (rawLine.length <= safeWidth) {
      lines.push(rawLine)
      continue
    }
    let remaining = rawLine
    while (remaining.length > safeWidth) {
      lines.push(remaining.slice(0, safeWidth))
      remaining = remaining.slice(safeWidth)
    }
    if (remaining.length > 0) lines.push(remaining)
  }
  return lines
}

function computeHistoryWindow(
  selectedIndex: number,
  currentOffset: number,
  total: number,
  maxVisible: number
): number {
  if (total <= maxVisible) return 0
  let offset = Math.max(0, Math.min(currentOffset, total - maxVisible))
  if (selectedIndex < offset) offset = selectedIndex
  if (selectedIndex >= offset + maxVisible) offset = selectedIndex - maxVisible + 1
  return Math.max(0, Math.min(offset, total - maxVisible))
}

export function getHistorySearchModalHints(
  submitOnEnter: boolean = false
): ReadonlyArray<ModalActionHint> {
  return [
    { key: "↑↓/Ctrl+R", label: "navigate" },
    { key: "Shift+Tab", label: "mode filter" },
    { key: "Enter", label: submitOnEnter ? "run" : "edit", emphasized: true },
    { key: "Tab", label: "edit" },
    { key: "Esc", label: "close" }
  ]
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export class HistorySearchModalController {
  private readonly dedupedEntries: ReadonlyArray<DeduplicatedHistoryEntry>
  private readonly options: CreateHistorySearchModalOptions
  private readonly now: () => number
  private readonly submitOnEnter: boolean
  private previewWrapWidth: number
  private state: HistorySearchModalState

  constructor(options: CreateHistorySearchModalOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.submitOnEnter = options.submitOnEnter === true
    this.previewWrapWidth = Math.max(30, Math.floor(options.previewWrapWidth ?? 76))
    this.dedupedEntries = deduplicateHistoryRecords(options.records)

    const activeTabId = options.initialTab ?? "all"
    const query = options.initialQuery ?? ""
    const maxVisibleRows = Math.max(3, Math.floor(options.maxVisibleRows ?? 10))
    const previewViewportLines = Math.max(2, Math.floor(options.previewViewportLines ?? 6))
    const tabs = buildHistorySearchTabs(this.dedupedEntries)

    this.state = this.recompute({
      activeTabId,
      tabs,
      query,
      totalDeduplicated: this.dedupedEntries.length,
      matches: [],
      selectedIndex: 0,
      listScrollOffset: 0,
      maxVisibleRows,
      previewScrollOffset: 0,
      previewViewportLines,
      previewLines: []
    })
  }

  private buildPreviewLines(match: HistorySearchMatch | undefined): ReadonlyArray<string> {
    if (!match) return ["No matching history entries."]
    const headerParts = [
      `[${match.modeBadge}]`,
      match.relativeTime,
      ...(match.entry.occurrenceCount > 1 ? [`×${match.entry.occurrenceCount}`] : []),
      ...(match.entry.pastedContents && match.entry.pastedContents.length > 0
        ? [`${match.entry.pastedContents.length} paste pill(s)`]
        : [])
    ]
    return [
      headerParts.join(" · "),
      ...wrapPreviewText(match.entry.display, this.previewWrapWidth)
    ]
  }

  private recompute(draft: HistorySearchModalState): HistorySearchModalState {
    const matches = searchDeduplicatedHistory(
      this.dedupedEntries,
      draft.query,
      draft.activeTabId,
      this.now()
    )
    const selectedIndex =
      matches.length === 0 ? 0 : Math.max(0, Math.min(draft.selectedIndex, matches.length - 1))
    const listScrollOffset = computeHistoryWindow(
      selectedIndex,
      draft.listScrollOffset,
      matches.length,
      draft.maxVisibleRows
    )
    const previewLines = this.buildPreviewLines(matches[selectedIndex])
    const maxPreviewScroll = Math.max(0, previewLines.length - draft.previewViewportLines)
    const previewScrollOffset = Math.max(0, Math.min(draft.previewScrollOffset, maxPreviewScroll))

    return {
      ...draft,
      matches,
      selectedIndex,
      listScrollOffset,
      previewScrollOffset,
      previewLines
    }
  }

  private update(patch: Partial<HistorySearchModalState>): void {
    this.state = this.recompute({ ...this.state, ...patch })
    this.options.onChange?.()
  }

  getState(): HistorySearchModalState {
    return this.state
  }

  getSelectedMatch(): HistorySearchMatch | undefined {
    return this.state.matches[this.state.selectedIndex]
  }

  getTabbedFrame(): TabbedModalFrame<HistorySearchTabId> {
    return {
      title: "Prompt History Search",
      subtitle: `${this.state.matches.length} of ${this.state.totalDeduplicated} unique entries`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getHistorySearchModalHints(this.submitOnEnter),
      scrollOffset: this.state.listScrollOffset
    }
  }

  private acceptSelected(
    trigger: "enter" | "tab"
  ): ModalKeyResult<HistorySearchModalResult> {
    const selected = this.getSelectedMatch()
    if (!selected) return { handled: true, redraw: false }
    const acceptMode: "edit" | "submit" =
      trigger === "enter" && this.submitOnEnter ? "submit" : "edit"
    const result: Extract<HistorySearchModalResult, { action: "accept" }> = {
      action: "accept",
      acceptMode,
      trigger,
      text: selected.entry.display,
      entry: selected.entry
    }
    this.options.onAccept?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<HistorySearchModalResult> {
    const name = key.name ?? ""

    if (name === "escape") {
      return { handled: true, close: true, result: { action: "close" } }
    }

    // Shift+Tab or Ctrl+Left/Right cycles mode filter tabs (`All | Prompts | !Bash | /Cmd`)
    if (name === "tab" && key.shift) {
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, 1)
      this.update({ activeTabId: nextTab, selectedIndex: 0, listScrollOffset: 0, previewScrollOffset: 0 })
      return { handled: true, redraw: true }
    }

    if ((key.ctrl || key.meta) && (name === "left" || name === "right")) {
      const dir = name === "left" ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.update({ activeTabId: nextTab, selectedIndex: 0, listScrollOffset: 0, previewScrollOffset: 0 })
      return { handled: true, redraw: true }
    }

    // Tab accepts selected history entry for editing in composer
    if (name === "tab") {
      return this.acceptSelected("tab")
    }

    // Enter accepts selected history entry (edit by default, or submit if configured)
    if (name === "return" || name === "enter") {
      return this.acceptSelected("enter")
    }

    // Ctrl+R inside modal cycles to next older match
    if (key.ctrl && name === "r") {
      if (this.state.matches.length > 0) {
        const nextIdx = (this.state.selectedIndex + 1) % this.state.matches.length
        this.update({ selectedIndex: nextIdx, previewScrollOffset: 0 })
      }
      return { handled: true, redraw: true }
    }

    if (name === "up" || (key.ctrl && name === "p")) {
      if (this.state.matches.length > 0) {
        const nextIdx =
          (this.state.selectedIndex - 1 + this.state.matches.length) % this.state.matches.length
        this.update({ selectedIndex: nextIdx, previewScrollOffset: 0 })
      }
      return { handled: true, redraw: true }
    }

    if (name === "down" || (key.ctrl && name === "n")) {
      if (this.state.matches.length > 0) {
        const nextIdx = (this.state.selectedIndex + 1) % this.state.matches.length
        this.update({ selectedIndex: nextIdx, previewScrollOffset: 0 })
      }
      return { handled: true, redraw: true }
    }

    if (name === "pageup") {
      this.update({
        previewScrollOffset: Math.max(0, this.state.previewScrollOffset - this.state.previewViewportLines)
      })
      return { handled: true, redraw: true }
    }

    if (name === "pagedown") {
      this.update({
        previewScrollOffset: this.state.previewScrollOffset + this.state.previewViewportLines
      })
      return { handled: true, redraw: true }
    }

    if (name === "backspace") {
      if (this.state.query.length > 0) {
        this.update({
          query: this.state.query.slice(0, -1),
          selectedIndex: 0,
          listScrollOffset: 0,
          previewScrollOffset: 0
        })
      }
      return { handled: true, redraw: true }
    }

    if (key.ctrl && name === "u") {
      this.update({ query: "", selectedIndex: 0, listScrollOffset: 0, previewScrollOffset: 0 })
      return { handled: true, redraw: true }
    }

    if (key.ctrl && name === "w") {
      const nextQuery = this.state.query.replace(/\S+\s*$/, "")
      this.update({ query: nextQuery, selectedIndex: 0, listScrollOffset: 0, previewScrollOffset: 0 })
      return { handled: true, redraw: true }
    }

    const ch = key.sequence ?? key.raw ?? (name.length === 1 ? name : "")
    if (!key.ctrl && !key.meta && ch.length === 1 && ch >= " " && ch !== "\x7f") {
      this.update({
        query: this.state.query + ch,
        selectedIndex: 0,
        listScrollOffset: 0,
        previewScrollOffset: 0
      })
      return { handled: true, redraw: true }
    }

    return { handled: false }
  }

  onResize(cols: number, rows: number): void {
    const nextWrap = Math.max(30, cols - 8)
    const nextRows = Math.max(4, Math.min(16, Math.floor((rows - 12) * 0.55)))
    const nextPreview = Math.max(2, Math.min(10, Math.floor((rows - 12) * 0.35)))
    this.previewWrapWidth = nextWrap
    this.update({ maxVisibleRows: nextRows, previewViewportLines: nextPreview })
  }

  toOverlayDescriptor(): ModalOverlayDescriptor<HistorySearchModalState, HistorySearchModalResult> {
    return {
      id: "history-search-modal",
      kind: "history-search",
      title: "Prompt History Search",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.options.onClose?.(result),
      onResize: (cols, rows) => this.onResize(cols, rows)
    }
  }
}

export function createHistorySearchModal(
  options: CreateHistorySearchModalOptions
): HistorySearchModalController {
  return new HistorySearchModalController(options)
}

// ---------------------------------------------------------------------------
// OpenTUI Renderer
// ---------------------------------------------------------------------------

export function renderHistorySearchModal(
  renderer: CliRenderer,
  state: HistorySearchModalState,
  theme: PsionicThemeTokens
): BoxRenderable {
  const root = new BoxRenderable(renderer, {
    id: "history-search-modal-root",
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border.promptActive,
    backgroundColor: theme.surface.ground,
    paddingLeft: 1,
    paddingRight: 1,
    paddingTop: 1,
    paddingBottom: 1,
    flexDirection: "column",
    gap: 1
  })

  const tabLine = state.tabs
    .map((tab) => {
      const active = tab.id === state.activeTabId
      const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
      return active ? `[${label}]` : ` ${label} `
    })
    .join(" ")

  root.add(
    new TextRenderable(renderer, {
      id: "history-search-title",
      content: t`${bold(fg(theme.text.accent)("History Search (Ctrl+R)"))} ${fg(theme.text.muted)(tabLine)}`
    })
  )

  const queryDisplay = state.query.length > 0 ? state.query : "Fuzzy filter prompt & !bash history…"
  const queryColor = state.query.length > 0 ? theme.text.primary : theme.text.muted
  root.add(
    new TextRenderable(renderer, {
      id: "history-search-query",
      content: t`${fg(theme.text.accent)(PSIONIC_GLYPHS.pointer)} ${fg(queryColor)(queryDisplay)}`
    })
  )

  const listBox = new BoxRenderable(renderer, {
    id: "history-search-list",
    flexDirection: "column"
  })

  const visible = state.matches.slice(
    state.listScrollOffset,
    state.listScrollOffset + state.maxVisibleRows
  )

  if (visible.length === 0) {
    listBox.add(
      new TextRenderable(renderer, {
        id: "history-search-empty",
        content: t`${fg(theme.text.muted)("No history entries match your query.")}`
      })
    )
  } else {
    visible.forEach((match, idx) => {
      const absIdx = state.listScrollOffset + idx
      const selected = absIdx === state.selectedIndex
      const marker = selected ? PSIONIC_GLYPHS.pointer : " "
      const oneLine = match.entry.display.replace(/\s+/g, " ").trim()
      const clipped = oneLine.length > 60 ? `${oneLine.slice(0, 59)}…` : oneLine
      const repeatBadge =
        match.entry.occurrenceCount > 1 ? ` ×${match.entry.occurrenceCount}` : ""
      const rowText = `${marker} [${match.modeBadge}] ${clipped} (${match.relativeTime}${repeatBadge})`
      const badgeColor =
        match.entry.mode === "bash"
          ? theme.feedback.warning
          : match.entry.mode === "command"
            ? theme.feedback.info
            : theme.text.primary
      listBox.add(
        new TextRenderable(renderer, {
          id: `history-search-row-${absIdx}`,
          content: selected
            ? t`${bold(fg(theme.text.accent)(rowText))}`
            : t`${fg(badgeColor)(rowText)}`
        })
      )
    })
  }
  root.add(listBox)

  // Wrapped preview box
  const previewSlice = state.previewLines.slice(
    state.previewScrollOffset,
    state.previewScrollOffset + state.previewViewportLines
  )
  const previewBox = new BoxRenderable(renderer, {
    id: "history-search-preview",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "column"
  })
  previewBox.add(
    new TextRenderable(renderer, {
      id: "history-search-preview-body",
      content: t`${fg(theme.text.secondary)(previewSlice.join("\n"))}`
    })
  )
  root.add(previewBox)

  root.add(
    new TextRenderable(renderer, {
      id: "history-search-hints",
      content: t`${fg(theme.text.muted)(formatModalActionHints(getHistorySearchModalHints()))}`
    })
  )

  return root
}
