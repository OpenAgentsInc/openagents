/**
 * External `$EDITOR` handoff (`Ctrl+G`), 10-slot Emacs kill-ring (`ComposerKillRing`),
 * auto-restoring draft stash (`PromptStash`), debounced undo/redo (`ComposerUndoStack`),
 * and incremental `Ctrl+R` reverse history search (`ReverseHistorySearch`).
 */
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { ComposerImageAttachment, ImageAttachmentRegistry } from "./imageAndDragPaste.ts"
import {
  snapOffsetOutOfPill,
  type PasteRegistry,
  type StoredPasteEntry
} from "./pillsAndPasteRegistry.ts"

// ============================================================================
// 3. External `$EDITOR` Handoff (`Ctrl+G`) with GUI `-w`/`--wait` & Pill Round-Trip
// ============================================================================

export type ExternalEditorRunner = (
  editorCmd: string,
  filePath: string
) => { readonly exitCode: number; readonly error?: string | undefined }

export interface ExternalEditorResult {
  readonly ok: boolean
  readonly text: string
  readonly changed: boolean
  readonly editor: string
  readonly error?: string | undefined
}

const GUI_EDITOR_WAIT_FLAGS: Readonly<Record<string, "-w" | "--wait">> = {
  code: "-w",
  "code-insiders": "-w",
  cursor: "-w",
  codium: "-w",
  vscodium: "-w",
  windsurf: "-w",
  mate: "-w",
  bbedit: "-w",
  subl: "--wait",
  sublime_text: "--wait",
  zed: "--wait",
  atom: "--wait",
  fleet: "--wait",
  nova: "--wait"
}

function splitEditorCommand(editorCmd: string): Array<string> {
  const parts: Array<string> = []
  let current = ""
  let quote: "'" | '"' | null = null
  for (let i = 0; i < editorCmd.length; i += 1) {
    const ch = editorCmd[i]!
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        parts.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) parts.push(current)
  return parts
}

/**
 * Automatically injects `-w` or `--wait` for known GUI editors (VS Code, Cursor,
 * Sublime, Zed, Windsurf, Atom, etc.) unless a wait flag is already specified.
 * Leaves terminal editors (`vi`, `vim`, `nvim`, `nano`, `emacs`, `hx`, etc.) unchanged.
 */
export function normalizeExternalEditorCommand(editorCmd: string): string {
  const trimmed = editorCmd.trim()
  if (trimmed.length === 0) return trimmed
  const parts = splitEditorCommand(trimmed)
  const bin = parts[0]
  if (!bin) return trimmed
  const baseName = path
    .basename(bin)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|sh)$/i, "")
  const waitFlag = GUI_EDITOR_WAIT_FLAGS[baseName]
  if (!waitFlag) return trimmed
  const args = parts.slice(1)
  if (args.includes("-w") || args.includes("--wait")) {
    return trimmed
  }
  return `${trimmed} ${waitFlag}`
}

export function resolveExternalEditorCommand(
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  const raw = (env.VISUAL ?? env.EDITOR ?? "").trim()
  if (raw.length > 0) return normalizeExternalEditorCommand(raw)
  return process.platform === "win32" ? "notepad" : "vi"
}

function defaultExternalEditorRunner(
  editorCmd: string,
  filePath: string
): { readonly exitCode: number; readonly error?: string | undefined } {
  const parts = splitEditorCommand(editorCmd)
  const bin = parts[0] ?? "vi"
  const args = [...parts.slice(1), filePath]
  const res = spawnSync(bin, args, { stdio: "inherit" })
  if (res.error) {
    return { exitCode: 1, error: res.error.message }
  }
  return { exitCode: res.status ?? 0 }
}

function recollapseUnchangedPastes(
  editedText: string,
  usedEntries: ReadonlyArray<StoredPasteEntry>
): string {
  if (usedEntries.length === 0) return editedText
  // Replace longest paste bodies first to avoid partial substring collisions
  const sorted = [...usedEntries].sort((a, b) => b.content.length - a.content.length)
  let result = editedText
  for (const entry of sorted) {
    if (entry.content.length === 0) continue
    if (result.includes(entry.content)) {
      result = result.split(entry.content).join(entry.token)
    }
  }
  return result
}

