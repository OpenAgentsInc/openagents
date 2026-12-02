import {
  GHOSTTY_CELL_WIDE,
  GhosttyTerminalCore,
  ghosttyColorsEqual,
  type GhosttyCell,
  type GhosttyMouseReport,
  type GhosttyScrollbar,
  type GhosttySnapshot,
  type GhosttyTheme
} from "./core.ts"
import { isMacPlatform, resolveKeyboardKeys } from "./keyCodes.ts"
import { collectWrappedTerminalLinkLine, extractTerminalLinks } from "./links.ts"
import {
  measureGhosttyCell,
  monochromeTerminalTheme,
  renderGhosttySnapshot,
  terminalGridSize,
  type GhosttyCellMetrics,
  type GhosttyCellRange
} from "./renderer.ts"

const DEFAULT_TERMINAL_FONT_SIZE = 12
const DEFAULT_TERMINAL_FONT_FAMILY =
  '"SF Mono", "SFMono-Regular", ui-monospace, Menlo, Monaco, Consolas, "Liberation Mono", monospace'
const CONTENT_PADDING = 6
const MIN_SCROLLBAR_THUMB_HEIGHT = 18
const CURSOR_BLINK_INTERVAL_MS = 530
const SELECTION_MULTI_CLICK_INTERVAL_MS = 400
const TERMINAL_LINK_DRAG_THRESHOLD_PX = 4
const SYNCHRONIZED_OUTPUT_RENDER_TIMEOUT_MS = 500

export interface GhosttyTerminalFont {
  readonly family?: string | undefined
  readonly size?: number | undefined
}

export interface TerminalLinkWithRange {
  readonly text: string
  readonly range: GhosttyCellRange
  readonly fallback?: TerminalLinkWithRange | undefined
}

export interface GhosttySelectionPosition {
  readonly start: { readonly x: number; readonly y: number }
  readonly end: { readonly x: number; readonly y: number }
}

export interface GhosttyTerminalSurfaceOptions {
  readonly theme: GhosttyTheme
  readonly font?: GhosttyTerminalFont | undefined
  readonly visible?: boolean | undefined
  readonly onData: (data: string) => void
  readonly onBinary: (data: string) => void
  readonly onReply: (data: string) => void
  readonly onResize: (cols: number, rows: number) => void
  readonly onSelectionChange: () => void
  readonly beforeKey?: ((event: KeyboardEvent) => boolean) | undefined
  readonly onLinkActivate: (text: string, event: MouseEvent) => void
}

function terminalCellText(cell: GhosttyCell): string {
  if (cell.wide === GHOSTTY_CELL_WIDE.spacerTail || cell.wide === GHOSTTY_CELL_WIDE.spacerHead) {
    return ""
  }
  return cell.text || " "
}

function terminalRowText(row: GhosttySnapshot["rowData"][number], trimRight: boolean): string {
  const text = row.cells.map(terminalCellText).join("")
  return trimRight ? text.trimEnd() : text
}

function terminalColumnOffset(row: GhosttySnapshot["rowData"][number], column: number): number {
  let offset = 0
  for (let cellIndex = 0; cellIndex < column; cellIndex += 1) {
    const cell = row.cells[cellIndex]
    offset += cell ? terminalCellText(cell).length : 1
  }
  return offset
}

function terminalColumnAtOffset(row: GhosttySnapshot["rowData"][number], offset: number): number {
  for (let column = 0; column < row.cells.length; column += 1) {
    const nextOffset = terminalColumnOffset(row, column + 1)
    if (offset < nextOffset) return column
  }
  return Math.max(0, row.cells.length - 1)
}

