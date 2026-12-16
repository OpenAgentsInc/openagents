/**
 * Layer 7 — Interactive `/copy` Response & Fenced Code-Block Picker Modal.
 *
 * Built on `src/tui/modalPrimitives.ts` (`TabbedModalFrame`, `ModalOverlayDescriptor`)
 * and copies via `copyToClipboardUnified` from `src/tui/terminalProtocol.ts`.
 *
 * Features:
 * - Extracts full assistant responses and every fenced code block (``` and ~~~)
 * - Displays language badges, line counts, byte sizes, and scrollable code preview
 * - Filter tabs (`All | Code | Responses`) + `/` search filter
 * - Instant `1`–`9` numeric copy shortcuts + `Enter` to copy selected entry
 * - Safe injectable `UnifiedClipboardOptions` for deterministic testing
 */
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { ChatMessage } from "../chat/provider.ts"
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
import { computeResumeWindow } from "./resumePicker.ts"
import {
  copyToClipboardUnified,
  type UnifiedClipboardOptions,
  type UnifiedClipboardResult
} from "./terminalProtocol.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type CopyPickerTabId = "all" | "code" | "responses"

export type CopyEntryKind = "response" | "code-block"

export interface CopyableEntry {
  readonly id: string
  readonly kind: CopyEntryKind
  readonly title: string
  readonly language: string
  readonly content: string
  readonly lineCount: number
  readonly byteLength: number
  readonly turnIndex: number
  readonly blockIndex?: number | undefined
  readonly previewLines: ReadonlyArray<string>
}

export interface CopyPickerState {
  readonly activeTab: CopyPickerTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<CopyPickerTabId>>
  readonly entries: ReadonlyArray<CopyableEntry>
  readonly searchMode: boolean
  readonly searchQuery: string
  readonly selectedIndex: number
  readonly listScrollOffset: number
  readonly maxVisibleRows: number
  readonly previewScrollOffset: number
  readonly previewViewportLines: number
  readonly notice?: string | undefined
}

export interface CopyPickerResult {
  readonly copied: boolean
  readonly entry?: CopyableEntry | undefined
  readonly clipboardResult?: UnifiedClipboardResult | undefined
}

export interface CreateCopyPickerOptions {
  readonly messages?: ReadonlyArray<ChatMessage> | undefined
  readonly entries?: ReadonlyArray<CopyableEntry> | undefined
  readonly maxResponses?: number | undefined
  readonly initialTab?: CopyPickerTabId | undefined
  readonly maxVisibleRows?: number | undefined
  readonly previewViewportLines?: number | undefined
  readonly clipboardOptions?: UnifiedClipboardOptions | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((result: CopyPickerResult) => void) | undefined
}

export interface ExtractedFencedCodeBlock {
  readonly language: string
  readonly content: string
  readonly startLine: number
  readonly endLine: number
}

/**
 * Parse all fenced code blocks (supporting both backtick ```` ``` ```` and tilde `~~~` fences
 * of length >= 3) from a Markdown string.
 */
export function extractFencedCodeBlocks(markdown: string): ReadonlyArray<ExtractedFencedCodeBlock> {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n")
  const blocks: Array<ExtractedFencedCodeBlock> = []

  let inFence = false
  let fenceChar = ""
  let fenceLen = 0
  let currentLang = "text"
  let blockStartLine = 0
  let buffer: Array<string> = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (!inFence) {
      const openMatch = /^\s*(`{3,}|~{3,})([^\n]*)$/.exec(line)
      if (openMatch && openMatch[1]) {
        const marker = openMatch[1]
        const info = (openMatch[2] ?? "").trim()
        // Per CommonMark, backtick fence info strings cannot contain backticks
        if (marker[0] === "`" && info.includes("`")) {
          continue
        }
        inFence = true
        fenceChar = marker[0]!
        fenceLen = marker.length
        const rawLang = info.split(/\s+/)[0] ?? ""
        currentLang = rawLang.length > 0 ? rawLang.toLowerCase() : "text"
        blockStartLine = i + 1
        buffer = []
      }
      continue
    }

    const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`)
    if (closeRe.test(line)) {
      blocks.push({
        language: currentLang,
        content: buffer.join("\n"),
        startLine: blockStartLine,
        endLine: i + 1
      })
      inFence = false
      buffer = []
      continue
    }
    buffer.push(line)
  }

  // Handle unclosed trailing fence gracefully (e.g. mid-stream response)
  if (inFence && buffer.length > 0) {
    blocks.push({
      language: currentLang,
      content: buffer.join("\n"),
      startLine: blockStartLine,
      endLine: lines.length
    })
  }

  return blocks
}

