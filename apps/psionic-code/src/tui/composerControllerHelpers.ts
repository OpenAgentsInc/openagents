/**
 * Standalone readline helpers, `!bash` escape runner, CJK IME cursor parking,
 * pill syntax highlight synchronizer, and `key` / `key:after` interceptors
 * for `composerController.ts`.
 */
import { spawn } from "node:child_process"
import {
  RGBA,
  SyntaxStyle,
  type BoxRenderable,
  type CliRenderer,
  type Renderable,
  type ScrollBoxRenderable,
  type TextareaRenderable,
  type TextRenderable
} from "@opentui/core"
import type { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer-tbench.ts"
import type { PromptHistoryController, PromptHistoryPasteRef } from "../chat/history.ts"
import type { ChatImageAttachment } from "../chat/provider.ts"
import type { SubagentRecordView, TuiSessionController } from "../contracts/sessionView.ts"
import type { McpManager } from "../mcp/client.ts"
import type { ApprovalQueueController } from "./approvalPanel.ts"
import {
  applyAutocompleteTabLcp,
  renderAutocompletePopup,
  type AutocompleteItem,
  type SkillAutocompleteOption,
  type SkillSelectionHistory,
  type WorkspaceFileIndex
} from "./autocomplete.ts"
import {
  deletePillBackward,
  deletePillForward,
  findComposerPillSpans,
  findPillAtOffset,
  formatComposerAttachmentBadge,
  openInExternalEditor,
  snapCursorOutOfPills,
  snapOffsetOutOfPill,
  type ComposerImageAttachment,
  type ComposerKillRing,
  type ImageAttachmentRegistry,
  type PasteRegistry,
  type ReverseHistorySearch,
  type StoredPasteEntry
} from "./composerHelpers.ts"
import type { GhostSuggestionController } from "./ghostSuggestions.ts"
import {
  keyEventToPickerInput,
  type InteractivePickerState,
  type TranscriptSearchController
} from "./interactivePickers.ts"
import type { KeymapDispatcher } from "./keymap.ts"
import type { ComposerMode } from "./layout.ts"
import type { ChatAppModalCoordinator, Wave3ModalDispatcher } from "./modalDispatcher.ts"
import type { PromptDeliveryMode, PromptQueue } from "./promptQueue.ts"
import { measureCellWidth } from "./renderers/latex/cellWidth.ts"
import { keyEventToResumeInput, type ResumePickerState } from "./resumePicker.ts"
import type { DoubleEscDetector } from "./rewindModal.ts"
import { copyToClipboardUnified, type UnifiedClipboardResult } from "./terminalProtocol.ts"
import type { PsionicThemeTokens } from "./theme.ts"
import type { ToastInput } from "./toastQueue.ts"
import { BashTailBuffer } from "./toolRenderers.ts"

const CTRL_C_EXIT_WINDOW_MS = 1800
export const PAGE_SCROLL_LINES = 10
export const DEFAULT_COMPOSER_PLACEHOLDER = 'Try "explain this codebase" or /help'
export const BUSY_COMPOSER_PLACEHOLDER = "Enter to steer · Option+Enter to queue"

/** `\` + Enter continuation newline helper: replaces trailing `\` before cursor with `\n`. */
export function applyBackslashEnterContinuation(
  text: string,
  cursorOffset: number
): { readonly applied: boolean; readonly text: string; readonly cursor: number } {
  const pos = Math.max(0, Math.min(text.length, cursorOffset))
  if (pos > 0 && text[pos - 1] === "\\") {
    return { applied: true, text: `${text.slice(0, pos - 1)}\n${text.slice(pos)}`, cursor: pos }
  }
  return { applied: false, text, cursor: pos }
}

/** Direct readline kill-ring dispatcher for composer keys (`Ctrl+K`/`U`/`W`/`Y`, `Alt+Backspace`/`D`/`Y`). */
export function dispatchComposerKillRingKey(
  killRing: ComposerKillRing,
  text: string,
  cursor: number,
  key: {
    readonly name?: string
    readonly ctrl?: boolean
    readonly meta?: boolean
    readonly shift?: boolean
  }
): {
  readonly handled: boolean
  readonly text: string
  readonly cursor: number
  readonly action?:
    | "killToEol"
    | "killToBol"
    | "killWordBackward"
    | "killWordForward"
    | "yank"
    | "yankPop"
    | undefined
} {
  const name = (key.name ?? "").toLowerCase()
  if (key.ctrl && !key.meta && !key.shift) {
    if (name === "k") {
      const r = killRing.killToEol(text, cursor)
      return { handled: true, text: r.text, cursor: r.cursor, action: "killToEol" }
    }
    if (name === "u") {
      const r = killRing.killToBol(text, cursor)
      return { handled: true, text: r.text, cursor: r.cursor, action: "killToBol" }
    }
    if (name === "w") {
      const r = killRing.killWordBackward(text, cursor)
      return { handled: true, text: r.text, cursor: r.cursor, action: "killWordBackward" }
    }
    if (name === "y") {
      const r = killRing.yank(text, cursor)
      return r
        ? { handled: true, text: r.text, cursor: r.cursor, action: "yank" }
        : { handled: true, text, cursor, action: "yank" }
    }
  }
  if (key.meta && !key.ctrl && !key.shift) {
    if (name === "backspace") {
      const r = killRing.killWordBackward(text, cursor)
      return { handled: true, text: r.text, cursor: r.cursor, action: "killWordBackward" }
    }
    if (name === "d") {
      const r = killRing.killWordForward(text, cursor)
      return { handled: true, text: r.text, cursor: r.cursor, action: "killWordForward" }
    }
    if (name === "y") {
      const r = killRing.yankPop(text, cursor)
      return r
        ? { handled: true, text: r.text, cursor: r.cursor, action: "yankPop" }
        : { handled: true, text, cursor, action: "yankPop" }
    }
  }
  return { handled: false, text, cursor }
}

export function isComposerAtFirstVisualRow(inputLike: {
  readonly visualCursor?:
    | { readonly visualRow?: number | undefined; readonly row?: number | undefined }
    | undefined
  readonly logicalCursor: { readonly row: number }
}): boolean {
  return (
    (inputLike.visualCursor?.visualRow ??
      inputLike.visualCursor?.row ??
      inputLike.logicalCursor.row) <= 0
  )
}

export function isComposerAtLastVisualRow(inputLike: {
  readonly visualCursor?:
    | { readonly visualRow?: number | undefined; readonly row?: number | undefined }
    | undefined
  readonly logicalCursor: { readonly row: number }
  readonly virtualLineCount?: number | undefined
  readonly lineCount: number
}): boolean {
  const row =
    inputLike.visualCursor?.visualRow ?? inputLike.visualCursor?.row ?? inputLike.logicalCursor.row
  return row >= Math.max(1, inputLike.virtualLineCount ?? inputLike.lineCount) - 1
}

export interface SelectionAwareCtrlCOptions {
  readonly hasSelection: boolean
  readonly selectedText: string
  readonly clearSelection: () => void
  readonly copyText?: ((text: string) => UnifiedClipboardResult) | undefined
  readonly onCopied?: ((result: UnifiedClipboardResult, text: string) => void) | undefined
  readonly isTurnActive: boolean
  readonly onAbortTurn: () => void
  readonly composerText: string
  readonly onClearComposer: () => void
  readonly lastCtrlCAt: number
  readonly nowMs?: number | undefined
  readonly exitWindowMs?: number | undefined
  readonly onWarnExit: () => void
  readonly onExit: () => void
}

export type SelectionAwareCtrlCOutcome =
  | { readonly action: "copied-selection"; readonly lastCtrlCAt: number }
  | { readonly action: "aborted-turn"; readonly lastCtrlCAt: number }
  | { readonly action: "cleared-composer"; readonly lastCtrlCAt: number }
  | { readonly action: "warned-exit"; readonly lastCtrlCAt: number }
  | { readonly action: "exited"; readonly lastCtrlCAt: number }

/** Selection-aware `Ctrl+C` state machine (copy selection > abort turn > clear composer > double-press exit). */
export function handleSelectionAwareCtrlC(
  options: SelectionAwareCtrlCOptions
): SelectionAwareCtrlCOutcome {
  const now = options.nowMs ?? Date.now()
  if (options.hasSelection && options.selectedText.length > 0) {
    const res = (options.copyText ?? ((txt: string) => copyToClipboardUnified(txt)))(
      options.selectedText
    )
    options.clearSelection()
    options.onCopied?.(res, options.selectedText)
    return { action: "copied-selection", lastCtrlCAt: options.lastCtrlCAt }
  }
  if (options.isTurnActive) {
    options.onAbortTurn()
    return { action: "aborted-turn", lastCtrlCAt: now }
  }
  if (options.composerText.length > 0) {
    options.onClearComposer()
    return { action: "cleared-composer", lastCtrlCAt: now }
  }
  const windowMs = options.exitWindowMs ?? CTRL_C_EXIT_WINDOW_MS
  if (options.lastCtrlCAt > 0 && now - options.lastCtrlCAt <= windowMs) {
    options.onExit()
    return { action: "exited", lastCtrlCAt: now }
  }
  options.onWarnExit()
  return { action: "warned-exit", lastCtrlCAt: now }
}

export interface BashEscapeExecutionResult {
  readonly command: string
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
  readonly durationMs: number
  readonly aborted: boolean
  readonly contextBlock: string
}

export function formatBashEscapeContextBlock(input: {
  readonly command: string
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}): string {
  return [
    `<bash-input>${input.command}</bash-input>`,
    `<bash-stdout>${input.stdout}</bash-stdout>`,
    `<bash-stderr>${input.stderr}</bash-stderr>`,
    `<bash-exit-code>${input.exitCode}</bash-exit-code>`
  ].join("\n")
}

/** Execute an immediate `!bash` shell-escape command directly in `cwd`, streaming into `BashTailBuffer`. */
export function executeBashEscapeCommand(
  command: string,
  options: {
    readonly cwd?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly timeoutMs?: number | undefined
    readonly onOutput?: ((stream: "stdout" | "stderr", chunk: string) => void) | undefined
  } = {}
): Promise<BashEscapeExecutionResult> {
  const startedAt = Date.now()
  const cwd = options.cwd ?? process.cwd()
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? 120_000)
  const tailBuffer = new BashTailBuffer()

  return new Promise<BashEscapeExecutionResult>((resolve) => {
    const shell =
      process.platform === "win32"
        ? { cmd: "cmd.exe", args: ["/c", command] }
        : { cmd: "/bin/bash", args: ["-lc", command] }
    const child = spawn(shell.cmd, shell.args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"]
    })
    let settled = false
    let aborted = false

    const finish = (exitCode: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener("abort", onAbort)
      const stdout = tailBuffer.getFullStdout()
      const stderr = tailBuffer.getFullStderr()
      resolve({
        command,
        stdout,
        stderr,
        exitCode,
        durationMs: Math.max(1, Date.now() - startedAt),
        aborted,
        contextBlock: formatBashEscapeContextBlock({ command, stdout, stderr, exitCode })
      })
    }

    const onAbort = (): void => {
      aborted = true
      try {
        child.kill("SIGTERM")
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        if (!settled) {
          try {
            child.kill("SIGKILL")
          } catch {
            /* ignore */
          }
          finish(130)
        }
      }, 200)
    }

    if (options.signal?.aborted) onAbort()
    else options.signal?.addEventListener("abort", onAbort, { once: true })

    const timer = setTimeout(() => {
      aborted = true
      tailBuffer.appendStderr(`\nCommand timed out after ${Math.round(timeoutMs / 1000)}s`)
      try {
        child.kill("SIGKILL")
      } catch {
        /* ignore */
      }
      finish(124)
    }, timeoutMs)

    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      tailBuffer.appendStdout(chunk)
      options.onOutput?.("stdout", chunk)
    })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      tailBuffer.appendStderr(chunk)
      options.onOutput?.("stderr", chunk)
    })
    child.on("error", (err) => {
      tailBuffer.appendStderr(err instanceof Error ? err.message : String(err))
      finish(1)
    })
    child.on("close", (code) => finish(code ?? (aborted ? 130 : 0)))
  })
}

function isWideCjkOrEmojiCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1f9ff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  )
}

export interface ImeCursorParkPosition {
  readonly col: number
  readonly row: number
  readonly displayWidthOffset: number
}

/** Compute CJK/wide-glyph-aware physical cursor parking coordinates (`R2-31` / `S1-10`). */
export function computeImeCursorParkPosition(input: {
  readonly text: string
  readonly cursorOffset: number
  readonly originCol: number
  readonly originRow: number
  readonly maxWidth: number
}): ImeCursorParkPosition {
  const safeMaxWidth = Math.max(1, Math.floor(input.maxWidth))
  const prefix = input.text.slice(
    0,
    Math.max(0, Math.min(input.text.length, Math.floor(input.cursorOffset)))
  )
  let relRow = 0,
    relCol = 0,
    totalWidth = 0
  for (const ch of prefix) {
    if (ch === "\n") {
      relRow += 1
      relCol = 0
      continue
    }
    const w = isWideCjkOrEmojiCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1
    if (relCol + w > safeMaxWidth) {
      relRow += 1
      relCol = w
    } else {
      relCol += w
    }
    totalWidth += w
  }
  return {
    col: Math.max(1, Math.floor(input.originCol) + relCol),
    row: Math.max(1, Math.floor(input.originRow) + relRow),
    displayWidthOffset: totalWidth
  }
}

