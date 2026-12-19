/**
 * Layer 7 — Live Top-Right Floating Todo Overlay (`alt-screen`), Compact Sticky-Footer
 * Strip (`split-footer`), Scrollable `/todos` Modal, and ACP `plan` Mapper (`#14856`).
 *
 * Adheres strictly to Darklit v2 & `PsionicThemeTokens`:
 * - Zero ALL-CAPS headers (`Todos` + `completed/total` progress count)
 * - `TODO_OVERLAY_Z_INDEX = 2400` (strictly below `TOAST_OVERLAY_Z_INDEX = 2600`)
 * - Hardware-cursor bleed suppression via `suppressHardwareCursorUnderRenderable`
 * - Smart priority windowing (`in_progress` -> `pending` -> `completed`/`cancelled`)
 * - Auto-occlusion when narrow (`< 72` cols), short (`< 18` rows), or modal/picker/subagent active
 * - Collapses all-completed checklists into a 1-line completion pill and clears on next turn or `/clear`
 */
import {
  BoxRenderable,
  CliRenderEvents,
  MouseButton,
  StyledText,
  TextRenderable,
  bold,
  dim,
  fg,
  t,
  type CliRenderer,
  type MouseEvent,
  type TextChunk
} from "@opentui/core"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  TodoItemSchema,
  type TodoItem,
  type TodoItemPriority,
  type TodoItemStatus,
  type TodoStore
} from "../tools/extraTools.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import type { OpenTuiScreenMode } from "./terminalProtocol.ts"
import type { PsionicThemeTokens } from "./theme.ts"
import { suppressHardwareCursorUnderRenderable } from "./toastQueue.ts"

export const TODO_OVERLAY_Z_INDEX = 2400
export const TODO_OVERLAY_MIN_COLS = 72
export const TODO_OVERLAY_MIN_ROWS = 18
export const TODO_OVERLAY_MIN_WIDTH = 26
export const TODO_OVERLAY_MAX_WIDTH = 46

export type TodoOverlayMode = "auto" | "compact" | "hidden"

export function cycleTodoOverlayMode(current: TodoOverlayMode): TodoOverlayMode {
  if (current === "auto") return "compact"
  if (current === "compact") return "hidden"
  return "auto"
}

export interface TodoOverlayCounts {
  readonly total: number
  readonly completed: number
  readonly cancelled: number
  readonly inProgress: number
  readonly pending: number
  readonly open: number
}

export function computeTodoCounts(items: ReadonlyArray<TodoItem>): TodoOverlayCounts {
  let completed = 0
  let cancelled = 0
  let inProgress = 0
  let pending = 0
  for (const item of items) {
    if (item.status === "completed") completed += 1
    else if (item.status === "cancelled") cancelled += 1
    else if (item.status === "in_progress") inProgress += 1
    else pending += 1
  }
  return {
    total: items.length,
    completed,
    cancelled,
    inProgress,
    pending,
    open: inProgress + pending
  }
}

export function clampInt(min: number, value: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)))
}

export function truncateSingleLine(raw: string, maxChars: number): string {
  const collapsed = raw.replace(/\s+/g, " ").trim()
  const limit = Math.max(1, Math.floor(maxChars))
  if (collapsed.length <= limit) return collapsed
  if (limit === 1) return "…"
  return `${collapsed.slice(0, limit - 1)}…`
}

export function getTodoStatusGlyph(
  status: TodoItemStatus,
  options?: { readonly turnActive?: boolean | undefined; readonly spinnerFrame?: number | undefined; readonly reducedMotion?: boolean | undefined }
): string {
  if (status === "completed") return "✓"
  if (status === "cancelled") return "✕"
  if (status === "pending") return "○"
  if (options?.turnActive && !options.reducedMotion && typeof options.spinnerFrame === "number") {
    const frames = ["◐", "◓", "◑", "◒"] as const
    return frames[Math.abs(Math.floor(options.spinnerFrame)) % frames.length]!
  }
  return "◐"
}

export interface WindowedTodoSelection {
  readonly visibleItems: ReadonlyArray<TodoItem>
  readonly hiddenDoneCount: number
  readonly hiddenOpenCount: number
  readonly overflowSummary?: string | undefined
}

/**
 * Selects up to `maxVisible` items prioritizing `in_progress` first, then `pending`,
 * then `completed`/`cancelled`, while preserving original checklist order in the display.
 */
