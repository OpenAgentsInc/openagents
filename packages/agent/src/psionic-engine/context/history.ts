/**
 * Layer 2 — Lock-safe, append-only, project-scoped JSONL prompt history
 * (`~/.openagents/psionic-code/history.jsonl`) with seamless read-compat for legacy
 * `history.json`, current-session-first ordering, paste-cache reference persistence,
 * mode filtering (`prompt` / `bash` / `command`), and live draft preservation on ↑/↓.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const MAX_HISTORY_ENTRIES = 200
const MAX_JSONL_RECORDS = 1_000
const JSONL_COMPACT_THRESHOLD = 2_000
const LOCK_STALE_MS = 5_000
const LOCK_MAX_ATTEMPTS = 40

export type PromptHistoryMode = "prompt" | "bash" | "command"

export interface PromptHistoryPasteRef {
  readonly id: number
  readonly token: string
  readonly hash: string
  readonly lineCount: number
  readonly charCount: number
}

export interface PromptHistoryRecord {
  readonly display: string
  readonly timestamp: number
  readonly project?: string | undefined
  readonly sessionId?: string | undefined
  readonly mode?: PromptHistoryMode | undefined
  readonly pastedContents?: ReadonlyArray<PromptHistoryPasteRef> | undefined
}

const LegacyPromptHistorySchema = Schema.fromJsonString(
  Schema.Struct({
    entries: Schema.Array(Schema.String)
  })
)

const PromptHistoryPasteRefSchema = Schema.Struct({
  id: Schema.Number,
  token: Schema.String,
  hash: Schema.String,
  lineCount: Schema.Number,
  charCount: Schema.Number
})

const PromptHistoryRecordSchema = Schema.fromJsonString(
  Schema.Struct({
    display: Schema.String,
    timestamp: Schema.Number,
    project: Schema.optionalKey(Schema.String),
    sessionId: Schema.optionalKey(Schema.String),
    mode: Schema.optionalKey(Schema.Literals(["prompt", "bash", "command"])),
    pastedContents: Schema.optionalKey(Schema.Array(PromptHistoryPasteRefSchema))
  })
)

/** Legacy JSON path retained for backward compatibility & migration fallback. */
export function resolvePromptHistoryPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "history.json")
}

/** Canonical append-only JSONL history path. */
export function resolvePromptHistoryJsonlPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "history.jsonl")
}

function resolvePromptHistoryLockPath(homeDir: string = os.homedir()): string {
  return `${resolvePromptHistoryJsonlPath(homeDir)}.lock`
}

function normalizeProjectRoot(project: string | undefined): string | undefined {
  if (!project || project.trim().length === 0) return undefined
  return path.resolve(project)
}

function classifyPromptMode(text: string): PromptHistoryMode {
  const trimmed = text.trimStart()
  if (trimmed.startsWith("!")) return "bash"
  if (trimmed.startsWith("/")) return "command"
  return "prompt"
}

/**
 * Executes `fn` while holding an exclusive atomic lockfile (`O_CREAT | O_EXCL`)
 * with automatic stale-lock recovery so concurrent terminals never corrupt or
 * clobber `history.jsonl`.
 */
function withHistoryFileLock<T>(homeDir: string, fn: () => T): T | undefined {
  const lockPath = resolvePromptHistoryLockPath(homeDir)
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
  } catch {
    return undefined
  }

  let acquiredFd: number | undefined
  for (let attempt = 0; attempt < LOCK_MAX_ATTEMPTS; attempt += 1) {
    try {
      acquiredFd = fs.openSync(lockPath, "wx", 0o600)
      fs.writeSync(acquiredFd, `${process.pid}:${Date.now()}\n`)
      break
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== "EEXIST") {
        return undefined
      }
      // Recover stale locks left by crashed processes
      try {
        const stat = fs.statSync(lockPath)
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath)
          continue
        }
      } catch {
        continue
      }
      // Brief synchronous spin-yield via Atomics.wait on a private 4-byte SAB
      try {
        const sab = new SharedArrayBuffer(4)
        Atomics.wait(new Int32Array(sab), 0, 0, 5)
      } catch {
        // Fallback if Atomics.wait is unavailable
      }
    }
  }

  if (acquiredFd === undefined) {
    return undefined
  }

  try {
    return fn()
  } finally {
    try {
      fs.closeSync(acquiredFd)
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(lockPath)
    } catch {
      // ignore
    }
  }
}