export interface SubmittedPromptSnapshot {
  readonly expanded: string
  readonly raw: string
  readonly historyDisplay: string
  readonly pastes: ReadonlyArray<StoredPasteEntry>
  readonly images: ReadonlyArray<ComposerImageAttachment>
}

export interface ComposerControllerDeps {
  readonly renderer: CliRenderer
  readonly inputBox: BoxRenderable
  readonly promptGlyph: TextRenderable
  readonly input: TextareaRenderable
  readonly autocompleteBox: BoxRenderable
  readonly scrollBox: ScrollBoxRenderable
  readonly subagentScrollBox: ScrollBoxRenderable
  readonly earnScrollBox?: ScrollBoxRenderable | undefined
  readonly footerRightText: TextRenderable
  readonly promptQueue: PromptQueue
  readonly mcpManager: McpManager
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly transcriptSearch: TranscriptSearchController
  readonly getWave3Modals: () => Wave3ModalDispatcher
  readonly getApprovalQueue: () => ApprovalQueueController
  readonly getSession: () => TuiSessionController | undefined
  readonly getTheme: () => PsionicThemeTokens
  readonly isClosing: () => boolean
  readonly isTurnActive: boolean | (() => boolean)
  readonly getActiveAbort: () => AbortController | undefined
  readonly getTBenchAutocompleteTasks: () => ReadonlyArray<ComposerTBenchTaskOption>
  readonly getSkills?: (() => ReadonlyArray<SkillAutocompleteOption>) | undefined
  readonly getResumePickerState: () => ResumePickerState | undefined
  readonly getActivePickerState: () => InteractivePickerState<unknown> | undefined
  readonly getViewingSubagentId: () => string | undefined
  readonly isViewingEarnMode?: (() => boolean) | undefined
  readonly exitEarnMode?: (() => void) | undefined
  readonly getEarnPlaceholder?: (() => string) | undefined
  readonly getPanelSelectedIndex: () => number | undefined
  readonly setPanelSelectedIndex: (idx: number | undefined) => void
  readonly getVisibleSubagents: () => ReadonlyArray<SubagentRecordView>
  readonly getFooterRightText: () => string
  readonly setViewedSubagent: (
    id: string | undefined,
    opts?: { readonly keepPanelSelection?: boolean; readonly selectedIndex?: number }
  ) => void
  readonly refreshAgentPanel: () => void
  readonly refreshPromptQueueBar: () => void
  readonly refreshInteractiveOverlay: () => void
  readonly closeInteractiveOverlay: (opts?: { readonly cancelled?: boolean }) => void
  readonly syncActiveViewport: () => void
  readonly updateChrome: () => void
  readonly stopSpinner: (notice?: string, color?: string) => void
  readonly pushToast: (toast: ToastInput) => string
  readonly openModelPicker: () => void
  readonly openThemePicker: () => void
  readonly openConfigPicker: () => void
  readonly openMcpPicker: () => void
  readonly openTranscriptSearch: (initialQuery?: string) => void
  readonly openRewindModal: () => void
  readonly toggleTodoOverlay?: (() => void) | undefined
  readonly toggleVerboseTranscript: () => boolean
  readonly getFocusedTranscriptBlockId?: (() => string | undefined) | undefined
  readonly focusNextTranscriptBlock?: (() => string | undefined) | undefined
  readonly focusPrevTranscriptBlock?: (() => string | undefined) | undefined
  readonly toggleFocusedTranscriptBlock?: (() => unknown) | undefined
  readonly clearFocusedTranscriptBlock?: (() => void) | undefined
  readonly checkTranscriptScrollVirtualization: () => void
  readonly jumpTranscriptToBottom: () => void
  readonly clearLastAutoCopiedSelection: () => void
  readonly dispatchResumePickerKey: (keyInput: {
    readonly name?: string | undefined
    readonly sequence?: string | undefined
    readonly ctrl?: boolean | undefined
    readonly meta?: boolean | undefined
    readonly shift?: boolean | undefined
  }) => void
  readonly dispatchActivePickerKey: (keyInput: {
    readonly name?: string | undefined
    readonly sequence?: string | undefined
    readonly ctrl?: boolean | undefined
    readonly meta?: boolean | undefined
    readonly shift?: boolean | undefined
  }) => void
  readonly runSuspendedExternalEditor: (
    initialText: string,
    opts?: { readonly expandPasteRegistry?: boolean | undefined }
  ) => Promise<ReturnType<typeof openInExternalEditor>>
  readonly suspendToShell: () => Promise<void>
  readonly finishAndExit: () => Promise<void>
  readonly executeBashEscapePrompt: (rawCommand: string) => Promise<void>
  readonly onCancelPendingSteers?: (() => void) | undefined
  readonly runPrompt: (
    raw: string,
    opts?: {
      readonly displayUserText?: string | false | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
      readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
      readonly delivery?: PromptDeliveryMode | undefined
    }
  ) => Promise<void>
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly persistPromptHistory?: boolean | undefined
  readonly warmWorkspaceIndex?: boolean | undefined
  readonly watchKeybindings?: boolean | undefined
  readonly deferKeymapInit?: boolean | undefined
  readonly now?: (() => number) | undefined
}