export function selectWindowedTodoItems(
  items: ReadonlyArray<TodoItem>,
  maxVisible: number
): WindowedTodoSelection {
  const cap = Math.max(1, Math.floor(maxVisible))
  if (items.length <= cap) {
    return {
      visibleItems: items,
      hiddenDoneCount: 0,
      hiddenOpenCount: 0
    }
  }

  const inProgressIndices: Array<number> = []
  const pendingIndices: Array<number> = []
  const settledIndices: Array<number> = []

  items.forEach((item, idx) => {
    if (item.status === "in_progress") inProgressIndices.push(idx)
    else if (item.status === "pending") pendingIndices.push(idx)
    else settledIndices.push(idx)
  })

  const chosen = new Set<number>()
  for (const idx of inProgressIndices) {
    if (chosen.size >= cap) break
    chosen.add(idx)
  }
  for (const idx of pendingIndices) {
    if (chosen.size >= cap) break
    chosen.add(idx)
  }
  // Prefer most recent completed items if space remains
  for (let i = settledIndices.length - 1; i >= 0 && chosen.size < cap; i -= 1) {
    chosen.add(settledIndices[i]!)
  }

  const orderedIndices = [...chosen].sort((a, b) => a - b)
  const visibleItems = orderedIndices.map((i) => items[i]!)

  let hiddenDoneCount = 0
  let hiddenOpenCount = 0
  items.forEach((item, idx) => {
    if (chosen.has(idx)) return
    if (item.status === "completed" || item.status === "cancelled") {
      hiddenDoneCount += 1
    } else {
      hiddenOpenCount += 1
    }
  })

  const parts: Array<string> = []
  if (hiddenDoneCount > 0) parts.push(`${hiddenDoneCount} done`)
  if (hiddenOpenCount > 0) parts.push(`+${hiddenOpenCount} more`)
  const overflowSummary = parts.length > 0 ? parts.join(" · ") : undefined

  return {
    visibleItems,
    hiddenDoneCount,
    hiddenOpenCount,
    ...(overflowSummary !== undefined ? { overflowSummary } : {})
  }
}

export interface TodoOverlayLayoutInput {
  readonly items: ReadonlyArray<TodoItem>
  readonly cols: number
  readonly rows: number
  readonly displayMode: TodoOverlayMode
  readonly occluded?: boolean | undefined
  readonly completedDismissed?: boolean | undefined
}

export type TodoOverlayPresentation = "hidden" | "compact-pill" | "completed-pill" | "expanded"

export interface TodoOverlayModel {
  readonly visible: boolean
  readonly presentation: TodoOverlayPresentation
  readonly width: number
  readonly height: number
  readonly innerWidth: number
  readonly maxVisibleItems: number
  readonly counts: TodoOverlayCounts
  readonly visibleItems: ReadonlyArray<TodoItem>
  readonly overflowSummary?: string | undefined
  readonly compactLabel?: string | undefined
}

export function computeTodoOverlayModel(input: TodoOverlayLayoutInput): TodoOverlayModel {
  const counts = computeTodoCounts(input.items)
  const safeCols = Number.isFinite(input.cols) && input.cols > 0 ? Math.floor(input.cols) : 80
  const safeRows = Number.isFinite(input.rows) && input.rows > 0 ? Math.floor(input.rows) : 24
  const width = clampInt(TODO_OVERLAY_MIN_WIDTH, Math.floor(safeCols * 0.34), TODO_OVERLAY_MAX_WIDTH)
  const innerWidth = Math.max(12, width - 4) // 2 border cols + 2 padding cols
  const maxVisibleItems = clampInt(3, Math.floor(safeRows * 0.35), 10)

  if (
    counts.total === 0 ||
    input.displayMode === "hidden" ||
    input.occluded === true ||
    safeCols < TODO_OVERLAY_MIN_COLS ||
    safeRows < TODO_OVERLAY_MIN_ROWS
  ) {
    return {
      visible: false,
      presentation: "hidden",
      width: 0,
      height: 0,
      innerWidth: 0,
      maxVisibleItems,
      counts,
      visibleItems: []
    }
  }

  // All items completed or cancelled -> 1-line completion pill (unless dismissed on next turn)
  if (counts.open === 0) {
    if (input.completedDismissed) {
      return {
        visible: false,
        presentation: "hidden",
        width: 0,
        height: 0,
        innerWidth: 0,
        maxVisibleItems,
        counts,
        visibleItems: []
      }
    }
    const doneLabel =
      counts.cancelled > 0 && counts.completed === 0
        ? `✕ ${counts.cancelled}/${counts.total} todos cancelled`
        : `✓ ${counts.completed}/${counts.total} todos done`
    const pillWidth = clampInt(
      Math.min(width, doneLabel.length + 4),
      doneLabel.length + 4,
      width
    )
    return {
      visible: true,
      presentation: "completed-pill",
      width: pillWidth,
      height: 3, // top border + 1 content row + bottom border
      innerWidth: Math.max(8, pillWidth - 4),
      maxVisibleItems,
      counts,
      visibleItems: [],
      compactLabel: truncateSingleLine(doneLabel, Math.max(8, pillWidth - 4))
    }
  }

  if (input.displayMode === "compact") {
    const focusItem =
      input.items.find((it) => it.status === "in_progress") ??
      input.items.find((it) => it.status === "pending")
    const glyph = focusItem?.status === "in_progress" ? "◐" : "○"
    const prefix = `${glyph} ${counts.completed}/${counts.total}`
    const summaryText = focusItem
      ? `${prefix} · ${truncateSingleLine(focusItem.content, Math.max(6, innerWidth - prefix.length - 3))}`
      : `${prefix} todos`
    return {
      visible: true,
      presentation: "compact-pill",
      width,
      height: 3,
      innerWidth,
      maxVisibleItems,
      counts,
      visibleItems: focusItem ? [focusItem] : [],
      compactLabel: summaryText
    }
  }

  // Expanded "auto" mode: reserve 1 row for overflow summary if items exceed maxVisibleItems
  const needsOverflowRow = input.items.length > maxVisibleItems
  const itemSlots = needsOverflowRow ? Math.max(2, maxVisibleItems - 1) : maxVisibleItems
  const windowed = selectWindowedTodoItems(input.items, itemSlots)
  const contentRows =
    1 + // Header row ("Todos   2/5")
    windowed.visibleItems.length +
    (windowed.overflowSummary ? 1 : 0)

  return {
    visible: true,
    presentation: "expanded",
    width,
    height: contentRows + 2, // +2 for top/bottom border
    innerWidth,
    maxVisibleItems,
    counts,
    visibleItems: windowed.visibleItems,
    ...(windowed.overflowSummary !== undefined ? { overflowSummary: windowed.overflowSummary } : {})
  }
}

