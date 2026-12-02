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
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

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

const SECRET_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: "OpenAI/API key", re: /\bsk-(?:live-|test-|proj-|ant-)?[A-Za-z0-9_-]{16,}\b/ },
  { label: "Stripe/secret key", re: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { label: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "GitHub token", re: /\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{20,}\b/ },
  { label: "GitHub fine-grained token", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: "Slack token", re: /\bxox[bpaors]-[A-Za-z0-9-]{12,}\b/ },
  { label: "Nostr private key", re: /\bnsec1[02-9ac-hj-np-z]{20,}\b/ },
  { label: "OpenAgents access/agent token", re: /\boa_(?:at|agent|rt|sk)_[A-Za-z0-9._-]{12,}\b/ },
  { label: "Bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i },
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

export class VerifiedMemoryLedger {
  readonly logPath: string

  constructor(logPath?: string | undefined) {
    this.logPath = logPath && logPath.trim().length > 0 ? path.resolve(logPath.trim()) : defaultMemoryLogPath()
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
      const ev: VerifiedMemoryEvent = {
        seq: Number(rec["seq"] ?? 0),
        prevHash: String(rec["prevHash"] ?? ""),
        hash: String(rec["hash"] ?? ""),
        op: (rec["op"] === "revise" || rec["op"] === "forget" ? rec["op"] : "remember") as MemoryOp,
        scope: (rec["scope"] === "project" || rec["scope"] === "session" ? rec["scope"] : "user") as MemoryScope,
        key: String(rec["key"] ?? ""),
        value: String(rec["value"] ?? ""),
        version: Number(rec["version"] ?? 0),
        ...(rec["reason"] === "correction" || rec["reason"] === "update" || rec["reason"] === "resolve"
          ? { reason: rec["reason"] as MemoryReviseReason }
          : {}),
        ...(typeof rec["projectRoot"] === "string" && rec["projectRoot"].length > 0
          ? { projectRoot: rec["projectRoot"] }
          : {}),
        ...(typeof rec["sessionId"] === "string" && rec["sessionId"].length > 0
          ? { sessionId: rec["sessionId"] }
          : {}),
        recordedAt: String(rec["recordedAt"] ?? "")
      }
      const expectedSeq = i + 1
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

  private persistEventsAtomic(events: ReadonlyArray<VerifiedMemoryEvent>): void {
    const dir = path.dirname(this.logPath)
    fs.mkdirSync(dir, { recursive: true })
    const content = events.map((ev) => JSON.stringify(ev)).join("\n") + (events.length > 0 ? "\n" : "")
    const tmpPath = `${this.logPath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 })
    fs.renameSync(tmpPath, this.logPath)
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
      if (!prev) {
        map.set(mapKey, {
          key: ev.key,
          scope: ev.scope,
          value: ev.value,
          version: ev.version,
          conflict: false,
          priorValues: [],
          projectRoot: ev.projectRoot,
          sessionId: ev.sessionId
        })
      } else {
        const isConflict = ev.op === "remember" && prev.value !== ev.value
        const resolved = ev.op === "revise" && ev.reason === "resolve"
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
          conflict: resolved ? false : isConflict || prev.conflict,
          priorValues,
          projectRoot: ev.projectRoot ?? prev.projectRoot,
          sessionId: ev.sessionId ?? prev.sessionId
        })
      }
    }
    return map
  }

  remember(input: {
    readonly key: string
    readonly value: string
    readonly scope?: MemoryScope | undefined
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
  }): MemoryMutationReceipt {
    const scope: MemoryScope = input.scope ?? "project"
    const key = sanitizeMemoryKey(input.key)
    const value = input.value.trim()
    if (!key || !value) {
      return { ok: false, op: "remember", key: input.key, scope, version: 0, conflict: false, error: "Memory key and value are required." }
    }
    const secretHit = detectSecretInMemoryText(`${key} ${value}`)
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
    const conflict = Boolean(existing && existing.value !== value)
    const prevHash = loaded.events.length > 0 ? loaded.events[loaded.events.length - 1]!.hash : MEMORY_GENESIS_HASH
    const rootNorm = canonicalProjectRoot(input.projectRoot)
    const body: Omit<VerifiedMemoryEvent, "hash"> = {
      seq: loaded.events.length + 1,
      prevHash,
      op: "remember",
      scope,
      key,
      value: value.slice(0, 1024),
      version,
      ...(scope === "project" && rootNorm ? { projectRoot: rootNorm } : {}),
      ...(scope === "session" && input.sessionId ? { sessionId: input.sessionId } : {}),
      recordedAt: new Date().toISOString()
    }
    const hash = computeMemoryEventHash(body)
    const nextEvents = [...loaded.events, { ...body, hash }]
    this.persistEventsAtomic(nextEvents)
    return { ok: true, op: "remember", key, scope, version, hash, conflict }
  }

  revise(input: {
    readonly key: string
    readonly value: string
    readonly reason?: MemoryReviseReason | undefined
    readonly scope?: MemoryScope | undefined
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
  }): MemoryMutationReceipt {
    const scope: MemoryScope = input.scope ?? "project"
    const key = sanitizeMemoryKey(input.key)
    const value = input.value.trim()
    const reason: MemoryReviseReason = input.reason ?? "update"
    if (!key || !value) {
      return { ok: false, op: "revise", key: input.key, scope, version: 0, conflict: false, error: "Memory key and value are required." }
    }
    const secretHit = detectSecretInMemoryText(`${key} ${value}`)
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
    const prevHash = loaded.events.length > 0 ? loaded.events[loaded.events.length - 1]!.hash : MEMORY_GENESIS_HASH
    const rootNorm = canonicalProjectRoot(input.projectRoot)
    const body: Omit<VerifiedMemoryEvent, "hash"> = {
      seq: loaded.events.length + 1,
      prevHash,
      op: "revise",
      scope,
      key,
      value: value.slice(0, 1024),
      version,
      reason,
      ...(scope === "project" && rootNorm ? { projectRoot: rootNorm } : {}),
      ...(scope === "session" && input.sessionId ? { sessionId: input.sessionId } : {}),
      recordedAt: new Date().toISOString()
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

  /**
   * Builds the non-evictable `# Active Verified Memory Facts` system section (bounded to
   * `maxBytes`, default 8 KiB) that survives every compaction alongside `MWW_PINNED`.
   * Fails closed (returns empty string) on tampered chains.
   */
  buildActiveMemorySection(opts?: {
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
    readonly maxBytes?: number | undefined
  }): string {
    const listed = this.listActiveFacts(opts)
    if (!listed.ok || listed.facts.length === 0) return ""
    const cap = Math.max(256, Math.min(MAX_ACTIVE_MEMORY_BYTES, opts?.maxBytes ?? MAX_ACTIVE_MEMORY_BYTES))
    const lines: Array<string> = ["# Active Verified Memory Facts"]
    let used = lines[0]!.length + 1
    for (const fact of listed.facts) {
      const conflictTag = fact.conflict
        ? ` [CONFLICT with prior: ${fact.priorValues.slice(-2).join(" | ")} — call memory_revise(reason="resolve") once confirmed]`
        : ""
      const line = `- [${fact.scope}] ${fact.key} (v${fact.version}): ${fact.value}${conflictTag}`
      if (used + line.length + 1 > cap) break
      lines.push(line)
      used += line.length + 1
    }
    return lines.length > 1 ? lines.join("\n") : ""
  }
}