export interface ComposerController {
  readonly pasteRegistry: PasteRegistry
  readonly imageRegistry: ImageAttachmentRegistry
  readonly promptHistory: PromptHistoryController
  readonly workspaceFileIndex: WorkspaceFileIndex
  readonly skillSelectionHistory: SkillSelectionHistory
  readonly keymapDispatcher: KeymapDispatcher
  readonly ensureKeymapReady: () => KeymapDispatcher
  readonly ghostController: GhostSuggestionController
  readonly getActiveComposerMode: () => ComposerMode
  readonly getLastSubmittedPromptSnapshot: () => SubmittedPromptSnapshot | undefined
  readonly clearLastSubmittedPromptSnapshot: () => void
  readonly restorePreTtftSnapshot: () => boolean
  readonly setComposerText: (nextText: string, cursorOffset?: number) => void
  readonly restoreHistoryRecord: (
    text: string,
    pastedContents?: ReadonlyArray<PromptHistoryPasteRef>
  ) => void
  readonly bindSession: (sessionId: string, resumedTexts?: ReadonlyArray<string>) => void
  readonly syncComposerVisualState: () => void
  readonly closeAutocomplete: () => void
  readonly refreshAutocomplete: () => void
  readonly parkImeCursor: () => void
  readonly dispose: () => void
}

export function findRenderableById(root: Renderable, id: string): Renderable | undefined {
  if (root.id === id) return root
  for (const child of root.getChildren()) {
    if ("getChildren" in child) {
      const found = findRenderableById(child, id)
      if (found) return found
    }
  }
  return undefined
}