export function openInExternalEditor(
  initialText: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly tmpDir?: string | undefined
    readonly runner?: ExternalEditorRunner | undefined
    readonly pasteRegistry?: PasteRegistry | undefined
    readonly onBeforeSpawn?: (() => void) | undefined
    readonly onAfterSpawn?: (() => void) | undefined
  } = {}
): ExternalEditorResult {
  const editor = resolveExternalEditorCommand(options.env)
  const tmpRoot = options.tmpDir ?? os.tmpdir()
  const tmpFile = path.join(
    tmpRoot,
    `psionic-draft-${crypto.randomBytes(6).toString("hex")}.md`
  )
  const expandedPayload = options.pasteRegistry
    ? options.pasteRegistry.expandTextWithMap(initialText, { nonceFence: false })
    : { expanded: initialText, usedEntries: [] }
  const textWritten = expandedPayload.expanded

  try {
    fs.writeFileSync(tmpFile, textWritten, { encoding: "utf8", mode: 0o600 })
    const run = options.runner ?? defaultExternalEditorRunner
    options.onBeforeSpawn?.()
    let outcome: { readonly exitCode: number; readonly error?: string | undefined }
    try {
      outcome = run(editor, tmpFile)
    } finally {
      options.onAfterSpawn?.()
    }
    if (outcome.exitCode !== 0 || outcome.error) {
      return {
        ok: false,
        text: initialText,
        changed: false,
        editor,
        error: outcome.error ?? `Editor '${editor}' exited with status ${outcome.exitCode}.`
      }
    }
    const edited = fs.existsSync(tmpFile) ? fs.readFileSync(tmpFile, "utf8") : textWritten
    const trimmedTrailingNewline =
      edited.endsWith("\n") && !textWritten.endsWith("\n") ? edited.slice(0, -1) : edited
    const finalText = options.pasteRegistry
      ? recollapseUnchangedPastes(trimmedTrailingNewline, expandedPayload.usedEntries)
      : trimmedTrailingNewline
    return {
      ok: true,
      text: finalText,
      changed: finalText !== initialText,
      editor
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      text: initialText,
      changed: false,
      editor,
      error: `Failed to open external editor '${editor}': ${detail}`
    }
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
    } catch {
      // ignore temp cleanup failure
    }
  }
}

// ============================================================================
// 4. 10-Slot Emacs Kill-Ring (`ComposerKillRing`: `Ctrl+Y` Yank / `Alt+Y` Yank-Pop)
// ============================================================================

export const MAX_KILL_RING_SLOTS = 10

export interface KillRingEditResult {
  readonly text: string
  readonly cursor: number
  readonly killedOrYanked: string
}

export class ComposerKillRing {
  private readonly slots: Array<string> = []
  private readonly maxSlots: number
  private lastActionWasKill = false
  private lastYankSpan?:
    | { readonly start: number; readonly end: number; readonly slotIndex: number }
    | undefined

  constructor(maxSlots: number = MAX_KILL_RING_SLOTS) {
    this.maxSlots = Math.max(1, maxSlots)
  }

  get size(): number {
    return this.slots.length
  }

  list(): ReadonlyArray<string> {
    return [...this.slots]
  }

  peek(index: number = 0): string | undefined {
    return this.slots[index]
  }

  /**
   * Call on any non-kill/non-yank composer keystroke so subsequent kills start
   * a fresh ring slot and `Alt+Y` yank-pop is no longer active.
   */
  breakAccumulation(): void {
    this.lastActionWasKill = false
    this.lastYankSpan = undefined
  }

  kill(
    killedText: string,
    direction: "append" | "prepend" = "append",
    options?: { readonly accumulate?: boolean | undefined }
  ): void {
    if (killedText.length === 0) return
    this.lastYankSpan = undefined
    const shouldAccumulate = options?.accumulate ?? this.lastActionWasKill
    if (shouldAccumulate && this.slots.length > 0) {
      const current = this.slots[0]!
      this.slots[0] = direction === "prepend" ? `${killedText}${current}` : `${current}${killedText}`
    } else {
      this.slots.unshift(killedText)
      if (this.slots.length > this.maxSlots) {
        this.slots.length = this.maxSlots
      }
    }
    this.lastActionWasKill = true
  }