function summarizeFirstNonEmptyLine(text: string, fallback: string): string {
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = raw.trim()
    if (trimmed.length > 0) {
      return trimmed.length > 64 ? `${trimmed.slice(0, 63)}…` : trimmed
    }
  }
  return fallback
}

/**
 * Extract full assistant responses and all fenced code blocks (newest assistant turn first).
 */
export function extractCopyableEntries(
  messages: ReadonlyArray<ChatMessage>,
  options: { readonly maxResponses?: number | undefined } = {}
): ReadonlyArray<CopyableEntry> {
  const maxResponses = Math.max(1, options.maxResponses ?? 8)
  const assistantMessages: Array<{ readonly turnIndex: number; readonly content: string }> = []
  let assistantTurn = 0
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.content.trim().length > 0) {
      assistantTurn += 1
      assistantMessages.push({ turnIndex: assistantTurn, content: msg.content })
    }
  }

  const recent = assistantMessages.slice(-maxResponses).reverse()
  const entries: Array<CopyableEntry> = []

  for (let rIdx = 0; rIdx < recent.length; rIdx += 1) {
    const item = recent[rIdx]!
    const labelSuffix = rIdx === 0 ? "Latest response" : `Response #${item.turnIndex}`
    const fullLines = item.content.replace(/\r\n/g, "\n").split("\n")
    entries.push({
      id: `resp-${item.turnIndex}`,
      kind: "response",
      title: `${labelSuffix}: ${summarizeFirstNonEmptyLine(item.content, "(response)")}`,
      language: "markdown",
      content: item.content,
      lineCount: fullLines.length,
      byteLength: Buffer.byteLength(item.content, "utf8"),
      turnIndex: item.turnIndex,
      previewLines: fullLines
    })

    const blocks = extractFencedCodeBlocks(item.content)
    for (let bIdx = 0; bIdx < blocks.length; bIdx += 1) {
      const block = blocks[bIdx]!
      const blockLines = block.content.length > 0 ? block.content.split("\n") : [""]
      entries.push({
        id: `code-${item.turnIndex}-${bIdx + 1}`,
        kind: "code-block",
        title: `Block ${bIdx + 1} (${labelSuffix}): ${summarizeFirstNonEmptyLine(block.content, "(empty block)")}`,
        language: block.language,
        content: block.content,
        lineCount: blockLines.length,
        byteLength: Buffer.byteLength(block.content, "utf8"),
        turnIndex: item.turnIndex,
        blockIndex: bIdx + 1,
        previewLines: blockLines
      })
    }
  }

  return entries
}

function buildCopyTabs(
  entries: ReadonlyArray<CopyableEntry>
): ReadonlyArray<ModalTabSpec<CopyPickerTabId>> {
  const codeCount = entries.filter((e) => e.kind === "code-block").length
  const respCount = entries.filter((e) => e.kind === "response").length
  return [
    { id: "all", label: "All", badge: String(entries.length) },
    { id: "code", label: "Code Blocks", badge: String(codeCount) },
    { id: "responses", label: "Responses", badge: String(respCount) }
  ]
}

