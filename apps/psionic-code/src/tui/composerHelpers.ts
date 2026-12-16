/**
 * Layer 7 — Composer ergonomics helpers for Psionic Code:
 * - Large multi-line paste collapsing (`PasteRegistry` -> `[Pasted text #N (L lines)]`)
 * - Clipboard image attachments (`ImageAttachmentRegistry` -> `[Image #N]`)
 * - External `$EDITOR` handoff (`openInExternalEditor` with injectable runner seam)
 * - Draft stash (`PromptStash` for `Ctrl+S`)
 * - Composer undo/redo stack (`ComposerUndoStack`)
 * - Incremental `Ctrl+R` reverse history search (`ReverseHistorySearch`)
 */
import { execFile, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import type { ChatImageAttachment } from "../chat/provider.ts"

const execFileAsync = promisify(execFile)

// ============================================================================
// 1. Large Paste Collapsing (`PasteRegistry`)
// ============================================================================

export const PASTE_COLLAPSE_CHAR_THRESHOLD = 800
export const PASTE_COLLAPSE_LINE_THRESHOLD = 2

export interface StoredPasteEntry {
  readonly id: number
  readonly token: string
  readonly content: string
  readonly lineCount: number
  readonly charCount: number
}

export interface RegisterPasteResult {
  readonly collapsed: boolean
  readonly textToInsert: string
  readonly entry?: StoredPasteEntry | undefined
}

const PASTE_TOKEN_REGEX = /\[Pasted text #(\d+) \(\d+ lines?\)\]/g

export function countPasteLines(text: string): number {
  if (text.length === 0) return 0
  return text.split(/\r?\n/).length
}

export function shouldCollapsePaste(
  text: string,
  options: {
    readonly maxChars?: number | undefined
    readonly maxLines?: number | undefined
  } = {}
): boolean {
  const maxChars = options.maxChars ?? PASTE_COLLAPSE_CHAR_THRESHOLD
  const maxLines = options.maxLines ?? PASTE_COLLAPSE_LINE_THRESHOLD
  if (text.length > maxChars) return true
  return countPasteLines(text) > maxLines
}

export class PasteRegistry {
  private nextId = 1
  private readonly entries = new Map<number, StoredPasteEntry>()
  private readonly maxChars: number
  private readonly maxLines: number

  constructor(options?: {
    readonly maxChars?: number | undefined
    readonly maxLines?: number | undefined
  }) {
    this.maxChars = options?.maxChars ?? PASTE_COLLAPSE_CHAR_THRESHOLD
    this.maxLines = options?.maxLines ?? PASTE_COLLAPSE_LINE_THRESHOLD
  }

  registerPaste(rawText: string): RegisterPasteResult {
    const normalized = rawText.replace(/\r\n/g, "\n")
    if (
      !shouldCollapsePaste(normalized, {
        maxChars: this.maxChars,
        maxLines: this.maxLines
      })
    ) {
      return { collapsed: false, textToInsert: normalized }
    }
    const id = this.nextId
    this.nextId += 1
    const lineCount = countPasteLines(normalized)
    const lineLabel = lineCount === 1 ? "1 line" : `${lineCount} lines`
    const token = `[Pasted text #${id} (${lineLabel})]`
    const entry: StoredPasteEntry = {
      id,
      token,
      content: normalized,
      lineCount,
      charCount: normalized.length
    }
    this.entries.set(id, entry)
    return {
      collapsed: true,
      textToInsert: token,
      entry
    }
  }

  inspect(id: number): StoredPasteEntry | undefined {
    return this.entries.get(id)
  }

  list(): ReadonlyArray<StoredPasteEntry> {
    return [...this.entries.values()]
  }

  hasTokens(text: string): boolean {
    PASTE_TOKEN_REGEX.lastIndex = 0
    return PASTE_TOKEN_REGEX.test(text)
  }

  expandText(composerText: string): string {
    if (this.entries.size === 0) return composerText
    PASTE_TOKEN_REGEX.lastIndex = 0
    return composerText.replace(PASTE_TOKEN_REGEX, (fullMatch, idStr: string) => {
      const id = Number.parseInt(idStr, 10)
      const stored = this.entries.get(id)
      return stored ? stored.content : fullMatch
    })
  }

  clear(): void {
    this.entries.clear()
  }
}

// ============================================================================
// 2. Clipboard Image Attachments (`ImageAttachmentRegistry`)
// ============================================================================

export interface RawClipboardImage {
  readonly mediaType: string
  readonly data: Uint8Array
  readonly source?: string | undefined
}

export type ClipboardImageReader = () => Promise<RawClipboardImage | undefined>

export interface ComposerImageAttachment {
  readonly id: number
  readonly token: string
  readonly mediaType: string
  readonly dataBase64: string
  readonly byteLength: number
  readonly source: string
}

export type PasteImageResult =
  | { readonly ok: true; readonly attachment: ComposerImageAttachment }
  | { readonly ok: false; readonly reason: string }

const IMAGE_TOKEN_REGEX = /\[Image #(\d+)\]/g

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47] as const

function looksLikePng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false
  return (
    bytes[0] === PNG_MAGIC[0] &&
    bytes[1] === PNG_MAGIC[1] &&
    bytes[2] === PNG_MAGIC[2] &&
    bytes[3] === PNG_MAGIC[3]
  )
}

export async function readSystemClipboardImage(
  platform: NodeJS.Platform = process.platform
): Promise<RawClipboardImage | undefined> {
  if (platform === "darwin") {
    // 1. Prefer `pngpaste -` if installed
    try {
      const res = await execFileAsync("pngpaste", ["-"], {
        encoding: "buffer",
        maxBuffer: 25 * 1024 * 1024,
        timeout: 4_000
      })
      const buf = res.stdout as unknown as Buffer
      if (buf && buf.length > 0 && looksLikePng(buf)) {
        return { mediaType: "image/png", data: new Uint8Array(buf), source: "pngpaste" }
      }
    } catch {
      // Fall back to AppleScript `osascript`
    }

    // 2. macOS built-in AppleScript clipboard PNG extraction
    const tmpFile = path.join(
      os.tmpdir(),
      `psionic-clip-${crypto.randomBytes(6).toString("hex")}.png`
    )
    try {
      const script = [
        `set pngData to the clipboard as «class PNGf»`,
        `set fileRef to open for access POSIX file "${tmpFile}" with write permission`,
        `set eof fileRef to 0`,
        `write pngData to fileRef`,
        `close access fileRef`
      ].join("\n")
      await execFileAsync("osascript", ["-e", script], { timeout: 4_000 })
      if (fs.existsSync(tmpFile)) {
        const buf = await fs.promises.readFile(tmpFile)
        if (buf.length > 0 && looksLikePng(buf)) {
          return { mediaType: "image/png", data: new Uint8Array(buf), source: "osascript" }
        }
      }
    } catch {
      return undefined
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
      } catch {
        // ignore temp cleanup failure
      }
    }
    return undefined
  }

  if (platform === "linux") {
    // Try Wayland `wl-paste` first, then X11 `xclip`
    const candidates: ReadonlyArray<{
      readonly cmd: string
      readonly args: ReadonlyArray<string>
      readonly source: string
    }> = [
      { cmd: "wl-paste", args: ["--no-newline", "--type", "image/png"], source: "wl-paste" },
      {
        cmd: "xclip",
        args: ["-selection", "clipboard", "-t", "image/png", "-o"],
        source: "xclip"
      }
    ]
    for (const cand of candidates) {
      try {
        const res = await execFileAsync(cand.cmd, [...cand.args], {
          encoding: "buffer",
          maxBuffer: 25 * 1024 * 1024,
          timeout: 4_000
        })
        const buf = res.stdout as unknown as Buffer
        if (buf && buf.length > 0 && looksLikePng(buf)) {
          return { mediaType: "image/png", data: new Uint8Array(buf), source: cand.source }
        }
      } catch {
        // try next tool
      }
    }
  }

  return undefined
}