export interface SplitFooterTodoStripInput {
  readonly items: ReadonlyArray<TodoItem>
  readonly terminalWidth: number
  readonly terminalHeight: number
  readonly displayMode: TodoOverlayMode
  readonly occluded?: boolean | undefined
  readonly completedDismissed?: boolean | undefined
}

export interface SplitFooterTodoStripModel {
  readonly visible: boolean
  readonly rows: number
  readonly counts: TodoOverlayCounts
  readonly visibleItems: ReadonlyArray<TodoItem>
  readonly overflowSummary?: string | undefined
  readonly singleLineSummary?: string | undefined
}

/**
 * Height-budgeted compact todo strip for `split-footer` (`classic`) mode.
 * Keeps `StickyFooterController` compact (`1` row on short terminals/compact/completed,
 * up to `3` rows when expanded on >= 20-row terminals).
 */
export function computeSplitFooterTodoStripModel(
  input: SplitFooterTodoStripInput
): SplitFooterTodoStripModel {
  const counts = computeTodoCounts(input.items)
  if (counts.total === 0 || input.displayMode === "hidden" || input.occluded === true) {
    return { visible: false, rows: 0, counts, visibleItems: [] }
  }
  if (counts.open === 0) {
    if (input.completedDismissed) {
      return { visible: false, rows: 0, counts, visibleItems: [] }
    }
    const summary =
      counts.cancelled > 0 && counts.completed === 0
        ? `✕ Todos ${counts.cancelled}/${counts.total} cancelled`
        : `✓ Todos ${counts.completed}/${counts.total} done`
    return {
      visible: true,
      rows: 1,
      counts,
      visibleItems: [],
      singleLineSummary: summary
    }
  }

  const safeH = Number.isFinite(input.terminalHeight) && input.terminalHeight > 0 ? Math.floor(input.terminalHeight) : 24
  const safeW = Number.isFinite(input.terminalWidth) && input.terminalWidth > 0 ? Math.floor(input.terminalWidth) : 80
  if (input.displayMode === "compact" || safeH < 20 || safeW < 56) {
    const focusItem =
      input.items.find((it) => it.status === "in_progress") ??
      input.items.find((it) => it.status === "pending")
    const glyph = focusItem?.status === "in_progress" ? "◐" : "○"
    const head = `Todos ${counts.completed}/${counts.total}`
    const detail = focusItem
      ? ` · ${glyph} ${truncateSingleLine(focusItem.content, Math.max(12, safeW - head.length - 10))}`
      : ""
    return {
      visible: true,
      rows: 1,
      counts,
      visibleItems: focusItem ? [focusItem] : [],
      singleLineSummary: `${head}${detail}`
    }
  }

  const maxItems = safeH >= 28 ? 3 : 2
  const windowed = selectWindowedTodoItems(input.items, maxItems)
  // Header + items (1..3 rows total: header carries overflow summary on the right)
  return {
    visible: true,
    rows: 1 + windowed.visibleItems.length,
    counts,
    visibleItems: windowed.visibleItems,
    ...(windowed.overflowSummary !== undefined ? { overflowSummary: windowed.overflowSummary } : {})
  }
}

