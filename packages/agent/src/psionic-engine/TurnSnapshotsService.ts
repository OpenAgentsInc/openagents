/**
 * Turn-keyed pre-edit file snapshots, Myers diff statistics, and coherent `/rewind`
 * rollback (`TurnSnapshotsService`) for `PsionicEngine` (`#14899`).
 *
 * Works identically inside and outside Git repositories:
 * - Captures pre-edit state (`existed: false` or SHA-256 content-addressed `0o600` backup blob)
 *   before `write` / `edit` / `patch` mutates disk.
 * - Atomically restores disk files, rewinds conversation history, and synchronizes
 *   `FileStateCache` in `both`, `code-only`, or `conversation-only` modes.
 *
 * Pure local core — zero UI/TUI imports, zero cloud imports.
 */
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import {
  computeFileContentHash,
  normalizeFileStatePath,
  type FileStateCache
} from "../tools/fileStateCache.ts"
import type { EngineChatMessage } from "./contracts.ts"
import {
  DirtyCheckoutConflictError,
  checkDirtyCheckoutConflictsEffect,
  collectInProcessSiblingDescriptors,
  evaluateDirtyCheckoutConflicts,
  listRegisteredCheckoutSessions,
  normalizeCheckoutRealpath,
  registerActiveCheckoutSession,
  type CheckDirtyCheckoutConflictsEffectInput,
  type EvaluateDirtyCheckoutConflictsInput,
  type RegisteredCheckoutSession,
  type SiblingCheckoutSessionDescriptor,
  type SnapshotFileEntryLike,
  type SnapshotTurnSummaryLike
} from "./rewindCheckoutSafety.ts"
import { SessionEventBusConfig, SessionEventBusConfigNode } from "./SessionEventBus.ts"
import type { SessionCatalogServiceShape } from "./sqlite/sessionCatalogCodec.ts"
import { TaskRuntimeService } from "./TaskRuntimeService.ts"

export {
  DirtyCheckoutConflictError,
  checkDirtyCheckoutConflictsEffect,
  collectInProcessSiblingDescriptors,
  evaluateDirtyCheckoutConflicts,
  listRegisteredCheckoutSessions,
  normalizeCheckoutRealpath,
  registerActiveCheckoutSession,
  type CheckDirtyCheckoutConflictsEffectInput,
  type EvaluateDirtyCheckoutConflictsInput,
  type RegisteredCheckoutSession,
  type SiblingCheckoutSessionDescriptor,
  type SnapshotFileEntryLike,
  type SnapshotTurnSummaryLike
}

export const PSIONIC_TURN_SNAPSHOTS_SCHEMA = "psionic.turn-snapshots.v1" as const
export const DEFAULT_MAX_TURN_SNAPSHOTS = 100
export const DEFAULT_MAX_SNAPSHOT_BLOB_BYTES = 16 * 1024 * 1024
export const DEFAULT_MAX_SNAPSHOT_STORE_BYTES = 100 * 1024 * 1024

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

interface InternalTurnSnapshot<TMessage = EngineChatMessage> {
  readonly id: string
  readonly turn: number
  readonly transcriptHeadUuid: string | null
  userPromptUuid?: string | undefined
  readonly historyLengthBefore: number
  readonly historyBefore?: ReadonlyArray<TMessage> | undefined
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
      readonly force?: boolean | undefined
    }
  | {
      readonly kind: "checkpoint"
      readonly checkpointId: string
      readonly mode: RewindMode
      readonly force?: boolean | undefined
    }