export function terminalLinkAtPositionWithRange(
  rows: GhosttySnapshot["rowData"],
  rowIndex: number,
  column: number
): TerminalLinkWithRange | null {
  const wrappedLine = collectWrappedTerminalLinkLine(rowIndex + 1, (index) => {
    const row = rows[index]
    if (!row) return null
    return {
      isWrapped: row.isWrapContinuation,
      translateToString: (trimRight = false) => terminalRowText(row, trimRight)
    }
  })
  if (!wrappedLine) return null
  const firstSegment = wrappedLine.segments[0]
  if (firstSegment && rows[firstSegment.bufferLineNumber - 1]?.isWrapContinuation) {
    return null
  }
  const segment = wrappedLine.segments.find((value) => value.bufferLineNumber === rowIndex + 1)
  const row = rows[rowIndex]
  if (!segment || !row) return null
  const lastSegment = wrappedLine.segments.at(-1)
  const lastRow = lastSegment ? rows[lastSegment.bufferLineNumber - 1] : undefined
  const continuesBelowViewport = lastRow !== undefined && lastRow.wrapsToNext
  const hitColumn = row.cells[column]?.wide === GHOSTTY_CELL_WIDE.spacerTail ? column - 1 : column
  const offset = segment.startIndex + terminalColumnOffset(row, hitColumn)
  const rangeOf = (start: number, end: number): GhosttyCellRange | null => {
    const startSegment = wrappedLine.segments.find(
      (value) => start >= value.startIndex && start < value.endIndex
    )
    const endSegment = wrappedLine.segments.find(
      (value) => end - 1 >= value.startIndex && end - 1 < value.endIndex
    )
    const startRow = startSegment ? rows[startSegment.bufferLineNumber - 1] : undefined
    const endRow = endSegment ? rows[endSegment.bufferLineNumber - 1] : undefined
    if (!startSegment || !endSegment || !startRow || !endRow) return null
    const endColumn = terminalColumnAtOffset(endRow, end - 1 - endSegment.startIndex)
    return {
      start: {
        x: terminalColumnAtOffset(startRow, start - startSegment.startIndex),
        y: startSegment.bufferLineNumber - 1
      },
      end: {
        x:
          endRow.cells[endColumn + 1]?.wide === GHOSTTY_CELL_WIDE.spacerTail
            ? endColumn + 1
            : endColumn,
        y: endSegment.bufferLineNumber - 1
      }
    }
  }
  for (const match of extractTerminalLinks(wrappedLine.text)) {
    if (offset >= match.start && offset < match.end) {
      if (match.end === wrappedLine.text.length && continuesBelowViewport) return null
      const range = rangeOf(match.start, match.end)
      if (!range) return null
      const fallbackRange =
        match.fallback && offset < match.fallback.end
          ? rangeOf(match.start, match.fallback.end)
          : null
      return {
        text: match.text,
        range,
        ...(match.fallback && fallbackRange
          ? { fallback: { text: match.fallback.text, range: fallbackRange } }
          : {})
      }
    }
  }
  return null
}

function isCopyShortcut(event: KeyboardEvent): boolean {
  const keys = resolveKeyboardKeys(event)
  if (!keys.has("c")) return false
  return isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && event.shiftKey
}

function isPasteShortcut(event: KeyboardEvent): boolean {
  const keys = resolveKeyboardKeys(event)
  if (!keys.has("v")) return false
  return isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && event.shiftKey
}

function ghosttyMouseButton(button: number): number | null {
  switch (button) {
    case 0:
      return 1
    case 1:
      return 3
    case 2:
      return 2
    case 3:
      return 4
    case 4:
      return 5
    default:
      return null
  }
}

function detectDarkTheme(): boolean {
  if (typeof document === "undefined") return true
  const attr = document.documentElement.getAttribute("data-theme")
  if (attr === "light") return false
  if (attr === "dark") return true
  return document.documentElement.classList.contains("dark")
}

export function resolveMonochromeThemeFromDom(): GhosttyTheme {
  return monochromeTerminalTheme(detectDarkTheme())
}

export class GhosttyTerminalSurface {
  readonly canvas: HTMLCanvasElement
  readonly input: HTMLTextAreaElement
  readonly scrollbar: HTMLDivElement
  cols = 80
  rows = 24

  private readonly mount: HTMLElement
  private readonly context: CanvasRenderingContext2D
  private readonly core: GhosttyTerminalCore
  private readonly options: GhosttyTerminalSurfaceOptions
  private readonly scrollbarThumb: HTMLDivElement
  private resizeObserver: ResizeObserver | null = null
  private visible: boolean
  private hasSize = false
  private metrics: GhosttyCellMetrics
  private fontFamily: string
  private fontSize: number
  private snapshot: GhosttySnapshot | null = null
  private frame = 0
  private synchronizedRenderTimer: number | null = null
  private cursorTimer: number | null = null
  private resizeNotifyTimer: number | null = null
  private cursorOn = true
  private renderedCursorY: number | null = null
  private forceFullRender = true
  private scrollbarDirty = true
  private scrollbarState: GhosttyScrollbar | null = null
  private scrollbarPointerId: number | null = null
  private scrollbarPointerOffset = 0
  private disposed = false
  private focused = false
  private composing = false
  private resizeNotified = false
  private canvasConfigured = false
  private canvasDevicePixelRatio = 0
  private theme: GhosttyTheme
  private hoveredLink: TerminalLinkWithRange | null = null
  private selectionAnchorScreen: { x: number; y: number } | null = null
  private selectionEnd: { x: number; y: number } | null = null
  private selectionMoved = false
  private selectionMode: "cell" | "word" | "line" = "cell"
  private selectionClick: { count: number; time: number; x: number; y: number } | null = null
  private linkPointerId: number | null = null
  private linkCandidate: TerminalLinkWithRange | null = null
  private linkOrigin: { x: number; y: number } | null = null
  private mouseReportingPointerId: number | null = null
  private mouseReportingButton: number | null = null
  private lastMouseMotion: GhosttyMouseReport | null = null
  private wheelRemainder = 0
  private readonly encodedKeyCodes = new Set<string>()
  private readonly reducedMotionMedia: MediaQueryList | null