export function buildTodoItemStyledText(
  item: TodoItem,
  theme: PsionicThemeTokens,
  maxWidth: number,
  options?: {
    readonly turnActive?: boolean | undefined
    readonly spinnerFrame?: number | undefined
    readonly reducedMotion?: boolean | undefined
  }
): StyledText {
  const glyph = getTodoStatusGlyph(item.status, options)
  const prioSuffix = item.priority === "high" && item.status !== "completed" && item.status !== "cancelled" ? " !" : ""
  const textBudget = Math.max(4, maxWidth - 2 - prioSuffix.length)
  const label = truncateSingleLine(item.content, textBudget)

  const chunks: Array<TextChunk> = []
  if (item.status === "in_progress") {
    chunks.push(bold(fg(theme.text.accent)(`${glyph} `)))
    chunks.push(fg(theme.text.primary)(label))
  } else if (item.status === "pending") {
    const glyphColor = item.priority === "high" ? theme.feedback.warning : theme.text.muted
    chunks.push(fg(glyphColor)(`${glyph} `))
    chunks.push(fg(theme.text.secondary)(label))
  } else if (item.status === "completed") {
    chunks.push(fg(theme.feedback.success)(`${glyph} `))
    chunks.push(dim(fg(theme.text.muted)(label)))
  } else {
    chunks.push(fg(theme.text.subtle)(`${glyph} `))
    chunks.push(dim(fg(theme.text.subtle)(label)))
  }
  if (prioSuffix.length > 0) {
    chunks.push(bold(fg(theme.feedback.warning)(prioSuffix)))
  }
  return new StyledText(chunks)
}

export interface TodoOverlayControllerOptions {
  readonly renderer: CliRenderer
  readonly host: BoxRenderable
  readonly splitFooterStripBox?: BoxRenderable | undefined
  readonly initialScreenMode: OpenTuiScreenMode
  readonly initialDisplayMode?: TodoOverlayMode | undefined
  readonly getTheme: () => PsionicThemeTokens
  readonly isOccluded: () => boolean
  readonly isTurnActive?: (() => boolean) | undefined
  readonly getReducedMotion?: (() => boolean) | undefined
  readonly onDisplayModeChanged?: ((mode: TodoOverlayMode) => void) | undefined
  readonly onSyncLayout?: (() => void) | undefined
}

export class TodoOverlayController {
  private readonly renderer: CliRenderer
  private readonly opts: TodoOverlayControllerOptions
  public readonly floatingBox: BoxRenderable
  private store: TodoStore | undefined
  private unsubscribeStore: (() => void) | undefined
  private screenMode: OpenTuiScreenMode
  private displayMode: TodoOverlayMode
  private completedDismissed = false
  private lastOpenCount = 0
  private spinnerFrame = 0
  private spinnerTimer: ReturnType<typeof setInterval> | undefined
  private disposed = false
  private readonly onResize: () => void

  constructor(options: TodoOverlayControllerOptions) {
    this.renderer = options.renderer
    this.opts = options
    this.screenMode = options.initialScreenMode
    this.displayMode = options.initialDisplayMode ?? "auto"

    const theme = options.getTheme()
    this.floatingBox = new BoxRenderable(this.renderer, {
      id: "psionic-todo-overlay",
      position: "absolute",
      zIndex: TODO_OVERLAY_Z_INDEX,
      top: 1,
      right: 2,
      width: 0,
      height: 0,
      visible: false,
      flexDirection: "column",
      paddingLeft: 1,
      paddingRight: 1,
      backgroundColor: theme.dialog.surface,
      border: false,
      borderStyle: "rounded",
      borderColor: theme.border.subtle,
      onMouseDown: (event: MouseEvent) => {
        if (event.button !== MouseButton.LEFT) return
        event.stopPropagation()
        const next: TodoOverlayMode = this.displayMode === "compact" ? "auto" : "compact"
        this.setDisplayMode(next, true)
      },
      renderAfter: () => {
        suppressHardwareCursorUnderRenderable(this.renderer, this.floatingBox)
      }
    })
    options.host.add(this.floatingBox)

    this.onResize = () => {
      if (!this.disposed && !this.renderer.isDestroyed) {
        this.sync()
      }
    }
    this.renderer.on(CliRenderEvents.RESIZE, this.onResize)
    this.sync()
  }

