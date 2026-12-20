/**
 * Hash-Chained Durable Verified Memory (`web/src/opencode/verifiedMemory.ts`).
 *
 * Ports OpenAgents Protocol C12 hash-chained memory (`#14172`, `openagents/core/memory.coax`
 * & `coax/lib/agent/engine/memory-log.coax`) into TypeScript for the OpenCode v2 Effect
 * engine:
 *   - Append-only SHA-256 prev-hash chained JSONL ledger (`~/.openagents/memory/events.jsonl`
 *     or `OA_MEMORY_LOG_PATH`).
 *   - Fail-closed tamper verification on load (refuses corrupted/tampered chains).
 *   - Fail-closed secret scanner before any write (blocks API keys, AWS/GitHub/Slack/Nostr/
 *     OpenAgents tokens, Bearer headers, PEM private keys).
 *   - Atomic write via temp-file + rename, cryptographic zero-overwrite forget, conflict
 *     surfacing on competing values, and bounded non-evictable `# Active Verified Memory Facts`
 *     projection immune to compaction.
 */
import { Effect, FileSystem, Path, PlatformError, Schema } from "effect"
import {
  appendJsonLineEffect,
  readJsonLinesEffect
} from "@openagentsinc/shared/node/effect-filesystem.ts"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isLocalEncryptedField, openLocalField, sealLocalField } from "./localFieldCipher.ts"

export type MemoryScope = "user" | "project" | "session"
export type MemoryOp = "remember" | "revise" | "forget"
export type MemoryReviseReason = "correction" | "update" | "resolve"

export interface VerifiedMemoryEvent {
  readonly seq: number
  readonly prevHash: string
  readonly hash: string
  readonly op: MemoryOp
  readonly scope: MemoryScope
  readonly key: string
  readonly value: string
  readonly version: number
  readonly reason?: MemoryReviseReason | undefined
  readonly projectRoot?: string | undefined
  readonly sessionId?: string | undefined
  readonly recordedAt: string
}

export interface VerifiedMemoryFact {
  readonly key: string
  readonly scope: MemoryScope
  readonly value: string
  readonly version: number
  readonly conflict: boolean
  readonly priorValues: ReadonlyArray<string>
  readonly projectRoot?: string | undefined
  readonly sessionId?: string | undefined
  readonly recordedAt?: string | undefined
  readonly lastSeq?: number | undefined
  readonly topic?: string | undefined
  readonly salience?: number | undefined
  readonly hasTopicPayload?: boolean | undefined
}

export interface VerifiedMemoryTopicRecord {
  readonly scope: MemoryScope
  readonly key: string
  readonly topic: string
  readonly summary: string
  readonly content: string
  readonly version: number
  readonly updatedAt: string
  readonly projectRoot?: string | undefined
  readonly sessionId?: string | undefined
}

export interface VerifiedMemoryRecallMatch {
  readonly fact: VerifiedMemoryFact
  readonly score: number
  readonly topicRecord?: VerifiedMemoryTopicRecord | undefined
}

export interface MemoryVerifyResult {
  readonly ok: boolean
  readonly tamperedAtSeq?: number | undefined
  readonly error?: string | undefined
  readonly events: ReadonlyArray<VerifiedMemoryEvent>
}

export interface MemoryMutationReceipt {
  readonly ok: boolean
  readonly op: MemoryOp
  readonly key: string
  readonly scope: MemoryScope
  readonly version: number
  readonly hash?: string | undefined
  readonly conflict: boolean
  readonly error?: string | undefined
}

export const MEMORY_GENESIS_HASH = "0".repeat(64)
export const MAX_ACTIVE_MEMORY_BYTES = 8192
export const MAX_ACTIVE_MEMORY_INDEX_LINES = 200
export const MAX_INLINE_POINTER_SUMMARY_CHARS = 160
export const STAGE2_TOPIC_SPILL_CHAR_THRESHOLD = 180
const MAX_STAGE2_TOPIC_CONTENT_CHARS = 32_768

