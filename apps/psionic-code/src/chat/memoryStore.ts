/**
 * Layer 2 — Persistent Hash-Chained Verified Memory for Psionic Code (#14753).
 *
 * Wraps `@openagentsinc/agent/verifiedMemory.ts` (`VerifiedMemoryLedger`) to persist
 * tamper-evident JSONL logs under `~/.openagents/psionic-code/memory/` (or an explicit
 * `memoryDir` / `OA_PSIONIC_MEMORY_DIR` / `homeDir` override for isolated tests):
 *   - Global user scope: `user.jsonl`
 *   - Project scope:     `<sha256(canonicalGitRoot)[0..16]>.jsonl`
 *
 * Reloads and hash-verifies both ledgers on session startup (fail-closed on tampered chains),
 * formats concise active facts for injection strictly below `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY`,
 * and powers the `/memory` slash command (`list`, `remember`, `revise`, `forget`, `verify`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  isSafeMemoryPath,
  MAX_ACTIVE_MEMORY_BYTES,
  MEMORY_GENESIS_HASH,
  VerifiedMemoryLedger,
  type MemoryMutationReceipt,
  type MemoryOp,
  type MemoryReviseReason,
  type MemoryScope,
  type MemoryVerifyResult,
  type VerifiedMemoryEvent,
  type VerifiedMemoryFact
} from "@openagentsinc/agent/verifiedMemory.ts"

export {
  isSafeMemoryPath,
  MAX_ACTIVE_MEMORY_BYTES,
  MEMORY_GENESIS_HASH,
  VerifiedMemoryLedger,
  type MemoryMutationReceipt,
  type MemoryOp,
  type MemoryReviseReason,
  type MemoryScope,
  type MemoryVerifyResult,
  type VerifiedMemoryEvent,
  type VerifiedMemoryFact
}

export const MEMORY_USAGE = [
  "Usage: /memory [list | remember <scope> <key>=<value> | revise <scope> <key>=<value> | forget <scope> <key> | verify]",
  "  /memory list                                List active verified facts (user + project)",
  "  /memory remember <user|project> <k>=<v>     Persist a new hash-chained fact",
  "  /memory revise <user|project> <k>=<v>       Revise an existing fact (add --reason correction|update|resolve)",
  "  /memory forget <user|project> <key>         Cryptographically zero-overwrite and forget a fact",
  "  /memory verify                              Verify SHA-256 hash chains for user & project ledgers"
].join("\n")

export function resolveCanonicalGitRoot(cwd: string): string {
  let cursor = path.resolve(cwd)
  for (let depth = 0; depth < 16; depth += 1) {
    if (fs.existsSync(path.join(cursor, ".git"))) {
      try {
        return fs.realpathSync(cursor)
      } catch {
        return cursor
      }
    }
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  const fallback = path.resolve(cwd)
  try {
    return fs.realpathSync(fallback)
  } catch {
    return fallback
  }
}

export function resolveProjectMemoryHash(cwd: string): string {
  const root = resolveCanonicalGitRoot(cwd)
  return crypto.createHash("sha256").update(root).digest("hex").slice(0, 16)
}

export interface ResolveMemoryDirectoryOptions {
  readonly memoryDir?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export function resolveMemoryDirectory(options: ResolveMemoryDirectoryOptions = {}): string {
  const explicit = options.memoryDir?.trim()
  if (explicit && explicit.length > 0) {
    return path.resolve(explicit)
  }
  const env = options.env ?? process.env
  const envOverride = (env["OA_PSIONIC_MEMORY_DIR"] ?? "").trim()
  if (envOverride.length > 0 && isSafeMemoryPath(envOverride)) {
    return path.resolve(envOverride)
  }
  const baseHome = options.homeDir?.trim() || os.homedir()
  return path.join(path.resolve(baseHome), ".openagents", "psionic-code", "memory")
}

export interface PsionicMemoryStoreOptions {
  readonly cwd: string
  readonly sessionId?: string | undefined
  readonly memoryDir?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly enabled?: boolean | undefined
  readonly maxPromptBytes?: number | undefined
}

export interface PsionicMemoryVerifyReport {
  readonly ok: boolean
  readonly user: MemoryVerifyResult
  readonly project: MemoryVerifyResult
  readonly facts: ReadonlyArray<VerifiedMemoryFact>
}

export class PsionicMemoryStore {
  readonly enabled: boolean
  readonly memoryDir: string
  readonly projectRoot: string
  readonly projectHash: string
  readonly userLogPath: string
  readonly projectLogPath: string
  readonly maxPromptBytes: number
  private readonly sessionId: string | undefined
  private readonly userLedger: VerifiedMemoryLedger
  private readonly projectLedger: VerifiedMemoryLedger
  private lastVerify: PsionicMemoryVerifyReport

  constructor(options: PsionicMemoryStoreOptions) {
    this.enabled = options.enabled !== false
    this.sessionId = options.sessionId
    this.projectRoot = resolveCanonicalGitRoot(options.cwd)
    this.projectHash = resolveProjectMemoryHash(options.cwd)
    this.memoryDir = resolveMemoryDirectory({
      memoryDir: options.memoryDir,
      homeDir: options.homeDir,
      env: options.env
    })
    this.userLogPath = path.join(this.memoryDir, "user.jsonl")
    this.projectLogPath = path.join(this.memoryDir, `${this.projectHash}.jsonl`)
    this.maxPromptBytes = Math.max(
      256,
      Math.min(MAX_ACTIVE_MEMORY_BYTES, Math.floor(options.maxPromptBytes ?? 4_096))
    )
    this.userLedger = new VerifiedMemoryLedger(this.userLogPath)
    this.projectLedger = new VerifiedMemoryLedger(this.projectLogPath)
    this.lastVerify = this.enabled
      ? this.reloadAndVerify()
      : {
          ok: true,
          user: { ok: true, events: [] },
          project: { ok: true, events: [] },
          facts: []
        }
  }

  private ledgerForScope(scope: MemoryScope): VerifiedMemoryLedger {
    return scope === "user" ? this.userLedger : this.projectLedger
  }

  reloadAndVerify(sessionId: string | undefined = this.sessionId): PsionicMemoryVerifyReport {
    const userVerify = this.userLedger.verifyAndLoad()
    const projectVerify = this.projectLedger.verifyAndLoad()

    const facts: Array<VerifiedMemoryFact> = []
    if (userVerify.ok) {
      const listed = this.userLedger.listActiveFacts()
      if (listed.ok) {
        facts.push(...listed.facts.filter((f) => f.scope === "user"))
      }
    }
    if (projectVerify.ok) {
      const listed = this.projectLedger.listActiveFacts({
        projectRoot: this.projectRoot,
        sessionId
      })
      if (listed.ok) {
        facts.push(...listed.facts.filter((f) => f.scope !== "user"))
      }
    }

    facts.sort((a, b) =>
      a.scope !== b.scope ? a.scope.localeCompare(b.scope) : a.key.localeCompare(b.key)
    )

    this.lastVerify = {
      ok: userVerify.ok && projectVerify.ok,
      user: userVerify,
      project: projectVerify,
      facts
    }
    return this.lastVerify
  }

  verify(): PsionicMemoryVerifyReport {
    return this.reloadAndVerify()
  }

  getLastVerifyReport(): PsionicMemoryVerifyReport {
    return this.lastVerify
  }

  listActiveFacts(): ReadonlyArray<VerifiedMemoryFact> {
    if (!this.enabled) return []
    return this.lastVerify.facts
  }

  remember(input: {
    readonly scope?: MemoryScope | undefined
    readonly key: string
    readonly value: string
    readonly sessionId?: string | undefined
  }): MemoryMutationReceipt {
    const scope: MemoryScope = input.scope ?? "project"
    const receipt = this.ledgerForScope(scope).remember({
      scope,
      key: input.key,
      value: input.value,
      ...(scope === "project" ? { projectRoot: this.projectRoot } : {}),
      ...(scope === "session" ? { sessionId: input.sessionId ?? this.sessionId } : {})
    })
    this.reloadAndVerify(input.sessionId ?? this.sessionId)
    return receipt
  }

  revise(input: {
    readonly scope?: MemoryScope | undefined
    readonly key: string
    readonly value: string
    readonly reason?: MemoryReviseReason | undefined
    readonly sessionId?: string | undefined
  }): MemoryMutationReceipt {
    const scope: MemoryScope = input.scope ?? "project"
    const receipt = this.ledgerForScope(scope).revise({
      scope,
      key: input.key,
      value: input.value,
      reason: input.reason ?? "update",
      ...(scope === "project" ? { projectRoot: this.projectRoot } : {}),
      ...(scope === "session" ? { sessionId: input.sessionId ?? this.sessionId } : {})
    })
    this.reloadAndVerify(input.sessionId ?? this.sessionId)
    return receipt
  }

  forget(input: {
    readonly scope?: MemoryScope | undefined
    readonly key: string
    readonly sessionId?: string | undefined
  }): MemoryMutationReceipt {
    const scope: MemoryScope = input.scope ?? "project"
    const receipt = this.ledgerForScope(scope).forget({
      scope,
      key: input.key,
      ...(scope === "project" ? { projectRoot: this.projectRoot } : {}),
      ...(scope === "session" ? { sessionId: input.sessionId ?? this.sessionId } : {})
    })
    this.reloadAndVerify(input.sessionId ?? this.sessionId)
    return receipt
  }

  /**
   * Formats active verified facts as a concise compaction-immune block intended for
   * injection strictly below `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY`.
   * Fail-closed: tampered ledgers contribute zero facts.
   */
  formatPromptSection(maxBytes: number = this.maxPromptBytes): string {
    if (!this.enabled) return ""
    const facts = this.lastVerify.facts
    if (facts.length === 0) return ""
    const cap = Math.max(256, Math.min(MAX_ACTIVE_MEMORY_BYTES, Math.floor(maxBytes)))
    const header = "<verified_memory>\n# Active Verified Memory Facts"
    const footer = "\n</verified_memory>"
    const lines: Array<string> = [header]
    let used = header.length + footer.length
    for (const fact of facts) {
      const conflictTag = fact.conflict
        ? ` [CONFLICT with prior: ${fact.priorValues.slice(-2).join(" | ")}]`
        : ""
      const line = `- [${fact.scope}] ${fact.key} (v${fact.version}): ${fact.value}${conflictTag}`
      if (used + line.length + 1 > cap) break
      lines.push(line)
      used += line.length + 1
    }
    if (lines.length <= 1) return ""
    return `${lines.join("\n")}${footer}`
  }

  formatList(): string {
    const report = this.reloadAndVerify()
    const lines: Array<string> = []
    if (!report.user.ok) {
      lines.push(`[WARNING] User memory ledger failed verification: ${report.user.error}`)
    }
    if (!report.project.ok) {
      lines.push(`[WARNING] Project memory ledger failed verification: ${report.project.error}`)
    }
    if (report.facts.length === 0) {
      lines.push("No active verified memory facts.")
      lines.push(`Store: ${this.memoryDir} (user.jsonl, ${this.projectHash}.jsonl)`)
      return lines.join("\n")
    }
    lines.push(`Active verified memory facts (${report.facts.length}):`)
    for (const fact of report.facts) {
      const conflictTag = fact.conflict
        ? ` [CONFLICT: prior ${fact.priorValues.slice(-2).join(" | ")}]`
        : ""
      lines.push(`  • [${fact.scope}] ${fact.key} (v${fact.version}) = ${fact.value}${conflictTag}`)
    }
    return lines.join("\n")
  }

  formatVerifyReport(): string {
    const report = this.reloadAndVerify()
    const fmtLedger = (label: string, filePath: string, res: MemoryVerifyResult): string => {
      if (!res.ok) {
        const seqPart = res.tamperedAtSeq !== undefined ? ` at seq ${res.tamperedAtSeq}` : ""
        return `  • ${label} (${path.basename(filePath)}): FAILED${seqPart} — ${res.error ?? "hash mismatch"}`
      }
      const head =
        res.events.length > 0
          ? res.events[res.events.length - 1]!.hash.slice(0, 12)
          : MEMORY_GENESIS_HASH.slice(0, 12)
      return `  • ${label} (${path.basename(filePath)}): OK (${res.events.length} event${res.events.length === 1 ? "" : "s"}, head ${head}…)`
    }
    return [
      `Verified memory hash-chain check: ${report.ok ? "OK" : "FAILED"}`,
      fmtLedger("user", this.userLogPath, report.user),
      fmtLedger("project", this.projectLogPath, report.project),
      `Active facts: ${report.facts.length}`
    ].join("\n")
  }
}

