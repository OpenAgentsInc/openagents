/**
 * Layer 2 — 3-Stage Cross-Session Memory Consolidation (`Orient -> Gather -> Consolidate -> Prune`)
 * with Atomic PID+mtime `.consolidate-lock` & Stale-Lock Recovery (#14769).
 *
 * 3-stage funnel:
 *   1. Time gate (`minIntervalMs`, default 24h)
 *   2. Minimum session count gate (`minSessions`, default 5)
 *   3. Atomic `O_EXCL` PID+mtime `.consolidate-lock` inside `memoryDir` (prevents concurrent
 *      consolidation across multiple terminals; automatically recovers dead-PID or stale locks)
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import type { MemoryScope, VerifiedMemoryFact } from "@openagentsinc/agent/verifiedMemory.ts"
import type { PsionicMemoryStore } from "../chat/memoryStore.ts"
import type { AgentId } from "../contracts/ids.ts"
import { isProcessAlive, type TaskRuntime, type TaskState } from "../runtime/taskRuntime.ts"
import {
  makeMetadataRecordKey,
  readMemoryMetadataMap,
  resolveConfinedMemoryFilePath,
  scanForSecretPatterns,
  writeMemoryMetadataMap,
  type MemoryFactMetadataRecord
} from "./extraction.ts"

export const CONSOLIDATE_LOCK_FILENAME = ".consolidate-lock"
export const CONSOLIDATION_STATE_FILENAME = "consolidation-state.json"

export const DEFAULT_CONSOLIDATION_MIN_INTERVAL_MS = 24 * 60 * 60 * 1_000
export const DEFAULT_CONSOLIDATION_MIN_SESSIONS = 5
export const DEFAULT_CONSOLIDATION_STALE_LOCK_MS = 30 * 60 * 1_000
export const DEFAULT_STALE_FACT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000

const OPEN_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0

export type ConsolidationPhase = "orient" | "gather" | "consolidate" | "prune"

export type ConsolidationBlockReason =
  | "disabled"
  | "time_gate"
  | "session_count_gate"
  | "lock_held"
  | "ledger_unverified"

export interface ConsolidationRunSummary {
  readonly orientedFacts: number
  readonly gatheredMetadata: number
  readonly deduplicatedCount: number
  readonly resolvedConflictsCount: number
  readonly scrubbedSecretsCount: number
  readonly prunedStaleCount: number
  readonly keptCount: number
}

export interface ConsolidationWatermark {
  readonly lastConsolidatedAtMs: number
  readonly observedSessionIds: ReadonlyArray<string>
  readonly sessionsSinceLastConsolidation: number
  readonly totalRuns: number
  readonly lastRunSummary?: ConsolidationRunSummary | undefined
}

export interface ConsolidationLockPayload {
  readonly pid: number
  readonly acquiredAt: number
  readonly token: string
}

export type AcquireConsolidationLockResult =
  | {
      readonly acquired: true
      readonly lockPath: string
      readonly token: string
      readonly recoveredStaleLock: boolean
      readonly release: () => void
    }
  | {
      readonly acquired: false
      readonly lockPath: string
      readonly holderPid?: number | undefined
      readonly acquiredAt?: number | undefined
    }

export interface MemoryConsolidatorOptions {
  readonly memoryStore: PsionicMemoryStore
  readonly memoryDir?: string | undefined
  readonly minIntervalMs?: number | undefined
  readonly minSessions?: number | undefined
  readonly staleLockMs?: number | undefined
  readonly staleFactMaxAgeMs?: number | undefined
  readonly now?: (() => number) | undefined
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
}

export interface ConsolidationRunOptions {
  readonly nowMs?: number | undefined
  readonly force?: boolean | undefined
  /** Optional test hook invoked while `.consolidate-lock` is held (before lock release). */
  readonly onLockAcquired?: (() => Promise<void> | void) | undefined
}

export interface ConsolidationRunResult {
  readonly ran: boolean
  readonly blockedBy?: ConsolidationBlockReason | undefined
  readonly recoveredStaleLock?: boolean | undefined
  readonly holderPid?: number | undefined
  readonly remainingIntervalMs?: number | undefined
  readonly observedSessions?: number | undefined
  readonly minSessions?: number | undefined
  readonly phasesExecuted: ReadonlyArray<ConsolidationPhase>
  readonly summary?: ConsolidationRunSummary | undefined
  readonly prunedKeys: ReadonlyArray<string>
  readonly deduplicatedKeys: ReadonlyArray<string>
  readonly scrubbedSecretKeys: ReadonlyArray<string>
  readonly watermark: ConsolidationWatermark
}