  public getDisplayMode(): TodoOverlayMode {
    return this.displayMode
  }

  public getScreenMode(): OpenTuiScreenMode {
    return this.screenMode
  }

  public isFloatingVisible(): boolean {
    return this.floatingBox.visible && this.floatingBox.getChildren().length > 0
  }

  public getVisibleRows(): number {
    return this.floatingBox.visible ? this.floatingBox.height : 0
  }

  public bindStore(nextStore: TodoStore | undefined): void {
    if (this.store === nextStore) {
      this.sync()
      return
    }
    this.unsubscribeStore?.()
    this.unsubscribeStore = undefined
    this.store = nextStore
    this.completedDismissed = false
    this.lastOpenCount = nextStore ? computeTodoCounts(nextStore.list()).open : 0
    if (nextStore) {
      this.unsubscribeStore = nextStore.subscribe(() => {
        if (this.disposed) return
        const counts = computeTodoCounts(nextStore.list())
        if (counts.open > 0 || counts.total === 0) {
          this.completedDismissed = false
        } else if (this.lastOpenCount > 0 && counts.open === 0) {
          // Just transitioned from open -> all completed: show the completion pill!
          this.completedDismissed = false
        }
        this.lastOpenCount = counts.open
        this.sync()
        this.opts.onSyncLayout?.()
      })
    }
    this.sync()
    this.opts.onSyncLayout?.()
  }

  public setScreenMode(nextMode: OpenTuiScreenMode): void {
    if (this.screenMode === nextMode) return
    this.screenMode = nextMode
    this.sync()
    this.opts.onSyncLayout?.()
  }

  public setDisplayMode(nextMode: TodoOverlayMode, notify = true): void {
    this.displayMode = nextMode
    if (nextMode !== "hidden") {
      this.completedDismissed = false
    }
    this.sync()
    this.opts.onSyncLayout?.()
    if (notify) {
      this.opts.onDisplayModeChanged?.(nextMode)
    }
  }

  public toggleDisplayMode(): TodoOverlayMode {
    const next = cycleTodoOverlayMode(this.displayMode)
    this.setDisplayMode(next, true)
    return next
  }

  /**
   * Called at the start of a new user turn: if all previous todos were already completed,
   * auto-dismisses the completed pill so finished checklists do not linger across turns.
   */
  public onTurnStarted(): void {
    const items = this.store?.list() ?? []
    if (items.length > 0 && computeTodoCounts(items).open === 0) {
      this.completedDismissed = true
    }
    this.syncSpinnerTimer()
    this.sync()
    this.opts.onSyncLayout?.()
  }

  public onTurnSettled(): void {
    this.syncSpinnerTimer()
    this.sync()
  }

  private syncSpinnerTimer(): void {
    const items = this.store?.list() ?? []
    const hasInProgress = items.some((i) => i.status === "in_progress")
    const turnActive = this.opts.isTurnActive?.() ?? false
    const reduced = this.opts.getReducedMotion?.() ?? false
    const shouldAnimate =
      !this.disposed &&
      hasInProgress &&
      turnActive &&
      !reduced &&
      this.displayMode !== "hidden"
    if (shouldAnimate) {
      if (!this.spinnerTimer) {
        this.spinnerTimer = setInterval(() => {
          if (this.disposed || this.renderer.isDestroyed) return
          this.spinnerFrame += 1
          this.sync()
        }, 250)
        this.spinnerTimer.unref?.()
      }
    } else if (this.spinnerTimer) {
      clearInterval(this.spinnerTimer)
      this.spinnerTimer = undefined
    }
  }

  private readDimensions(): { readonly cols: number; readonly rows: number } {
    const cols =
      (typeof this.renderer.terminalWidth === "number" && this.renderer.terminalWidth > 0
        ? this.renderer.terminalWidth
        : undefined) ??
      (typeof this.renderer.width === "number" && this.renderer.width > 0
        ? this.renderer.width
        : 80)
    const rows =
      (typeof this.renderer.terminalHeight === "number" && this.renderer.terminalHeight > 0
        ? this.renderer.terminalHeight
        : undefined) ??
      (typeof this.renderer.height === "number" && this.renderer.height > 0
        ? this.renderer.height
        : 24)
    return { cols, rows }
  }

  private clearBoxChildren(box: BoxRenderable): void {
    for (const child of [...box.getChildren()]) {
      box.remove(child)
      child.destroyRecursively()
    }
  }