export interface TurnRewindResult<TMessage = EngineChatMessage> {
  readonly ok: boolean
  readonly mode: RewindMode
  readonly message: string
  readonly targetTurn?: number | undefined
  readonly targetTranscriptHeadUuid?: string | null | undefined
  readonly targetHistoryLength?: number | undefined
  readonly targetHistorySnapshot?: ReadonlyArray<TMessage> | undefined
  readonly targetTurnsCount?: number | undefined
  readonly rewoundTurns: number
  readonly restoredFiles: ReadonlyArray<string>
  readonly removedFiles: ReadonlyArray<string>
  readonly conflictingFiles?: ReadonlyArray<string> | undefined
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

/**
 * Pure Myers-equivalent LCS line diff counter (O(N*D) bounded with linear histogram fallback
 * for huge files) so `TurnSnapshotStore` stays 100% decoupled from TUI rendering modules.
 */
function countLineAdditionsAndDeletions(
  oldLines: ReadonlyArray<string>,
  newLines: ReadonlyArray<string>
): { readonly added: number; readonly removed: number } {
  const n = oldLines.length
  const m = newLines.length
  if (n === 0) return { added: m, removed: 0 }
  if (m === 0) return { added: 0, removed: n }

  // Strip common prefix & suffix first
  let prefix = 0
  while (prefix < n && prefix < m && oldLines[prefix] === newLines[prefix]) {
    prefix += 1
  }
  let oldEnd = n
  let newEnd = m
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1
    newEnd -= 1
  }
  const remN = oldEnd - prefix
  const remM = newEnd - prefix
  if (remN === 0) return { added: remM, removed: 0 }
  if (remM === 0) return { added: 0, removed: remN }

  const maxD = remN + remM
  if (maxD <= 4_000) {
    const offset = maxD
    const v = new Int32Array(2 * maxD + 1)
    v.fill(-1)
    v[offset + 1] = 0
    for (let d = 0; d <= maxD; d += 1) {
      for (let k = -d; k <= d; k += 2) {
        const kIdx = offset + k
        let x: number
        if (k === -d || (k !== d && v[kIdx - 1]! < v[kIdx + 1]!)) {
          x = v[kIdx + 1]!
        } else {
          x = v[kIdx - 1]! + 1
        }
        let y = x - k
        while (x < remN && y < remM && oldLines[prefix + x] === newLines[prefix + y]) {
          x += 1
          y += 1
        }
        v[kIdx] = x
        if (x >= remN && y >= remM) {
          // edit distance d = added + removed, and remM - remN = added - removed
          const added = (d + (remM - remN)) / 2
          const removed = d - added
          return { added, removed }
        }
      }
    }
  }

  // Bounded multiset fallback for >4,000 changed lines
  const counts = new Map<string, number>()
  for (let i = prefix; i < oldEnd; i += 1) {
    const line = oldLines[i]!
    counts.set(line, (counts.get(line) ?? 0) + 1)
  }
  let shared = 0
  for (let j = prefix; j < newEnd; j += 1) {
    const line = newLines[j]!
    const prev = counts.get(line) ?? 0
    if (prev > 0) {
      counts.set(line, prev - 1)
      shared += 1
    }
  }
  return {
    added: remM - shared,
    removed: remN - shared
  }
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

function sanitizeSessionSegment(sessionId: string | undefined): string {
  const cleaned = (sessionId ?? "").trim().replace(/[^a-zA-Z0-9._-]+/g, "-")
  return cleaned.length > 0 ? cleaned : "psionic-session"
}

export function resolveDefaultSessionsDir(homeDir: string = os.homedir()): string {
  const envDir = process.env["PSIONIC_CONFIG_DIR"]?.trim()
  if (envDir && envDir.length > 0) {
    return path.join(path.resolve(envDir), "sessions")
  }
  return path.join(homeDir, ".openagents", "psionic-code", "sessions")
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
    resolveDefaultSessionsDir(options.homeDir),
    sanitizeSessionSegment(options.sessionId),
    "snapshots"
  )
}

export function normalizeProtocolRewindMode(
  mode?: "conversation" | "code" | "both" | RewindMode
): RewindMode {
  if (mode === "code" || mode === "code-only") return "code-only"
  if (mode === "conversation" || mode === "conversation-only") return "conversation-only"
  return "both"
}