function defaultWatermark(): ConsolidationWatermark {
  return {
    lastConsolidatedAtMs: 0,
    observedSessionIds: [],
    sessionsSinceLastConsolidation: 0,
    totalRuns: 0
  }
}

export function readConsolidationWatermark(memoryDir: string): ConsolidationWatermark {
  const filePath = path.join(path.resolve(memoryDir), CONSOLIDATION_STATE_FILENAME)
  if (!fs.existsSync(filePath)) return defaultWatermark()
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return defaultWatermark()
    }
    const rec = parsed as Record<string, unknown>
    const observed = Array.isArray(rec["observedSessionIds"])
      ? rec["observedSessionIds"].filter((x): x is string => typeof x === "string" && x.length > 0)
      : []
    const lastConsolidatedAtMs =
      typeof rec["lastConsolidatedAtMs"] === "number" && Number.isFinite(rec["lastConsolidatedAtMs"])
        ? rec["lastConsolidatedAtMs"]
        : 0
    const totalRuns =
      typeof rec["totalRuns"] === "number" && Number.isFinite(rec["totalRuns"])
        ? rec["totalRuns"]
        : 0
    return {
      lastConsolidatedAtMs,
      observedSessionIds: observed,
      sessionsSinceLastConsolidation: observed.length,
      totalRuns,
      ...(typeof rec["lastRunSummary"] === "object" && rec["lastRunSummary"] !== null
        ? { lastRunSummary: rec["lastRunSummary"] as ConsolidationRunSummary }
        : {})
    }
  } catch {
    return defaultWatermark()
  }
}

export function writeConsolidationWatermark(
  memoryDir: string,
  watermark: ConsolidationWatermark
): string {
  const targetPath = resolveConfinedMemoryFilePath(memoryDir, CONSOLIDATION_STATE_FILENAME)
  const tmpName = `.${CONSOLIDATION_STATE_FILENAME}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  const tmpPath = resolveConfinedMemoryFilePath(memoryDir, tmpName)
  fs.writeFileSync(tmpPath, `${JSON.stringify(watermark, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, targetPath)
  return targetPath
}

function readExistingLockInfo(lockPath: string): {
  readonly pid?: number | undefined
  readonly acquiredAt?: number | undefined
  readonly token?: string | undefined
  readonly mtimeMs?: number | undefined
} {
  let mtimeMs: number | undefined
  try {
    mtimeMs = fs.statSync(lockPath).mtimeMs
  } catch {
    return {}
  }
  try {
    const raw = fs.readFileSync(lockPath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>
      return {
        ...(typeof rec["pid"] === "number" ? { pid: rec["pid"] } : {}),
        ...(typeof rec["acquiredAt"] === "number" ? { acquiredAt: rec["acquiredAt"] } : {}),
        ...(typeof rec["token"] === "string" ? { token: rec["token"] } : {}),
        mtimeMs
      }
    }
  } catch {
    // Corrupt/partial lockfile — inspect via mtime
  }
  return { mtimeMs }
}

function tryCreateExclusiveLock(
  lockPath: string,
  nowMs: number,
  pid: number
): { readonly acquired: true; readonly token: string } | { readonly acquired: false } {
  const token = `${pid}-${nowMs}-${crypto.randomBytes(6).toString("hex")}`
  const payload: ConsolidationLockPayload = { pid, acquiredAt: nowMs, token }
  try {
    const fd = fs.openSync(
      lockPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | OPEN_NOFOLLOW,
      0o600
    )
    try {
      fs.writeFileSync(fd, `${JSON.stringify(payload)}\n`, "utf8")
    } finally {
      fs.closeSync(fd)
    }
    return { acquired: true, token }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "EEXIST") {
      return { acquired: false }
    }
    throw err
  }
}

function releaseLockIfOwned(lockPath: string, token: string): void {
  try {
    const existing = readExistingLockInfo(lockPath)
    if (existing.token === token) {
      fs.unlinkSync(lockPath)
    }
  } catch {
    // Already removed
  }
}

/**
 * Acquires the atomic PID+mtime `.consolidate-lock` via `O_EXCL` inside `memoryDir`,
 * automatically recovering stale locks whose owning PID is dead or whose age exceeds
 * `staleLockMs`.
 */