  public sync(): void {
    if (this.disposed || this.renderer.isDestroyed) return
    this.syncSpinnerTimer()

    const items = this.store?.list() ?? []
    const theme = this.opts.getTheme()
    const occluded = this.opts.isOccluded()
    const { cols, rows } = this.readDimensions()
    const turnActive = this.opts.isTurnActive?.() ?? false
    const reducedMotion = this.opts.getReducedMotion?.() ?? false

    // 1. Update `alternate-screen` floating top-right box
    if (!this.floatingBox.isDestroyed) {
      this.clearBoxChildren(this.floatingBox)
      if (this.screenMode !== "alternate-screen") {
        this.floatingBox.visible = false
        this.floatingBox.border = false
        this.floatingBox.width = 0
        this.floatingBox.height = 0
      } else {
        const model = computeTodoOverlayModel({
          items,
          cols,
          rows,
          displayMode: this.displayMode,
          occluded,
          completedDismissed: this.completedDismissed
        })
        if (!model.visible) {
          this.floatingBox.visible = false
          this.floatingBox.border = false
          this.floatingBox.width = 0
          this.floatingBox.height = 0
        } else {
          this.floatingBox.border = true
          this.floatingBox.backgroundColor = theme.dialog.surface
          this.floatingBox.borderColor = theme.border.subtle
          this.floatingBox.width = model.width
          this.floatingBox.height = model.height
          this.floatingBox.visible = true

          if (model.presentation === "completed-pill") {
            this.floatingBox.add(
              new TextRenderable(this.renderer, {
                content: t`${fg(theme.feedback.success)(model.compactLabel ?? "✓ Todos done")}`,
                width: "100%",
                height: 1,
                truncate: true,
                selectable: false
              })
            )
          } else if (model.presentation === "compact-pill") {
            this.floatingBox.add(
              new TextRenderable(this.renderer, {
                content: t`${fg(theme.text.accent)(model.compactLabel ?? "Todos")}`,
                width: "100%",
                height: 1,
                truncate: true,
                selectable: false
              })
            )
          } else {
            const rightProgress = `${model.counts.completed}/${model.counts.total}`
            const gapLen = Math.max(1, model.innerWidth - "Todos".length - rightProgress.length)
            const headerStyled = new StyledText([
              bold(fg(theme.text.primary)("Todos")),
              fg(theme.text.muted)(`${" ".repeat(gapLen)}${rightProgress}`)
            ])
            this.floatingBox.add(
              new TextRenderable(this.renderer, {
                content: headerStyled,
                width: "100%",
                height: 1,
                truncate: true,
                selectable: false
              })
            )
            for (const item of model.visibleItems) {
              this.floatingBox.add(
                new TextRenderable(this.renderer, {
                  content: buildTodoItemStyledText(item, theme, model.innerWidth, {
                    turnActive,
                    spinnerFrame: this.spinnerFrame,
                    reducedMotion
                  }),
                  width: "100%",
                  height: 1,
                  truncate: true,
                  selectable: false
                })
              )
            }
            if (model.overflowSummary) {
              this.floatingBox.add(
                new TextRenderable(this.renderer, {
                  content: t`${fg(theme.text.muted)(truncateSingleLine(model.overflowSummary, model.innerWidth))}`,
                  width: "100%",
                  height: 1,
                  truncate: true,
                  selectable: false
                })
              )
            }
          }
        }
      }
    }

    // 2. Update `split-footer` (`classic`) compact strip in `bottomDock`
    const stripBox = this.opts.splitFooterStripBox
    if (stripBox && !stripBox.isDestroyed) {
      this.clearBoxChildren(stripBox)
      if (this.screenMode !== "split-footer") {
        stripBox.visible = false
        stripBox.height = 0
      } else {
        const stripModel = computeSplitFooterTodoStripModel({
          items,
          terminalWidth: cols,
          terminalHeight: rows,
          displayMode: this.displayMode,
          occluded,
          completedDismissed: this.completedDismissed
        })
        if (!stripModel.visible || stripModel.rows <= 0) {
          stripBox.visible = false
          stripBox.height = 0
        } else {
          stripBox.visible = true
          stripBox.height = stripModel.rows
          const lineBudget = Math.max(20, cols - 4)
          if (stripModel.singleLineSummary) {
            const color =
              stripModel.counts.open === 0 ? theme.feedback.success : theme.text.secondary
            stripBox.add(
              new TextRenderable(this.renderer, {
                content: t`${fg(color)(truncateSingleLine(stripModel.singleLineSummary, lineBudget))}`,
                width: "100%",
                height: 1,
                truncate: true,
                selectable: false
              })
            )
          } else {
            const countText = `${stripModel.counts.completed}/${stripModel.counts.total}`
            const extra = stripModel.overflowSummary ? ` · ${stripModel.overflowSummary}` : ""
            const headerChunks: Array<TextChunk> = [
              bold(fg(theme.text.primary)("Todos ")),
              fg(theme.text.muted)(`${countText}${extra}`)
            ]
            stripBox.add(
              new TextRenderable(this.renderer, {
                content: new StyledText(headerChunks),
                width: "100%",
                height: 1,
                truncate: true,
                selectable: false
              })
            )
            for (const item of stripModel.visibleItems) {
              stripBox.add(
                new TextRenderable(this.renderer, {
                  content: buildTodoItemStyledText(item, theme, lineBudget - 2, {
                    turnActive,
                    spinnerFrame: this.spinnerFrame,
                    reducedMotion
                  }),
                  width: "100%",
                  height: 1,
                  truncate: true,
                  selectable: false
                })
              )
            }
          }
        }
      }
    }

    this.renderer.requestRender()
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.spinnerTimer) {
      clearInterval(this.spinnerTimer)
      this.spinnerTimer = undefined
    }
    this.unsubscribeStore?.()
    this.unsubscribeStore = undefined
    this.renderer.off(CliRenderEvents.RESIZE, this.onResize)
    if (!this.floatingBox.isDestroyed) {
      this.floatingBox.parent?.remove(this.floatingBox)
      this.floatingBox.destroyRecursively()
    }
    const stripBox = this.opts.splitFooterStripBox
    if (stripBox && !stripBox.isDestroyed) {
      this.clearBoxChildren(stripBox)
      stripBox.visible = false
      stripBox.height = 0
    }
  }
}