export function createPillHighlightSynchronizer(opts: {
  readonly renderer: CliRenderer
  readonly input: TextareaRenderable
  readonly inputBox: BoxRenderable
  readonly getTheme: () => PsionicThemeTokens
  readonly isClosing: () => boolean
}): { readonly sync: () => void; readonly dispose: () => void } {
  let pillSyntaxStyle: SyntaxStyle | undefined
  let pillSyntaxThemeKey = ""

  const ensurePillSyntaxStyle = (
    theme: PsionicThemeTokens | undefined
  ): SyntaxStyle | undefined => {
    const owner = (opts.renderer as unknown as { readonly nativeScene?: unknown }).nativeScene
    if (!owner) return undefined
    const warning = theme?.feedback?.warning ?? "#fbbf24"
    const accent = theme?.text?.accent ?? "#60a5fa"
    const userMessage = theme?.surface?.userMessage ?? "#1f1f24"
    const ground = theme?.surface?.ground ?? "#000000"
    const key = `${warning}|${accent}|${userMessage}|${ground}`
    if (pillSyntaxStyle && pillSyntaxThemeKey === key) return pillSyntaxStyle
    pillSyntaxStyle?.destroy()
    pillSyntaxThemeKey = key
    pillSyntaxStyle = SyntaxStyle.fromStyles(
      {
        pastePill: {
          fg: RGBA.fromHex(warning),
          bg: RGBA.fromHex(userMessage),
          bold: true
        },
        imagePill: {
          fg: RGBA.fromHex(accent),
          bg: RGBA.fromHex(userMessage),
          bold: true
        },
        selectedPill: {
          fg: RGBA.fromHex(ground),
          bg: RGBA.fromHex(accent),
          bold: true
        }
      },
      opts.renderer.nativeScene
    )
    opts.input.syntaxStyle = pillSyntaxStyle
    return pillSyntaxStyle
  }

  return {
    sync: () => {
      if (opts.isClosing()) return
      const text = opts.input.plainText
      const spans = findComposerPillSpans(text)
      const badge = formatComposerAttachmentBadge(spans.length)
      opts.inputBox.titleAlignment = "right"
      opts.inputBox.title = badge
      if (
        typeof opts.input.clearAllHighlights !== "function" ||
        typeof opts.input.addHighlight !== "function"
      ) {
        return
      }
      const theme = opts.getTheme()
      const style = ensurePillSyntaxStyle(theme)
      if (!style) return
      if (opts.input.syntaxStyle !== style) opts.input.syntaxStyle = style
      opts.input.clearAllHighlights()
      if (spans.length === 0) return

      const pasteStyleId = style.getStyleId("pastePill")
      const imageStyleId = style.getStyleId("imagePill")
      const selectedStyleId = style.getStyleId("selectedPill")
      const cursorOffset = opts.input.cursorOffset
      const lines = text.split("\n")
      const lineStarts: Array<number> = []
      let acc = 0
      for (const line of lines) {
        lineStarts.push(acc)
        acc += line.length + 1
      }

      for (const span of spans) {
        let lineIdx = 0
        for (let i = lineStarts.length - 1; i >= 0; i -= 1) {
          if (span.start >= lineStarts[i]!) {
            lineIdx = i
            break
          }
        }
        const lineText = lines[lineIdx] ?? ""
        const localStart = Math.max(0, span.start - (lineStarts[lineIdx] ?? 0))
        const localEnd = Math.min(lineText.length, localStart + (span.end - span.start))
        const colStart = measureCellWidth(lineText.slice(0, localStart))
        const colEnd = colStart + measureCellWidth(lineText.slice(localStart, localEnd))
        const isSelected = cursorOffset === span.start
        const styleId = isSelected
          ? selectedStyleId
          : span.kind === "image"
            ? imageStyleId
            : pasteStyleId
        if (styleId !== null && colEnd > colStart) {
          opts.input.addHighlight(lineIdx, { start: colStart, end: colEnd, styleId, priority: 10 })
        }
      }
    },
    dispose: () => {
      pillSyntaxStyle?.destroy()
      pillSyntaxStyle = undefined
    }
  }
}

export interface ComposerKeyInterceptorsContext {
  readonly deps: Omit<ComposerControllerDeps, "isTurnActive"> & {
    readonly isTurnActive: () => boolean
  }
  readonly keymapDispatcher: KeymapDispatcher
  readonly reverseSearch: ReverseHistorySearch
  readonly ghostController: GhostSuggestionController
  readonly doubleEscDetector: DoubleEscDetector
  readonly killRing: ComposerKillRing
  readonly promptHistory: PromptHistoryController
  readonly pasteRegistry: PasteRegistry
  readonly imageRegistry: ImageAttachmentRegistry
  readonly skillSelectionHistory: SkillSelectionHistory
  readonly nowFn: () => number
  readonly getAutocompleteItems: () => ReadonlyArray<AutocompleteItem>
  readonly getAutocompleteIndex: () => number
  readonly setAutocompleteIndex: (idx: number) => void
  readonly markAutocompleteUserNavigated: () => void
  readonly setPendingHistoryText: (txt: string | undefined) => void
  readonly getSavedHistoryDraftAttachments: () =>
    | {
        readonly pastes: ReadonlyArray<StoredPasteEntry>
        readonly images: ReadonlyArray<ComposerImageAttachment>
      }
    | undefined
  readonly setSavedHistoryDraftAttachments: (
    val:
      | {
          readonly pastes: ReadonlyArray<StoredPasteEntry>
          readonly images: ReadonlyArray<ComposerImageAttachment>
        }
      | undefined
  ) => void
  readonly setComposerText: (nextText: string, cursorOffset?: number) => void
  readonly parkImeCursor: () => void
  readonly canComposerHoldFocus: () => boolean
  readonly recordUndoForce: () => void
  readonly refreshAutocomplete: () => void
  readonly closeAutocomplete: () => void
  readonly syncComposerPillDecorations: () => void
}