function parseScopeToken(token: string | undefined): MemoryScope | undefined {
  const lower = (token ?? "").trim().toLowerCase()
  if (lower === "user" || lower === "project" || lower === "session") {
    return lower
  }
  return undefined
}

function parseKeyValueAssignment(raw: string): { readonly key: string; readonly value: string } | undefined {
  const eqIdx = raw.indexOf("=")
  if (eqIdx <= 0) return undefined
  const key = raw.slice(0, eqIdx).trim()
  const value = raw.slice(eqIdx + 1).trim()
  if (key.length === 0 || value.length === 0) return undefined
  return { key, value }
}

export function handleMemorySlashCommand(
  store: PsionicMemoryStore,
  rawArgs: string,
  sessionId?: string
): string {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "list") {
    return store.formatList()
  }
  if (trimmed.toLowerCase() === "verify") {
    return store.formatVerifyReport()
  }
  if (trimmed.toLowerCase() === "help") {
    return MEMORY_USAGE
  }

  const firstSpace = trimmed.search(/\s/)
  const verb = (firstSpace >= 0 ? trimmed.slice(0, firstSpace) : trimmed).toLowerCase()
  const rest = firstSpace >= 0 ? trimmed.slice(firstSpace).trim() : ""

  if (verb === "remember" || verb === "revise") {
    if (rest.length === 0) return MEMORY_USAGE
    let reason: MemoryReviseReason | undefined
    let body = rest
    const reasonMatch = /(?:^|\s)--reason\s+(correction|update|resolve)(?=\s|$)/i.exec(body)
    if (reasonMatch) {
      reason = reasonMatch[1]!.toLowerCase() as MemoryReviseReason
      body = `${body.slice(0, reasonMatch.index)} ${body.slice(reasonMatch.index + reasonMatch[0].length)}`.trim()
    }

    const nextSpace = body.search(/\s/)
    const maybeScope = nextSpace >= 0 ? parseScopeToken(body.slice(0, nextSpace)) : undefined
    const scope: MemoryScope = maybeScope ?? "project"
    const kvRaw = maybeScope ? body.slice(nextSpace).trim() : body
    const kv = parseKeyValueAssignment(kvRaw)
    if (!kv) {
      return `Invalid syntax. Expected: /memory ${verb} <user|project> <key>=<value>`
    }

    const receipt =
      verb === "remember"
        ? store.remember({ scope, key: kv.key, value: kv.value, sessionId })
        : store.revise({ scope, key: kv.key, value: kv.value, reason, sessionId })
    if (!receipt.ok) {
      return `Memory ${verb} failed: ${receipt.error ?? "unknown error"}`
    }
    const conflictNote = receipt.conflict
      ? " (conflict recorded with prior value; use `/memory revise <scope> <key>=<value> --reason resolve` to resolve)"
      : ""
    return `${verb === "remember" ? "Remembered" : "Revised"} [${receipt.scope}] ${receipt.key} (v${receipt.version}) · hash ${receipt.hash?.slice(0, 12) ?? ""}…${conflictNote}`
  }

  if (verb === "forget") {
    if (rest.length === 0) return MEMORY_USAGE
    const parts = rest.split(/\s+/).filter((p) => p.length > 0)
    const maybeScope = parts.length >= 2 ? parseScopeToken(parts[0]) : undefined
    const scope: MemoryScope = maybeScope ?? "project"
    const key = maybeScope ? parts.slice(1).join(" ") : parts.join(" ")
    if (key.trim().length === 0) {
      return "Invalid syntax. Expected: /memory forget <user|project> <key>"
    }
    const receipt = store.forget({ scope, key, sessionId })
    if (!receipt.ok) {
      return `Memory forget failed: ${receipt.error ?? "unknown error"}`
    }
    return `Forgot [${receipt.scope}] ${receipt.key} (v${receipt.version}; prior plaintext scrubbed, hash ${receipt.hash?.slice(0, 12) ?? ""}…).`
  }

  return MEMORY_USAGE
}