  /** `Ctrl+K`: kill from cursor to end of current logical line (or the `\n` if already at EOL). */
  killToEol(bufferText: string, cursor: number): KillRingEditResult {
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    if (pos >= bufferText.length) {
      return { text: bufferText, cursor: pos, killedOrYanked: "" }
    }
    const nl = bufferText.indexOf("\n", pos)
    const end = nl === -1 ? bufferText.length : nl === pos ? pos + 1 : nl
    const killed = bufferText.slice(pos, end)
    this.kill(killed, "append")
    return {
      text: `${bufferText.slice(0, pos)}${bufferText.slice(end)}`,
      cursor: pos,
      killedOrYanked: killed
    }
  }

  /** `Ctrl+U`: kill from start of current logical line back to cursor. */
  killToBol(bufferText: string, cursor: number): KillRingEditResult {
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    if (pos <= 0) {
      return { text: bufferText, cursor: 0, killedOrYanked: "" }
    }
    const prevNl = bufferText.lastIndexOf("\n", pos - 1)
    const start = prevNl === -1 ? 0 : prevNl + 1 === pos ? prevNl : prevNl + 1
    const killed = bufferText.slice(start, pos)
    this.kill(killed, "prepend")
    return {
      text: `${bufferText.slice(0, start)}${bufferText.slice(pos)}`,
      cursor: start,
      killedOrYanked: killed
    }
  }

  /** `Ctrl+W` / `Alt+Backspace`: kill previous word backwards from cursor (atomic over pills). */
  killWordBackward(bufferText: string, cursor: number): KillRingEditResult {
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    if (pos <= 0) return { text: bufferText, cursor: 0, killedOrYanked: "" }
    let start = pos
    while (start > 0 && /\s/.test(bufferText[start - 1]!)) start -= 1
    while (start > 0 && !/\s/.test(bufferText[start - 1]!)) start -= 1
    start = snapOffsetOutOfPill(bufferText, start, "start")
    const killed = bufferText.slice(start, pos)
    this.kill(killed, "prepend")
    return {
      text: `${bufferText.slice(0, start)}${bufferText.slice(pos)}`,
      cursor: start,
      killedOrYanked: killed
    }
  }

  /** `Alt+D`: kill next word forward from cursor (atomic over pills). */
  killWordForward(bufferText: string, cursor: number): KillRingEditResult {
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    if (pos >= bufferText.length) return { text: bufferText, cursor: pos, killedOrYanked: "" }
    let end = pos
    while (end < bufferText.length && /\s/.test(bufferText[end]!)) end += 1
    while (end < bufferText.length && !/\s/.test(bufferText[end]!)) end += 1
    end = snapOffsetOutOfPill(bufferText, end, "end")
    const killed = bufferText.slice(pos, end)
    this.kill(killed, "append")
    return {
      text: `${bufferText.slice(0, pos)}${bufferText.slice(end)}`,
      cursor: pos,
      killedOrYanked: killed
    }
  }

  /** `Ctrl+Y`: yank most recently killed text at `cursor`. */
  yank(bufferText: string, cursor: number): KillRingEditResult | undefined {
    if (this.slots.length === 0) return undefined
    const yanked = this.slots[0]!
    const pos = Math.max(0, Math.min(bufferText.length, cursor))
    const nextText = `${bufferText.slice(0, pos)}${yanked}${bufferText.slice(pos)}`
    const nextCursor = pos + yanked.length
    this.lastActionWasKill = false
    this.lastYankSpan = { start: pos, end: nextCursor, slotIndex: 0 }
    return { text: nextText, cursor: nextCursor, killedOrYanked: yanked }
  }