export class ImageAttachmentRegistry {
  private nextId = 1
  private readonly attachments = new Map<number, ComposerImageAttachment>()
  private readonly reader: ClipboardImageReader

  constructor(options?: { readonly reader?: ClipboardImageReader | undefined }) {
    this.reader = options?.reader ?? (() => readSystemClipboardImage())
  }

  registerImage(raw: RawClipboardImage): ComposerImageAttachment {
    const id = this.nextId
    this.nextId += 1
    const token = `[Image #${id}]`
    const attachment: ComposerImageAttachment = {
      id,
      token,
      mediaType: raw.mediaType || "image/png",
      dataBase64: Buffer.from(raw.data).toString("base64"),
      byteLength: raw.data.byteLength,
      source: raw.source ?? "clipboard"
    }
    this.attachments.set(id, attachment)
    return attachment
  }

  async pasteFromClipboard(overrideReader?: ClipboardImageReader): Promise<PasteImageResult> {
    try {
      const raw = await (overrideReader ?? this.reader)()
      if (!raw || raw.data.byteLength === 0) {
        return { ok: false, reason: "No image found in clipboard." }
      }
      const attachment = this.registerImage(raw)
      return { ok: true, attachment }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return { ok: false, reason: `Clipboard image read failed: ${detail}` }
    }
  }

