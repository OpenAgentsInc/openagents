/**
 * Layer 2 — Automatic turn-keyed pre-edit file snapshots and coherent `/rewind` rollback.
 *
 * Works identically inside and outside Git repositories (complementing `gitCheckpointer.ts`):
 * - Immediately before `write` or `edit` mutates a file on disk, snapshots the pre-edit state
 *   (`existed: false` for newly created files, or a SHA-256 content-addressed backup blob under
 *   `~/.openagents/psionic-code/sessions/<sessionId>/snapshots/blobs/<sha256>` for existing files).
 * - Keys every turn snapshot by turn index, transcript head UUID, `session.history.length`, and
 *   cloned pre-turn `FileStateCache`, so `/rewind` (alias `/undo`) can atomically restore disk
 *   files, rewind `session.history`, and synchronize `FileStateCache` in `--both`, `--code-only`,
 *   or `--conversation-only` mode.
 */
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  computeFileContentHash,
  normalizeFileStatePath,
  type FileStateCache
} from "@openagentsinc/agent/tools/fileStateCache.ts"
import { PSIONIC_TURN_SNAPSHOTS_SCHEMA } from "@openagentsinc/shared/psionic-code-wire.ts"
import type { ChatMessage } from "./provider.ts"
import { resolveSessionsDir } from "./transcript.ts"
import { computeMyersDiff } from "../tui/diff.ts"

export const DEFAULT_MAX_TURN_SNAPSHOTS = 100
export const DEFAULT_MAX_SNAPSHOT_BLOB_BYTES = 16 * 1024 * 1024 // 16 MiB per file
export const DEFAULT_MAX_SNAPSHOT_STORE_BYTES = 100 * 1024 * 1024 // 100 MiB total blobs

export type RewindMode = "both" | "code-only" | "conversation-only"

export interface FilePreEditSnapshot {
  readonly filePath: string
  readonly existed: boolean
  readonly contentHash?: string | undefined
  readonly mode?: number | undefined
  readonly size?: number | undefined
  readonly capturedAt: string
}

export interface PendingPreEditSnapshot {
  readonly filePath: string
  readonly existed: boolean
  readonly contentHash?: string | undefined
  readonly mode?: number | undefined
  readonly size?: number | undefined
  readonly capturedAt: string
  readonly buffer?: Buffer | undefined
}

export interface TurnSnapshotSummary {
  readonly id: string
  readonly turn: number
  readonly transcriptHeadUuid: string | null
  readonly userPromptUuid?: string | undefined
  readonly historyLengthBefore: number
  readonly turnsBefore: number
  readonly promptPreview: string
  readonly startedAt: string
  readonly committed: boolean
  readonly files: Readonly<Record<string, FilePreEditSnapshot>>
}

interface InternalTurnSnapshot {
  readonly id: string
  readonly turn: number
  readonly transcriptHeadUuid: string | null
  userPromptUuid?: string | undefined
  readonly historyLengthBefore: number
  readonly historyBefore?: ReadonlyArray<ChatMessage> | undefined
  readonly turnsBefore: number
  readonly promptPreview: string
  readonly startedAt: string
  committed: boolean
  readonly files: Map<string, FilePreEditSnapshot>
  readonly fileStateCacheBefore?: FileStateCache | undefined
}

export interface TurnSnapshotStoreOptions {
  readonly sessionId: string
  readonly homeDir?: string | undefined
  readonly snapshotDir?: string | undefined
  readonly maxTurns?: number | undefined
  readonly maxBlobBytes?: number | undefined
  readonly maxStoreBytes?: number | undefined
}

export type RewindSelector =
  | { readonly kind: "steps"; readonly steps: number }
  | { readonly kind: "turn-id"; readonly id: string; readonly turn: number }
  | { readonly kind: "to-turn"; readonly turn: number }

export type ParsedRewindCommand =
  | { readonly kind: "list" }
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "rewind"
      readonly selector: RewindSelector
      readonly mode: RewindMode
      readonly explicitTarget: boolean
    }
  | {
      readonly kind: "checkpoint"
      readonly checkpointId: string
      readonly mode: RewindMode
    }

export interface TurnRewindResult {
  readonly ok: boolean
  readonly mode: RewindMode
  readonly message: string
  readonly targetTurn?: number | undefined
  readonly targetTranscriptHeadUuid?: string | null | undefined
  readonly targetHistoryLength?: number | undefined
  readonly targetHistorySnapshot?: ReadonlyArray<ChatMessage> | undefined
  readonly targetTurnsCount?: number | undefined
  readonly rewoundTurns: number
  readonly restoredFiles: ReadonlyArray<string>
  readonly removedFiles: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
}

export type FileDiffStatStatus = "modified" | "created" | "deleted" | "unchanged" | "binary"

