/**
 * Layer 2 — Persistent composer prompt history (`~/.openagents/psionic-code/history.json`).
 *
 * Mirrors old Coder TUI (`tui_ed_remember` / `tui_ed_show_history`) and OpenCode's
 * cross-session prompt history with live draft preservation when cycling with ↑/↓.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const MAX_HISTORY_ENTRIES = 200

const PromptHistorySchema = Schema.fromJsonString(
  Schema.Struct({
    entries: Schema.Array(Schema.String)
  })
)

export function resolvePromptHistoryPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "history.json")
}

export function loadPromptHistory(homeDir: string = os.homedir()): ReadonlyArray<string> {
  try {
    const filePath = resolvePromptHistoryPath(homeDir)
    if (!fs.existsSync(filePath)) return []
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(PromptHistorySchema)(raw)
    if (Option.isNone(decoded)) return []
    return decoded.value.entries.filter((e) => e.trim().length > 0).slice(-MAX_HISTORY_ENTRIES)
  } catch {
    return []
  }
}

export function savePromptHistory(
  entries: ReadonlyArray<string>,
  homeDir: string = os.homedir()
): void {
  try {
    const filePath = resolvePromptHistoryPath(homeDir)
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const trimmed = entries.filter((e) => e.trim().length > 0).slice(-MAX_HISTORY_ENTRIES)
    fs.writeFileSync(filePath, `${JSON.stringify({ entries: trimmed }, null, 2)}\n`, {
      mode: 0o600
    })
  } catch {
    // Never crash interactive TUI on history I/O failure
  }
}

export class PromptHistoryController {
  private readonly entries: Array<string>
  private readonly homeDir: string
  private readonly persist: boolean
  private cursor: number
  private savedDraft = ""

  constructor(
    options: {
      readonly initialEntries?: ReadonlyArray<string> | undefined
      readonly homeDir?: string | undefined
      readonly persist?: boolean | undefined
    } = {}
  ) {
    this.homeDir = options.homeDir ?? os.homedir()
    this.persist = options.persist ?? true
    let loaded: Array<string>
    if (options.initialEntries !== undefined) {
      loaded = [...options.initialEntries]
    } else if (this.persist) {
      loaded = [...loadPromptHistory(this.homeDir)]
    } else {
      loaded = []
    }
    this.entries = loaded.slice(-MAX_HISTORY_ENTRIES)
    this.cursor = this.entries.length
  }

  getAll(): ReadonlyArray<string> {
    return this.entries
  }

  isBrowsing(): boolean {
    return this.cursor < this.entries.length
  }

  resetCursor(): void {
    this.cursor = this.entries.length
    this.savedDraft = ""
  }

  push(rawPrompt: string): void {
    const trimmed = rawPrompt.trim()
    if (trimmed.length === 0) return
    if (this.entries[this.entries.length - 1] !== trimmed) {
      this.entries.push(trimmed)
      if (this.entries.length > MAX_HISTORY_ENTRIES) {
        this.entries.splice(0, this.entries.length - MAX_HISTORY_ENTRIES)
      }
      if (this.persist) {
        savePromptHistory(this.entries, this.homeDir)
      }
    }
    this.resetCursor()
  }

  previous(currentDraft: string): string | undefined {
    if (this.entries.length === 0) return undefined
    if (this.cursor === this.entries.length) {
      this.savedDraft = currentDraft
    }
    if (this.cursor > 0) {
      this.cursor -= 1
    }
    return this.entries[this.cursor]
  }

  next(): string | undefined {
    if (this.cursor >= this.entries.length) return undefined
    this.cursor += 1
    if (this.cursor === this.entries.length) {
      const draft = this.savedDraft
      this.savedDraft = ""
      return draft
    }
    return this.entries[this.cursor]
  }
}