  get(id: number): ComposerImageAttachment | undefined {
    return this.attachments.get(id)
  }

  list(): ReadonlyArray<ComposerImageAttachment> {
    return [...this.attachments.values()]
  }

  extractReferencedAttachments(composerText: string): ReadonlyArray<ChatImageAttachment> {
    if (this.attachments.size === 0) return []
    const seen = new Set<number>()
    const result: Array<ChatImageAttachment> = []
    IMAGE_TOKEN_REGEX.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = IMAGE_TOKEN_REGEX.exec(composerText)) !== null) {
      const id = Number.parseInt(match[1] ?? "", 10)
      if (seen.has(id)) continue
      const att = this.attachments.get(id)
      if (att) {
        seen.add(id)
        result.push({
          mediaType: att.mediaType,
          dataBase64: att.dataBase64,
          label: att.token
        })
      }
    }
    return result
  }

  clear(): void {
    this.attachments.clear()
  }
}

// ============================================================================
// 3. External `$EDITOR` Handoff (`Ctrl+G`)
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

export function resolveExternalEditorCommand(
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  const raw = (env.VISUAL ?? env.EDITOR ?? "").trim()
  if (raw.length > 0) return raw
  return process.platform === "win32" ? "notepad" : "vi"
}

function defaultExternalEditorRunner(
  editorCmd: string,
  filePath: string
): { readonly exitCode: number; readonly error?: string | undefined } {
  const parts = editorCmd.split(/\s+/).filter((p) => p.length > 0)
  const bin = parts[0] ?? "vi"
  const args = [...parts.slice(1), filePath]
  const res = spawnSync(bin, args, { stdio: "inherit" })
  if (res.error) {
    return { exitCode: 1, error: res.error.message }
  }
  return { exitCode: res.status ?? 0 }
}