export interface FileDiffStat {
  readonly filePath: string
  readonly displayPath: string
  readonly status: FileDiffStatStatus
  readonly addedLines: number
  readonly removedLines: number
}

export interface TurnDiffStats {
  readonly targetTurn: number
  readonly turnsCount: number
  readonly filesChanged: number
  readonly addedLines: number
  readonly removedLines: number
  readonly files: ReadonlyArray<FileDiffStat>
  readonly summary: string
}

export function formatTurnDiffStatsSummary(stats: {
  readonly filesChanged: number
  readonly addedLines: number
  readonly removedLines: number
}): string {
  if (stats.filesChanged <= 0) return "no file changes"
  const fileWord = stats.filesChanged === 1 ? "file" : "files"
  return `${stats.filesChanged} ${fileWord} · +${stats.addedLines} -${stats.removedLines}`
}

function isBinaryBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8192)
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true
  }
  return false
}

function splitDiffLines(text: string): ReadonlyArray<string> {
  if (text.length === 0) return []
  const normalized = text.replace(/\r\n/g, "\n")
  const trimmedTrailing = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized
  if (trimmedTrailing.length === 0) return []
  return trimmedTrailing.split("\n")
}

export const REWIND_USAGE = [
  "Usage: /rewind [n|turn-N|turn N|checkpoint-id|list] [--both|--code-only|--conversation-only]",
  "  /rewind                  Undo the last turn (files + conversation)",
  "  /rewind 2                Undo the last 2 turns (files + conversation)",
  "  /rewind turn-1           Rewind to before turn 1",
  "  /rewind turn 1           Rewind back to the end of turn 1",
  "  /rewind --code-only      Restore disk files only, keep conversation history",
  "  /rewind --conversation-only  Rewind conversation history only, leave disk untouched",
  "  /rewind list             List available turn snapshots",
  "  /undo                    Alias for /rewind (also supports git checkpoint IDs)"
].join("\n")

function sanitizeSessionSegment(sessionId: string): string {
  const cleaned = sessionId.trim().replace(/[^a-zA-Z0-9._-]+/g, "-")
  return cleaned.length > 0 ? cleaned : "psionic-session"
}

export function resolveTurnSnapshotsDir(options: {
  readonly sessionId: string
  readonly homeDir?: string | undefined
  readonly snapshotDir?: string | undefined
}): string {
  if (options.snapshotDir && options.snapshotDir.trim().length > 0) {
    return path.resolve(options.snapshotDir)
  }
  return path.join(
    resolveSessionsDir(options.homeDir),
    sanitizeSessionSegment(options.sessionId),
    "snapshots"
  )
}

export function parseRewindArgs(rawArgs: string): ParsedRewindCommand {
  const tokens = rawArgs
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)

  let mode: RewindMode = "both"
  const positional: Array<string> = []

  for (const token of tokens) {
    const lower = token.toLowerCase()
    if (lower === "--both") {
      mode = "both"
      continue
    }
    if (lower === "--code-only" || lower === "--code" || lower === "--files-only") {
      mode = "code-only"
      continue
    }
    if (
      lower === "--conversation-only" ||
      lower === "--conversation" ||
      lower === "--chat-only" ||
      lower === "--history-only"
    ) {
      mode = "conversation-only"
      continue
    }
    if (token.startsWith("--")) {
      return {
        kind: "error",
        message: `Unknown /rewind flag '${token}'.\n${REWIND_USAGE}`
      }
    }
    positional.push(token)
  }

  if (positional.length === 0) {
    return {
      kind: "rewind",
      selector: { kind: "steps", steps: 1 },
      mode,
      explicitTarget: false
    }
  }

  const first = positional[0]!
  const firstLower = first.toLowerCase()

  if (positional.length === 1 && (firstLower === "list" || firstLower === "status")) {
    return { kind: "list" }
  }
  if (positional.length === 1 && firstLower === "help") {
    return { kind: "help" }
  }

  if (positional.length === 2 && (firstLower === "turn" || firstLower === "to")) {
    const second = positional[1]!
    if (/^\d+$/.test(second)) {
      const turnNum = Number.parseInt(second, 10)
      return {
        kind: "rewind",
        selector: { kind: "to-turn", turn: turnNum },
        mode,
        explicitTarget: true
      }
    }
    return {
      kind: "error",
      message: `Invalid turn target '${second}'. Expected a non-negative turn number.\n${REWIND_USAGE}`
    }
  }

  if (positional.length > 1) {
    return {
      kind: "error",
      message: `Too many arguments for /rewind: '${positional.join(" ")}'.\n${REWIND_USAGE}`
    }
  }

  if (/^\d+$/.test(first)) {
    const parsedNum = Number.parseInt(first, 10)
    if (parsedNum === 0) {
      return {
        kind: "rewind",
        selector: { kind: "to-turn", turn: 0 },
        mode,
        explicitTarget: true
      }
    }
    return {
      kind: "rewind",
      selector: { kind: "steps", steps: parsedNum },
      mode,
      explicitTarget: true
    }
  }

  const turnIdMatch = /^(?:turn[-:]?|t)(\d+)$/i.exec(first)
  if (turnIdMatch && turnIdMatch[1]) {
    const turnNum = Number.parseInt(turnIdMatch[1], 10)
    if (turnNum === 0) {
      return {
        kind: "rewind",
        selector: { kind: "to-turn", turn: 0 },
        mode,
        explicitTarget: true
      }
    }
    return {
      kind: "rewind",
      selector: { kind: "turn-id", id: `turn-${turnNum}`, turn: turnNum },
      mode,
      explicitTarget: true
    }
  }

  return {
    kind: "checkpoint",
    checkpointId: first,
    mode
  }
}

