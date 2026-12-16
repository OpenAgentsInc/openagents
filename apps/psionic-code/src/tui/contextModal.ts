/**
 * Layer 7 — Interactive `/context` 10×10 Colored Token-Budget Modal (`R2-11`).
 *
 * Consumes `calculateContextBreakdown()` (`src/chat/contextBreakdown.ts`) directly
 * and renders:
 * - The 10×10 semantically colored token-budget glyph grid (highlighting cells
 *   belonging to the focused category)
 * - Per-category token count, percentage, and grid-cell legend
 * - Expandable itemized per-category breakdown (tools, MCP tools, instructions,
 *   skills, message roles, reasoning/attachments)
 * - Context-pressure advisories and quick actions (`/compact`, `/mcp`, refresh)
 *
 * Built on `modalPrimitives.ts` (`ModalOverlayDescriptor`) and `theme.ts`.
 */
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer,
  type TextChunk
} from "@opentui/core"
import {
  calculateContextBreakdown,
  formatCompactTokens,
  type ContextBreakdownInput,
  type ContextBreakdownReport,
  type ContextCategoryBreakdown,
  type ContextCategoryId,
  type ContextGridCell
} from "../chat/contextBreakdown.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type ContextModalAction = "close" | "compact" | "open-mcp"

export interface ContextModalResult {
  readonly action: ContextModalAction
  readonly report: ContextBreakdownReport
}

export interface ContextModalState {
  readonly report: ContextBreakdownReport
  readonly selectedCategoryIndex: number
  readonly expandedCategoryId?: ContextCategoryId | undefined
  readonly showAllItems: boolean
  readonly itemScrollOffset: number
  readonly maxVisibleItems: number
  readonly cols: number
  readonly rows: number
  readonly notice?: string | undefined
}

export interface CreateContextModalOptions {
  /** Precomputed report OR raw breakdown input passed directly to `calculateContextBreakdown()`. */
  readonly report?: ContextBreakdownReport | undefined
  readonly input?: ContextBreakdownInput | undefined
  readonly maxVisibleItems?: number | undefined
  readonly cols?: number | undefined
  readonly rows?: number | undefined
  readonly onRefresh?: (() => ContextBreakdownReport | ContextBreakdownInput) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: ContextModalResult) => void) | undefined
}

const CONTEXT_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓/jk", label: "category" },
  { key: "Enter/Space", label: "expand items", emphasized: true },
  { key: "a", label: "all items" },
  { key: "c", label: "compact" },
  { key: "m", label: "mcp" },
  { key: "r", label: "refresh" },
  { key: "Esc/q", label: "close" }
]

/**
 * Map a `ContextCategoryBreakdown.colorToken` onto semantic `PsionicThemeTokens`.
 */
export function resolveContextCategoryColor(
  colorToken: string,
  theme: PsionicThemeTokens
): string {
  switch (colorToken) {
    case "accent":
      return theme.text.accent
    case "info":
      return theme.feedback.info
    case "mcp":
      return theme.syntax.fn
    case "success":
      return theme.feedback.success
    case "skill":
      return theme.syntax.type
    case "primary":
      return theme.text.primary
    case "warning":
      return theme.feedback.warning
    case "muted":
      return theme.text.muted
    case "dim":
      return theme.text.subtle
    default:
      return theme.text.secondary
  }
}

/**
 * Slice `report.grid` into rows of `report.gridCols` (default 10×10).
 */
export function getContextGridRows(
  report: ContextBreakdownReport
): ReadonlyArray<ReadonlyArray<ContextGridCell>> {
  const cols = Math.max(1, report.gridCols)
  const rows: Array<ReadonlyArray<ContextGridCell>> = []
  for (let offset = 0; offset < report.grid.length; offset += cols) {
    rows.push(report.grid.slice(offset, offset + cols))
  }
  return rows
}

/**
 * Build a styled OpenTUI `StyledText` row for one line of the 10×10 context grid.
 */
export function buildContextGridRowStyledText(
  rowCells: ReadonlyArray<ContextGridCell>,
  theme: PsionicThemeTokens,
  highlightedCategoryId?: ContextCategoryId
): StyledText {
  const chunks: Array<TextChunk> = []
  for (let i = 0; i < rowCells.length; i += 1) {
    const cell = rowCells[i]!
    const color = resolveContextCategoryColor(cell.colorToken, theme)
    const isHighlighted =
      highlightedCategoryId !== undefined && cell.categoryId === highlightedCategoryId
    const chunk = isHighlighted ? bold(fg(color)(cell.glyph)) : fg(color)(cell.glyph)
    chunks.push(chunk)
    if (i < rowCells.length - 1) {
      chunks.push({ __isChunk: true, text: " " })
    }
  }
  return new StyledText(chunks)
}