// ---------------------------------------------------------------------------
// Scrollable `/todos` Modal (`createTodosModalDescriptor` + `renderTodosModal`)
// ---------------------------------------------------------------------------

export interface TodosModalState {
  readonly items: ReadonlyArray<TodoItem>
  readonly counts: TodoOverlayCounts
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly overlayMode: TodoOverlayMode
}

export interface TodosModalResult {
  readonly action: "close" | "clear"
}

export function createTodosModalDescriptor(options: {
  readonly getTodoStore: () => TodoStore
  readonly getOverlayMode: () => TodoOverlayMode
  readonly onCycleOverlayMode: () => TodoOverlayMode
  readonly onClearTodos: () => void
  readonly onClose?: ((result: TodosModalResult | undefined) => void) | undefined
}): { readonly descriptor: ModalOverlayDescriptor<TodosModalState, TodosModalResult> } {
  let selectedIndex = 0
  let scrollOffset = 0
  const visiblePageSize = 12

  const clampSelection = (total: number): void => {
    if (total <= 0) {
      selectedIndex = 0
      scrollOffset = 0
      return
    }
    selectedIndex = clampInt(0, selectedIndex, total - 1)
    if (selectedIndex < scrollOffset) scrollOffset = selectedIndex
    if (selectedIndex >= scrollOffset + visiblePageSize) {
      scrollOffset = selectedIndex - visiblePageSize + 1
    }
  }

  const descriptor: ModalOverlayDescriptor<TodosModalState, TodosModalResult> = {
    id: "todos-modal",
    kind: "todos",
    title: "Session Todos",
    priority: "modal",
    dismissible: true,
    getState: () => {
      const items = options.getTodoStore().list()
      clampSelection(items.length)
      return {
        items,
        counts: computeTodoCounts(items),
        selectedIndex,
        scrollOffset,
        overlayMode: options.getOverlayMode()
      }
    },
    handleKey: (key: ModalKeyInput): ModalKeyResult<TodosModalResult> => {
      const items = options.getTodoStore().list()
      if (key.name === "escape" || key.sequence === "q") {
        return { handled: true, close: true, result: { action: "close" } }
      }
      if (key.name === "up" || key.sequence === "k") {
        selectedIndex = Math.max(0, selectedIndex - 1)
        clampSelection(items.length)
        return { handled: true, redraw: true }
      }
      if (key.name === "down" || key.sequence === "j") {
        selectedIndex = Math.min(Math.max(0, items.length - 1), selectedIndex + 1)
        clampSelection(items.length)
        return { handled: true, redraw: true }
      }
      if (key.name === "pageup") {
        selectedIndex = Math.max(0, selectedIndex - visiblePageSize)
        clampSelection(items.length)
        return { handled: true, redraw: true }
      }
      if (key.name === "pagedown") {
        selectedIndex = Math.min(Math.max(0, items.length - 1), selectedIndex + visiblePageSize)
        clampSelection(items.length)
        return { handled: true, redraw: true }
      }
      if (key.sequence === "m") {
        options.onCycleOverlayMode()
        return { handled: true, redraw: true }
      }
      if (key.sequence === "c" && items.length > 0) {
        options.onClearTodos()
        selectedIndex = 0
        scrollOffset = 0
        return { handled: true, close: true, result: { action: "clear" } }
      }
      return { handled: false }
    },
    onClose: options.onClose
  }

  return { descriptor }
}