export class TurnSnapshotStore {
  private sessionId: string
  private readonly homeDir: string | undefined
  private readonly snapshotDirOverride: string | undefined
  private readonly maxTurns: number
  private readonly maxBlobBytes: number
  private readonly maxStoreBytes: number
  private snapshotDir: string
  private materialized = false
  private readonly snapshots: Array<InternalTurnSnapshot> = []

  constructor(options: TurnSnapshotStoreOptions) {
    this.sessionId = options.sessionId
    this.homeDir = options.homeDir
    this.snapshotDirOverride = options.snapshotDir
    this.maxTurns =
      options.maxTurns !== undefined && Number.isFinite(options.maxTurns) && options.maxTurns >= 1
        ? Math.floor(options.maxTurns)
        : DEFAULT_MAX_TURN_SNAPSHOTS
    this.maxBlobBytes =
      options.maxBlobBytes !== undefined &&
      Number.isFinite(options.maxBlobBytes) &&
      options.maxBlobBytes >= 1
        ? Math.floor(options.maxBlobBytes)
        : DEFAULT_MAX_SNAPSHOT_BLOB_BYTES
    this.maxStoreBytes =
      options.maxStoreBytes !== undefined &&
      Number.isFinite(options.maxStoreBytes) &&
      options.maxStoreBytes >= 1
        ? Math.floor(options.maxStoreBytes)
        : DEFAULT_MAX_SNAPSHOT_STORE_BYTES
    this.snapshotDir = resolveTurnSnapshotsDir({
      sessionId: this.sessionId,
      homeDir: this.homeDir,
      snapshotDir: this.snapshotDirOverride
    })
  }

  getSnapshotDir(): string {
    return this.snapshotDir
  }

  getBlobsDir(): string {
    return path.join(this.snapshotDir, "blobs")
  }

  count(): number {
    return this.snapshots.length
  }

  listTurns(): ReadonlyArray<TurnSnapshotSummary> {
    return this.snapshots.map((snap) => ({
      id: snap.id,
      turn: snap.turn,
      transcriptHeadUuid: snap.transcriptHeadUuid,
      ...(snap.userPromptUuid !== undefined ? { userPromptUuid: snap.userPromptUuid } : {}),
      historyLengthBefore: snap.historyLengthBefore,
      turnsBefore: snap.turnsBefore,
      promptPreview: snap.promptPreview,
      startedAt: snap.startedAt,
      committed: snap.committed,
      files: Object.fromEntries(snap.files.entries())
    }))
  }

  rebindSession(nextSessionId: string): void {
    this.sessionId = nextSessionId
    this.snapshotDir = resolveTurnSnapshotsDir({
      sessionId: this.sessionId,
      homeDir: this.homeDir,
      snapshotDir: this.snapshotDirOverride
    })
    this.materialized = false
    this.snapshots.length = 0
  }

  clear(): void {
    this.snapshots.length = 0
    if (this.materialized) {
      this.persistManifest()
    }
  }

  beginTurn(input: {
    readonly turn: number
    readonly historyLengthBefore: number
    readonly historyBefore?: ReadonlyArray<ChatMessage> | undefined
    readonly turnsBefore: number
    readonly transcriptHeadUuid: string | null
    readonly promptPreview: string
    readonly fileStateCacheBefore?: FileStateCache | undefined
  }): TurnSnapshotSummary {
    // If an uncommitted snapshot for this same turn index exists, replace it cleanly.
    const existingIdx = this.snapshots.findIndex((s) => s.turn === input.turn && !s.committed)
    if (existingIdx >= 0) {
      this.snapshots.splice(existingIdx, 1)
    }

    const preview = input.promptPreview.replace(/\s+/g, " ").trim().slice(0, 80)
    const entry: InternalTurnSnapshot = {
      id: `turn-${input.turn}`,
      turn: input.turn,
      transcriptHeadUuid: input.transcriptHeadUuid,
      historyLengthBefore: input.historyLengthBefore,
      historyBefore: input.historyBefore,
      turnsBefore: input.turnsBefore,
      promptPreview: preview,
      startedAt: new Date().toISOString(),
      committed: false,
      files: new Map(),
      fileStateCacheBefore: input.fileStateCacheBefore
    }
    this.snapshots.push(entry)
    this.evictExcessTurns()

    return {
      id: entry.id,
      turn: entry.turn,
      transcriptHeadUuid: entry.transcriptHeadUuid,
      historyLengthBefore: entry.historyLengthBefore,
      turnsBefore: entry.turnsBefore,
      promptPreview: entry.promptPreview,
      startedAt: entry.startedAt,
      committed: entry.committed,
      files: {}
    }
  }