export function openInExternalEditor(
  initialText: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly tmpDir?: string | undefined
    readonly runner?: ExternalEditorRunner | undefined
  } = {}
): ExternalEditorResult {
  const editor = resolveExternalEditorCommand(options.env)
  const tmpRoot = options.tmpDir ?? os.tmpdir()
  const tmpFile = path.join(
    tmpRoot,
    `psionic-draft-${crypto.randomBytes(6).toString("hex")}.md`
  )
  try {
    fs.writeFileSync(tmpFile, initialText, { encoding: "utf8", mode: 0o600 })
    const run = options.runner ?? defaultExternalEditorRunner
    const outcome = run(editor, tmpFile)
    if (outcome.exitCode !== 0 || outcome.error) {
      return {
        ok: false,
        text: initialText,
        changed: false,
        editor,
        error: outcome.error ?? `Editor '${editor}' exited with status ${outcome.exitCode}.`
      }
    }
    const edited = fs.existsSync(tmpFile) ? fs.readFileSync(tmpFile, "utf8") : initialText
    const trimmedTrailingNewline =
      edited.endsWith("\n") && !initialText.endsWith("\n") ? edited.slice(0, -1) : edited
    return {
      ok: true,
      text: trimmedTrailingNewline,
      changed: trimmedTrailingNewline !== initialText,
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
// 4. Draft Stash (`PromptStash`, `Ctrl+S`)
// ============================================================================

export type PromptStashToggleResult =
  | { readonly action: "empty"; readonly text: string }
  | { readonly action: "stashed"; readonly text: string; readonly stashed: string }
  | { readonly action: "restored"; readonly text: string }
  | { readonly action: "swapped"; readonly text: string; readonly stashed: string }

export class PromptStash {
  private stashedDraft: string | undefined

  hasStash(): boolean {
    return this.stashedDraft !== undefined && this.stashedDraft.length > 0
  }

  peek(): string | undefined {
    return this.stashedDraft
  }

  stash(draft: string): boolean {
    if (draft.trim().length === 0) return false
    this.stashedDraft = draft
    return true
  }

  pop(): string | undefined {
    const value = this.stashedDraft
    this.stashedDraft = undefined
    return value
  }

  toggle(currentDraft: string): PromptStashToggleResult {
    const hasCurrent = currentDraft.trim().length > 0
    const existing = this.stashedDraft

    if (!hasCurrent && existing !== undefined) {
      this.stashedDraft = undefined
      return { action: "restored", text: existing }
    }
    if (hasCurrent && existing === undefined) {
      this.stashedDraft = currentDraft
      return { action: "stashed", text: "", stashed: currentDraft }
    }
    if (hasCurrent && existing !== undefined) {
      this.stashedDraft = currentDraft
      return { action: "swapped", text: existing, stashed: currentDraft }
    }
    return { action: "empty", text: currentDraft }
  }

  clear(): void {
    this.stashedDraft = undefined
  }
}

// ============================================================================
// 5. Composer Undo / Redo Stack (`ComposerUndoStack`)
// ============================================================================

export interface ComposerSnapshot {
  readonly text: string
  readonly cursor: number
}

export class ComposerUndoStack {
  private readonly undoEntries: Array<ComposerSnapshot> = []
  private readonly redoEntries: Array<ComposerSnapshot> = []
  private readonly maxEntries: number

  constructor(maxEntries: number = 100) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  record(text: string, cursor: number = text.length): void {
    const top = this.undoEntries[this.undoEntries.length - 1]
    if (top && top.text === text) {
      return
    }
    this.undoEntries.push({ text, cursor })
    if (this.undoEntries.length > this.maxEntries) {
      this.undoEntries.shift()
    }
    this.redoEntries.length = 0
  }

  canUndo(): boolean {
    return this.undoEntries.length > 0
  }

  canRedo(): boolean {
    return this.redoEntries.length > 0
  }

  undo(currentText: string, currentCursor: number = currentText.length): ComposerSnapshot | undefined {
    while (this.undoEntries.length > 0) {
      const prev = this.undoEntries.pop()!
      if (prev.text === currentText) {
        continue
      }
      this.redoEntries.push({ text: currentText, cursor: currentCursor })
      return prev
    }
    return undefined
  }

  redo(currentText: string, currentCursor: number = currentText.length): ComposerSnapshot | undefined {
    const next = this.redoEntries.pop()
    if (!next) return undefined
    this.undoEntries.push({ text: currentText, cursor: currentCursor })
    return next
  }

  clear(): void {
    this.undoEntries.length = 0
    this.redoEntries.length = 0
  }
}

// ============================================================================
// 6. Incremental `Ctrl+R` Reverse History Search (`ReverseHistorySearch`)
// ============================================================================

export interface ReverseHistorySearchState {
  readonly active: boolean
  readonly query: string
  readonly originalDraft: string
  readonly matchIndex: number
  readonly matches: ReadonlyArray<string>
  readonly currentMatch: string | undefined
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

  cancel(): string {
    const draft = this.originalDraft
    this.reset()
    return draft
  }

  getState(): ReverseHistorySearchState {
    return {
      active: this.active,
      query: this.query,
      originalDraft: this.originalDraft,
      matchIndex: this.matchIndex,
      matches: this.matches,
      currentMatch: this.matches[this.matchIndex]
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
