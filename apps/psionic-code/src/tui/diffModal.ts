/**
 * Layer 7 — Interactive `/diff` File List & Per-Turn Native `DiffRenderable` Viewer Modal.
 *
 * Built on `src/tui/modalPrimitives.ts` and `src/tui/diff.ts` (`@opentui/core@0.9.18`
 * `DiffRenderable` with `unified` / `width > 120` `split` mode, `s` split/unified toggle,
 * and 128-line chunked `VirtualPatchDiff` for 3,000+ line patches).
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
import type { PersistedToolDiffMetadata, RestoredSessionTurn } from "../chat/transcript.ts"
import {
  VIRTUAL_DIFF_MIN_LINES,
  buildDiffRenderRows,
  buildUnifiedDiffHunks,
  createDiffBlockRenderable,
  detectDiffLanguage,
  formatDiffSummary,
  parseUnifiedGitDiffLines,
  resolveDiffViewMode,
  type ClassifiedDiffLine,
  type DiffLanguage,
  type DiffRenderPlan,
  type DiffViewMode
} from "./diff.ts"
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
import type { PsionicThemeTokens } from "./theme.ts"

export interface DiffModalFileEntry {
  readonly filePath: string
  readonly language?: DiffLanguage | undefined
  readonly addedLines: number
  readonly removedLines: number
  readonly summary: string
  readonly lines: ReadonlyArray<ClassifiedDiffLine>
}

export interface DiffModalSource {
  readonly id: string
  readonly label: string
  readonly kind: "uncommitted" | "staged" | "turn"
  readonly turnNumber?: number | undefined
  readonly promptPreview?: string | undefined
  readonly files: ReadonlyArray<DiffModalFileEntry>
}

export type DiffModalFocusPane = "files" | "diff"

export interface DiffModalState {
  readonly sources: ReadonlyArray<DiffModalSource>
  readonly tabs: ReadonlyArray<ModalTabSpec<string>>
  readonly activeSourceId: string
  readonly focusPane: DiffModalFocusPane
  readonly selectedFileIndex: number
  readonly fileListScrollOffset: number
  readonly maxVisibleFiles: number
  readonly diffScrollOffset: number
  readonly diffViewportLines: number
  readonly showLineNumbers: boolean
  readonly viewMode: "auto" | DiffViewMode
  readonly viewportWidth: number
  readonly notice?: string | undefined
}

export interface DiffModalResult {
  readonly closedBy: "escape" | "ctrl-c"
  readonly activeSourceId: string
  readonly selectedFilePath?: string | undefined
}

export interface CreateDiffModalOptions {
  readonly sources: ReadonlyArray<DiffModalSource>
  readonly initialSourceId?: string | undefined
  readonly initialFocusPane?: DiffModalFocusPane | undefined
  readonly maxVisibleFiles?: number | undefined
  readonly diffViewportLines?: number | undefined
  readonly showLineNumbers?: boolean | undefined
  readonly initialViewMode?: "auto" | DiffViewMode | undefined
  readonly viewportWidth?: number | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((result: DiffModalResult) => void) | undefined
}

export function buildDiffFileEntryFromTexts(
  filePath: string,
  oldText: string,
  newText: string,
  options: {
    readonly contextLines?: number | undefined
    readonly startLine?: number | undefined
  } = {}
): DiffModalFileEntry {
  const oldLines = oldText.length > 0 ? oldText.replace(/\r\n/g, "\n").split("\n") : []
  const newLines = newText.length > 0 ? newText.replace(/\r\n/g, "\n").split("\n") : []
  const language = detectDiffLanguage(filePath)
  const unified = buildUnifiedDiffHunks(oldLines, newLines, {
    contextLines: options.contextLines,
    oldStartLine: options.startLine,
    newStartLine: options.startLine
  })

  const classified: Array<ClassifiedDiffLine> = []
  for (let hIdx = 0; hIdx < unified.hunks.length; hIdx += 1) {
    const hunk = unified.hunks[hIdx]!
    if (hIdx > 0) {
      classified.push({
        kind: "hunk",
        text: "...",
        content: "...",
        isHunkSeparator: true,
        filePath,
        ...(language !== undefined ? { language } : {})
      })
    }
    classified.push({
      kind: "hunk",
      text: hunk.header,
      content: hunk.header,
      filePath,
      ...(language !== undefined ? { language } : {})
    })
    for (const line of hunk.lines) {
      const marker = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "
      classified.push({
        kind: line.kind,
        text: `${marker}${line.content}`,
        content: line.content,
        ...(line.oldLineNumber !== undefined ? { oldLineNumber: line.oldLineNumber } : {}),
        ...(line.newLineNumber !== undefined ? { newLineNumber: line.newLineNumber } : {}),
        ...(line.wordSegments !== undefined ? { wordSegments: line.wordSegments } : {}),
        filePath,
        ...(language !== undefined ? { language } : {})
      })
    }
  }

  return {
    filePath,
    ...(language !== undefined ? { language } : {}),
    addedLines: unified.addedLines,
    removedLines: unified.removedLines,
    summary: unified.summary,
    lines: classified
  }
}

export function parseGitDiffIntoFileEntries(
  rawDiff: string | ReadonlyArray<string>
): ReadonlyArray<DiffModalFileEntry> {
  const rawLines: ReadonlyArray<string> =
    typeof rawDiff !== "string"
      ? rawDiff
      : rawDiff.trimEnd().length === 0
        ? []
        : rawDiff.replace(/\r\n/g, "\n").trimEnd().split("\n")
  if (rawLines.length === 0) return []

  const parsed = parseUnifiedGitDiffLines(rawLines)
  const grouped: Array<{ filePath: string; lines: Array<ClassifiedDiffLine> }> = []
  let current: { filePath: string; lines: Array<ClassifiedDiffLine> } | undefined

  const extractPathFromHeader = (line: ClassifiedDiffLine): string | undefined => {
    if (line.filePath) return line.filePath
    const text = line.text
    const diffGitMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(text)
    if (diffGitMatch?.[2]) return diffGitMatch[2]
    if (text.startsWith("+++ b/")) return text.slice(6).trim()
    if (text.startsWith("+++ ")) {
      const p = text.slice(4).trim()
      return p === "/dev/null" ? undefined : p
    }
    return undefined
  }

  for (const line of parsed) {
    if (line.kind === "file" && line.text.startsWith("diff --git ")) {
      current = { filePath: extractPathFromHeader(line) ?? "(unknown)", lines: [] }
      grouped.push(current)
      continue
    }
    if (!current) {
      current = { filePath: extractPathFromHeader(line) ?? "(diff)", lines: [] }
      grouped.push(current)
    }
    if (line.kind === "file") {
      const maybePath = extractPathFromHeader(line)
      if (maybePath && current.filePath === "(diff)") current.filePath = maybePath
      continue
    }
    current.lines.push(line)
  }

  return grouped.map((entry) => {
    let added = 0
    let removed = 0
    for (const l of entry.lines) {
      if (l.kind === "add") added += 1
      else if (l.kind === "del") removed += 1
    }
    const language = detectDiffLanguage(entry.filePath)
    return {
      filePath: entry.filePath,
      ...(language !== undefined ? { language } : {}),
      addedLines: added,
      removedLines: removed,
      summary: formatDiffSummary(added, removed),
      lines: entry.lines
    }
  })
}

export function persistedToolDiffToFileEntry(
  diff: PersistedToolDiffMetadata
): DiffModalFileEntry {
  const language = detectDiffLanguage(diff.filePath)
  const rawLines: Array<string> = [`--- a/${diff.filePath}`, `+++ b/${diff.filePath}`]
  for (const hunk of diff.hunks) {
    rawLines.push(hunk.header)
    for (const line of hunk.lines) {
      const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "
      rawLines.push(`${prefix}${line.content}`)
    }
  }
  const parsed = parseUnifiedGitDiffLines(rawLines).filter((l) => l.kind !== "file")
  return {
    filePath: diff.filePath,
    ...(language !== undefined ? { language } : {}),
    addedLines: diff.addedLines,
    removedLines: diff.removedLines,
    summary: diff.summary,
    lines: parsed
  }
}

export function buildTurnDiffSourcesFromRestoredTurns(
  turns: ReadonlyArray<RestoredSessionTurn>
): ReadonlyArray<DiffModalSource> {
  const sources: Array<DiffModalSource> = []
  for (const turn of turns) {
    const fileEntries: Array<DiffModalFileEntry> = []
    for (const tool of turn.tools) {
      if (tool.diff) fileEntries.push(persistedToolDiffToFileEntry(tool.diff))
    }
    if (fileEntries.length > 0) {
      sources.push({
        id: `turn-${turn.turn}`,
        label: `Turn ${turn.turn}`,
        kind: "turn",
        turnNumber: turn.turn,
        promptPreview: turn.prompt.replace(/\s+/g, " ").trim().slice(0, 60),
        files: fileEntries
      })
    }
  }
  return sources
}

function buildDiffTabs(sources: ReadonlyArray<DiffModalSource>): ReadonlyArray<ModalTabSpec<string>> {
  return sources.map((src) => ({
    id: src.id,
    label: src.label,
    badge: String(src.files.length)
  }))
}

export function createDiffModalState(options: CreateDiffModalOptions): DiffModalState {
  const sources =
    options.sources.length > 0
      ? options.sources
      : [{ id: "uncommitted", label: "Uncommitted", kind: "uncommitted" as const, files: [] }]
  const activeSourceId =
    options.initialSourceId && sources.some((s) => s.id === options.initialSourceId)
      ? options.initialSourceId
      : sources[0]!.id
  return {
    sources,
    tabs: buildDiffTabs(sources),
    activeSourceId,
    focusPane: options.initialFocusPane ?? "diff",
    selectedFileIndex: 0,
    fileListScrollOffset: 0,
    maxVisibleFiles: Math.max(3, options.maxVisibleFiles ?? 6),
    diffScrollOffset: 0,
    diffViewportLines: Math.max(4, options.diffViewportLines ?? 16),
    showLineNumbers: options.showLineNumbers ?? true,
    viewMode: options.initialViewMode ?? "auto",
    viewportWidth: options.viewportWidth ?? 100,
    notice: undefined
  }
}

const DIFF_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab", label: "source" },
  { key: "←/→", label: "switch file" },
  { key: "↑/↓/PgUp/PgDn", label: "scroll" },
  { key: "s", label: "split/unified" },
  { key: "f", label: "focus pane" },
  { key: "l", label: "line nums" },
  { key: "Esc", label: "close" }
]

export class DiffModalController {
  private state: DiffModalState
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((result: DiffModalResult) => void) | undefined

  constructor(options: CreateDiffModalOptions) {
    this.state = createDiffModalState(options)
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): DiffModalState {
    return this.state
  }

  getEffectiveViewMode(viewportWidth?: number): DiffViewMode {
    return resolveDiffViewMode(this.state.viewMode, viewportWidth ?? this.state.viewportWidth)
  }

  getActiveSource(): DiffModalSource {
    return this.state.sources.find((s) => s.id === this.state.activeSourceId) ?? this.state.sources[0]!
  }

  getSelectedFile(): DiffModalFileEntry | undefined {
    return this.getActiveSource().files[this.state.selectedFileIndex]
  }

  buildSelectedFileRenderPlan(theme: PsionicThemeTokens): DiffRenderPlan | undefined {
    const file = this.getSelectedFile()
    if (!file) return undefined
    return buildDiffRenderRows(file.lines, theme, {
      showLineNumbers: this.state.showLineNumbers,
      showSummary: true,
      summary: file.summary,
      addedLines: file.addedLines,
      removedLines: file.removedLines,
      language: file.language,
      filePath: file.filePath
    })
  }

  getTabbedFrame(): TabbedModalFrame<string> {
    const source = this.getActiveSource()
    const file = this.getSelectedFile()
    const totalAdded = source.files.reduce((acc, f) => acc + f.addedLines, 0)
    const totalRemoved = source.files.reduce((acc, f) => acc + f.removedLines, 0)
    return {
      title: "Diff Viewer",
      subtitle: file
        ? `${file.filePath} (+${file.addedLines} -${file.removedLines}) · ${source.files.length} files (+${totalAdded} -${totalRemoved})`
        : `${source.label} · no changes`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeSourceId,
      hints: DIFF_MODAL_HINTS,
      scrollOffset: this.state.diffScrollOffset
    }
  }

  setViewportSizes(maxVisibleFiles: number, diffViewportLines: number, viewportWidth?: number): void {
    this.state = {
      ...this.state,
      maxVisibleFiles: Math.max(3, maxVisibleFiles),
      diffViewportLines: Math.max(4, diffViewportLines),
      ...(viewportWidth !== undefined ? { viewportWidth } : {})
    }
  }

  private switchSource(nextSourceId: string): void {
    this.state = {
      ...this.state,
      activeSourceId: nextSourceId,
      selectedFileIndex: 0,
      fileListScrollOffset: 0,
      diffScrollOffset: 0,
      notice: undefined
    }
    this.onChange?.()
  }

  private selectFile(targetIndex: number): void {
    const source = this.getActiveSource()
    if (source.files.length === 0) return
    const wrapped =
      targetIndex < 0 ? source.files.length - 1 : targetIndex >= source.files.length ? 0 : targetIndex
    const win = computeResumeWindow(
      source.files.length,
      wrapped,
      this.state.fileListScrollOffset,
      this.state.maxVisibleFiles
    )
    this.state = {
      ...this.state,
      selectedFileIndex: win.selectedIndex,
      fileListScrollOffset: win.scrollOffset,
      diffScrollOffset: 0,
      notice: undefined
    }
    this.onChange?.()
  }

  private scrollDiffBy(delta: number): void {
    const file = this.getSelectedFile()
    if (!file) return
    const maxOffset = Math.max(0, file.lines.length - this.state.diffViewportLines)
    const nextOffset = Math.max(0, Math.min(maxOffset, this.state.diffScrollOffset + delta))
    this.state = { ...this.state, diffScrollOffset: nextOffset }
    this.onChange?.()
  }

  private close(closedBy: "escape" | "ctrl-c"): ModalKeyResult<DiffModalResult> {
    const result: DiffModalResult = {
      closedBy,
      activeSourceId: this.state.activeSourceId,
      selectedFilePath: this.getSelectedFile()?.filePath
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<DiffModalResult> {
    const name = key.name ?? ""
    if (key.ctrl && name === "c") return this.close("ctrl-c")
    if (name === "escape") return this.close("escape")

    if (name === "tab") {
      this.switchSource(cycleModalTab(this.state.tabs, this.state.activeSourceId, key.shift ? -1 : 1))
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && key.sequence && /^[1-9]$/.test(key.sequence)) {
      const targetSource = this.state.sources[Number.parseInt(key.sequence, 10) - 1]
      if (targetSource) {
        this.switchSource(targetSource.id)
        return { handled: true, redraw: true }
      }
    }

    if (!key.ctrl && !key.meta && key.sequence === "s") {
      const current = this.getEffectiveViewMode()
      const nextView: DiffViewMode = current === "split" ? "unified" : "split"
      this.state = {
        ...this.state,
        viewMode: nextView,
        notice: nextView === "split" ? "View: split side-by-side" : "View: unified"
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && key.sequence === "f") {
      const nextFocus: DiffModalFocusPane = this.state.focusPane === "files" ? "diff" : "files"
      this.state = {
        ...this.state,
        focusPane: nextFocus,
        notice: nextFocus === "files" ? "Focus: file list" : "Focus: diff viewport"
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && key.sequence === "l") {
      this.state = {
        ...this.state,
        showLineNumbers: !this.state.showLineNumbers,
        notice: !this.state.showLineNumbers ? "Line numbers shown" : "Line numbers hidden"
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "right" || (!key.ctrl && !key.meta && (key.sequence === "]" || key.sequence === "n"))) {
      this.selectFile(this.state.selectedFileIndex + 1)
      return { handled: true, redraw: true }
    }
    if (name === "left" || (!key.ctrl && !key.meta && (key.sequence === "[" || key.sequence === "p"))) {
      this.selectFile(this.state.selectedFileIndex - 1)
      return { handled: true, redraw: true }
    }

    const pageStep = Math.max(1, this.state.diffViewportLines - 2)
    if (name === "pagedown" || (key.ctrl && name === "d")) {
      this.scrollDiffBy(pageStep)
      return { handled: true, redraw: true }
    }
    if (name === "pageup" || (key.ctrl && name === "u")) {
      this.scrollDiffBy(-pageStep)
      return { handled: true, redraw: true }
    }

    if (this.state.focusPane === "files") {
      if (name === "down" || (!key.ctrl && !key.meta && key.sequence === "j")) {
        this.selectFile(this.state.selectedFileIndex + 1)
        return { handled: true, redraw: true }
      }
      if (name === "up" || (!key.ctrl && !key.meta && key.sequence === "k")) {
        this.selectFile(this.state.selectedFileIndex - 1)
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = { ...this.state, focusPane: "diff" }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (name === "down" || (key.ctrl && name === "n") || (!key.ctrl && !key.meta && key.sequence === "j")) {
      this.scrollDiffBy(1)
      return { handled: true, redraw: true }
    }
    if (name === "up" || (key.ctrl && name === "p") || (!key.ctrl && !key.meta && key.sequence === "k")) {
      this.scrollDiffBy(-1)
      return { handled: true, redraw: true }
    }
    if (name === "home") {
      this.scrollDiffBy(-100_000)
      return { handled: true, redraw: true }
    }
    if (name === "end") {
      this.scrollDiffBy(100_000)
      return { handled: true, redraw: true }
    }
    return { handled: true, redraw: false }
  }
}

export function createDiffModalDescriptor(
  options: CreateDiffModalOptions
): {
  readonly controller: DiffModalController
  readonly descriptor: ModalOverlayDescriptor<DiffModalState, DiffModalResult>
} {
  const controller = new DiffModalController(options)
  const descriptor: ModalOverlayDescriptor<DiffModalState, DiffModalResult> = {
    id: "diff-modal",
    kind: "diff",
    title: "Diff Viewer",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (cols, rows) => {
      const filesRows = Math.max(3, Math.min(7, Math.floor((rows - 9) * 0.3)))
      const diffRows = Math.max(4, rows - 9 - filesRows)
      controller.setViewportSizes(filesRows, diffRows, cols)
    }
  }
  return { controller, descriptor }
}

function clearBox(box: BoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
    if (!child.isDestroyed) {
      child.destroyRecursively()
    }
  }
}

export interface RenderDiffModalOptions {
  readonly controller: DiffModalController
  readonly viewportWidth: number
  readonly viewportHeight: number
}

export function renderDiffModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderDiffModalOptions
): void {
  clearBox(container)
  const state = options.controller.getState()
  const frame = options.controller.getTabbedFrame()
  const source = options.controller.getActiveSource()
  const selectedFile = options.controller.getSelectedFile()
  const effectiveView = options.controller.getEffectiveViewMode(options.viewportWidth)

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
      content: new StyledText([
        bold(fg(theme.text.primary)("Diff  ")),
        ...tabPieces,
        fg(theme.text.subtle)(`  [${effectiveView}]`)
      ]),
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  const fileListBox = new BoxRenderable(renderer, {
    width: "100%",
    flexShrink: 0,
    flexDirection: "column",
    marginTop: 1,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (source.files.length === 0) {
    fileListBox.add(
      new TextRenderable(renderer, {
        content: `  No modified files in ${source.label}.`,
        fg: theme.text.muted,
        width: "100%",
        height: 1
      })
    )
  } else {
    const win = computeResumeWindow(
      source.files.length,
      state.selectedFileIndex,
      state.fileListScrollOffset,
      state.maxVisibleFiles
    )
    const end = Math.min(source.files.length, win.scrollOffset + state.maxVisibleFiles)
    for (let i = win.scrollOffset; i < end; i += 1) {
      const f = source.files[i]!
      const isSel = i === win.selectedIndex
      const prefix = isSel ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const langBadge = f.language ? ` [${f.language}]` : ""
      fileListBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(isSel ? theme.text.accent : theme.text.muted)(prefix)}${isSel ? bold(fg(theme.text.primary)(f.filePath)) : fg(theme.text.secondary)(f.filePath)} ${fg(theme.feedback.success)(`+${f.addedLines}`)} ${fg(theme.feedback.error)(`-${f.removedLines}`)}${fg(theme.text.subtle)(langBadge)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }
  container.add(fileListBox)

  const diffBox = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    flexDirection: "column",
    marginTop: 1,
    border: ["top"],
    borderStyle: "single",
    borderColor: state.focusPane === "diff" ? theme.text.accent : theme.border.subtle,
    paddingTop: 1
  })

  if (selectedFile) {
    const useChunkVirtualization = selectedFile.lines.length > VIRTUAL_DIFF_MIN_LINES
    const visibleLines = useChunkVirtualization
      ? selectedFile.lines
      : selectedFile.lines.slice(
          state.diffScrollOffset,
          state.diffScrollOffset + state.diffViewportLines
        )
    diffBox.add(
      createDiffBlockRenderable(renderer, theme, visibleLines, {
        indentLeft: 1,
        showLineNumbers: state.showLineNumbers,
        showSummary: state.diffScrollOffset === 0,
        summary: selectedFile.summary,
        addedLines: selectedFile.addedLines,
        removedLines: selectedFile.removedLines,
        language: selectedFile.language,
        filePath: selectedFile.filePath,
        view: effectiveView,
        viewportWidth: options.viewportWidth,
        scrollOffset: state.diffScrollOffset,
        viewportLines: state.diffViewportLines
      })
    )
  } else {
    diffBox.add(
      new TextRenderable(renderer, {
        content: "  Select a file to inspect its diff.",
        fg: theme.text.muted,
        width: "100%",
        height: 1
      })
    )
  }
  container.add(diffBox)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: `  ${state.notice}`,
        fg: theme.feedback.warning,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  }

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