/**
 * Compact one-line summary for header or non-interactive fallback.
 */
export function formatContextModalSummary(report: ContextBreakdownReport): string {
  const modelPart = report.model ? `${report.model} · ` : ""
  return `${modelPart}${formatCompactTokens(report.usedTokens)} / ${formatCompactTokens(report.contextWindowTokens)} tokens (${report.usedPercent.toFixed(1)}%) · ${formatCompactTokens(report.untilAutocompactTokens)} until autocompact`
}

function resolveReportFromOptions(options: {
  readonly report?: ContextBreakdownReport | undefined
  readonly input?: ContextBreakdownInput | undefined
}): ContextBreakdownReport {
  if (options.report) return options.report
  if (options.input) return calculateContextBreakdown(options.input)
  return calculateContextBreakdown({ contextWindowTokens: 128_000 })
}

export function createContextModalState(
  options: CreateContextModalOptions = {}
): ContextModalState {
  const report = resolveReportFromOptions(options)
  const firstNonEmpty = report.categories.findIndex((c) => c.tokens > 0 && c.id !== "free_space")
  return {
    report,
    selectedCategoryIndex: firstNonEmpty >= 0 ? firstNonEmpty : 0,
    expandedCategoryId: undefined,
    showAllItems: false,
    itemScrollOffset: 0,
    maxVisibleItems: Math.max(1, options.maxVisibleItems ?? 8),
    cols: Math.max(40, options.cols ?? 100),
    rows: Math.max(16, options.rows ?? 30),
    notice: undefined
  }
}