const SECRET_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: "OpenAI/API key", re: /\bsk-(?:live-|test-|proj-|ant-)?[A-Za-z0-9_-]{16,}\b/ },
  { label: "Stripe/secret key", re: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { label: "AWS access key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: "GitHub token", re: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}\b/ },
  { label: "GitHub fine-grained token", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: "Slack token", re: /\bxox[bpaors]-[A-Za-z0-9-]{12,}\b/ },
  { label: "Nostr private key", re: /\bnsec1[02-9ac-hj-np-z]{20,}\b/ },
  { label: "OpenAgents access/agent token", re: /\boa_(?:live|test|at|agent|rt|sk)_[A-Za-z0-9._-]{10,}\b/ },
  { label: "Bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i },
  { label: "JWT token", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { label: "PEM private key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ }
]

/**
 * Fail-closed secret scanner ported from `#authority openagents/core/memory.coax`
 * (`flawed_team_mem_has_secret`). Returns the matched secret category or `null` if clean.
 */
export const detectSecretInMemoryText = (text: string): string | null => {
  if (!text) return null
  for (const pat of SECRET_PATTERNS) {
    if (pat.re.test(text)) return pat.label
  }
  return null
}

/**
 * Validates memory log path (must be absolute POSIX path, no UNC `//`, no NUL, no `..`).
 * Ported from `#authority flawed_validate_memory_path`.
 */
export const isSafeMemoryPath = (rawPath: string): boolean => {
  if (rawPath.length < 2 || rawPath[0] !== "/" || rawPath[1] === "/") return false
  if (rawPath.includes("\0") || rawPath.includes("\\")) return false
  const parts = rawPath.split("/")
  return !parts.includes("..")
}

export const defaultMemoryLogPath = (env: Readonly<Record<string, string | undefined>> = process.env): string => {
  const override = (env["OA_MEMORY_LOG_PATH"] ?? "").trim()
  if (override.length > 0 && isSafeMemoryPath(override)) return override
  return path.join(os.homedir(), ".openagents", "memory", "events.jsonl")
}

const canonicalEventPayload = (ev: Omit<VerifiedMemoryEvent, "hash">): string =>
  JSON.stringify([
    ev.seq,
    ev.prevHash,
    ev.op,
    ev.scope,
    ev.key,
    ev.value,
    ev.version,
    ev.reason ?? "",
    ev.projectRoot ?? "",
    ev.sessionId ?? "",
    ev.recordedAt
  ])

export const computeMemoryEventHash = (ev: Omit<VerifiedMemoryEvent, "hash">): string =>
  crypto.createHash("sha256").update(canonicalEventPayload(ev)).digest("hex")

export const sanitizeMemoryKey = (raw: string): string => {
  const clean = raw.trim().replace(/\s+/g, "_").slice(0, 96)
  if (!clean || clean.includes("..") || clean.includes("/") || clean.includes("\\") || clean.includes("\0")) {
    return ""
  }
  return clean
}

export const sanitizeMemoryTopic = (raw: string | undefined, fallbackKey: string): string => {
  const candidate = (raw && raw.trim().length > 0 ? raw : fallbackKey.split(/[_:.-]/)[0] || fallbackKey)
    .trim()
    .toLowerCase()
    .replace(/^topic\//, "")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48)
  return candidate.length > 0 ? candidate : "general"
}

export const summarizePointerLine = (
  raw: string,
  maxChars: number = MAX_INLINE_POINTER_SUMMARY_CHARS
): string => {
  const firstMeaningful =
    raw
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*#>+\s]+/, "").trim())
      .find((l) => l.length > 0) ?? ""
  const collapsed = (firstMeaningful || raw).replace(/\s+/g, " ").trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${collapsed.slice(0, Math.max(24, maxChars - 1)).trimEnd()}…`
}

const extractEmbeddedTopicRef = (value: string): string | undefined => {
  const m = /\[topic\/([a-z0-9_-]+)\]/i.exec(value)
  return m?.[1]?.toLowerCase()
}

const computeFactSalience = (input: {
  readonly scope: MemoryScope
  readonly version: number
  readonly conflict: boolean
  readonly hasTopicPayload: boolean
}): number => {
  let score = input.scope === "project" ? 0.6 : input.scope === "user" ? 0.58 : 0.42
  score += Math.min(0.28, Math.max(0, input.version - 1) * 0.08)
  if (input.conflict) score += 0.2
  if (input.hasTopicPayload) score += 0.06
  return Math.min(1, Math.round(score * 1000) / 1000)
}

const canonicalProjectRoot = (raw?: string | undefined): string | undefined => {
  const trimmed = raw?.trim() ?? ""
  if (!trimmed) return undefined
  const resolved = path.resolve(trimmed)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

export interface VerifiedMemoryLedgerOptions {
  readonly localEncryptionKey?: Uint8Array | undefined
}

const memoryEventAad = (seq: number, hash: string): string =>
  `memory/events.jsonl\0${seq}\0${hash}`

export class VerifiedMemoryLedger {
  readonly logPath: string
  private readonly localEncryptionKey: Uint8Array | undefined

  constructor(logPath?: string | undefined, opts?: VerifiedMemoryLedgerOptions | undefined) {
    this.logPath = logPath && logPath.trim().length > 0 ? path.resolve(logPath.trim()) : defaultMemoryLogPath()
    this.localEncryptionKey = opts?.localEncryptionKey
  }

  private openStoredField(raw: string, aad: string): string {
    if (!isLocalEncryptedField(raw)) return raw
    if (!this.localEncryptionKey) {
      throw new Error("Encrypted memory ledger requires localEncryptionKey")
    }
    return openLocalField(this.localEncryptionKey, aad, raw)
  }

  verifyAndLoad(): MemoryVerifyResult {
    if (!fs.existsSync(this.logPath)) {
      return { ok: true, events: [] }
    }
    let raw = ""
    try {
      raw = fs.readFileSync(this.logPath, "utf8")
    } catch (err) {
      return {
        ok: false,
        error: `Unable to read memory log: ${err instanceof Error ? err.message : String(err)}`,
        events: []
      }
    }
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0)
    const events: Array<VerifiedMemoryEvent> = []
    let expectedPrev = MEMORY_GENESIS_HASH
    for (let i = 0; i < lines.length; i++) {
      let parsed: unknown
      try {
        parsed = JSON.parse(lines[i]!)
      } catch {
        return {
          ok: false,
          tamperedAtSeq: i + 1,
          error: `Corrupted JSON at memory ledger line ${i + 1}; failing closed.`,
          events: []
        }
      }
      if (typeof parsed !== "object" || parsed === null) {
        return {
          ok: false,
          tamperedAtSeq: i + 1,
          error: `Invalid entry object at memory ledger line ${i + 1}; failing closed.`,
          events: []
        }
      }
      const rec = parsed as Record<string, unknown>
      const expectedSeq = i + 1
      const seq = Number(rec["seq"] ?? 0)
      const hashStr = String(rec["hash"] ?? "")
      const aad = memoryEventAad(seq, hashStr)
      let keyPlain: string
      let valuePlain: string
      let projectRootPlain: string | undefined
      let sessionIdPlain: string | undefined
      try {
        keyPlain = this.openStoredField(String(rec["key"] ?? ""), aad)
        valuePlain = this.openStoredField(String(rec["value"] ?? ""), aad)
        if (typeof rec["projectRoot"] === "string" && rec["projectRoot"].length > 0) {
          projectRootPlain = this.openStoredField(rec["projectRoot"], aad)
        }
        if (typeof rec["sessionId"] === "string" && rec["sessionId"].length > 0) {
          sessionIdPlain = this.openStoredField(rec["sessionId"], aad)
        }
      } catch (err) {
        return {
          ok: false,
          tamperedAtSeq: expectedSeq,
          error: `Decryption failed at memory ledger seq ${expectedSeq}: ${
            err instanceof Error ? err.message : String(err)
          }`,
          events: []
        }
      }
      const ev: VerifiedMemoryEvent = {
        seq,
        prevHash: String(rec["prevHash"] ?? ""),
        hash: hashStr,
        op: (rec["op"] === "revise" || rec["op"] === "forget" ? rec["op"] : "remember") as MemoryOp,
        scope: (rec["scope"] === "project" || rec["scope"] === "session" ? rec["scope"] : "user") as MemoryScope,
        key: keyPlain,
        value: valuePlain,
        version: Number(rec["version"] ?? 0),
        ...(rec["reason"] === "correction" || rec["reason"] === "update" || rec["reason"] === "resolve"
          ? { reason: rec["reason"] as MemoryReviseReason }
          : {}),
        ...(projectRootPlain !== undefined && projectRootPlain.length > 0
          ? { projectRoot: projectRootPlain }
          : {}),
        ...(sessionIdPlain !== undefined && sessionIdPlain.length > 0
          ? { sessionId: sessionIdPlain }
          : {}),
        recordedAt: String(rec["recordedAt"] ?? "")
      }
      const { hash, ...body } = ev
      const recomputed = computeMemoryEventHash(body)
      if (ev.seq !== expectedSeq || ev.prevHash !== expectedPrev || hash !== recomputed) {
        return {
          ok: false,
          tamperedAtSeq: expectedSeq,
          error: `Hash-chain verification failed at seq ${expectedSeq}; failing closed.`,
          events: []
        }
      }
      expectedPrev = hash
      events.push(ev)
    }
    return { ok: true, events }
  }

  private serializeEventForDisk(ev: VerifiedMemoryEvent): string {
    const encKey = this.localEncryptionKey
    if (!encKey) {
      return JSON.stringify(ev)
    }
    const aad = memoryEventAad(ev.seq, ev.hash)
    const encrypted: VerifiedMemoryEvent = {
      ...ev,
      key: sealLocalField(encKey, aad, ev.key),
      value: sealLocalField(encKey, aad, ev.value),
      ...(ev.projectRoot !== undefined
        ? { projectRoot: sealLocalField(encKey, aad, ev.projectRoot) }
        : {}),
      ...(ev.sessionId !== undefined
        ? { sessionId: sealLocalField(encKey, aad, ev.sessionId) }
        : {})
    }
    return JSON.stringify(encrypted)
  }

  private persistEventsAtomic(events: ReadonlyArray<VerifiedMemoryEvent>): void {
    const dir = path.dirname(this.logPath)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(dir, 0o700)
      } catch {
        // best-effort on platforms without POSIX chmod
      }
    }
    const content =
      events.map((ev) => this.serializeEventForDisk(ev)).join("\n") +
      (events.length > 0 ? "\n" : "")
    const tmpPath = `${this.logPath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 })
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(tmpPath, 0o600)
      } catch {
        // best-effort
      }
    }
    fs.renameSync(tmpPath, this.logPath)
  }

  private get topicsDir(): string {
    return path.join(path.dirname(this.logPath), "topics")
  }

  private topicFilePath(scope: MemoryScope, key: string): string {
    const ledgerStem = path
      .basename(this.logPath, path.extname(this.logPath))
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .slice(0, 48)
    const safeKey = key.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 96)
    return path.join(this.topicsDir, `${ledgerStem}__${scope}__${safeKey}.json`)
  }

  private topicFieldAad(scope: MemoryScope, key: string): string {
    return `memory/topics\0${scope}\0${key}`
  }

  private writeStage2TopicAtomic(record: VerifiedMemoryTopicRecord): void {
    fs.mkdirSync(this.topicsDir, { recursive: true, mode: 0o700 })
    const filePath = this.topicFilePath(record.scope, record.key)
    const aad = this.topicFieldAad(record.scope, record.key)
    const encKey = this.localEncryptionKey
    const stored: VerifiedMemoryTopicRecord = encKey
      ? {
          ...record,
          topic: sealLocalField(encKey, aad, record.topic),
          summary: sealLocalField(encKey, aad, record.summary),
          content: sealLocalField(encKey, aad, record.content),
          ...(record.projectRoot !== undefined
            ? { projectRoot: sealLocalField(encKey, aad, record.projectRoot) }
            : {}),
          ...(record.sessionId !== undefined
            ? { sessionId: sealLocalField(encKey, aad, record.sessionId) }
            : {})
        }
      : record
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, `${JSON.stringify(stored, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600
    })
    fs.renameSync(tmpPath, filePath)
  }

  private readStage2Topic(scope: MemoryScope, key: string): VerifiedMemoryTopicRecord | undefined {
    const filePath = this.topicFilePath(scope, key)
    if (!fs.existsSync(filePath)) return undefined
    try {
      const raw = fs.readFileSync(filePath, "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
      const rec = parsed as Record<string, unknown>
      if (typeof rec["content"] !== "string" || typeof rec["topic"] !== "string") return undefined
      const aad = this.topicFieldAad(scope, key)
      const content = this.openStoredField(rec["content"], aad)
      if (content === "[FORGOTTEN]") return undefined
      const topic = this.openStoredField(rec["topic"], aad)
      const summary =
        typeof rec["summary"] === "string"
          ? this.openStoredField(rec["summary"], aad)
          : summarizePointerLine(content)
      const projectRoot =
        typeof rec["projectRoot"] === "string" && rec["projectRoot"].length > 0
          ? this.openStoredField(rec["projectRoot"], aad)
          : undefined
      const sessionId =
        typeof rec["sessionId"] === "string" && rec["sessionId"].length > 0
          ? this.openStoredField(rec["sessionId"], aad)
          : undefined
      return {
        scope,
        key,
        topic,
        summary,
        content,
        version: Number(rec["version"] ?? 1),
        updatedAt: String(rec["updatedAt"] ?? ""),
        ...(projectRoot ? { projectRoot } : {}),
        ...(sessionId ? { sessionId } : {})
      }
    } catch {
      return undefined
    }
  }

  private scrubStage2Topic(scope: MemoryScope, key: string): void {
    const filePath = this.topicFilePath(scope, key)
    if (!fs.existsSync(filePath)) return
    try {
      const len = Math.max(64, fs.statSync(filePath).size)
      fs.writeFileSync(filePath, "0".repeat(len), { encoding: "utf8", mode: 0o600 })
      fs.unlinkSync(filePath)
    } catch {
      // Best-effort zero-overwrite + unlink
    }
  }

  private lintAndPrepareStage1Value(input: {
    readonly scope: MemoryScope
    readonly key: string
    readonly rawValue: string
    readonly topic?: string | undefined
    readonly version: number
    readonly recordedAt: string
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
  }): { readonly stage1Value: string; readonly spilledToStage2: boolean; readonly topic: string } {
    const resolvedTopic = sanitizeMemoryTopic(input.topic, input.key)
    const isMultiline = /\r|\n/.test(input.rawValue)
    const isOversized = input.rawValue.length > STAGE2_TOPIC_SPILL_CHAR_THRESHOLD
    const shouldPersistStage2 = isMultiline || isOversized || Boolean(input.topic?.trim())
    const summary = summarizePointerLine(input.rawValue, MAX_INLINE_POINTER_SUMMARY_CHARS - 20)
    if (shouldPersistStage2) {
      this.writeStage2TopicAtomic({
        scope: input.scope,
        key: input.key,
        topic: resolvedTopic,
        summary,
        content: input.rawValue.slice(0, MAX_STAGE2_TOPIC_CONTENT_CHARS),
        version: input.version,
        updatedAt: input.recordedAt,
        ...(input.projectRoot ? { projectRoot: input.projectRoot } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {})
      })
    }
    if (isMultiline || isOversized) {
      const suffix = `[topic/${resolvedTopic}]`
      const cleanSummary = summary.includes("[topic/") ? summary : `${summary} ${suffix}`
      return {
        stage1Value: cleanSummary.slice(0, MAX_INLINE_POINTER_SUMMARY_CHARS),
        spilledToStage2: true,
        topic: resolvedTopic
      }
    }
    return {
      stage1Value: input.rawValue.replace(/\s+/g, " ").trim().slice(0, STAGE2_TOPIC_SPILL_CHAR_THRESHOLD),
      spilledToStage2: shouldPersistStage2,
      topic: resolvedTopic
    }
  }

  private projectFacts(
    events: ReadonlyArray<VerifiedMemoryEvent>,
    opts?: { readonly projectRoot?: string | undefined; readonly sessionId?: string | undefined }
  ): Map<string, VerifiedMemoryFact> {
    const targetRoot = canonicalProjectRoot(opts?.projectRoot)
    const map = new Map<string, VerifiedMemoryFact>()
    for (const ev of events) {
      const evRoot = canonicalProjectRoot(ev.projectRoot)
      if (ev.scope === "project" && targetRoot && evRoot && evRoot !== targetRoot) {
        continue
      }
      if (ev.scope === "session" && opts?.sessionId && ev.sessionId && ev.sessionId !== opts.sessionId) {
        continue
      }
      const mapKey = `${ev.scope}:${ev.key}`
      if (ev.op === "forget") {
        map.delete(mapKey)
        continue
      }
      const prev = map.get(mapKey)
      const embeddedTopic = extractEmbeddedTopicRef(ev.value)
      const topicFileExists = fs.existsSync(this.topicFilePath(ev.scope, ev.key))
      const hasTopicFile = embeddedTopic !== undefined || topicFileExists
      const storedTopic =
        embeddedTopic === undefined && topicFileExists
          ? this.readStage2Topic(ev.scope, ev.key)?.topic
          : undefined
      const resolvedTopic = embeddedTopic ?? storedTopic ?? sanitizeMemoryTopic(undefined, ev.key)
      if (!prev) {
        map.set(mapKey, {
          key: ev.key,
          scope: ev.scope,
          value: ev.value,
          version: ev.version,
          conflict: false,
          priorValues: [],
          projectRoot: ev.projectRoot,
          sessionId: ev.sessionId,
          recordedAt: ev.recordedAt,
          lastSeq: ev.seq,
          topic: resolvedTopic,
          salience: computeFactSalience({
            scope: ev.scope,
            version: ev.version,
            conflict: false,
            hasTopicPayload: hasTopicFile
          }),
          hasTopicPayload: hasTopicFile
        })
      } else {
        const isConflict = ev.op === "remember" && prev.value !== ev.value
        const resolved = ev.op === "revise" && ev.reason === "resolve"
        const nextConflict = resolved ? false : isConflict || prev.conflict
        const priorValues =
          isConflict || (!resolved && prev.value !== ev.value)
            ? [...prev.priorValues.slice(-3), prev.value]
            : resolved
              ? []
              : prev.priorValues
        map.set(mapKey, {
          key: ev.key,
          scope: ev.scope,
          value: ev.value,
          version: ev.version,
          conflict: nextConflict,
          priorValues,
          projectRoot: ev.projectRoot ?? prev.projectRoot,
          sessionId: ev.sessionId ?? prev.sessionId,
          recordedAt: ev.recordedAt,
          lastSeq: ev.seq,
          topic: embeddedTopic ?? prev.topic ?? resolvedTopic,
          salience: computeFactSalience({
            scope: ev.scope,
            version: ev.version,
            conflict: nextConflict,
            hasTopicPayload: hasTopicFile || Boolean(prev.hasTopicPayload)
          }),
          hasTopicPayload: hasTopicFile || Boolean(prev.hasTopicPayload)
        })
      }
    }
    return map
  }

  remember(input: {
    readonly key: string
    readonly value: string
    readonly topic?: string | undefined
    readonly scope?: MemoryScope | undefined
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
  }): MemoryMutationReceipt {
    const scope: MemoryScope = input.scope ?? "project"
    const key = sanitizeMemoryKey(input.key)
    const rawValue = input.value.trim()
    if (!key || !rawValue) {
      return { ok: false, op: "remember", key: input.key, scope, version: 0, conflict: false, error: "Memory key and value are required." }
    }
    const secretHit = detectSecretInMemoryText(`${key} ${input.topic ?? ""} ${rawValue}`)
    if (secretHit) {
      return {
        ok: false,
        op: "remember",
        key,
        scope,
        version: 0,
        conflict: false,
        error: `Refused memory write: secret pattern detected (${secretHit}). Never persist credentials or keys in memory.`
      }
    }
    const loaded = this.verifyAndLoad()
    if (!loaded.ok) {
      return { ok: false, op: "remember", key, scope, version: 0, conflict: false, error: loaded.error }
    }
    const facts = this.projectFacts(loaded.events, { projectRoot: input.projectRoot, sessionId: input.sessionId })
    const existing = facts.get(`${scope}:${key}`)
    const version = (existing?.version ?? 0) + 1
    const recordedAt = new Date().toISOString()
    const rootNorm = canonicalProjectRoot(input.projectRoot)
    const linted = this.lintAndPrepareStage1Value({
      scope,
      key,
      rawValue,
      topic: input.topic,
      version,
      recordedAt,
      ...(scope === "project" && rootNorm ? { projectRoot: rootNorm } : {}),
      ...(scope === "session" && input.sessionId ? { sessionId: input.sessionId } : {})
    })
    const conflict = Boolean(existing && existing.value !== linted.stage1Value)
    const prevHash = loaded.events.length > 0 ? loaded.events[loaded.events.length - 1]!.hash : MEMORY_GENESIS_HASH
    const body: Omit<VerifiedMemoryEvent, "hash"> = {
      seq: loaded.events.length + 1,
      prevHash,
      op: "remember",
      scope,
      key,
      value: linted.stage1Value,
      version,
      ...(scope === "project" && rootNorm ? { projectRoot: rootNorm } : {}),
      ...(scope === "session" && input.sessionId ? { sessionId: input.sessionId } : {}),
      recordedAt
    }
    const hash = computeMemoryEventHash(body)
    const nextEvents = [...loaded.events, { ...body, hash }]
    this.persistEventsAtomic(nextEvents)
    return { ok: true, op: "remember", key, scope, version, hash, conflict }
  }

  revise(input: {
    readonly key: string
    readonly value: string
    readonly topic?: string | undefined
    readonly reason?: MemoryReviseReason | undefined
    readonly scope?: MemoryScope | undefined
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
  }): MemoryMutationReceipt {
    const scope: MemoryScope = input.scope ?? "project"
    const key = sanitizeMemoryKey(input.key)
    const rawValue = input.value.trim()
    const reason: MemoryReviseReason = input.reason ?? "update"
    if (!key || !rawValue) {
      return { ok: false, op: "revise", key: input.key, scope, version: 0, conflict: false, error: "Memory key and value are required." }
    }
    const secretHit = detectSecretInMemoryText(`${key} ${input.topic ?? ""} ${rawValue}`)
    if (secretHit) {
      return {
        ok: false,
        op: "revise",
        key,
        scope,
        version: 0,
        conflict: false,
        error: `Refused memory revise: secret pattern detected (${secretHit}).`
      }
    }
    const loaded = this.verifyAndLoad()
    if (!loaded.ok) {
      return { ok: false, op: "revise", key, scope, version: 0, conflict: false, error: loaded.error }
    }
    const facts = this.projectFacts(loaded.events, { projectRoot: input.projectRoot, sessionId: input.sessionId })
    const existing = facts.get(`${scope}:${key}`)
    const version = (existing?.version ?? 0) + 1
    const recordedAt = new Date().toISOString()
    const rootNorm = canonicalProjectRoot(input.projectRoot)
    const linted = this.lintAndPrepareStage1Value({
      scope,
      key,
      rawValue,
      topic: input.topic,
      version,
      recordedAt,
      ...(scope === "project" && rootNorm ? { projectRoot: rootNorm } : {}),
      ...(scope === "session" && input.sessionId ? { sessionId: input.sessionId } : {})
    })
    const prevHash = loaded.events.length > 0 ? loaded.events[loaded.events.length - 1]!.hash : MEMORY_GENESIS_HASH
    const body: Omit<VerifiedMemoryEvent, "hash"> = {
      seq: loaded.events.length + 1,
      prevHash,
      op: "revise",
      scope,
      key,
      value: linted.stage1Value,
      version,
      reason,
      ...(scope === "project" && rootNorm ? { projectRoot: rootNorm } : {}),
      ...(scope === "session" && input.sessionId ? { sessionId: input.sessionId } : {}),
      recordedAt
    }
    const hash = computeMemoryEventHash(body)
    const nextEvents = [...loaded.events, { ...body, hash }]
    this.persistEventsAtomic(nextEvents)
    return { ok: true, op: "revise", key, scope, version, hash, conflict: false }
  }

  /**
   * Cryptographic zero-overwrite forget: scrubs historical plaintext values for the forgotten
   * key and re-seals the hash chain with a tombstone entry so forgotten data is erased on disk.
   */
  forget(input: {
    readonly key: string
    readonly scope?: MemoryScope | undefined
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
  }): MemoryMutationReceipt {
    const scope: MemoryScope = input.scope ?? "project"
    const key = sanitizeMemoryKey(input.key)
    if (!key) {
      return { ok: false, op: "forget", key: input.key, scope, version: 0, conflict: false, error: "Memory key is required." }
    }
    const loaded = this.verifyAndLoad()
    if (!loaded.ok) {
      return { ok: false, op: "forget", key, scope, version: 0, conflict: false, error: loaded.error }
    }
    // Zero-overwrite any prior values for matching key+scope, then re-chain cleanly.
    const rebuilt: Array<VerifiedMemoryEvent> = []
    let prevHash = MEMORY_GENESIS_HASH
    let maxVer = 0
    for (const old of loaded.events) {
      const sameKey = old.key === key && old.scope === scope
      if (sameKey && old.version > maxVer) maxVer = old.version
      const scrubbedBody: Omit<VerifiedMemoryEvent, "hash"> = {
        seq: rebuilt.length + 1,
        prevHash,
        op: old.op,
        scope: old.scope,
        key: old.key,
        value: sameKey ? "[FORGOTTEN]" : old.value,
        version: old.version,
        ...(old.reason ? { reason: old.reason } : {}),
        ...(old.projectRoot ? { projectRoot: old.projectRoot } : {}),
        ...(old.sessionId ? { sessionId: old.sessionId } : {}),
        recordedAt: old.recordedAt
      }
      const h = computeMemoryEventHash(scrubbedBody)
      rebuilt.push({ ...scrubbedBody, hash: h })
      prevHash = h
    }
    const tombBody: Omit<VerifiedMemoryEvent, "hash"> = {
      seq: rebuilt.length + 1,
      prevHash,
      op: "forget",
      scope,
      key,
      value: "[FORGOTTEN]",
      version: maxVer + 1,
      ...(scope === "project" && input.projectRoot ? { projectRoot: input.projectRoot } : {}),
      ...(scope === "session" && input.sessionId ? { sessionId: input.sessionId } : {}),
      recordedAt: new Date().toISOString()
    }
    const tombHash = computeMemoryEventHash(tombBody)
    rebuilt.push({ ...tombBody, hash: tombHash })
    this.persistEventsAtomic(rebuilt)
    this.scrubStage2Topic(scope, key)
    return { ok: true, op: "forget", key, scope, version: maxVer + 1, hash: tombHash, conflict: false }
  }

  listActiveFacts(opts?: {
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
  }): { readonly ok: boolean; readonly facts: ReadonlyArray<VerifiedMemoryFact>; readonly error?: string | undefined } {
    const loaded = this.verifyAndLoad()
    if (!loaded.ok) {
      return { ok: false, facts: [], error: loaded.error }
    }
    const map = this.projectFacts(loaded.events, opts)
    const facts = [...map.values()].sort((a, b) =>
      a.scope !== b.scope ? a.scope.localeCompare(b.scope) : a.key.localeCompare(b.key)
    )
    return { ok: true, facts }
  }

  search(
    query: string,
    opts?: { readonly projectRoot?: string | undefined; readonly sessionId?: string | undefined; readonly limit?: number | undefined }
  ): { readonly ok: boolean; readonly matches: ReadonlyArray<VerifiedMemoryFact>; readonly error?: string | undefined } {
    const listed = this.listActiveFacts(opts)
    if (!listed.ok) return { ok: false, matches: [], error: listed.error }
    const tokens = query
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .filter((t) => t.length >= 2)
    const limit = Math.max(1, Math.min(20, opts?.limit ?? 10))
    if (tokens.length === 0) {
      return { ok: true, matches: listed.facts.slice(0, limit) }
    }
    const scored = listed.facts
      .map((fact) => {
        const hay = `${fact.key} ${fact.value} ${fact.scope}`.toLowerCase()
        let score = 0
        for (const t of tokens) {
          if (fact.key.toLowerCase().includes(t)) score += 3
          if (hay.includes(t)) score += 1
        }
        return { fact, score }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.fact.key.localeCompare(b.fact.key))
      .slice(0, limit)
      .map((x) => x.fact)
    return { ok: true, matches: scored }
  }

  recallTopic(
    keyOrTopic: string,
    opts?: {
      readonly scope?: MemoryScope | undefined
      readonly projectRoot?: string | undefined
      readonly sessionId?: string | undefined
    }
  ): {
    readonly ok: boolean
    readonly entries: ReadonlyArray<VerifiedMemoryTopicRecord>
    readonly facts: ReadonlyArray<VerifiedMemoryFact>
    readonly error?: string | undefined
  } {
    const listed = this.listActiveFacts(opts)
    if (!listed.ok) return { ok: false, entries: [], facts: [], error: listed.error }
    const needle = keyOrTopic.trim().toLowerCase().replace(/^topic\//, "")
    if (!needle) return { ok: true, entries: [], facts: [] }
    const matchedFacts: Array<VerifiedMemoryFact> = []
    const entries: Array<VerifiedMemoryTopicRecord> = []
    for (const fact of listed.facts) {
      if (opts?.scope && fact.scope !== opts.scope) continue
      const topicRec = this.readStage2Topic(fact.scope, fact.key)
      const factTopic = (topicRec?.topic ?? fact.topic ?? sanitizeMemoryTopic(undefined, fact.key)).toLowerCase()
      const keyLower = fact.key.toLowerCase()
      if (
        keyLower === needle ||
        factTopic === needle ||
        keyLower.includes(needle) ||
        factTopic.includes(needle)
      ) {
        matchedFacts.push(fact)
        if (topicRec) {
          entries.push(topicRec)
        } else {
          entries.push({
            scope: fact.scope,
            key: fact.key,
            topic: factTopic,
            summary: summarizePointerLine(fact.value),
            content: fact.value,
            version: fact.version,
            updatedAt: fact.recordedAt ?? "",
            ...(fact.projectRoot ? { projectRoot: fact.projectRoot } : {}),
            ...(fact.sessionId ? { sessionId: fact.sessionId } : {})
          })
        }
      }
    }
    return { ok: true, entries, facts: matchedFacts }
  }

  searchRelevantMemories(
    query: string,
    opts?: {
      readonly projectRoot?: string | undefined
      readonly sessionId?: string | undefined
      readonly limit?: number | undefined
    }
  ): {
    readonly ok: boolean
    readonly matches: ReadonlyArray<VerifiedMemoryRecallMatch>
    readonly error?: string | undefined
  } {
    const listed = this.listActiveFacts(opts)
    if (!listed.ok) return { ok: false, matches: [], error: listed.error }
    const tokens = query
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .filter((t) => t.length >= 2)
    const limit = Math.max(1, Math.min(20, opts?.limit ?? 10))
    const maxSeq = Math.max(1, ...listed.facts.map((f) => f.lastSeq ?? 1))
    const scored: Array<VerifiedMemoryRecallMatch> = []
    for (const fact of listed.facts) {
      const topicRecord = this.readStage2Topic(fact.scope, fact.key)
      const hay = `${fact.key} ${fact.topic ?? ""} ${fact.value} ${topicRecord?.content ?? ""}`.toLowerCase()
      let lexical = 0
      for (const tok of tokens) {
        if (fact.key.toLowerCase().includes(tok)) lexical += 3
        else if ((fact.topic ?? "").toLowerCase().includes(tok)) lexical += 2
        else if (hay.includes(tok)) lexical += 1
      }
      if (tokens.length > 0 && lexical === 0) continue
      const recency = (fact.lastSeq ?? 1) / maxSeq
      const salience = fact.salience ?? 0.5
      const score = Math.round((lexical + salience * 0.6 + recency * 0.4) * 1000) / 1000
      scored.push({
        fact,
        score,
        ...(topicRecord ? { topicRecord } : {})
      })
    }
    scored.sort((a, b) => b.score - a.score || (b.fact.lastSeq ?? 0) - (a.fact.lastSeq ?? 0))
    return { ok: true, matches: scored.slice(0, limit) }
  }

  /**
   * Builds the Stage-1 write-linted (`<= 200` lines), salience + recency ranked pointer index
   * (`# Active Verified Memory Facts`, bounded to `maxBytes` and `<= 200` lines, never dumping
   * raw multi-KB or multiline blobs inline). Fails closed (returns empty string) on tampered chains.
   */
  buildActiveMemorySection(opts?: {
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
    readonly maxBytes?: number | undefined
    readonly maxLines?: number | undefined
  }): string {
    const listed = this.listActiveFacts(opts)
    if (!listed.ok || listed.facts.length === 0) return ""
    const cap = Math.max(256, Math.min(MAX_ACTIVE_MEMORY_BYTES, opts?.maxBytes ?? MAX_ACTIVE_MEMORY_BYTES))
    const maxLines = Math.max(
      2,
      Math.min(MAX_ACTIVE_MEMORY_INDEX_LINES, Math.floor(opts?.maxLines ?? MAX_ACTIVE_MEMORY_INDEX_LINES))
    )
    const maxSeq = Math.max(1, ...listed.facts.map((f) => f.lastSeq ?? 1))
    const ranked = [...listed.facts].sort((a, b) => {
      const rankA = (a.salience ?? 0.5) * 0.6 + ((a.lastSeq ?? 1) / maxSeq) * 0.4
      const rankB = (b.salience ?? 0.5) * 0.6 + ((b.lastSeq ?? 1) / maxSeq) * 0.4
      if (Math.abs(rankB - rankA) > 1e-6) return rankB - rankA
      if ((b.lastSeq ?? 0) !== (a.lastSeq ?? 0)) return (b.lastSeq ?? 0) - (a.lastSeq ?? 0)
      return a.key.localeCompare(b.key)
    })

    const lines: Array<string> = ["# Active Verified Memory Facts"]
    let used = lines[0]!.length + 1
    for (const fact of ranked) {
      if (lines.length >= maxLines) break
      const oneLineSummary = summarizePointerLine(fact.value, MAX_INLINE_POINTER_SUMMARY_CHARS)
      const topicRef = fact.topic ?? sanitizeMemoryTopic(undefined, fact.key)
      const pointerPart = /\[topic\/[a-z0-9_-]+\]/i.test(oneLineSummary)
        ? oneLineSummary
        : `${oneLineSummary} — [topic/${topicRef}]`
      const conflictTag = fact.conflict
        ? ` [CONFLICT with prior: ${fact.priorValues
            .slice(-2)
            .map((v) => summarizePointerLine(v, 48))
            .join(" | ")} — call memory_revise(reason="resolve") once confirmed]`
        : ""
      const line = `- [${fact.scope}] ${fact.key} (v${fact.version}): ${pointerPart}${conflictTag}`
      if (used + line.length + 1 > cap) break
      lines.push(line)
      used += line.length + 1
    }
    return lines.length > 1 ? lines.join("\n") : ""
  }
}

export const VerifiedMemoryLineSchema = Schema.Struct({
  id: Schema.String,
  scope: Schema.String,
  key: Schema.String,
  value: Schema.String,
  version: Schema.Number
})

/** Appends a verified memory record via Effect `FileSystem` + `Path` (#14524). */
export const appendVerifiedMemoryRecordEffect = (
  logPath: string,
  record: typeof VerifiedMemoryLineSchema.Type
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  appendJsonLineEffect(logPath, record)

/** Reads verified memory JSONL records via Effect `FileSystem` (#14524). */
export const readVerifiedMemoryRecordsEffect = (
  logPath: string
): Effect.Effect<
  ReadonlyArray<typeof VerifiedMemoryLineSchema.Type>,
  PlatformError.PlatformError,
  FileSystem.FileSystem
> => readJsonLinesEffect(logPath, VerifiedMemoryLineSchema)