  setUserPromptUuid(turn: number, uuid: string | null | undefined): void {
    if (!uuid) return
    const snap = this.findInternalTurn(turn)
    if (snap) {
      snap.userPromptUuid = uuid
    }
  }

  finishTurn(turn: number): void {
    const snap = this.findInternalTurn(turn)
    if (!snap) return
    snap.committed = true
    if (this.materialized) {
      this.persistManifest()
    }
  }

  /**
   * Remove an uncommitted turn snapshot if it performed zero file mutations (e.g. a turn
   * that aborted or errored before touching disk or history).
   */
  discardIfEmptyAndUncommitted(turn: number): void {
    const idx = this.snapshots.findIndex((s) => s.turn === turn && !s.committed && s.files.size === 0)
    if (idx >= 0) {
      this.snapshots.splice(idx, 1)
    }
  }

  /**
   * Capture a file's pre-edit state in memory immediately before `write` or `edit` runs.
   * Returns `undefined` if this turn already captured an earlier pre-edit state for the file.
   */
  preparePreEditSnapshot(turn: number, filePath: string): PendingPreEditSnapshot | undefined {
    const snap = this.findInternalTurn(turn)
    const canonicalPath = normalizeFileStatePath(filePath)
    if (snap?.files.has(canonicalPath)) {
      return undefined
    }
    const capturedAt = new Date().toISOString()
    if (!fs.existsSync(canonicalPath)) {
      return {
        filePath: canonicalPath,
        existed: false,
        capturedAt
      }
    }
    try {
      const stat = fs.statSync(canonicalPath)
      if (!stat.isFile()) return undefined
      if (stat.size > this.maxBlobBytes) {
        return undefined
      }
      const buffer = fs.readFileSync(canonicalPath)
      const contentHash = computeFileContentHash(buffer)
      return {
        filePath: canonicalPath,
        existed: true,
        contentHash,
        mode: stat.mode & 0o777,
        size: stat.size,
        capturedAt,
        buffer
      }
    } catch {
      return undefined
    }
  }

  /**
   * Commit a prepared pre-edit snapshot after a file mutation succeeded, writing its
   * SHA-256 content-addressed backup blob (deduped) under `<snapshotDir>/blobs/<sha256>`.
   */
  commitPreEditSnapshot(turn: number, pending: PendingPreEditSnapshot): boolean {
    const snap = this.findInternalTurn(turn)
    if (!snap) return false
    if (snap.files.has(pending.filePath)) return false

    if (pending.existed) {
      if (!pending.contentHash || !pending.buffer) return false
      try {
        this.writeBlobIfMissing(pending.contentHash, pending.buffer)
      } catch {
        return false
      }
      snap.files.set(pending.filePath, {
        filePath: pending.filePath,
        existed: true,
        contentHash: pending.contentHash,
        mode: pending.mode,
        size: pending.size,
        capturedAt: pending.capturedAt
      })
    } else {
      snap.files.set(pending.filePath, {
        filePath: pending.filePath,
        existed: false,
        capturedAt: pending.capturedAt
      })
    }

    this.pruneBlobStoreIfNeeded()
    this.persistManifest()
    return true
  }

