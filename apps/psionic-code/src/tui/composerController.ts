/**
 * Single-mode readline composer controller, `@`/pill cursor snapping,
 * autocomplete popup, kill-ring / undo / stash / paste-cache, `Ctrl+R` history
 * search, ghost prompt, double-Esc Rewind guard, `!bash` escape helpers, and
 * keymap routing extracted from `chatApp.ts`.
 */
import { spawn } from "node:child_process"
import {
  BoxRenderable, RGBA, SyntaxStyle, TextRenderable, fg, t,
  type CliRenderer, type PasteEvent, type Renderable,
  type ScrollBoxRenderable, type TextareaRenderable
} from "@opentui/core"
import type { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer-tbench.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { PromptHistoryController, type PromptHistoryPasteRef } from "../chat/history.ts"
import { formatPermissionModeLabel, nextPermissionMode } from "../chat/permissions.ts"
import { saveStoredPreferences } from "../chat/preferences.ts"
import type { ChatImageAttachment } from "../chat/provider.ts"
import type { SubagentRecordView, TuiSessionController } from "../contracts/sessionView.ts"
import type { McpManager } from "../mcp/client.ts"
import type { ApprovalQueueController } from "./approvalPanel.ts"
import {
  SkillSelectionHistory, WorkspaceFileIndex, applyAutocompleteItem, applyAutocompleteTabLcp,
  computeAutocompleteItems, computeProgressiveArgHint, preserveAutocompleteSelection,
  renderAutocompletePopup, type AgentAutocompleteOption, type AutocompleteItem,
  type McpResourceAutocompleteOption, type SkillAutocompleteOption
} from "./autocomplete.ts"
import { getHostActiveSlashCommandDescriptors } from "../plugins/coreCommandContributors.ts"
import { buildAgentAutocompleteOptions, resolveSessionColorBorderToken } from "./chromeHelpers.ts"
import {
  ComposerKillRing, ComposerUndoStack, DEFAULT_UNDO_DEBOUNCE_MS, ImageAttachmentRegistry,
  PasteRegistry, PromptStash, ReverseHistorySearch, TRUNCATED_INPUT_CHAR_THRESHOLD,
  cleanupOldImageCaches, computeNextAttachmentIdFromTexts, deletePillBackward, deletePillForward,
  findComposerPillSpans, findPillAtOffset, formatComposerAttachmentBadge, handleComposerPaste,
  openInExternalEditor, snapCursorOutOfPills, snapOffsetOutOfPill,
  type ComposerImageAttachment, type StoredPasteEntry
} from "./composerHelpers.ts"
import { measureCellWidth } from "./renderers/latex/cellWidth.ts"
import { GhostSuggestionController } from "./ghostSuggestions.ts"
import {
  keyEventToPickerInput, type InteractivePickerState, type TranscriptSearchController
} from "./interactivePickers.ts"
import { KeymapDispatcher } from "./keymap.ts"
import { PSIONIC_GLYPHS, detectComposerMode, formatModelDisplayName, getComposerChromeStyle, type ComposerMode } from "./layout.ts"
import type { ChatAppModalCoordinator, Wave3ModalDispatcher } from "./modalDispatcher.ts"
import { configureModalOverlayContainer } from "./modalPrimitives.ts"
import type { PromptDeliveryMode, PromptQueue } from "./promptQueue.ts"
import { keyEventToResumeInput, type ResumePickerState } from "./resumePicker.ts"
import { DoubleEscDetector } from "./rewindModal.ts"
import { copyToClipboardUnified, type UnifiedClipboardResult } from "./terminalProtocol.ts"
import type { PsionicThemeTokens } from "./theme.ts"
import { configureToastOverlayContainer, type ToastInput } from "./toastQueue.ts"
import { BashTailBuffer } from "./toolRenderers.ts"

const CTRL_C_EXIT_WINDOW_MS = 1800
const PAGE_SCROLL_LINES = 10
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
  key: { readonly name?: string; readonly ctrl?: boolean; readonly meta?: boolean; readonly shift?: boolean }
): {
  readonly handled: boolean; readonly text: string; readonly cursor: number
  readonly action?: "killToEol" | "killToBol" | "killWordBackward" | "killWordForward" | "yank" | "yankPop" | undefined
} {
  const name = (key.name ?? "").toLowerCase()
  if (key.ctrl && !key.meta && !key.shift) {
    if (name === "k") { const r = killRing.killToEol(text, cursor); return { handled: true, text: r.text, cursor: r.cursor, action: "killToEol" } }
    if (name === "u") { const r = killRing.killToBol(text, cursor); return { handled: true, text: r.text, cursor: r.cursor, action: "killToBol" } }
    if (name === "w") { const r = killRing.killWordBackward(text, cursor); return { handled: true, text: r.text, cursor: r.cursor, action: "killWordBackward" } }
    if (name === "y") { const r = killRing.yank(text, cursor); return r ? { handled: true, text: r.text, cursor: r.cursor, action: "yank" } : { handled: true, text, cursor, action: "yank" } }
  }
  if (key.meta && !key.ctrl && !key.shift) {
    if (name === "backspace") { const r = killRing.killWordBackward(text, cursor); return { handled: true, text: r.text, cursor: r.cursor, action: "killWordBackward" } }
    if (name === "d") { const r = killRing.killWordForward(text, cursor); return { handled: true, text: r.text, cursor: r.cursor, action: "killWordForward" } }
    if (name === "y") { const r = killRing.yankPop(text, cursor); return r ? { handled: true, text: r.text, cursor: r.cursor, action: "yankPop" } : { handled: true, text, cursor, action: "yankPop" } }
  }
  return { handled: false, text, cursor }
}

export function isComposerAtFirstVisualRow(inputLike: {
  readonly visualCursor?: { readonly visualRow?: number | undefined; readonly row?: number | undefined } | undefined
  readonly logicalCursor: { readonly row: number }
}): boolean {
  return (inputLike.visualCursor?.visualRow ?? inputLike.visualCursor?.row ?? inputLike.logicalCursor.row) <= 0
}

export function isComposerAtLastVisualRow(inputLike: {
  readonly visualCursor?: { readonly visualRow?: number | undefined; readonly row?: number | undefined } | undefined
  readonly logicalCursor: { readonly row: number }
  readonly virtualLineCount?: number | undefined
  readonly lineCount: number
}): boolean {
  const row = inputLike.visualCursor?.visualRow ?? inputLike.visualCursor?.row ?? inputLike.logicalCursor.row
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
export function handleSelectionAwareCtrlC(options: SelectionAwareCtrlCOptions): SelectionAwareCtrlCOutcome {
  const now = options.nowMs ?? Date.now()
  if (options.hasSelection && options.selectedText.length > 0) {
    const res = (options.copyText ?? ((txt: string) => copyToClipboardUnified(txt)))(options.selectedText)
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
  readonly command: string; readonly stdout: string; readonly stderr: string
  readonly exitCode: number; readonly durationMs: number; readonly aborted: boolean; readonly contextBlock: string
}

export function formatBashEscapeContextBlock(input: {
  readonly command: string; readonly stdout: string; readonly stderr: string; readonly exitCode: number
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
    readonly cwd?: string | undefined; readonly signal?: AbortSignal | undefined
    readonly timeoutMs?: number | undefined
    readonly onOutput?: ((stream: "stdout" | "stderr", chunk: string) => void) | undefined
  } = {}
): Promise<BashEscapeExecutionResult> {
  const startedAt = Date.now()
  const cwd = options.cwd ?? process.cwd()
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? 120_000)
  const tailBuffer = new BashTailBuffer()

  return new Promise<BashEscapeExecutionResult>((resolve) => {
    const shell = process.platform === "win32" ? { cmd: "cmd.exe", args: ["/c", command] } : { cmd: "/bin/bash", args: ["-lc", command] }
    const child = spawn(shell.cmd, shell.args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] })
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
        command, stdout, stderr, exitCode, durationMs: Math.max(1, Date.now() - startedAt), aborted,
        contextBlock: formatBashEscapeContextBlock({ command, stdout, stderr, exitCode })
      })
    }

    const onAbort = (): void => {
      aborted = true
      try { child.kill("SIGTERM") } catch { /* ignore */ }
      setTimeout(() => {
        if (!settled) { try { child.kill("SIGKILL") } catch { /* ignore */ } finish(130) }
      }, 200)
    }

    if (options.signal?.aborted) onAbort()
    else options.signal?.addEventListener("abort", onAbort, { once: true })

    const timer = setTimeout(() => {
      aborted = true
      tailBuffer.appendStderr(`\nCommand timed out after ${Math.round(timeoutMs / 1000)}s`)
      try { child.kill("SIGKILL") } catch { /* ignore */ }
      finish(124)
    }, timeoutMs)

    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => { tailBuffer.appendStdout(chunk); options.onOutput?.("stdout", chunk) })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => { tailBuffer.appendStderr(chunk); options.onOutput?.("stderr", chunk) })
    child.on("error", (err) => { tailBuffer.appendStderr(err instanceof Error ? err.message : String(err)); finish(1) })
    child.on("close", (code) => finish(code ?? (aborted ? 130 : 0)))
  })
}