  /**
   * `Alt+Y` (`Meta+Y`): immediately following `yank()` or `yankPop()`, replaces
   * the just-yanked span in-place with the next older kill-ring entry (wrapping).
   */
  yankPop(bufferText: string, cursor: number): KillRingEditResult | undefined {
    if (!this.lastYankSpan || this.slots.length === 0) return undefined
    const { start, end, slotIndex } = this.lastYankSpan
    if (cursor !== end || start < 0 || end > bufferText.length) {
      this.lastYankSpan = undefined
      return undefined
    }
    const nextSlotIdx = (slotIndex + 1) % this.slots.length
    const replacement = this.slots[nextSlotIdx]!
    const nextText = `${bufferText.slice(0, start)}${replacement}${bufferText.slice(end)}`
    const nextCursor = start + replacement.length
    this.lastActionWasKill = false
    this.lastYankSpan = { start, end: nextCursor, slotIndex: nextSlotIdx }
    return { text: nextText, cursor: nextCursor, killedOrYanked: replacement }
  }

  clear(): void {
    this.slots.length = 0
    this.lastActionWasKill = false
    this.lastYankSpan = undefined
  }
}

// ============================================================================
// 5. Auto-Restoring Draft Stash (`PromptStash`, `Ctrl+S`)
// ============================================================================

export interface StashedDraftSnapshot {
  readonly text: string
  readonly cursorOffset?: number | undefined
  readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
  readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
  readonly autoRestoreAfterSubmit?: boolean | undefined
}

export type PromptStashToggleResult =
  | { readonly action: "empty"; readonly text: string }
  | { readonly action: "stashed"; readonly text: string; readonly stashed: string }
  | { readonly action: "restored"; readonly text: string; readonly snapshot?: StashedDraftSnapshot | undefined }
  | {
      readonly action: "swapped"
      readonly text: string
      readonly stashed: string
      readonly snapshot?: StashedDraftSnapshot | undefined
    }

export class PromptStash {
  private stashedDraft: string | undefined
  private stashedSnapshot: StashedDraftSnapshot | undefined

  hasStash(): boolean {
    return this.stashedDraft !== undefined && this.stashedDraft.length > 0
  }

  peek(): string | undefined {
    return this.stashedDraft
  }

  peekSnapshot(): StashedDraftSnapshot | undefined {
    return this.stashedSnapshot
  }

  formatStashNotice(): string {
    if (!this.hasStash()) return ""
    return "› Stashed (auto-restores after submit)"
  }

  stash(draft: string): boolean {
    if (draft.trim().length === 0) return false
    this.stashedDraft = draft
    this.stashedSnapshot = { text: draft, autoRestoreAfterSubmit: true }
    return true
  }

  stashSnapshot(snapshot: StashedDraftSnapshot): boolean {
    const hasContent =
      snapshot.text.trim().length > 0 || (snapshot.images !== undefined && snapshot.images.length > 0)
    if (!hasContent) return false
    this.stashedDraft = snapshot.text
    this.stashedSnapshot = {
      ...snapshot,
      autoRestoreAfterSubmit: snapshot.autoRestoreAfterSubmit ?? true
    }
    return true
  }

  pop(): string | undefined {
    const value = this.stashedDraft
    this.stashedDraft = undefined
    this.stashedSnapshot = undefined
    return value
  }

  popSnapshot(): StashedDraftSnapshot | undefined {
    const snap = this.stashedSnapshot
    this.stashedDraft = undefined
    this.stashedSnapshot = undefined
    return snap
  }

  /**
   * Called after submitting the next prompt/command: if a stashed draft has
   * `autoRestoreAfterSubmit !== false`, pops and returns it for immediate restore
   * into the composer (including cursor offset, paste pills, and image attachments).
   */
  consumeAutoRestore(): StashedDraftSnapshot | undefined {
    if (!this.stashedSnapshot) return undefined
    if (this.stashedSnapshot.autoRestoreAfterSubmit === false) return undefined
    return this.popSnapshot()
  }

