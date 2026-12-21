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
import { agentEnvRuntime } from "@openagentsinc/agent/agentEnvConfig.ts"
import * as Effect from "effect/Effect"
import type { MemoryScope, VerifiedMemoryFact } from "@openagentsinc/agent/verifiedMemory.ts"
import type { PsionicMemoryStore } from "../chat/memoryStore.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  requestNonStreamingChatTurn,
  type ChatEndpoint,
  type ChatMessage,
  type ProviderRetryOptions
} from "../chat/provider.ts"
import type { AgentId } from "../contracts/ids.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import { isProcessAlive, type TaskRuntime, type TaskState } from "../runtime/taskRuntime.ts"
import {
  DEFAULT_LOCAL_LLM_MEMORY_TIMEOUT_MS,
  makeMetadataRecordKey,
  readMemoryMetadataMap,
  resolveConfinedMemoryFilePath,
  scanForSecretPatterns,
  writeMemoryMetadataMap,
  type LocalLlmMemoryCaller,
  type MemoryFactMetadataRecord
} from "./extraction.ts"
import {
  detectAndWriteRecurringWorkflowSkillDrafts,
  type SynthesizedSkillDraft
} from "./skillDrafts.ts"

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

export type ConsolidationLlmStrategy = "llm" | "deterministic-fallback" | "deterministic"

export interface LocalLlmConsolidationOptions {
  /** Local Psionic loopback endpoint (strictly validated with `isStrictLoopbackUrl`). */
  readonly endpoint?: ChatEndpoint | undefined
  /** Injectable local-LLM completion caller for tests or custom local runners. */
  readonly callLocalLlm?: LocalLlmMemoryCaller | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
  /** Defaults to `BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS` (0 retries). */
  readonly retryOptions?: ProviderRetryOptions | undefined
  readonly maxFactsForLlm?: number | undefined
}

export interface LocalLlmConsolidationMergeProposal {
  readonly scope: MemoryScope
  readonly keepKey: string
  readonly mergedValue: string
  readonly dropKeys: ReadonlyArray<string>
}

export interface LocalLlmConsolidationDropProposal {
  readonly scope: MemoryScope
  readonly key: string
  readonly reason: string
}

export interface LocalLlmConsolidationPlan {
  readonly merges: ReadonlyArray<LocalLlmConsolidationMergeProposal>
  readonly drops: ReadonlyArray<LocalLlmConsolidationDropProposal>
}

export interface ConsolidationRunSummary {
  readonly orientedFacts: number
  readonly gatheredMetadata: number
  readonly deduplicatedCount: number
  readonly resolvedConflictsCount: number
  readonly scrubbedSecretsCount: number
  readonly prunedStaleCount: number
  readonly keptCount: number
  readonly llmMergedCount?: number | undefined
  readonly llmStrategy?: ConsolidationLlmStrategy | undefined
  readonly skillDraftsCount?: number | undefined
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
  readonly homeDir?: string | undefined
  readonly pluginStudioDraftsDir?: string | undefined
  readonly minPatternSessions?: number | undefined
  readonly enableSkillDrafts?: boolean | undefined
  readonly periodicIntervalMs?: number | undefined
  readonly minIntervalMs?: number | undefined
  readonly minSessions?: number | undefined
  readonly staleLockMs?: number | undefined
  readonly staleFactMaxAgeMs?: number | undefined
  readonly now?: (() => number) | undefined
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
  readonly localLlm?: LocalLlmConsolidationOptions | undefined
}

export interface ConsolidationRunOptions {
  readonly nowMs?: number | undefined
  readonly force?: boolean | undefined
  /** Optional test hook invoked while `.consolidate-lock` is held (before lock release). */
  readonly onLockAcquired?: (() => Promise<void> | void) | undefined
  /** Optional per-run override for local-LLM semantic consolidation. */
  readonly localLlm?: LocalLlmConsolidationOptions | undefined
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
  readonly llmMergedKeys?: ReadonlyArray<string> | undefined
  readonly llmStrategy?: ConsolidationLlmStrategy | undefined
  readonly llmError?: string | undefined
  readonly skillDrafts?: ReadonlyArray<SynthesizedSkillDraft> | undefined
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
  private readonly homeDir?: string | undefined
  private readonly pluginStudioDraftsDir?: string | undefined
  private readonly minPatternSessions?: number | undefined
  private readonly enableSkillDrafts: boolean
  private readonly now: () => number
  private readonly isPidAlive: (pid: number) => boolean
  private readonly localLlm?: LocalLlmConsolidationOptions | undefined