export function parseRewindArgs(rawArgs: string): ParsedRewindCommand {
  const tokens = rawArgs
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)

  let mode: RewindMode = "both"
  let force = false
  const positional: Array<string> = []

  for (const token of tokens) {
    const lower = token.toLowerCase()
    if (lower === "--both") {
      mode = "both"
      continue
    }
    if (lower === "--force" || lower === "-f") {
      force = true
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

  const forceProp = force ? { force: true as const } : {}

  if (positional.length === 0) {
    return {
      kind: "rewind",
      selector: { kind: "steps", steps: 1 },
      mode,
      explicitTarget: false,
      ...forceProp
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
        explicitTarget: true,
        ...forceProp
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
        explicitTarget: true,
        ...forceProp
      }
    }
    return {
      kind: "rewind",
      selector: { kind: "steps", steps: parsedNum },
      mode,
      explicitTarget: true,
      ...forceProp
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
        explicitTarget: true,
        ...forceProp
      }
    }
    return {
      kind: "rewind",
      selector: { kind: "turn-id", id: `turn-${turnNum}`, turn: turnNum },
      mode,
      explicitTarget: true,
      ...forceProp
    }
  }

  return {
    kind: "checkpoint",
    checkpointId: first,
    mode,
    ...forceProp
  }
}

export class TurnSnapshotStore<TMessage = EngineChatMessage> {
  private sessionId: string
  private readonly homeDir: string | undefined
  private readonly snapshotDirOverride: string | undefined
  private readonly maxTurns: number
  private readonly maxBlobBytes: number
  private readonly maxStoreBytes: number
  private snapshotDir: string
  private materialized = false
  private readonly snapshots: Array<InternalTurnSnapshot<TMessage>> = []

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