  toggle(currentDraft: string, currentMetadata?: Omit<StashedDraftSnapshot, "text">): PromptStashToggleResult {
    const hasCurrent =
      currentDraft.trim().length > 0 ||
      (currentMetadata?.images !== undefined && currentMetadata.images.length > 0)
    const existing = this.stashedDraft
    const existingSnap = this.stashedSnapshot
    const hasRichMetadata = currentMetadata !== undefined

    if (!hasCurrent && existing !== undefined) {
      this.stashedDraft = undefined
      this.stashedSnapshot = undefined
      return hasRichMetadata && existingSnap
        ? { action: "restored", text: existing, snapshot: existingSnap }
        : { action: "restored", text: existing }
    }
    if (hasCurrent && existing === undefined) {
      this.stashedDraft = currentDraft
      this.stashedSnapshot = {
        text: currentDraft,
        ...(currentMetadata ?? {}),
        autoRestoreAfterSubmit: currentMetadata?.autoRestoreAfterSubmit ?? true
      }
      return { action: "stashed", text: "", stashed: currentDraft }
    }
    if (hasCurrent && existing !== undefined) {
      this.stashedDraft = currentDraft
      this.stashedSnapshot = {
        text: currentDraft,
        ...(currentMetadata ?? {}),
        autoRestoreAfterSubmit: currentMetadata?.autoRestoreAfterSubmit ?? true
      }
      return hasRichMetadata && existingSnap
        ? { action: "swapped", text: existing, stashed: currentDraft, snapshot: existingSnap }
        : { action: "swapped", text: existing, stashed: currentDraft }
    }
    return { action: "empty", text: currentDraft }
  }

  clear(): void {
    this.stashedDraft = undefined
    this.stashedSnapshot = undefined
  }
}

// ============================================================================
// 6. Debounced Composer Undo / Redo Stack (`ComposerUndoStack`, `Ctrl+_`)
// ============================================================================

export const DEFAULT_UNDO_DEBOUNCE_MS = 500

export interface ComposerSnapshot {
  readonly text: string
  readonly cursor: number
  readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
  readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
  readonly timestamp?: number | undefined
}

export interface ComposerUndoStackOptions {
  readonly maxEntries?: number | undefined
  readonly debounceMs?: number | undefined
  readonly now?: (() => number) | undefined
}

export interface RecordUndoOptions {
  readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
  readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
  readonly force?: boolean | undefined
  readonly debounceMs?: number | undefined
  readonly nowMs?: number | undefined
}

export class ComposerUndoStack {
  private readonly undoEntries: Array<ComposerSnapshot> = []
  private readonly redoEntries: Array<ComposerSnapshot> = []
  private readonly maxEntries: number
  private readonly debounceMs: number
  private readonly now: () => number
  private lastRecordedAt = 0

  constructor(maxEntriesOrOptions: number | ComposerUndoStackOptions = 100) {
    if (typeof maxEntriesOrOptions === "number") {
      this.maxEntries = Math.max(1, maxEntriesOrOptions)
      this.debounceMs = 0
      this.now = Date.now
    } else {
      this.maxEntries = Math.max(1, maxEntriesOrOptions.maxEntries ?? 100)
      this.debounceMs = Math.max(0, maxEntriesOrOptions.debounceMs ?? 0)
      this.now = maxEntriesOrOptions.now ?? Date.now
    }
  }

  record(text: string, cursor: number = text.length, options?: RecordUndoOptions): void {
    const top = this.undoEntries[this.undoEntries.length - 1]
    const hasPills =
      (options?.pastes !== undefined && options.pastes.length > 0) ||
      (options?.images !== undefined && options.images.length > 0)
    const effectiveDebounce = options?.debounceMs ?? this.debounceMs
    const timestamp = options?.nowMs ?? this.now()

    if (
      top &&
      top.text === text &&
      (options?.pastes === undefined || top.pastes?.length === options.pastes.length) &&
      (options?.images === undefined || top.images?.length === options.images.length)
    ) {
      return
    }

    const snapshot: ComposerSnapshot =
      options?.pastes !== undefined || options?.images !== undefined
        ? {
            text,
            cursor,
            ...(options.pastes !== undefined ? { pastes: [...options.pastes] } : {}),
            ...(options.images !== undefined ? { images: [...options.images] } : {}),
            timestamp
          }
        : effectiveDebounce > 0
          ? { text, cursor, timestamp }
          : { text, cursor }