export function filterCopyableEntries(
  entries: ReadonlyArray<CopyableEntry>,
  tab: CopyPickerTabId,
  query: string
): ReadonlyArray<CopyableEntry> {
  const byTab =
    tab === "code"
      ? entries.filter((e) => e.kind === "code-block")
      : tab === "responses"
        ? entries.filter((e) => e.kind === "response")
        : entries
  const trimmed = query.trim().toLowerCase()
  if (trimmed.length === 0) return byTab
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return byTab.filter((e) => {
    const hay = `${e.title} ${e.language} ${e.content}`.toLowerCase()
    return tokens.every((tok) => hay.includes(tok))
  })
}

export function createCopyPickerState(options: CreateCopyPickerOptions): CopyPickerState {
  const entries =
    options.entries ??
    (options.messages
      ? extractCopyableEntries(options.messages, { maxResponses: options.maxResponses })
      : [])
  return {
    activeTab: options.initialTab ?? "all",
    tabs: buildCopyTabs(entries),
    entries,
    searchMode: false,
    searchQuery: "",
    selectedIndex: 0,
    listScrollOffset: 0,
    maxVisibleRows: Math.max(3, options.maxVisibleRows ?? 7),
    previewScrollOffset: 0,
    previewViewportLines: Math.max(3, options.previewViewportLines ?? 10),
    notice: undefined
  }
}

function extractKeyChar(key: ModalKeyInput): string | undefined {
  if (key.ctrl || key.meta) return undefined
  if (key.name === "space") return " "
  if (typeof key.sequence === "string" && key.sequence.length === 1) {
    const code = key.sequence.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) return key.sequence
  }
  if (typeof key.name === "string" && key.name.length === 1) {
    const code = key.name.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) {
      return key.shift ? key.name.toUpperCase() : key.name
    }
  }
  return undefined
}

const COPY_PICKER_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab", label: "filter" },
  { key: "↑/↓", label: "select" },
  { key: "Enter / 1-9", label: "copy", emphasized: true },
  { key: "PgUp/PgDn", label: "preview" },
  { key: "/", label: "search" },
  { key: "Esc", label: "cancel" }
]

export class CopyPickerController {
  private state: CopyPickerState
  private readonly clipboardOptions?: UnifiedClipboardOptions | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((result: CopyPickerResult) => void) | undefined

  constructor(options: CreateCopyPickerOptions) {
    this.state = createCopyPickerState(options)
    this.clipboardOptions = options.clipboardOptions
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): CopyPickerState {
    return this.state
  }

  getVisibleEntries(): ReadonlyArray<CopyableEntry> {
    return filterCopyableEntries(
      this.state.entries,
      this.state.activeTab,
      this.state.searchQuery
    )
  }

  getSelectedEntry(): CopyableEntry | undefined {
    return this.getVisibleEntries()[this.state.selectedIndex]
  }

  getTabbedFrame(): TabbedModalFrame<CopyPickerTabId> {
    const visible = this.getVisibleEntries()
    return {
      title: "Copy Response or Code Block",
      subtitle: `${visible.length} item${visible.length === 1 ? "" : "s"}`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTab,
      hints: COPY_PICKER_HINTS,
      scrollOffset: this.state.previewScrollOffset
    }
  }

  setViewportSizes(listRows: number, previewLines: number): void {
    this.state = {
      ...this.state,
      maxVisibleRows: Math.max(3, listRows),
      previewViewportLines: Math.max(3, previewLines)
    }
  }

  private selectIndex(targetIndex: number): void {
    const visible = this.getVisibleEntries()
    const win = computeResumeWindow(
      visible.length,
      targetIndex,
      this.state.listScrollOffset,
      this.state.maxVisibleRows
    )
    this.state = {
      ...this.state,
      selectedIndex: win.selectedIndex,
      listScrollOffset: win.scrollOffset,
      previewScrollOffset: 0,
      notice: undefined
    }
    this.onChange?.()
  }

  private scrollPreviewBy(delta: number): void {
    const entry = this.getSelectedEntry()
    if (!entry) return
    const maxOffset = Math.max(0, entry.previewLines.length - this.state.previewViewportLines)
    const nextOffset = Math.max(0, Math.min(maxOffset, this.state.previewScrollOffset + delta))
    this.state = { ...this.state, previewScrollOffset: nextOffset }
    this.onChange?.()
  }