  private constructor(
    mount: HTMLElement,
    canvas: HTMLCanvasElement,
    input: HTMLTextAreaElement,
    scrollbar: HTMLDivElement,
    scrollbarThumb: HTMLDivElement,
    context: CanvasRenderingContext2D,
    core: GhosttyTerminalCore,
    metrics: GhosttyCellMetrics,
    fontFamily: string,
    fontSize: number,
    options: GhosttyTerminalSurfaceOptions
  ) {
    this.mount = mount
    this.canvas = canvas
    this.input = input
    this.scrollbar = scrollbar
    this.scrollbarThumb = scrollbarThumb
    this.context = context
    this.core = core
    this.metrics = metrics
    this.fontFamily = fontFamily
    this.fontSize = fontSize
    this.options = options
    this.visible = options.visible ?? true
    this.theme = options.theme
    this.focused = document.activeElement === input
    this.reducedMotionMedia =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null
    this.installEvents()
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.fit())
      this.resizeObserver.observe(mount)
    }
  }

  static async create(
    mount: HTMLElement,
    options: GhosttyTerminalSurfaceOptions
  ): Promise<GhosttyTerminalSurface> {
    const canvas = document.createElement("canvas")
    canvas.className = "oa-terminal-canvas"
    canvas.style.cssText = "display:block;width:100%;height:100%;cursor:text;touch-action:pan-x pinch-zoom;"
    canvas.setAttribute("aria-hidden", "true")

    const input = document.createElement("textarea")
    input.className = "oa-terminal-input"
    input.autocapitalize = "off"
    input.autocomplete = "off"
    input.spellcheck = false
    input.setAttribute("aria-label", "Interactive terminal input")
    input.style.cssText =
      "position:absolute;left:6px;top:6px;width:1px;height:1px;opacity:0;padding:0;border:0;resize:none;pointer-events:none;"

    const scrollbar = document.createElement("div")
    scrollbar.className = "oa-terminal-scrollbar"
    scrollbar.setAttribute("role", "scrollbar")
    scrollbar.setAttribute("aria-orientation", "vertical")
    scrollbar.setAttribute("aria-label", "Terminal scrollback")
    scrollbar.hidden = true

    const scrollbarThumb = document.createElement("div")
    scrollbarThumb.className = "oa-terminal-scrollbar-thumb"
    scrollbar.append(scrollbarThumb)

    mount.replaceChildren(canvas, input, scrollbar)

    const context = canvas.getContext("2d", { alpha: false })
    if (!context) throw new Error("Canvas 2D is unavailable")
    context.fillStyle = `rgb(${options.theme.background.r}, ${options.theme.background.g}, ${options.theme.background.b})`
    context.fillRect(0, 0, canvas.width, canvas.height)

    const fontSize = Math.max(8, Math.min(28, Math.round(options.font?.size ?? DEFAULT_TERMINAL_FONT_SIZE)))
    const fontFamily = options.font?.family?.trim() || DEFAULT_TERMINAL_FONT_FAMILY
    const metrics = measureGhosttyCell(context, fontSize, fontFamily)
    const grid = terminalGridSize(
      Math.max(mount.clientWidth, 320),
      Math.max(mount.clientHeight, 180),
      metrics,
      CONTENT_PADDING
    )
    const core = await GhosttyTerminalCore.create(
      grid.cols,
      grid.rows,
      metrics.width,
      metrics.height,
      options.theme,
      options.onReply
    )
    const surface = new GhosttyTerminalSurface(
      mount,
      canvas,
      input,
      scrollbar,
      scrollbarThumb,
      context,
      core,
      metrics,
      fontFamily,
      fontSize,
      options
    )
    surface.cols = grid.cols
    surface.rows = grid.rows
    surface.fit()
    return surface
  }

  write(data: string): void {
    if (this.disposed) return
    this.core.write(
      data,
      this.synchronizedRenderTimer === null ? undefined : () => this.cancelSynchronizedRenderTimer()
    )
    this.cursorOn = true
    this.scrollbarDirty = true
    this.requestRender()
  }

  resetAndWrite(data: string): void {
    if (this.disposed) return
    this.cancelSynchronizedRenderTimer()
    this.core.resetAndWrite(data)
    this.cursorOn = true
    this.forceFullRender = true
    this.scrollbarDirty = true
    this.requestRender()
  }

  setTheme(theme: GhosttyTheme): void {
    if (this.disposed) return
    this.theme = theme
    this.core.setTheme(theme)
    this.forceFullRender = true
    this.requestRender()
  }

  focus(): void {
    if (this.disposed || !this.visible) return
    this.input.focus({ preventScroll: true })
  }

  hasSelection(): boolean {
    return !this.disposed && this.core.selectionText().length > 0
  }

  getSelection(): string {
    return this.disposed ? "" : this.core.selectionText()
  }

  getSelectionPosition(): GhosttySelectionPosition | null {
    if (this.disposed || !this.hasSelection()) return null
    const range = this.core.selectionRange()
    if (!range) return null
    const { start, end } = range
    const before = start.y < end.y || (start.y === end.y && start.x <= end.x)
    return before ? { start, end } : { start: end, end: start }
  }

  clearSelection(): void {
    if (this.disposed) return
    this.core.clearSelection()
    this.selectionAnchorScreen = null
    this.selectionEnd = null
    this.options.onSelectionChange()
    this.forceFullRender = true
    this.requestRender()
  }

  selectAll(): void {
    if (this.disposed) return
    const range = this.core.selectAll()
    this.selectionAnchorScreen = range?.start ?? null
    this.selectionEnd = range ? this.core.screenPointToViewport(range.end.x, range.end.y) : null
    this.options.onSelectionChange()
    this.forceFullRender = true
    this.requestRender()
  }

  scrollToBottom(): void {
    if (this.disposed) return
    this.core.scrollToBottom()
    this.forceFullRender = true
    this.scrollbarDirty = true
    this.requestRender()
  }

  fit(): boolean {
    if (this.disposed || !this.visible) return false
    const width = this.mount.clientWidth
    const height = this.mount.clientHeight
    if (width <= 0 || height <= 0) {
      this.hasSize = false
      return false
    }
    this.hasSize = true
    const ratio = window.devicePixelRatio || 1
    const pixelWidth = Math.max(1, Math.round(width * ratio))
    const pixelHeight = Math.max(1, Math.round(height * ratio))
    if (
      this.canvas.width !== pixelWidth ||
      this.canvas.height !== pixelHeight ||
      !this.canvasConfigured ||
      this.canvasDevicePixelRatio !== ratio
    ) {
      this.canvas.width = pixelWidth
      this.canvas.height = pixelHeight
      this.context.setTransform(ratio, 0, 0, ratio, 0, 0)
      this.canvasConfigured = true
      this.canvasDevicePixelRatio = ratio
      this.forceFullRender = true
      this.scrollbarDirty = true
    }

    const grid = terminalGridSize(width, height, this.metrics, CONTENT_PADDING)
    if (grid.cols !== this.cols || grid.rows !== this.rows || !this.resizeNotified) {
      this.cols = grid.cols
      this.rows = grid.rows
      this.core.resize(grid.cols, grid.rows, this.metrics.width, this.metrics.height)
      this.forceFullRender = true
      this.scrollbarDirty = true
      this.notifyResize()
    }

    this.renderFrame()
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    if (this.resizeNotifyTimer !== null) {
      window.clearTimeout(this.resizeNotifyTimer)
      this.resizeNotifyTimer = null
    }
    this.cancelRender()
    this.removeEvents()
    this.core.dispose()
    this.canvas.remove()
    this.input.remove()
    this.scrollbar.remove()
  }

  private notifyResize(): void {
    this.resizeNotified = true
    if (this.resizeNotifyTimer !== null) window.clearTimeout(this.resizeNotifyTimer)
    this.resizeNotifyTimer = window.setTimeout(() => {
      this.resizeNotifyTimer = null
      if (!this.disposed) this.options.onResize(this.cols, this.rows)
    }, 120)
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (!event.repeat) this.encodedKeyCodes.delete(event.code)
    if (this.options.beforeKey && !this.options.beforeKey(event)) return
    if (event.isComposing || this.composing || event.key === "Process" || event.keyCode === 229) return

    const mac = isMacPlatform()
    const primaryMod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    if (
      resolveKeyboardKeys(event).has("a") &&
      primaryMod &&
      !event.altKey &&
      (mac ? !event.shiftKey : event.shiftKey)
    ) {
      event.preventDefault()
      event.stopPropagation()
      this.selectAll()
      return
    }

    if (isCopyShortcut(event) && this.hasSelection()) {
      event.preventDefault()
      event.stopPropagation()
      const selected = this.getSelection()
      if (selected.length > 0) {
        void navigator.clipboard?.writeText?.(selected).catch(() => undefined)
      }
      return
    }

    if (isPasteShortcut(event)) {
      const readText = navigator.clipboard?.readText
      if (typeof readText === "function") {
        event.preventDefault()
        event.stopPropagation()
        void readText
          .call(navigator.clipboard)
          .then((text) => {
            if (!this.disposed && text.length > 0) {
              this.options.onData(this.core.encodePaste(text))
            }
          })
          .catch(() => undefined)
        return
      }
    }

    if (
      event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      (event.key === "PageUp" || event.key === "PageDown") &&
      !this.core.isAlternateScreen()
    ) {
      event.preventDefault()
      event.stopPropagation()
      this.scrollViewport(Math.max(1, this.rows - 2) * (event.key === "PageUp" ? -1 : 1))
      return
    }

    const encoded = this.core.encodeKey(event)
    if (encoded.length === 0) return
    this.encodedKeyCodes.add(event.code)
    event.preventDefault()
    event.stopPropagation()
    this.options.onData(encoded)
  }

  private readonly onKeyUp = (event: KeyboardEvent) => {
    if (!this.encodedKeyCodes.delete(event.code)) return
    if (event.isComposing || this.composing) return
    const encoded = this.core.encodeKey(event, "release")
    if (encoded.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    this.options.onData(encoded)
  }

  private readonly onInput = (event: Event) => {
    const inputEvent = event as InputEvent
    if (this.composing || inputEvent.isComposing) return
    const data = this.input.value || inputEvent.data || ""
    this.input.value = ""
    if (data.length > 0) this.options.onData(data)
  }

  private readonly onCompositionStart = () => {
    this.composing = true
  }

  private readonly onCompositionEnd = (event: CompositionEvent) => {
    this.composing = false
    const data = this.input.value || event.data || ""
    this.input.value = ""
    if (data.length > 0) this.options.onData(data)
  }

  private readonly onPaste = (event: ClipboardEvent) => {
    event.preventDefault()
    const data = event.clipboardData?.getData("text/plain") ?? ""
    if (data.length > 0) {
      this.options.onData(this.core.encodePaste(data))
    }
  }

  private readonly onFocus = () => {
    if (!this.focused) {
      this.focused = true
      const seq = this.core.encodeFocus(true)
      if (seq.length > 0) this.options.onData(seq)
    }
    this.cursorOn = true
    this.requestRender()
  }

  private readonly onBlur = () => {
    if (this.focused) {
      this.focused = false
      const seq = this.core.encodeFocus(false)
      if (seq.length > 0) this.options.onData(seq)
    }
    this.cursorOn = true
    this.requestRender()
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    this.focus()
    if (this.core.isMouseTracking() && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      const btn = ghosttyMouseButton(event.button)
      if (btn !== null) {
        event.preventDefault()
        this.mouseReportingPointerId = event.pointerId
        this.mouseReportingButton = btn
        this.sendMouse("press", btn, event)
        this.canvas.setPointerCapture(event.pointerId)
        return
      }
    }
    if (event.button !== 0) return

    const link = this.findLinkAt(event.clientX, event.clientY)
    const linkMod = isMacPlatform() ? event.metaKey : event.ctrlKey
    if (link && linkMod && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      this.linkPointerId = event.pointerId
      this.linkCandidate = link
      this.linkOrigin = { x: event.clientX, y: event.clientY }
      this.canvas.setPointerCapture(event.pointerId)
      return
    }

    const prev = this.selectionClick
    const repeats =
      prev !== null &&
      event.timeStamp - prev.time <= SELECTION_MULTI_CLICK_INTERVAL_MS &&
      Math.hypot(event.clientX - prev.x, event.clientY - prev.y) <= TERMINAL_LINK_DRAG_THRESHOLD_PX
    const count = repeats ? (prev.count >= 3 ? 1 : prev.count + 1) : 1
    this.selectionClick = { count, time: event.timeStamp, x: event.clientX, y: event.clientY }
    this.selectionMoved = false
    this.selectionMode = count >= 3 ? "line" : count === 2 ? "word" : "cell"

    const cell = this.cellAt(event.clientX, event.clientY)
    const range =
      this.selectionMode === "line"
        ? this.core.selectLine(cell.x, cell.y)
        : this.selectionMode === "word"
          ? this.core.selectWord(cell.x, cell.y)
          : null
    if (range) {
      this.selectionAnchorScreen = range.screen.start
      this.selectionEnd = range.viewport.end
      this.options.onSelectionChange()
    } else {
      const screen = this.core.viewportPointToScreen(cell.x, cell.y)
      this.selectionAnchorScreen = screen
      this.selectionEnd = cell
      if (screen) this.core.setSelection({ ...screen, tag: 2 }, { ...screen, tag: 2 })
      else this.core.setSelection(cell, cell)
    }
    this.canvas.setPointerCapture(event.pointerId)
    this.forceFullRender = true
    this.requestRender()
  }

  private readonly onPointerMove = (event: PointerEvent) => {
    if (this.linkPointerId === event.pointerId && this.linkOrigin) {
      if (
        Math.hypot(event.clientX - this.linkOrigin.x, event.clientY - this.linkOrigin.y) >
        TERMINAL_LINK_DRAG_THRESHOLD_PX
      ) {
        this.linkPointerId = null
        this.linkCandidate = null
        this.linkOrigin = null
      }
      return
    }
    if (this.mouseReportingPointerId === event.pointerId) {
      event.preventDefault()
      this.sendMouse("motion", this.mouseReportingButton, event)
      return
    }
    if (!this.selectionAnchorScreen || !this.canvas.hasPointerCapture(event.pointerId)) {
      const linkMod = isMacPlatform() ? event.metaKey : event.ctrlKey
      const found = linkMod ? this.findLinkAt(event.clientX, event.clientY) : null
      this.setHoveredLink(found)
      return
    }
    const cell = this.cellAt(event.clientX, event.clientY)
    if (cell.x === this.selectionEnd?.x && cell.y === this.selectionEnd.y) return
    this.selectionMoved = true
    this.selectionEnd = cell
    const screen = this.core.viewportPointToScreen(cell.x, cell.y)
    if (screen && this.selectionAnchorScreen) {
      this.core.setSelection({ ...this.selectionAnchorScreen, tag: 2 }, { ...screen, tag: 2 })
      this.options.onSelectionChange()
      this.forceFullRender = true
      this.requestRender()
    }
  }

  private readonly onPointerUp = (event: PointerEvent) => {
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId)
    }
    if (this.linkPointerId === event.pointerId) {
      const link = this.linkCandidate
      this.linkPointerId = null
      this.linkCandidate = null
      this.linkOrigin = null
      if (link && event.type !== "pointercancel") {
        this.options.onLinkActivate(link.text, event)
      }
      return
    }
    if (this.mouseReportingPointerId === event.pointerId) {
      this.sendMouse("release", this.mouseReportingButton, event)
      this.mouseReportingPointerId = null
      this.mouseReportingButton = null
      return
    }
    if (!this.selectionMoved && this.selectionMode === "cell") {
      this.clearSelection()
    } else {
      this.options.onSelectionChange()
    }
  }

  private readonly onPointerLeave = () => {
    this.setHoveredLink(null)
  }

  private readonly onWheel = (event: WheelEvent) => {
    if (event.deltaY === 0) return
    event.preventDefault()
    const pixels =
      event.deltaMode === 1
        ? event.deltaY * this.metrics.height
        : event.deltaMode === 2
          ? event.deltaY * this.rows * this.metrics.height
          : event.deltaY
    const total = this.wheelRemainder + pixels / this.metrics.height
    const deltaRows = Math.trunc(total)
    this.wheelRemainder = total - deltaRows
    if (deltaRows === 0) return
    if (this.core.isAlternateScreen()) {
      const appCursor = this.core.isApplicationCursorKeys()
      const seq = deltaRows < 0 ? (appCursor ? "\x1bOA" : "\x1b[A") : appCursor ? "\x1bOB" : "\x1b[B"
      this.options.onData(seq.repeat(Math.abs(deltaRows)))
      return
    }
    this.scrollViewport(deltaRows)
  }

  private readonly onScrollbarPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !this.scrollbarState) return
    const bounds = this.scrollbar.getBoundingClientRect()
    const total = Math.max(0, this.scrollbarState.total)
    const len = Math.max(0, Math.min(this.scrollbarState.len, total))
    const maxOffset = Math.max(0, total - len)
    if (bounds.height <= 0 || maxOffset === 0) return
    event.preventDefault()
    const thumbHeight = Math.min(bounds.height, Math.max(MIN_SCROLLBAR_THUMB_HEIGHT, (bounds.height * len) / total))
    const travel = Math.max(1, bounds.height - thumbHeight)
    const thumbTop = travel * (this.scrollbarState.offset / maxOffset)
    this.scrollbarPointerId = event.pointerId
    this.scrollbarPointerOffset =
      event.target === this.scrollbarThumb ? event.clientY - bounds.top - thumbTop : thumbHeight / 2
    this.scrollbar.setPointerCapture(event.pointerId)
    this.scrollToScrollbarPointer(event.clientY, bounds)
  }

  private readonly onScrollbarPointerMove = (event: PointerEvent) => {
    if (event.pointerId !== this.scrollbarPointerId) return
    event.preventDefault()
    this.scrollToScrollbarPointer(event.clientY, this.scrollbar.getBoundingClientRect())
  }

  private readonly onScrollbarPointerUp = (event: PointerEvent) => {
    if (event.pointerId !== this.scrollbarPointerId) return
    this.scrollbarPointerId = null
    if (this.scrollbar.hasPointerCapture(event.pointerId)) {
      this.scrollbar.releasePointerCapture(event.pointerId)
    }
  }

  private scrollToScrollbarPointer(clientY: number, bounds: DOMRect): void {
    const state = this.scrollbarState
    if (!state || bounds.height <= 0) return
    const total = Math.max(0, state.total)
    const len = Math.max(0, Math.min(state.len, total))
    const maxOffset = Math.max(0, total - len)
    if (maxOffset === 0) return
    const thumbHeight = Math.min(bounds.height, Math.max(MIN_SCROLLBAR_THUMB_HEIGHT, (bounds.height * len) / total))
    const travel = Math.max(1, bounds.height - thumbHeight)
    const top = Math.max(0, Math.min(clientY - bounds.top - this.scrollbarPointerOffset, travel))
    const targetOffset = Math.round((top / travel) * maxOffset)
    this.scrollViewport(targetOffset - state.offset)
  }

  private scrollViewport(deltaRows: number): void {
    const state = this.core.scrollbarState()
    let delta = Math.trunc(deltaRows)
    if (state !== null) {
      const maxOffset = Math.max(0, state.total - state.len)
      const next = Math.max(0, Math.min(state.offset + delta, maxOffset))
      delta = next - state.offset
      this.scrollbarState = { ...state, offset: next }
    }
    if (delta === 0) return
    this.core.scroll(delta)
    this.forceFullRender = true
    this.scrollbarDirty = true
    this.requestRender()
  }

  private setHoveredLink(link: TerminalLinkWithRange | null): void {
    const prev = this.hoveredLink
    const same =
      prev?.text === link?.text &&
      prev?.range.start.x === link?.range.start.x &&
      prev?.range.start.y === link?.range.start.y
    this.canvas.style.cursor = link ? "pointer" : "text"
    if (same) return
    this.hoveredLink = link
    this.forceFullRender = true
    this.requestRender()
  }

  private findLinkAt(clientX: number, clientY: number): TerminalLinkWithRange | null {
    if (!this.snapshot) return null
    const bounds = this.canvas.getBoundingClientRect()
    const gx = clientX - bounds.left - CONTENT_PADDING
    const gy = clientY - bounds.top - CONTENT_PADDING
    if (gx < 0 || gy < 0 || gx >= this.cols * this.metrics.width || gy >= this.rows * this.metrics.height) {
      return null
    }
    const col = Math.floor(gx / this.metrics.width)
    const row = Math.floor(gy / this.metrics.height)
    const explicit = this.core.hyperlinkAt(col, row)
    if (explicit) {
      return {
        text: explicit,
        range: { start: { x: col, y: row }, end: { x: col, y: row } }
      }
    }
    return terminalLinkAtPositionWithRange(this.snapshot.rowData, row, col)
  }

  private cellAt(clientX: number, clientY: number): { x: number; y: number } {
    const bounds = this.canvas.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(this.cols - 1, Math.floor((clientX - bounds.left - CONTENT_PADDING) / this.metrics.width))),
      y: Math.max(0, Math.min(this.rows - 1, Math.floor((clientY - bounds.top - CONTENT_PADDING) / this.metrics.height)))
    }
  }

  private sendMouse(action: "press" | "release" | "motion", button: number | null, event: MouseEvent): void {
    const bounds = this.canvas.getBoundingClientRect()
    const report = this.core.encodeMouse({
      action,
      button,
      mods:
        (event.shiftKey ? 1 : 0) |
        (event.ctrlKey ? 1 << 1 : 0) |
        (event.altKey ? 1 << 2 : 0) |
        (event.metaKey ? 1 << 3 : 0),
      x: Math.max(0, event.clientX - bounds.left),
      y: Math.max(0, event.clientY - bounds.top),
      screenWidth: bounds.width,
      screenHeight: bounds.height,
      cellWidth: this.metrics.width,
      cellHeight: this.metrics.height,
      paddingLeft: CONTENT_PADDING,
      paddingRight: CONTENT_PADDING,
      paddingTop: CONTENT_PADDING,
      paddingBottom: CONTENT_PADDING,
      anyButtonPressed: event.buttons !== 0
    })
    if (
      action === "motion" &&
      this.lastMouseMotion &&
      this.lastMouseMotion.data === report.data &&
      this.lastMouseMotion.binary === report.binary
    ) {
      return
    }
    this.lastMouseMotion = action === "motion" ? report : null
    if (report.data.length === 0) return
    if (report.binary) this.options.onBinary(report.data)
    else this.options.onData(report.data)
  }

  private installEvents(): void {
    this.input.addEventListener("keydown", this.onKeyDown)
    this.input.addEventListener("keyup", this.onKeyUp)
    this.input.addEventListener("input", this.onInput)
    this.input.addEventListener("paste", this.onPaste)
    this.input.addEventListener("compositionstart", this.onCompositionStart)
    this.input.addEventListener("compositionend", this.onCompositionEnd)
    this.input.addEventListener("focus", this.onFocus)
    this.input.addEventListener("blur", this.onBlur)
    this.canvas.addEventListener("pointerdown", this.onPointerDown)
    this.canvas.addEventListener("pointermove", this.onPointerMove)
    this.canvas.addEventListener("pointerup", this.onPointerUp)
    this.canvas.addEventListener("pointercancel", this.onPointerUp)
    this.canvas.addEventListener("pointerleave", this.onPointerLeave)
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false })
    this.scrollbar.addEventListener("pointerdown", this.onScrollbarPointerDown)
    this.scrollbar.addEventListener("pointermove", this.onScrollbarPointerMove)
    this.scrollbar.addEventListener("pointerup", this.onScrollbarPointerUp)
    this.scrollbar.addEventListener("pointercancel", this.onScrollbarPointerUp)
  }

  private removeEvents(): void {
    this.input.removeEventListener("keydown", this.onKeyDown)
    this.input.removeEventListener("keyup", this.onKeyUp)
    this.input.removeEventListener("input", this.onInput)
    this.input.removeEventListener("paste", this.onPaste)
    this.input.removeEventListener("compositionstart", this.onCompositionStart)
    this.input.removeEventListener("compositionend", this.onCompositionEnd)
    this.input.removeEventListener("focus", this.onFocus)
    this.input.removeEventListener("blur", this.onBlur)
    this.canvas.removeEventListener("pointerdown", this.onPointerDown)
    this.canvas.removeEventListener("pointermove", this.onPointerMove)
    this.canvas.removeEventListener("pointerup", this.onPointerUp)
    this.canvas.removeEventListener("pointercancel", this.onPointerUp)
    this.canvas.removeEventListener("pointerleave", this.onPointerLeave)
    this.canvas.removeEventListener("wheel", this.onWheel)
    this.scrollbar.removeEventListener("pointerdown", this.onScrollbarPointerDown)
    this.scrollbar.removeEventListener("pointermove", this.onScrollbarPointerMove)
    this.scrollbar.removeEventListener("pointerup", this.onScrollbarPointerUp)
    this.scrollbar.removeEventListener("pointercancel", this.onScrollbarPointerUp)
  }

  private requestRender(): void {
    if (this.disposed || !this.visible || !this.hasSize) return
    if (this.deferSynchronizedRender() || this.frame !== 0) return
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0
      this.renderFrame()
    })
  }

  private cancelRender(): void {
    this.cancelSynchronizedRenderTimer()
    if (this.frame !== 0) {
      window.cancelAnimationFrame(this.frame)
      this.frame = 0
    }
    if (this.cursorTimer !== null) {
      window.clearTimeout(this.cursorTimer)
      this.cursorTimer = null
    }
  }

  private cancelSynchronizedRenderTimer(): void {
    if (this.synchronizedRenderTimer === null) return
    window.clearTimeout(this.synchronizedRenderTimer)
    this.synchronizedRenderTimer = null
  }

  private deferSynchronizedRender(): boolean {
    if (!this.core.isSynchronizedOutput()) {
      this.cancelSynchronizedRenderTimer()
      return false
    }
    if (this.synchronizedRenderTimer === null) {
      this.synchronizedRenderTimer = window.setTimeout(() => {
        this.synchronizedRenderTimer = null
        if (!this.disposed) {
          this.core.endSynchronizedOutput()
          this.renderFrame()
        }
      }, SYNCHRONIZED_OUTPUT_RENDER_TIMEOUT_MS)
    }
    return true
  }

  private updateScrollbar(): void {
    const state = this.core.scrollbarState()
    this.scrollbarState = state
    const trackHeight = Math.max(0, this.mount.clientHeight - CONTENT_PADDING * 2)
    if (!state || trackHeight <= 0 || state.total <= state.len) {
      this.scrollbar.hidden = true
      return
    }
    const maxOffset = Math.max(1, state.total - state.len)
    const thumbHeight = Math.min(
      trackHeight,
      Math.max(MIN_SCROLLBAR_THUMB_HEIGHT, (trackHeight * state.len) / state.total)
    )
    const travel = Math.max(0, trackHeight - thumbHeight)
    const thumbTop = travel * (Math.min(state.offset, maxOffset) / maxOffset)
    this.scrollbar.hidden = false
    this.scrollbarThumb.style.height = `${thumbHeight}px`
    this.scrollbarThumb.style.transform = `translateY(${thumbTop}px)`
  }

  private renderFrame(): void {
    if (this.disposed || !this.visible || !this.hasSize) return
    if (this.deferSynchronizedRender()) return
    const previousBackground = this.snapshot?.background
    this.snapshot = this.core.snapshot()
    if (previousBackground && !ghosttyColorsEqual(previousBackground, this.snapshot.background)) {
      this.forceFullRender = true
    }
    const shouldBlink =
      this.focused &&
      this.snapshot.cursorBlinking &&
      this.snapshot.cursorVisible &&
      !(this.reducedMotionMedia?.matches ?? false)
    if (!shouldBlink) this.cursorOn = true

    renderGhosttySnapshot({
      context: this.context,
      snapshot: this.snapshot,
      metrics: this.metrics,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      padding: CONTENT_PADDING,
      originY: CONTENT_PADDING,
      forceFull: this.forceFullRender,
      cursorOn: this.cursorOn,
      previousCursorY: this.renderedCursorY,
      focused: this.focused,
      hoveredLinkRange: this.hoveredLink?.range ?? null,
      selectionBackground: this.theme.selectionBackground
    })

    if (this.snapshot.cursorVisible && this.snapshot.cursorX >= 0 && this.snapshot.cursorY >= 0) {
      this.input.style.left = `${CONTENT_PADDING + this.snapshot.cursorX * this.metrics.width}px`
      this.input.style.top = `${CONTENT_PADDING + this.snapshot.cursorY * this.metrics.height}px`
    }

    this.renderedCursorY =
      this.cursorOn && this.snapshot.cursorVisible && this.snapshot.cursorY >= 0
        ? this.snapshot.cursorY
        : null
    if (this.scrollbarDirty) {
      this.scrollbarDirty = false
      this.updateScrollbar()
    }
    this.forceFullRender = false

    if (this.cursorTimer !== null) {
      window.clearTimeout(this.cursorTimer)
      this.cursorTimer = null
    }
    if (shouldBlink) {
      this.cursorTimer = window.setTimeout(() => {
        this.cursorTimer = null
        this.cursorOn = !this.cursorOn
        this.requestRender()
      }, CURSOR_BLINK_INTERVAL_MS)
    }
  }
}