export class ContextModalController {
  private state: ContextModalState
  private readonly onRefresh?: (() => ContextBreakdownReport | ContextBreakdownInput) | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: ContextModalResult) => void) | undefined

  constructor(options: CreateContextModalOptions = {}) {
    this.state = createContextModalState(options)
    this.onRefresh = options.onRefresh
    this.onChange = options.onChange
    this.onClose = options.onClose
  }

  getState(): ContextModalState {
    return this.state
  }

  getSelectedCategory(): ContextCategoryBreakdown | undefined {
    return this.state.report.categories[this.state.selectedCategoryIndex]
  }

  /**
   * Update the modal with a newly computed report or raw breakdown input.
   */
  setReport(reportOrInput: ContextBreakdownReport | ContextBreakdownInput): ContextBreakdownReport {
    const report =
      "grid" in reportOrInput && "categories" in reportOrInput
        ? reportOrInput
        : calculateContextBreakdown(reportOrInput)
    const maxIdx = Math.max(0, report.categories.length - 1)
    const selectedCategoryIndex = Math.min(this.state.selectedCategoryIndex, maxIdx)
    this.state = {
      ...this.state,
      report,
      selectedCategoryIndex,
      itemScrollOffset: 0,
      notice: "Context breakdown refreshed"
    }
    this.onChange?.()
    return report
  }

  resize(cols: number, rows: number): void {
    this.state = {
      ...this.state,
      cols: Math.max(40, Math.floor(cols)),
      rows: Math.max(16, Math.floor(rows))
    }
    this.onChange?.()
  }

  private resolveAndClose(action: ContextModalAction): ModalKeyResult<ContextModalResult> {
    const result: ContextModalResult = { action, report: this.state.report }
    this.onClose?.(result)
    return { handled: true, close: true, result }
  }

  private getActiveItemCount(): number {
    if (this.state.showAllItems) {
      return this.state.report.categories.reduce((acc, cat) => acc + cat.items.length, 0)
    }
    if (!this.state.expandedCategoryId) return 0
    const cat = this.state.report.categories.find((c) => c.id === this.state.expandedCategoryId)
    return cat ? cat.items.length : 0
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<ContextModalResult> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return this.resolveAndClose("close")
    }
    if (name === "escape" || (!key.ctrl && !key.meta && seq === "q")) {
      return this.resolveAndClose("close")
    }

    const totalCategories = this.state.report.categories.length
    if (totalCategories > 0 && (name === "up" || (!key.ctrl && !key.meta && seq === "k"))) {
      const next = (this.state.selectedCategoryIndex - 1 + totalCategories) % totalCategories
      this.state = {
        ...this.state,
        selectedCategoryIndex: next,
        itemScrollOffset: 0,
        notice: undefined
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (totalCategories > 0 && (name === "down" || (!key.ctrl && !key.meta && seq === "j"))) {
      const next = (this.state.selectedCategoryIndex + 1) % totalCategories
      this.state = {
        ...this.state,
        selectedCategoryIndex: next,
        itemScrollOffset: 0,
        notice: undefined
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "home") {
      this.state = { ...this.state, selectedCategoryIndex: 0, itemScrollOffset: 0, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "end" && totalCategories > 0) {
      this.state = {
        ...this.state,
        selectedCategoryIndex: totalCategories - 1,
        itemScrollOffset: 0,
        notice: undefined
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "return" || name === "kpenter" || name === "space" || seq === " ") {
      const selected = this.getSelectedCategory()
      if (!selected) return { handled: true, redraw: false }
      const nextExpanded =
        this.state.expandedCategoryId === selected.id ? undefined : selected.id
      const notice =
        nextExpanded && selected.items.length === 0
          ? `No itemized entries for ${selected.label}`
          : undefined
      this.state = {
        ...this.state,
        expandedCategoryId: nextExpanded,
        showAllItems: false,
        itemScrollOffset: 0,
        notice
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "a") {
      this.state = {
        ...this.state,
        showAllItems: !this.state.showAllItems,
        expandedCategoryId: undefined,
        itemScrollOffset: 0,
        notice: undefined
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "pagedown" || (!key.ctrl && !key.meta && seq === "]")) {
      const itemCount = this.getActiveItemCount()
      const maxOffset = Math.max(0, itemCount - this.state.maxVisibleItems)
      const nextOffset = Math.min(maxOffset, this.state.itemScrollOffset + this.state.maxVisibleItems)
      this.state = { ...this.state, itemScrollOffset: nextOffset }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "pageup" || (!key.ctrl && !key.meta && seq === "[")) {
      const nextOffset = Math.max(0, this.state.itemScrollOffset - this.state.maxVisibleItems)
      this.state = { ...this.state, itemScrollOffset: nextOffset }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "r") {
      if (this.onRefresh) {
        this.setReport(this.onRefresh())
      } else {
        this.state = { ...this.state, notice: "Refresh callback not configured" }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "c") {
      return this.resolveAndClose("compact")
    }

    if (!key.ctrl && !key.meta && seq === "m") {
      return this.resolveAndClose("open-mcp")
    }

    return { handled: true, redraw: false }
  }
}

export function createContextModalDescriptor(
  options: CreateContextModalOptions = {}
): {
  readonly controller: ContextModalController
  readonly descriptor: ModalOverlayDescriptor<ContextModalState, ContextModalResult>
} {
  const controller = new ContextModalController(options)
  const descriptor: ModalOverlayDescriptor<ContextModalState, ContextModalResult> = {
    id: "context-modal",
    kind: "context",
    title: "Context Usage",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (cols, rows) => controller.resize(cols, rows)
  }
  return { controller, descriptor }
}

/**
 * Render the interactive `/context` 10×10 colored grid & legend modal into `container`.
 */
export function renderContextModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: ContextModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const { report } = state
  const selectedCategory = report.categories[state.selectedCategoryIndex]
  const pctColor =
    report.usedTokens > report.contextWindowTokens
      ? theme.feedback.error
      : report.usedPercent >= 75
        ? theme.feedback.warning
        : theme.feedback.success

  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.text.accent
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  // Title + headline stats
  const modelSuffix = report.model ? ` · ${report.model}` : ""
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Context Usage"))}${fg(theme.text.muted)(modelSuffix)}  ${bold(fg(pctColor)(`${formatCompactTokens(report.usedTokens)} / ${formatCompactTokens(report.contextWindowTokens)} (${report.usedPercent.toFixed(1)}%)`))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  container.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.muted)("Until autocompact: ")}${fg(theme.text.primary)(`${formatCompactTokens(report.untilAutocompactTokens)} tokens (${report.untilAutocompactPercent.toFixed(1)}%)`)}${report.overflowTokens > 0 ? fg(theme.feedback.error)(` · overflow ${formatCompactTokens(report.overflowTokens)}`) : ""}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Main body: 10x10 grid + per-category legend side-by-side (or stacked when < 76 cols)
  const useHorizontalLayout = state.cols >= 76
  const bodyBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: useHorizontalLayout ? "row" : "column",
    gap: 2,
    marginTop: 1
  })

  // Left: 10x10 colored grid box
  const gridBox = new BoxRenderable(renderer, {
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1,
    flexShrink: 0
  })

  const gridRows = getContextGridRows(report)
  for (const rowCells of gridRows) {
    gridBox.add(
      new TextRenderable(renderer, {
        content: buildContextGridRowStyledText(rowCells, theme, selectedCategory?.id),
        height: 1
      })
    )
  }
  bodyBox.add(gridBox)

  // Right: 9-category legend table
  const legendBox = new BoxRenderable(renderer, {
    flexDirection: "column",
    flexGrow: 1
  })
  legendBox.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.secondary)("Category Breakdown"))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  for (let i = 0; i < report.categories.length; i += 1) {
    const cat = report.categories[i]!
    const isSelected = i === state.selectedCategoryIndex
    const isExpanded = state.expandedCategoryId === cat.id
    const color = resolveContextCategoryColor(cat.colorToken, theme)
    const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const expandGlyph = cat.items.length > 0 ? (isExpanded ? "▾ " : "▸ ") : "  "
    const labelCol = cat.label.padEnd(23)
    const tokCol = formatCompactTokens(cat.tokens).padStart(7)
    const pctCol = `${cat.percent.toFixed(1)}%`.padStart(6)
    const cellsCol = `${cat.gridCells}c`.padStart(4)

    legendBox.add(
      new TextRenderable(renderer, {
        content: isSelected
          ? t`${fg(theme.text.accent)(pointer)}${fg(color)(cat.glyph)} ${fg(theme.text.muted)(expandGlyph)}${bold(fg(theme.text.primary)(labelCol))} ${bold(fg(color)(tokCol))} ${fg(theme.text.secondary)(pctCol)} ${fg(theme.text.subtle)(cellsCol)}`
          : t`${fg(theme.text.muted)(pointer)}${fg(color)(cat.glyph)} ${fg(theme.text.subtle)(expandGlyph)}${fg(theme.text.secondary)(labelCol)} ${fg(theme.text.primary)(tokCol)} ${fg(theme.text.muted)(pctCol)} ${fg(theme.text.subtle)(cellsCol)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }
  bodyBox.add(legendBox)
  container.add(bodyBox)

  // Expandable itemized section
  const itemizedEntries: Array<{
    readonly categoryLabel: string
    readonly color: string
    readonly label: string
    readonly detail?: string | undefined
    readonly tokens: number
    readonly percent: number
  }> = []

  if (state.showAllItems) {
    for (const cat of report.categories) {
      const color = resolveContextCategoryColor(cat.colorToken, theme)
      for (const item of cat.items) {
        itemizedEntries.push({
          categoryLabel: cat.shortLabel,
          color,
          label: item.label,
          detail: item.detail,
          tokens: item.tokens,
          percent: item.percent
        })
      }
    }
  } else if (state.expandedCategoryId) {
    const cat = report.categories.find((c) => c.id === state.expandedCategoryId)
    if (cat) {
      const color = resolveContextCategoryColor(cat.colorToken, theme)
      for (const item of cat.items) {
        itemizedEntries.push({
          categoryLabel: cat.shortLabel,
          color,
          label: item.label,
          detail: item.detail,
          tokens: item.tokens,
          percent: item.percent
        })
      }
    }
  }

  if (itemizedEntries.length > 0) {
    const itemBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingLeft: 1,
      paddingRight: 1,
      marginTop: 1
    })
    const heading = state.showAllItems
      ? `All Itemized Consumers (${itemizedEntries.length})`
      : `${selectedCategory?.label ?? "Category"} Items (${itemizedEntries.length})`
    itemBox.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.primary)(heading))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    const visibleSlice = itemizedEntries.slice(
      state.itemScrollOffset,
      state.itemScrollOffset + state.maxVisibleItems
    )
    for (const entry of visibleSlice) {
      const detailPart = entry.detail ? ` (${entry.detail})` : ""
      const prefix = state.showAllItems ? `[${entry.categoryLabel}] ` : ""
      itemBox.add(
        new TextRenderable(renderer, {
          content: t`  ${fg(entry.color)("·")} ${fg(theme.text.secondary)(`${prefix}${entry.label}${detailPart}`)}  ${fg(theme.text.primary)(`${formatCompactTokens(entry.tokens)} tok`)} ${fg(theme.text.muted)(`(${entry.percent.toFixed(1)}%)`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    if (itemizedEntries.length > state.maxVisibleItems) {
      const end = Math.min(itemizedEntries.length, state.itemScrollOffset + state.maxVisibleItems)
      itemBox.add(
        new TextRenderable(renderer, {
          content: `  Showing ${state.itemScrollOffset + 1}–${end} of ${itemizedEntries.length} (PgUp/PgDn to scroll)`,
          fg: theme.text.muted,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    container.add(itemBox)
  }

  // Warnings / advisories
  if (report.warnings.length > 0) {
    for (const warning of report.warnings) {
      container.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.feedback.warning)("! "))}${fg(theme.feedback.warning)(warning)}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
  }

  // Footer hints / notice
  container.add(
    new TextRenderable(renderer, {
      content: state.notice ?? formatModalActionHints(CONTEXT_MODAL_HINTS),
      fg: state.notice ? theme.text.accent : theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