export function acquireConsolidationLock(
  memoryDir: string,
  options: {
    readonly nowMs?: number | undefined
    readonly staleLockMs?: number | undefined
    readonly pid?: number | undefined
    readonly isPidAlive?: ((pid: number) => boolean) | undefined
  } = {}
): AcquireConsolidationLockResult {
  const nowMs = options.nowMs ?? Date.now()
  const staleLockMs = Math.max(100, options.staleLockMs ?? DEFAULT_CONSOLIDATION_STALE_LOCK_MS)
  const myPid = options.pid ?? process.pid
  const checkPidAlive = options.isPidAlive ?? isProcessAlive
  const lockPath = resolveConfinedMemoryFilePath(memoryDir, CONSOLIDATE_LOCK_FILENAME)

  const first = tryCreateExclusiveLock(lockPath, nowMs, myPid)
  if (first.acquired) {
    return {
      acquired: true,
      lockPath,
      token: first.token,
      recoveredStaleLock: false,
      release: () => releaseLockIfOwned(lockPath, first.token)
    }
  }

  // Existing lock present — inspect PID liveness and payload acquiredAt / filesystem mtime staleness
  const info = readExistingLockInfo(lockPath)
  const ownerDead = info.pid !== undefined && !checkPidAlive(info.pid)
  const ageByPayload =
    info.acquiredAt !== undefined ? nowMs - info.acquiredAt : Number.NEGATIVE_INFINITY
  const wallNowMs = Date.now()
  const ageByMtime =
    info.mtimeMs !== undefined ? wallNowMs - info.mtimeMs : Number.NEGATIVE_INFINITY
  const isStaleByTime =
    info.acquiredAt !== undefined
      ? ageByPayload >= staleLockMs || (options.nowMs === undefined && ageByMtime >= staleLockMs)
      : ageByMtime >= staleLockMs
  const isCorruptAndUnowned = info.pid === undefined && info.acquiredAt === undefined

  if (ownerDead || isStaleByTime || isCorruptAndUnowned) {
    try {
      fs.unlinkSync(lockPath)
    } catch {
      // Another process may have already unlinked it
    }
    const retry = tryCreateExclusiveLock(lockPath, nowMs, myPid)
    if (retry.acquired) {
      return {
        acquired: true,
        lockPath,
        token: retry.token,
        recoveredStaleLock: true,
        release: () => releaseLockIfOwned(lockPath, retry.token)
      }
    }
  }

  const refreshed = readExistingLockInfo(lockPath)
  return {
    acquired: false,
    lockPath,
    holderPid: refreshed.pid ?? info.pid,
    acquiredAt: refreshed.acquiredAt ?? info.acquiredAt
  }
}

