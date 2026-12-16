/**
 * Layer 7 — Interactive `/diff` File List & Per-Turn Myers Syntax-Tinted Diff Viewer Modal.
 *
 * Built cleanly on `src/tui/modalPrimitives.ts` (`TabbedModalFrame`, `ModalOverlayDescriptor`)
 * and `src/tui/diff.ts` (Myers unified hunks, paired-line word-level highlights, language-aware
 * syntax tinting, and right-aligned `selectable: false` line-number gutters).
 *
 * Features:
 * - Source tabs (`Uncommitted | Staged | Turn 1..N`) switched via `Tab` / `Shift+Tab` / `1`–`9`
 * - Per-file list with `+N -M` counts & language badges
 * - Keyboard file switching (`←`/`→`, `[`/`]`, `n`/`p`, or `↑`/`↓` in file-list focus)
 * - Smooth diff scrolling (`↑`/`↓`/`j`/`k` in diff focus, `PgUp`/`PgDn`/`Ctrl+U`/`Ctrl+D`/`Home`/`End`)
 * - `f` toggles focus between File List and Diff Viewport; `l` toggles line numbers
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
  buildDiffRenderRows,
  buildUnifiedDiffHunks,
  createDiffBlockRenderable,
  detectDiffLanguage,
  formatDiffSummary,
  parseUnifiedGitDiffLines,
  type ClassifiedDiffLine,
  type DiffLanguage,
  type DiffRenderPlan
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
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((result: DiffModalResult) => void) | undefined
}

/**
 * Build a syntax-tinted Myers diff `DiffModalFileEntry` directly from old and new text.
 */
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

/**
 * Split multi-file unified `git diff` output into per-file Myers/word-highlighted entries.
 */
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
    if (diffGitMatch && diffGitMatch[2]) return diffGitMatch[2]
    if (text.startsWith("+++ b/")) return text.slice(6).trim()
    if (text.startsWith("+++ ")) {
      const p = text.slice(4).trim()
      return p === "/dev/null" ? undefined : p
    }
    return undefined
  }

  for (const line of parsed) {
    if (line.kind === "file" && line.text.startsWith("diff --git ")) {
      const p = extractPathFromHeader(line) ?? "(unknown)"
      current = { filePath: p, lines: [] }
      grouped.push(current)
      continue
    }
    if (!current) {
      const p = extractPathFromHeader(line) ?? "(diff)"
      current = { filePath: p, lines: [] }
      grouped.push(current)
    }
    if (line.kind === "file") {
      const maybePath = extractPathFromHeader(line)
      if (maybePath && current.filePath === "(diff)") {
        current.filePath = maybePath
      }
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

/**
 * Convert a persisted `PersistedToolDiffMetadata` record into a syntax-tinted `DiffModalFileEntry`.
 */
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

/**
 * Build per-turn `DiffModalSource` tabs from restored session turns containing persisted diffs.
 */
export function buildTurnDiffSourcesFromRestoredTurns(
  turns: ReadonlyArray<RestoredSessionTurn>
): ReadonlyArray<DiffModalSource> {
  const sources: Array<DiffModalSource> = []
  for (const turn of turns) {
    const fileEntries: Array<DiffModalFileEntry> = []
    for (const tool of turn.tools) {
      if (tool.diff) {
        fileEntries.push(persistedToolDiffToFileEntry(tool.diff))
      }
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

function buildDiffTabs(
  sources: ReadonlyArray<DiffModalSource>
): ReadonlyArray<ModalTabSpec<string>> {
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
      : [
          {
            id: "uncommitted",
            label: "Uncommitted",
            kind: "uncommitted" as const,
            files: []
          }
        ]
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
    notice: undefined
  }
}

const DIFF_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab", label: "source" },
  { key: "←/→", label: "switch file" },
  { key: "↑/↓/PgUp/PgDn", label: "scroll" },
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

  getActiveSource(): DiffModalSource {
    return (
      this.state.sources.find((s) => s.id === this.state.activeSourceId) ?? this.state.sources[0]!
    )
  }

  getSelectedFile(): DiffModalFileEntry | undefined {
    const source = this.getActiveSource()
    return source.files[this.state.selectedFileIndex]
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

  setViewportSizes(maxVisibleFiles: number, diffViewportLines: number): void {
    this.state = {
      ...this.state,
      maxVisibleFiles: Math.max(3, maxVisibleFiles),
      diffViewportLines: Math.max(4, diffViewportLines)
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
      targetIndex < 0
        ? source.files.length - 1
        : targetIndex >= source.files.length
          ? 0
          : targetIndex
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

    if (key.ctrl && name === "c") {
      return this.close("ctrl-c")
    }
    if (name === "escape") {
      return this.close("escape")
    }

    // Source tab switching (`Tab` / `Shift+Tab` / `1`..`9`)
    if (name === "tab") {
      const nextId = cycleModalTab(this.state.tabs, this.state.activeSourceId, key.shift ? -1 : 1)
      this.switchSource(nextId)
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && key.sequence && /^[1-9]$/.test(key.sequence)) {
      const idx = Number.parseInt(key.sequence, 10) - 1
      const targetSource = this.state.sources[idx]
      if (targetSource) {
        this.switchSource(targetSource.id)
        return { handled: true, redraw: true }
      }
    }

    // Focus toggle (`f`) & line-numbers toggle (`l`)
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

    // Direct keyboard file switching (`←`/`→`, `[`/`]`, `n`/`p`)
    if (
      name === "right" ||
      (!key.ctrl && !key.meta && (key.sequence === "]" || key.sequence === "n"))
    ) {
      this.selectFile(this.state.selectedFileIndex + 1)
      return { handled: true, redraw: true }
    }
    if (
      name === "left" ||
      (!key.ctrl && !key.meta && (key.sequence === "[" || key.sequence === "p"))
    ) {
      this.selectFile(this.state.selectedFileIndex - 1)
      return { handled: true, redraw: true }
    }

    // Page scrolling of diff works from any focus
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

    // Diff viewport focus scrolling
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
    onResize: (_cols, rows) => {
      const filesRows = Math.max(3, Math.min(7, Math.floor((rows - 9) * 0.3)))
      const diffRows = Math.max(4, rows - 9 - filesRows)
      controller.setViewportSizes(filesRows, diffRows)
    }
  }
  return { controller, descriptor }
}

function clearBox(box: BoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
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
      content: new StyledText([bold(fg(theme.text.primary)("Diff  ")), ...tabPieces]),
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  // File List Pane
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

  // Myers Syntax-Tinted Diff Viewport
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
    const slice = selectedFile.lines.slice(
      state.diffScrollOffset,
      state.diffScrollOffset + state.diffViewportLines
    )
    diffBox.add(
      createDiffBlockRenderable(renderer, theme, slice, {
        indentLeft: 1,
        showLineNumbers: state.showLineNumbers,
        showSummary: state.diffScrollOffset === 0,
        summary: selectedFile.summary,
        addedLines: selectedFile.addedLines,
        removedLines: selectedFile.removedLines,
        language: selectedFile.language,
        filePath: selectedFile.filePath
      })
    )
  } else {
    diffBox.add(
      new TextRenderable(renderer, {
        content: "  Select a file to inspect its Myers syntax-tinted diff.",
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