export function renderTodosModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: TodosModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
    child.destroyRecursively()
  }

  const card = new BoxRenderable(renderer, {
    id: "psionic-todos-modal-card",
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "rounded",
    borderColor: theme.dialog.border,
    backgroundColor: theme.dialog.surface,
    paddingLeft: 2,
    paddingRight: 2,
    paddingTop: 1,
    paddingBottom: 1,
    gap: 1
  })

  const headerText = `Todos (${state.counts.completed}/${state.counts.total} completed · overlay: ${state.overlayMode})`
  card.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(headerText))}`,
      width: "100%",
      height: 1,
      truncate: true,
      selectable: false
    })
  )

  const listBox = new BoxRenderable(renderer, {
    id: "psionic-todos-modal-list",
    width: "100%",
    flexDirection: "column"
  })

  if (state.items.length === 0) {
    listBox.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("No active todos in this session.")}`,
        width: "100%",
        height: 1,
        selectable: false
      })
    )
  } else {
    const slice = state.items.slice(state.scrollOffset, state.scrollOffset + 12)
    slice.forEach((item, offsetIdx) => {
      const idx = state.scrollOffset + offsetIdx
      const isSelected = idx === state.selectedIndex
      const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const glyph = getTodoStatusGlyph(item.status)
      const prioTag = item.priority ? ` [${item.priority}]` : ""
      const rowChunks: Array<TextChunk> = [
        fg(isSelected ? theme.text.accent : theme.text.muted)(pointer),
        fg(
          item.status === "completed"
            ? theme.feedback.success
            : item.status === "in_progress"
              ? theme.text.accent
              : item.status === "cancelled"
                ? theme.text.subtle
                : theme.text.secondary
        )(`${glyph} `),
        fg(
          item.status === "completed" || item.status === "cancelled"
            ? theme.text.muted
            : theme.text.primary
        )(item.content),
        fg(
          item.priority === "high"
            ? theme.feedback.warning
            : theme.text.muted
        )(`${prioTag} (${item.id})`)
      ]
      listBox.add(
        new TextRenderable(renderer, {
          content: new StyledText(rowChunks),
          width: "100%",
          wrapMode: "word",
          selectable: true
        })
      )
    })
  }
  card.add(listBox)

  const hints: Array<ModalActionHint> = [
    { key: "↑/↓", label: "navigate" },
    { key: "m", label: `mode (${state.overlayMode})` },
    ...(state.items.length > 0 ? [{ key: "c", label: "clear all" }] : []),
    { key: "esc", label: "close" }
  ]
  card.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.muted)(formatModalActionHints(hints))}`,
      width: "100%",
      height: 1,
      truncate: true,
      selectable: false
    })
  )

  container.add(card)
}

// ---------------------------------------------------------------------------
// ACP `sessionUpdate: "plan"` Conversion Helpers
// ---------------------------------------------------------------------------

const TodoListArraySchema = Schema.Array(TodoItemSchema)
const TodoListJsonStringSchema = Schema.fromJsonString(TodoListArraySchema)
const TodoWriteRawSchema = Schema.fromJsonString(
  Schema.Struct({
    todos: Schema.Union([TodoListArraySchema, TodoListJsonStringSchema])
  })
)

export interface AcpPlanEntry {
  readonly content: string
  readonly priority: TodoItemPriority
  readonly status: "pending" | "in_progress" | "completed"
  readonly _meta?: Record<string, unknown> | undefined
}

export function todoItemsToAcpPlanEntries(items: ReadonlyArray<TodoItem>): Array<AcpPlanEntry> {
  return items.map((item) => {
    const priority: TodoItemPriority = item.priority ?? "medium"
    const status: "pending" | "in_progress" | "completed" =
      item.status === "cancelled" ? "completed" : item.status
    return {
      content: item.content,
      priority,
      status,
      _meta: {
        id: item.id,
        ...(item.status === "cancelled" ? { cancelled: true } : {})
      }
    }
  })
}

export function parseTodoWriteArgsToAcpPlanEntries(
  rawArgs: string | undefined
): Array<AcpPlanEntry> | undefined {
  if (!rawArgs) return undefined
  const decoded = Schema.decodeOption(TodoWriteRawSchema)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return undefined
  return todoItemsToAcpPlanEntries(decoded.value.todos)
}