function normalizeFactValueForDedup(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

function parseTimestampMs(iso: string | undefined): number | undefined {
  if (!iso) return undefined
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : undefined
}

interface GatheredFactEntry {
  readonly fact: VerifiedMemoryFact
  readonly meta?: MemoryFactMetadataRecord | undefined
  readonly scopeKey: string
  readonly normalizedValue: string
  readonly extractedAtMs?: number | undefined
  readonly expiresAtMs?: number | undefined
}

function pickCanonicalFact(entries: ReadonlyArray<GatheredFactEntry>): GatheredFactEntry {
  return [...entries].sort((a, b) => {
    const confA = a.meta?.confidence ?? 0.5
    const confB = b.meta?.confidence ?? 0.5
    if (confB !== confA) return confB - confA
    const timeA = a.extractedAtMs ?? 0
    const timeB = b.extractedAtMs ?? 0
    if (timeB !== timeA) return timeB - timeA
    if (b.fact.version !== a.fact.version) return b.fact.version - a.fact.version
    if (a.fact.key.length !== b.fact.key.length) return a.fact.key.length - b.fact.key.length
    return a.fact.key.localeCompare(b.fact.key)
  })[0]!
}

/**
 * 3-stage gated cross-session memory consolidator implementing
 * `Orient -> Gather -> Consolidate -> Prune`.
 */
export class MemoryConsolidator {
  readonly memoryStore: PsionicMemoryStore
  readonly memoryDir: string
  readonly minIntervalMs: number
  readonly minSessions: number
  readonly staleLockMs: number
  readonly staleFactMaxAgeMs: number
  private readonly now: () => number
  private readonly isPidAlive: (pid: number) => boolean

  constructor(options: MemoryConsolidatorOptions) {
    this.memoryStore = options.memoryStore
    this.memoryDir = path.resolve(options.memoryDir ?? options.memoryStore.memoryDir)
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_CONSOLIDATION_MIN_INTERVAL_MS)
    this.minSessions = Math.max(1, Math.floor(options.minSessions ?? DEFAULT_CONSOLIDATION_MIN_SESSIONS))
    this.staleLockMs = Math.max(100, options.staleLockMs ?? DEFAULT_CONSOLIDATION_STALE_LOCK_MS)
    this.staleFactMaxAgeMs = Math.max(
      1_000,
      options.staleFactMaxAgeMs ?? DEFAULT_STALE_FACT_MAX_AGE_MS
    )
    this.now = options.now ?? (() => Date.now())
    this.isPidAlive = options.isPidAlive ?? isProcessAlive
  }

  getWatermark(): ConsolidationWatermark {
    return readConsolidationWatermark(this.memoryDir)
  }

  /**
   * Fast read-only preflight check for Stage 1 (time gate) and Stage 2 (minimum session count)
   * before spawning a background `TaskRuntime` fiber.
   */
  isEligibleForConsolidation(nowMs: number = this.now()): boolean {
    if (!this.memoryStore.enabled) return false
    const watermark = readConsolidationWatermark(this.memoryDir)
    if (watermark.lastConsolidatedAtMs > 0) {
      if (nowMs - watermark.lastConsolidatedAtMs < this.minIntervalMs) {
        return false
      }
    }
    const metadataMap = readMemoryMetadataMap(this.memoryDir)
    const observed = this.countSessionsSinceLastConsolidation(watermark, metadataMap)
    return observed >= this.minSessions
  }

  recordSessionActivity(sessionId: string): ConsolidationWatermark {
    const clean = sessionId.trim()
    const current = readConsolidationWatermark(this.memoryDir)
    if (clean.length === 0 || current.observedSessionIds.includes(clean)) {
      return current
    }
    const nextObserved = [...current.observedSessionIds, clean].slice(-256)
    const updated: ConsolidationWatermark = {
      ...current,
      observedSessionIds: nextObserved,
      sessionsSinceLastConsolidation: nextObserved.length
    }
    writeConsolidationWatermark(this.memoryDir, updated)
    return updated
  }

  private countSessionsSinceLastConsolidation(
    watermark: ConsolidationWatermark,
    metadataMap: Readonly<Record<string, MemoryFactMetadataRecord>>
  ): number {
    const sessions = new Set<string>(watermark.observedSessionIds)
    for (const meta of Object.values(metadataMap)) {
      const ts = parseTimestampMs(meta.extractedAt) ?? 0
      if (ts > watermark.lastConsolidatedAtMs && meta.sourceSessionId.trim().length > 0) {
        sessions.add(meta.sourceSessionId.trim())
      }
    }
    return sessions.size
  }

  async run(options: ConsolidationRunOptions = {}): Promise<ConsolidationRunResult> {
    const nowMs = options.nowMs ?? this.now()
    const force = options.force === true
    const watermark = readConsolidationWatermark(this.memoryDir)

    if (!this.memoryStore.enabled) {
      return {
        ran: false,
        blockedBy: "disabled",
        phasesExecuted: [],
        prunedKeys: [],
        deduplicatedKeys: [],
        scrubbedSecretKeys: [],
        watermark
      }
    }

    // --- Stage 1: Time gate ---
    if (!force && watermark.lastConsolidatedAtMs > 0) {
      const elapsed = nowMs - watermark.lastConsolidatedAtMs
      if (elapsed < this.minIntervalMs) {
        return {
          ran: false,
          blockedBy: "time_gate",
          remainingIntervalMs: Math.max(0, this.minIntervalMs - elapsed),
          phasesExecuted: [],
          prunedKeys: [],
          deduplicatedKeys: [],
          scrubbedSecretKeys: [],
          watermark
        }
      }
    }

    // --- Stage 2: Minimum session count gate ---
    const preMetadata = readMemoryMetadataMap(this.memoryDir)
    const observedSessions = this.countSessionsSinceLastConsolidation(watermark, preMetadata)
    if (!force && observedSessions < this.minSessions) {
      return {
        ran: false,
        blockedBy: "session_count_gate",
        observedSessions,
        minSessions: this.minSessions,
        phasesExecuted: [],
        prunedKeys: [],
        deduplicatedKeys: [],
        scrubbedSecretKeys: [],
        watermark
      }
    }

    // --- Stage 3: Atomic PID+mtime `.consolidate-lock` ---
    const lock = acquireConsolidationLock(this.memoryDir, {
      nowMs,
      staleLockMs: this.staleLockMs,
      isPidAlive: this.isPidAlive
    })
    if (!lock.acquired) {
      return {
        ran: false,
        blockedBy: "lock_held",
        holderPid: lock.holderPid,
        phasesExecuted: [],
        prunedKeys: [],
        deduplicatedKeys: [],
        scrubbedSecretKeys: [],
        watermark
      }
    }

    const phasesExecuted: Array<ConsolidationPhase> = []
    try {
      if (options.onLockAcquired) {
        await options.onLockAcquired()
      }

      // --- Phase 1: Orient ---
      phasesExecuted.push("orient")
      const verifyReport = this.memoryStore.reloadAndVerify()
      if (!verifyReport.ok) {
        return {
          ran: false,
          blockedBy: "ledger_unverified",
          recoveredStaleLock: lock.recoveredStaleLock,
          phasesExecuted,
          prunedKeys: [],
          deduplicatedKeys: [],
          scrubbedSecretKeys: [],
          watermark
        }
      }
      const activeFacts = verifyReport.facts

      // --- Phase 2: Gather ---
      phasesExecuted.push("gather")
      const metadataMap = readMemoryMetadataMap(this.memoryDir)
      const gathered: Array<GatheredFactEntry> = activeFacts.map((fact) => {
        const scopeKey = makeMetadataRecordKey(fact.scope, fact.key)
        const meta = metadataMap[scopeKey]
        return {
          fact,
          meta,
          scopeKey,
          normalizedValue: normalizeFactValueForDedup(fact.value),
          extractedAtMs: parseTimestampMs(meta?.extractedAt),
          expiresAtMs: parseTimestampMs(meta?.expiresAt)
        }
      })

      // --- Phase 3: Consolidate ---
      phasesExecuted.push("consolidate")
      const secretsToScrub: Array<{ readonly scope: MemoryScope; readonly key: string }> = []
      const duplicatesToPrune: Array<{ readonly scope: MemoryScope; readonly key: string }> = []
      const staleToPrune: Array<{ readonly scope: MemoryScope; readonly key: string }> = []
      const removedScopeKeys = new Set<string>()

      // 3a. Scrub any leaked secrets
      for (const entry of gathered) {
        if (!scanForSecretPatterns(entry.fact.value).ok || !scanForSecretPatterns(entry.fact.key).ok) {
          secretsToScrub.push({ scope: entry.fact.scope, key: entry.fact.key })
          removedScopeKeys.add(entry.scopeKey)
        }
      }

      // 3b. Deduplicate redundant/identical normalized values within the same scope
      const byScopeAndValue = new Map<string, Array<GatheredFactEntry>>()
      for (const entry of gathered) {
        if (removedScopeKeys.has(entry.scopeKey)) continue
        if (entry.normalizedValue.length === 0) continue
        const groupKey = `${entry.fact.scope}\0${entry.normalizedValue}`
        const list = byScopeAndValue.get(groupKey)
        if (list) {
          list.push(entry)
        } else {
          byScopeAndValue.set(groupKey, [entry])
        }
      }

      for (const group of byScopeAndValue.values()) {
        if (group.length <= 1) continue
        const winner = pickCanonicalFact(group)
        for (const item of group) {
          if (item.scopeKey === winner.scopeKey) continue
          duplicatesToPrune.push({ scope: item.fact.scope, key: item.fact.key })
          removedScopeKeys.add(item.scopeKey)
        }
      }

      // 3c. Resolve active conflicts on surviving facts cleanly
      let resolvedConflictsCount = 0
      for (const entry of gathered) {
        if (removedScopeKeys.has(entry.scopeKey)) continue
        if (entry.fact.conflict) {
          const receipt = this.memoryStore.revise({
            scope: entry.fact.scope,
            key: entry.fact.key,
            value: entry.fact.value,
            reason: "resolve"
          })
          if (receipt.ok) {
            resolvedConflictsCount += 1
          }
        }
      }

      // --- Phase 4: Prune ---
      phasesExecuted.push("prune")
      for (const entry of gathered) {
        if (removedScopeKeys.has(entry.scopeKey)) continue
        const isExpired = entry.expiresAtMs !== undefined && entry.expiresAtMs <= nowMs
        const isStale =
          entry.extractedAtMs !== undefined && nowMs - entry.extractedAtMs > this.staleFactMaxAgeMs
        if (isExpired || isStale) {
          staleToPrune.push({ scope: entry.fact.scope, key: entry.fact.key })
          removedScopeKeys.add(entry.scopeKey)
        }
      }

      const scrubbedSecretKeys: Array<string> = []
      for (const item of secretsToScrub) {
        const res = this.memoryStore.forget({ scope: item.scope, key: item.key })
        if (res.ok) scrubbedSecretKeys.push(item.key)
      }

      const deduplicatedKeys: Array<string> = []
      for (const item of duplicatesToPrune) {
        const res = this.memoryStore.forget({ scope: item.scope, key: item.key })
        if (res.ok) deduplicatedKeys.push(item.key)
      }

      const prunedKeys: Array<string> = []
      for (const item of staleToPrune) {
        const res = this.memoryStore.forget({ scope: item.scope, key: item.key })
        if (res.ok) prunedKeys.push(item.key)
      }

      // Prune removed and orphaned entries from metadata sidecar
      const survivingFacts = this.memoryStore.reloadAndVerify().facts
      const survivingScopeKeys = new Set(
        survivingFacts.map((f) => makeMetadataRecordKey(f.scope, f.key))
      )
      const cleanedMetadata: Record<string, MemoryFactMetadataRecord> = {}
      for (const [scopeKey, meta] of Object.entries(metadataMap)) {
        if (survivingScopeKeys.has(scopeKey) && !removedScopeKeys.has(scopeKey)) {
          cleanedMetadata[scopeKey] = meta
        }
      }
      if (Object.keys(metadataMap).length > 0 || Object.keys(cleanedMetadata).length > 0) {
        writeMemoryMetadataMap(this.memoryDir, cleanedMetadata)
      }

      const summary: ConsolidationRunSummary = {
        orientedFacts: activeFacts.length,
        gatheredMetadata: Object.keys(metadataMap).length,
        deduplicatedCount: deduplicatedKeys.length,
        resolvedConflictsCount,
        scrubbedSecretsCount: scrubbedSecretKeys.length,
        prunedStaleCount: prunedKeys.length,
        keptCount: survivingFacts.length
      }

      const nextWatermark: ConsolidationWatermark = {
        lastConsolidatedAtMs: nowMs,
        observedSessionIds: [],
        sessionsSinceLastConsolidation: 0,
        totalRuns: watermark.totalRuns + 1,
        lastRunSummary: summary
      }
      writeConsolidationWatermark(this.memoryDir, nextWatermark)

      return {
        ran: true,
        recoveredStaleLock: lock.recoveredStaleLock,
        phasesExecuted,
        summary,
        prunedKeys,
        deduplicatedKeys,
        scrubbedSecretKeys,
        watermark: nextWatermark
      }
    } finally {
      lock.release()
    }
  }
}