  /**
   * Execute a coherent rewind across one or more turns.
   */
  rewind(options: {
    readonly selector: RewindSelector
    readonly mode: RewindMode
    readonly fileStateCache?: FileStateCache | undefined
    readonly cwd?: string | undefined
  }): TurnRewindResult {
    const { selector, mode, fileStateCache, cwd } = options
    if (this.snapshots.length === 0) {
      return {
        ok: false,
        mode,
        message: "No turn snapshots available to rewind.",
        rewoundTurns: 0,
        restoredFiles: [],
        removedFiles: [],
        warnings: []
      }
    }

    let startIndex = -1
    if (selector.kind === "steps") {
      if (selector.steps <= 0 || !Number.isFinite(selector.steps)) {
        return {
          ok: false,
          mode,
          message: `Invalid rewind step count: ${selector.steps}.`,
          rewoundTurns: 0,
          restoredFiles: [],
          removedFiles: [],
          warnings: []
        }
      }
      if (selector.steps > this.snapshots.length) {
        return {
          ok: false,
          mode,
          message: `Cannot rewind ${selector.steps} turn(s); only ${this.snapshots.length} turn(s) available.`,
          rewoundTurns: 0,
          restoredFiles: [],
          removedFiles: [],
          warnings: []
        }
      }
      startIndex = this.snapshots.length - selector.steps
    } else if (selector.kind === "turn-id") {
      startIndex = this.snapshots.findIndex(
        (s) => s.id === selector.id || s.turn === selector.turn
      )
      if (startIndex < 0) {
        return {
          ok: false,
          mode,
          message: `Turn snapshot '${selector.id}' not found. Run /rewind list to see available turns.`,
          rewoundTurns: 0,
          restoredFiles: [],
          removedFiles: [],
          warnings: []
        }
      }
    } else {
      // selector.kind === "to-turn": keep turns <= selector.turn, undo turns > selector.turn
      if (selector.turn === 0) {
        startIndex = 0
      } else {
        startIndex = this.snapshots.findIndex((s) => s.turn > selector.turn)
        if (startIndex < 0) {
          const latest = this.snapshots[this.snapshots.length - 1]
          return {
            ok: false,
            mode,
            message:
              latest && selector.turn === latest.turn
                ? `Already at turn ${selector.turn}; nothing to rewind.`
                : `Turn ${selector.turn} not found. Run /rewind list to see available turns.`,
            rewoundTurns: 0,
            restoredFiles: [],
            removedFiles: [],
            warnings: []
          }
        }
      }
    }

    const turnsToUndo = this.snapshots.slice(startIndex)
    const earliest = turnsToUndo[0]!
    const rewoundTurns = turnsToUndo.length
    const targetTurn = earliest.turnsBefore

    // Compute the earliest pre-edit snapshot for every file mutated across the undone turns.
    const earliestFileSnapshots = new Map<string, FilePreEditSnapshot>()
    for (const snap of turnsToUndo) {
      for (const [filePath, fileSnap] of snap.files) {
        if (!earliestFileSnapshots.has(filePath)) {
          earliestFileSnapshots.set(filePath, fileSnap)
        }
      }
    }

    const restoredFiles: Array<string> = []
    const removedFiles: Array<string> = []
    const warnings: Array<string> = []

    const shouldRestoreCode = mode === "both" || mode === "code-only"
    const shouldRewindConversation = mode === "both" || mode === "conversation-only"

    if (shouldRestoreCode) {
      for (const [filePath, fileSnap] of earliestFileSnapshots) {
        if (!fileSnap.existed) {
          try {
            if (fs.existsSync(filePath)) {
              fs.rmSync(filePath, { force: true })
            }
            removedFiles.push(filePath)
          } catch (err) {
            warnings.push(
              `Failed to remove ${formatDisplayPath(cwd, filePath)}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        } else {
          if (!fileSnap.contentHash) {
            warnings.push(`Missing snapshot hash for ${formatDisplayPath(cwd, filePath)}.`)
            continue
          }
          const blobPath = this.resolveBlobPath(fileSnap.contentHash)
          if (!fs.existsSync(blobPath)) {
            warnings.push(
              `Missing snapshot blob for ${formatDisplayPath(cwd, filePath)} (${fileSnap.contentHash.slice(0, 12)}).`
            )
            continue
          }
          try {
            const content = fs.readFileSync(blobPath)
            fs.mkdirSync(path.dirname(filePath), { recursive: true })
            const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.rewind.tmp`
            fs.writeFileSync(tmpPath, content)
            if (fileSnap.mode !== undefined) {
              try {
                fs.chmodSync(tmpPath, fileSnap.mode)
              } catch {
                // Best-effort mode restore
              }
            }
            fs.renameSync(tmpPath, filePath)
            restoredFiles.push(filePath)
          } catch (err) {
            warnings.push(
              `Failed to restore ${formatDisplayPath(cwd, filePath)}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }
      }
    }

    // Coherently synchronize FileStateCache with the post-rewind disk and conversation state.
    if (fileStateCache) {
      if (mode === "both") {
        if (earliest.fileStateCacheBefore) {
          fileStateCache.restoreFrom(earliest.fileStateCacheBefore)
        }
        for (const restoredPath of restoredFiles) {
          fileStateCache.syncRestoredFile(restoredPath)
        }
        for (const removedPath of removedFiles) {
          fileStateCache.delete(removedPath)
        }
      } else if (mode === "code-only") {
        for (const restoredPath of restoredFiles) {
          fileStateCache.delete(restoredPath)
        }
        for (const removedPath of removedFiles) {
          fileStateCache.delete(removedPath)
        }
      } else if (mode === "conversation-only") {
        if (earliest.fileStateCacheBefore) {
          fileStateCache.restoreFrom(earliest.fileStateCacheBefore)
        }
      }
    }

    // Update the turn snapshot stack.
    if (shouldRewindConversation) {
      this.snapshots.splice(startIndex)
    } else {
      // `--code-only`: disk mutations for those turns are undone while conversation remains.
      for (const snap of turnsToUndo) {
        snap.files.clear()
      }
    }

    if (this.materialized) {
      this.pruneUnreferencedBlobs()
      this.persistManifest()
    }

    const parts: Array<string> = []
    if (shouldRestoreCode) {
      if (restoredFiles.length > 0) {
        parts.push(
          `restored ${restoredFiles.length} file${restoredFiles.length === 1 ? "" : "s"}`
        )
      }
      if (removedFiles.length > 0) {
        parts.push(
          `removed ${removedFiles.length} new file${removedFiles.length === 1 ? "" : "s"}`
        )
      }
      if (restoredFiles.length === 0 && removedFiles.length === 0) {
        parts.push("no file changes to revert")
      }
    }
    if (shouldRewindConversation) {
      parts.push(`rewound conversation to turn ${targetTurn}`)
    }
    const modeSuffix = mode === "both" ? "" : ` [${mode}]`
    const turnWord = rewoundTurns === 1 ? "turn" : "turns"
    let message = `Rewound ${rewoundTurns} ${turnWord}${modeSuffix}: ${parts.join(", ")}.`
    if (warnings.length > 0) {
      message += `\nWarnings:\n${warnings.map((w) => `  - ${w}`).join("\n")}`
    }

    return {
      ok: warnings.length === 0,
      mode,
      message,
      targetTurn,
      targetTranscriptHeadUuid: earliest.transcriptHeadUuid,
      targetHistoryLength: earliest.historyLengthBefore,
      targetHistorySnapshot: earliest.historyBefore,
      targetTurnsCount: earliest.turnsBefore,
      rewoundTurns,
      restoredFiles,
      removedFiles,
      warnings
    }
  }

  /**
   * Compute live `+N -M` line and per-file diff statistics comparing the earliest
   * pre-edit snapshot from `turn` onwards against the current files on disk.
   *
   * - `inclusive: true` (default): measures all file mutations made during turns `>= turn`
   *   (i.e. what would be reverted when rewinding to BEFORE `turn`, matching selecting
   *   `turn` in the interactive Rewind modal).
   * - `inclusive: false`: measures all file mutations made strictly after `turn` (`> turn`,
   *   matching `/rewind turn <turn>`).
   */
  getDiffStatsSinceTurn(
    turn: number,
    options?: { readonly cwd?: string | undefined; readonly inclusive?: boolean | undefined }
  ): TurnDiffStats {
    const inclusive = options?.inclusive !== false
    const startIndex = this.snapshots.findIndex((s) =>
      inclusive ? s.turn >= turn : s.turn > turn
    )
    if (startIndex < 0) {
      return {
        targetTurn: turn,
        turnsCount: 0,
        filesChanged: 0,
        addedLines: 0,
        removedLines: 0,
        files: [],
        summary: "no file changes"
      }
    }
    return this.computeDiffStatsFromIndex(startIndex, turn, options?.cwd)
  }

  /**
   * Compute live `+N -M` diff statistics for an arbitrary `RewindSelector`.
   */
  getDiffStatsForSelector(
    selector: RewindSelector,
    options?: { readonly cwd?: string | undefined }
  ): TurnDiffStats {
    if (this.snapshots.length === 0) {
      return {
        targetTurn: 0,
        turnsCount: 0,
        filesChanged: 0,
        addedLines: 0,
        removedLines: 0,
        files: [],
        summary: "no file changes"
      }
    }
    let startIndex = -1
    let targetTurn = 0
    if (selector.kind === "steps") {
      const clampedSteps = Math.max(1, Math.min(this.snapshots.length, Math.floor(selector.steps)))
      startIndex = this.snapshots.length - clampedSteps
      targetTurn = this.snapshots[startIndex]?.turn ?? 0
    } else if (selector.kind === "turn-id") {
      startIndex = this.snapshots.findIndex(
        (s) => s.id === selector.id || s.turn === selector.turn
      )
      targetTurn = selector.turn
    } else {
      targetTurn = selector.turn
      startIndex =
        selector.turn === 0
          ? 0
          : this.snapshots.findIndex((s) => s.turn > selector.turn)
    }

    if (startIndex < 0) {
      return {
        targetTurn,
        turnsCount: 0,
        filesChanged: 0,
        addedLines: 0,
        removedLines: 0,
        files: [],
        summary: "no file changes"
      }
    }
    return this.computeDiffStatsFromIndex(startIndex, targetTurn, options?.cwd)
  }

  private computeDiffStatsFromIndex(
    startIndex: number,
    targetTurn: number,
    cwd?: string
  ): TurnDiffStats {
    const turnsSince = this.snapshots.slice(startIndex)
    const earliestFileSnapshots = new Map<string, FilePreEditSnapshot>()
    for (const snap of turnsSince) {
      for (const [filePath, fileSnap] of snap.files) {
        if (!earliestFileSnapshots.has(filePath)) {
          earliestFileSnapshots.set(filePath, fileSnap)
        }
      }
    }

    const fileStats: Array<FileDiffStat> = []
    let totalAdded = 0
    let totalRemoved = 0
    let filesChanged = 0

    for (const [filePath, fileSnap] of earliestFileSnapshots) {
      const displayPath = formatDisplayPath(cwd, filePath)
      const existsNow = fs.existsSync(filePath)

      if (!fileSnap.existed) {
        if (!existsNow) {
          fileStats.push({
            filePath,
            displayPath,
            status: "unchanged",
            addedLines: 0,
            removedLines: 0
          })
          continue
        }
        try {
          const currentBuf = fs.readFileSync(filePath)
          if (isBinaryBuffer(currentBuf)) {
            filesChanged += 1
            fileStats.push({
              filePath,
              displayPath,
              status: "binary",
              addedLines: 0,
              removedLines: 0
            })
            continue
          }
          const lines = splitDiffLines(currentBuf.toString("utf8"))
          const added = lines.length
          totalAdded += added
          filesChanged += 1
          fileStats.push({
            filePath,
            displayPath,
            status: "created",
            addedLines: added,
            removedLines: 0
          })
        } catch {
          fileStats.push({
            filePath,
            displayPath,
            status: "unchanged",
            addedLines: 0,
            removedLines: 0
          })
        }
        continue
      }

      // Pre-edit file existed: read its snapshot blob
      let oldBuf: Buffer | undefined
      if (fileSnap.contentHash) {
        const blobPath = this.resolveBlobPath(fileSnap.contentHash)
        if (fs.existsSync(blobPath)) {
          try {
            oldBuf = fs.readFileSync(blobPath)
          } catch {
            oldBuf = undefined
          }
        }
      }

      if (!existsNow) {
        if (oldBuf && !isBinaryBuffer(oldBuf)) {
          const removed = splitDiffLines(oldBuf.toString("utf8")).length
          totalRemoved += removed
          filesChanged += 1
          fileStats.push({
            filePath,
            displayPath,
            status: "deleted",
            addedLines: 0,
            removedLines: removed
          })
        } else {
          filesChanged += 1
          fileStats.push({
            filePath,
            displayPath,
            status: oldBuf ? "binary" : "deleted",
            addedLines: 0,
            removedLines: 0
          })
        }
        continue
      }

      try {
        const currentBuf = fs.readFileSync(filePath)
        if (!oldBuf) {
          fileStats.push({
            filePath,
            displayPath,
            status: "unchanged",
            addedLines: 0,
            removedLines: 0
          })
          continue
        }
        if (oldBuf.equals(currentBuf)) {
          fileStats.push({
            filePath,
            displayPath,
            status: "unchanged",
            addedLines: 0,
            removedLines: 0
          })
          continue
        }
        if (isBinaryBuffer(oldBuf) || isBinaryBuffer(currentBuf)) {
          filesChanged += 1
          fileStats.push({
            filePath,
            displayPath,
            status: "binary",
            addedLines: 0,
            removedLines: 0
          })
          continue
        }
        const oldLines = splitDiffLines(oldBuf.toString("utf8"))
        const newLines = splitDiffLines(currentBuf.toString("utf8"))
        const ops = computeMyersDiff(oldLines, newLines)
        let added = 0
        let removed = 0
        for (const op of ops) {
          if (op.kind === "add") added += 1
          else if (op.kind === "del") removed += 1
        }
        totalAdded += added
        totalRemoved += removed
        if (added > 0 || removed > 0 || !oldBuf.equals(currentBuf)) {
          filesChanged += 1
          fileStats.push({
            filePath,
            displayPath,
            status: "modified",
            addedLines: added,
            removedLines: removed
          })
        } else {
          fileStats.push({
            filePath,
            displayPath,
            status: "unchanged",
            addedLines: 0,
            removedLines: 0
          })
        }
      } catch {
        fileStats.push({
          filePath,
          displayPath,
          status: "unchanged",
          addedLines: 0,
          removedLines: 0
        })
      }
    }

    fileStats.sort((a, b) => a.displayPath.localeCompare(b.displayPath))
    return {
      targetTurn,
      turnsCount: turnsSince.length,
      filesChanged,
      addedLines: totalAdded,
      removedLines: totalRemoved,
      files: fileStats,
      summary: formatTurnDiffStatsSummary({
        filesChanged,
        addedLines: totalAdded,
        removedLines: totalRemoved
      })
    }
  }

  formatTurnList(cwd?: string): string {
    if (this.snapshots.length === 0) {
      return "No turn snapshots recorded in this session yet."
    }
    const lines: Array<string> = [`Turn snapshots (${this.snapshots.length}):`]
    for (const snap of this.snapshots) {
      const fileCount = snap.files.size
      const fileLabel =
        fileCount === 0
          ? "no file edits"
          : `${fileCount} file${fileCount === 1 ? "" : "s"} (${[...snap.files.keys()]
              .slice(0, 3)
              .map((p) => formatDisplayPath(cwd, p))
              .join(", ")}${fileCount > 3 ? ", …" : ""})`
      const promptPart = snap.promptPreview.length > 0 ? ` — "${snap.promptPreview}"` : ""
      lines.push(`  ${snap.id.padEnd(8, " ")} ${fileLabel}${promptPart}`)
    }
    lines.push("")
    lines.push("Rewind with: /rewind [n|turn-N] [--both|--code-only|--conversation-only]")
    return lines.join("\n")
  }

  private findInternalTurn(turn: number): InternalTurnSnapshot | undefined {
    for (let i = this.snapshots.length - 1; i >= 0; i -= 1) {
      const snap = this.snapshots[i]
      if (snap && snap.turn === turn) return snap
    }
    return undefined
  }

  private resolveBlobPath(contentHash: string): string {
    return path.join(this.getBlobsDir(), contentHash)
  }

  private ensureDirs(): void {
    const blobsDir = this.getBlobsDir()
    fs.mkdirSync(blobsDir, { recursive: true, mode: 0o700 })
    this.materialized = true
  }

  private writeBlobIfMissing(contentHash: string, buffer: Buffer): void {
    this.ensureDirs()
    const blobPath = this.resolveBlobPath(contentHash)
    if (fs.existsSync(blobPath)) return
    const tmpPath = `${blobPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
    fs.writeFileSync(tmpPath, buffer, { mode: 0o600 })
    fs.renameSync(tmpPath, blobPath)
  }

  private evictExcessTurns(): void {
    if (this.snapshots.length <= this.maxTurns) return
    const overflow = this.snapshots.length - this.maxTurns
    this.snapshots.splice(0, overflow)
    if (this.materialized) {
      this.pruneUnreferencedBlobs()
    }
  }

  private referencedHashes(): Set<string> {
    const hashes = new Set<string>()
    for (const snap of this.snapshots) {
      for (const fileSnap of snap.files.values()) {
        if (fileSnap.contentHash) {
          hashes.add(fileSnap.contentHash)
        }
      }
    }
    return hashes
  }

  private pruneUnreferencedBlobs(): void {
    const blobsDir = this.getBlobsDir()
    if (!fs.existsSync(blobsDir)) return
    const keep = this.referencedHashes()
    try {
      for (const name of fs.readdirSync(blobsDir)) {
        if (keep.has(name) || name.endsWith(".tmp")) continue
        try {
          fs.rmSync(path.join(blobsDir, name), { force: true })
        } catch {
          // Best-effort cleanup
        }
      }
    } catch {
      // Ignore directory read errors
    }
  }

  private pruneBlobStoreIfNeeded(): void {
    const blobsDir = this.getBlobsDir()
    if (!fs.existsSync(blobsDir)) return
    let totalBytes = 0
    try {
      for (const name of fs.readdirSync(blobsDir)) {
        if (name.endsWith(".tmp")) continue
        try {
          totalBytes += fs.statSync(path.join(blobsDir, name)).size
        } catch {
          // ignore
        }
      }
    } catch {
      return
    }
    if (totalBytes <= this.maxStoreBytes) return
    // Evict oldest turns while keeping at least the most recent turn, then prune orphan blobs.
    while (this.snapshots.length > 1 && totalBytes > this.maxStoreBytes) {
      this.snapshots.shift()
      this.pruneUnreferencedBlobs()
      totalBytes = 0
      try {
        for (const name of fs.readdirSync(blobsDir)) {
          if (name.endsWith(".tmp")) continue
          try {
            totalBytes += fs.statSync(path.join(blobsDir, name)).size
          } catch {
            // ignore
          }
        }
      } catch {
        break
      }
    }
  }

  private persistManifest(): void {
    if (!this.materialized) return
    try {
      const manifestPath = path.join(this.snapshotDir, "manifest.json")
      const tmpPath = `${manifestPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
      const payload = {
        schema: PSIONIC_TURN_SNAPSHOTS_SCHEMA,
        sessionId: this.sessionId,
        updatedAt: new Date().toISOString(),
        turns: this.listTurns()
      }
      fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600
      })
      fs.renameSync(tmpPath, manifestPath)
    } catch {
      // Never crash chat on snapshot manifest I/O errors
    }
  }
}

function formatDisplayPath(cwd: string | undefined, filePath: string): string {
  if (!cwd) return filePath
  try {
    const rootReal = fs.realpathSync(cwd)
    const rel = path.relative(rootReal, filePath)
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel || "."
    }
  } catch {
    // Fall back to absolute path
  }
  return filePath
}