    // Coalesce rapid character-by-character typing within the debounce window
    if (
      !options?.force &&
      !hasPills &&
      effectiveDebounce > 0 &&
      this.undoEntries.length > 0 &&
      this.lastRecordedAt > 0 &&
      timestamp - this.lastRecordedAt < effectiveDebounce
    ) {
      this.undoEntries[this.undoEntries.length - 1] = snapshot
      this.lastRecordedAt = timestamp
      this.redoEntries.length = 0
      return
    }

    this.undoEntries.push(snapshot)
    if (this.undoEntries.length > this.maxEntries) {
      this.undoEntries.shift()
    }
    this.lastRecordedAt = timestamp
    this.redoEntries.length = 0
  }

  /**
   * Convenience method that defaults to `DEFAULT_UNDO_DEBOUNCE_MS` (500ms) and
   * automatically captures `PasteRegistry` / `ImageAttachmentRegistry` pill state.
   */
  recordDebounced(
    text: string,
    cursor: number,
    options?: {
      readonly pasteRegistry?: PasteRegistry | undefined
      readonly imageRegistry?: ImageAttachmentRegistry | undefined
      readonly force?: boolean | undefined
      readonly debounceMs?: number | undefined
      readonly nowMs?: number | undefined
    }
  ): void {
    this.record(text, cursor, {
      debounceMs: options?.debounceMs ?? (this.debounceMs > 0 ? this.debounceMs : DEFAULT_UNDO_DEBOUNCE_MS),
      force: options?.force,
      nowMs: options?.nowMs,
      ...(options?.pasteRegistry ? { pastes: options.pasteRegistry.snapshot() } : {}),
      ...(options?.imageRegistry ? { images: options.imageRegistry.snapshot() } : {})
    })
  }

  canUndo(): boolean {
    return this.undoEntries.length > 0
  }

  canRedo(): boolean {
    return this.redoEntries.length > 0
  }

  undo(
    currentText: string,
    currentCursor: number = currentText.length,
    currentState?: {
      readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
      readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
    }
  ): ComposerSnapshot | undefined {
    while (this.undoEntries.length > 0) {
      const prev = this.undoEntries.pop()!
      if (prev.text === currentText && prev.pastes === undefined && prev.images === undefined) {
        continue
      }
      this.redoEntries.push(
        currentState?.pastes !== undefined || currentState?.images !== undefined
          ? {
              text: currentText,
              cursor: currentCursor,
              ...(currentState.pastes !== undefined ? { pastes: [...currentState.pastes] } : {}),
              ...(currentState.images !== undefined ? { images: [...currentState.images] } : {})
            }
          : { text: currentText, cursor: currentCursor }
      )
      this.lastRecordedAt = 0
      return prev
    }
    return undefined
  }

  redo(
    currentText: string,
    currentCursor: number = currentText.length,
    currentState?: {
      readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
      readonly images?: ReadonlyArray<ComposerImageAttachment> | undefined
    }
  ): ComposerSnapshot | undefined {
    const next = this.redoEntries.pop()
    if (!next) return undefined
    this.undoEntries.push(
      currentState?.pastes !== undefined || currentState?.images !== undefined
        ? {
            text: currentText,
            cursor: currentCursor,
            ...(currentState.pastes !== undefined ? { pastes: [...currentState.pastes] } : {}),
            ...(currentState.images !== undefined ? { images: [...currentState.images] } : {})
          }
        : { text: currentText, cursor: currentCursor }
    )
    this.lastRecordedAt = 0
    return next
  }

  clear(): void {
    this.undoEntries.length = 0
    this.redoEntries.length = 0
    this.lastRecordedAt = 0
  }
}

// ============================================================================
// 7. Incremental `Ctrl+R` Reverse History Search (`ReverseHistorySearch`)
// ============================================================================

export interface ReverseHistorySearchState {
  readonly active: boolean
  readonly query: string
  readonly originalDraft: string
  readonly matchIndex: number
  readonly matches: ReadonlyArray<string>
  readonly currentMatch: string | undefined
  readonly matchOffset: number
}