function parseJsonlRecords(raw: string): Array<PromptHistoryRecord> {
  const records: Array<PromptHistoryRecord> = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    const decoded = Schema.decodeOption(PromptHistoryRecordSchema)(trimmed)
    if (Option.isSome(decoded) && decoded.value.display.trim().length > 0) {
      records.push(decoded.value)
    }
  }
  return records
}

function readLegacyJsonRecords(homeDir: string): Array<PromptHistoryRecord> {
  try {
    const legacyPath = resolvePromptHistoryPath(homeDir)
    if (!fs.existsSync(legacyPath)) return []
    const raw = fs.readFileSync(legacyPath, "utf8")
    const decoded = Schema.decodeOption(LegacyPromptHistorySchema)(raw)
    if (Option.isNone(decoded)) return []
    return decoded.value.entries
      .filter((e) => e.trim().length > 0)
      .slice(-MAX_HISTORY_ENTRIES)
      .map((display, idx) => ({
        display,
        timestamp: idx + 1,
        mode: classifyPromptMode(display)
      }))
  } catch {
    return []
  }
}

function maybeCompactJsonlUnlocked(jsonlPath: string): void {
  try {
    const raw = fs.readFileSync(jsonlPath, "utf8")
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0)
    if (lines.length <= JSONL_COMPACT_THRESHOLD) return
    const kept = lines.slice(-MAX_JSONL_RECORDS)
    const tmpPath = `${jsonlPath}.tmp.${process.pid}.${Date.now()}`
    fs.writeFileSync(tmpPath, `${kept.join("\n")}\n`, { encoding: "utf8", mode: 0o600 })
    fs.renameSync(tmpPath, jsonlPath)
  } catch {
    // Best-effort compaction
  }
}

/**
 * Lock-safely appends a single `PromptHistoryRecord` line to `history.jsonl`.
 */
export function appendPromptHistoryRecord(
  record: PromptHistoryRecord,
  homeDir: string = os.homedir()
): boolean {
  const display = record.display.trim()
  if (display.length === 0) return false
  const normalizedProject = normalizeProjectRoot(record.project)
  const payload: PromptHistoryRecord = {
    display,
    timestamp: record.timestamp || Date.now(),
    ...(normalizedProject ? { project: normalizedProject } : {}),
    ...(record.sessionId ? { sessionId: record.sessionId } : {}),
    mode: record.mode ?? classifyPromptMode(display),
    ...(record.pastedContents && record.pastedContents.length > 0
      ? { pastedContents: [...record.pastedContents] }
      : {})
  }

  const outcome = withHistoryFileLock(homeDir, () => {
    const jsonlPath = resolvePromptHistoryJsonlPath(homeDir)
    fs.mkdirSync(path.dirname(jsonlPath), { recursive: true, mode: 0o700 })
    fs.appendFileSync(jsonlPath, `${JSON.stringify(payload)}\n`, {
      encoding: "utf8",
      mode: 0o600
    })
    maybeCompactJsonlUnlocked(jsonlPath)
    return true
  })
  return outcome === true
}

export interface LoadPromptHistoryOptions {
  readonly homeDir?: string | undefined
  readonly project?: string | undefined
  readonly sessionId?: string | undefined
  readonly mode?: PromptHistoryMode | undefined
  readonly limit?: number | undefined
}

/**
 * Loads prompt history records from `history.jsonl` (falling back to legacy
 * `history.json`), optionally filtered to a project root and/or input mode, and
 * ordered with older cross-session project entries first and current-session
 * entries last (so `Up` arrow traverses current-session history newest-first!).
 */