  constructor(options: MemoryConsolidatorOptions) {
    this.memoryStore = options.memoryStore
    this.memoryDir = path.resolve(options.memoryDir ?? options.memoryStore.memoryDir)
    this.homeDir = options.homeDir
    this.pluginStudioDraftsDir = options.pluginStudioDraftsDir
    this.minPatternSessions = options.minPatternSessions
    this.enableSkillDrafts = options.enableSkillDrafts !== false
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_CONSOLIDATION_MIN_INTERVAL_MS)
    this.minSessions = Math.max(1, Math.floor(options.minSessions ?? DEFAULT_CONSOLIDATION_MIN_SESSIONS))
    this.staleLockMs = Math.max(100, options.staleLockMs ?? DEFAULT_CONSOLIDATION_STALE_LOCK_MS)
    this.staleFactMaxAgeMs = Math.max(
      1_000,
      options.staleFactMaxAgeMs ?? DEFAULT_STALE_FACT_MAX_AGE_MS
    )
    this.now = options.now ?? (() => Date.now())
    this.isPidAlive = options.isPidAlive ?? isProcessAlive
    this.localLlm = options.localLlm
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

      // 3c. Optional local-LLM semantic consolidation / deduplication pass (strict loopback only)
      const effectiveLocalLlm = options.localLlm ?? this.localLlm
      let llmStrategy: ConsolidationLlmStrategy = "deterministic"
      let llmError: string | undefined
      const llmMergedKeys: Array<string> = []
      const remainingForLlm = gathered.filter((entry) => !removedScopeKeys.has(entry.scopeKey))

      if (effectiveLocalLlm && (effectiveLocalLlm.callLocalLlm || effectiveLocalLlm.endpoint)) {
        // Fail closed immediately on non-loopback endpoints
        if (effectiveLocalLlm.endpoint && !isStrictLoopbackUrl(effectiveLocalLlm.endpoint.baseUrl)) {
          assertLocalPsionicEndpointUrl(effectiveLocalLlm.endpoint.baseUrl, {
            context: "Local-LLM memory consolidation"
          })
        }
        if (remainingForLlm.length >= 2) {
          const planOutcome = await planLocalLlmMemoryConsolidation(
            remainingForLlm.map((e) => e.fact),
            effectiveLocalLlm
          )
          llmStrategy = planOutcome.strategy
          llmError = planOutcome.error
          if (planOutcome.plan) {
            const byScopeKey = new Map(remainingForLlm.map((e) => [e.scopeKey, e]))
            for (const merge of planOutcome.plan.merges) {
              const keepScopeKey = makeMetadataRecordKey(merge.scope, merge.keepKey)
              const keepEntry = byScopeKey.get(keepScopeKey)
              if (!keepEntry || removedScopeKeys.has(keepScopeKey)) continue
              const cleanVal = merge.mergedValue.replace(/\s+/g, " ").trim().slice(0, 280)
              if (cleanVal.length === 0) continue
              if (!scanForSecretPatterns(cleanVal).ok) continue

              const validDrops = merge.dropKeys
                .filter((dk) => dk !== merge.keepKey)
                .map((dk) => ({
                  key: dk,
                  scopeKey: makeMetadataRecordKey(merge.scope, dk)
                }))
                .filter((d) => byScopeKey.has(d.scopeKey) && !removedScopeKeys.has(d.scopeKey))
              if (validDrops.length === 0) continue

              const revRes = this.memoryStore.revise({
                scope: merge.scope,
                key: merge.keepKey,
                value: cleanVal,
                reason: "update"
              })
              if (!revRes.ok) continue
              llmMergedKeys.push(merge.keepKey)
              for (const drop of validDrops) {
                duplicatesToPrune.push({ scope: merge.scope, key: drop.key })
                removedScopeKeys.add(drop.scopeKey)
              }
            }

            for (const drop of planOutcome.plan.drops) {
              const dropScopeKey = makeMetadataRecordKey(drop.scope, drop.key)
              if (!byScopeKey.has(dropScopeKey) || removedScopeKeys.has(dropScopeKey)) continue
              duplicatesToPrune.push({ scope: drop.scope, key: drop.key })
              removedScopeKeys.add(dropScopeKey)
            }
          }
        }
      }

      // 3d. Resolve active conflicts on surviving facts cleanly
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

      const skillDrafts: ReadonlyArray<SynthesizedSkillDraft> = this.enableSkillDrafts
        ? detectAndWriteRecurringWorkflowSkillDrafts({
            facts: survivingFacts,
            metadataMap: cleanedMetadata,
            observedSessionIds: watermark.observedSessionIds,
            memoryDir: this.memoryDir,
            homeDir: this.homeDir,
            draftsRootDir: this.pluginStudioDraftsDir,
            minPatternSessions: this.minPatternSessions,
            nowMs
          })
        : []