export class ReverseHistorySearch {
  private active = false
  private query = ""
  private originalDraft = ""
  private history: ReadonlyArray<string> = []
  private matches: ReadonlyArray<string> = []
  private matchIndex = 0

  isActive(): boolean {
    return this.active
  }

  start(historyEntries: ReadonlyArray<string>, currentDraft: string): ReverseHistorySearchState {
    this.active = true
    this.query = ""
    this.originalDraft = currentDraft
    // Store newest-first for intuitive Ctrl+R reverse traversal
    this.history = [...historyEntries].reverse()
    this.recomputeMatches()
    return this.getState()
  }

  setQuery(query: string): ReverseHistorySearchState {
    this.query = query
    this.matchIndex = 0
    this.recomputeMatches()
    return this.getState()
  }

  appendChar(ch: string): ReverseHistorySearchState {
    return this.setQuery(this.query + ch)
  }

  backspace(): ReverseHistorySearchState {
    if (this.query.length === 0) return this.getState()
    return this.setQuery(this.query.slice(0, -1))
  }

  /** Cycle backwards to the next older matching prompt (repeated `Ctrl+R`). */
  nextMatch(): ReverseHistorySearchState {
    if (this.matches.length === 0) return this.getState()
    this.matchIndex = (this.matchIndex + 1) % this.matches.length
    return this.getState()
  }

  /** Cycle forwards to a newer matching prompt (`Ctrl+S` / down). */
  prevMatch(): ReverseHistorySearchState {
    if (this.matches.length === 0) return this.getState()
    this.matchIndex = (this.matchIndex - 1 + this.matches.length) % this.matches.length
    return this.getState()
  }

  accept(): string {
    const chosen = this.matches[this.matchIndex] ?? this.originalDraft
    this.reset()
    return chosen
  }

  /** Accept the current match for editing and return both text and cursor offset at the match. */
  acceptForEdit(): { readonly text: string; readonly cursorOffset: number } {
    const current = this.matches[this.matchIndex]
    const offset = this.computeMatchOffset(current)
    const text = current ?? this.originalDraft
    this.reset()
    return { text, cursorOffset: current ? offset : text.length }
  }

  cancel(): string {
    const draft = this.originalDraft
    this.reset()
    return draft
  }

  getState(): ReverseHistorySearchState {
    const currentMatch = this.matches[this.matchIndex]
    return {
      active: this.active,
      query: this.query,
      originalDraft: this.originalDraft,
      matchIndex: this.matchIndex,
      matches: this.matches,
      currentMatch,
      matchOffset: this.computeMatchOffset(currentMatch)
    }
  }

  formatPromptBar(): string {
    if (!this.active) return ""
    const current = this.matches[this.matchIndex]
    const countLabel =
      this.matches.length > 0 ? ` [${this.matchIndex + 1}/${this.matches.length}]` : " [no match]"
    const preview = current
      ? current.replace(/\s+/g, " ").trim().slice(0, 72)
      : "(no matching history entry)"
    return `(reverse-i-search)${countLabel} '${this.query}': ${preview}`
  }

  private computeMatchOffset(entry: string | undefined): number {
    if (!entry) return 0
    const needle = this.query.trim().toLowerCase()
    if (needle.length === 0) return entry.length
    const firstToken = needle.split(/\s+/)[0] ?? ""
    if (firstToken.length === 0) return entry.length
    const idx = entry.toLowerCase().indexOf(firstToken)
    return idx >= 0 ? idx : entry.length
  }

  private recomputeMatches(): void {
    const needle = this.query.trim().toLowerCase()
    if (needle.length === 0) {
      this.matches = this.history
      this.matchIndex = 0
      return
    }
    const tokens = needle.split(/\s+/).filter((t) => t.length > 0)
    this.matches = this.history.filter((entry) => {
      const lower = entry.toLowerCase()
      return tokens.every((tok) => lower.includes(tok))
    })
    this.matchIndex = 0
  }

  private reset(): void {
    this.active = false
    this.query = ""
    this.originalDraft = ""
    this.history = []
    this.matches = []
    this.matchIndex = 0
  }
}