function isWideCjkOrEmojiCodePoint(cp: number): boolean {
  return cp >= 0x1100 && (
    cp <= 0x115f || cp === 0x2329 || cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) || (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd)
  )
}

export interface ImeCursorParkPosition {
  readonly col: number; readonly row: number; readonly displayWidthOffset: number
}

/** Compute CJK/wide-glyph-aware physical cursor parking coordinates (`R2-31` / `S1-10`). */
export function computeImeCursorParkPosition(input: {
  readonly text: string; readonly cursorOffset: number
  readonly originCol: number; readonly originRow: number; readonly maxWidth: number
}): ImeCursorParkPosition {
  const safeMaxWidth = Math.max(1, Math.floor(input.maxWidth))
  const prefix = input.text.slice(0, Math.max(0, Math.min(input.text.length, Math.floor(input.cursorOffset))))
  let relRow = 0, relCol = 0, totalWidth = 0
  for (const ch of prefix) {
    if (ch === "\n") { relRow += 1; relCol = 0; continue }
    const w = isWideCjkOrEmojiCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1
    if (relCol + w > safeMaxWidth) { relRow += 1; relCol = w } else { relCol += w }
    totalWidth += w
  }
  return { col: Math.max(1, Math.floor(input.originCol) + relCol), row: Math.max(1, Math.floor(input.originRow) + relRow), displayWidthOffset: totalWidth }
}

export interface SubmittedPromptSnapshot {
  readonly expanded: string; readonly raw: string; readonly historyDisplay: string
  readonly pastes: ReadonlyArray<StoredPasteEntry>; readonly images: ReadonlyArray<ComposerImageAttachment>
}

export interface ComposerControllerDeps {
  readonly renderer: CliRenderer
  readonly inputBox: BoxRenderable
  readonly promptGlyph: TextRenderable
  readonly input: TextareaRenderable
  readonly autocompleteBox: BoxRenderable
  readonly scrollBox: ScrollBoxRenderable
  readonly subagentScrollBox: ScrollBoxRenderable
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
  readonly isTurnActive: () => boolean
  readonly getActiveAbort: () => AbortController | undefined
  readonly getTBenchAutocompleteTasks: () => ReadonlyArray<ComposerTBenchTaskOption>
  readonly getSkills?: (() => ReadonlyArray<SkillAutocompleteOption>) | undefined
  readonly getResumePickerState: () => ResumePickerState | undefined
  readonly getActivePickerState: () => InteractivePickerState<unknown> | undefined
  readonly getViewingSubagentId: () => string | undefined
  readonly getPanelSelectedIndex: () => number | undefined
  readonly setPanelSelectedIndex: (idx: number | undefined) => void
  readonly getVisibleSubagents: () => ReadonlyArray<SubagentRecordView>
  readonly getFooterRightText: () => string
  readonly setViewedSubagent: (id: string | undefined, opts?: { readonly keepPanelSelection?: boolean; readonly selectedIndex?: number }) => void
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
  readonly dispatchResumePickerKey: (keyInput: { readonly name?: string | undefined; readonly sequence?: string | undefined; readonly ctrl?: boolean | undefined; readonly meta?: boolean | undefined; readonly shift?: boolean | undefined }) => void
  readonly dispatchActivePickerKey: (keyInput: { readonly name?: string | undefined; readonly sequence?: string | undefined; readonly ctrl?: boolean | undefined; readonly meta?: boolean | undefined; readonly shift?: boolean | undefined }) => void
  readonly runSuspendedExternalEditor: (initialText: string, opts?: { readonly expandPasteRegistry?: boolean | undefined }) => Promise<ReturnType<typeof openInExternalEditor>>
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
  readonly restoreHistoryRecord: (text: string, pastedContents?: ReadonlyArray<PromptHistoryPasteRef>) => void
  readonly bindSession: (sessionId: string, resumedTexts?: ReadonlyArray<string>) => void
  readonly syncComposerVisualState: () => void
  readonly closeAutocomplete: () => void
  readonly refreshAutocomplete: () => void
  readonly parkImeCursor: () => void
  readonly dispose: () => void
}

function findRenderableById(root: Renderable, id: string): Renderable | undefined {
  if (root.id === id) return root
  for (const child of root.getChildren()) {
    if ("getChildren" in child) {
      const found = findRenderableById(child, id)
      if (found) return found
    }
  }
  return undefined
}