      const summary: ConsolidationRunSummary = {
        orientedFacts: activeFacts.length,
        gatheredMetadata: Object.keys(metadataMap).length,
        deduplicatedCount: deduplicatedKeys.length,
        resolvedConflictsCount,
        scrubbedSecretsCount: scrubbedSecretKeys.length,
        prunedStaleCount: prunedKeys.length,
        keptCount: survivingFacts.length,
        ...(llmMergedKeys.length > 0 ? { llmMergedCount: llmMergedKeys.length } : {}),
        ...(effectiveLocalLlm ? { llmStrategy } : {}),
        ...(skillDrafts.length > 0 ? { skillDraftsCount: skillDrafts.length } : {})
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
        ...(llmMergedKeys.length > 0 ? { llmMergedKeys } : {}),
        ...(effectiveLocalLlm ? { llmStrategy } : {}),
        ...(llmError !== undefined ? { llmError } : {}),
        ...(skillDrafts.length > 0 ? { skillDrafts } : {}),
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

// ---------------------------------------------------------------------------
// Local-LLM Semantic Consolidation Planner & Periodic Consolidation Scheduler
// ---------------------------------------------------------------------------

const LOCAL_LLM_CONSOLIDATION_SYSTEM_PROMPT = [
  "You consolidate and deduplicate an engineering agent's persistent memory facts.",
  "Given facts grouped by scope and key, identify semantically redundant or overlapping facts within the SAME scope.",
  "Return ONLY a JSON object with shape:",
  '  { "merges": [{ "scope": "user"|"project"|"session", "keepKey": string, "mergedValue": string, "dropKeys": string[] }], "drops": [{ "scope": "user"|"project"|"session", "key": string, "reason": string }] }',
  "Rules:",
  "- Only reference exact keys present in the input list.",
  "- Never invent new information or emit any secret/credential/token.",
  "- Prefer keeping the most concise, accurate canonical phrasing.",
  '- If no merges or drops are needed, return { "merges": [], "drops": [] }.'
].join("\n")

export function buildLocalLlmConsolidationMessages(
  facts: ReadonlyArray<Pick<VerifiedMemoryFact, "scope" | "key" | "value">>,
  maxFacts: number = 40
): ReadonlyArray<ChatMessage> {
  const limited = facts.slice(0, Math.max(2, Math.floor(maxFacts)))
  const lines = limited.map((f) => `- [${f.scope}] ${f.key}: ${f.value}`)
  return [
    { role: "system", content: LOCAL_LLM_CONSOLIDATION_SYSTEM_PROMPT },
    { role: "user", content: `Active memory facts (${limited.length}):\n${lines.join("\n")}` }
  ]
}

function extractJsonObjectSlice(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = (fenced ? fenced[1]! : trimmed).trim()
  const start = candidate.indexOf("{")
  const end = candidate.lastIndexOf("}")
  if (start === -1 || end === -1 || end <= start) return undefined
  return candidate.slice(start, end + 1)
}

function isValidMemoryScope(value: unknown): value is MemoryScope {
  return value === "user" || value === "project" || value === "session"
}

export function parseLocalLlmConsolidationPlan(rawText: string): LocalLlmConsolidationPlan | undefined {
  const slice = extractJsonObjectSlice(rawText)
  if (!slice) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(slice)
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
  const rec = parsed as Record<string, unknown>

  const merges: Array<LocalLlmConsolidationMergeProposal> = []
  if (Array.isArray(rec["merges"])) {
    for (const item of rec["merges"]) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue
      const m = item as Record<string, unknown>
      if (!isValidMemoryScope(m["scope"])) continue
      if (typeof m["keepKey"] !== "string" || m["keepKey"].trim().length === 0) continue
      if (typeof m["mergedValue"] !== "string" || m["mergedValue"].trim().length === 0) continue
      const dropKeys = Array.isArray(m["dropKeys"])
        ? m["dropKeys"]
            .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
            .map((k) => k.trim())
        : []
      if (dropKeys.length === 0) continue
      merges.push({
        scope: m["scope"],
        keepKey: m["keepKey"].trim(),
        mergedValue: m["mergedValue"].trim(),
        dropKeys
      })
    }
  }

  const drops: Array<LocalLlmConsolidationDropProposal> = []
  if (Array.isArray(rec["drops"])) {
    for (const item of rec["drops"]) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue
      const d = item as Record<string, unknown>
      if (!isValidMemoryScope(d["scope"])) continue
      if (typeof d["key"] !== "string" || d["key"].trim().length === 0) continue
      const reason = typeof d["reason"] === "string" ? d["reason"].trim() : "redundant"
      drops.push({
        scope: d["scope"],
        key: d["key"].trim(),
        reason
      })
    }
  }

  return { merges, drops }
}