  private copyAndClose(entry: CopyableEntry): ModalKeyResult<CopyPickerResult> {
    const clipboardResult = copyToClipboardUnified(entry.content, this.clipboardOptions)
    const result: CopyPickerResult = {
      copied: clipboardResult.ok,
      entry,
      clipboardResult
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  private cancel(): ModalKeyResult<CopyPickerResult> {
    const result: CopyPickerResult = { copied: false }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<CopyPickerResult> {
    const name = key.name ?? ""

    if (key.ctrl && name === "c") {
      return this.cancel()
    }

    // Search input mode
    if (this.state.searchMode) {
      if (name === "escape") {
        this.state = {
          ...this.state,
          searchMode: false,
          searchQuery: "",
          selectedIndex: 0,
          listScrollOffset: 0,
          previewScrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = { ...this.state, searchMode: false }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "backspace" || name === "delete") {
        this.state = {
          ...this.state,
          searchQuery: this.state.searchQuery.slice(0, -1),
          selectedIndex: 0,
          listScrollOffset: 0,
          previewScrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (key.ctrl && name === "u") {
        this.state = {
          ...this.state,
          searchQuery: "",
          selectedIndex: 0,
          listScrollOffset: 0,
          previewScrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      const ch = extractKeyChar(key)
      if (ch !== undefined) {
        this.state = {
          ...this.state,
          searchQuery: this.state.searchQuery + ch,
          selectedIndex: 0,
          listScrollOffset: 0,
          previewScrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (name === "escape") {
      if (this.state.searchQuery.length > 0) {
        this.state = {
          ...this.state,
          searchQuery: "",
          selectedIndex: 0,
          listScrollOffset: 0,
          previewScrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return this.cancel()
    }

    if (name === "tab" || name === "left" || name === "right") {
      const dir = name === "left" || (name === "tab" && key.shift) ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTab, dir)
      this.state = {
        ...this.state,
        activeTab: nextTab,
        selectedIndex: 0,
        listScrollOffset: 0,
        previewScrollOffset: 0,
        notice: undefined
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && key.sequence === "/") {
      this.state = { ...this.state, searchMode: true, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    // Instant `1`..`9` copy shortcut
    if (!key.ctrl && !key.meta && key.sequence && /^[1-9]$/.test(key.sequence)) {
      const idx = Number.parseInt(key.sequence, 10) - 1
      const target = this.getVisibleEntries()[idx]
      if (target) {
        return this.copyAndClose(target)
      }
      return { handled: true, redraw: false }
    }

    if (name === "return" || name === "kpenter") {
      const selected = this.getSelectedEntry()
      if (!selected) return this.cancel()
      return this.copyAndClose(selected)
    }

    if (name === "down" || (key.ctrl && name === "n") || (!key.ctrl && !key.meta && key.sequence === "j")) {
      this.selectIndex(this.state.selectedIndex + 1)
      return { handled: true, redraw: true }
    }
    if (name === "up" || (key.ctrl && name === "p") || (!key.ctrl && !key.meta && key.sequence === "k")) {
      this.selectIndex(this.state.selectedIndex - 1)
      return { handled: true, redraw: true }
    }
    if (name === "home") {
      this.selectIndex(0)
      return { handled: true, redraw: true }
    }
    if (name === "end") {
      this.selectIndex(Math.max(0, this.getVisibleEntries().length - 1))
      return { handled: true, redraw: true }
    }

    const pageStep = Math.max(1, this.state.previewViewportLines - 1)
    if (name === "pagedown" || (key.ctrl && name === "d")) {
      this.scrollPreviewBy(pageStep)
      return { handled: true, redraw: true }
    }
    if (name === "pageup" || (key.ctrl && name === "u")) {
      this.scrollPreviewBy(-pageStep)
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createCopyPickerModalDescriptor(
  options: CreateCopyPickerOptions
): {
  readonly controller: CopyPickerController
  readonly descriptor: ModalOverlayDescriptor<CopyPickerState, CopyPickerResult>
} {
  const controller = new CopyPickerController(options)
  const descriptor: ModalOverlayDescriptor<CopyPickerState, CopyPickerResult> = {
    id: "copy-picker-modal",
    kind: "copy-picker",
    title: "Copy Response or Code Block",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (_cols, rows) => {
      const listRows = Math.max(3, Math.floor((rows - 10) * 0.45))
      const previewRows = Math.max(3, rows - 10 - listRows)
      controller.setViewportSizes(listRows, previewRows)
    }
  }
  return { controller, descriptor }
}

function clearBox(box: BoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

export interface RenderCopyPickerModalOptions {
  readonly controller: CopyPickerController
  readonly viewportWidth: number
  readonly viewportHeight: number
}

export function renderCopyPickerModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderCopyPickerModalOptions
): void {
  clearBox(container)
  const state = options.controller.getState()
  const frame = options.controller.getTabbedFrame()
  const visible = options.controller.getVisibleEntries()
  const selected = options.controller.getSelectedEntry()

  container.add(
    new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle
    })
  )

  const tabPieces = frame.tabs.map((tab) => {
    const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
    return tab.id === frame.activeTabId
      ? bold(fg(theme.text.accent)(`[ ${label} ]`))
      : fg(theme.text.muted)(` ${label} `)
  })
  container.add(
    new TextRenderable(renderer, {
      content: new StyledText([bold(fg(theme.text.primary)("Copy  ")), ...tabPieces]),
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  if (state.searchMode || state.searchQuery.length > 0) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.accent)("  ⌕ ")}${fg(theme.text.primary)(state.searchQuery)}${state.searchMode ? fg(theme.text.accent)("▏") : ""}`,
        width: "100%",
        height: 1,
        flexShrink: 0
      })
    )
  }

  const listBox = new BoxRenderable(renderer, {
    width: "100%",
    flexShrink: 0,
    flexDirection: "column",
    marginTop: 1,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (visible.length === 0) {
    listBox.add(
      new TextRenderable(renderer, {
        content: "  No copyable responses or fenced code blocks found.",
        fg: theme.text.muted,
        width: "100%",
        height: 1
      })
    )
  } else {
    const win = computeResumeWindow(
      visible.length,
      state.selectedIndex,
      state.listScrollOffset,
      state.maxVisibleRows
    )
    const end = Math.min(visible.length, win.scrollOffset + state.maxVisibleRows)
    for (let i = win.scrollOffset; i < end; i += 1) {
      const entry = visible[i]!
      const isSel = i === win.selectedIndex
      const prefix = isSel ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const numTag = i < 9 ? `${i + 1}. ` : "   "
      const badge = `[${entry.language} · ${entry.lineCount}L]`
      listBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(isSel ? theme.text.accent : theme.text.muted)(prefix)}${fg(theme.text.subtle)(numTag)}${isSel ? bold(fg(theme.text.primary)(entry.title)) : fg(theme.text.secondary)(entry.title)} ${fg(theme.text.accent)(badge)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }
  container.add(listBox)

  // Preview pane
  const previewBox = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    flexDirection: "column",
    marginTop: 1,
    border: ["top"],
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingTop: 1,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (selected) {
    previewBox.add(
      new TextRenderable(renderer, {
        content: new StyledText([
          bold(
            fg(theme.text.secondary)(
              `Preview [${selected.language}] · ${selected.lineCount} lines · ${selected.byteLength} bytes`
            )
          )
        ]),
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    const slice = selected.previewLines.slice(
      state.previewScrollOffset,
      state.previewScrollOffset + state.previewViewportLines
    )
    for (const line of slice) {
      previewBox.add(
        new TextRenderable(renderer, {
          content: line.length > 0 ? line : " ",
          fg: theme.syntax.code,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }
  container.add(previewBox)

  container.add(
    new TextRenderable(renderer, {
      content: `  ${formatModalActionHints(frame.hints)}`,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      flexShrink: 0,
      marginTop: 1,
      truncate: true
    })
  )
}