export function createComposerController(deps: ComposerControllerDeps): ComposerController {
  const { renderer, input, inputBox, promptGlyph, autocompleteBox } = deps
  const effectiveCwd = deps.cwd ?? process.cwd()
  const nowFn = deps.now ?? Date.now
  const persistAttachments = deps.persistPromptHistory !== false
  const pasteRegistry = new PasteRegistry({
    persistToDisk: persistAttachments,
    ...(deps.homeDir ? { homeDir: deps.homeDir } : {})
  })
  const imageRegistry = new ImageAttachmentRegistry({
    persistToDisk: persistAttachments,
    ...(deps.homeDir ? { homeDir: deps.homeDir } : {}),
    sessionId: deps.getSession()?.getSessionId()
  })
  const promptStash = new PromptStash()
  const killRing = new ComposerKillRing()
  const undoStack = new ComposerUndoStack({ debounceMs: DEFAULT_UNDO_DEBOUNCE_MS })
  const reverseSearch = new ReverseHistorySearch()
  const doubleEscDetector = new DoubleEscDetector({ now: nowFn })
  const promptHistory = new PromptHistoryController({
    project: effectiveCwd,
    ...(deps.persistPromptHistory !== undefined ? { persist: deps.persistPromptHistory } : {}),
    ...(deps.homeDir ? { homeDir: deps.homeDir } : {})
  })
  const workspaceFileIndex = new WorkspaceFileIndex(effectiveCwd)
  const skillSelectionHistory = new SkillSelectionHistory()
  if (deps.warmWorkspaceIndex !== false) {
    void workspaceFileIndex.warmAsync()
  }

  deps.modalCoordinator.stack.attachRenderer(renderer)
  deps.getApprovalQueue().setComposerFocusProbe(() => renderer.currentFocusedEditor === input)

  const toastSlotNode = findRenderableById(renderer.root, "psionic-toast-slot")
  if (toastSlotNode instanceof BoxRenderable) {
    configureToastOverlayContainer(renderer, toastSlotNode, deps.getTheme())
  }
  const modalSlotNode = findRenderableById(renderer.root, "psionic-modal-overlay")
  if (modalSlotNode instanceof BoxRenderable) {
    configureModalOverlayContainer(renderer, modalSlotNode, deps.getTheme(), { absolute: false })
  }

  let keymapDispatcherInstance: KeymapDispatcher | undefined
  let modeCleanups: Array<() => void> = []
  let offKeyBefore: (() => void) | undefined
  let offKeyAfter: (() => void) | undefined
  let earlyRawInputHandler: ((sequence: string) => boolean) | undefined

  let activeComposerMode: ComposerMode = "prompt"
  let autocompleteItems: ReadonlyArray<AutocompleteItem> = []
  let autocompleteIndex = 0
  let autocompleteUserNavigated = false
  let pendingHistoryText: string | undefined
  let savedHistoryDraftAttachments:
    | { readonly pastes: ReadonlyArray<StoredPasteEntry>; readonly images: ReadonlyArray<ComposerImageAttachment> }
    | undefined
  let suppressUndoRecord = false
  let suppressAutocompleteOnSet = false
  let suppressPruneOnSet = false
  let lastCtrlCAt = 0
  let lastSubmittedPromptSnapshot: SubmittedPromptSnapshot | undefined
  let pillSyntaxStyle: SyntaxStyle | undefined
  let pillSyntaxThemeKey = ""

  const ensurePillSyntaxStyle = (theme: PsionicThemeTokens | undefined): SyntaxStyle | undefined => {
    const owner = (renderer as unknown as { readonly nativeScene?: unknown }).nativeScene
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
      renderer.nativeScene
    )
    input.syntaxStyle = pillSyntaxStyle
    return pillSyntaxStyle
  }

  const syncComposerPillDecorations = (): void => {
    if (deps.isClosing()) return
    const text = input.plainText
    const spans = findComposerPillSpans(text)
    const badge = formatComposerAttachmentBadge(spans.length)
    inputBox.titleAlignment = "right"
    inputBox.title = badge
    if (typeof input.clearAllHighlights !== "function" || typeof input.addHighlight !== "function") {
      return
    }
    const theme = deps.getTheme()
    const style = ensurePillSyntaxStyle(theme)
    if (!style) return
    if (input.syntaxStyle !== style) input.syntaxStyle = style
    input.clearAllHighlights()
    if (spans.length === 0) return

    const pasteStyleId = style.getStyleId("pastePill")
    const imageStyleId = style.getStyleId("imagePill")
    const selectedStyleId = style.getStyleId("selectedPill")
    const cursorOffset = input.cursorOffset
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
        input.addHighlight(lineIdx, { start: colStart, end: colEnd, styleId, priority: 10 })
      }
    }
  }

  const recordUndoForce = (): void => {
    undoStack.recordDebounced(input.plainText, input.cursorOffset, { pasteRegistry, imageRegistry, force: true })
  }

  const ghostController = new GhostSuggestionController({
    commands: () => {
      const session = deps.getSession()
      return session
        ? session.getCommandRegistry().listDescriptors().map((d) => ({ name: d.name, description: d.description, argsHint: d.argumentHint }))
        : []
    },
    getHistoryRecords: () => promptHistory.getRecords(),
    theme: deps.getTheme(),
    onChange: (ghostState) => {
      if (deps.isClosing()) return
      if (ghostState.active?.suffix && input.plainText.length === 0) input.placeholder = ghostState.active.fullText
      else if (input.plainText.length === 0) input.placeholder = DEFAULT_COMPOSER_PLACEHOLDER
      renderer.requestRender()
    }
  })

  const parkImeCursor = (): void => {
    try {
      const cols = typeof renderer.width === "number" && renderer.width > 4 ? renderer.width : 80
      const rows = typeof renderer.height === "number" && renderer.height > 4 ? renderer.height : 24
      const pos = computeImeCursorParkPosition({
        text: input.plainText, cursorOffset: input.cursorOffset,
        originCol: 4, originRow: Math.max(1, rows - 3), maxWidth: Math.max(10, cols - 6)
      })
      const cursorCapable = renderer as CliRenderer & { setCursorPosition?: ((col: number, row: number) => void) | undefined }
      cursorCapable.setCursorPosition?.(pos.col, pos.row)
    } catch { /* Best-effort CJK IME physical cursor parking */ }
  }

  const closeAutocomplete = (): void => {
    autocompleteUserNavigated = false
    if (autocompleteItems.length === 0) return
    autocompleteItems = []
    autocompleteIndex = 0
    renderAutocompletePopup(renderer, autocompleteBox, deps.getTheme(), autocompleteItems, autocompleteIndex)
    renderer.requestRender()
  }

  const collectAgentAutocompleteOptions = (): ReadonlyArray<AgentAutocompleteOption> =>
    buildAgentAutocompleteOptions(deps.getSession()?.getCustomAgentProfiles() ?? [])

  const collectMcpResourceAutocompleteOptions = (): ReadonlyArray<McpResourceAutocompleteOption> => {
    const out: Array<McpResourceAutocompleteOption> = []
    for (const server of deps.mcpManager.listServers()) {
      if (server.status !== "connected" || !server.resources) continue
      for (const res of server.resources) {
        out.push({ server: server.spec.name, uri: res.uri, name: res.name, description: res.description })
      }
    }
    return out
  }

  const refreshAutocomplete = (): void => {
    if (deps.isClosing()) return
    if (deps.modalCoordinator.isOpen() || deps.getPanelSelectedIndex() !== undefined || deps.getApprovalQueue().hasPending()) {
      closeAutocomplete()
      return
    }
    const text = input.plainText
    const session = deps.getSession()
    const commands = session ? session.getSlashCommandDescriptors() : getHostActiveSlashCommandDescriptors()
    const ep = session?.getEndpoint()
    const hasAt = text.includes("@")
    const hasDollar = text.includes("$")
    const skills = hasDollar
      ? (deps.getSkills ? deps.getSkills() : session?.getSkills())
      : undefined
    const next = computeAutocompleteItems(text, {
      cursorOffset: input.cursorOffset, commands,
      workspaceFiles: hasAt
        ? workspaceFileIndex.querySync(undefined, { onUpdated: () => { if (!deps.isClosing() && input.plainText.includes("@")) refreshAutocomplete() } })
        : undefined,
      includeDirectories: true,
      agents: hasAt ? collectAgentAutocompleteOptions() : undefined,
      mcpResources: hasAt ? collectMcpResourceAutocompleteOptions() : undefined,
      skills,
      recentSkillSelections: hasDollar ? skillSelectionHistory.getRecentSelections() : undefined,
      tbenchTasks: deps.getTBenchAutocompleteTasks(),
      models: session?.getCatalog(),
      activeModel: ep ? { id: ep.model, baseUrl: ep.baseUrl } : undefined
    })
    if (next.length === 0) {
      autocompleteUserNavigated = false
    }
    autocompleteIndex = autocompleteUserNavigated
      ? preserveAutocompleteSelection(autocompleteItems, autocompleteIndex, next)
      : 0
    autocompleteItems = next
    const theme = deps.getTheme()
    const argHint = computeProgressiveArgHint(text, commands)
    renderAutocompletePopup(renderer, autocompleteBox, theme, autocompleteItems, autocompleteIndex)
    if (argHint && autocompleteItems.length === 0) {
      autocompleteBox.add(new TextRenderable(renderer, {
        content: t`${fg(theme.text.accent)(argHint.formattedHint)} ${fg(theme.text.muted)(`— ${argHint.description}`)}`,
        width: "100%", height: 1, truncate: true, selectable: false
      }))
    }
    renderer.requestRender()
  }

  const syncComposerVisualState = (): void => {
    if (deps.isClosing()) return
    const theme = deps.getTheme()
    const busy = deps.isTurnActive()
    activeComposerMode = detectComposerMode(input.plainText)
    const chromeStyle = getComposerChromeStyle(activeComposerMode, theme, { focused: !busy })
    const noOverlay = !deps.modalCoordinator.isOpen() && !deps.getResumePickerState() && !deps.getActivePickerState() && !deps.transcriptSearch.isActive()
    if (activeComposerMode === "bash") {
      promptGlyph.content = chromeStyle.promptGlyph
      promptGlyph.fg = chromeStyle.glyphColor
      inputBox.borderColor = chromeStyle.borderColor
      if (noOverlay) input.placeholder = chromeStyle.placeholder
    } else {
      const sessionBorder = resolveSessionColorBorderToken(deps.getSession()?.getSessionColor(), theme)
      promptGlyph.content = PSIONIC_GLYPHS.pointer
      promptGlyph.fg = busy ? theme.text.subtle : (sessionBorder ?? theme.text.primary)
      inputBox.borderColor = sessionBorder ?? (busy ? theme.border.subtle : theme.border.prompt)
      if (noOverlay && deps.getViewingSubagentId() === undefined) {
        input.placeholder = busy ? BUSY_COMPOSER_PLACEHOLDER : DEFAULT_COMPOSER_PLACEHOLDER
      }
    }
    deps.footerRightText.content = deps.getFooterRightText()
    syncComposerPillDecorations()
    renderer.requestRender()
  }

  const setComposerText = (nextText: string, cursorOffset?: number): void => {
    if (deps.isClosing()) return
    const needsPostCursorRefresh = cursorOffset !== undefined
    suppressUndoRecord = true
    suppressAutocompleteOnSet = needsPostCursorRefresh
    suppressPruneOnSet = true
    try {
      input.setText(nextText)
      if (cursorOffset !== undefined) input.cursorOffset = Math.max(0, Math.min(nextText.length, cursorOffset))
      else input.gotoBufferEnd()
    } finally {
      suppressPruneOnSet = false
      suppressAutocompleteOnSet = false
      suppressUndoRecord = false
    }
    pasteRegistry.pruneUnreferenced(input.plainText)
    imageRegistry.pruneUnreferenced(input.plainText)
    if (needsPostCursorRefresh && pendingHistoryText === undefined) {
      ghostController.updateInput(input.plainText, input.cursorOffset)
      refreshAutocomplete()
    }
    deps.getApprovalQueue().setComposerText(input.plainText)
    syncComposerVisualState()
  }

  const restoreHistoryRecord = (
    text: string,
    pastedContents?: ReadonlyArray<PromptHistoryPasteRef>
  ): void => {
    pasteRegistry.clear()
    imageRegistry.clear()
    if (pastedContents && pastedContents.length > 0) {
      pasteRegistry.restoreFromCacheRefs(pastedContents)
    }
    setComposerText(text)
  }

  const bindSession = (sessionId: string, resumedTexts?: ReadonlyArray<string>): void => {
    imageRegistry.setSessionId(sessionId)
    if (persistAttachments) {
      void cleanupOldImageCaches(sessionId, deps.homeDir)
    }
    if (resumedTexts && resumedTexts.length > 0) {
      const nextMinId = computeNextAttachmentIdFromTexts(resumedTexts)
      pasteRegistry.seedNextId(nextMinId)
      imageRegistry.seedNextId(nextMinId)
    }
  }

  const restoreAutoStashedDraft = (): void => {
    const autoRestored = promptStash.consumeAutoRestore()
    if (!autoRestored) return
    if (autoRestored.pastes) pasteRegistry.restoreSnapshot(autoRestored.pastes)
    if (autoRestored.images) imageRegistry.restoreSnapshot(autoRestored.images)
    setComposerText(autoRestored.text, autoRestored.cursorOffset)
    deps.pushToast({ key: "stash-auto-restore", tier: "info", message: "Restored stashed draft.", durationMs: 2_500 })
  }

  const submitCurrentComposer = (delivery: PromptDeliveryMode = "steer"): void => {
    if (deps.isClosing()) return
    if (deps.modalCoordinator.isOpen() || deps.getResumePickerState() || deps.getActivePickerState() || deps.transcriptSearch.isActive()) return
    if (deps.getPanelSelectedIndex() !== undefined) return
    const approvalQueue = deps.getApprovalQueue()
    if (
      approvalQueue.hasPending() &&
      !approvalQueue.isComposerFocusActive({
        composerFocused: renderer.currentFocusedEditor === input,
        composerText: input.plainText
      })
    ) {
      return
    }

    if (autocompleteItems.length > 0) {
      const selected = autocompleteItems[autocompleteIndex]
      if (selected && !selected.isHint) {
        const nextText = applyAutocompleteItem(input.plainText, selected)
        const nextCursor = selected.replaceStart + selected.replacement.length
        const alreadyExact =
          selected.kind !== "skill" && nextText.trim() === input.plainText.trim()
        if (selected.kind === "skill") {
          skillSelectionHistory.recordSkillSelection(
            selected.skillKey ?? selected.id ?? selected.label
          )
        }
        closeAutocomplete()
        if (selected.submitImmediately || alreadyExact) {
          const toRun = alreadyExact ? input.plainText : nextText
          promptHistory.push(toRun)
          input.clear()
          undoStack.clear()
          approvalQueue.setComposerText("")
          syncComposerVisualState()
          restoreAutoStashedDraft()
          renderer.requestRender()
          void deps.runPrompt(toRun, { delivery })
        } else {
          recordUndoForce()
          setComposerText(nextText, nextCursor)
          approvalQueue.setComposerText(nextText)
          renderer.requestRender()
        }
        return
      }
    }
    const rawValue = input.plainText
    if (rawValue.trim().length === 0) return
    closeAutocomplete()
    const isBashEscape = detectComposerMode(rawValue) === "bash"
    const pastesSnap = pasteRegistry.snapshot()
    const imagesSnap = imageRegistry.snapshot()
    const expandedPrompt = pasteRegistry.expandText(rawValue)
    const displayPrompt = pasteRegistry.expandTextForDisplay(rawValue)
    const attachedImages = imageRegistry.extractReferencedAttachments(rawValue)
    const pasteRefs = pasteRegistry.extractCacheRefs(rawValue)
    const historyDisplay = pasteRefs.length > 0 ? rawValue : expandedPrompt
    promptHistory.push(historyDisplay, {
      mode: isBashEscape ? "bash" : undefined,
      ...(pasteRefs.length > 0 ? { pastedContents: pasteRefs } : {})
    })
    savedHistoryDraftAttachments = undefined
    if (!isBashEscape && (delivery === "steer" || !deps.isTurnActive())) {
      lastSubmittedPromptSnapshot = {
        expanded: expandedPrompt,
        raw: rawValue,
        historyDisplay,
        pastes: pastesSnap,
        images: imagesSnap
      }
    } else if (isBashEscape) {
      lastSubmittedPromptSnapshot = undefined
    }
    pasteRegistry.clear(); imageRegistry.clear(); undoStack.clear(); killRing.breakAccumulation()
    input.clear()
    approvalQueue.setComposerText("")
    syncComposerVisualState()
    restoreAutoStashedDraft()
    renderer.requestRender()
    if (isBashEscape) { void deps.executeBashEscapePrompt(expandedPrompt); return }
    const queueOrDisplayText =
      deps.isTurnActive() && delivery === "queue" && pastesSnap.length > 0 ? rawValue : displayPrompt
    void deps.runPrompt(expandedPrompt, {
      displayUserText: queueOrDisplayText,
      images: attachedImages.length > 0 ? attachedImages : undefined,
      pastes: pastesSnap.length > 0 ? pastesSnap : undefined,
      delivery
    })
  }

  const canComposerHoldFocus = (): boolean => {
    if (deps.isClosing()) return false
    if (
      deps.modalCoordinator.isOpen() ||
      deps.getResumePickerState() !== undefined ||
      deps.getActivePickerState() !== undefined ||
      deps.transcriptSearch.isActive()
    ) {
      return false
    }
    if (deps.getPanelSelectedIndex() !== undefined) return false
    if (deps.getFocusedTranscriptBlockId?.() !== undefined) return false
    const approvalQueue = deps.getApprovalQueue()
    if (approvalQueue.hasPending() && approvalQueue.isPanelFocused()) return false
    return true
  }

  const applyComposerPasteEvent = (event: PasteEvent): void => {
    const decoded = new TextDecoder().decode(event.bytes)
    event.preventDefault()
    void handleComposerPaste(decoded, { pasteRegistry, imageRegistry, cwd: process.cwd() }).then((result) => {
      if (deps.isClosing()) return
      if (result.kind === "noop") {
        if (result.reason) deps.pushToast({ key: "paste-noop", tier: "info", message: result.reason, durationMs: 2_500 })
        return
      }
      recordUndoForce()
      input.insertText(result.textToInsert)
      syncComposerPillDecorations()
      if (result.kind === "image") {
        const first = result.attachments[0]
        deps.pushToast({
          key: "paste-image", tier: "success",
          message: first ? `Attached ${first.token} (${Math.max(1, Math.round(first.byteLength / 1024))} KB)` : "Attached image from clipboard"
        })
      } else if (result.kind === "files") {
        deps.pushToast({ key: "paste-files", tier: "info", message: `Attached ${result.files.length} dragged ${result.files.length === 1 ? "path" : "paths"}` })
      } else if (result.collapsed) {
        deps.pushToast({ key: "paste-collapsed", tier: "info", message: `Collapsed paste into ${result.textToInsert} (expands on submit)` })
      }
      renderer.requestRender()
    })
  }

  input.onPaste = (event: PasteEvent) => {
    applyComposerPasteEvent(event)
  }

  const onFallbackRendererPaste = (event: PasteEvent): void => {
    if (event.defaultPrevented || !canComposerHoldFocus()) return
    if (!input.focused) input.focus()
    applyComposerPasteEvent(event)
  }
  renderer.keyInput.on("paste", onFallbackRendererPaste)

  input.onContentChange = () => {
    if (deps.isClosing()) return
    if (!suppressPruneOnSet) {
      const currentText = input.plainText
      if (
        currentText.length > TRUNCATED_INPUT_CHAR_THRESHOLD &&
        !pasteRegistry.hasTokens(currentText)
      ) {
        const truncated = pasteRegistry.maybeTruncateLargeInput(currentText)
        if (truncated.truncated) {
          setComposerText(truncated.text, truncated.text.length)
          return
        }
      }
      pasteRegistry.pruneUnreferenced(currentText)
      imageRegistry.pruneUnreferenced(currentText)
    }
    const approvalQueue = deps.getApprovalQueue()
    if (!suppressUndoRecord) undoStack.recordDebounced(input.plainText, input.cursorOffset, { pasteRegistry, imageRegistry })
    if (activeComposerMode !== detectComposerMode(input.plainText)) { syncComposerVisualState(); deps.updateChrome() }
    else { syncComposerPillDecorations() }
    approvalQueue.setComposerText(input.plainText)
    if (pendingHistoryText !== undefined && input.plainText === pendingHistoryText) {
      pendingHistoryText = undefined
      closeAutocomplete()
      renderer.requestRender()
      return
    }
    approvalQueue.recordComposerKeystroke()
    pendingHistoryText = undefined
    savedHistoryDraftAttachments = undefined
    promptHistory.resetCursor()
    if (!suppressAutocompleteOnSet) {
      ghostController.updateInput(input.plainText, input.cursorOffset)
      refreshAutocomplete()
    }
    parkImeCursor()
    renderer.requestRender()
  }

  input.onSubmit = () => submitCurrentComposer("steer")
  inputBox.onMouseDown = (event) => {
    if (deps.modalCoordinator.isOpen() || deps.getResumePickerState() || deps.getActivePickerState() || deps.transcriptSearch.isActive()) {
      input.blur(); return
    }
    const approvalQueue = deps.getApprovalQueue()
    if (approvalQueue.hasPending() && approvalQueue.isPanelFocused()) {
      approvalQueue.blurApprovalPanel()
      input.focus()
      renderer.requestRender()
      return
    }
    if (deps.getFocusedTranscriptBlockId?.() !== undefined) {
      deps.clearFocusedTranscriptBlock?.()
      input.focus()
    }
    if (deps.getPanelSelectedIndex() !== undefined) {
      deps.setPanelSelectedIndex(undefined); deps.refreshAgentPanel(); input.focus()
    }
    if (event && typeof event.button === "number" && event.button !== 0) return
    queueMicrotask(() => {
      if (deps.isClosing()) return
      if (pasteRegistry.list().length > 0) {
        const res = pasteRegistry.toggleInlinePasteAtOffset(input.plainText, input.cursorOffset)
        if (res.toggled) {
          recordUndoForce()
          setComposerText(res.nextText, res.nextCursor)
          renderer.requestRender()
          return
        }
      }
      const snapped = snapOffsetOutOfPill(input.plainText, input.cursorOffset, "nearest")
      if (snapped !== input.cursorOffset) {
        input.cursorOffset = snapped
      }
      syncComposerPillDecorations()
      renderer.requestRender()
    })
  }

  const routePickerActionKey = (keyName: string): boolean => {
    if (deps.getResumePickerState()) { deps.dispatchResumePickerKey({ name: keyName }); return true }
    if (deps.getActivePickerState()) { deps.dispatchActivePickerKey({ name: keyName }); return true }
    return false
  }

  const ensureKeymapReady = (): KeymapDispatcher => {
    if (keymapDispatcherInstance) return keymapDispatcherInstance
    if (earlyRawInputHandler) {
      try { renderer.removeInputHandler(earlyRawInputHandler) } catch { /* ignore */ }
      earlyRawInputHandler = undefined
    }
    const keymapDispatcher = new KeymapDispatcher({
      renderer,
      homeDir: deps.homeDir,
      onLeaderArm: () => {
        if (!deps.isClosing()) deps.stopSpinner("Chord: ctrl+x …", deps.getTheme().text.accent)
      },
      onLeaderDisarm: () => {
        if (!deps.isClosing() && !deps.isTurnActive()) deps.stopSpinner()
      }
    })
    keymapDispatcherInstance = keymapDispatcher
    modeCleanups = [
      keymapDispatcher.mode.push("transcript", () => deps.getFocusedTranscriptBlockId?.() !== undefined),
      keymapDispatcher.mode.push("subagent", () => deps.getPanelSelectedIndex() !== undefined),
      keymapDispatcher.mode.push("approval", () => {
        const aq = deps.getApprovalQueue()
        return (
          aq.hasPending() &&
          !aq.isComposerFocusActive({
            composerFocused: renderer.currentFocusedEditor === input,
            composerText: input.plainText
          })
        )
      }),
      keymapDispatcher.mode.push("picker", () => Boolean(deps.getResumePickerState() || deps.getActivePickerState())),
      keymapDispatcher.mode.push("search", () => deps.transcriptSearch.isActive()),
      keymapDispatcher.mode.push("historySearch", () => reverseSearch.isActive()),
      keymapDispatcher.mode.push("modal", () => deps.modalCoordinator.isOpen())
    ]

    keymapDispatcher.setSlashCommandHandler((slashName) => {
      if (deps.modalCoordinator.hasBlocking()) return false
      void deps.runPrompt(`/${slashName}`)
      return true
    })

    keymapDispatcher.setFallbackHandler((command) => {
    const theme = deps.getTheme()
    const session = deps.getSession()
    const approvalQueue = deps.getApprovalQueue()
    const activeScroll = deps.getViewingSubagentId() !== undefined ? deps.subagentScrollBox : deps.scrollBox

    if (command.startsWith("approval.")) return false
    const pickerKeyMap: Record<string, string> = {
      "picker.prev": "up", "picker.next": "down", "picker.pageUp": "pageup", "picker.pageDown": "pagedown",
      "picker.first": "home", "picker.last": "end", "picker.confirm": "return", "picker.cancel": "escape"
    }
    if (pickerKeyMap[command]) return routePickerActionKey(pickerKeyMap[command]!)

    const visibleSubagents = deps.getVisibleSubagents()
    const panelSelectedIndex = deps.getPanelSelectedIndex()
    if (command === "subagent.next" && panelSelectedIndex !== undefined) {
      if (panelSelectedIndex < visibleSubagents.length) { deps.setPanelSelectedIndex(panelSelectedIndex + 1); deps.refreshAgentPanel() }
      return true
    }
    if (command === "subagent.prev" && panelSelectedIndex !== undefined) {
      if (panelSelectedIndex > 0) { deps.setPanelSelectedIndex(panelSelectedIndex - 1); deps.refreshAgentPanel() }
      else { deps.setPanelSelectedIndex(undefined); deps.refreshAgentPanel(); input.focus() }
      return true
    }
    if (command === "subagent.view" && panelSelectedIndex !== undefined) {
      if (panelSelectedIndex === 0) deps.setViewedSubagent(undefined, { keepPanelSelection: true })
      else { const target = visibleSubagents[panelSelectedIndex - 1]; if (target) deps.setViewedSubagent(target.id, { keepPanelSelection: true }) }
      return true
    }
    if (command === "subagent.exitPanel" && panelSelectedIndex !== undefined) {
      deps.setPanelSelectedIndex(undefined); deps.refreshAgentPanel(); input.focus(); return true
    }
    if (command === "subagent.stopOrDismiss" && panelSelectedIndex !== undefined && panelSelectedIndex >= 1) {
      const target = visibleSubagents[panelSelectedIndex - 1]
      if (target) {
        const isViewingTarget = target.id === deps.getViewingSubagentId()
        const outcome = session?.getSubagentRegistry().stopOrDismiss(target.id)
        if (outcome === "stopped") {
          deps.pushToast({
            key: `subagent-stop-${target.id}`,
            tier: "info",
            message: `Stopped ${target.subagentType}: ${target.purposeSummary ?? target.description}`
          })
        } else if (outcome === "dismissed") {
          if (isViewingTarget) {
            deps.setViewedSubagent(undefined, { keepPanelSelection: true })
          }
          const remaining = deps.getVisibleSubagents().length
          const nextIdx = remaining === 0 ? undefined : Math.min(panelSelectedIndex, remaining)
          deps.setPanelSelectedIndex(nextIdx)
          if (nextIdx === undefined) input.focus()
        }
        deps.refreshAgentPanel()
        return true
      }
      return false
    }

    if (command === "composer.queuePrompt") {
      submitCurrentComposer("queue")
      return true
    }
    if (command === "composer.openExternalEditor") {
      void deps.runSuspendedExternalEditor(input.plainText, { expandPasteRegistry: true }).then((res) => {
        if (deps.isClosing()) return
        if (res.ok) {
          recordUndoForce()
          setComposerText(res.text)
          deps.pushToast({ key: "external-editor", tier: "info", message: res.changed ? `Updated draft from ${res.editor}` : `Closed ${res.editor} (no changes)` })
        } else {
          deps.pushToast({ key: "external-editor-err", tier: "error", message: res.error ?? `Failed to open ${res.editor}` })
        }
        input.focus(); renderer.requestRender()
      })
      return true
    }
    if (command === "composer.stashToggle") {
      const toggled = promptStash.toggle(input.plainText, {
        cursorOffset: input.cursorOffset, pastes: pasteRegistry.snapshot(), images: imageRegistry.snapshot(), autoRestoreAfterSubmit: true
      })
      if (toggled.action === "empty") {
        deps.pushToast({ key: "stash-empty", tier: "info", message: "Nothing to stash or restore (Ctrl+S)." }); return true
      }
      recordUndoForce()
      if (toggled.action === "restored" || toggled.action === "swapped") {
        if (toggled.snapshot?.pastes) pasteRegistry.restoreSnapshot(toggled.snapshot.pastes)
        if (toggled.snapshot?.images) imageRegistry.restoreSnapshot(toggled.snapshot.images)
        setComposerText(toggled.text, toggled.snapshot?.cursorOffset)
      } else {
        pasteRegistry.clear(); imageRegistry.clear(); setComposerText(toggled.text, 0)
      }
      deps.pushToast({
        key: "stash-toggle", tier: "info",
        message: toggled.action === "stashed" ? promptStash.formatStashNotice() : toggled.action === "restored" ? "Restored stashed draft." : "Swapped composer draft with stash."
      })
      renderer.requestRender(); return true
    }
    if (command === "composer.reverseHistorySearch") {
      if (deps.getWave3Modals().openModal("history-search", { args: input.plainText })) return true
      if (reverseSearch.isActive()) reverseSearch.nextMatch()
      else reverseSearch.start(promptHistory.getAll(), input.plainText)
      deps.stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent); renderer.requestRender(); return true
    }
    if (command === "composer.undo" || command === "composer.redo") {
      const snap = { pastes: pasteRegistry.snapshot(), images: imageRegistry.snapshot() }
      const entry = command === "composer.undo" ? undoStack.undo(input.plainText, input.cursorOffset, snap) : undoStack.redo(input.plainText, input.cursorOffset, snap)
      if (!entry) return false
      if (entry.pastes) pasteRegistry.restoreSnapshot(entry.pastes)
      if (entry.images) imageRegistry.restoreSnapshot(entry.images)
      setComposerText(entry.text, entry.cursor); renderer.requestRender(); return true
    }
    if (command === "composer.killToEol" || command === "composer.killToBol" || command === "composer.killWordBackward" || command === "composer.killWordForward") {
      recordUndoForce()
      const edited =
        command === "composer.killToEol" ? killRing.killToEol(input.plainText, input.cursorOffset)
        : command === "composer.killToBol" ? killRing.killToBol(input.plainText, input.cursorOffset)
        : command === "composer.killWordBackward" ? killRing.killWordBackward(input.plainText, input.cursorOffset)
        : killRing.killWordForward(input.plainText, input.cursorOffset)
      if (edited.killedOrYanked.length > 0) { setComposerText(edited.text, edited.cursor); renderer.requestRender() }
      return true
    }
    if (command === "composer.yank" || command === "composer.yankPop") {
      const res = command === "composer.yank" ? killRing.yank(input.plainText, input.cursorOffset) : killRing.yankPop(input.plainText, input.cursorOffset)
      if (!res) return false
      recordUndoForce(); setComposerText(res.text, res.cursor); renderer.requestRender(); return true
    }
    if (command === "composer.pasteImage") {
      void imageRegistry.pasteFromClipboard().then((res) => {
        if (deps.isClosing()) return
        if (res.ok) {
          recordUndoForce()
          const prefix = input.plainText.length > 0 && !input.plainText.endsWith(" ") ? " " : ""
          input.insertText(`${prefix}${res.attachment.token} `)
          syncComposerPillDecorations()
          deps.pushToast({ key: "paste-image", tier: "success", message: `Attached ${res.attachment.token} (${Math.max(1, Math.round(res.attachment.byteLength / 1024))} KB)` })
        } else {
          deps.pushToast({ key: "paste-image-err", tier: "info", message: res.reason })
        }
        renderer.requestRender()
      })
      return true
    }

    if (command === "global.cyclePrimaryModel") {
      if (!session) return false
      const cycled = session.cyclePrimaryModel()
      const displayName = formatModelDisplayName({
        model: cycled.next.id,
        provider: cycled.next.provider
      })
      if (cycled.changed) {
        saveStoredPreferences({
          model: cycled.next.endpoint.model,
          provider: cycled.next.endpoint.provider,
          baseUrl: cycled.next.endpoint.baseUrl
        })
        session.prewarmPrefix()
        deps.pushToast({
          key: "primary-model-cycle",
          tier: "info",
          dedupeMode: "replace",
          message: `Primary model: ${displayName} (${cycled.index + 1}/${cycled.total})`
        })
      } else {
        deps.pushToast({
          key: "primary-model-cycle",
          tier: "info",
          dedupeMode: "replace",
          message: cloudCapabilities.cloudEnabled
            ? `Primary model: ${displayName} (run /login to cycle Neon & Carbon)`
            : `Primary model: ${displayName} (only 1 local model running)`
        })
      }
      deps.updateChrome()
      return true
    }
    if (command === "global.cyclePermissionMode") {
      if (!session) return false
      const next = nextPermissionMode(session.getPermissionMode())
      session.setPermissionMode(next)
      deps.pushToast({ key: "perm-mode", tier: next === "bypassPermissions" ? "warning" : "info", message: `Permission mode: ${formatPermissionModeLabel(next)}` })
      deps.updateChrome(); return true
    }
    if (command === "global.toggleThinking") {
      const hadTranscriptFocus = deps.getFocusedTranscriptBlockId?.() !== undefined
      const verbose = deps.toggleVerboseTranscript()
      if (hadTranscriptFocus && deps.getFocusedTranscriptBlockId?.() === undefined) {
        input.focus()
      }
      deps.pushToast({
        key: "verbose-toggle", tier: "info", dedupeMode: "replace",
        message: verbose ? "Verbose transcript ON (Ctrl+O to collapse)" : "Compact transcript mode (Ctrl+O to expand)"
      })
      return true
    }
    if (command === "global.backgroundTask") {
      if (!session || !session.hasForegroundTask()) return false
      void session.promoteForegroundTask().then((promoted) => {
        if (deps.isClosing()) return
        deps.pushToast({
          key: promoted ? "bg-task" : "bg-task-none", tier: "info",
          message: promoted ? `Backgrounded ${promoted.kind} (${promoted.taskId}) — run /tasks to inspect.` : "No foreground bash or subagent task to background."
        })
        deps.updateChrome()
      })
      return true
    }
    if (command === "global.clear") {
      if (deps.isTurnActive()) return false
      closeAutocomplete(); void deps.runPrompt("/clear"); return true
    }
    if (command === "global.scrollUp" || command === "transcript.pageUp") {
      activeScroll.scrollBy(-PAGE_SCROLL_LINES)
      if (activeScroll === deps.scrollBox) deps.checkTranscriptScrollVirtualization()
      renderer.requestRender(); return true
    }
    if (command === "global.scrollDown" || command === "transcript.pageDown") {
      activeScroll.scrollBy(PAGE_SCROLL_LINES)
      if (activeScroll === deps.scrollBox) deps.checkTranscriptScrollVirtualization()
      renderer.requestRender(); return true
    }
    if (command === "transcript.jumpBottom") { deps.jumpTranscriptToBottom(); return true }
    if (command === "transcript.focusNextBlock") {
      const blockId = deps.focusNextTranscriptBlock?.()
      if (blockId !== undefined) {
        closeAutocomplete()
        input.blur()
        renderer.requestRender()
        return true
      }
      return false
    }
    if (command === "transcript.focusPrevBlock") {
      const blockId = deps.focusPrevTranscriptBlock?.()
      if (blockId !== undefined) {
        closeAutocomplete()
        input.blur()
        renderer.requestRender()
        return true
      }
      return false
    }
    if (command === "transcript.toggleFocusedBlock") {
      const nextMode = deps.toggleFocusedTranscriptBlock?.()
      if (nextMode !== undefined) {
        renderer.requestRender()
        return true
      }
      return false
    }
    if (command === "transcript.exitFocus") {
      deps.clearFocusedTranscriptBlock?.()
      input.focus()
      renderer.requestRender()
      return true
    }
    if (command === "global.transcriptSearch") { deps.openTranscriptSearch(""); return true }
    if (command === "global.openModelPicker") { if (!deps.getWave3Modals().openModal("model")) deps.openModelPicker(); return true }
    if (command === "global.openThemePicker") { deps.openThemePicker(); return true }
    if (command === "global.openConfigPicker") { if (!deps.getWave3Modals().openModal("config")) deps.openConfigPicker(); return true }
    if (command === "global.openMcpPicker") { if (!deps.getWave3Modals().openModal("mcp")) deps.openMcpPicker(); return true }
    if (command === "global.openPluginsControlCenter") { deps.getWave3Modals().openModal("plugins"); return true }
    if (command === "global.openGlobalSearch") { deps.getWave3Modals().openModal("search", { args: input.plainText }); return true }
    if (command === "global.openRewind") { deps.openRewindModal(); return true }
    if (command === "global.toggleTodoOverlay") { deps.toggleTodoOverlay?.(); return true }
    if (command === "global.suspend") { void deps.suspendToShell(); return true }
    if (command === "global.cancelOrBack") {
      if (autocompleteItems.length > 0 && deps.getPanelSelectedIndex() === undefined) { closeAutocomplete(); return true }
      const abort = deps.getActiveAbort()
      if (deps.isTurnActive() && abort) {
        deps.onCancelPendingSteers?.()
        approvalQueue.denyAllPending("Interrupted by user")
        abort.abort()
        return true
      }
      if (deps.getViewingSubagentId() !== undefined) { deps.setViewedSubagent(undefined); return true }
      return false
    }
    if (command === "global.interruptOrExit") {
      const selectedText = renderer.hasSelection ? (renderer.getSelection()?.getSelectedText() ?? "") : ""
      const outcome = handleSelectionAwareCtrlC({
        hasSelection: renderer.hasSelection, selectedText,
        clearSelection: () => { deps.clearLastAutoCopiedSelection(); renderer.clearSelection() },
        onCopied: (res, text) => deps.pushToast({
          key: "clipboard-copy", tier: "info", dedupeMode: "replace",
          message: res.ok ? `Copied selection (${text.length} ${text.length === 1 ? "char" : "chars"})` : "Selection cleared"
        }),
        isTurnActive: deps.isTurnActive() && deps.getActiveAbort() !== undefined,
        onAbortTurn: () => {
          deps.onCancelPendingSteers?.()
          approvalQueue.denyAllPending("Interrupted by user"); deps.getActiveAbort()?.abort()
          deps.stopSpinner("Interrupted. Press Ctrl+C again to exit.", theme.feedback.warning)
        },
        composerText: input.plainText,
        onClearComposer: () => {
          input.clear(); pasteRegistry.clear(); imageRegistry.clear(); approvalQueue.setComposerText("")
          syncComposerVisualState(); deps.stopSpinner("Cleared input. Press Ctrl+C again to exit.", theme.feedback.warning)
        },
        lastCtrlCAt,
        onWarnExit: () => deps.stopSpinner("Press Ctrl+C again to exit Psionic Code.", theme.feedback.warning),
        onExit: () => { void deps.finishAndExit() }
      })
      lastCtrlCAt = outcome.lastCtrlCAt
      return true
    }
    return false
  })

  if (deps.watchKeybindings !== false) {
    keymapDispatcher.startWatching((r) => {
      if (deps.isClosing()) return
      deps.pushToast(
        r.warnings.length > 0
          ? { key: "keymap-reload", tier: "warning", message: `Reloaded keybindings with ${r.warnings.length} warning(s): ${r.warnings[0]?.message ?? ""}` }
          : { key: "keymap-reload", tier: "info", message: `Reloaded keybindings (${r.bindingCount} bindings).` }
      )
    })
  }

  offKeyBefore = keymapDispatcher.intercept("key", (ctx) => {
    const key = ctx.event
    const theme = deps.getTheme()
    const approvalQueue = deps.getApprovalQueue()

    if (deps.modalCoordinator.isOpen()) {
      deps.modalCoordinator.dispatchKey({
        name: key.name, sequence: key.sequence, ctrl: key.ctrl, meta: key.meta, shift: key.shift, raw: key.raw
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

    if (reverseSearch.isActive()) {
      if (key.name === "escape" || (key.ctrl && key.name === "c")) {
        setComposerText(reverseSearch.cancel())
        deps.stopSpinner("Reverse search cancelled.", theme.text.muted)
      } else if (key.ctrl && key.name === "r") {
        reverseSearch.nextMatch()
        deps.stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
      } else if (key.ctrl && key.name === "s") {
        reverseSearch.prevMatch()
        deps.stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
      } else if (key.name === "return" || key.name === "kpenter") {
        setComposerText(reverseSearch.accept())
        deps.stopSpinner()
        renderer.requestRender()
      } else if (key.name === "backspace" || key.name === "delete") {
        reverseSearch.backspace()
        deps.stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
      } else if (!key.ctrl && !key.meta && key.sequence && key.sequence.length === 1 && key.sequence >= " ") {
        reverseSearch.appendChar(key.sequence)
        deps.stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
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

      // Explicit `Alt+A` focus toggle between composer and approval panel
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
      if (key.ctrl && !key.meta && !key.shift && key.name === "d" && input.plainText.length === 0 && !deps.isTurnActive() && !approvalQueue.hasPending()) {
        ctx.consume(); void deps.finishAndExit(); return
      }
      if (key.ctrl && key.shift && !key.meta && key.name === "p") {
        ctx.consume(); deps.getWave3Modals().openModal("search", { args: input.plainText }); return
      }
      if (!key.ctrl && !key.meta && key.sequence === "?" && input.plainText.length === 0 && autocompleteItems.length === 0) {
        ctx.consume(); deps.getWave3Modals().openModal("shortcuts"); return
      }
      if (autocompleteItems.length === 0 && !key.ctrl && !key.meta && (key.name === "tab" || key.name === "right") && input.cursorOffset === input.plainText.length) {
        const accepted = ghostController.accept(key.name === "tab" ? "tab" : "right", input.plainText, input.cursorOffset)
        if (accepted && accepted.accepted) {
          ctx.consume(); setComposerText(accepted.nextText, accepted.cursorOffset); parkImeCursor(); renderer.requestRender(); return
        }
      }
      // Explicit `Tab` handoff from focused composer to pending approval panel (when no autocomplete or ghost consumed Tab)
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

    if (!input.focused && canComposerHoldFocus()) {
      const isComposerFocusKey =
        (!key.ctrl && !key.meta && Boolean(key.sequence) && key.sequence.length >= 1 && key.sequence >= " ") ||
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

    if (currentMode === "composer" && autocompleteItems.length > 0 && panelSelectedIndex === undefined) {
      if (key.name === "down" || key.name === "up") {
        ctx.consume()
        autocompleteUserNavigated = true
        autocompleteIndex = key.name === "down"
          ? (autocompleteIndex + 1) % autocompleteItems.length
          : (autocompleteIndex - 1 + autocompleteItems.length) % autocompleteItems.length
        renderAutocompletePopup(renderer, autocompleteBox, theme, autocompleteItems, autocompleteIndex)
        renderer.requestRender(); return
      }
      if (key.name === "tab") {
        ctx.consume()
        const lcp = applyAutocompleteTabLcp(input.plainText, autocompleteItems, autocompleteIndex)
        if (lcp.applied) {
          recordUndoForce()
          if (lcp.exactItem?.kind === "skill") {
            skillSelectionHistory.recordSkillSelection(
              lcp.exactItem.skillKey ?? lcp.exactItem.id ?? lcp.exactItem.label
            )
          }
          if (lcp.lcpExpanded || lcp.exactItem?.kind === "directory") { setComposerText(lcp.text, lcp.cursor); refreshAutocomplete() }
          else { closeAutocomplete(); setComposerText(lcp.text, lcp.cursor) }
          renderer.requestRender()
        }
        return
      }
      if (key.name === "escape") { ctx.consume(); closeAutocomplete(); return }
    }

    if (currentMode === "composer" && (key.name === "return" || key.name === "kpenter") && !key.shift && !key.ctrl && !key.meta) {
      const cont = applyBackslashEnterContinuation(input.plainText, input.cursorOffset)
      if (cont.applied) { ctx.consume(); recordUndoForce(); setComposerText(cont.text, cont.cursor); renderer.requestRender(); return }
    }

    if (currentMode === "composer" && !key.ctrl && !key.meta) {
      if (key.name === "backspace") {
        const res = deletePillBackward(input.plainText, input.cursorOffset)
        if (res.deletedPill) { ctx.consume(); recordUndoForce(); setComposerText(res.text, res.cursor); renderer.requestRender(); return }
      } else if (key.name === "delete") {
        const res = deletePillForward(input.plainText, input.cursorOffset)
        if (res.deletedPill) { ctx.consume(); recordUndoForce(); setComposerText(res.text, res.cursor); renderer.requestRender(); return }
      } else if (key.name === "left" || key.name === "right") {
        const dir = key.name === "left" ? "left" : "right"
        const targetOffset = dir === "left" ? input.cursorOffset - 1 : input.cursorOffset + 1
        if (findPillAtOffset(input.plainText, targetOffset)) {
          ctx.consume()
          input.cursorOffset = snapCursorOutOfPills(input.plainText, targetOffset, dir)
          syncComposerPillDecorations()
          renderer.requestRender(); return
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
      deps.getViewingSubagentId() === undefined
    ) {
      if (doubleEscDetector.recordEscape(nowFn())) { ctx.consume(); deps.openRewindModal(); return }
    } else if (key.name !== "escape") {
      doubleEscDetector.reset()
    }

    if (currentMode === "composer") {
      const kr = dispatchComposerKillRingKey(killRing, input.plainText, input.cursorOffset, {
        name: key.name, ctrl: key.ctrl, meta: key.meta, shift: key.shift
      })
      if (kr.handled && kr.action !== "yank" && kr.action !== "yankPop") {
        ctx.consume()
        if (kr.text !== input.plainText || kr.cursor !== input.cursorOffset) {
          recordUndoForce(); setComposerText(kr.text, kr.cursor); renderer.requestRender()
        }
        return
      }
    }

    const isKillOrYank =
      (key.ctrl && (key.name === "k" || key.name === "u" || key.name === "w" || key.name === "y")) ||
      (key.meta && (key.name === "y" || key.name === "d" || key.name === "backspace"))
    if (!isKillOrYank) killRing.breakAccumulation()

    // Readline history & queued-prompt browsing on Up / Ctrl+P (first row) & Down / Ctrl+N (last row)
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
              pasteRegistry.restoreSnapshot(popped.pastes)
            }
            if (popped.images && popped.images.length > 0) {
              imageRegistry.restoreSnapshot(popped.images.map((img, i) => {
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
              }))
            }
            pendingHistoryText = restoredText; setComposerText(restoredText); approvalQueue.setComposerText(restoredText)
            closeAutocomplete(); deps.refreshPromptQueueBar(); renderer.requestRender(); return
          }
        }
        const wasBrowsing = promptHistory.isBrowsing()
        const prevRecord = promptHistory.previousRecord(input.plainText)
        if (prevRecord !== undefined) {
          ctx.consume()
          if (!wasBrowsing) {
            savedHistoryDraftAttachments = {
              pastes: pasteRegistry.snapshot(),
              images: imageRegistry.snapshot()
            }
          }
          pasteRegistry.clear()
          imageRegistry.clear()
          if (prevRecord.pastedContents && prevRecord.pastedContents.length > 0) {
            pasteRegistry.restoreFromCacheRefs(prevRecord.pastedContents)
          }
          pendingHistoryText = prevRecord.display
          setComposerText(prevRecord.display)
          closeAutocomplete()
          renderer.requestRender()
          return
        }
      } else if (isHistoryDown && isComposerAtLastVisualRow(input)) {
        if (promptHistory.isBrowsing()) {
          const nextEntry = promptHistory.nextRecord()
          if (nextEntry !== undefined) {
            ctx.consume()
            if (typeof nextEntry === "string") {
              pasteRegistry.clear()
              imageRegistry.clear()
              if (savedHistoryDraftAttachments) {
                pasteRegistry.restoreSnapshot(savedHistoryDraftAttachments.pastes)
                imageRegistry.restoreSnapshot(savedHistoryDraftAttachments.images)
                savedHistoryDraftAttachments = undefined
              }
              pendingHistoryText = nextEntry
              setComposerText(nextEntry)
            } else {
              pasteRegistry.clear()
              imageRegistry.clear()
              if (nextEntry.pastedContents && nextEntry.pastedContents.length > 0) {
                pasteRegistry.restoreFromCacheRefs(nextEntry.pastedContents)
              }
              pendingHistoryText = nextEntry.display
              setComposerText(nextEntry.display)
            }
            closeAutocomplete()
            renderer.requestRender()
            return
          }
        }
        const visibleSubagents = deps.getVisibleSubagents()
        if (key.name === "down" && visibleSubagents.length > 0) {
          ctx.consume(); input.blur(); deps.setPanelSelectedIndex(deps.getViewingSubagentId() === undefined ? 1 : 0); deps.refreshAgentPanel(); return
        }
      }
    }
  })

  offKeyAfter = keymapDispatcher.intercept("key:after", (ctx) => {
    if (ctx.handled || ctx.reason === "intercept-consumed" || ctx.reason === "sequence-pending") return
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
      if (!key.ctrl && !key.meta && key.sequence && key.sequence.length === 1 && key.sequence >= " ") {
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
      navKey === "left" || navKey === "right" || navKey === "up" || navKey === "down" ||
      navKey === "home" || navKey === "end"
    ) {
      queueMicrotask(() => {
        if (deps.isClosing()) return
        const snapped = snapOffsetOutOfPill(input.plainText, input.cursorOffset, "nearest")
        if (snapped !== input.cursorOffset) {
          input.cursorOffset = snapped
        }
        syncComposerPillDecorations()
        renderer.requestRender()
      })
    }
  })

    return keymapDispatcher
  }

  if (deps.deferKeymapInit) {
    earlyRawInputHandler = () => {
      ensureKeymapReady()
      return false
    }
    try { renderer.prependInputHandler(earlyRawInputHandler) } catch { /* ignore */ }
  } else {
    ensureKeymapReady()
  }

  return {
    pasteRegistry, imageRegistry, promptHistory, workspaceFileIndex, skillSelectionHistory,
    get keymapDispatcher(): KeymapDispatcher {
      return ensureKeymapReady()
    },
    ensureKeymapReady,
    ghostController,
    getActiveComposerMode: () => activeComposerMode,
    getLastSubmittedPromptSnapshot: () => lastSubmittedPromptSnapshot,
    clearLastSubmittedPromptSnapshot: () => { lastSubmittedPromptSnapshot = undefined },
    restorePreTtftSnapshot: () => {
      if (!lastSubmittedPromptSnapshot || input.plainText.trim().length > 0) return false
      promptHistory.removeLastIfMatches(lastSubmittedPromptSnapshot.historyDisplay)
      pasteRegistry.restoreSnapshot(lastSubmittedPromptSnapshot.pastes)
      imageRegistry.restoreSnapshot(lastSubmittedPromptSnapshot.images)
      setComposerText(lastSubmittedPromptSnapshot.raw)
      lastSubmittedPromptSnapshot = undefined
      return true
    },
    setComposerText, restoreHistoryRecord, bindSession, syncComposerVisualState, closeAutocomplete, refreshAutocomplete, parkImeCursor,
    dispose: () => {
      pillSyntaxStyle?.destroy()
      pillSyntaxStyle = undefined
      renderer.keyInput.off("paste", onFallbackRendererPaste)
      if (earlyRawInputHandler) {
        try { renderer.removeInputHandler(earlyRawInputHandler) } catch { /* ignore */ }
        earlyRawInputHandler = undefined
      }
      offKeyAfter?.()
      offKeyBefore?.()
      for (const cleanup of modeCleanups.reverse()) cleanup()
      keymapDispatcherInstance?.dispose()
    }
  }
}