export interface PlanLocalLlmConsolidationOutcome {
  readonly plan?: LocalLlmConsolidationPlan | undefined
  readonly strategy: ConsolidationLlmStrategy
  readonly error?: string | undefined
}

export async function planLocalLlmMemoryConsolidation(
  facts: ReadonlyArray<Pick<VerifiedMemoryFact, "scope" | "key" | "value">>,
  options: LocalLlmConsolidationOptions
): Promise<PlanLocalLlmConsolidationOutcome> {
  if (!options.callLocalLlm && !options.endpoint) {
    return { strategy: "deterministic" }
  }
  if (options.endpoint) {
    if (!isStrictLoopbackUrl(options.endpoint.baseUrl)) {
      assertLocalPsionicEndpointUrl(options.endpoint.baseUrl, {
        context: "Local-LLM memory consolidation"
      })
    }
  }

  const retryOptions: ProviderRetryOptions =
    options.retryOptions ?? BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS
  const timeoutMs = Math.max(
    250,
    Math.floor(options.timeoutMs ?? DEFAULT_LOCAL_LLM_MEMORY_TIMEOUT_MS)
  )
  const messages = buildLocalLlmConsolidationMessages(facts, options.maxFactsForLlm ?? 40)

  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort(options.signal?.reason)
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason)
    } else {
      options.signal.addEventListener("abort", onParentAbort, { once: true })
    }
  }
  const timer = setTimeout(
    () => controller.abort(new Error("Local-LLM consolidation timeout")),
    timeoutMs
  )
  timer.unref?.()

  try {
    let rawResponse: string
    if (options.callLocalLlm) {
      rawResponse = await options.callLocalLlm({
        messages,
        retryOptions,
        signal: controller.signal
      })
    } else {
      const endpoint = options.endpoint!
      assertLocalPsionicEndpointUrl(endpoint.baseUrl, {
        context: "Local-LLM memory consolidation"
      })
      const completion = await agentEnvRuntime.runPromise(
        requestNonStreamingChatTurn(endpoint, messages, {
          toolChoice: "none",
          signal: controller.signal,
          fetchImpl: options.fetchImpl
        })
      )
      rawResponse = completion.text
    }

    const plan = parseLocalLlmConsolidationPlan(rawResponse)
    if (!plan) {
      return {
        strategy: "deterministic-fallback",
        error: "Unparseable local-LLM consolidation plan"
      }
    }
    return { plan, strategy: "llm" }
  } catch (err) {
    return {
      strategy: "deterministic-fallback",
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    clearTimeout(timer)
    if (options.signal) {
      options.signal.removeEventListener("abort", onParentAbort)
    }
  }
}

export interface PeriodicConsolidationSchedulerOptions {
  readonly consolidator: MemoryConsolidator
  readonly intervalMs?: number | undefined
  readonly runOptions?: ConsolidationRunOptions | undefined
  readonly onRun?: ((result: ConsolidationRunResult) => void) | undefined
  readonly shouldStop?: (() => boolean) | undefined
}

export interface PeriodicConsolidationScheduler {
  readonly triggerNow: (override?: ConsolidationRunOptions) => Promise<ConsolidationRunResult | undefined>
  readonly isDisposed: () => boolean
  readonly dispose: () => void
}

/**
 * Lightweight periodic consolidation/deduplication scheduler that only invokes
 * `consolidator.run()` when `isEligibleForConsolidation()` holds (or when forced),
 * avoiding overlapping runs and unref-ing its timer cleanly.
 */
export function createPeriodicConsolidationScheduler(
  options: PeriodicConsolidationSchedulerOptions
): PeriodicConsolidationScheduler {
  const intervalMs = Math.max(1_000, Math.floor(options.intervalMs ?? 15 * 60 * 1_000))
  let disposed = false
  let inFlight = false

  const triggerNow = async (
    override?: ConsolidationRunOptions
  ): Promise<ConsolidationRunResult | undefined> => {
    if (options.shouldStop?.()) {
      dispose()
      return undefined
    }
    if (disposed || inFlight) return undefined
    const merged: ConsolidationRunOptions = { ...options.runOptions, ...override }
    if (!merged.force && !options.consolidator.isEligibleForConsolidation(merged.nowMs)) {
      return undefined
    }
    inFlight = true
    try {
      const result = await options.consolidator.run(merged)
      try {
        options.onRun?.(result)
      } catch {
        // Ignore observer error
      }
      return result
    } finally {
      inFlight = false
    }
  }

  const timer = setInterval(() => {
    void triggerNow()
  }, intervalMs)
  timer.unref?.()

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    clearInterval(timer)
  }

  return {
    triggerNow,
    isDisposed: () => disposed,
    dispose
  }
}