export function loadPromptHistoryRecords(
  options: LoadPromptHistoryOptions = {}
): ReadonlyArray<PromptHistoryRecord> {
  const homeDir = options.homeDir ?? os.homedir()
  const limit = options.limit ?? MAX_HISTORY_ENTRIES
  const projectFilter = normalizeProjectRoot(options.project)
  const sessionFilter = options.sessionId
  const modeFilter = options.mode

  let records: Array<PromptHistoryRecord> = []
  try {
    const jsonlPath = resolvePromptHistoryJsonlPath(homeDir)
    if (fs.existsSync(jsonlPath)) {
      records = parseJsonlRecords(fs.readFileSync(jsonlPath, "utf8"))
    }
  } catch {
    records = []
  }

  if (records.length === 0) {
    records = readLegacyJsonRecords(homeDir)
  }

  const filtered = records.filter((rec) => {
    if (projectFilter !== undefined) {
      const recProject = normalizeProjectRoot(rec.project)
      // Include entries belonging to this project, plus legacy unscoped records
      if (recProject !== undefined && recProject !== projectFilter) {
        return false
      }
    }
    if (modeFilter !== undefined) {
      const recMode = rec.mode ?? classifyPromptMode(rec.display)
      if (recMode !== modeFilter) return false
    }
    return true
  })

  if (sessionFilter) {
    const otherSessions: Array<PromptHistoryRecord> = []
    const currentSession: Array<PromptHistoryRecord> = []
    for (const rec of filtered) {
      if (rec.sessionId === sessionFilter) {
        currentSession.push(rec)
      } else {
        otherSessions.push(rec)
      }
    }
    return [...otherSessions, ...currentSession].slice(-limit)
  }

  return filtered.slice(-limit)
}

export function loadPromptHistory(
  homeDir: string = os.homedir(),
  options?: { readonly project?: string | undefined; readonly sessionId?: string | undefined }
): ReadonlyArray<string> {
  return loadPromptHistoryRecords({
    homeDir,
    project: options?.project,
    sessionId: options?.sessionId,
    limit: MAX_HISTORY_ENTRIES
  }).map((r) => r.display)
}

/**
 * Writes a full prompt history snapshot to `history.jsonl` under lock (and keeps
 * `history.json` readable for any legacy caller expecting it).
 */
export function savePromptHistory(
  entries: ReadonlyArray<string>,
  homeDir: string = os.homedir(),
  options?: { readonly project?: string | undefined; readonly sessionId?: string | undefined }
): void {
  const trimmed = entries.filter((e) => e.trim().length > 0).slice(-MAX_HISTORY_ENTRIES)
  const normalizedProject = normalizeProjectRoot(options?.project)
  const now = Date.now()

  withHistoryFileLock(homeDir, () => {
    const jsonlPath = resolvePromptHistoryJsonlPath(homeDir)
    fs.mkdirSync(path.dirname(jsonlPath), { recursive: true, mode: 0o700 })
    const lines = trimmed.map((display, idx) =>
      JSON.stringify({
        display,
        timestamp: now - (trimmed.length - idx),
        ...(normalizedProject ? { project: normalizedProject } : {}),
        ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
        mode: classifyPromptMode(display)
      } satisfies PromptHistoryRecord)
    )
    const tmpPath = `${jsonlPath}.tmp.${process.pid}.${Date.now()}`
    fs.writeFileSync(tmpPath, lines.length > 0 ? `${lines.join("\n")}\n` : "", {
      encoding: "utf8",
      mode: 0o600
    })
    fs.renameSync(tmpPath, jsonlPath)
  })
}

export class PromptHistoryController {
  private readonly records: Array<PromptHistoryRecord>
  private readonly homeDir: string
  private readonly persist: boolean
  private readonly project?: string | undefined
  private readonly sessionId?: string | undefined
  private cursor: number
  private savedDraft = ""

  constructor(
    options: {
      readonly initialEntries?: ReadonlyArray<string> | undefined
      readonly initialRecords?: ReadonlyArray<PromptHistoryRecord> | undefined
      readonly homeDir?: string | undefined
      readonly persist?: boolean | undefined
      readonly project?: string | undefined
      readonly sessionId?: string | undefined
    } = {}
  ) {
    this.homeDir = options.homeDir ?? os.homedir()
    this.persist = options.persist ?? true
    this.project = normalizeProjectRoot(options.project)
    this.sessionId = options.sessionId

    let loaded: Array<PromptHistoryRecord>
    if (options.initialRecords !== undefined) {
      loaded = [...options.initialRecords]
    } else if (options.initialEntries !== undefined) {
      loaded = options.initialEntries.map((display, idx) => ({
        display,
        timestamp: idx + 1,
        ...(this.project ? { project: this.project } : {}),
        ...(this.sessionId ? { sessionId: this.sessionId } : {}),
        mode: classifyPromptMode(display)
      }))
    } else if (this.persist) {
      loaded = [
        ...loadPromptHistoryRecords({
          homeDir: this.homeDir,
          project: this.project,
          sessionId: this.sessionId,
          limit: MAX_HISTORY_ENTRIES
        })
      ]
    } else {
      loaded = []
    }
    this.records = loaded.slice(-MAX_HISTORY_ENTRIES)
    this.cursor = this.records.length
  }

