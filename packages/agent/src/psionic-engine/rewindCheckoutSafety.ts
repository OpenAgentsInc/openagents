/**
 * Multi-session shared-checkout restore safety gate (`#15043`).
 *
 * Prevents `/rewind` (`code` / `code-only` / `both`) in Session A from silently clobbering
 * uncommitted file edits made by a concurrent sibling Session B sharing the same `realpathSync(cwd)`.
 *
 * Inspects:
 *   1. Active sibling sessions registered in-process (`ActiveCheckoutSessionRegistry` / `SessionHost`)
 *   2. Active cross-process durable claims in `SessionCatalogService` (`session_claims` + `sessions`)
 *   3. Persisted sibling turn-snapshot manifests (`~/.openagents/psionic-code/sessions/<id>/snapshots/manifest.json`)
 *   4. Post-write `FileStateCache` content-hash drift while a sibling session is active in `cwd`
 *
 * Pure local core — zero `Effect.run*` calls, zero cloud imports.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { DirtyCheckoutConflictError } from "../protocol/errors.ts"
import {
  computeFileContentHash,
  normalizeFileStatePath,
  type FileStateCache
} from "../tools/fileStateCache.ts"
import {
  SessionCatalogService,
  type SessionCatalogServiceShape
} from "./sqlite/sessionCatalogCodec.ts"

export { DirtyCheckoutConflictError } from "../protocol/errors.ts"

export interface SnapshotFileEntryLike {
  readonly filePath: string
  readonly existed: boolean
  readonly contentHash?: string | undefined
  readonly capturedAt: string
}

export interface SnapshotTurnSummaryLike {
  readonly id: string
  readonly turn: number
  readonly startedAt: string
  readonly committed: boolean
  readonly files: Readonly<Record<string, SnapshotFileEntryLike>>
}

export interface RegisteredCheckoutSession {
  readonly sessionId: string
  readonly isSubagent?: boolean | undefined
  readonly parentSessionId?: string | undefined
  readonly getCwd: () => string
  readonly getTurnSnapshots?:
    | (() => { readonly listTurns: () => ReadonlyArray<SnapshotTurnSummaryLike> } | undefined)
    | undefined
  readonly getFileStateCache?: (() => FileStateCache | undefined) | undefined
  readonly isActive?: (() => boolean) | undefined
}

export interface SiblingCheckoutSessionDescriptor {
  readonly sessionId: string
  readonly cwd: string
  readonly isSubagent?: boolean | undefined
  readonly parentSessionId?: string | undefined
  readonly isCrossProcess?: boolean | undefined
  readonly lastActiveAtMs?: number | undefined
  readonly turns?: ReadonlyArray<SnapshotTurnSummaryLike> | undefined
  readonly turnSnapshotsRef?: unknown
  readonly fileStateCache?: FileStateCache | undefined
}

const activeCheckoutSessions = new Map<string, WeakRef<RegisteredCheckoutSession>>()

function pruneDeadRegistrations(): void {
  for (const [id, ref] of activeCheckoutSessions) {
    if (ref.deref() === undefined) {
      activeCheckoutSessions.delete(id)
    }
  }
}

export function registerActiveCheckoutSession(entry: RegisteredCheckoutSession): () => void {
  const id = entry.sessionId.trim()
  if (id.length === 0) {
    return () => {}
  }
  pruneDeadRegistrations()
  let keepAlive: RegisteredCheckoutSession | undefined = entry
  const weakRef = new WeakRef(entry)
  activeCheckoutSessions.set(id, weakRef)
  return () => {
    const retained = keepAlive
    keepAlive = undefined
    const cur = activeCheckoutSessions.get(id)
    if (cur === weakRef || (retained !== undefined && cur?.deref() === retained)) {
      activeCheckoutSessions.delete(id)
    }
  }
}

export function listRegisteredCheckoutSessions(): ReadonlyArray<RegisteredCheckoutSession> {
  const out: Array<RegisteredCheckoutSession> = []
  for (const [id, ref] of activeCheckoutSessions) {
    const entry = ref.deref()
    if (!entry) {
      activeCheckoutSessions.delete(id)
      continue
    }
    out.push(entry)
  }
  return out
}

export function normalizeCheckoutRealpath(cwd: string): string {
  const resolved = path.resolve(cwd)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return normalizeFileStatePath(resolved)
  }
}

function sanitizeSessionDirSegment(sessionId: string): string {
  const cleaned = sessionId.trim().replace(/[^a-zA-Z0-9._-]+/g, "-")
  return cleaned.length > 0 ? cleaned : "psionic-session"
}

function resolveSessionsRootDir(homeDir?: string): string {
  const envDir = process.env["PSIONIC_CONFIG_DIR"]?.trim()
  if (envDir && envDir.length > 0) {
    return path.join(path.resolve(envDir), "sessions")
  }
  return path.join(homeDir ?? os.homedir(), ".openagents", "psionic-code", "sessions")
}

function readPersistedSiblingTurns(
  siblingSessionId: string,
  homeDir?: string,
  sessionsRootOverride?: string
): ReadonlyArray<SnapshotTurnSummaryLike> {
  const root = sessionsRootOverride ?? resolveSessionsRootDir(homeDir)
  const manifestPath = path.join(
    root,
    sanitizeSessionDirSegment(siblingSessionId),
    "snapshots",
    "manifest.json"
  )
  if (!fs.existsSync(manifestPath)) return []
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      readonly turns?: unknown
    }
    if (!Array.isArray(raw.turns)) return []
    return raw.turns.filter(
      (item): item is SnapshotTurnSummaryLike =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { turn?: unknown }).turn === "number" &&
        typeof (item as { startedAt?: unknown }).startedAt === "string" &&
        typeof (item as { files?: unknown }).files === "object" &&
        (item as { files?: unknown }).files !== null
    )
  } catch {
    return []
  }
}

function formatConflictDisplayPath(realCwd: string, canonicalFilePath: string): string {
  const rel = path.relative(realCwd, canonicalFilePath)
  if (!rel.startsWith("..") && !path.isAbsolute(rel) && rel.length > 0) {
    return rel.replaceAll("\\", "/")
  }
  return canonicalFilePath
}

function wouldRestoreMutateCurrentDisk(
  canonicalFilePath: string,
  targetSnap: SnapshotFileEntryLike
): { readonly mutates: boolean; readonly currentDiskHash?: string | undefined } {
  const existsNow = fs.existsSync(canonicalFilePath)
  if (!targetSnap.existed) {
    return { mutates: existsNow }
  }
  if (!existsNow) {
    return { mutates: true }
  }
  try {
    const st = fs.statSync(canonicalFilePath)
    if (!st.isFile()) {
      return { mutates: true }
    }
    const currentDiskHash = computeFileContentHash(fs.readFileSync(canonicalFilePath))
    if (targetSnap.contentHash && currentDiskHash === targetSnap.contentHash) {
      return { mutates: false, currentDiskHash }
    }
    return { mutates: true, currentDiskHash }
  } catch {
    return { mutates: true }
  }
}

export interface EvaluateDirtyCheckoutConflictsInput {
  readonly sessionId: string
  readonly cwd: string
  readonly earliestSnapshotStartedAt: string
  readonly candidateFiles: ReadonlyMap<string, SnapshotFileEntryLike>
  readonly ownTurnSnapshots?: unknown
  readonly ownFileStateCache?: FileStateCache | undefined
  readonly siblingSessions: ReadonlyArray<SiblingCheckoutSessionDescriptor>
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
}

export function evaluateDirtyCheckoutConflicts(
  input: EvaluateDirtyCheckoutConflictsInput
): DirtyCheckoutConflictError | undefined {
  if (input.candidateFiles.size === 0) return undefined

  const targetRealCwd = normalizeCheckoutRealpath(input.cwd)
  const cutoffParsed = Date.parse(input.earliestSnapshotStartedAt)
  const rewindCutoffMs = Number.isFinite(cutoffParsed) ? cutoffParsed : 0

  const matchingSiblings = input.siblingSessions.filter((sib) => {
    if (!sib.sessionId || sib.sessionId === input.sessionId) return false
    if (
      input.ownTurnSnapshots !== undefined &&
      sib.turnSnapshotsRef !== undefined &&
      sib.turnSnapshotsRef === input.ownTurnSnapshots
    ) {
      return false
    }
    if (
      input.ownFileStateCache !== undefined &&
      sib.fileStateCache !== undefined &&
      sib.fileStateCache === input.ownFileStateCache
    ) {
      return false
    }
    if (sib.isSubagent) return false
    if (sib.parentSessionId && sib.parentSessionId === input.sessionId) return false
    if (sib.sessionId.startsWith(`${input.sessionId}:sub_`)) return false
    return normalizeCheckoutRealpath(sib.cwd) === targetRealCwd
  })

  if (matchingSiblings.length === 0) {
    return undefined
  }

  const siblingTouchTimestamps = new Map<string, Set<string>>()
  const recordSiblingTouch = (canonicalPath: string, siblingId: string): void => {
    let set = siblingTouchTimestamps.get(canonicalPath)
    if (!set) {
      set = new Set<string>()
      siblingTouchTimestamps.set(canonicalPath, set)
    }
    set.add(siblingId)
  }

  for (const sib of matchingSiblings) {
    const turns =
      sib.turns ?? readPersistedSiblingTurns(sib.sessionId, input.homeDir, input.sessionsDir)
    for (const turn of turns) {
      const turnStartMs = Date.parse(turn.startedAt)
      for (const [rawPath, fileSnap] of Object.entries(turn.files)) {
        const canonical = normalizeFileStatePath(rawPath)
        const capturedMs = Date.parse(fileSnap.capturedAt)
        const effectiveMs = Number.isFinite(capturedMs)
          ? capturedMs
          : Number.isFinite(turnStartMs)
            ? turnStartMs
            : 0
        if (effectiveMs >= rewindCutoffMs) {
          recordSiblingTouch(canonical, sib.sessionId)
        } else if (input.ownFileStateCache) {
          const ownEntry = input.ownFileStateCache.peek(canonical)
          if (!ownEntry || ownEntry.mtimeMs <= effectiveMs) {
            recordSiblingTouch(canonical, sib.sessionId)
          }
        }
      }
    }

    if (sib.fileStateCache) {
      for (const entry of sib.fileStateCache.values()) {
        if (
          (entry.lastOp === "write" || entry.lastOp === "edit") &&
          (entry.mtimeMs >= rewindCutoffMs || entry.readAtMs >= rewindCutoffMs)
        ) {
          recordSiblingTouch(normalizeFileStatePath(entry.path), sib.sessionId)
        }
      }
    }
  }

  const conflictingDisplayPaths = new Set<string>()
  const conflictingSiblingIds = new Set<string>()

  for (const [rawCandidatePath, targetSnap] of input.candidateFiles) {
    const canonical = normalizeFileStatePath(rawCandidatePath)
    const diskCheck = wouldRestoreMutateCurrentDisk(canonical, targetSnap)
    if (!diskCheck.mutates) {
      continue
    }

    const touchedBySiblings = siblingTouchTimestamps.get(canonical)
    if (touchedBySiblings && touchedBySiblings.size > 0) {
      conflictingDisplayPaths.add(formatConflictDisplayPath(targetRealCwd, canonical))
      for (const id of touchedBySiblings) {
        conflictingSiblingIds.add(id)
      }
      continue
    }

    // For cross-process active siblings (where in-memory FileStateCache/TaskRuntime isn't visible),
    // also catch bash/untracked mutations on shared files when ownFileStateCache drifted after A's write.
    const activeCrossProcessSiblings = matchingSiblings.filter(
      (sib) => sib.isCrossProcess === true && (sib.lastActiveAtMs ?? 0) >= rewindCutoffMs
    )
    if (
      activeCrossProcessSiblings.length > 0 &&
      input.ownFileStateCache &&
      diskCheck.currentDiskHash !== undefined
    ) {
      const ownEntry = input.ownFileStateCache.peek(canonical)
      if (ownEntry && ownEntry.contentHash !== diskCheck.currentDiskHash) {
        conflictingDisplayPaths.add(formatConflictDisplayPath(targetRealCwd, canonical))
        for (const sib of activeCrossProcessSiblings) {
          conflictingSiblingIds.add(sib.sessionId)
        }
      }
    }
  }

  if (conflictingDisplayPaths.size === 0) {
    return undefined
  }

  const conflictingFiles = [...conflictingDisplayPaths].sort((a, b) => a.localeCompare(b))
  const siblingSessionIDs = [...conflictingSiblingIds].sort((a, b) => a.localeCompare(b))
  const fileListLabel = conflictingFiles.join(", ")

  return new DirtyCheckoutConflictError({
    sessionID: input.sessionId,
    cwd: targetRealCwd,
    conflictingFiles,
    ...(siblingSessionIDs.length > 0 ? { siblingSessionIDs } : {}),
    message: `Refusing destructive /rewind in shared checkout '${targetRealCwd}': ${conflictingFiles.length} file(s) have overlapping edits from concurrent session(s) (${fileListLabel}). Retry with mode: "conversation" or force: true.`
  })
}

export function collectInProcessSiblingDescriptors(
  excludeSessionId: string
): Array<SiblingCheckoutSessionDescriptor> {
  const out: Array<SiblingCheckoutSessionDescriptor> = []
  for (const reg of listRegisteredCheckoutSessions()) {
    if (reg.sessionId === excludeSessionId) continue
    if (reg.isActive && !reg.isActive()) continue
    let cwd: string
    try {
      cwd = reg.getCwd()
    } catch {
      continue
    }
    if (!cwd) continue
    const snapshots = reg.getTurnSnapshots?.()
    out.push({
      sessionId: reg.sessionId,
      cwd,
      isSubagent: reg.isSubagent,
      parentSessionId: reg.parentSessionId,
      ...(snapshots ? { turns: snapshots.listTurns(), turnSnapshotsRef: snapshots } : {}),
      ...(reg.getFileStateCache ? { fileStateCache: reg.getFileStateCache() } : {})
    })
  }
  return out
}

export interface CheckDirtyCheckoutConflictsEffectInput {
  readonly sessionId: string
  readonly cwd: string
  readonly earliestSnapshotStartedAt: string
  readonly candidateFiles: ReadonlyMap<string, SnapshotFileEntryLike>
  readonly ownTurnSnapshots?: unknown
  readonly ownFileStateCache?: FileStateCache | undefined
  readonly extraSiblingSessions?: ReadonlyArray<SiblingCheckoutSessionDescriptor> | undefined
  readonly catalog?: SessionCatalogServiceShape | undefined
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
}

export const checkDirtyCheckoutConflictsEffect = Effect.fn(
  "PsionicEngine.RewindCheckoutSafety.checkDirtyCheckoutConflicts"
)(function* (input: CheckDirtyCheckoutConflictsEffectInput) {
  if (input.candidateFiles.size === 0) return

  const bySessionId = new Map<string, SiblingCheckoutSessionDescriptor>()
  for (const desc of collectInProcessSiblingDescriptors(input.sessionId)) {
    bySessionId.set(desc.sessionId, desc)
  }
  if (input.extraSiblingSessions) {
    for (const desc of input.extraSiblingSessions) {
      if (desc.sessionId !== input.sessionId && !bySessionId.has(desc.sessionId)) {
        bySessionId.set(desc.sessionId, desc)
      }
    }
  }

  const ambientCatalogOpt = yield* Effect.serviceOption(SessionCatalogService)
  const catalog =
    input.catalog ?? (Option.isSome(ambientCatalogOpt) ? ambientCatalogOpt.value : undefined)

  if (catalog) {
    const activeClaims = yield* catalog.listActiveClaims().pipe(Effect.orElseSucceed(() => []))
    for (const claim of activeClaims) {
      if (!claim.sessionId || claim.sessionId === input.sessionId) continue
      if (bySessionId.has(claim.sessionId)) continue
      const recOpt = yield* catalog
        .getSession(claim.sessionId)
        .pipe(Effect.orElseSucceed(() => Option.none()))
      if (Option.isSome(recOpt) && recOpt.value.cwd.trim().length > 0) {
        bySessionId.set(claim.sessionId, {
          sessionId: claim.sessionId,
          cwd: recOpt.value.cwd,
          isSubagent: recOpt.value.isSubagent,
          parentSessionId: recOpt.value.parentSessionId ?? undefined,
          isCrossProcess: true,
          lastActiveAtMs: Math.max(claim.heartbeatAtMs, recOpt.value.sortTsMs)
        })
      }
    }
  }

  const conflict = evaluateDirtyCheckoutConflicts({
    sessionId: input.sessionId,
    cwd: input.cwd,
    earliestSnapshotStartedAt: input.earliestSnapshotStartedAt,
    candidateFiles: input.candidateFiles,
    ownTurnSnapshots: input.ownTurnSnapshots,
    ownFileStateCache: input.ownFileStateCache,
    siblingSessions: [...bySessionId.values()],
    homeDir: input.homeDir,
    sessionsDir: input.sessionsDir
  })

  if (conflict) {
    return yield* conflict
  }
})