  getLatestTurnNumber(): number {
    const latest = this.snapshots[this.snapshots.length - 1]
    return latest ? latest.turn : 1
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
    readonly historyBefore?: ReadonlyArray<TMessage> | undefined
    readonly turnsBefore: number
    readonly transcriptHeadUuid: string | null
    readonly promptPreview: string
    readonly fileStateCacheBefore?: FileStateCache | undefined
  }): TurnSnapshotSummary {
    let carriedFiles: Map<string, FilePreEditSnapshot> | undefined
    let carriedHistoryBefore: ReadonlyArray<TMessage> | undefined
    let carriedHistoryLengthBefore: number | undefined
    let carriedTurnsBefore: number | undefined
    let carriedFileStateCacheBefore: FileStateCache | undefined

    for (let i = this.snapshots.length - 1; i >= 0; i -= 1) {
      const s = this.snapshots[i]!
      if (s.committed) continue
      if (s.turn === input.turn) {
        this.snapshots.splice(i, 1)
        if (s.files.size > 0) {
          if (!carriedFiles) {
            carriedFiles = new Map(s.files)
          } else {
            for (const [fp, snap] of s.files) {
              carriedFiles.set(fp, snap)
            }
          }
          carriedHistoryBefore = s.historyBefore ?? carriedHistoryBefore
          carriedHistoryLengthBefore = s.historyLengthBefore
          carriedTurnsBefore = s.turnsBefore
          carriedFileStateCacheBefore = s.fileStateCacheBefore ?? carriedFileStateCacheBefore
        }
      } else if (s.files.size > 0) {
        // Seal prior failed turn's pre-overwrite file blobs so `/rewind` never loses dirty files.
        s.committed = true
      } else {
        this.snapshots.splice(i, 1)
      }
    }

    const preview = input.promptPreview.replace(/\s+/g, " ").trim().slice(0, 80)
    const entry: InternalTurnSnapshot<TMessage> = {
      id: `turn-${input.turn}`,
      turn: input.turn,
      transcriptHeadUuid: input.transcriptHeadUuid,
      historyLengthBefore: carriedHistoryLengthBefore ?? input.historyLengthBefore,
      historyBefore: carriedHistoryBefore ?? input.historyBefore,
      turnsBefore: carriedTurnsBefore ?? input.turnsBefore,
      promptPreview: preview,
      startedAt: new Date().toISOString(),
      committed: false,
      files: carriedFiles ?? new Map(),
      fileStateCacheBefore: carriedFileStateCacheBefore ?? input.fileStateCacheBefore
    }
    this.snapshots.push(entry)
    this.evictExcessTurns()
    if (carriedFiles && carriedFiles.size > 0) {
      this.persistManifest()
    }

    return {
      id: entry.id,
      turn: entry.turn,
      transcriptHeadUuid: entry.transcriptHeadUuid,
      historyLengthBefore: entry.historyLengthBefore,
      turnsBefore: entry.turnsBefore,
      promptPreview: entry.promptPreview,
      startedAt: entry.startedAt,
      committed: entry.committed,
      files: Object.fromEntries(entry.files.entries())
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

  discardIfEmptyAndUncommitted(turn: number): void {
    const idx = this.snapshots.findIndex(
      (s) => s.turn === turn && !s.committed && s.files.size === 0
    )
    if (idx >= 0) {
      this.snapshots.splice(idx, 1)
    }
  }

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
   * Immediately captures and persists a reversible content-addressed `0o600` pre-overwrite
   * blob snapshot BEFORE `write` / `edit` / `patch` / `notebook_edit` mutates an existing file
   * (including uncommitted or untracked dirty files in or outside Git repositories).
   *
   * Idempotent within a turn: if `filePath` was already snapshotted earlier in `turn`,
   * preserves and returns the earliest pre-tool snapshot.
   */
  capturePreOverwriteSnapshot(
    turn: number,
    filePath: string,
    preloaded?: {
      readonly stat?: fs.Stats | undefined
      readonly buffer?: Buffer | undefined
    }
  ): FilePreEditSnapshot | undefined {
    const canonicalPath = normalizeFileStatePath(filePath)
    let snap = this.findInternalTurn(turn)
    if (snap?.files.has(canonicalPath)) {
      return snap.files.get(canonicalPath)
    }
    if (!fs.existsSync(canonicalPath)) {
      return undefined
    }
    try {
      const stat = preloaded?.stat ?? fs.statSync(canonicalPath)
      if (!stat.isFile() || stat.size > this.maxBlobBytes) {
        return undefined
      }
      const buffer = preloaded?.buffer ?? fs.readFileSync(canonicalPath)
      const contentHash = computeFileContentHash(buffer)
      const capturedAt = new Date().toISOString()
      if (!snap) {
        this.beginTurn({
          turn,
          historyLengthBefore: 0,
          turnsBefore: Math.max(0, turn - 1),
          transcriptHeadUuid: null,
          promptPreview: ""
        })
        snap = this.findInternalTurn(turn)
      }
      if (!snap) return undefined
      const committed = this.commitPreEditSnapshot(turn, {
        filePath: canonicalPath,
        existed: true,
        contentHash,
        mode: stat.mode & 0o777,
        size: stat.size,
        capturedAt,
        buffer
      })
      return committed ? snap.files.get(canonicalPath) : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Atomically restores exact pre-tool bytes for a single snapshotted file on `turn`
   * (used for mid-turn failure recovery as well as `/rewind`).
   */
  restorePreOverwriteSnapshot(
    turn: number,
    filePath: string,
    fileStateCache?: FileStateCache
  ): boolean {
    const canonicalPath = normalizeFileStatePath(filePath)
    const snap = this.findInternalTurn(turn)
    const fileSnap = snap?.files.get(canonicalPath)
    if (!fileSnap) return false
    if (!fileSnap.existed) {
      try {
        if (fs.existsSync(canonicalPath)) {
          fs.rmSync(canonicalPath, { force: true })
        }
        fileStateCache?.delete(canonicalPath)
        return true
      } catch {
        return false
      }
    }
    if (!fileSnap.contentHash) return false
    const blobPath = this.resolveBlobPath(fileSnap.contentHash)
    if (!fs.existsSync(blobPath)) return false
    try {
      const content = fs.readFileSync(blobPath)
      fs.mkdirSync(path.dirname(canonicalPath), { recursive: true })
      const tmpPath = `${canonicalPath}.${process.pid}.${randomBytes(4).toString("hex")}.restore.tmp`
      fs.writeFileSync(tmpPath, content)
      if (fileSnap.mode !== undefined) {
        try {
          fs.chmodSync(tmpPath, fileSnap.mode)
        } catch {
          // Best-effort mode restore
        }
      }
      fs.renameSync(tmpPath, canonicalPath)
      fileStateCache?.syncRestoredFile(canonicalPath)
      return true
    } catch {
      return false
    }
  }

  resolveRewindTarget(
    selector: RewindSelector
  ):
    | {
        readonly ok: true
        readonly startIndex: number
        readonly targetTurn: number
        readonly rewoundTurns: number
        readonly earliestStartedAt: string
        readonly earliestFileSnapshots: ReadonlyMap<string, FilePreEditSnapshot>
      }
    | { readonly ok: false; readonly message: string } {
    if (this.snapshots.length === 0) {
      return { ok: false, message: "No turn snapshots available to rewind." }
    }
    let startIndex = -1
    if (selector.kind === "steps") {
      if (selector.steps <= 0 || !Number.isFinite(selector.steps)) {
        return { ok: false, message: `Invalid rewind step count: ${selector.steps}.` }
      }
      if (selector.steps > this.snapshots.length) {
        return {
          ok: false,
          message: `Cannot rewind ${selector.steps} turn(s); only ${this.snapshots.length} turn(s) available.`
        }
      }
      startIndex = this.snapshots.length - selector.steps
    } else if (selector.kind === "turn-id") {
      startIndex = this.snapshots.findIndex((s) => s.id === selector.id || s.turn === selector.turn)
      if (startIndex < 0) {
        return {
          ok: false,
          message: `Turn snapshot '${selector.id}' not found. Run /rewind list to see available turns.`
        }
      }
    } else if (selector.turn === 0) {
      startIndex = 0
    } else {
      startIndex = this.snapshots.findIndex((s) => s.turn > selector.turn)
      if (startIndex < 0) {
        const latest = this.snapshots[this.snapshots.length - 1]
        return {
          ok: false,
          message:
            latest && selector.turn === latest.turn
              ? `Already at turn ${selector.turn}; nothing to rewind.`
              : `Turn ${selector.turn} not found. Run /rewind list to see available turns.`
        }
      }
    }

    const turnsToUndo = this.snapshots.slice(startIndex)
    const earliest = turnsToUndo[0]!
    const earliestFileSnapshots = new Map<string, FilePreEditSnapshot>()
    for (const snap of turnsToUndo) {
      for (const [filePath, fileSnap] of snap.files) {
        if (!earliestFileSnapshots.has(filePath)) {
          earliestFileSnapshots.set(filePath, fileSnap)
        }
      }
    }

    return {
      ok: true,
      startIndex,
      targetTurn: earliest.turnsBefore,
      rewoundTurns: turnsToUndo.length,
      earliestStartedAt: earliest.startedAt,
      earliestFileSnapshots
    }
  }

  private applyResolvedRewind(params: {
    readonly startIndex: number
    readonly mode: RewindMode
    readonly fileStateCache?: FileStateCache | undefined
    readonly cwd?: string | undefined
    readonly earliestFileSnapshots: ReadonlyMap<string, FilePreEditSnapshot>
  }): TurnRewindResult<TMessage> {
    const { startIndex, mode, fileStateCache, cwd, earliestFileSnapshots } = params
    const turnsToUndo = this.snapshots.slice(startIndex)
    const earliest = turnsToUndo[0]!
    const rewoundTurns = turnsToUndo.length
    const targetTurn = earliest.turnsBefore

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

    if (shouldRewindConversation) {
      this.snapshots.splice(startIndex)
    } else {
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
        parts.push(`restored ${restoredFiles.length} file${restoredFiles.length === 1 ? "" : "s"}`)
      }
      if (removedFiles.length > 0) {
        parts.push(`removed ${removedFiles.length} new file${removedFiles.length === 1 ? "" : "s"}`)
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

  rewind(options: {
    readonly selector: RewindSelector
    readonly mode: RewindMode
    readonly force?: boolean | undefined
    readonly throwOnConflict?: boolean | undefined
    readonly fileStateCache?: FileStateCache | undefined
    readonly cwd?: string | undefined
    readonly siblingSessions?: ReadonlyArray<SiblingCheckoutSessionDescriptor> | undefined
    readonly beforeFileRestoreSync?: ((targetTurn: number) => void) | undefined
  }): TurnRewindResult<TMessage> {
    const { selector, mode, fileStateCache, cwd } = options
    const resolved = this.resolveRewindTarget(selector)
    if (!resolved.ok) {
      return {
        ok: false,
        mode,
        message: resolved.message,
        rewoundTurns: 0,
        restoredFiles: [],
        removedFiles: [],
        warnings: []
      }
    }

    const shouldRestoreCode = mode === "both" || mode === "code-only"
    if (shouldRestoreCode && options.force !== true && cwd && resolved.earliestFileSnapshots.size > 0) {
      const conflict = evaluateDirtyCheckoutConflicts({
        sessionId: this.sessionId,
        cwd,
        earliestSnapshotStartedAt: resolved.earliestStartedAt,
        candidateFiles: resolved.earliestFileSnapshots,
        ownTurnSnapshots: this,
        ownFileStateCache: fileStateCache,
        siblingSessions:
          options.siblingSessions ?? collectInProcessSiblingDescriptors(this.sessionId),
        homeDir: this.homeDir
      })
      if (conflict) {
        if (options.throwOnConflict === true) {
          throw conflict
        }
        return {
          ok: false,
          mode,
          message: conflict.message,
          rewoundTurns: 0,
          restoredFiles: [],
          removedFiles: [],
          conflictingFiles: conflict.conflictingFiles,
          warnings: [conflict.message]
        }
      }
    }

    options.beforeFileRestoreSync?.(resolved.targetTurn)

    return this.applyResolvedRewind({
      startIndex: resolved.startIndex,
      mode,
      fileStateCache,
      cwd,
      earliestFileSnapshots: resolved.earliestFileSnapshots
    })
  }

  rewindEffect(options: {
    readonly selector: RewindSelector
    readonly mode: RewindMode
    readonly force?: boolean | undefined
    readonly fileStateCache?: FileStateCache | undefined
    readonly cwd?: string | undefined
    readonly extraSiblingSessions?: ReadonlyArray<SiblingCheckoutSessionDescriptor> | undefined
    readonly catalog?: SessionCatalogServiceShape | undefined
    readonly sessionsDir?: string | undefined
    readonly drainAfterTurn?: ((targetTurn: number) => Effect.Effect<void>) | undefined
  }): Effect.Effect<TurnRewindResult<TMessage>, DirtyCheckoutConflictError> {
    const self = this
    return Effect.gen(function* () {
      const { selector, mode, fileStateCache, cwd } = options
      const resolved = self.resolveRewindTarget(selector)
      if (!resolved.ok) {
        return {
          ok: false,
          mode,
          message: resolved.message,
          rewoundTurns: 0,
          restoredFiles: [],
          removedFiles: [],
          warnings: []
        }
      }

      const shouldRestoreCode = mode === "both" || mode === "code-only"
      const runConflictCheck = () =>
        shouldRestoreCode && options.force !== true && cwd && resolved.earliestFileSnapshots.size > 0
          ? checkDirtyCheckoutConflictsEffect({
              sessionId: self.sessionId,
              cwd,
              earliestSnapshotStartedAt: resolved.earliestStartedAt,
              candidateFiles: resolved.earliestFileSnapshots,
              ownTurnSnapshots: self,
              ownFileStateCache: fileStateCache,
              extraSiblingSessions: options.extraSiblingSessions,
              catalog: options.catalog,
              homeDir: self.homeDir,
              sessionsDir: options.sessionsDir
            })
          : Effect.void

      // 1. Refuse destructive overwrite BEFORE killing tasks if a sibling conflict already exists
      yield* runConflictCheck()

      // 2. Atomically interrupt & fully drain post-target tasks and subagents BEFORE file restore
      if (options.drainAfterTurn) {
        yield* options.drainAfterTurn(resolved.targetTurn)
      } else {
        const ambientTaskRt = yield* Effect.serviceOption(TaskRuntimeService)
        if (
          Option.isSome(ambientTaskRt) &&
          String(ambientTaskRt.value.getSessionId()) === self.sessionId
        ) {
          yield* ambientTaskRt.value.retireTasksAfterTurnEffect(resolved.targetTurn)
        }
      }

      // 3. Re-verify multi-session conflicts after task drain (closes any TOCTOU window)
      yield* runConflictCheck()

      // 4. Restore disk files and rewind snapshots atomically
      return yield* Effect.sync(() =>
        self.applyResolvedRewind({
          startIndex: resolved.startIndex,
          mode,
          fileStateCache,
          cwd,
          earliestFileSnapshots: resolved.earliestFileSnapshots
        })
      )
    })
  }

  getDiffStatsSinceTurn(
    turn: number,
    options?: { readonly cwd?: string | undefined; readonly inclusive?: boolean | undefined }
  ): TurnDiffStats {
    const inclusive = options?.inclusive !== false
    const startIndex = this.snapshots.findIndex((s) => (inclusive ? s.turn >= turn : s.turn > turn))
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
      startIndex = this.snapshots.findIndex((s) => s.id === selector.id || s.turn === selector.turn)
      targetTurn = selector.turn
    } else {
      targetTurn = selector.turn
      startIndex = selector.turn === 0 ? 0 : this.snapshots.findIndex((s) => s.turn > selector.turn)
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
        if (!oldBuf || oldBuf.equals(currentBuf)) {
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
        const { added, removed } = countLineAdditionsAndDeletions(oldLines, newLines)
        totalAdded += added
        totalRemoved += removed
        filesChanged += 1
        fileStats.push({
          filePath,
          displayPath,
          status: "modified",
          addedLines: added,
          removedLines: removed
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

  private findInternalTurn(turn: number): InternalTurnSnapshot<TMessage> | undefined {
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

export class TurnSnapshotsService extends Context.Service<
  TurnSnapshotsService,
  TurnSnapshotStore
>()("@openagentsinc/agent/psionic-engine/TurnSnapshotsService") {}

export function makeTurnSnapshotsLayer(
  options: TurnSnapshotStoreOptions
): Layer.Layer<TurnSnapshotsService> {
  return Layer.sync(TurnSnapshotsService, () => new TurnSnapshotStore(options))
}

export const TurnSnapshotsDefaultLayer = Layer.effect(
  TurnSnapshotsService,
  Effect.gen(function* () {
    const cfg = yield* SessionEventBusConfig
    return new TurnSnapshotStore({ sessionId: cfg.sessionId })
  })
)

export const TurnSnapshotsNode = makeLocationNode({
  service: TurnSnapshotsService,
  layer: TurnSnapshotsDefaultLayer,
  deps: [SessionEventBusConfigNode]
})