export function attachComposerKeyInterceptors(ic: ComposerKeyInterceptorsContext): {
  readonly offKeyBefore: () => void
  readonly offKeyAfter: () => void
} {
  const { deps, keymapDispatcher } = ic
  const { renderer, input, autocompleteBox } = deps

  const offKeyBefore = keymapDispatcher.intercept("key", (ctx) => {
    const key = ctx.event
    const theme = deps.getTheme()
    const approvalQueue = deps.getApprovalQueue()
    const autocompleteItems = ic.getAutocompleteItems()

    if (deps.modalCoordinator.isOpen()) {
      deps.modalCoordinator.dispatchKey({
        name: key.name,
        sequence: key.sequence,
        ctrl: key.ctrl,
        meta: key.meta,
        shift: key.shift,
        raw: key.raw
      })
      if (!deps.modalCoordinator.isOpen()) {
        deps.syncActiveViewport()
        if (!renderer.currentFocusedRenderable || renderer.currentFocusedRenderable.isDestroyed) {
          if (deps.getFocusedTranscriptBlockId?.() === undefined) {
            input.focus()
          }
        }
      }
      renderer.requestRender()
      ctx.consume()
      return
    }

    if (keymapDispatcher.hasPendingSequence()) return

    if (ic.reverseSearch.isActive()) {
      if (key.name === "escape" || (key.ctrl && key.name === "c")) {
        ic.setComposerText(ic.reverseSearch.cancel())
        deps.stopSpinner("Reverse search cancelled.", theme.text.muted)
      } else if (key.ctrl && key.name === "r") {
        ic.reverseSearch.nextMatch()
        deps.stopSpinner(ic.reverseSearch.formatPromptBar(), theme.text.accent)
      } else if (key.ctrl && key.name === "s") {
        ic.reverseSearch.prevMatch()
        deps.stopSpinner(ic.reverseSearch.formatPromptBar(), theme.text.accent)
      } else if (key.name === "return" || key.name === "kpenter") {
        ic.setComposerText(ic.reverseSearch.accept())
        deps.stopSpinner()
        renderer.requestRender()
      } else if (key.name === "backspace" || key.name === "delete") {
        ic.reverseSearch.backspace()
        deps.stopSpinner(ic.reverseSearch.formatPromptBar(), theme.text.accent)
      } else if (
        !key.ctrl &&
        !key.meta &&
        key.sequence &&
        key.sequence.length === 1 &&
        key.sequence >= " "
      ) {
        ic.reverseSearch.appendChar(key.sequence)
        deps.stopSpinner(ic.reverseSearch.formatPromptBar(), theme.text.accent)
      }
      ctx.consume()
      return
    }

    if (deps.transcriptSearch.isActive()) {
      if (deps.transcriptSearch.handleKey(keyEventToPickerInput(key)).action === "close") {
        deps.closeInteractiveOverlay()
      } else {
        deps.refreshInteractiveOverlay()
      }
      ctx.consume()
      return
    }

    const resumePickerState = deps.getResumePickerState()
    const activePickerState = deps.getActivePickerState()

    if (approvalQueue.hasPending() && !resumePickerState && !activePickerState) {
      const composerOwnsFocus = approvalQueue.isComposerFocusActive({
        composerFocused: renderer.currentFocusedEditor === input,
        composerText: input.plainText
      })

      if (key.meta && !key.ctrl && !key.shift && key.name.toLowerCase() === "a") {
        if (composerOwnsFocus) {
          input.blur()
          approvalQueue.focusApprovalPanel()
        } else {
          approvalQueue.blurApprovalPanel()
          input.focus()
        }
        renderer.requestRender()
        ctx.consume()
        return
      }

      if (!composerOwnsFocus) {
        const res = approvalQueue.handleKey(key, {
          composerFocused: false,
          composerText: input.plainText
        })
        if (
          !approvalQueue.hasPending() &&
          !deps.modalCoordinator.isOpen() &&
          deps.getPanelSelectedIndex() === undefined
        ) {
          input.focus()
        }
        if (res.handled) {
          renderer.requestRender()
          ctx.consume()
          return
        }
      } else if (
        key.name === "escape" &&
        !key.ctrl &&
        !key.meta &&
        input.plainText.trim().length === 0 &&
        autocompleteItems.length === 0
      ) {
        approvalQueue.decideCurrent("deny")
        if (!approvalQueue.hasPending()) input.focus()
        renderer.requestRender()
        ctx.consume()
        return
      }
    }

    if (!resumePickerState && !activePickerState && !deps.modalCoordinator.isOpen()) {
      if (
        key.ctrl &&
        !key.meta &&
        !key.shift &&
        key.name === "d" &&
        input.plainText.length === 0 &&
        !deps.isTurnActive() &&
        !approvalQueue.hasPending()
      ) {
        ctx.consume()
        void deps.finishAndExit()
        return
      }
      if (key.ctrl && key.shift && !key.meta && key.name === "p") {
        ctx.consume()
        deps.getWave3Modals().openModal("search", { args: input.plainText })
        return
      }
      if (
        !key.ctrl &&
        !key.meta &&
        key.sequence === "?" &&
        input.plainText.length === 0 &&
        autocompleteItems.length === 0
      ) {
        ctx.consume()
        deps.getWave3Modals().openModal("shortcuts")
        return
      }
      if (
        autocompleteItems.length === 0 &&
        !key.ctrl &&
        !key.meta &&
        (key.name === "tab" || key.name === "right") &&
        input.cursorOffset === input.plainText.length
      ) {
        const accepted = ic.ghostController.accept(
          key.name === "tab" ? "tab" : "right",
          input.plainText,
          input.cursorOffset
        )
        if (accepted && accepted.accepted) {
          ctx.consume()
          ic.setComposerText(accepted.nextText, accepted.cursorOffset)
          ic.parkImeCursor()
          renderer.requestRender()
          return
        }
      }
      if (
        approvalQueue.hasPending() &&
        autocompleteItems.length === 0 &&
        !key.ctrl &&
        !key.meta &&
        !key.shift &&
        key.name === "tab"
      ) {
        input.blur()
        approvalQueue.focusApprovalPanel()
        renderer.requestRender()
        ctx.consume()
        return
      }
    }

    if (!input.focused && ic.canComposerHoldFocus()) {
      const isComposerFocusKey =
        (!key.ctrl &&
          !key.meta &&
          Boolean(key.sequence) &&
          key.sequence.length >= 1 &&
          key.sequence >= " ") ||
        key.name === "backspace" ||
        key.name === "delete" ||
        key.name === "return" ||
        key.name === "kpenter" ||
        key.name === "left" ||
        key.name === "right" ||
        key.name === "home" ||
        key.name === "end"
      if (isComposerFocusKey) {
        input.focus()
      }
    }

    const currentMode = keymapDispatcher.mode.current()
    const panelSelectedIndex = deps.getPanelSelectedIndex()

    if (
      currentMode === "composer" &&
      autocompleteItems.length > 0 &&
      panelSelectedIndex === undefined
    ) {
      if (key.name === "down" || key.name === "up") {
        ctx.consume()
        ic.markAutocompleteUserNavigated()
        const curIdx = ic.getAutocompleteIndex()
        const nextIdx =
          key.name === "down"
            ? (curIdx + 1) % autocompleteItems.length
            : (curIdx - 1 + autocompleteItems.length) % autocompleteItems.length
        ic.setAutocompleteIndex(nextIdx)
        renderAutocompletePopup(renderer, autocompleteBox, theme, autocompleteItems, nextIdx)
        renderer.requestRender()
        return
      }
      if (key.name === "tab") {
        ctx.consume()
        const lcp = applyAutocompleteTabLcp(
          input.plainText,
          autocompleteItems,
          ic.getAutocompleteIndex()
        )
        if (lcp.applied) {
          ic.recordUndoForce()
          if (lcp.exactItem?.kind === "skill") {
            ic.skillSelectionHistory.recordSkillSelection(
              lcp.exactItem.skillKey ?? lcp.exactItem.id ?? lcp.exactItem.label
            )
          }
          if (lcp.lcpExpanded || lcp.exactItem?.kind === "directory") {
            ic.setComposerText(lcp.text, lcp.cursor)
            ic.refreshAutocomplete()
          } else {
            ic.closeAutocomplete()
            ic.setComposerText(lcp.text, lcp.cursor)
          }
          renderer.requestRender()
        }
        return
      }
      if (key.name === "escape") {
        ctx.consume()
        ic.closeAutocomplete()
        return
      }
    }

    if (
      currentMode === "composer" &&
      (key.name === "return" || key.name === "kpenter") &&
      !key.shift &&
      !key.ctrl &&
      !key.meta
    ) {
      const cont = applyBackslashEnterContinuation(input.plainText, input.cursorOffset)
      if (cont.applied) {
        ctx.consume()
        ic.recordUndoForce()
        ic.setComposerText(cont.text, cont.cursor)
        renderer.requestRender()
        return
      }
    }

    if (currentMode === "composer" && !key.ctrl && !key.meta) {
      if (key.name === "backspace") {
        const res = deletePillBackward(input.plainText, input.cursorOffset)
        if (res.deletedPill) {
          ctx.consume()
          ic.recordUndoForce()
          ic.setComposerText(res.text, res.cursor)
          renderer.requestRender()
          return
        }
      } else if (key.name === "delete") {
        const res = deletePillForward(input.plainText, input.cursorOffset)
        if (res.deletedPill) {
          ctx.consume()
          ic.recordUndoForce()
          ic.setComposerText(res.text, res.cursor)
          renderer.requestRender()
          return
        }
      } else if (key.name === "left" || key.name === "right") {
        const dir = key.name === "left" ? "left" : "right"
        const targetOffset = dir === "left" ? input.cursorOffset - 1 : input.cursorOffset + 1
        if (findPillAtOffset(input.plainText, targetOffset)) {
          ctx.consume()
          input.cursorOffset = snapCursorOutOfPills(input.plainText, targetOffset, dir)
          ic.syncComposerPillDecorations()
          renderer.requestRender()
          return
        }
      }
    }

    if (
      currentMode === "composer" &&
      key.name === "escape" &&
      !key.ctrl &&
      !key.meta &&
      !deps.isTurnActive() &&
      !approvalQueue.hasPending() &&
      input.plainText.trim().length === 0 &&
      autocompleteItems.length === 0 &&
      deps.getViewingSubagentId() === undefined &&
      !deps.isViewingEarnMode?.()
    ) {
      if (ic.doubleEscDetector.recordEscape(ic.nowFn())) {
        ctx.consume()
        deps.openRewindModal()
        return
      }
    } else if (key.name !== "escape") {
      ic.doubleEscDetector.reset()
    }

    if (currentMode === "composer") {
      const kr = dispatchComposerKillRingKey(ic.killRing, input.plainText, input.cursorOffset, {
        name: key.name,
        ctrl: key.ctrl,
        meta: key.meta,
        shift: key.shift
      })
      if (kr.handled && kr.action !== "yank" && kr.action !== "yankPop") {
        ctx.consume()
        if (kr.text !== input.plainText || kr.cursor !== input.cursorOffset) {
          ic.recordUndoForce()
          ic.setComposerText(kr.text, kr.cursor)
          renderer.requestRender()
        }
        return
      }
    }

    const isKillOrYank =
      (key.ctrl &&
        (key.name === "k" || key.name === "u" || key.name === "w" || key.name === "y")) ||
      (key.meta && (key.name === "y" || key.name === "d" || key.name === "backspace"))
    if (!isKillOrYank) ic.killRing.breakAccumulation()

    if (currentMode === "composer" && panelSelectedIndex === undefined) {
      const isHistoryUp =
        (key.name === "up" && !key.shift && !key.ctrl && !key.meta) ||
        (key.name === "p" && key.ctrl && !key.shift && !key.meta)
      const isHistoryDown =
        (key.name === "down" && !key.shift && !key.ctrl && !key.meta) ||
        (key.name === "n" && key.ctrl && !key.shift && !key.meta)

      if (isHistoryUp && isComposerAtFirstVisualRow(input)) {
        if (input.plainText.trim().length === 0 && deps.promptQueue.size > 0) {
          const popped = deps.promptQueue.popLatestForEdit()
          if (popped) {
            ctx.consume()
            const restoredText = popped.displayUserText ?? popped.text
            if (popped.pastes && popped.pastes.length > 0) {
              ic.pasteRegistry.restoreSnapshot(popped.pastes)
            }
            if (popped.images && popped.images.length > 0) {
              ic.imageRegistry.restoreSnapshot(
                popped.images.map((img, i) => {
                  const idMatch = /\[Image #(\d+)\]/.exec(img.label ?? "")
                  const id = idMatch && idMatch[1] ? Number.parseInt(idMatch[1], 10) : i + 1
                  return {
                    id,
                    token: img.label ?? `[Image #${id}]`,
                    mediaType: img.mediaType,
                    dataBase64: img.dataBase64,
                    byteLength: Math.floor((img.dataBase64.length * 3) / 4),
                    source: "queue",
                    ...(img.sourcePath ? { sourcePath: img.sourcePath } : {}),
                    ...(img.width !== undefined ? { width: img.width } : {}),
                    ...(img.height !== undefined ? { height: img.height } : {})
                  }
                })
              )
            }
            ic.setPendingHistoryText(restoredText)
            ic.setComposerText(restoredText)
            approvalQueue.setComposerText(restoredText)
            ic.closeAutocomplete()
            deps.refreshPromptQueueBar()
            renderer.requestRender()
            return
          }
        }
        const wasBrowsing = ic.promptHistory.isBrowsing()
        const prevRecord = ic.promptHistory.previousRecord(input.plainText)
        if (prevRecord !== undefined) {
          ctx.consume()
          if (!wasBrowsing) {
            ic.setSavedHistoryDraftAttachments({
              pastes: ic.pasteRegistry.snapshot(),
              images: ic.imageRegistry.snapshot()
            })
          }
          ic.pasteRegistry.clear()
          ic.imageRegistry.clear()
          if (prevRecord.pastedContents && prevRecord.pastedContents.length > 0) {
            ic.pasteRegistry.restoreFromCacheRefs(prevRecord.pastedContents)
          }
          ic.setPendingHistoryText(prevRecord.display)
          ic.setComposerText(prevRecord.display)
          ic.closeAutocomplete()
          renderer.requestRender()
          return
        }
      } else if (isHistoryDown && isComposerAtLastVisualRow(input)) {
        if (ic.promptHistory.isBrowsing()) {
          const nextEntry = ic.promptHistory.nextRecord()
          if (nextEntry !== undefined) {
            ctx.consume()
            if (typeof nextEntry === "string") {
              ic.pasteRegistry.clear()
              ic.imageRegistry.clear()
              const saved = ic.getSavedHistoryDraftAttachments()
              if (saved) {
                ic.pasteRegistry.restoreSnapshot(saved.pastes)
                ic.imageRegistry.restoreSnapshot(saved.images)
                ic.setSavedHistoryDraftAttachments(undefined)
              }
              ic.setPendingHistoryText(nextEntry)
              ic.setComposerText(nextEntry)
            } else {
              ic.pasteRegistry.clear()
              ic.imageRegistry.clear()
              if (nextEntry.pastedContents && nextEntry.pastedContents.length > 0) {
                ic.pasteRegistry.restoreFromCacheRefs(nextEntry.pastedContents)
              }
              ic.setPendingHistoryText(nextEntry.display)
              ic.setComposerText(nextEntry.display)
            }
            ic.closeAutocomplete()
            renderer.requestRender()
            return
          }
        }
        const visibleSubagents = deps.getVisibleSubagents()
        if (key.name === "down" && visibleSubagents.length > 0) {
          ctx.consume()
          input.blur()
          deps.setPanelSelectedIndex(deps.getViewingSubagentId() === undefined ? 1 : 0)
          deps.refreshAgentPanel()
          return
        }
      }
    }
  })

  const offKeyAfter = keymapDispatcher.intercept("key:after", (ctx) => {
    if (ctx.handled || ctx.reason === "intercept-consumed" || ctx.reason === "sequence-pending")
      return
    const key = ctx.event
    const resumePickerState = deps.getResumePickerState()
    const activePickerState = deps.getActivePickerState()
    if (resumePickerState) {
      ctx.consume()
      deps.dispatchResumePickerKey(keyEventToResumeInput(key))
      return
    }
    if (activePickerState) {
      ctx.consume()
      deps.dispatchActivePickerKey(keyEventToPickerInput(key))
      return
    }
    if (deps.getFocusedTranscriptBlockId?.() !== undefined) {
      deps.clearFocusedTranscriptBlock?.()
      input.focus()
    }
    if (deps.getPanelSelectedIndex() !== undefined) {
      if (
        !key.ctrl &&
        !key.meta &&
        key.sequence &&
        key.sequence.length === 1 &&
        key.sequence >= " "
      ) {
        deps.setPanelSelectedIndex(undefined)
        deps.refreshAgentPanel()
        input.focus()
      } else {
        ctx.consume()
      }
      return
    }
    const navKey = key.name
    if (
      navKey === "left" ||
      navKey === "right" ||
      navKey === "up" ||
      navKey === "down" ||
      navKey === "home" ||
      navKey === "end"
    ) {
      queueMicrotask(() => {
        if (deps.isClosing()) return
        const snapped = snapOffsetOutOfPill(input.plainText, input.cursorOffset, "nearest")
        if (snapped !== input.cursorOffset) {
          input.cursorOffset = snapped
        }
        ic.syncComposerPillDecorations()
        renderer.requestRender()
      })
    }
  })

  return { offKeyBefore, offKeyAfter }
}