/**
 * Schedules cross-session memory consolidation non-blockingly via `TaskRuntime`.
 */
export function scheduleBackgroundConsolidation(
  taskRuntime: TaskRuntime,
  consolidator: MemoryConsolidator,
  options: ConsolidationRunOptions & {
    readonly ownerAgentId?: AgentId | string | undefined
    readonly onComplete?: ((result: ConsolidationRunResult) => void) | undefined
  } = {}
): TaskState | undefined {
  if (!consolidator.memoryStore.enabled || taskRuntime.isDisposed()) return undefined

  return taskRuntime.launchEffectTask({
    kind: "local_workflow",
    label: "Cross-session memory consolidation",
    ownerAgentId: options.ownerAgentId,
    run: ({ appendOutput, signal }) =>
      Effect.promise(async () => {
        if (signal.aborted) {
          return { ok: true, suppressNotification: true }
        }
        const res = await consolidator.run(options)
        if (res.ran && res.summary) {
          appendOutput(
            `Consolidated ${res.summary.orientedFacts} fact(s): deduped=${res.summary.deduplicatedCount}, pruned=${res.summary.prunedStaleCount}, scrubbed=${res.summary.scrubbedSecretsCount}, kept=${res.summary.keptCount}.\n`
          )
        } else {
          appendOutput(`Consolidation skipped (${res.blockedBy ?? "not eligible"}).\n`)
        }
        try {
          options.onComplete?.(res)
        } catch {
          // Ignore observer errors
        }
        return { ok: true, suppressNotification: true }
      })
  })
}