  getAll(): ReadonlyArray<string> {
    return this.records.map((r) => r.display)
  }

  getRecords(modeFilter?: PromptHistoryMode): ReadonlyArray<PromptHistoryRecord> {
    if (!modeFilter) return [...this.records]
    return this.records.filter((r) => (r.mode ?? classifyPromptMode(r.display)) === modeFilter)
  }

  isBrowsing(): boolean {
    return this.cursor < this.records.length
  }

  resetCursor(): void {
    this.cursor = this.records.length
    this.savedDraft = ""
  }

  push(
    rawPrompt: string,
    metadata?: {
      readonly mode?: PromptHistoryMode | undefined
      readonly pastedContents?: ReadonlyArray<PromptHistoryPasteRef> | undefined
      readonly timestamp?: number | undefined
    }
  ): void {
    const trimmed = rawPrompt.trim()
    if (trimmed.length === 0) return
    const last = this.records[this.records.length - 1]
    if (!last || last.display !== trimmed) {
      const record: PromptHistoryRecord = {
        display: trimmed,
        timestamp: metadata?.timestamp ?? Date.now(),
        ...(this.project ? { project: this.project } : {}),
        ...(this.sessionId ? { sessionId: this.sessionId } : {}),
        mode: metadata?.mode ?? classifyPromptMode(trimmed),
        ...(metadata?.pastedContents && metadata.pastedContents.length > 0
          ? { pastedContents: [...metadata.pastedContents] }
          : {})
      }
      this.records.push(record)
      if (this.records.length > MAX_HISTORY_ENTRIES) {
        this.records.splice(0, this.records.length - MAX_HISTORY_ENTRIES)
      }
      if (this.persist) {
        appendPromptHistoryRecord(record, this.homeDir)
      }
    }
    this.resetCursor()
  }

  /**
   * Removes the most recent entry in memory if it matches `prompt` (used by
   * pre-TTFT `Esc` abort auto-restore to prevent duplicate history entries).
   */
  removeLastIfMatches(prompt: string): boolean {
    const trimmed = prompt.trim()
    if (trimmed.length === 0 || this.records.length === 0) return false
    const last = this.records[this.records.length - 1]
    if (!last || last.display !== trimmed) return false
    this.records.pop()
    this.resetCursor()
    return true
  }

  previousRecord(
    currentDraft: string,
    modeFilter?: PromptHistoryMode
  ): PromptHistoryRecord | undefined {
    if (this.records.length === 0) return undefined
    if (this.cursor === this.records.length) {
      this.savedDraft = currentDraft
    }
    if (!modeFilter) {
      if (this.cursor > 0) {
        this.cursor -= 1
      }
      return this.records[this.cursor]
    }
    for (let i = this.cursor - 1; i >= 0; i -= 1) {
      const rec = this.records[i]!
      if ((rec.mode ?? classifyPromptMode(rec.display)) === modeFilter) {
        this.cursor = i
        return rec
      }
    }
    return this.cursor < this.records.length ? this.records[this.cursor] : undefined
  }

  nextRecord(modeFilter?: PromptHistoryMode): PromptHistoryRecord | string | undefined {
    if (this.cursor >= this.records.length) return undefined
    if (!modeFilter) {
      this.cursor += 1
      if (this.cursor === this.records.length) {
        const draft = this.savedDraft
        this.savedDraft = ""
        return draft
      }
      return this.records[this.cursor]
    }
    for (let i = this.cursor + 1; i < this.records.length; i += 1) {
      const rec = this.records[i]!
      if ((rec.mode ?? classifyPromptMode(rec.display)) === modeFilter) {
        this.cursor = i
        return rec
      }
    }
    this.cursor = this.records.length
    const draft = this.savedDraft
    this.savedDraft = ""
    return draft
  }

  previous(currentDraft: string, modeFilter?: PromptHistoryMode): string | undefined {
    return this.previousRecord(currentDraft, modeFilter)?.display
  }

  next(modeFilter?: PromptHistoryMode): string | undefined {
    const res = this.nextRecord(modeFilter)
    if (res === undefined) return undefined
    return typeof res === "string" ? res : res.display
  }
}
